import Foundation
import CoreVideo
import Metal
import QuartzCore
import IOSurface
import simd

struct ReconstructGPUFence {
    let event: MTLSharedEvent
    let value: UInt64
}

struct ReconstructHybridInput {
    let depthTexture: MTLTexture
    let sourceFrame: FramePacket
    let cameraFrame: FramePacket
    let mapping: CameraModelMapping
    let generation: UInt64
    let waits: [ReconstructGPUFence]
    let release: ReconstructGPUFence
}

struct ReconstructCompletion {
    let workID:String
    let sourceFrame: FramePacket
    let cameraFrame: FramePacket
    let generation: UInt64
    let pipeline: String
    let milliseconds: Double
    let gpuMilliseconds: Double?
    let presented: Bool
    let operation: String
    let producerEncodeMilliseconds: Double?
    let queueCompletionMilliseconds: Double?
}

/// GPU timestamp duration and CPU producer-completion latency are distinct.
/// Only timestamp-query measurements may populate inferenceGpuMilliseconds.
struct ReconstructTimingMeasurement {
    let workID: String
    let generation: UInt64
    let frameID: UInt64
    let cameraFrameID: UInt64?
    let measurement: String
    let inferenceGpuMilliseconds: Double?
    let renderGpuMilliseconds: Double?
    let renderTimestampStatus:String?
    let diagnostic:[String:Any]?
    let producerCompletionLatencyMilliseconds: Double?
    let telemetryReadbackBytes: Int
}

/// The only native-to-JS camera/presentation lease for both reconstruct paths.
/// One borrowed job and one replaceable camera candidate bound memory. A slot
/// remains owned through the producer receipt AND the Metal completion callback.
/// No pixel bytes, CPU mappings, meshes or RawDepth objects enter this path.
final class ReconstructBridge: @unchecked Sendable {
    private final class Slot {
        let index: Int
        let surface: IOSurfaceRef
        let texture: MTLTexture
        let event: MTLSharedEvent
        var value: UInt64 = 0
        var busy = false
        init(index: Int, device: MTLDevice) throws {
            self.index = index
            let rowBytes = IOSurfaceAlignProperty(kIOSurfaceBytesPerRow, 448 * 4)
            let properties: [String: Any] = [
                kIOSurfaceWidth as String: 448, kIOSurfaceHeight as String: 448,
                kIOSurfaceBytesPerElement as String: 4, kIOSurfaceBytesPerRow as String: rowBytes,
                kIOSurfaceAllocSize as String: rowBytes * 448,
                kIOSurfacePixelFormat as String: kCVPixelFormatType_DisparityFloat32,
            ]
            guard let surface = IOSurfaceCreate(properties as CFDictionary),
                  let event = device.makeSharedEvent() else { throw Self.unavailable() }
            let descriptor = MTLTextureDescriptor.texture2DDescriptor(pixelFormat: .r32Float, width: 448, height: 448, mipmapped: false)
            descriptor.usage = [.shaderRead, .renderTarget]
            descriptor.storageMode = .shared
            guard let texture = device.makeTexture(descriptor: descriptor, iosurface: surface, plane: 0) else {
                throw Self.unavailable()
            }
            self.surface = surface; self.texture = texture; self.event = event
            texture.label = "Reconstruct R32 IOSurface \(index)"
            event.label = "Reconstruct Metal-to-Dawn release \(index)"
        }
        private static func unavailable() -> RelightError {
            RelightError(code: "GPU_INTEROP_UNAVAILABLE", message: "R32Float IOSurface / MTLSharedEvent is unavailable on this device.")
        }
        var descriptor: [String: Any] {
            ["pointer": String(UInt(bitPattern: Unmanaged.passUnretained(surface).toOpaque())),
             "width": 448, "height": 448, "format": "r32float", "slot": index,
             "waitFence": ["pointer": Self.pointer(event), "value": String(value)]]
        }
        var release: ReconstructGPUFence { ReconstructGPUFence(event: event, value: value + 1) }
        static func pointer(_ event: MTLSharedEvent) -> String {
            String(UInt(bitPattern: Unmanaged.passUnretained(event as AnyObject).toOpaque()))
        }
    }
    private struct Configuration: Equatable {
        let pipeline: String
        let timing: String
        let model: DepthModelKind
        let epoch: UInt64
        let generation: UInt64
        let active: Bool
    }
    private struct Work {
        let leasedAt = ProcessInfo.processInfo.systemUptime
        let id: String
        let configuration: Configuration
        let source: FramePacket?
        let camera: FramePacket?
        let mapping: CameraModelMapping?
        let slot: Slot?
        let op: String
        let layer: CAMetalLayer?
        let descriptor: [String: Any]
    }
    private struct TimingContext {
        let configuration: Configuration
        let frameID: UInt64
        let cameraFrameID: UInt64
        let operation: String
        let leasedAt: TimeInterval
        var gpuReported = false
        var producerReported = false
    }
    private final class ProducerObservation {
        private let lock = NSLock()
        private var remaining: Int
        private let completion: () -> Void
        init(count: Int, completion: @escaping () -> Void) { remaining = count; self.completion = completion }
        func signal() {
            lock.lock(); remaining -= 1; let complete = remaining == 0; lock.unlock()
            if complete { completion() }
        }
    }
    private let lock = NSLock()
    private let drainQueue: MTLCommandQueue?
    private let timingListener = MTLSharedEventListener(dispatchQueue: DispatchQueue(label: "Reconstruct producer event timing", qos: .utility))
    private var slots: [Slot] = []
    private var capabilityError: String?
    private var configuration: Configuration?
    private var loadedGeneration: UInt64?
    private var failedGeneration: UInt64?
    private var active: Work?
    private var consuming: [String: Work] = [:]
    private var quarantined: Set<String> = []
    private var candidate: FramePacket?
    private var lastOfferedFrameID: UInt64?
    private var latestCamera: FramePacket?
    private var completedSource: FramePacket?
    private var layer: CAMetalLayer?
    private var drawRequested = false
    private var liveRedrawPending = false
    private var closed = false
    private var jsAttached = false
    private var detachConfiguration: Configuration?
    private var releaseModelPending = false
    private var residentModelPossible = false
    private enum PresentationOwner: String { case native, acquiringDawn, dawn }
    private var presentationOwner: PresentationOwner = .native
    private var presentationGeneration: UInt64?
    private var waiter: (([String: Any]?) -> Void)?
    private var drainWaiters: [() -> Void] = []
    private var timingContexts: [String: TimingContext] = [:]
    private var timingOrder: [String] = []
    private var recoverableDropCount: UInt64 = 0
    private var lastRecoverableDrop: String?
    private var timingDebugEnabled=false
    private var timingDiagnosticsRemaining=0

