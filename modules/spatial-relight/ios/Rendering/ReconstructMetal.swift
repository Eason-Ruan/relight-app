import Foundation
import CoreVideo
import Metal
import MetalKit
import simd

/// The dense reconstruction path never maps depth or surface storage to the CPU.
/// Raw outputs are consumed on the GPU and copied into one of three independent
/// surface snapshots. A displayed snapshot retains its original camera packet.
final class ReconstructMetal: @unchecked Sendable {
    enum Failure: LocalizedError, CustomNSError {
        case unavailable, busy, stale, cameraFormat, unsupportedHDR, commandFailed, depthFormat, depthDevice
        static var errorDomain: String { "Relight.ReconstructMetal" }
        var errorCode: Int {
            switch self {
            case .unavailable: return 1; case .busy: return 2; case .stale: return 3; case .cameraFormat: return 4
            case .unsupportedHDR: return 5; case .commandFailed: return 6; case .depthFormat: return 7; case .depthDevice: return 8
            }
        }
        var recoverableDrop: Bool { self == .busy || self == .stale }
        var errorDescription: String? {
            switch self {
            case .unavailable: return "Metal resource or encoder allocation was unavailable."
            case .busy: return "The bounded Metal consumer/surface pool is busy; this depth frame was dropped."
            case .stale: return "The depth frame belongs to an inactive renderer generation and was dropped."
            case .cameraFormat: return "The camera image is not supported BGRA8 or bi-planar NV12."
            case .unsupportedHDR: return "The camera HDR transfer function is unsupported by the SDR reconstruction path."
            case .commandFailed: return "The Metal command did not complete and provided no underlying GPU error."
            case .depthFormat: return "Raw depth must use R16Float or R32Float."
            case .depthDevice: return "Raw depth and the reconstruction renderer use different Metal devices."
            }
        }
        var errorUserInfo: [String: Any] {
            [NSLocalizedDescriptionKey: errorDescription ?? "Metal reconstruction failed.", "ReconstructRecoverableDrop": recoverableDrop]
        }
    }
    private struct PostprocessContext {
        let frameID, generation: UInt64
        let texture: String
    }
    private struct ProcessingError: LocalizedError, CustomNSError {
        let stage: String
        let context: PostprocessContext
        let underlying: Error
        static var errorDomain: String { "Relight.ReconstructMetal.Stage" }
        var errorCode: Int { (underlying as NSError).code }
        var errorDescription: String? {
            let error = underlying as NSError
            let encoders = (error.userInfo[MTLCommandBufferEncoderInfoErrorKey] as? [MTLCommandBufferEncoderInfo])?
                .map { "\($0.label)=\($0.errorState.rawValue)" }.joined(separator: ",") ?? ""
            return "Metal stage=\(stage), frame=\(context.frameID), generation=\(context.generation), texture=\(context.texture): \(error.domain)(\(error.code)): \(error.localizedDescription)" + (encoders.isEmpty ? "" : "; encoders=[\(encoders)]")
        }
        var errorUserInfo: [String: Any] {
            [NSLocalizedDescriptionKey: errorDescription ?? "Metal reconstruction failed.", NSUnderlyingErrorKey: underlying as NSError,
             "ReconstructStage": stage, "ReconstructFrameID": context.frameID, "ReconstructGeneration": context.generation,
             "ReconstructTexture": context.texture,
             "ReconstructRecoverableDrop": (underlying as NSError).userInfo["ReconstructRecoverableDrop"] as? Bool ?? false]
        }
    }
    private let device: MTLDevice
    private let queue: MTLCommandQueue
    private let cache: CVMetalTextureCache
    private let pipelines: [String: MTLComputePipelineState]
    private let renderPipeline: MTLRenderPipelineState
    private let lock = NSRecursiveLock()
    private let drawing = DispatchSemaphore(value: 3)
    private var generation: UInt64 = 0
    private var computeBusy = false
    private var latest: Snapshot?
    private var bulbDepthStabilizer = ReconstructBulbDepth.Stabilizer()
    private var slots: [Slot] = []
    private var history: MTLTexture?
    private var stableRange: MTLBuffer?
    private var statistics: MTLBuffer?
    private var historyGeneration: UInt64?
    private var nextSurfaceSequence: UInt64 = 1
    private var lastSubmittedDraw: DrawKey?
    @MainActor private var pendingLivePhoto: (id:UUID, continuation:CheckedContinuation<CapturedLivePhoto,Error>)?
    @MainActor private var livePhotoRendering = false
    @MainActor private var liveVideo: LiveVideoRecorder?
    private let photoWriter = DispatchQueue(label:"lightstudio.live-photo-writer",qos:.userInitiated)
    var onPresented: ((FramePacket, Double) -> Void)?
    var onBenchmarkPresentation: ((FramePacket, FrameGeometry?, Double, TimeInterval) -> Void)?
    var onPostprocessGPU: ((FramePacket, Double) -> Void)?
    private var measured: [String: UInt64] = ["postprocessSubmissionCount": 0, "postprocessCompletionCount": 0,
                                             "postprocessBusyDropCount": 0, "postprocessStaleDropCount": 0,
                                             "displaySubmissionCount": 0, "presentedDrawCount": 0,
                                             "deduplicatedDrawCount": 0, "simulatorCompletionPresentationCount": 0,
                                             "postprocessErrorCount": 0, "postprocessPoolBusyDropCount": 0,
                                             "rawDepthCPUReadbacks": 0, "rawDepthCPUCopyBytes": 0]
    var diagnostics: [String: UInt64] {
        lock.lock(); defer { lock.unlock() }
        var result = measured; result["allocatedSurfaceCount"] = UInt64(slots.count)
        #if targetEnvironment(simulator)
        result["presentationUsesCommandCompletion"] = 1
        result["presentationUsesDrawablePresentedTime"] = 0
        #else
        result["presentationUsesCommandCompletion"] = 0
        result["presentationUsesDrawablePresentedTime"] = 1
        #endif
        return result
    }

    init(device: MTLDevice, resourceBundle: Bundle, shaderLibrary: MTLLibrary? = nil) throws {
        self.device = device
        guard let queue = device.makeCommandQueue() else { throw Failure.unavailable }
        self.queue = queue
        var cache: CVMetalTextureCache?
        guard CVMetalTextureCacheCreate(kCFAllocatorDefault, nil, device, nil, &cache) == kCVReturnSuccess,
              let cache else { throw Failure.unavailable }
        self.cache = cache
        let library = try shaderLibrary ?? device.makeLibrary(URL: RelightResources.shaderLibraryURL(in: resourceBundle))
        var states: [String: MTLComputePipelineState] = [:]
        for name in ["reconstructRangeReset", "reconstructRangeReduce", "reconstructHistogram",
                     "reconstructRangeFinalize", "reconstructNormalize", "reconstructSurface"] {
            guard let function = library.makeFunction(name: name) else { throw Failure.unavailable }
            states[name] = try device.makeComputePipelineState(function: function)
        }
        pipelines = states
        let descriptor = MTLRenderPipelineDescriptor()
        descriptor.vertexFunction = library.makeFunction(name: "relightFullscreenVertex")
        descriptor.fragmentFunction = library.makeFunction(name: "reconstructFragment")
        descriptor.colorAttachments[0].pixelFormat = .bgra8Unorm
        renderPipeline = try device.makeRenderPipelineState(descriptor: descriptor)
    }

