import Foundation
import CoreML
import CoreVideo
import QuartzCore
import simd

enum DA3ModelStatus: Equatable, Sendable {
    case loading
    case ready
    case failed(String)
}

/// One active request plus one replaceable latest frame, including during GPU preprocessing.
/// This engine only loads DA3-Small and never competes with rendering for Core ML GPU placement.
final class DA3Engine: @unchecked Sendable {
    private let control = DispatchQueue(label: "relight.depth.control", qos: .userInitiated)
    private let worker = DispatchQueue(label: "relight.depth.prediction", qos: .userInitiated)
    private let profiler: PipelineProfiler?
    private let preprocessor: CameraPreprocessing
    private let resourceBundle: Bundle
    private let onRawDepth: (FramePacket, RawDepth, String, Double, UInt64) -> Void
    private let onStatus: (DA3ModelStatus) -> Void
    private let gate = DepthWorkGate()
    private var model: MLModel?
    private var modelVersion = "DA3-Small 336x252"
    private let mailbox = DepthFrameMailbox()
    private var inFlight = false
    private var loading = false
    private var drainWaiters: [() -> Void] = []
    private var thermalState = ProcessInfo.processInfo.thermalState
    private var lastStart: CFTimeInterval = -.infinity
    private var wakeup: DispatchWorkItem?

    init(preprocessor: CameraPreprocessing, resourceBundle: Bundle, profiler: PipelineProfiler? = nil,
         onRawDepth: @escaping (FramePacket, RawDepth, String, Double, UInt64) -> Void,
         onStatus: @escaping (DA3ModelStatus) -> Void) {
        self.profiler = profiler
        self.preprocessor = preprocessor
        self.resourceBundle = resourceBundle
        self.onRawDepth = onRawDepth
        self.onStatus = onStatus
        control.async { self.loadModel() }
    }

    func submit(_ frame: FramePacket) {
        guard let token = gate.token(for: frame.geometry.epoch) else { return }
        // Capture no image in a dispatch closure; the newest mailbox and active request
        // are the only owners even if Core ML stalls indefinitely.
        // Carry the token captured at submission. An invalidation may occur before
        // the mailbox write; that late write must never acquire the new revision.
        let shouldWake = mailbox.replace(frame, token: token)
        guard shouldWake else { return }
        control.async { [self] in
            mailbox.consumeWakeup()
            pump()
        }
    }

    /// Invalidations take effect synchronously; queued control work cannot revive old requests.
    func reset(epoch: UInt64) {
        gate.reset(epoch: epoch)
        invalidatePending()
    }

    func suspend(epoch: UInt64) {
        gate.suspend(epoch: epoch)
        invalidatePending()
    }

    func resume(epoch: UInt64) {
        gate.resume(epoch: epoch)
        invalidatePending()
        control.async { self.pump() }
    }

    func setConsumerRevision(_ revision: UInt64) {
        gate.setRevision(revision)
        invalidatePending()
    }

    func close() {
        gate.close()
        clearMailbox()
        control.async { [self] in
            cancelWakeup()
            model = nil
            finishDrainingIfPossible()
        }
    }

    /// Call after close (or suspend) to await uncancellable Metal/Core ML work and its consumer.
    func drain() async {
        await withCheckedContinuation { continuation in
            control.async { [self] in
                drainWaiters.append { continuation.resume() }
                finishDrainingIfPossible()
            }
        }
    }

    func setThermalState(_ state: ProcessInfo.ThermalState) {
        control.async { [self] in
            guard !gate.isClosed else { return }
            thermalState = state
            if state == .critical { clearMailbox() }
            cancelWakeup()
            pump()
        }
    }

    private func invalidatePending() {
        clearMailbox()
        control.async { [self] in
            cancelWakeup()
            lastStart = -.infinity
        }
    }

    private func cancelWakeup() {
        wakeup?.cancel()
        wakeup = nil
    }

    private func emit(_ status: DA3ModelStatus) {
        guard !gate.isClosed else { return }
        onStatus(status)
    }

    private func loadModel() {
        guard !loading, !gate.isClosed else { return }
        loading = true
        emit(.loading)
        worker.async { [self] in
            let result: Result<MLModel, Error> = Result {
                let source = try RelightResources.modelURL(in: resourceBundle)
                let compiled = source.pathExtension == "mlpackage" ? try MLModel.compileModel(at: source) : source
                let configuration = MLModelConfiguration()
                configuration.computeUnits = .cpuAndNeuralEngine
                let model = try MLModel(contentsOf: compiled, configuration: configuration)
                let size = DepthModelKind.da3.inputSize
                guard let image = model.modelDescription.inputDescriptionsByName["image"]?.imageConstraint,
                      image.pixelsWide == size.x, image.pixelsHigh == size.y,
                      model.modelDescription.outputDescriptionsByName["depth"] != nil,
                      model.modelDescription.outputDescriptionsByName["confidence"] != nil else {
                    throw EngineError.incompatibleModel
                }
                return model
            }
            control.async { [self] in
                loading = false
                guard !gate.isClosed else { finishDrainingIfPossible(); return }
                switch result {
                case .success(let loaded):
                    model = loaded
                    let metadata = loaded.modelDescription.metadata[.creatorDefinedKey] as? [String: String]
                    modelVersion = metadata?["relight.model_version"] ?? metadata?["da3.model_version"] ?? "DA3-Small 336x252"
                    emit(.ready)
                    pump()
                case .failure(let error):
                    clearMailbox()
                    emit(.failed(error.localizedDescription))
                }
                finishDrainingIfPossible()
            }
        }
    }