    /// Set callbacks once at construction. All callbacks run outside the lock.
    /// drawMetadata always runs synchronously on the main thread. Other callbacks
    /// may run on an Expo call, AR delegate, or Metal completion thread; callers
    /// must dispatch UI/runtime actor mutations to their owning executor.
    var drawMetadata: ((FramePacket) -> [String: Any])?
    var onReady: ((UInt64) -> Void)?
    var onFailure: ((String) -> Void)?
    var onCompletedFrame: ((ReconstructCompletion) -> Void)?
    var onHybridWork: ((ReconstructHybridInput, @escaping (Result<Void, Error>) -> Void) -> Void)?
    var onHybridDraw: ((FramePacket) -> Void)?
    var onTiming: ((ReconstructTimingMeasurement) -> Void)?
    var onCapabilities: (([String: Any]) -> Void)?
    /// Called outside the lock before the first pure frame leases CAMetalLayer.
    /// Native drawing stops immediately; acknowledge only AFTER Metal drains.
    /// A stale acknowledgment cannot grant a new generation's layer ownership.
    var onAcquirePresentation: ((UInt64, @escaping () -> Void) -> Void)?

    init(device: MTLDevice?) {
        drainQueue = device?.makeCommandQueue()
        drainQueue?.label = "Reconstruct stale producer fence drain"
        guard let device else {
            capabilityError = "A native Metal device is unavailable."; return
        }
        do { slots = try (0..<3).map { try Slot(index: $0, device: device) } }
        catch { capabilityError = error.localizedDescription }
    }