    func reset(generation: UInt64) {
        lock.lock(); defer { lock.unlock() }
        self.generation = generation
        latest = nil
        bulbDepthStabilizer.reset()
        historyGeneration = nil
        lastSubmittedDraw = nil
    }

    func invalidateDraw() {
        lock.lock(); lastSubmittedDraw = nil; lock.unlock()
    }

    @MainActor func captureLivePhoto() async throws -> CapturedLivePhoto {
        guard pendingLivePhoto == nil, liveVideo == nil else { throw RelightError(code:"LIVE_CAPTURE_BUSY",message:"请先完成当前拍摄。") }
        let id=UUID()
        return try await withCheckedThrowingContinuation { continuation in
            pendingLivePhoto=(id,continuation)
            invalidateDraw()
            Task { @MainActor [weak self] in
                try? await Task.sleep(for:.seconds(4))
                self?.finishLivePhoto(id,.failure(RelightError(code:"LIVE_PHOTO_NOT_READY",message:"相机画面尚未就绪，请稳住手机后重试。")))
            }
        }
    }

    @MainActor private func finishLivePhoto(_ id:UUID,_ result:Result<CapturedLivePhoto,Error>) {
        guard let pendingLivePhoto,pendingLivePhoto.id == id else {
            if case .success(let photo)=result { try? FileManager.default.removeItem(at:photo.url) }
            return
        }
        self.pendingLivePhoto=nil; livePhotoRendering=false
        pendingLivePhoto.continuation.resume(with:result)
    }

    @MainActor func startLiveVideo(width:Int,height:Int) throws {
        guard pendingLivePhoto == nil, liveVideo == nil else { throw RelightError(code:"LIVE_CAPTURE_BUSY",message:"请先完成当前拍摄。") }
        liveVideo=try LiveVideoRecorder(width:width,height:height)
        invalidateDraw()
    }

    @MainActor func stopLiveVideo() async throws -> URL {
        guard let liveVideo else { throw RelightError(code:"LIVE_VIDEO_NOT_RECORDING",message:"当前没有正在录制的视频。") }
        self.liveVideo=nil
        await drain()
        return try await liveVideo.finish()
    }

    @MainActor func cancelLiveCapture() {
        if let pendingLivePhoto { finishLivePhoto(pendingLivePhoto.id,.failure(RelightError(code:"LIVE_PHOTO_INTERRUPTED",message:"相机会话已中断，请重新拍照。"))) }
        liveVideo?.cancel(); liveVideo=nil
    }

    /// The owner stops submissions and draw scheduling before awaiting this
    /// barrier when handing the native layer to another backend.
    func drain() async {
        await withCheckedContinuation { continuation in
            guard let command = queue.makeCommandBuffer() else { continuation.resume(); return }
            command.addCompletedHandler { _ in continuation.resume() }
            command.commit()
        }
    }

