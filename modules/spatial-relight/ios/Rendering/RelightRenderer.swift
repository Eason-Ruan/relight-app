import Foundation
@preconcurrency import MetalKit
@preconcurrency import CoreVideo
import QuartzCore
import simd

/// Both preprocessing and drawing use this queue. The CPU never waits for GPU completion.
final class RelightRenderer: NSObject, MTKViewDelegate, CameraPreprocessing, @unchecked Sendable {
    let device: MTLDevice
    private let queue: MTLCommandQueue
    private let exchange: FrameExchange
    private let onMetrics: (RendererMetrics) -> Void
    private let meshPipeline: MTLRenderPipelineState
    private let compositePipeline: MTLRenderPipelineState
    private let preprocessPipeline: MTLComputePipelineState
    private let lookPipeline: MTLComputePipelineState
    private let coveragePipeline: MTLComputePipelineState
    private let depthState: MTLDepthStencilState
    private let textureCache: CVMetalTextureCache
    private let profiler: PipelineProfiler
    private var probes: [GPUPassProbe] = []
    private var renderSequence = 0
    private let inputPools: [String: CVPixelBufferPool]
    private let inFlight = DispatchSemaphore(value: 3)
    private let statsLock = NSLock()
    private var freeCounters: [MTLBuffer]
    private var previousPresentedTime: TimeInterval?
    private var positionTexture: MTLTexture?
    private var normalTexture: MTLTexture?
    private var lookSurfaceTexture: MTLTexture?
    private var lookDiffuseTexture: MTLTexture?
    private var lookSpecularTexture: MTLTexture?
    private var depthTexture: MTLTexture?
    private var vertexBuffer: MTLBuffer?
    private var indexBuffer: MTLBuffer?
    private var indexCount = 0
    private var meshKey: MeshKey?
    private var previousDisplayTime: TimeInterval?
    private let selectableLayer = CAShapeLayer()
    private let planesLayer = CAShapeLayer()
    private let patchLayer = CAShapeLayer()
    private var cylinderLayer: CAShapeLayer?
    private var lampMarkers: [String: CAShapeLayer] = [:]
    @MainActor private weak var attachedView: MTKView?
    private let lifecycleLock = NSLock()
    private var suspended = true
    private var closed = false
    private var lifecycleGeneration: UInt64 = 0

    @MainActor init(exchange: FrameExchange, resourceBundle: Bundle, profiler: PipelineProfiler,
         onMetrics: @escaping (RendererMetrics) -> Void) throws {
        guard let device = MTLCreateSystemDefaultDevice(),
              let queue = device.makeCommandQueue() else { throw RenderError.unavailable }
        let library = try device.makeLibrary(URL: RelightResources.shaderLibraryURL(in: resourceBundle))
        self.device = device
        self.queue = queue
        self.exchange = exchange
        self.onMetrics = onMetrics
        queue.label = "Relight render and camera preprocessing"

        let mesh = MTLRenderPipelineDescriptor()
        mesh.label = "Metric world surface G-buffer"
        mesh.vertexFunction = library.makeFunction(name: "relightSurfaceVertex")
        mesh.fragmentFunction = library.makeFunction(name: "relightSurfaceFragment")
        mesh.colorAttachments[0].pixelFormat = .rgba16Float
        mesh.colorAttachments[1].pixelFormat = .rgba16Float
        mesh.depthAttachmentPixelFormat = .depth32Float
        meshPipeline = try device.makeRenderPipelineState(descriptor: mesh)

        let composite = MTLRenderPipelineDescriptor()
        composite.label = "Camera and additive light composite"
        composite.vertexFunction = library.makeFunction(name: "relightFullscreenVertex")
        composite.fragmentFunction = library.makeFunction(name: "relightCompositeFragment")
        composite.colorAttachments[0].pixelFormat = .bgra8Unorm
        compositePipeline = try device.makeRenderPipelineState(descriptor: composite)
        guard let preprocess = library.makeFunction(name: "relightPrepareCamera"),
              let coverage = library.makeFunction(name: "relightCountCoverage"),
              let look = library.makeFunction(name: "relightTypeGPULook") else {
            throw RenderError.unavailable
        }
        preprocessPipeline = try device.makeComputePipelineState(function: preprocess)
        coveragePipeline = try device.makeComputePipelineState(function: coverage)
        lookPipeline = try device.makeComputePipelineState(function: look)
        let depth = MTLDepthStencilDescriptor()
        depth.depthCompareFunction = .less
        depth.isDepthWriteEnabled = true
        guard let depthState = device.makeDepthStencilState(descriptor: depth) else {
            throw RenderError.unavailable
        }
        self.depthState = depthState

        var cache: CVMetalTextureCache?
        guard CVMetalTextureCacheCreate(kCFAllocatorDefault, nil, device, nil, &cache) == kCVReturnSuccess,
              let cache else { throw RenderError.unavailable }
        textureCache = cache
        var pools: [String: CVPixelBufferPool] = [:]
        for kind in DepthModelKind.allCases where !kind.isDepthART {
            let size = kind.inputSize
            var pool: CVPixelBufferPool?
            let attributes: [CFString: Any] = [
                kCVPixelBufferPixelFormatTypeKey: kCVPixelFormatType_32BGRA,
                kCVPixelBufferWidthKey: size.x, kCVPixelBufferHeightKey: size.y,
                kCVPixelBufferMetalCompatibilityKey: true,
                kCVPixelBufferIOSurfacePropertiesKey: [:] as [String: Any],
            ]
            guard CVPixelBufferPoolCreate(kCFAllocatorDefault,
                [kCVPixelBufferPoolMinimumBufferCountKey: 3] as CFDictionary,
                attributes as CFDictionary, &pool) == kCVReturnSuccess,
                let pool else { throw RenderError.unavailable }
            pools["\(size.x)x\(size.y)"] = pool
        }
        inputPools = pools
        freeCounters = try (0..<3).map { _ in
            guard let buffer = device.makeBuffer(length: MemoryLayout<UInt32>.stride,
                                                  options: .storageModeShared) else {
                throw RenderError.unavailable
            }
            return buffer
        }
        self.profiler = profiler
        super.init()
        probes = (0..<3).compactMap { _ in GPUPassProbe(device: device) }

    }

    /// Rebinds a preview without replacing the queue, inference input pools, or active renderer.
    @MainActor func attach(view: MTKView) {
        lifecycleLock.lock()
        let canAttach = !closed
        let shouldPause = suspended
        lifecycleLock.unlock()
        guard canAttach else { return }
        if let previous = attachedView, previous !== view { detach(view: previous) }
        attachedView = view
        view.device = device
        view.colorPixelFormat = .bgra8Unorm
        view.depthStencilPixelFormat = .invalid
        // Live photo/video copies the final drawable into an offscreen Metal target.
        view.framebufferOnly = false
        view.preferredFramesPerSecond = 60
        view.isPaused = shouldPause
        view.enableSetNeedsDisplay = false
        (view.layer as? CAMetalLayer)?.colorspace = CGColorSpace(name: CGColorSpace.sRGB)
        lampMarkers.values.forEach { $0.removeFromSuperlayer() }
        lampMarkers.removeAll()
        cylinderLayer?.removeFromSuperlayer();cylinderLayer=nil
        for (layer, color) in [(planesLayer, UIColor.systemCyan), (selectableLayer, UIColor.systemGreen), (patchLayer, UIColor.systemYellow)] {
            layer.fillColor = color.withAlphaComponent(layer === selectableLayer ? 0.32 : 0.13).cgColor
            layer.strokeColor = color.cgColor
            layer.lineWidth = layer === planesLayer ? 2 : 3
            layer.lineDashPattern = layer === planesLayer ? [6, 3] : nil
            view.layer.addSublayer(layer)
        }
        view.delegate = self
        previousDisplayTime = nil
    }