    var isDrained: Bool {
        lock.lock(); defer { lock.unlock() }
        return active == nil && consuming.isEmpty && detachConfiguration == nil
    }
    var nativePrerollAllowed: Bool {
        lock.lock(); defer { lock.unlock() }
        return !closed && configuration?.active == true && configuration?.pipeline == "typegpu" &&
            presentationOwner == .native && detachConfiguration == nil
    }
    var dawnOwnsPresentation: Bool {
        lock.lock(); defer { lock.unlock() }; return presentationOwner == .dawn || jsAttached
    }
    var modelResourcesResident: Bool {
        lock.lock(); defer { lock.unlock() }; return residentModelPossible
    }
    var ownershipDiagnostics: [String: Any] {
        lock.lock(); defer { lock.unlock() }
        return ["presentationOwner": presentationOwner.rawValue, "modelResourcesResident": residentModelPossible,
                "releaseModelPending": releaseModelPending,"recoverableDropCount":recoverableDropCount,
                "lastRecoverableDrop":lastRecoverableDrop ?? NSNull() as Any]
    }
    func setTimingDebugEnabled(_ enabled:Bool){
        lock.lock();timingDebugEnabled=enabled;timingDiagnosticsRemaining=enabled ? 8:0;lock.unlock()
    }
    /// Owner handoff barrier: disable first, then await this before another API
    /// starts acquiring drawables from the same CAMetalLayer. Late/stale receipts
    /// and Metal consumer callbacks settle this barrier even after close().
    func drain() async {
        await withCheckedContinuation { continuation in
            lock.lock()
            if active == nil && consuming.isEmpty && detachConfiguration == nil { lock.unlock(); continuation.resume() }
            else { drainWaiters.append { continuation.resume() }; lock.unlock() }
        }
    }
    var interopCapability: [String: Any] {
        ["r32FloatIOSurface": slots.count == 3, "sharedEvent": slots.count == 3,
         "slots": slots.count, "cpuReadbackBytes": 0, "nativePresentationHandoff": onAcquirePresentation != nil,
         "error": capabilityError ?? NSNull() as Any]
    }

    /// Advance generation whenever model, pipeline, timing, epoch or crop changes.
    /// Old borrowed jobs retain their original packets/layer until acknowledged.
    func configure(pipeline: String, timing: String, model: DepthModelKind, epoch: UInt64,
                   generation: UInt64, active enabled: Bool = true, releaseModel: Bool = false) {
        lock.lock()
        guard !closed else { lock.unlock(); return }
        let next = Configuration(pipeline: pipeline, timing: timing, model: model, epoch: epoch, generation: generation,
                                 active: enabled && model.isDepthART && ["typegpu", "typegpuMetal"].contains(pipeline))
        if configuration != next {
            if jsAttached, let previous = configuration,
               !next.active || previous.pipeline != next.pipeline {
                detachConfiguration = detachConfiguration ?? previous
            }
            configuration = next; candidate = nil; completedSource = nil; lastOfferedFrameID = nil
            loadedGeneration = nil; failedGeneration = nil; drawRequested = true; liveRedrawPending = false
            if !jsAttached { presentationOwner = .native; presentationGeneration = nil }
            if latestCamera?.geometry.epoch != epoch { latestCamera = nil }
        }
        if releaseModel, residentModelPossible, let previous = detachConfiguration ?? configuration {
            releaseModelPending = true; detachConfiguration = previous
        }
        lock.unlock(); wake()
    }

    func attach(layer: CAMetalLayer?) {
        lock.lock()
        if self.layer !== layer, jsAttached, let configuration { detachConfiguration = detachConfiguration ?? configuration }
        self.layer = layer; drawRequested = layer != nil; lock.unlock(); wake()
    }

    func offer(frame: FramePacket) {
        lock.lock()
        guard !closed, let config = configuration, config.active, config.epoch == frame.geometry.epoch else { lock.unlock(); return }
        guard lastOfferedFrameID.map({ frame.geometry.id > $0 }) ?? true else { lock.unlock(); return }
        lastOfferedFrameID = frame.geometry.id
        latestCamera = frame; candidate = frame
        lock.unlock(); wake()
    }

    func requestDraw() {
        lock.lock()
        guard !closed else { lock.unlock(); return }
        drawRequested = true
        let nativeDraw = configuration?.pipeline == "typegpuMetal"
        let camera = configuration?.timing == "live" ? latestCamera : completedSource
        if nativeDraw, camera != nil { drawRequested = false }
        lock.unlock()
        if nativeDraw, let camera { onHybridDraw?(camera) }
        wake()
    }

    /// A waiting promise replaces polling. A second concurrent consumer receives
    /// nil instead of orphaning the first continuation.
    func next() async -> [String: Any]? {
        await withCheckedContinuation { continuation in
            next { continuation.resume(returning: $0) }
        }
    }

    func next(completion: @escaping ([String: Any]?) -> Void) {
        lock.lock()
        if waiter != nil { lock.unlock(); completion(nil); return }
        waiter = completion; lock.unlock(); wake()
    }