    /// Every producer wait is honored on the same command buffer. The release
    /// fence follows the final raw read; the surface snapshot has separate storage.
    func submitTexture(_ depthTexture: MTLTexture, frame: FramePacket,
                       modelToImage: simd_float3x3, validModelRect: CGRect,
                       generation: UInt64, waits: [ReconstructGPUFence] = [],
                       release: ReconstructGPUFence? = nil,
                       completion: @escaping (Result<Void, Error>) -> Void) {
        let context = PostprocessContext(frameID: frame.geometry.id, generation: generation,
                                         texture: "\(depthTexture.width)x\(depthTexture.height),format=\(depthTexture.pixelFormat.rawValue),storage=\(depthTexture.storageMode.rawValue),device=\(depthTexture.device.registryID)")
        lock.lock()
        guard self.generation == generation, !computeBusy else {
            let error: Failure = self.generation == generation ? .busy : .stale
            measured[self.generation == generation ? "postprocessBusyDropCount" : "postprocessStaleDropCount", default: 0] += 1
            lock.unlock(); reject(ProcessingError(stage: "accept depth submission", context: context, underlying: error),
                                  waits: waits, release: release, completion: completion); return
        }
        computeBusy = true
        measured["postprocessSubmissionCount", default: 0] += 1
        let origin = SIMD2(max(0, Int(ceil(validModelRect.minX))), max(0, Int(ceil(validModelRect.minY))))
        let end = SIMD2(min(depthTexture.width, Int(ceil(validModelRect.maxX))),
                        min(depthTexture.height, Int(ceil(validModelRect.maxY))))
        let validSize = SIMD2(end.x - origin.x, end.y - origin.y)
        // Keep the full model grid, including explicitly invalid letterbox
        // texels. This preserves the web path's UV Jacobian and interpolation.
        let size = SIMD2(depthTexture.width, depthTexture.height)
        var stage = "validate raw texture and model rectangle"
        do {
            guard depthTexture.pixelFormat == .r16Float || depthTexture.pixelFormat == .r32Float else { throw Failure.depthFormat }
            guard depthTexture.device.registryID == device.registryID else { throw Failure.depthDevice }
            guard validSize.x > 0, validSize.y > 0 else { throw Failure.unavailable }
            let resized = history?.width != size.x || history?.height != size.y
            if resized {
                stage = "allocate full-model R32Float temporal history"
                history = try makeTexture(.r32Float, size: size)
                historyGeneration = nil
                // Old slots remain bounded while existing draws retain them.
                slots.removeAll { !$0.occupied }
            }
            guard let history else { throw Failure.unavailable }
            stage = "allocate range and histogram buffers"
            if stableRange == nil { stableRange = device.makeBuffer(length: 16, options: .storageModePrivate) }
            if statistics == nil { statistics = device.makeBuffer(length: 259 * 4, options: .storageModePrivate) }
            guard let stableRange, let statistics else { throw Failure.unavailable }
            let slot: Slot
            stage = "acquire bounded immutable surface snapshot"
            if let available = slots.first(where: { !$0.occupied && $0.texture.width == size.x && $0.texture.height == size.y }) {
                slot = available
            } else {
                // Three immutable surfaces cover latest, active draw and next compute.
                slots.removeAll { !$0.occupied && ($0.texture.width != size.x || $0.texture.height != size.y) }
                guard slots.count < 3 else { measured["postprocessPoolBusyDropCount", default: 0] += 1; throw Failure.busy }
                stage = "allocate RGBA16Float surface snapshot"
                slot = Slot(try makeTexture(.rgba16Float, size: size)); slots.append(slot)
            }
            slot.occupied = true
            let inverseDisplay = frame.imageMode ? CGAffineTransform.identity : frame.displayTransform.inverted()
            let displayToImage = simd_float3x3(columns: (SIMD3(Float(inverseDisplay.a), Float(inverseDisplay.b), 0),
                                                        SIMD3(Float(inverseDisplay.c), Float(inverseDisplay.d), 0),
                                                        SIMD3(Float(inverseDisplay.tx), Float(inverseDisplay.ty), 1)))
            let imageUVToPixel = simd_float3x3(columns: (SIMD3(Float(frame.geometry.imageWidth), 0, 0),
                                                         SIMD3(0, Float(frame.geometry.imageHeight), 0), SIMD3(-0.5, -0.5, 1)))
            let modelPixelToSurface = simd_float3x3(columns: (SIMD3(1 / Float(size.x), 0, 0), SIMD3(0, 1 / Float(size.y), 0),
                                                              SIMD3(0.5 / Float(size.x), 0.5 / Float(size.y), 1)))
            let surfaceFromDisplay = modelPixelToSurface * simd_inverse(modelToImage) * imageUVToPixel * displayToImage
            let contentRect = SIMD4(Float(origin.x) / Float(size.x), Float(origin.y) / Float(size.y),
                                    Float(end.x) / Float(size.x), Float(end.y) / Float(size.y))
            let sequence = nextSurfaceSequence; nextSurfaceSequence &+= 1
            let snapshot = Snapshot(slot: slot, frame: frame, sequence: sequence, surfaceFromDisplay: surfaceFromDisplay, contentRect: contentRect) { [weak self, weak slot] in
                guard let self, let slot else { return }
                self.lock.lock(); slot.occupied = false; self.lock.unlock()
            }
            var params = DepthUniforms(size: SIMD2(UInt32(size.x), UInt32(size.y)),
                                       origin: SIMD2(UInt32(origin.x), UInt32(origin.y)),
                                       reset: historyGeneration == generation ? 0 : 1,
                                       validEnd: SIMD3(UInt32(end.x), UInt32(end.y), 0))
            stage = "create postprocess command buffer"
            let commandDescriptor = MTLCommandBufferDescriptor()
            commandDescriptor.errorOptions = .encoderExecutionStatus
            guard let command = queue.makeCommandBuffer(descriptor: commandDescriptor) else { throw Failure.unavailable }
            command.label = "Dense depth frame=\(frame.geometry.id) generation=\(generation)"
            for wait in waits { command.encodeWaitForEvent(wait.event, value: wait.value) }
            for name in ["reconstructRangeReset", "reconstructRangeReduce", "reconstructHistogram",
                         "reconstructRangeFinalize", "reconstructNormalize", "reconstructSurface"] {
                stage = "encode \(name)"
                guard let pipeline = pipelines[name], let encoder = command.makeComputeCommandEncoder() else {
                    throw Failure.unavailable
                }
                encoder.label = name
                encoder.setComputePipelineState(pipeline)
                encoder.setBytes(&params, length: MemoryLayout<DepthUniforms>.stride, index: 0)
                encoder.setBuffer(statistics, offset: 0, index: 1)
                encoder.setBuffer(stableRange, offset: 0, index: 2)
                encoder.setTexture(depthTexture, index: 0)
                encoder.setTexture(history, index: 1)
                encoder.setTexture(slot.texture, index: 2)
                if name == "reconstructRangeReset" {
                    encoder.dispatchThreads(MTLSize(width: 256, height: 1, depth: 1), threadsPerThreadgroup: MTLSize(width: 256, height: 1, depth: 1))
                } else if name == "reconstructRangeFinalize" {
                    encoder.dispatchThreads(MTLSize(width: 1, height: 1, depth: 1), threadsPerThreadgroup: MTLSize(width: 1, height: 1, depth: 1))
                } else {
                    encoder.dispatchThreads(MTLSize(width: size.x, height: size.y, depth: 1),
                                            threadsPerThreadgroup: MTLSize(width: 8, height: 8, depth: 1))
                }
                encoder.endEncoding()
            }
            // Same-source-frame sparse evidence only. A bounded gather runs once
            // per completed surface, before publication; display redraws never read it.
            let bulbLocations = frame.productReconstructAR ? ReconstructBulbDepth.locations(frame:frame,
                surfaceFromDisplay:surfaceFromDisplay,size:size,contentRect:contentRect) : []
            let bulbSampleCount = bulbLocations.count >= 8 ? bulbLocations.count : 0
            var bulbReadback: MTLBuffer?
            if frame.productReconstructAR,
               let buffer = device.makeBuffer(length:(bulbSampleCount+1)*256,options:.storageModeShared),
               let gather = command.makeBlitCommandEncoder() {
                gather.label = "Bounded same-frame AR bulb scale samples and normalization"
                for index in 0..<bulbSampleCount {
                    let location = bulbLocations[index]
                    gather.copy(from:slot.texture,sourceSlice:0,sourceLevel:0,
                        sourceOrigin:MTLOrigin(x:location.pixel.x,y:location.pixel.y,z:0),
                        sourceSize:MTLSize(width:1,height:1,depth:1),to:buffer,
                        destinationOffset:index*256,destinationBytesPerRow:256,destinationBytesPerImage:256)
                }
                // Eight metadata bytes authorize a brief fit hold only while the
                // new surface still has the same displayed disparity coordinate.
                gather.copy(from:stableRange,sourceOffset:0,to:buffer,destinationOffset:bulbSampleCount*256,size:8)
                gather.endEncoding(); bulbReadback = buffer
            }
            if let release { command.encodeSignalEvent(release.event, value: release.value) }
            historyGeneration = generation
            lock.unlock()
            command.addCompletedHandler { [self, snapshot, frame, depthTexture, bulbReadback] result in
                withExtendedLifetime((frame, depthTexture)) {
                    // Metal completion callbacks are off the main thread. Invalid
                    // texels or insufficient metric evidence produce relative Z.
                    var candidate: ReconstructBulbDepth.Fit?
                    var normalizationRange = SIMD2<Float>.zero
                    if result.status == .completed, let bulbReadback {
                        let observations = (0..<bulbSampleCount).map { index in
                            let disparity = Float(bulbReadback.contents().advanced(by:index*256).assumingMemoryBound(to:Float16.self)[3])
                            return ReconstructBulbDepth.Observation(disparity:disparity,cameraDepthM:bulbLocations[index].cameraDepthM)
                        }
                        candidate = ReconstructBulbDepth.fit(observations)
                        normalizationRange = bulbReadback.contents().advanced(by:bulbSampleCount*256).load(as:SIMD2<Float>.self)
                    }
                    lock.lock()
                    let accepted = self.generation == generation
                    if result.status == .completed {
                        measured["postprocessCompletionCount", default: 0] += 1
                        if bulbReadback != nil {
                            measured["bulbDepthSurfaceSampleCount",default:0] += UInt64(bulbSampleCount)
                            measured["bulbDepthSurfaceReadbackBytes",default:0] += UInt64(bulbSampleCount*8)
                            measured["bulbDepthRangeReadbackBytes",default:0] += 8
                        }
                    }
                    if accepted, result.status == .completed {
                        if frame.productReconstructAR {
                            let resolution = bulbDepthStabilizer.resolve(candidate:candidate,context:.init(
                                epoch:frame.geometry.epoch,generation:generation,frameID:frame.geometry.id,
                                timestamp:frame.geometry.timestamp,cameraToWorld:frame.geometry.cameraToWorld,
                                normalizationRange:normalizationRange,trackingNormal:frame.trackingNormal))
                            snapshot.bulbDepthFit = resolution.fit
                            measured["bulbDepthFitHeld"] = resolution.held ? 1 : 0
                            measured["bulbDepthFitEvidenceFrameID"] = resolution.evidenceFrameID ?? 0
                            if resolution.held { measured["bulbDepthHeldFrameCount",default:0] += 1 }
                            measured["bulbDepthSourceFrameID"] = frame.geometry.id
                            measured["bulbDepthFitAvailable"] = snapshot.bulbDepthFit == nil ? 0 : 1
                            measured[snapshot.bulbDepthFit == nil ? "bulbDepthRelativeFrameCount" : "bulbDepthFittedFrameCount", default:0] += 1
                            measured["bulbDepthInlierCount"] = UInt64(snapshot.bulbDepthFit?.inlierCount ?? 0)
                        }
                        latest = snapshot
                    }
                    else if accepted { historyGeneration = nil }
                    if result.status != .completed { measured["postprocessErrorCount", default: 0] += 1 }
                    computeBusy = false
                    lock.unlock()
                    if result.status != .completed {
                        completion(.failure(ProcessingError(stage: "execute range/histogram/history/surface GPU commands", context: context,
                                                            underlying: result.error ?? Failure.commandFailed)))
                    }
                    else if !accepted { completion(.failure(ProcessingError(stage: "publish completed surface", context: context, underlying: Failure.stale))) }
                    else {
                        onPostprocessGPU?(frame, max(0, result.gpuEndTime - result.gpuStartTime) * 1000)
                        completion(.success(()))
                    }
                }
            }
            command.commit()
        } catch {
            // No command was committed: a busy slot/drop must not reset the
            // previous valid temporal history. GPU execution failures reset it
            // in the completed handler above.
            computeBusy = false
            let detailed = ProcessingError(stage: stage, context: context, underlying: error)
            if !(detailed.errorUserInfo["ReconstructRecoverableDrop"] as? Bool ?? false) { measured["postprocessErrorCount", default: 0] += 1 }
            lock.unlock(); reject(detailed, waits: waits, release: release, completion: completion)
        }
    }