    @MainActor func detach(view: MTKView) {
        guard attachedView === view else { return }
        if view.delegate === self { view.delegate = nil }
        view.isPaused = true
        lampMarkers.values.forEach { $0.removeFromSuperlayer() }
        lampMarkers.removeAll()
        cylinderLayer?.removeFromSuperlayer();cylinderLayer=nil
        for layer in [planesLayer, selectableLayer, patchLayer] { layer.removeFromSuperlayer() }
        attachedView = nil
        lifecycleLock.lock()
        lifecycleGeneration &+= 1
        lifecycleLock.unlock()
    }

    @MainActor func suspend() {
        lifecycleLock.lock()
        suspended = true
        lifecycleGeneration &+= 1
        lifecycleLock.unlock()
        clearCalibration()
        attachedView?.isPaused = true
        lampMarkers.values.forEach { $0.isHidden = true }
    }

    @MainActor func resume() {
        lifecycleLock.lock()
        let canResume = !closed
        if canResume { suspended = false }
        lifecycleLock.unlock()
        guard canResume else { return }
        previousDisplayTime = nil
        statsLock.lock()
        previousPresentedTime = nil
        statsLock.unlock()
        attachedView?.isPaused = false
    }

    /// Submitted commands own their camera buffers, CVMetalTextures, and this renderer until completion.
    @MainActor func close() {
        lifecycleLock.lock()
        closed = true
        suspended = true
        lifecycleGeneration &+= 1
        lifecycleLock.unlock()
        if let view = attachedView { detach(view: view) }
        vertexBuffer = nil
        indexBuffer = nil
        positionTexture = nil
        normalTexture = nil
        lookSurfaceTexture = nil
        lookDiffuseTexture = nil
        lookSpecularTexture = nil
        depthTexture = nil
    }

    private func workGeneration() -> UInt64? {
        lifecycleLock.lock(); defer { lifecycleLock.unlock() }
        return !closed && !suspended ? lifecycleGeneration : nil
    }

    private func accepts(_ generation: UInt64) -> Bool {
        lifecycleLock.lock(); defer { lifecycleLock.unlock() }
        return !closed && !suspended && lifecycleGeneration == generation
    }

    func mtkView(_ view: MTKView, drawableSizeWillChange size: CGSize) {
        // Sized lazily in draw, so no texture currently in a command buffer is overwritten.
    }

    func draw(in view: MTKView) {
        // MTKView's automatic UIKit display loop delivers delegate draws on the main thread.
        MainActor.assumeIsolated { drawFrame(in: view) }
    }

    @MainActor var reconstructDraw: ((MTKView) -> Void)?