    /// Timestamp-only asynchronous telemetry can arrive before or after finish.
    /// Retain bounded identity metadata, never camera/surface leases, for it.
    @discardableResult
    func reportTiming(id: String, measurement: [String: Any]) -> Bool {
        lock.lock()
        guard !closed, var context = timingContexts[id], configuration == context.configuration,
              Self.uint64(measurement["generation"]) == context.configuration.generation,
              Self.uint64(measurement["frameId"]) == context.frameID,
              measurement["measurement"] as? String == "timestamp-query",!context.gpuReported else { lock.unlock(); return false }
        let inference=(measurement["inferenceGpuMilliseconds"] as? NSNumber)?.doubleValue
        let render=timingDebugEnabled ? (measurement["renderGpuMilliseconds"] as? NSNumber)?.doubleValue:nil
        let bytes=(measurement["telemetryReadbackBytes"] as? NSNumber)?.intValue ?? 0
        let durations=[inference,render].compactMap{$0}
        let status=timingDebugEnabled ? measurement["renderTimestampStatus"] as? String:nil
        var diagnostic:[String:Any]?
        if timingDebugEnabled,timingDiagnosticsRemaining>0,let candidate=measurement["diagnostic"] as? [String:Any],
           JSONSerialization.isValidJSONObject(candidate),let data=try? JSONSerialization.data(withJSONObject:candidate),data.count<=2048 {diagnostic=candidate}
        guard (!durations.isEmpty || diagnostic != nil || status != nil),durations.allSatisfy({$0.isFinite && $0>0 && $0<=60_000}),
              [16,32].contains(bytes),!(inference != nil && render != nil && bytes != 32),
              inference == nil || context.operation == "infer",
              (render == nil && status == nil) || (context.configuration.pipeline == "typegpu" && Self.uint64(measurement["cameraFrameId"]) == context.cameraFrameID),
              status == nil || ["valid","zero-begin","zero-end","non-increasing","out-of-range"].contains(status!) else {
            lock.unlock();return false
        }
        if diagnostic != nil {timingDiagnosticsRemaining-=1}
        context.gpuReported = true; timingContexts[id] = context; lock.unlock()
        onTiming?(ReconstructTimingMeasurement(workID: id, generation: context.configuration.generation, frameID: context.frameID,
            cameraFrameID:context.cameraFrameID,measurement:"timestamp-query",inferenceGpuMilliseconds:inference,renderGpuMilliseconds:render,
            renderTimestampStatus:status,diagnostic:diagnostic,producerCompletionLatencyMilliseconds:nil,telemetryReadbackBytes:bytes))
        return true
    }