    private func reject(_ error: ProcessingError, waits: [ReconstructGPUFence], release: ReconstructGPUFence?,
                        completion: @escaping (Result<Void, Error>) -> Void) {
        guard let release else { completion(.failure(error)); return }
        guard let command = queue.makeCommandBuffer() else {
            completion(.failure(ProcessingError(stage: "allocate rejected-output fence release", context: error.context, underlying: Failure.unavailable))); return
        }
        command.label = "Release rejected dense producer output after its fences"
        for wait in waits { command.encodeWaitForEvent(wait.event, value: wait.value) }
        command.encodeSignalEvent(release.event, value: release.value)
        command.addCompletedHandler { completed in
            if completed.status == .completed { completion(.failure(error)) }
            else {
                completion(.failure(ProcessingError(stage: "execute rejected-output producer wait/release", context: error.context,
                                                    underlying: completed.error ?? Failure.commandFailed)))
            }
        }
        command.commit()
    }

    /// Returns the packet scheduled for display; onPresented confirms drawable presentation.
    /// Before a surface exists this uses the real camera-only pass.
    @discardableResult
    @MainActor func draw(in view: MTKView, state: RenderState, timing: String, showBulbs: Bool,
              viewport: CGSize) -> FramePacket? {
        guard drawing.wait(timeout: .now()) == .success else { return nil }
        var submitted = false
        defer { if !submitted { drawing.signal() } }
        lock.lock(); let snapshot = latest; let currentGeneration = generation; lock.unlock()
        guard let live = state.frame else { return nil }
        let validSnapshot = snapshot.flatMap { $0.frame.geometry.epoch == state.epoch ? $0 : nil }
        let frame = live.imageMode ? live : ((state.productPreview || timing == "matched") ? (validSnapshot?.frame ?? live) : live)
        do {
            let projected = ReconstructProjection.lamps(frame: frame, state: state, viewport: viewport)
            let lamps = Array(projected.prefix(8))
            let productAR = state.productPreview && !frame.imageMode
            let capturing = pendingLivePhoto != nil || liveVideo != nil
            let bodyHints = state.productPreview && showBulbs && !capturing && state.mode == .relight
            let gpuLamps = lamps.map { lamp in
                GPULamp(lamp,
                        editorHint:bodyHints ? (lamp.lightId == state.activeLightId ? 2 : 1) : 0)
            }
            let key = DrawKey(view: ObjectIdentifier(view), viewport: viewport, drawableSize: view.drawableSize,
                              generation: currentGeneration, epoch: frame.geometry.epoch, frameID: frame.geometry.id,
                              surfaceSequence: validSnapshot?.sequence ?? 0, mode: state.mode.rawValue,
                              showBulbs: showBulbs, ambientExposure: state.ambientExposure, productAR: productAR, lamps: gpuLamps)
            lock.lock()
            let unchanged = lastSubmittedDraw == key
            if unchanged { measured["deduplicatedDrawCount", default: 0] += 1 }
            lock.unlock()
            guard !unchanged else { return nil }
            let camera = try cameraTextures(frame.image)
            guard let drawable = view.currentDrawable, let pass = view.currentRenderPassDescriptor,
                  let command = queue.makeCommandBuffer(), let encoder = command.makeRenderCommandEncoder(descriptor: pass) else { return nil }
            let inverse = frame.displayTransform.inverted()
            let displayToImage = simd_float3x3(columns: (SIMD3(Float(inverse.a), Float(inverse.b), 0),
                                                        SIMD3(Float(inverse.c), Float(inverse.d), 0),
                                                        SIMD3(Float(inverse.tx), Float(inverse.ty), 1)))
            let canonicalPhoto=frame.imageMode && state.productPreview
            let surfaceFromDisplay = validSnapshot.map {
                frame.imageMode && !canonicalPhoto ? $0.surfaceFromDisplay * displayToImage : $0.surfaceFromDisplay
            } ?? matrix_identity_float3x3
            let short = max(1, min(Float(viewport.width), Float(viewport.height)))
            var uniforms = DrawUniforms(displayToImage: displayToImage, surfaceFromDisplay: surfaceFromDisplay,
                                        color: try colorUniforms(frame.image),
                                        aspect: canonicalPhoto ? ReconstructProjection.aspect(CGSize(width:frame.geometry.imageWidth,height:frame.geometry.imageHeight)) : SIMD2(Float(viewport.width) / short, Float(viewport.height) / short),
                                        mode: UInt32(capturing ? RenderMode.relight.rawValue : state.mode.rawValue), lightCount: UInt32(state.lightingEnabled ? lamps.count : 0),
                                        hasDepth: validSnapshot == nil ? 0 : 1, showBulbs: showBulbs && !capturing ? 1 : 0,
                                        viewportSize: SIMD2(Float(drawable.texture.width), Float(drawable.texture.height)),
                                        look: SIMD4(state.ambientExposure, 0.85, 0.22, 0.7), effects: SIMD4(0.55, 1, 1, canonicalPhoto ? 1 : 0),
                                        contentRect: validSnapshot?.contentRect ?? SIMD4(0, 0, 1, 1),
                                        tileRect: SIMD4(0, 0, 1, 1), cameraRect: SIMD4(0, 0, 1, 1))
            if productAR {
                uniforms.cameraRayFromDisplay = ReconstructProjection.cameraRayFromDisplay(frame:frame)
                uniforms.displayFromCamera = simd_inverse(uniforms.cameraRayFromDisplay)
                let fit = validSnapshot?.bulbDepthFit
                uniforms.depthMapping = SIMD4(fit?.slope ?? 0,fit?.intercept ?? 0,fit == nil ? 0 : 1,1)
            }
            encoder.setRenderPipelineState(renderPipeline)
            encoder.setFragmentBytes(&uniforms, length: MemoryLayout<DrawUniforms>.stride, index: 0)
            if gpuLamps.isEmpty {
                var zero = GPULamp.zero
                encoder.setFragmentBytes(&zero, length: MemoryLayout<GPULamp>.stride, index: 1)
            } else {
                gpuLamps.withUnsafeBytes { encoder.setFragmentBytes($0.baseAddress!, length: $0.count, index: 1) }
            }
            encoder.setFragmentTexture(camera.y, index: 0)
            encoder.setFragmentTexture(camera.cbcr, index: 1)
            encoder.setFragmentTexture(validSnapshot?.slot.texture ?? camera.y, index: 2)
            encoder.drawPrimitives(type: .triangle, vertexStart: 0, vertexCount: 3)
            encoder.endEncoding()
            var photoSubmission:(id:UUID,texture:MTLTexture)?
            var videoSubmission:(recorder:LiveVideoRecorder,target:LiveVideoTarget)?
            var captureCommitted=false
            defer {
                if !captureCommitted {
                    if let photoSubmission { finishLivePhoto(photoSubmission.id,.failure(Failure.commandFailed)) }
                    if let videoSubmission { videoSubmission.recorder.discard(videoSubmission.target) }
                }
            }
            if let pendingLivePhoto,!livePhotoRendering {
                let descriptor=MTLTextureDescriptor.texture2DDescriptor(pixelFormat:.bgra8Unorm,
                    width:drawable.texture.width,height:drawable.texture.height,mipmapped:false)
                descriptor.storageMode = .shared; descriptor.usage = .shaderRead
                if let texture=device.makeTexture(descriptor:descriptor),let blit=command.makeBlitCommandEncoder() {
                    blit.copy(from:drawable.texture,to:texture);blit.endEncoding()
                    livePhotoRendering=true;photoSubmission=(pendingLivePhoto.id,texture)
                }
            } else if let liveVideo,
                      let target=liveVideo.target(width:drawable.texture.width,height:drawable.texture.height,
                                                  cache:cache,now:CACurrentMediaTime()) {
                if let blit=command.makeBlitCommandEncoder() {
                    blit.copy(from:drawable.texture,sourceSlice:0,sourceLevel:0,
                        sourceOrigin:MTLOrigin(),sourceSize:MTLSize(width:target.texture.width,height:target.texture.height,depth:1),
                        to:target.texture,destinationSlice:0,destinationLevel:0,destinationOrigin:MTLOrigin())
                    blit.endEncoding()
                    videoSubmission=(liveVideo,target)
                } else { liveVideo.discard(target) }
            }
            let presentation = PresentationRecord { [self, frame, validSnapshot] milliseconds, presentedAt in
                lock.lock()
                let accepted = generation == currentGeneration
                if accepted { measured["presentedDrawCount", default: 0] += 1 }
                lock.unlock()
                if accepted {
                    var displayed = frame
                    if productAR, let snapshot = validSnapshot, snapshot.frame.geometry.id == frame.geometry.id {
                        displayed.sampleDisplayedAxialDepth = { [weak self, snapshot] uv in
                            guard let self,
                                  let disparity = await self.sampleDisparity(at: uv, snapshot: snapshot,
                                      generation: currentGeneration, requireLatest: false) else { return nil }
                            return ReconstructBulbDepth.distanceM(disparity: disparity, fit: snapshot.bulbDepthFit)
                        }
                    }
                    onPresented?(displayed, milliseconds)
                    onBenchmarkPresentation?(frame, validSnapshot?.frame.geometry, milliseconds, presentedAt)
                }
            }
            #if !targetEnvironment(simulator)
            drawable.addPresentedHandler { [validSnapshot, camera, frame, presentation] drawable in
                withExtendedLifetime((validSnapshot, camera, frame)) { presentation.didPresent(drawable.presentedTime) }
            }
            #endif
            command.present(drawable)
            command.label = "Dense reconstruct native display"
            command.addCompletedHandler { [self, validSnapshot, camera, frame, photoSubmission, videoSubmission] completed in
                withExtendedLifetime((validSnapshot, camera, frame)) {
                    drawing.signal()
                    if let photoSubmission {
                        if completed.status == .completed {
                            photoWriter.async { [self] in
                                let result=Result { CapturedLivePhoto(url:try writeLiveJPEG(photoSubmission.texture),effectApplied:validSnapshot != nil && !gpuLamps.isEmpty) }
                                Task { @MainActor in finishLivePhoto(photoSubmission.id,result) }
                            }
                        } else { Task { @MainActor in finishLivePhoto(photoSubmission.id,.failure(Failure.commandFailed)) } }
                    }
                    if let videoSubmission {
                        if completed.status == .completed { videoSubmission.recorder.append(videoSubmission.target) }
                        else { videoSubmission.recorder.discard(videoSubmission.target) }
                    }
                    if completed.status == .completed {
                        #if targetEnvironment(simulator)
                        // Simulator CAMetalDrawable omits the presentation API.
                        // Record completion explicitly; never label it as a
                        // physical-device drawable presentation timestamp.
                        lock.lock(); measured["simulatorCompletionPresentationCount", default: 0] += 1; lock.unlock()
                        presentation.didPresent(CACurrentMediaTime())
                        #endif
                        presentation.didComplete(max(0, completed.gpuEndTime - completed.gpuStartTime) * 1000)
                    } else {
                        lock.lock()
                        if lastSubmittedDraw == key { lastSubmittedDraw = nil }
                        lock.unlock()
                    }
                }
            }
            lock.lock()
            guard generation == currentGeneration else { lock.unlock(); return nil }
            lastSubmittedDraw = key
            measured["displaySubmissionCount", default: 0] += 1
            lock.unlock()
            submitted = true; captureCommitted=true; command.commit(); return frame
        } catch { return nil }
    }