    private func pump() {
        guard gate.isActive, thermalState != .critical else { clearMailbox(); return }
        guard !inFlight, !loading, let model else { return }
        guard mailbox.hasPending else { return }
        let interval: Double = thermalState == .serious ? 0.5 : 0.2
        let remaining = interval - (CACurrentMediaTime() - lastStart)
        if remaining > 0 {
            guard wakeup == nil else { return }
            let item = DispatchWorkItem { [weak self] in
                guard let self else { return }
                self.wakeup = nil
                self.pump()
            }
            wakeup = item
            control.asyncAfter(deadline: .now() + remaining, execute: item)
            return
        }
        guard let submission = mailbox.takeCurrent(using: gate) else { return }
        let frame = submission.frame
        let token = submission.token
        inFlight = true
        lastStart = CACurrentMediaTime()
        let version = modelVersion
        profiler?.latency(.depthInputAge, frame: frame.geometry)
        let pipeline = profiler?.begin(.depthPipeline, frame: frame.geometry)
        let preprocessing = profiler?.begin(.preprocessWall, frame: frame.geometry)
        preprocessor.prepareInput(frame, modelSize: DepthModelKind.da3.inputSize) { [self] result in
            if let preprocessing { profiler?.end(preprocessing, succeeded: (try? result.get()) != nil) }
            worker.async { [self] in
                var pipelineSuccess = false
                var failureNote = ""
                defer {
                    if let pipeline { profiler?.end(pipeline, succeeded: pipelineSuccess, note: failureNote) }
                    control.async { self.finish() }
                }
                do {
                    let prepared = try result.get()
                    guard gate.accepts(token), control.sync(execute: { thermalState != .critical }) else { return }
                    // Keep the prepared CVPixelBuffer and source camera alive for the entire
                    // synchronous ML call, including feature-provider/internal lazy reads.
                    let output: MLFeatureProvider
                    let start = CACurrentMediaTime()
                    let prediction = profiler?.begin(.inference, frame: frame.geometry)
                    do {
                        output = try withExtendedLifetime((prepared, frame)) {
                            let input = try MLDictionaryFeatureProvider(dictionary: [
                                "image": MLFeatureValue(pixelBuffer: prepared.image)
                            ])
                            return try autoreleasepool { try model.prediction(from: input) }
                        }
                        if let prediction { profiler?.end(prediction) }
                    } catch {
                        if let prediction { profiler?.end(prediction, succeeded: false, note: error.localizedDescription) }
                        throw error
                    }
                    let milliseconds = (CACurrentMediaTime() - start) * 1000
                    guard gate.accepts(token) else { return }
                    let reading = profiler?.begin(.outputRead, frame: frame.geometry)
                    var readSuccess = false
                    defer { if let reading { profiler?.end(reading, succeeded: readSuccess) } }
                    guard let depth = output.featureValue(for: "depth")?.multiArrayValue,
                          let confidence = output.featureValue(for: "confidence")?.multiArrayValue else {
                        throw EngineError.missingOutput
                    }
                    var values = try Self.readImage(depth)
                    var confidences = try Self.readImage(confidence)
                    guard values.width == confidences.width, values.height == confidences.height else {
                        throw EngineError.invalidOutput
                    }
                    try Self.maskPadding(depth: &values.data, confidence: &confidences.data,
                                         width: values.width, height: values.height,
                                         validRect: prepared.validModelRect)
                    let raw = RawDepth(width: values.width, height: values.height,
                                       values: values.data, confidence: confidences.data,
                                       modelToImage: prepared.modelToImage, semantics: .relativeDepth)
                    readSuccess = true
                    guard gate.accepts(token), control.sync(execute: { thermalState != .critical }) else { return }
                    // The consumer also checks epoch/revision after its geometry work. It runs
                    // here so expensive reconstruction never blocks the control queue.
                    onRawDepth(frame, raw, version, milliseconds, token.revision)
                    pipelineSuccess = true
                } catch {
                    // Busy preprocessing and individual prediction failures are dropped
                    // samples. They must not turn a successfully loaded model into a fatal
                    // MODEL_FAILED state; the next newest frame remains eligible to run.
                    failureNote = error.localizedDescription
                }
            }
        }
    }