    /// Returns true for a recognized lease even when its generation became stale.
    /// JS must retain exported GPUSharedFence objects until this call returns.
    @discardableResult
    func finish(id: String, receipt: [String: Any]) -> Bool {
        lock.lock()
        guard let work = active, work.id == id else { lock.unlock(); return false }
        active = nil
        let current = !closed && configuration == work.configuration
        let generation = Self.uint64(receipt["generation"])
        let milliseconds = (receipt["milliseconds"] as? NSNumber)?.doubleValue ?? -1
        let errorText = receipt["error"] as? String
        let validReceipt = generation == work.configuration.generation && milliseconds.isFinite && milliseconds >= 0 &&
            ((receipt["cpuReadbackBytes"] as? NSNumber)?.intValue ?? 0) == 0
        let error = errorText ?? (validReceipt ? nil : "Invalid reconstruct completion receipt.")
        if work.op == "detach" {
            let releaseRequested = work.descriptor["releaseModel"] as? Bool == true
            let retirementAcknowledged = !releaseRequested || receipt["releasedModel"] as? Bool == true
            if error == nil, retirementAcknowledged {
                jsAttached = false; detachConfiguration = nil; presentationOwner = .native; presentationGeneration = nil
                if releaseRequested { residentModelPossible = false; releaseModelPending = false; loadedGeneration = nil }
            } else { active = work }
            lock.unlock()
            if let error { onFailure?("Dawn canvas detach failed: \(error)") }
            else if !retirementAcknowledged { onFailure?("DepthART model resource retirement was not acknowledged.") }
            notifyDrained(); wake(); return true
        }
        if work.source == nil {
            if current {
                if error == nil { loadedGeneration = work.configuration.generation }
                else { failedGeneration = work.configuration.generation }
            }
            lock.unlock()
            if current, let capabilities = receipt["capabilities"] as? [String: Any] { onCapabilities?(capabilities) }
            if current { if let error { onFailure?(error) } else { onReady?(work.configuration.generation) } }
            notifyDrained(); wake(); return true
        }
        if let slot = work.slot {
            // Promote the exported native events to strong references while JS
            // still owns the Dawn fences. Do not destroy JS fences before finish.
            let waits: [ReconstructGPUFence]
            do { waits = try Self.readFences(receipt["producerFences"]) }
            catch {
                // A successful submission without a transferable fence cannot be
                // consumed safely. Keep the lease quarantined until host teardown.
                consuming[id] = work; quarantined.insert(id)
                if current { failedGeneration = work.configuration.generation }
                lock.unlock()
                if current { onFailure?("Invalid producer fence; shared surface is quarantined until host teardown.") }
                wake(); return true
            }
            consuming[id] = work
            let release = slot.release
            lock.unlock()
            if current, error == nil { observeProducer(work, waits: waits) }
            let complete: (Result<Void, Error>) -> Void = { [self] result in
                // Metal consumer completion is the final ownership boundary, even
                // after a switch/close; stale work still signals its return fence.
                if case .failure(let consumerError) = result {
                    let detail=consumerError as NSError
                    let failure="Metal reconstruct consumer [\(detail.domain):\(detail.code)] frame=\(work.source?.geometry.id ?? 0) generation=\(work.configuration.generation): \(consumerError.localizedDescription)"
                    let recoverable=detail.userInfo["ReconstructRecoverableDrop"] as? Bool == true
                    self.drain(waits: waits, release: release) { self.finishConsumption(work, receipt: receipt, error: error ?? failure, recoverable:recoverable) }
                } else { self.finishConsumption(work, receipt: receipt, error: error) }
            }
            if current, error == nil, let source = work.source, let camera = work.camera,
               let mapping = work.mapping, let consumer = onHybridWork {
                consumer(ReconstructHybridInput(depthTexture: slot.texture, sourceFrame: source, cameraFrame: camera,
                    mapping: mapping, generation: work.configuration.generation, waits: waits, release: release), complete)
            } else {
                let failure = error ?? (current && onHybridWork == nil ? "The native Metal reconstruct consumer is unavailable." : nil)
                drain(waits: waits, release: release) { self.finishConsumption(work, receipt: receipt, error: failure) }
            }
        } else {
            if current, error == nil, let source = work.source {
                completedSource = source
                if work.op == "infer", work.configuration.timing == "live", latestCamera?.geometry.id != source.geometry.id {
                    liveRedrawPending = true
                }
            }
            if current, error != nil {
                failedGeneration = work.configuration.generation
                // Keep a live native camera available after a pure GPU failure,
                // but first make JS relinquish any configured native canvas.
                if jsAttached { detachConfiguration = work.configuration }
            }
            lock.unlock()
            if current { publish(work, receipt: receipt, error: error) }
        }
        notifyDrained(); wake(); return true
    }

    func close() {
        lock.lock()
        if jsAttached || residentModelPossible, let configuration {
            detachConfiguration = detachConfiguration ?? configuration
            releaseModelPending = residentModelPossible
        }
        closed = true; candidate = nil; latestCamera = nil; completedSource = nil; layer = nil
        lock.unlock(); wake()
    }

    /// JS cannot import another pointer once its host runtime has been destroyed.
    /// Dawn's imported NativeVideoFrames/SharedTextureMemory retain their native
    /// resources independently. Already-submitted Metal consumers keep their Work.
    func abandonDestroyedJavaScriptRuntime() {
        close()
        lock.lock()
        if let slot = active?.slot { slot.busy = false }
        active = nil; jsAttached = false; detachConfiguration = nil; releaseModelPending = false; residentModelPossible = false
        presentationOwner = .native; presentationGeneration = nil
        timingContexts.removeAll(); timingOrder.removeAll()
        // Quarantined receipts have no native command callback; release them only
        // after JS teardown, where Dawn owns any remaining submitted references.
        for id in quarantined { consuming.removeValue(forKey: id) }
        quarantined.removeAll()
        lock.unlock()
        notifyDrained()
    }