    /// Image aiming reads one reconstructed texel; AR aiming matches the display
    /// sampler's bilinear footprint. No depth inference or full-frame CPU copy.
    func imageSurfaceZ(at uv: SIMD2<Float>, epoch: UInt64) async -> Float? {
        lock.lock()
        let snapshot = latest, token = generation
        lock.unlock()
        guard let snapshot, snapshot.frame.imageMode, snapshot.frame.geometry.epoch == epoch,
              let disparity = await sampleDisparity(at: uv, snapshot: snapshot, generation: token, requireLatest: true) else { return nil }
        return -0.7 + 0.7 * disparity
    }

    private func sampleDisparity(at uv: SIMD2<Float>, snapshot: Snapshot, generation token: UInt64,
                                 requireLatest: Bool) async -> Float? {
        guard uv.x.isFinite, uv.y.isFinite, (0...1).contains(uv.x), (0...1).contains(uv.y) else { return nil }
        let model = snapshot.surfaceFromDisplay * SIMD3(uv, 1)
        guard model.x >= snapshot.contentRect.x, model.y >= snapshot.contentRect.y,
              model.x < snapshot.contentRect.z, model.y < snapshot.contentRect.w,
              let buffer = device.makeBuffer(length: 512, options: .storageModeShared),
              let command = queue.makeCommandBuffer(), let encoder = command.makeBlitCommandEncoder() else { return nil }
        let texture = snapshot.slot.texture
        // Normalized linear sampling uses texel centers, including clamp-to-edge.
        let last = SIMD2(texture.width - 1, texture.height - 1)
        let extent = SIMD2(Float(texture.width), Float(texture.height))
        let pixel = simd_clamp(SIMD2(model.x, model.y) * extent - (snapshot.frame.imageMode ? 0 : 0.5),
                               .zero, SIMD2<Float>(last))
        let x = Int(pixel.x), y = Int(pixel.y)
        let w = snapshot.frame.imageMode ? 1 : min(2, texture.width - x)
        let h = snapshot.frame.imageMode ? 1 : min(2, texture.height - y)
        let fraction = pixel - SIMD2(Float(x), Float(y))
        encoder.copy(from: texture, sourceSlice: 0, sourceLevel: 0,
            sourceOrigin: MTLOrigin(x: x, y: y, z: 0), sourceSize: MTLSize(width: w, height: h, depth: 1),
            to: buffer, destinationOffset: 0, destinationBytesPerRow: 256, destinationBytesPerImage: h * 256)
        encoder.endEncoding()
        return await withCheckedContinuation { continuation in
            command.addCompletedHandler { [self, snapshot, buffer] result in
                lock.lock()
                let accepted = generation == token && (!requireLatest || latest?.sequence == snapshot.sequence)
                if accepted { measured["explicitAimSurfaceSampleCount", default: 0] += 1 }
                lock.unlock()
                guard accepted, result.status == .completed else { continuation.resume(returning: nil); return }
                func disparity(_ column: Int, _ row: Int) -> Float {
                    Float(buffer.contents().advanced(by: row * 256 + column * 8).assumingMemoryBound(to: Float16.self)[3])
                }
                let top = simd_mix(disparity(0, 0), disparity(w - 1, 0), fraction.x)
                let bottom = simd_mix(disparity(0, h - 1), disparity(w - 1, h - 1), fraction.x)
                let value = simd_mix(top, bottom, fraction.y)
                continuation.resume(returning: value.isFinite && (0...1).contains(value) ? value : nil)
            }
            command.commit()
        }
    }