    @MainActor private func drawFrame(in view: MTKView) {
        guard attachedView === view, let generation = workGeneration() else { return }
        if let reconstructDraw {
            reconstructDraw(view)
            var state = exchange.read().renderingState
            if let frame = state.shownFrame {
                if let light = state.gestureLight, let index = state.lights.firstIndex(where: { $0.lightId == light.lightId }) { state.lights[index] = light }
                updateLampMarkers(view: view, frame: frame, state: state)
            } else { lampMarkers.values.forEach { $0.isHidden = true } }
            return
        }
        let now = ProcessInfo.processInfo.systemUptime
        let interval = previousDisplayTime.map { (now - $0) * 1_000 } ?? 0
        previousDisplayTime = now
        let state = exchange.read().renderingState
        guard let frame = state.frame else {
            clearCalibration(); lampMarkers.values.forEach { $0.isHidden = true }
            return
        }
        if state.mode == .calibration && frame.trackingNormal && frame.geometry.epoch == state.epoch {
            showCalibration(frame, in: view.bounds)
        } else if planesLayer.path != nil || patchLayer.path != nil {
            clearCalibration()
        }
        let cpu = profiler.begin(.renderCPU, frame: frame.geometry)
        defer { profiler.end(cpu) }
        renderSequence &+= 1
        statsLock.lock()
        let probe = renderSequence % 10 == 0 ? probes.popLast() : nil
        statsLock.unlock()
        var probeSubmitted = false
        defer { if !probeSubmitted, let probe { statsLock.lock(); probes.append(probe); statsLock.unlock() } }
        updateLampMarkers(view: view, frame: frame, state: state)
        let age = state.depth.map { max(0, now - $0.source.timestamp) }
        guard inFlight.wait(timeout: .now()) == .success else {
            reportSkipped(now, interval: interval, age: age)
            return
        }
        var submitted = false
        defer { if !submitted { inFlight.signal() } }
        do {
            let drawableSpan = profiler.begin(.drawableWait, frame: frame.geometry)
            let drawable = view.currentDrawable
            profiler.end(drawableSpan, succeeded: drawable != nil)
            guard let drawable, let command = queue.makeCommandBuffer() else {
                reportSkipped(now, interval: interval, age: age)
                return
            }
            let encoding = profiler.begin(.renderEncoding, frame: frame.geometry)
            defer { profiler.end(encoding) }
            command.label = "Relight preview"
            try resizeGBuffer(width: drawable.texture.width, height: drawable.texture.height,
                              needsLook: state.look == .typegpu && (state.mode == .relight || state.mode == .normals))
            guard let positions = positionTexture, let normals = normalTexture,
                  let depths = depthTexture, let lookSurface = lookSurfaceTexture,
                  let lookDiffuse = lookDiffuseTexture, let lookSpecular = lookSpecularTexture else { throw RenderError.unavailable }
            let camera = try cameraTextures(frame.image)
            var uniforms = try makeUniforms(frame: frame, state: state, age: age)
            let usable = uniforms.options.x > 0
            let lights = makeLightUniforms(frame: frame, state: state)
            if usable, let snapshot = state.depth { try updateMesh(snapshot) }

            let gbuffer = MTLRenderPassDescriptor()
            for (index, texture) in [positions, normals].enumerated() {
                gbuffer.colorAttachments[index].texture = texture
                gbuffer.colorAttachments[index].loadAction = .clear
                gbuffer.colorAttachments[index].storeAction = .store
                gbuffer.colorAttachments[index].clearColor = MTLClearColorMake(0, 0, 0, 0)
            }
            gbuffer.depthAttachment.texture = depths
            gbuffer.depthAttachment.loadAction = .clear
            gbuffer.depthAttachment.storeAction = .dontCare
            gbuffer.depthAttachment.clearDepth = 1
            probe?.attach(gbuffer, offset: 0)
            guard let surface = command.makeRenderCommandEncoder(descriptor: gbuffer) else {
                throw RenderError.unavailable
            }
            surface.label = "Reproject source mesh into current AR camera"
            if usable, indexCount > 0, let vertices = vertexBuffer, let indices = indexBuffer {
                surface.setRenderPipelineState(meshPipeline)
                surface.setDepthStencilState(depthState)
                surface.setCullMode(.none)
                surface.setVertexBuffer(vertices, offset: 0, index: 0)
                surface.setVertexBytes(&uniforms, length: MemoryLayout<FrameUniforms>.stride, index: 1)
                surface.drawIndexedPrimitives(type: .triangle, indexCount: indexCount,
                                              indexType: .uint32, indexBuffer: indices,
                                              indexBufferOffset: 0)
            }
            surface.endEncoding()

            if state.look == .typegpu && usable &&
                (state.mode == .normals || (state.mode == .relight && uniforms.options.z > 0)) {
                guard let look = command.makeComputeCommandEncoder() else { throw RenderError.unavailable }
                look.label = "TypeGPU half-resolution relief, contact AO and projected shadows"
                look.setComputePipelineState(lookPipeline)
                look.setTexture(positions, index: 0)
                look.setTexture(normals, index: 1)
                look.setTexture(lookSurface, index: 2)
                look.setTexture(lookDiffuse, index: 3)
                look.setTexture(lookSpecular, index: 4)
                look.setBytes(&uniforms, length: MemoryLayout<FrameUniforms>.stride, index: 0)
                lights.withUnsafeBytes { look.setBytes($0.baseAddress!, length: $0.count, index: 1) }
                dispatch(look, pipeline: lookPipeline, width: lookSurface.width, height: lookSurface.height)
                look.endEncoding()
            }

            let counter = takeCounter()
            guard let counter else { throw RenderError.busy }
            // This counter belongs to this submission until its completion handler returns it.
            counter.contents().storeBytes(of: UInt32(0), as: UInt32.self)
            let computePass = MTLComputePassDescriptor()
            probe?.attach(computePass)
            guard let compute = command.makeComputeCommandEncoder(descriptor: computePass) else {
                returnCounter(counter)
                throw RenderError.unavailable
            }
            compute.setComputePipelineState(coveragePipeline)
            compute.setTexture(positions, index: 0)
            compute.setBuffer(counter, offset: 0, index: 0)
            var coverageEnabled: UInt32 = usable && state.mode == .relight &&
                state.lightingEnabled && state.lights.contains(where: { $0.enabled && $0.intensity > 0 }) ? 1 : 0
            compute.setBytes(&coverageEnabled, length: MemoryLayout<UInt32>.stride, index: 1)
            dispatch(compute, pipeline: coveragePipeline, width: positions.width, height: positions.height)
            compute.endEncoding()

            let output = MTLRenderPassDescriptor()
            output.colorAttachments[0].texture = drawable.texture
            output.colorAttachments[0].loadAction = .dontCare
            output.colorAttachments[0].storeAction = .store
            probe?.attach(output, offset: 6)
            guard let composite = command.makeRenderCommandEncoder(descriptor: output) else {
                returnCounter(counter)
                throw RenderError.unavailable
            }
            composite.setRenderPipelineState(compositePipeline)
            composite.setFragmentBytes(&uniforms, length: MemoryLayout<FrameUniforms>.stride, index: 0)
            lights.withUnsafeBytes {
                composite.setFragmentBytes($0.baseAddress!, length: $0.count, index: 1)
            }
            composite.setFragmentTexture(camera.y, index: 0)
            composite.setFragmentTexture(camera.cbcr, index: 1)
            composite.setFragmentTexture(positions, index: 2)
            composite.setFragmentTexture(normals, index: 3)
            composite.setFragmentTexture(lookSurface, index: 4)
            composite.setFragmentTexture(lookDiffuse, index: 5)
            composite.setFragmentTexture(lookSpecular, index: 6)
            composite.drawPrimitives(type: .triangle, vertexStart: 0, vertexCount: 3)
            composite.endEncoding()
            // Matches the shader's center-sampled [0.2, 0.8) ROI, excluding preview borders.
            let roiWidth = Int(ceil(Double(positions.width) * 0.8 - 0.5)) -
                Int(ceil(Double(positions.width) * 0.2 - 0.5))
            let roiHeight = Int(ceil(Double(positions.height) * 0.8 - 0.5)) -
                Int(ceil(Double(positions.height) * 0.2 - 0.5))
            let pixelCount = max(1, roiWidth * roiHeight)
            let timing = FramePresentationRecord(depthTimestamp: state.depth?.source.timestamp) { [weak self] sample in
                guard let self, self.accepts(generation) else { return }
                self.reportPresentation(sample)
            }
            // Only scalar metadata is retained here: camera resources are released at GPU completion.
            #if targetEnvironment(simulator)
            // Simulator has no drawable presentation timing API. It cannot produce valid FPS samples.
            timing.presented(at: 0)
            #else
            let cameraGeometry = frame.geometry
            drawable.addPresentedHandler { [timing, profiler] shown in
                if shown.presentedTime > 0 { profiler.latency(.cameraPresentationAge, frame: cameraGeometry, until: shown.presentedTime) }
                timing.presented(at: shown.presentedTime)
            }
            #endif
            let commitTime = PipelineProfiler.now
            probe?.start(device: device)
            command.addCompletedHandler { [self, camera, frame, timing, probe] completed in
                if completed.status == .completed {
                    profiler.record(.renderGPU, frame: frame.geometry.id, epoch: frame.geometry.epoch,
                        start: completed.gpuStartTime, milliseconds: (completed.gpuEndTime - completed.gpuStartTime) * 1000)
                    profiler.record(.renderQueue, frame: frame.geometry.id, epoch: frame.geometry.epoch,
                        start: commitTime, milliseconds: (completed.gpuStartTime - commitTime) * 1000)
                    probe?.finish(device: device, profiler: profiler, frame: frame.geometry)
                }
                if let probe { statsLock.lock(); probes.append(probe); statsLock.unlock() }
                // CVMetalTexture wrappers and their original pixel buffer must outlive GPU reads.
                withExtendedLifetime((camera, frame.image)) {
                    let succeeded = completed.status == .completed
                    let covered = succeeded ? counter.contents().load(as: UInt32.self) : 0
                    let gpu = succeeded ? max(0, completed.gpuEndTime - completed.gpuStartTime) * 1_000 : 0
                    returnCounter(counter)
                    inFlight.signal()
                    timing.gpuCompleted(milliseconds: gpu, coverage: Double(covered) / Double(pixelCount),
                                        succeeded: succeeded)
                }
            }
            command.present(drawable)
            probeSubmitted = true
            submitted = true
            command.commit()
        } catch {
            reportSkipped(now, interval: interval, age: age)
        }
    }