    private func wake() {
        lock.lock()
        guard let waiter else { lock.unlock(); return }
        guard active == nil else { lock.unlock(); return }
        if let detach = detachConfiguration {
            let id = UUID().uuidString
            let descriptor: [String: Any] = ["id": id, "kind": "detach", "model": detach.model.rawValue,
                "generation": detach.generation, "pipeline": detach.pipeline, "timing": detach.timing, "releaseModel": releaseModelPending]
            active = Work(id: id, configuration: detach, source: nil, camera: nil, mapping: nil, slot: nil, op: "detach", layer: nil, descriptor: descriptor)
            self.waiter = nil; lock.unlock(); waiter(descriptor); return
        }
        if closed {
            self.waiter = nil; lock.unlock(); waiter(["kind": "finished"]); return
        }
        guard let config = configuration, config.active,
              failedGeneration != config.generation else { lock.unlock(); return }
        if config.pipeline == "typegpuMetal", let capabilityError {
            failedGeneration = config.generation; self.waiter = nil; lock.unlock()
            onFailure?(capabilityError); waiter(["kind": "finished"]); return
        }
        let id = UUID().uuidString
        var descriptor: [String: Any] = ["id": id, "model": config.model.rawValue, "generation": config.generation,
                                       "pipeline": config.pipeline, "timing": config.timing]
        if loadedGeneration != config.generation {
            descriptor["kind"] = "load"
            descriptor["timingDebug"] = timingDebugEnabled
            descriptor["nativeCapabilities"] = interopCapability
            if let first = slots.first { descriptor["preflightSurface"] = first.descriptor }
            active = Work(id: id, configuration: config, source: nil, camera: nil, mapping: nil, slot: nil, op: "load", layer: nil, descriptor: descriptor)
            residentModelPossible = true
            self.waiter = nil; lock.unlock(); waiter(descriptor); return
        }
        guard let layer, layer.drawableSize.width > 0, layer.drawableSize.height > 0 else { lock.unlock(); return }
        if config.pipeline == "typegpu", presentationOwner != .dawn {
            guard candidate != nil || completedSource != nil else { lock.unlock(); return }
            if presentationOwner == .acquiringDawn { lock.unlock(); return }
            guard let acquire = onAcquirePresentation else {
                failedGeneration = config.generation; lock.unlock()
                onFailure?("The native camera-to-Dawn presentation handoff is unavailable."); return
            }
            presentationOwner = .acquiringDawn; presentationGeneration = config.generation
            lock.unlock()
            acquire(config.generation) { [weak self] in self?.nativePresentationReleased(generation: config.generation) }
            return
        }
        let op: String
        let source: FramePacket
        if liveRedrawPending, config.pipeline == "typegpu", let frame = completedSource {
            source = frame; op = "draw"; liveRedrawPending = false
        }
        else if let frame = candidate { source = frame; op = "infer" }
        else if drawRequested, config.pipeline == "typegpu", let frame = completedSource { source = frame; op = "draw" }
        else { lock.unlock(); return }
        // A JS EndAccess receipt only submits the producer: its GPU inference
        // may still be running while Metal waits on the exported fence. Keep
        // the inference lease occupied through the consumer's GPU completion,
        // instead of treating CPU submission as the next-frame boundary.
        // Presentation of the independent completed surface stays unrestricted.
        if op == "infer", !consuming.isEmpty { lock.unlock(); return }
        let camera = config.timing == "live" ? latestCamera ?? source : source
        guard let mapping = CameraModelMapping.fullFrame(imageSize: SIMD2(source.geometry.imageWidth, source.geometry.imageHeight),
                modelSize: config.model.inputSize, displayTransform: source.displayTransform) else { lock.unlock(); return }
        let slot = config.pipeline == "typegpuMetal" && op == "infer" ? slots.first(where: { !$0.busy }) : nil
        if config.pipeline == "typegpuMetal", op == "infer", slot == nil { lock.unlock(); return }
        slot?.busy = true
        if op == "infer" { candidate = nil }
        drawRequested = false
        descriptor.merge(Self.frameDescriptor(source: source, camera: camera, mapping: mapping)) { _, new in new }
        descriptor["kind"] = "frame"; descriptor["op"] = op
        descriptor["timingDebug"] = timingDebugEnabled
        descriptor["layer"] = ["pointer": String(UInt(bitPattern: Unmanaged.passUnretained(layer).toOpaque())),
            "width": Int(layer.drawableSize.width), "height": Int(layer.drawableSize.height), "format": "bgra8unorm"]
        if let slot { descriptor["outputSurface"] = slot.descriptor }
        // Projection callback can read the runtime exchange; never invoke it
        // under this lock. Work already pins all referenced native objects.
        let metadata = drawMetadata
        active = Work(id: id, configuration: config, source: source, camera: camera, mapping: mapping, slot: slot, op: op, layer: layer, descriptor: descriptor)
        if let active {
            timingContexts[id] = TimingContext(configuration:config,frameID:source.geometry.id,cameraFrameID:camera.geometry.id,operation:op,leasedAt:active.leasedAt)
            timingOrder.append(id)
            while timingOrder.count > 64 { timingContexts.removeValue(forKey: timingOrder.removeFirst()) }
        }
        if config.pipeline == "typegpu" { jsAttached = true }
        self.waiter = nil; lock.unlock()
        if let metadata {
            descriptor["render"] = Thread.isMainThread ? metadata(camera) : DispatchQueue.main.sync { metadata(camera) }
        } else { descriptor["render"] = Self.defaultRender(width: layer.drawableSize.width, height: layer.drawableSize.height) }
        waiter(descriptor)
    }