    /// Dedicated headless renderer: retains its immutable whole-image surface while
    /// only a bounded color/output tile is resident on the GPU. All UVs used for
    /// lighting, shadows, normals and dither remain whole-image coordinates.
    func renderPhotoTile(state: RenderState, outputSize: SIMD2<Int>, tile: CGRect,
                         colorImage: CVPixelBuffer, cameraRect: SIMD4<Float>) async throws -> Data {
        lock.lock(); let snapshot = latest; lock.unlock()
        guard let snapshot, let frame = state.frame, frame.imageMode,
              snapshot.frame.geometry.epoch == state.epoch else { throw Failure.stale }
        let width = Int(tile.width), height = Int(tile.height)
        let descriptor = MTLTextureDescriptor.texture2DDescriptor(pixelFormat: .bgra8Unorm,
            width: width, height: height, mipmapped: false)
        descriptor.storageMode = .private; descriptor.usage = [.renderTarget]
        let rowBytes = (width * 4 + 255) & ~255
        guard let target = device.makeTexture(descriptor: descriptor),
              let readback = device.makeBuffer(length: rowBytes * height, options: .storageModeShared),
              let command = queue.makeCommandBuffer() else { throw Failure.unavailable }
        // The preceding tile has finished readback before the exporter requests this tile.
        CVMetalTextureCacheFlush(cache, 0)
        let camera = try cameraTextures(colorImage)
        let lamps = Array(ReconstructProjection.lamps(frame: frame, state: state,
            viewport: CGSize(width: frame.geometry.imageWidth, height: frame.geometry.imageHeight)).prefix(8)).map { GPULamp($0) }
        let imageAspect = Float(frame.geometry.imageWidth) / Float(frame.geometry.imageHeight)
        var uniforms = DrawUniforms(displayToImage: matrix_identity_float3x3,
            surfaceFromDisplay: snapshot.surfaceFromDisplay, color: try colorUniforms(colorImage),
            aspect: SIMD2(max(1, imageAspect), max(1, 1 / imageAspect)),
            mode: UInt32(RenderMode.relight.rawValue), lightCount: UInt32(lamps.count), hasDepth: 1, showBulbs: 0,
            viewportSize: SIMD2(Float(outputSize.x), Float(outputSize.y)),
            look: SIMD4(state.ambientExposure, 0.85, 0.22, 0.7), effects: SIMD4(0.55, 1, 1, 1),
            contentRect: snapshot.contentRect,
            tileRect: SIMD4(Float(tile.minX) / Float(outputSize.x), Float(tile.minY) / Float(outputSize.y),
                           Float(width) / Float(outputSize.x), Float(height) / Float(outputSize.y)), cameraRect: cameraRect)
        let pass = MTLRenderPassDescriptor()
        pass.colorAttachments[0].texture = target
        pass.colorAttachments[0].loadAction = .dontCare; pass.colorAttachments[0].storeAction = .store
        guard let encoder = command.makeRenderCommandEncoder(descriptor: pass) else { throw Failure.unavailable }
        encoder.setRenderPipelineState(renderPipeline)
        encoder.setFragmentBytes(&uniforms, length: MemoryLayout<DrawUniforms>.stride, index: 0)
        if lamps.isEmpty {
            var zero = GPULamp.zero
            encoder.setFragmentBytes(&zero, length: MemoryLayout<GPULamp>.stride, index: 1)
        } else { lamps.withUnsafeBytes { encoder.setFragmentBytes($0.baseAddress!, length: $0.count, index: 1) } }
        encoder.setFragmentTexture(camera.y, index: 0); encoder.setFragmentTexture(camera.cbcr, index: 1)
        encoder.setFragmentTexture(snapshot.slot.texture, index: 2)
        encoder.drawPrimitives(type: .triangle, vertexStart: 0, vertexCount: 3); encoder.endEncoding()
        guard let blit = command.makeBlitCommandEncoder() else { throw Failure.unavailable }
        blit.copy(from: target, sourceSlice: 0, sourceLevel: 0, sourceOrigin: MTLOrigin(),
                  sourceSize: MTLSize(width: width, height: height, depth: 1), to: readback, destinationOffset: 0,
                  destinationBytesPerRow: rowBytes, destinationBytesPerImage: rowBytes * height)
        blit.endEncoding()
        return try await withCheckedThrowingContinuation { continuation in
            command.addCompletedHandler { [snapshot, camera, target, readback] completed in
                withExtendedLifetime((snapshot, camera, target)) {
                    guard completed.status == .completed else {
                        continuation.resume(throwing: completed.error ?? Failure.commandFailed); return
                    }
                    var data = Data(count: width * height * 4)
                    data.withUnsafeMutableBytes { bytes in
                        for row in 0..<height {
                            memcpy(bytes.baseAddress!.advanced(by: row * width * 4),
                                   readback.contents().advanced(by: row * rowBytes), width * 4)
                        }
                    }
                    continuation.resume(returning: data)
                }
            }
            command.label = "Immutable photo relight export tile"; command.commit()
        }
    }