    /// Delivers a raw sRGB BGRA image only after the GPU has completed writing it.
    /// Model normalization belongs in the converted model graph, never in this kernel.
    func prepareInput(_ frame: FramePacket, modelSize: SIMD2<Int>,
                      completion: @escaping (Result<PreparedCameraInput, Error>) -> Void) {
        let delivery = PreparationCompletion(completion)
        guard let generation = workGeneration() else {
            delivery.callback(.failure(RenderError.inactive))
            return
        }
        guard inFlight.wait(timeout: .now()) == .success else {
            delivery.callback(.failure(RenderError.busy))
            return
        }
        var submitted = false
        defer { if !submitted { inFlight.signal() } }
        do {
            guard let inputPool = inputPools["\(modelSize.x)x\(modelSize.y)"] else {
                throw RenderError.invalidMapping
            }
            var pixelBuffer: CVPixelBuffer?
            let allocation = [kCVPixelBufferPoolAllocationThresholdKey: 3] as CFDictionary
            guard CVPixelBufferPoolCreatePixelBufferWithAuxAttributes(kCFAllocatorDefault, inputPool,
                                                                       allocation, &pixelBuffer) == kCVReturnSuccess,
                  let pixelBuffer else { throw RenderError.busy }
            CVBufferSetAttachment(pixelBuffer, kCVImageBufferColorPrimariesKey,
                                  kCVImageBufferColorPrimaries_ITU_R_709_2, .shouldPropagate)
            CVBufferSetAttachment(pixelBuffer, kCVImageBufferTransferFunctionKey,
                                  kCVImageBufferTransferFunction_sRGB, .shouldPropagate)
            let output = try makeTexture(pixelBuffer, format: .bgra8Unorm,
                                         width: modelSize.x, height: modelSize.y, plane: 0)
            let camera = try cameraTextures(frame.image)
            let uniforms = try colorUniforms(frame.image)
            guard let mapping = CameraModelMapping.make(
                imageSize: SIMD2(frame.geometry.imageWidth, frame.geometry.imageHeight),
                modelSize: SIMD2(modelSize.x, modelSize.y),
                imageToDisplay: frame.imageMode ? matrix_identity_float3x3 : Self.affineMatrix(frame.displayTransform)) else {
                throw RenderError.invalidMapping
            }
            let crop = mapping.modelToImage
            let validRect = mapping.validPixelRect(modelSize: SIMD2(modelSize.x, modelSize.y))
            var input = PreprocessUniforms(modelToImage: crop,
                                          imageSize: SIMD2(Float(frame.geometry.imageWidth),
                                                           Float(frame.geometry.imageHeight)),
                                          padding: .zero, contentRect: mapping.contentRect, color: uniforms)
            guard let command = queue.makeCommandBuffer(),
                  let encoder = command.makeComputeCommandEncoder() else { throw RenderError.unavailable }
            command.label = "\(modelSize.x)x\(modelSize.y) model RGB preprocessing"
            encoder.setComputePipelineState(preprocessPipeline)
            encoder.setBytes(&input, length: MemoryLayout<PreprocessUniforms>.stride, index: 0)
            encoder.setTexture(camera.y, index: 0)
            encoder.setTexture(camera.cbcr, index: 1)
            encoder.setTexture(output.texture, index: 2)
            dispatch(encoder, pipeline: preprocessPipeline, width: modelSize.x, height: modelSize.y)
            encoder.endEncoding()
            let retainedPixelBuffer = RetainedPixelBuffer(value: pixelBuffer)
            command.addCompletedHandler { [self, camera, output, frame, retainedPixelBuffer] completed in
                withExtendedLifetime((camera, output.wrapper, frame.image)) {
                    inFlight.signal()
                    if completed.status == .completed, accepts(generation) {
                        profiler.record(.preprocessGPU, frame: frame.geometry.id, epoch: frame.geometry.epoch,
                            start: completed.gpuStartTime, milliseconds: (completed.gpuEndTime - completed.gpuStartTime) * 1000)
                        delivery.callback(.success(PreparedCameraInput(image: retainedPixelBuffer.value,
                                                                       modelToImage: crop,
                                                                       validModelRect: validRect)))
                    } else {
                        delivery.callback(.failure(completed.error ?? (accepts(generation) ? RenderError.commandFailed : RenderError.inactive)))
                    }
                }
            }
            submitted = true
            command.commit()
        } catch { delivery.callback(.failure(error)) }
    }

    @MainActor private func clearCalibration() {
        for layer in [planesLayer, selectableLayer, patchLayer] { layer.path = nil }
    }

    @MainActor private func showCalibration(_ frame: FramePacket, in bounds: CGRect) {
        let matrix = frame.projection * simd_inverse(frame.geometry.cameraToWorld)
        func outline(_ polygons: [[SIMD3<Float>]]) -> CGPath {
            let path = CGMutablePath()
            for polygon in polygons where polygon.count >= 3 {
                let clip = polygon.map { matrix * SIMD4($0, 1) }
                // Clip edges to the Metal near plane before projecting to screen.
                var visible: [SIMD4<Float>] = []
                var previous = clip[clip.count - 1]
                for point in clip {
                    if (previous.z >= 0) != (point.z >= 0) {
                        visible.append(previous + (point - previous) * (previous.z / (previous.z - point.z)))
                    }
                    if point.z >= 0 { visible.append(point) }
                    previous = point
                }
                guard visible.count >= 3, visible.allSatisfy({ $0.w > 0 }) else { continue }
                let points = visible.map {
                    CGPoint(x: CGFloat($0.x / $0.w + 1) * bounds.width / 2,
                            y: CGFloat(1 - $0.y / $0.w) * bounds.height / 2)
                }
                path.addLines(between: points)
                path.closeSubpath()
            }
            return path
        }
        CATransaction.begin()
        CATransaction.setDisableActions(true)
        for layer in [planesLayer, selectableLayer, patchLayer] { layer.frame = bounds }
        selectableLayer.path = outline(frame.selectableOutlines)
        planesLayer.path = outline(frame.planeOutlines)
        if let patch = frame.calibration {
            let u = patch.tangent * patch.halfExtent, v = patch.bitangent * patch.halfExtent
            let c = patch.center
            patchLayer.path = outline([[c-u-v, c+u-v, c+u+v, c-u+v]])
        } else { patchLayer.path = nil }
        CATransaction.commit()
    }

    private static func affineMatrix(_ affine: CGAffineTransform) -> simd_float3x3 {
        simd_float3x3(columns: (SIMD3(Float(affine.a), Float(affine.b), 0),
                                SIMD3(Float(affine.c), Float(affine.d), 0),
                                SIMD3(Float(affine.tx), Float(affine.ty), 1)))
    }