    private func finish() {
        inFlight = false
        pump()
        finishDrainingIfPossible()
    }

    private func finishDrainingIfPossible() {
        guard !inFlight, !loading else { return }
        let waiters = drainWaiters
        drainWaiters.removeAll()
        for waiter in waiters { waiter() }
    }

    private func clearMailbox() {
        mailbox.clear()
    }

    /// Rect bounds refer to integer model pixel-center indices, min inclusive / max exclusive.
    /// Letterbox pixels must not become geometry even when their transform maps inside the sensor.
    static func maskPadding(depth: inout [Float], confidence: inout [Float],
                            width: Int, height: Int, validRect: CGRect) throws {
        guard width > 0, height > 0, depth.count == width * height,
              confidence.count == depth.count,
              validRect.minX.isFinite, validRect.minY.isFinite,
              validRect.maxX.isFinite, validRect.maxY.isFinite else {
            throw EngineError.invalidOutput
        }
        for y in 0..<height {
            for x in 0..<width {
                if CGFloat(x) < validRect.minX || CGFloat(x) >= validRect.maxX ||
                   CGFloat(y) < validRect.minY || CGFloat(y) >= validRect.maxY {
                    depth[y * width + x] = 0
                    confidence[y * width + x] = 0
                }
            }
        }
    }

    /// MLMultiArray may have padded rows or non-contiguous batch dimensions.
    /// Only singleton leading axes are accepted; H/W and their actual strides are honored.
    static func readImage(_ array: MLMultiArray, expectedSize: SIMD2<Int> = SIMD2(336, 252)) throws -> (width: Int, height: Int, data: [Float]) {
        let shape = array.shape.map(\.intValue)
        let strides = array.strides.map(\.intValue)
        guard shape.count >= 2, shape.count == strides.count,
              shape.dropLast(2).allSatisfy({ $0 == 1 }),
              shape.suffix(2).allSatisfy({ $0 > 0 }), strides.allSatisfy({ $0 > 0 }) else {
            throw EngineError.invalidOutput
        }
        let width = shape[shape.count - 1], height = shape[shape.count - 2]
        guard width == expectedSize.x, height == expectedSize.y, width > 0, height > 0, width <= 1024, height <= 1024 else { throw EngineError.invalidOutput }
        let row = strides[strides.count - 2], col = strides[strides.count - 1]
        var result = [Float](repeating: 0, count: width * height)
        for y in 0..<height {
            for x in 0..<width {
                let offset = y * row + x * col
                let value: Float
                switch array.dataType {
                case .float16: value = Float(array.dataPointer.assumingMemoryBound(to: Float16.self)[offset])
                case .float32: value = array.dataPointer.assumingMemoryBound(to: Float.self)[offset]
                case .double: value = Float(array.dataPointer.assumingMemoryBound(to: Double.self)[offset])
                default: throw EngineError.invalidOutput
                }
                // Invalid depth/confidence is masked downstream; never let NaN enter geometry.
                result[y * width + x] = value.isFinite && value > 0 ? value : 0
            }
        }
        return (width, height, result)
    }

    enum EngineError: LocalizedError {
        case incompatibleModel, missingOutput, invalidOutput
        var errorDescription: String? {
            switch self {
            case .incompatibleModel: return "DA3 model input dimensions or outputs do not match the native pipeline."
            case .missingOutput: return "DA3 model output is missing."
            case .invalidOutput: return "DA3 output dimensions, type, or valid image region are invalid."
            }
        }
    }
}

/// The frame and the consumer/epoch token form one immutable queued submission.
/// Keeping them together closes the token-check -> invalidation -> mailbox-write race.
final class DepthFrameMailbox: @unchecked Sendable {
    struct Submission: @unchecked Sendable {
        let frame: FramePacket
        let token: DepthWorkGate.Token
    }
    private let lock = NSLock()
    private var latest: Submission?
    private var wakeScheduled = false

    /// Returns true only when the producer must enqueue a control-queue wakeup.
    func replace(_ frame: FramePacket, token: DepthWorkGate.Token) -> Bool {
        lock.lock(); defer { lock.unlock() }
        latest = Submission(frame: frame, token: token)
        let shouldWake = !wakeScheduled
        wakeScheduled = true
        return shouldWake
    }

    func consumeWakeup() {
        lock.lock(); defer { lock.unlock() }
        wakeScheduled = false
    }

    var hasPending: Bool {
        lock.lock(); defer { lock.unlock() }
        return latest != nil
    }

    /// The same boundary is used by the inference pump and invalidation regression tests.
    /// Later invalidation is still checked before ML and again before depth delivery.
    func takeCurrent(using gate: DepthWorkGate) -> Submission? {
        lock.lock()
        let submission = latest
        latest = nil
        lock.unlock()
        guard let submission, gate.accepts(submission.token) else { return nil }
        return submission
    }

    func clear() {
        lock.lock(); defer { lock.unlock() }
        latest = nil
    }
}