    private func makeTexture(_ format: MTLPixelFormat, size: SIMD2<Int>) throws -> MTLTexture {
        let descriptor = MTLTextureDescriptor.texture2DDescriptor(pixelFormat: format, width: size.x, height: size.y, mipmapped: false)
        descriptor.storageMode = .private; descriptor.usage = [.shaderRead, .shaderWrite]
        guard let texture = device.makeTexture(descriptor: descriptor) else { throw Failure.unavailable }
        return texture
    }

    private func wrap(_ image: CVPixelBuffer, format: MTLPixelFormat, plane: Int, size: SIMD2<Int>) throws -> (MTLTexture, CVMetalTexture) {
        var wrapper: CVMetalTexture?
        guard CVMetalTextureCacheCreateTextureFromImage(kCFAllocatorDefault, cache, image, nil, format,
                                                        size.x, size.y, plane, &wrapper) == kCVReturnSuccess,
              let wrapper, let texture = CVMetalTextureGetTexture(wrapper) else { throw Failure.unavailable }
        return (texture, wrapper)
    }

    private func cameraTextures(_ image: CVPixelBuffer) throws -> Camera {
        if CVPixelBufferGetPixelFormatType(image) == kCVPixelFormatType_32BGRA {
            let rgb = try wrap(image, format: .bgra8Unorm, plane: 0, size: SIMD2(CVPixelBufferGetWidth(image), CVPixelBufferGetHeight(image)))
            return Camera(y: rgb.0, cbcr: rgb.0, wrappers: [rgb.1], image: image)
        }
        guard CVPixelBufferGetPlaneCount(image) == 2,
              [kCVPixelFormatType_420YpCbCr8BiPlanarFullRange, kCVPixelFormatType_420YpCbCr8BiPlanarVideoRange].contains(CVPixelBufferGetPixelFormatType(image)) else { throw Failure.cameraFormat }
        let y = try wrap(image, format: .r8Unorm, plane: 0, size: SIMD2(CVPixelBufferGetWidthOfPlane(image, 0), CVPixelBufferGetHeightOfPlane(image, 0)))
        let cbcr = try wrap(image, format: .rg8Unorm, plane: 1, size: SIMD2(CVPixelBufferGetWidthOfPlane(image, 1), CVPixelBufferGetHeightOfPlane(image, 1)))
        return Camera(y: y.0, cbcr: cbcr.0, wrappers: [y.1, cbcr.1], image: image)
    }

    private func colorUniforms(_ image: CVPixelBuffer) throws -> CameraColor {
        func attachment(_ key: CFString) -> String? { CVBufferCopyAttachment(image, key, nil) as? String }
        if CVPixelBufferGetPixelFormatType(image) == kCVPixelFormatType_32BGRA {
            return CameraColor(red: .zero, green: .zero, blue: .zero, sourceToSRGB: matrix_identity_float3x3, transfer: SIMD4(0, 0, 0, 1))
        }
        let matrix = attachment(kCVImageBufferYCbCrMatrixKey)
        let kr: Float = matrix == kCVImageBufferYCbCrMatrix_ITU_R_601_4 as String ? 0.299 : matrix == kCVImageBufferYCbCrMatrix_ITU_R_2020 as String ? 0.2627 : 0.2126
        let kb: Float = matrix == kCVImageBufferYCbCrMatrix_ITU_R_601_4 as String ? 0.114 : matrix == kCVImageBufferYCbCrMatrix_ITU_R_2020 as String ? 0.0593 : 0.0722
        let full = CVPixelBufferGetPixelFormatType(image) == kCVPixelFormatType_420YpCbCr8BiPlanarFullRange
        let ys: Float = full ? 1 : 255 / 219, cs: Float = full ? 1 : 255 / 224
        let offset: Float = full ? 0 : -16 / 219, center: Float = 128 / 255
        let rc = 2 * (1 - kr) * cs, bc = 2 * (1 - kb) * cs
        let gb = -2 * kb * (1 - kb) / (1 - kr - kb) * cs, gr = -2 * kr * (1 - kr) / (1 - kr - kb) * cs
        let transfer = attachment(kCVImageBufferTransferFunctionKey)
        if transfer == kCVImageBufferTransferFunction_ITU_R_2100_HLG as String || transfer == kCVImageBufferTransferFunction_SMPTE_ST_2084_PQ as String { throw Failure.unsupportedHDR }
        let code: Float = transfer == kCVImageBufferTransferFunction_Linear as String ? 2 :
            (transfer == kCVImageBufferTransferFunction_ITU_R_709_2 as String || transfer == kCVImageBufferTransferFunction_ITU_R_2020 as String ? 1 : 0)
        var primaries = matrix_identity_float3x3
        if attachment(kCVImageBufferColorPrimariesKey) == kCVImageBufferColorPrimaries_ITU_R_2020 as String {
            primaries = simd_float3x3(rows: [SIMD3(1.660491, -0.587641, -0.072850), SIMD3(-0.124550, 1.132900, -0.008349), SIMD3(-0.018151, -0.100579, 1.118730)])
        } else if attachment(kCVImageBufferColorPrimariesKey) == kCVImageBufferColorPrimaries_P3_D65 as String {
            primaries = simd_float3x3(rows: [SIMD3(1.224745, -0.224904, 0), SIMD3(-0.042058, 1.042081, 0), SIMD3(-0.019642, -0.078655, 1.098537)])
        }
        return CameraColor(red: SIMD4(ys, 0, rc, offset - rc * center), green: SIMD4(ys, gb, gr, offset - (gb + gr) * center),
                           blue: SIMD4(ys, bc, 0, offset - bc * center), sourceToSRGB: primaries, transfer: SIMD4(code, 0, 0, 0))
    }
}