    @MainActor private func updateCylinderOverlay(view:MTKView,frame:FramePacket,state:RenderState) {
        guard let cylinder=state.templateCylinder,let projection=cylinder.projection(frame:frame,viewport:view.bounds.size) else {
            cylinderLayer?.isHidden=true;return
        }
        let layer:CAShapeLayer
        if let existing=cylinderLayer {layer=existing}
        else {layer=CAShapeLayer();layer.fillColor=UIColor.systemCyan.withAlphaComponent(0.08).cgColor;layer.strokeColor=UIColor.systemCyan.cgColor;layer.lineWidth=2;layer.lineDashPattern=[5,3];view.layer.addSublayer(layer);cylinderLayer=layer}
        layer.frame=view.bounds;layer.path=projection.path;layer.isHidden=false
    }
    @MainActor private func updateLampMarkers(view: MTKView, frame: FramePacket, state: RenderState) {
        updateCylinderOverlay(view:view,frame:frame,state:state)
        CATransaction.begin()
        CATransaction.setDisableActions(true)
        defer { CATransaction.commit() }
        let markerLights = state.markerLights
        let ids = Set(markerLights.map(\.lightId))
        for id in Array(lampMarkers.keys) where !ids.contains(id) {
            lampMarkers.removeValue(forKey: id)?.removeFromSuperlayer()
        }
        guard view.bounds.width > 0, view.bounds.height > 0,
              frame.trackingNormal, frame.geometry.epoch == state.epoch else {
            lampMarkers.values.forEach { $0.isHidden = true }; return
        }
        let viewProjection = frame.projection * simd_inverse(frame.geometry.cameraToWorld)
        func project(_ point: SIMD3<Float>) -> CGPoint? {
            let clip = viewProjection * SIMD4(point, 1)
            guard clip.w > 0, clip.z >= 0, clip.z <= clip.w,
                  abs(clip.x) <= clip.w, abs(clip.y) <= clip.w else { return nil }
            return CGPoint(x: CGFloat(clip.x / clip.w * 0.5 + 0.5) * view.bounds.width,
                           y: CGFloat(0.5 - clip.y / clip.w * 0.5) * view.bounds.height)
        }
        let aspect = Float(frame.geometry.imageWidth) / Float(frame.geometry.imageHeight)
        let scales = SIMD2(max(1, aspect), max(1, 1 / aspect))
        for light in markerLights {
            let layer: CAShapeLayer
            if let existing = lampMarkers[light.lightId] { layer = existing }
            else {
                layer = CAShapeLayer(); layer.contentsScale = view.contentScaleFactor
                layer.fillColor = UIColor.black.withAlphaComponent(0.15).cgColor
                layer.lineCap = .round; layer.lineJoin = .round
                layer.shadowColor = UIColor.black.cgColor; layer.shadowOpacity = 0.7
                layer.shadowRadius = 2; layer.shadowOffset = .zero
                view.layer.addSublayer(layer); lampMarkers[light.lightId] = layer
            }
            let position = light.space == "imageUV"
                ? SIMD3((light.u - 0.5) * scales.x, (0.5 - light.v) * scales.y, -1 + light.zPreview)
                : light.worldPosition
            let center: CGPoint?
            if light.space == "imageUV" {
                let displayed = CGPoint(x: CGFloat(light.u), y: CGFloat(light.v)).applying(frame.displayTransform)
                center = CGPoint(x: displayed.x * view.bounds.width, y: displayed.y * view.bounds.height)
            } else { center = project(position) }
            guard let center else { layer.isHidden = true; continue }
            if light.space == "imageUV", state.productPreview {
                let marker = ImageGeometry.marker(light,imageSize:CGSize(width:frame.geometry.imageWidth,height:frame.geometry.imageHeight),
                                                  viewport:view.bounds.size,imageToDisplay:frame.displayTransform)
                let path = CGMutablePath(); path.addPath(marker.path)
                if state.activeLightId == light.lightId { path.addEllipse(in:CGRect(x:marker.center.x-15,y:marker.center.y-15,width:30,height:30)) }
                layer.frame=view.bounds; layer.path=path
                let outline = state.effectiveBulbDisplayMode == .outline || state.mode == .lightReference
                layer.fillColor = outline ? nil : UIColor.black.withAlphaComponent(0.15).cgColor
                layer.shadowOpacity = outline ? 0 : 0.7
                layer.lineWidth=state.activeLightId == light.lightId ? 3 : 1.5
                let enabled=light.enabled && light.intensity > 0
                layer.lineDashPattern=enabled ? nil : [3,3]; layer.opacity=enabled ? 1 : 0.35
                layer.strokeColor=UIColor(red:CGFloat(light.color.x),green:CGFloat(light.color.y),blue:CGFloat(light.color.z),alpha:1).cgColor
                updateLampNumber(layer, light: light, state: state, center: marker.center, scale: view.contentScaleFactor)
                layer.isHidden=false
                continue
            }
            let q = Self.orientation(light)
            let right = q.act(SIMD3<Float>(1, 0, 0)), up = q.act(SIMD3<Float>(0, 1, 0))
            let forward = q.act(SIMD3<Float>(0, 0, -1))
            let path = CGMutablePath()
            if light.kind == "area" {
                let corners = [position - right * light.areaWidth / 2 - up * light.areaHeight / 2,
                               position + right * light.areaWidth / 2 - up * light.areaHeight / 2,
                               position + right * light.areaWidth / 2 + up * light.areaHeight / 2,
                               position - right * light.areaWidth / 2 + up * light.areaHeight / 2]
                let projected = corners.compactMap(project)
                if projected.count == 4 { path.addLines(between: projected); path.closeSubpath() }
                else { path.addRect(CGRect(x: center.x - 12, y: center.y - 8, width: 24, height: 16)) }
                if state.productPreview, state.mode == .lightReference, let tip = project(position + forward * 0.25) {
                    path.move(to: center); path.addLine(to: tip)
                }
                path.addEllipse(in: CGRect(x: center.x - 3, y: center.y - 3, width: 6, height: 6))
            } else if light.kind == "spot" {
                var tip = project(position + forward * 0.3)
                if tip == nil || hypot((tip?.x ?? center.x) - center.x, (tip?.y ?? center.y) - center.y) < 8 {
                    tip = CGPoint(x: center.x + CGFloat(forward.x) * 32, y: center.y - CGFloat(forward.y) * 32)
                }
                var end = tip ?? CGPoint(x: center.x, y: center.y + 22)
                if hypot(end.x - center.x, end.y - center.y) < 8 { end = CGPoint(x: center.x, y: center.y + 22) }
                let dx = end.x - center.x, dy = end.y - center.y
                let length = max(1, hypot(dx, dy)); let normal = CGPoint(x: -dy / length * 8, y: dx / length * 8)
                path.move(to: center); path.addLine(to: CGPoint(x: end.x + normal.x, y: end.y + normal.y))
                path.addLine(to: CGPoint(x: end.x - normal.x, y: end.y - normal.y)); path.closeSubpath()
                path.addEllipse(in: CGRect(x: center.x - 4, y: center.y - 4, width: 8, height: 8))
            } else {
                path.addEllipse(in: CGRect(x: center.x - 8, y: center.y - 8, width: 16, height: 16))
                path.move(to: CGPoint(x: center.x - 12, y: center.y)); path.addLine(to: CGPoint(x: center.x + 12, y: center.y))
                path.move(to: CGPoint(x: center.x, y: center.y - 12)); path.addLine(to: CGPoint(x: center.x, y: center.y + 12))
            }
            if state.activeLightId == light.lightId {
                path.addEllipse(in: CGRect(x: center.x - 15, y: center.y - 15, width: 30, height: 30))
            }
            layer.frame = view.bounds; layer.path = path
            layer.lineWidth = state.activeLightId == light.lightId ? 3 : 1.5
            layer.lineDashPattern = light.enabled ? nil : [3, 3]
            layer.opacity = light.enabled ? 1 : 0.45
            layer.strokeColor = UIColor(red: CGFloat(light.color.x), green: CGFloat(light.color.y),
                                        blue: CGFloat(light.color.z), alpha: 1).cgColor
            if state.productPreview && state.mode == .lightReference {
                layer.fillColor = nil
                updateLampNumber(layer, light: light, state: state, center: center, scale: view.contentScaleFactor)
            }
            layer.isHidden = false
        }
    }