    private func drain(waits: [ReconstructGPUFence], release: ReconstructGPUFence, completion: @escaping () -> Void) {
        guard let command = drainQueue?.makeCommandBuffer() else {
            // Keep ownership if the queue is unavailable; no CPU signal can prove
            // that the producer finished writing this shared surface.
            onFailure?("The GPU fence drain queue is unavailable."); return
        }
        command.label = "Drain cancelled reconstruct producer"
        for wait in waits { command.encodeWaitForEvent(wait.event, value: wait.value) }
        command.encodeSignalEvent(release.event, value: release.value)
        command.addCompletedHandler { _ in withExtendedLifetime(waits) { completion() } }
        command.commit()
    }

    private func finishConsumption(_ work: Work, receipt: [String: Any], error: String?, recoverable: Bool = false) {
        lock.lock()
        guard consuming.removeValue(forKey: work.id) != nil else { lock.unlock(); return }
        if let slot = work.slot { slot.value += 1; slot.busy = false }
        let current = !closed && configuration == work.configuration
        if current, error == nil { completedSource = work.source }
        if current, error != nil {
            if recoverable { recoverableDropCount &+= 1; lastRecoverableDrop = error }
            else { failedGeneration = work.configuration.generation }
        }
        lock.unlock()
        if current {
            if !recoverable { publish(work, receipt: receipt, error: error) }
            if error == nil || recoverable { requestDraw() }
        }
        notifyDrained(); wake()
    }

    private func notifyDrained() {
        lock.lock()
        guard active == nil && consuming.isEmpty && detachConfiguration == nil else { lock.unlock(); return }
        let waiters = drainWaiters; drainWaiters.removeAll(); lock.unlock()
        for waiter in waiters { waiter() }
    }

    private func nativePresentationReleased(generation: UInt64) {
        lock.lock()
        guard !closed, let config = configuration, config.active, config.pipeline == "typegpu",
              config.generation == generation, presentationOwner == .acquiringDawn,
              presentationGeneration == generation else { lock.unlock(); return }
        presentationOwner = .dawn; presentationGeneration = nil; lock.unlock(); wake()
    }

    private func observeProducer(_ work: Work, waits: [ReconstructGPUFence]) {
        // A zero-fence EndAccess has already completed on the producer. Normal
        // GPU writes export one or more events; observe ALL of their timelines.
        guard !waits.isEmpty else { producerCompleted(id: work.id); return }
        let id = work.id
        let observer = ProducerObservation(count: waits.count) { [weak self] in self?.producerCompleted(id: id) }
        for wait in waits {
            wait.event.notify(timingListener, atValue: wait.value) { _,_ in observer.signal() }
        }
    }

    private func producerCompleted(id: String) {
        lock.lock()
        guard !closed, var context = timingContexts[id], configuration == context.configuration,
              !context.producerReported else { lock.unlock(); return }
        context.producerReported = true; timingContexts[id] = context
        let milliseconds = max(0, (ProcessInfo.processInfo.systemUptime - context.leasedAt) * 1_000)
        lock.unlock()
        onTiming?(ReconstructTimingMeasurement(workID: id, generation: context.configuration.generation, frameID: context.frameID,
            cameraFrameID:context.cameraFrameID,measurement:"shared-event-wall",inferenceGpuMilliseconds:nil,renderGpuMilliseconds:nil,
            renderTimestampStatus:nil,diagnostic:nil,
            producerCompletionLatencyMilliseconds: milliseconds, telemetryReadbackBytes: 0))
    }