private extension ReconstructMetal {
    final class PresentationRecord {
        private let lock = NSLock()
        private var gpuMilliseconds: Double?
        private var presentedAt: TimeInterval?
        private var delivered = false
        private let completion: (Double, TimeInterval) -> Void
        init(_ completion: @escaping (Double, TimeInterval) -> Void) { self.completion = completion }
        func didPresent(_ time: TimeInterval) { update(milliseconds: nil, presentedAt: time > 0 ? time : CACurrentMediaTime()) }
        func didComplete(_ milliseconds: Double) { update(milliseconds: milliseconds, presentedAt: nil) }
        private func update(milliseconds: Double?, presentedAt: TimeInterval?) {
            lock.lock()
            if let milliseconds { gpuMilliseconds = milliseconds }
            if let presentedAt { self.presentedAt = presentedAt }
            let deliver = self.presentedAt != nil && gpuMilliseconds != nil && !delivered
            if deliver { delivered = true }
            let value = gpuMilliseconds ?? 0
            let time = self.presentedAt ?? 0
            lock.unlock()
            if deliver { completion(value, time) }
        }
    }
    final class Slot { let texture: MTLTexture; var occupied = false; init(_ texture: MTLTexture) { self.texture = texture } }
    final class Snapshot {
        var bulbDepthFit: ReconstructBulbDepth.Fit?
        let slot: Slot; let frame: FramePacket; let sequence: UInt64; let surfaceFromDisplay: simd_float3x3; let contentRect: SIMD4<Float>; let release: () -> Void
        init(slot: Slot, frame: FramePacket, sequence: UInt64, surfaceFromDisplay: simd_float3x3, contentRect: SIMD4<Float>, release: @escaping () -> Void) {
            self.slot = slot; self.frame = frame; self.sequence = sequence; self.surfaceFromDisplay = surfaceFromDisplay; self.contentRect = contentRect; self.release = release
        }
        deinit { release() }
    }
    struct Camera { let y: MTLTexture; let cbcr: MTLTexture; let wrappers: [CVMetalTexture]; let image: CVPixelBuffer }
    struct CameraColor { var red, green, blue: SIMD4<Float>; var sourceToSRGB: simd_float3x3; var transfer: SIMD4<Float> }
    struct DepthUniforms { var size, origin: SIMD2<UInt32>; var reset: UInt32; var validEnd: SIMD3<UInt32> }
    struct DrawUniforms {
        var displayToImage, surfaceFromDisplay: simd_float3x3; var color: CameraColor; var aspect: SIMD2<Float>
        var mode, lightCount, hasDepth, showBulbs: UInt32; var viewportSize: SIMD2<Float>
        var look, effects: SIMD4<Float>
        var contentRect: SIMD4<Float>
        var tileRect, cameraRect: SIMD4<Float>
        var cameraRayFromDisplay = matrix_identity_float3x3
        var displayFromCamera = matrix_identity_float3x3
        var depthMapping = SIMD4<Float>.zero
    }
    struct DrawKey: Equatable {
        let view: ObjectIdentifier
        let viewport, drawableSize: CGSize
        let generation, epoch, frameID, surfaceSequence: UInt64
        let mode: Int
        let showBulbs: Bool
        let ambientExposure: Float
        let productAR: Bool
        let lamps: [GPULamp]
    }
    struct GPULamp: Equatable {
        var position, direction, right, up, colorIntensity, options: SIMD4<Float>
        var sample0, sample1, sample2, sample3, sample4, sample5, sample6, sample7, sample8: SIMD4<Float>
        static let zero = GPULamp(position: .zero, direction: .zero, right: .zero, up: .zero, colorIntensity: .zero, options: .zero,
                                  sample0: .zero, sample1: .zero, sample2: .zero, sample3: .zero, sample4: .zero, sample5: .zero, sample6: .zero, sample7: .zero, sample8: .zero)
        init(_ lamp: ReconstructLamp, bulbPlacement: ReconstructBulbDepth.Placement? = nil, editorHint: Float = 0) {
            self = .zero
            position = SIMD4(lamp.position, Float(lamp.kind)); direction = SIMD4(lamp.direction, lamp.coneAngleDeg * .pi / 360)
            // Reconstruct's right.w is a preview-only hint flag, never an emitter
            // dimension. Area dimensions stay in the nine projected samples.
            right = SIMD4(lamp.right, editorHint); up = SIMD4(lamp.up, 0)
            colorIntensity = SIMD4(lamp.color, max(0, lamp.intensity))
            // y: surface-compatible bulb Z; z: product AR visibility mapping on;
            // w: trusted same-frame sparse fit (0 is explicit relative fallback).
            options = SIMD4(lamp.softness,bulbPlacement?.surfaceZ ?? 0,bulbPlacement == nil ? 0 : 1,bulbPlacement?.fitted == true ? 1 : 0)
            var samples = (0..<9).map { index -> SIMD4<Float> in
                if index < lamp.samples.count { return SIMD4(lamp.samples[index], 0) }
                let x = Float(index % 3 - 1), y = Float(index / 3 - 1)
                let fallback = lamp.position + lamp.right * (x * 0.5) + lamp.up * (y * 0.5)
                return SIMD4(fallback, 0)
            }
            if editorHint > 0 && lamp.editorCorners.count == 4 {
                up.w = 1
                for index in 0..<4 {
                    samples[index*2].w = lamp.editorCorners[index].x
                    samples[index*2+1].w = lamp.editorCorners[index].y
                }
            }
            sample0 = samples[0]; sample1 = samples[1]; sample2 = samples[2]; sample3 = samples[3]; sample4 = samples[4]
            sample5 = samples[5]; sample6 = samples[6]; sample7 = samples[7]; sample8 = samples[8]
        }
        private init(position: SIMD4<Float>, direction: SIMD4<Float>, right: SIMD4<Float>, up: SIMD4<Float>, colorIntensity: SIMD4<Float>, options: SIMD4<Float>, sample0: SIMD4<Float>, sample1: SIMD4<Float>, sample2: SIMD4<Float>, sample3: SIMD4<Float>, sample4: SIMD4<Float>, sample5: SIMD4<Float>, sample6: SIMD4<Float>, sample7: SIMD4<Float>, sample8: SIMD4<Float>) {
            self.position = position; self.direction = direction; self.right = right; self.up = up; self.colorIntensity = colorIntensity; self.options = options
            self.sample0 = sample0; self.sample1 = sample1; self.sample2 = sample2; self.sample3 = sample3; self.sample4 = sample4; self.sample5 = sample5; self.sample6 = sample6; self.sample7 = sample7; self.sample8 = sample8
        }
    }
}