    @MainActor private func updateLampNumber(_ layer: CAShapeLayer, light: LightState, state: RenderState, center: CGPoint, scale: CGFloat) {
        guard let index = state.lights.firstIndex(where: { $0.lightId == light.lightId }) else { return }
        let label = layer.sublayers?.first as? CATextLayer ?? CATextLayer()
        if label.superlayer == nil {
            label.contentsScale = scale; label.fontSize = 12; label.alignmentMode = .center
            layer.addSublayer(label)
        }
        label.string = String(index + 1)
        label.foregroundColor = layer.strokeColor
        label.frame = CGRect(x: center.x + 12, y: center.y - 22, width: 22, height: 18)
    }

    @MainActor func referenceLight(at point: CGPoint, lights: [LightState]) -> String? {
        lights.reversed().first { light in
            guard let layer = lampMarkers[light.lightId], !layer.isHidden, let path = layer.path else { return false }
            return path.contains(point) || path.copy(strokingWithWidth: 24, lineCap: .round, lineJoin: .round, miterLimit: 2).contains(point)
        }?.lightId
    }

    private static func orientation(_ light: LightState) -> simd_quatf {
        guard light.orientationQuat.count == 4 else { return simd_quatf(angle: 0, axis: SIMD3(0, 1, 0)) }
        let vector = SIMD4(light.orientationQuat[0], light.orientationQuat[1], light.orientationQuat[2], light.orientationQuat[3])
        guard vector.x.isFinite, vector.y.isFinite, vector.z.isFinite, vector.w.isFinite,
              simd_length_squared(vector) > 0.000001 else { return simd_quatf(angle: 0, axis: SIMD3(0, 1, 0)) }
        return simd_normalize(simd_quatf(vector: vector))
    }

    private func makeLightUniforms(frame: FramePacket, state: RenderState) -> [LightUniforms] {
        let aspect = Float(frame.geometry.imageWidth) / Float(frame.geometry.imageHeight)
        let scales = SIMD2(max(1, aspect), max(1, 1 / aspect))
        let active = state.lightingEnabled ? Array(state.lights.filter { $0.enabled && $0.intensity > 0 }.prefix(8)) : []
        var result = active.map { light -> LightUniforms in
            let q = Self.orientation(light)
            let position = light.space == "imageUV"
                ? SIMD3((light.u - 0.5) * scales.x, (0.5 - light.v) * scales.y, -1 + light.zPreview)
                : light.worldPosition
            return LightUniforms(position: SIMD4(position, light.kind == "spot" ? 1 : light.kind == "area" ? 2 : 0),
                colorIntensity: SIMD4(light.color, max(0, light.intensity)),
                direction: SIMD4(q.act(SIMD3(0, 0, -1)), light.coneAngleDeg * .pi / 360),
                right: SIMD4(q.act(SIMD3(1, 0, 0)), max(0, light.areaWidth)),
                up: SIMD4(q.act(SIMD3(0, 1, 0)), max(0, light.areaHeight)),
                options: SIMD4(min(1, max(0, light.softness)), 0, 0, 0))
        }
        // setFragmentBytes must receive a valid buffer even when every lamp is disabled.
        if result.isEmpty { result = [LightUniforms.zero] }
        return result
    }

    private func makeUniforms(frame: FramePacket, state: RenderState,
                              age: TimeInterval?) throws -> FrameUniforms {
        let correctEpoch = state.depth?.source.epoch == frame.geometry.epoch && frame.geometry.epoch == state.epoch
        let freshness: Float = frame.imageMode && state.depth != nil ? 1 : age.map {
            DepthTiming.freshness(age: $0, thermalState: ProcessInfo.processInfo.thermalState)
        } ?? 0
        let enabled = frame.trackingNormal && correctEpoch
        let inverseDisplay = frame.displayTransform.inverted()
        let displayToImage = simd_float3x3(columns: (
            SIMD3(Float(inverseDisplay.a), Float(inverseDisplay.b), 0),
            SIMD3(Float(inverseDisplay.c), Float(inverseDisplay.d), 0),
            SIMD3(Float(inverseDisplay.tx), Float(inverseDisplay.ty), 1)))
        return FrameUniforms(viewProjection: frame.projection * simd_inverse(frame.geometry.cameraToWorld),
                             cameraPosition: frame.geometry.cameraToWorld.columns.3,
                             displayToImage: displayToImage, color: try colorUniforms(frame.image),
                             lightPosition: .zero, lightColorIntensity: .zero,
                             options: SIMD4(enabled ? freshness : 0,
                                Float(state.mode == .calibration || state.mode == .lightReference ? RenderMode.camera.rawValue : state.mode.rawValue),
                                Float(state.lightingEnabled ? min(8, state.lights.filter { $0.enabled && $0.intensity > 0 }.count) : 0),
                                frame.imageMode ? 1 : 0),
                             worldToCamera: simd_inverse(frame.geometry.cameraToWorld),
                             look: SIMD4(state.look == .typegpu ? 1 : 0, 0, 0, 0))
    }

    private func updateMesh(_ snapshot: DepthSnapshot) throws {
        let key = MeshKey(frameID: snapshot.source.id, epoch: snapshot.source.epoch,
                          modelVersion: snapshot.modelVersion)
        guard key != meshKey else { return }
        guard !snapshot.vertices.isEmpty, !snapshot.indices.isEmpty else {
            vertexBuffer = nil; indexBuffer = nil; indexCount = 0; meshKey = key
            return
        }
        let vertices = snapshot.vertices.withUnsafeBytes {
            device.makeBuffer(bytes: $0.baseAddress!, length: $0.count, options: .storageModeShared)
        }
        let indices = snapshot.indices.withUnsafeBytes {
            device.makeBuffer(bytes: $0.baseAddress!, length: $0.count, options: .storageModeShared)
        }
        guard let vertices, let indices else { throw RenderError.unavailable }
        vertexBuffer = vertices
        indexBuffer = indices
        indexCount = snapshot.indices.count
        meshKey = key
    }