    private func publish(_ work: Work, receipt: [String: Any], error: String?) {
        if let error { onFailure?(error); return }
        guard let source = work.source, let camera = work.camera else { return }
        onCompletedFrame?(ReconstructCompletion(workID:work.id,sourceFrame: source, cameraFrame: camera, generation: work.configuration.generation,
            pipeline: work.configuration.pipeline, milliseconds: (receipt["milliseconds"] as? NSNumber)?.doubleValue ?? 0,
            gpuMilliseconds: (receipt["gpuMilliseconds"] as? NSNumber)?.doubleValue,
            presented: (receipt["presented"] as? Bool) ?? false, operation: work.op,
            producerEncodeMilliseconds: (receipt["producerEncodeMilliseconds"] as? NSNumber)?.doubleValue,
            queueCompletionMilliseconds: work.configuration.pipeline == "typegpu" ? (receipt["milliseconds"] as? NSNumber)?.doubleValue : nil))
    }

    private static func uint64(_ value: Any?) -> UInt64? {
        if let string = value as? String { return UInt64(string) }
        if let number = value as? NSNumber { return number.uint64Value }
        return nil
    }

    private static func readFences(_ value: Any?) throws -> [ReconstructGPUFence] {
        guard let values = value as? [[String: Any]], values.count <= 64 else { throw GeometryError.invalidInput }
        return try values.map { value in
            guard let pointer = uint64(value["pointer"]), pointer != 0,
                  let raw = UnsafeRawPointer(bitPattern: UInt(pointer)),
                  let timeline = uint64(value["value"]),
                  let event = Unmanaged<AnyObject>.fromOpaque(raw).takeUnretainedValue() as? MTLSharedEvent else {
                throw GeometryError.invalidInput
            }
            return ReconstructGPUFence(event: event, value: timeline)
        }
    }

    private static func matrix(_ m: simd_float3x3) -> [Float] {
        [m.columns.0.x,m.columns.0.y,m.columns.0.z,m.columns.1.x,m.columns.1.y,m.columns.1.z,m.columns.2.x,m.columns.2.y,m.columns.2.z]
    }
    private static func frameDescriptor(source: FramePacket, camera: FramePacket, mapping: CameraModelMapping) -> [String: Any] {
        let t = camera.displayTransform.inverted()
        let displayToImage = simd_float3x3(columns: (SIMD3(Float(t.a),Float(t.b),0),SIMD3(Float(t.c),Float(t.d),0),SIMD3(Float(t.tx),Float(t.ty),1)))
        let s = source.displayTransform.inverted()
        let sourceUV = simd_float3x3(columns: (SIMD3(Float(s.a),Float(s.b),0),SIMD3(Float(s.c),Float(s.d),0),SIMD3(Float(s.tx),Float(s.ty),1)))
        let imageUVToPixel = simd_float3x3(columns: (SIMD3(Float(source.geometry.imageWidth),0,0),SIMD3(0,Float(source.geometry.imageHeight),0),SIMD3(-0.5,-0.5,1)))
        let modelPixelToUV = simd_float3x3(columns: (SIMD3(1 / Float(448),0,0),SIMD3(0,1 / Float(448),0),SIMD3(0.5 / Float(448),0.5 / Float(448),1)))
        return ["pointer": String(UInt(bitPattern: Unmanaged.passUnretained(source.image).toOpaque())),
            "frameId": source.geometry.id, "epoch": source.geometry.epoch, "timestamp": source.geometry.timestamp,
            "imageWidth": source.geometry.imageWidth, "imageHeight": source.geometry.imageHeight, "width": 448, "height": 448,
            "modelToImage": matrix(mapping.modelToImage), "contentRect": [mapping.contentRect.x,mapping.contentRect.y,mapping.contentRect.z,mapping.contentRect.w],
            "cameraPointer": String(UInt(bitPattern: Unmanaged.passUnretained(camera.image).toOpaque())),
            "cameraFrameId": camera.geometry.id, "cameraTimestamp": camera.geometry.timestamp,
            "cameraImageWidth": camera.geometry.imageWidth, "cameraImageHeight": camera.geometry.imageHeight,
            "cameraDisplayToImage": matrix(displayToImage), "cameraDisplayToModel": matrix(modelPixelToUV * simd_inverse(mapping.modelToImage) * imageUVToPixel * sourceUV)]
    }
    private static func defaultRender(width: CGFloat, height: CGFloat) -> [String: Any] {
        let minimum = max(1, min(width, height))
        return ["mode": 0, "showBulbs": true, "aspectScale": [width / minimum,height / minimum], "lights": [],
                "exposure": 0.5, "relief": 0.85, "specular": 0.22, "shadow": 0.7, "occlusion": 0.55]
    }
}
