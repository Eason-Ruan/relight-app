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
/// Exactly one selected model is retained; both models use CPU + ANE, preserving the render GPU.
final class DA3Engine: @unchecked Sendable {
    private let control = DispatchQueue(label: "relight.depth.control", qos: .userInitiated)
    private let worker = DispatchQueue(label: "relight.depth.prediction", qos: .userInitiated)
    private let profiler: PipelineProfiler?
    private let preprocessor: CameraPreprocessing
    private let resourceBundle: Bundle
    private let onRawDepth: (FramePacket, RawDepth, String, Double, UInt64) -> Void
    private let onDepthFailure: (FramePacket, UInt64, Error) -> Void
    private let onStatus: (DepthModelSelection.Token, DA3ModelStatus) -> Void
    private let selection: DepthModelSelection
    private var loadedSelection: DepthModelSelection.Token?
    private var attemptedSelection: DepthModelSelection.Token?
    private let gate = DepthWorkGate()
    let depthART = DepthARTBridge()
    private var model: MLModel?
    private var modelVersion = "DA3-Small 336x252"
    private let mailbox = DepthFrameMailbox()
    private var inFlight = false
    private var completedStaticToken: DepthWorkGate.Token?
    private var loading = false
    private var drainWaiters: [() -> Void] = []
    private var thermalState = ProcessInfo.processInfo.thermalState
    private var lastStart: CFTimeInterval = -.infinity
    private var wakeup: DispatchWorkItem?
    private let predictionLock = NSLock()
    private var predictionGeneration: UInt64 = 0
    private var predictionCount = 0
    private var predictionMilliseconds: Double?
    var successfulPredictionCount: Int {
        let token = selection.current
        predictionLock.lock(); defer { predictionLock.unlock() }
        return !token.sceneDepth && predictionGeneration == token.generation ? predictionCount : 0
    }
    var lastSuccessfulInferenceMilliseconds: Double? {
        let token = selection.current
        predictionLock.lock(); defer { predictionLock.unlock() }
        return !token.sceneDepth && predictionGeneration == token.generation ? predictionMilliseconds : nil
    }
    private func countPrediction(_ token: DepthModelSelection.Token, milliseconds: Double) {
        predictionLock.lock(); defer { predictionLock.unlock() }
        if predictionGeneration != token.generation { predictionGeneration = token.generation; predictionCount = 0 }
        predictionCount += 1
        predictionMilliseconds = milliseconds
    }