    private func resizeGBuffer(width: Int, height: Int, needsLook: Bool) throws {
        func texture(_ format: MTLPixelFormat, width: Int, height: Int,
                     usage: MTLTextureUsage) throws -> MTLTexture {
            let desc = MTLTextureDescriptor.texture2DDescriptor(pixelFormat: format, width: width,
                                                                 height: height, mipmapped: false)
            desc.storageMode = .private
            desc.usage = usage
            guard let result = device.makeTexture(descriptor: desc) else { throw RenderError.unavailable }
            return result
        }
        // Classic binds legal 1x1 placeholders; full effects allocate on first use.
        let lookWidth = needsLook ? (width + 1) / 2 : 1
        let lookHeight = needsLook ? (height + 1) / 2 : 1
        if lookSurfaceTexture == nil || (needsLook &&
            (lookSurfaceTexture?.width != lookWidth || lookSurfaceTexture?.height != lookHeight)) {
            let surface = try texture(.rgba16Float, width: lookWidth, height: lookHeight, usage: [.shaderRead, .shaderWrite])
            let diffuse = try texture(.rgba16Float, width: lookWidth, height: lookHeight, usage: [.shaderRead, .shaderWrite])
            let specular = try texture(.rgba16Float, width: lookWidth, height: lookHeight, usage: [.shaderRead, .shaderWrite])
            lookSurfaceTexture = surface; lookDiffuseTexture = diffuse; lookSpecularTexture = specular
        }
        guard positionTexture?.width != width || positionTexture?.height != height else { return }
        let positions = try texture(.rgba16Float, width: width, height: height, usage: [.renderTarget, .shaderRead])
        let normals = try texture(.rgba16Float, width: width, height: height, usage: [.renderTarget, .shaderRead])
        let depth = try texture(.depth32Float, width: width, height: height, usage: [.renderTarget])
        positionTexture = positions; normalTexture = normals; depthTexture = depth
    }

    private func cameraTextures(_ image: CVPixelBuffer) throws -> CameraTextures {
        let format = CVPixelBufferGetPixelFormatType(image)
        if format == kCVPixelFormatType_32BGRA, CVPixelBufferGetPlaneCount(image) == 0 {
            let rgb = try makeTexture(image, format: .bgra8Unorm, width: CVPixelBufferGetWidth(image),
                                      height: CVPixelBufferGetHeight(image), plane: 0)
            return CameraTextures(y: rgb.texture, cbcr: rgb.texture, wrappers: [rgb.wrapper])
        }
        guard format == kCVPixelFormatType_420YpCbCr8BiPlanarFullRange ||
                format == kCVPixelFormatType_420YpCbCr8BiPlanarVideoRange,
              CVPixelBufferGetPlaneCount(image) == 2 else { throw RenderError.unsupportedCameraFormat }
        let y = try makeTexture(image, format: .r8Unorm,
                                width: CVPixelBufferGetWidthOfPlane(image, 0),
                                height: CVPixelBufferGetHeightOfPlane(image, 0), plane: 0)
        let cbcr = try makeTexture(image, format: .rg8Unorm,
                                   width: CVPixelBufferGetWidthOfPlane(image, 1),
                                   height: CVPixelBufferGetHeightOfPlane(image, 1), plane: 1)
        return CameraTextures(y: y.texture, cbcr: cbcr.texture, wrappers: [y.wrapper, cbcr.wrapper])
    }

    private func makeTexture(_ image: CVPixelBuffer, format: MTLPixelFormat,
                              width: Int, height: Int, plane: Int) throws -> CVTexture {
        var result: CVMetalTexture?
        let status = CVMetalTextureCacheCreateTextureFromImage(kCFAllocatorDefault, textureCache, image,
                                                               nil, format, width, height, plane, &result)
        guard status == kCVReturnSuccess, let result, let texture = CVMetalTextureGetTexture(result) else {
            throw RenderError.unavailable
        }
        return CVTexture(texture: texture, wrapper: result)
    }

    private func colorUniforms(_ image: CVPixelBuffer) throws -> ColorUniforms {
        func attachment(_ key: CFString) -> String? {
            CVBufferCopyAttachment(image, key, nil) as? String
        }
        if CVPixelBufferGetPixelFormatType(image) == kCVPixelFormatType_32BGRA {
            // The image loader converts into tagged SDR sRGB BGRA. Texture reads are
            // encoded values, decoded exactly once before adding linear light.
            return ColorUniforms(red: .zero, green: .zero, blue: .zero,
                                 sourceToSRGB: matrix_identity_float3x3, transfer: SIMD4(0, 0, 0, 1))
        }
        let matrix = attachment(kCVImageBufferYCbCrMatrixKey)
        let kr: Float, kb: Float
        if matrix == kCVImageBufferYCbCrMatrix_ITU_R_601_4 as String { kr = 0.299; kb = 0.114 }
        else if matrix == kCVImageBufferYCbCrMatrix_ITU_R_2020 as String { kr = 0.2627; kb = 0.0593 }
        else { kr = 0.2126; kb = 0.0722 } // SDR HD capture defaults to 709 if metadata is absent.
        let full = CVPixelBufferGetPixelFormatType(image) == kCVPixelFormatType_420YpCbCr8BiPlanarFullRange
        let ys: Float = full ? 1 : 255 / 219
        let cs: Float = full ? 1 : 255 / 224
        let yOffset: Float = full ? 0 : -16 / 219
        let rc = 2 * (1 - kr) * cs
        let bc = 2 * (1 - kb) * cs
        let gcB = -2 * kb * (1 - kb) / (1 - kr - kb) * cs
        let gcR = -2 * kr * (1 - kr) / (1 - kr - kb) * cs
        let center: Float = 128 / 255
        var primaries = matrix_identity_float3x3
        let sourcePrimaries = attachment(kCVImageBufferColorPrimariesKey)
        if sourcePrimaries == kCVImageBufferColorPrimaries_ITU_R_2020 as String {
            primaries = simd_float3x3(rows: [SIMD3(1.660491, -0.587641, -0.072850),
                                           SIMD3(-0.124550, 1.132900, -0.008349),
                                           SIMD3(-0.018151, -0.100579, 1.118730)])
        } else if sourcePrimaries == kCVImageBufferColorPrimaries_P3_D65 as String {
            primaries = simd_float3x3(rows: [SIMD3(1.224745, -0.224904, 0),
                                           SIMD3(-0.042058, 1.042081, 0),
                                           SIMD3(-0.019642, -0.078655, 1.098537)])
        }
        let transfer = attachment(kCVImageBufferTransferFunctionKey)
        if transfer == kCVImageBufferTransferFunction_ITU_R_2100_HLG as String ||
            transfer == kCVImageBufferTransferFunction_SMPTE_ST_2084_PQ as String {
            throw RenderError.unsupportedHDR
        }
        let transferCode: Float
        if transfer == kCVImageBufferTransferFunction_Linear as String { transferCode = 2 }
        else if transfer == kCVImageBufferTransferFunction_ITU_R_709_2 as String ||
                    transfer == kCVImageBufferTransferFunction_ITU_R_2020 as String { transferCode = 1 }
        else { transferCode = 0 }
        return ColorUniforms(red: SIMD4(ys, 0, rc, yOffset - rc * center),
                             green: SIMD4(ys, gcB, gcR, yOffset - (gcB + gcR) * center),
                             blue: SIMD4(ys, bc, 0, yOffset - bc * center),
                             sourceToSRGB: primaries, transfer: SIMD4(transferCode, 0, 0, 0))
    }

    private func dispatch(_ encoder: MTLComputeCommandEncoder, pipeline: MTLComputePipelineState,
                           width: Int, height: Int) {
        let x = min(16, pipeline.threadExecutionWidth)
        let y = min(16, pipeline.maxTotalThreadsPerThreadgroup / x)
        encoder.dispatchThreads(MTLSize(width: width, height: height, depth: 1),
                                threadsPerThreadgroup: MTLSize(width: x, height: y, depth: 1))
    }

    private func takeCounter() -> MTLBuffer? {
        statsLock.lock(); defer { statsLock.unlock() }
        return freeCounters.popLast()
    }

    private func returnCounter(_ counter: MTLBuffer) {
        statsLock.lock(); defer { statsLock.unlock() }
        freeCounters.append(counter)
    }

    private func reportSkipped(_ timestamp: TimeInterval, interval: Double, age: Double?) {
        guard workGeneration() != nil else { return }
        onMetrics(RendererMetrics(timestamp: timestamp, gpuMilliseconds: 0,
                                  displayIntervalMilliseconds: interval,
                                  depthAgeMilliseconds: age.map { $0 * 1_000 },
                                  coverage: 0, skipped: true))
    }

    private func reportPresentation(_ sample: RendererMetrics) {
        var interval = 0.0
        if !sample.skipped {
            statsLock.lock()
            if let previous = previousPresentedTime, sample.timestamp > previous {
                interval = (sample.timestamp - previous) * 1_000
            }
            previousPresentedTime = max(previousPresentedTime ?? sample.timestamp, sample.timestamp)
            statsLock.unlock()
        }
        onMetrics(RendererMetrics(timestamp: sample.timestamp, gpuMilliseconds: sample.gpuMilliseconds,
                                  displayIntervalMilliseconds: interval,
                                  depthAgeMilliseconds: sample.depthAgeMilliseconds,
                                  coverage: sample.coverage, skipped: sample.skipped))
    }
}

/// Joins independent Metal completion/presentation callbacks without retaining camera frames.
/// A completed GPU command is not evidence that its drawable reached the display.
private final class FramePresentationRecord: @unchecked Sendable {
    private let lock = NSLock()
    private let depthTimestamp: TimeInterval?
    private let onReady: (RendererMetrics) -> Void
    private var gpu: (milliseconds: Double, coverage: Double)?
    private var presentedTime: TimeInterval?
    private var reported = false

    init(depthTimestamp: TimeInterval?, onReady: @escaping (RendererMetrics) -> Void) {
        self.depthTimestamp = depthTimestamp
        self.onReady = onReady
    }

    func gpuCompleted(milliseconds: Double, coverage: Double, succeeded: Bool) {
        lock.lock()
        guard !reported else { lock.unlock(); return }
        let result: RendererMetrics?
        if succeeded {
            gpu = (milliseconds, coverage)
            result = readyLocked()
        } else {
            reported = true
            result = makeSample(timestamp: ProcessInfo.processInfo.systemUptime,
                                milliseconds: milliseconds, coverage: 0, skipped: true)
        }
        lock.unlock()
        if let result { onReady(result) }
    }

    func presented(at timestamp: TimeInterval) {
        lock.lock()
        guard !reported else { lock.unlock(); return }
        presentedTime = timestamp
        let result = readyLocked()
        lock.unlock()
        if let result { onReady(result) }
    }

    private func readyLocked() -> RendererMetrics? {
        guard let gpu, let presentedTime else { return nil }
        reported = true
        let succeeded = presentedTime.isFinite && presentedTime > 0
        return makeSample(timestamp: succeeded ? presentedTime : ProcessInfo.processInfo.systemUptime,
                          milliseconds: gpu.milliseconds, coverage: succeeded ? gpu.coverage : 0,
                          skipped: !succeeded)
    }

    private func makeSample(timestamp: TimeInterval, milliseconds: Double,
                            coverage: Double, skipped: Bool) -> RendererMetrics {
        RendererMetrics(timestamp: timestamp, gpuMilliseconds: milliseconds,
                        displayIntervalMilliseconds: 0,
                        depthAgeMilliseconds: depthTimestamp.map { max(0, timestamp - $0) * 1_000 },
                        coverage: coverage, skipped: skipped)
    }
}

private struct MeshKey: Equatable {
    let frameID: UInt64
    let epoch: UInt64
    let modelVersion: String
}

private struct CVTexture: @unchecked Sendable {
    let texture: MTLTexture
    let wrapper: CVMetalTexture
}

/// Owned by this submission; never read by the consumer until the completion callback.
private struct RetainedPixelBuffer: @unchecked Sendable {
    let value: CVPixelBuffer
}

private struct CameraTextures: @unchecked Sendable {
    let y: MTLTexture
    let cbcr: MTLTexture
    let wrappers: [CVMetalTexture]
}

/// Immutable callback handoff; called once, either synchronously on refusal or by Metal completion.
private final class PreparationCompletion: @unchecked Sendable {
    let callback: (Result<PreparedCameraInput, Error>) -> Void
    init(_ callback: @escaping (Result<PreparedCameraInput, Error>) -> Void) {
        self.callback = callback
    }
}

// Keep these layouts in sync with RelightShaders.metal. All matrices use padded SIMD columns.
private struct ColorUniforms {
    var red: SIMD4<Float>
    var green: SIMD4<Float>
    var blue: SIMD4<Float>
    var sourceToSRGB: simd_float3x3
    var transfer: SIMD4<Float>
}

private struct FrameUniforms {
    var viewProjection: simd_float4x4
    var cameraPosition: SIMD4<Float>
    var displayToImage: simd_float3x3
    var color: ColorUniforms
    var lightPosition: SIMD4<Float>
    var lightColorIntensity: SIMD4<Float>
    var options: SIMD4<Float> // freshness, RenderMode, enabled light count, image mode
    var worldToCamera: simd_float4x4
    var look: SIMD4<Float> // TypeGPU enabled, reserved
}

private struct LightUniforms {
    var position: SIMD4<Float>       // xyz, kind: point=0 / spot=1 / area=2
    var colorIntensity: SIMD4<Float>
    var direction: SIMD4<Float>      // unit local -Z, cone half-angle in radians
    var right: SIMD4<Float>          // unit local +X, full area width
    var up: SIMD4<Float>             // unit local +Y, full area height
    var options: SIMD4<Float>        // softness, reserved
    static let zero = LightUniforms(position: .zero, colorIntensity: .zero, direction: .zero,
                                    right: .zero, up: .zero, options: .zero)
}

private struct PreprocessUniforms {
    var modelToImage: simd_float3x3
    var imageSize: SIMD2<Float>
    var padding: SIMD2<Float>
    var contentRect: SIMD4<Float>
    var color: ColorUniforms
}

enum RenderError: LocalizedError {
    case unavailable, busy, commandFailed, unsupportedCameraFormat, unsupportedHDR, invalidMapping, inactive
    var errorDescription: String? {
        switch self {
        case .inactive: return "Native relighting is suspended or closed."
        case .unavailable: return "Metal 渲染资源不可用。"
        case .busy: return "GPU 或输入缓冲池忙，本次采样已跳过。"
        case .commandFailed: return "GPU 命令执行失败。"
        case .unsupportedCameraFormat: return "需要 SDR BGRA 图片或 8-bit 双平面 YCbCr 相机格式。"
        case .unsupportedHDR: return "MVP 使用 SDR 相机输入，请关闭 HDR 捕获。"
        case .invalidMapping: return "相机方向或模型输入映射无效。"
        }
    }
}