    init(model: DepthModelKind = .defaultModel, sceneDepth: Bool = false, preprocessor: CameraPreprocessing, resourceBundle: Bundle, profiler: PipelineProfiler? = nil,
         onRawDepth: @escaping (FramePacket, RawDepth, String, Double, UInt64) -> Void,
         onStatus: @escaping (DepthModelSelection.Token, DA3ModelStatus) -> Void,
         onDepthFailure: @escaping (FramePacket, UInt64, Error) -> Void = { _, _, _ in }) {
        self.selection = DepthModelSelection(model: model, sceneDepth: sceneDepth)
        self.profiler = profiler
        self.preprocessor = preprocessor
        self.resourceBundle = resourceBundle
        self.onRawDepth = onRawDepth
        self.onStatus = onStatus
        self.onDepthFailure = onDepthFailure
        control.async { self.pump() }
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

    func close(abandonDestroyedJavaScriptRuntime: Bool = false) {
        selection.close()
        gate.close()
        clearMailbox()
        if abandonDestroyedJavaScriptRuntime { depthART.abandonDestroyedJavaScriptRuntime() }
        else { depthART.cancelUnborrowed() }
        control.async { [self] in
            cancelWakeup()
            model = nil
            if abandonDestroyedJavaScriptRuntime { depthART.abandonDestroyedJavaScriptRuntime() }
            else { depthART.cancelUnborrowed() }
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
        depthART.cancelUnborrowed(framesOnly: true)
        control.async { [self] in
            cancelWakeup()
            lastStart = -.infinity
        }
    }

    private func cancelWakeup() {
        wakeup?.cancel()
        wakeup = nil
    }

    /// Invalidate predictions immediately, before the control queue can observe this switch.
    func setModel(_ kind: DepthModelKind, generation: UInt64, consumerRevision: UInt64, sceneDepth: Bool = false) {
        selection.select(kind, generation: generation, sceneDepth: sceneDepth)
        gate.setRevision(consumerRevision)
        invalidatePending()
        depthART.cancelUnborrowed(except: selection.current)
        control.async { [self] in
            depthART.cancelUnborrowed(except: selection.current)
            pump()
        }
    }

    private func emit(_ status: DA3ModelStatus, selection token: DepthModelSelection.Token) {
        guard !gate.isClosed, selection.accepts(token) else { return }
        onStatus(token, status)
    }

    private func loadModel(_ token: DepthModelSelection.Token) {
        guard !loading, !inFlight, !gate.isClosed, selection.accepts(token) else { return }
        // Release the old model before loading its replacement. The serial worker also
        // ensures uncancellable prediction/preprocessing work has completely returned.
        model = nil; loadedSelection = nil
        attemptedSelection = token; loading = true
        emit(.loading, selection: token)
        if token.model.isDepthART {
            depthART.load(token) { [self] result, _ in
                control.async { [self] in
                    loading = false
                    if !gate.isClosed, selection.accepts(token) {
                        switch result {
                        case .success:
                            loadedSelection = token; modelVersion = token.model.title + " · TypeGPU/WebGPU"
                            emit(.ready, selection: token); pump()
                        case .failure(let error): clearMailbox(); emit(.failed(error.localizedDescription), selection: token)
                        }
                    } else { pump() }
                    finishDrainingIfPossible()
                }
            }
            return
        }
        worker.async { [self] in
            let result: Result<MLModel, Error> = Result {
                let source = try RelightResources.modelURL(in: resourceBundle, model: token.model)
                let compiled = source.pathExtension == "mlpackage" ? try MLModel.compileModel(at: source) : source
                let configuration = MLModelConfiguration()
                configuration.computeUnits = .cpuAndNeuralEngine
                let model = try MLModel(contentsOf: compiled, configuration: configuration)
                let size = token.model.inputSize
                guard let image = model.modelDescription.inputDescriptionsByName["image"]?.imageConstraint,
                      image.pixelsWide == size.x, image.pixelsHigh == size.y else {
                    throw EngineError.incompatibleModel
                }
                if token.model == .da3 {
                    guard model.modelDescription.outputDescriptionsByName["depth"]?.type == .multiArray,
                          model.modelDescription.outputDescriptionsByName["confidence"]?.type == .multiArray else {
                        throw EngineError.incompatibleModel
                    }
                } else {
                    guard let output = model.modelDescription.outputDescriptionsByName["depth"]?.imageConstraint,
                          output.pixelsWide == size.x, output.pixelsHigh == size.y,
                          output.pixelFormatType == kCVPixelFormatType_OneComponent16Half else {
                        throw EngineError.incompatibleModel
                    }
                }
                return model
            }
            control.async { [self] in
                loading = false
                guard !gate.isClosed, selection.accepts(token) else {
                    // Do not retain a stale MLModel result while another model loads.
                    worker.async { [self] in control.async { self.pump(); self.finishDrainingIfPossible() } }
                    finishDrainingIfPossible(); return
                }
                switch result {
                case .success(let loaded):
                    model = loaded; loadedSelection = token
                    let metadata = loaded.modelDescription.metadata[.creatorDefinedKey] as? [String: String]
                    modelVersion = metadata?["relight.model_version"] ?? metadata?["da3.model_version"] ?? token.model.title
                    emit(.ready, selection: token)
                    pump()
                case .failure(let error):
                    clearMailbox()
                    emit(.failed(error.localizedDescription), selection: token)
                }
                finishDrainingIfPossible()
            }
        }
    }

    private func pump() {
        guard !gate.isClosed else { return }
        let selected = selection.current
        if selected.sceneDepth {
            model = nil
            if loadedSelection != selected { loadedSelection = selected; emit(.ready, selection: selected) }
        } else if loadedSelection != selected {
            if !loading, !inFlight, attemptedSelection != selected { loadModel(selected) }
            return
        }
        guard gate.isActive, thermalState != .critical else { clearMailbox(); return }
        guard !inFlight, !loading, selected.sceneDepth || selected.model.isDepthART || model != nil else { return }
        guard mailbox.hasPending else { return }
        let interval = DepthTiming.minimumUpdateInterval(thermalState: thermalState)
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
        if frame.imageMode, completedStaticToken == token { return }
        if !frame.imageMode {
            guard frame.trackingNormal else { return }
            if !selected.sceneDepth {
                guard frame.calibrationLocked ? frame.calibration != nil : !frame.calibrationCandidates.isEmpty else { return }
            }
        }
        inFlight = true
        lastStart = CACurrentMediaTime()
        let version = modelVersion
        let modelToken = selected
        profiler?.latency(.depthInputAge, frame: frame.geometry)
        let pipeline = profiler?.begin(.depthPipeline, frame: frame.geometry)
        let preprocessing = profiler?.begin(.preprocessWall, frame: frame.geometry)
        if modelToken.sceneDepth {
            worker.async { [self] in
                defer { if let pipeline { profiler?.end(pipeline) }; control.async { self.finish() } }
                guard gate.accepts(token), selection.accepts(modelToken), frame.trackingNormal,
                      let buffers = frame.sceneDepth else { return }
                do {
                    let raw = try SensorDepthReader.read(buffers, imageWidth: frame.geometry.imageWidth, imageHeight: frame.geometry.imageHeight)
                    guard gate.accepts(token), selection.accepts(modelToken) else { return }
                    onRawDepth(frame, raw, "ARKit sceneDepth", 0, token.revision)
                } catch { /* Missing/invalid sensor data waits for a new frame; never invokes a monocular model. */ }
            }
            if let preprocessing { profiler?.end(preprocessing) }
            return
        }
        if modelToken.model.isDepthART {
            if let preprocessing { profiler?.end(preprocessing) }
            let inference = profiler?.begin(.inference, frame: frame.geometry)
            depthART.infer(frame, model: modelToken.model, generation: modelToken.generation) { [self] result, milliseconds in
                worker.async { [self] in
                    var success = false
                    defer {
                        if let inference { profiler?.end(inference, succeeded: success) }
                        if let pipeline { profiler?.end(pipeline, succeeded: success) }
                        control.async { self.finish() }
                    }
                    guard selection.accepts(modelToken), gate.accepts(token) else { return }
                    switch result {
                    case .success(let raw):
                        countPrediction(modelToken, milliseconds: milliseconds)
                        onRawDepth(frame, raw, version, milliseconds, token.revision)
                        success = true
                    case .failure(let error):
                        onDepthFailure(frame, token.revision, error)
                        control.async { [self] in
                            loadedSelection = nil
                            emit(.failed(error.localizedDescription), selection: modelToken)
                        }
                    }
                }
            }
            return
        }
        guard let model else { inFlight = false; return }
        preprocessor.prepareInput(frame, modelSize: modelToken.model.inputSize) { [self] result in
            if let preprocessing { profiler?.end(preprocessing, succeeded: (try? result.get()) != nil) }
            worker.async { [self] in
                var pipelineSuccess = false
                var failureNote = ""
                defer {
                    if let pipeline { profiler?.end(pipeline, succeeded: pipelineSuccess, note: failureNote) }
                    let completed = pipelineSuccess && frame.imageMode ? token : nil
                    control.async { self.finish(completedStaticToken: completed) }
                }
                do {
                    let prepared = try result.get()
                    guard selection.accepts(modelToken), gate.accepts(token), control.sync(execute: { thermalState != .critical }) else { return }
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
                    guard selection.accepts(modelToken), gate.accepts(token) else { return }
                    let reading = profiler?.begin(.outputRead, frame: frame.geometry)
                    var readSuccess = false
                    defer { if let reading { profiler?.end(reading, succeeded: readSuccess) } }
                    let raw: RawDepth
                    if modelToken.model == .da3 {
                        guard let depth = output.featureValue(for: "depth")?.multiArrayValue,
                              let confidence = output.featureValue(for: "confidence")?.multiArrayValue else {
                            throw EngineError.missingOutput
                        }
                        var values = try Self.readImage(depth)
                        var confidences = try Self.readImage(confidence)
                        try Self.maskPadding(depth: &values.data, confidence: &confidences.data,
                                             width: values.width, height: values.height,
                                             validRect: prepared.validModelRect)
                        raw = RawDepth(width: values.width, height: values.height,
                                       values: values.data, confidence: confidences.data,
                                       modelToImage: prepared.modelToImage, semantics: .relativeDepth)
                    } else {
                        guard let image = output.featureValue(for: "depth")?.imageBufferValue else {
                            throw EngineError.missingOutput
                        }
                        let values = try Self.readDisparity(image, validRect: prepared.validModelRect)
                        raw = RawDepth(width: values.width, height: values.height, values: values.data,
                                       confidence: [], validity: values.validity,
                                       modelToImage: prepared.modelToImage, semantics: .affineDisparity)
                    }
                    readSuccess = true
                    guard selection.accepts(modelToken), gate.accepts(token), control.sync(execute: { thermalState != .critical }) else { return }
                    // The consumer also checks epoch/revision after its geometry work. It runs
                    // here so expensive reconstruction never blocks the control queue.
                    countPrediction(modelToken, milliseconds: milliseconds)
                    onRawDepth(frame, raw, version, milliseconds, token.revision)
                    pipelineSuccess = true
                } catch {
                    // Busy preprocessing and individual prediction failures are dropped
                    // samples. They must not turn a successfully loaded model into a fatal
                    // MODEL_FAILED state; the next newest frame remains eligible to run.
                    failureNote = error.localizedDescription
                    if selection.accepts(modelToken), gate.accepts(token) { onDepthFailure(frame, token.revision, error) }
                }
            }
        }
    }

    private func finish(completedStaticToken token: DepthWorkGate.Token? = nil) {
        if let token, gate.accepts(token) { completedStaticToken = token }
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

    /// Official Apple V2 emits a grayscale Float16 image. Rows may be padded.
    /// Zero disparity remains a valid sample; validity carries letterbox/nonfinite masks.
    static func readDisparity(_ image: CVPixelBuffer, validRect: CGRect,
                              expectedSize: SIMD2<Int> = SIMD2(518, 392)) throws
        -> (width: Int, height: Int, data: [Float], validity: [Bool]) {
        let width = CVPixelBufferGetWidth(image), height = CVPixelBufferGetHeight(image)
        guard width == expectedSize.x, height == expectedSize.y,
              CVPixelBufferGetPixelFormatType(image) == kCVPixelFormatType_OneComponent16Half,
              CVPixelBufferGetPlaneCount(image) == 0,
              validRect.minX.isFinite, validRect.minY.isFinite,
              validRect.maxX.isFinite, validRect.maxY.isFinite,
              CVPixelBufferLockBaseAddress(image, .readOnly) == kCVReturnSuccess else {
            throw EngineError.invalidOutput
        }
        defer { CVPixelBufferUnlockBaseAddress(image, .readOnly) }
        let rowBytes = CVPixelBufferGetBytesPerRow(image)
        guard rowBytes >= width * MemoryLayout<Float16>.stride,
              let base = CVPixelBufferGetBaseAddress(image) else { throw EngineError.invalidOutput }
        var data = [Float](repeating: 0, count: width * height)
        var validity = [Bool](repeating: false, count: data.count)
        for y in 0..<height {
            let row = base.advanced(by: y * rowBytes).assumingMemoryBound(to: Float16.self)
            for x in 0..<width {
                let value = Float(row[x]), index = y * width + x
                guard value.isFinite, value >= 0,
                      CGFloat(x) >= validRect.minX, CGFloat(x) < validRect.maxX,
                      CGFloat(y) >= validRect.minY, CGFloat(y) < validRect.maxY else { continue }
                data[index] = value; validity[index] = true
            }
        }
        return (width, height, data, validity)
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
            case .incompatibleModel: return "Depth model input dimensions or outputs do not match the native pipeline."
            case .missingOutput: return "Depth model output is missing."
            case .invalidOutput: return "Depth output dimensions, type, or valid image region are invalid."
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
