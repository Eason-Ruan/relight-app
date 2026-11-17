import Foundation
import CoreML
import CoreVideo
import Metal
import QuartzCore
import simd

/// CPU+ANE inference with one active request and one replaceable latest packet.
/// Core ML writes directly to pooled IOSurface half-float outputBackings. The
/// pixel buffer and its CVMetalTexture lease survive until Metal's final raw read.
final class ReconstructV2: @unchecked Sendable {
    enum Failure: LocalizedError {
        case incompatibleModel, outputPool, missingOutput, texture
        var errorDescription: String? { "Dense V2 inference: \(self)" }
    }
    private static let imageCache = ReconstructImageOutputCache()
    private let lock = NSLock()
    private let worker = DispatchQueue(label: "relight.reconstruct.v2.cpu-ane", qos: .userInitiated)
    private let preprocessor: CameraPreprocessing
    private let resourceBundle: Bundle
    private let renderer: ReconstructMetal
    private let onStatus: (DA3ModelStatus) -> Void
    private let onFailure: (Error) -> Void
    private let device: MTLDevice
    private var textureCache: CVMetalTextureCache?
    private var model: MLModel?
    private var outputPool: CVPixelBufferPool?
    private var pending: (FramePacket, UInt64)?
    private var generation: UInt64 = 0
    private var active = false
    private var closed = false
    private var failed = false
    private var reportedReadyGeneration: UInt64?
    private var waiters: [CheckedContinuation<Void, Never>] = []
    var onPrediction: ((FramePacket, Double) -> Void)?
    /// Counts actual successful Core ML calls, including outputs later rejected by
    /// a generation change or renderer backpressure.
    var onInferenceCompleted: ((FramePacket, Double) -> Void)?
    private var measured: [String: UInt64] = ["predictionCount": 0, "outputBackingRequests": 0,
                                             "outputBackingMatches": 0, "outputBackingReplacements": 0,
                                             "outputTextureWrapFailures": 0, "rawDepthCPUReadbacks": 0,
                                             "rawDepthCPUCopyBytes": 0]
    var diagnostics: [String: UInt64] {
        lock.lock(); defer { lock.unlock() }; return measured
    }
    private func count(_ name: String) {
        lock.lock(); measured[name, default: 0] += 1; lock.unlock()
    }

    init(preprocessor: CameraPreprocessing, resourceBundle: Bundle, renderer: ReconstructMetal,
         device: MTLDevice = MTLCreateSystemDefaultDevice()!,
         onStatus: @escaping (DA3ModelStatus) -> Void,
         onFailure: @escaping (Error) -> Void = { _ in }) {
        self.preprocessor = preprocessor; self.resourceBundle = resourceBundle; self.renderer = renderer
        self.device = device; self.onStatus = onStatus; self.onFailure = onFailure
    }

    func submit(_ frame: FramePacket, generation: UInt64) {
        lock.lock()
        guard !closed, !failed, self.generation == generation else { lock.unlock(); return }
        pending = (frame, generation)
        let start = !active
        if start { active = true }
        lock.unlock()
        if start { worker.async { self.pump() } }
    }

    /// Optional eager initialization for scripted readiness barriers. It uses
    /// the same serial worker and model loader as normal lazy first submission.
    func prepare(generation: UInt64) {
        lock.lock()
        guard !closed, !failed, self.generation == generation, !active else { lock.unlock(); return }
        active = true; lock.unlock()
        worker.async { [self] in
            guard accepts(generation) else { finish(); return }
            do { try load(token: generation) }
            catch {
                if accepts(generation) {
                    lock.lock(); failed = true; pending = nil; lock.unlock()
                    onStatus(.failed(error.localizedDescription)); onFailure(error)
                }
            }
            finish()
        }
    }

    func reset(generation: UInt64) {
        lock.lock(); self.generation = generation; pending = nil; failed = false; lock.unlock()
        renderer.reset(generation: generation)
    }

    func close() {
        lock.lock(); closed = true; pending = nil
        let idle = !active
        // Keep drain pending until serial-worker model disposal finishes, even
        // when no prediction was active at close.
        if idle { active = true }
        lock.unlock()
        if idle { worker.async { self.model = nil; self.outputPool = nil; self.finish() } }
    }

    func drain() async {
        await withCheckedContinuation { continuation in
            lock.lock()
            if active { waiters.append(continuation); lock.unlock() }
            else { lock.unlock(); continuation.resume() }
        }
    }

    private func accepts(_ token: UInt64) -> Bool {
        lock.lock(); defer { lock.unlock() }; return !closed && generation == token
    }

    private func load(token: UInt64) throws {
        guard model == nil else {
            if accepts(token), reportedReadyGeneration != token {
                reportedReadyGeneration = token; onStatus(.ready)
            }
            return
        }
        if accepts(token) { onStatus(.loading) }
        let url = try RelightResources.modelURL(in: resourceBundle, model: .daV2Small)
        let compiled = url.pathExtension == "mlpackage" ? try MLModel.compileModel(at: url) : url
        let config = MLModelConfiguration(); config.computeUnits = .cpuAndNeuralEngine
        let loaded = try MLModel(contentsOf: compiled, configuration: config)
        let size = DepthModelKind.daV2Small.inputSize
        guard let input = loaded.modelDescription.inputDescriptionsByName["image"]?.imageConstraint,
              input.pixelsWide == size.x, input.pixelsHigh == size.y,
              let output = loaded.modelDescription.outputDescriptionsByName["depth"]?.imageConstraint,
              output.pixelFormatType == kCVPixelFormatType_OneComponent16Half,
              output.pixelsWide == size.x, output.pixelsHigh == size.y else { throw Failure.incompatibleModel }
        let attributes: [CFString: Any] = [kCVPixelBufferPixelFormatTypeKey: kCVPixelFormatType_OneComponent16Half,
                                         kCVPixelBufferWidthKey: size.x, kCVPixelBufferHeightKey: size.y,
                                         kCVPixelBufferIOSurfacePropertiesKey: [:], kCVPixelBufferMetalCompatibilityKey: true]
        var pool: CVPixelBufferPool?
        guard CVPixelBufferPoolCreate(kCFAllocatorDefault, [kCVPixelBufferPoolMinimumBufferCountKey: 3] as CFDictionary,
                                       attributes as CFDictionary, &pool) == kCVReturnSuccess,
              let pool else { throw Failure.outputPool }
        var cache: CVMetalTextureCache?
        guard CVMetalTextureCacheCreate(kCFAllocatorDefault, nil, device, nil, &cache) == kCVReturnSuccess,
              let cache else { throw Failure.texture }
        model = loaded; outputPool = pool; textureCache = cache
        if accepts(token) { reportedReadyGeneration = token; onStatus(.ready) }
    }

    private func pump() {
        lock.lock()
        guard !closed, let request = pending else { lock.unlock(); finish(); return }
        pending = nil
        lock.unlock()
        let (frame, token) = request
        if frame.imageMode, let key = frame.reconstructImageKey, let cached = Self.imageCache.value(for: key) {
            count("imageDepthCacheHitCount")
            do {
                try publish(image: cached.image, modelToImage: cached.modelToImage, validModelRect: cached.validModelRect,
                            frame: frame, token: token, milliseconds: cached.milliseconds)
            } catch { if accepts(token) { onFailure(error) }; finish() }
            return
        }
        do { try load(token: token) }
        catch {
            if accepts(token) { lock.lock(); failed = true; pending = nil; lock.unlock(); onStatus(.failed(error.localizedDescription)); onFailure(error) }
            finish(); return
        }
        guard accepts(token) else { finish(); return }
        preprocessor.prepareInput(frame, modelSize: DepthModelKind.daV2Small.inputSize) { [self] prepared in
            worker.async { [self] in
                guard accepts(token) else { finish(); return }
                do {
                    let input = try prepared.get()
                    guard let model, let outputPool else { throw Failure.outputPool }
                    var backing: CVPixelBuffer?
                    let allocation = [kCVPixelBufferPoolAllocationThresholdKey: 3] as CFDictionary
                    guard CVPixelBufferPoolCreatePixelBufferWithAuxAttributes(kCFAllocatorDefault, outputPool, allocation,
                                                                               &backing) == kCVReturnSuccess,
                          let backing else { throw Failure.outputPool }
                    let predictionOptions = MLPredictionOptions()
                    predictionOptions.outputBackings = ["depth": backing]
                    count("outputBackingRequests")
                    let start = CACurrentMediaTime()
                    let output = try withExtendedLifetime((frame, input, backing)) {
                        let features = try MLDictionaryFeatureProvider(dictionary: ["image": MLFeatureValue(pixelBuffer: input.image)])
                        return try autoreleasepool { try model.prediction(from: features, options: predictionOptions) }
                    }
                    guard let image = output.featureValue(for: "depth")?.imageBufferValue else { throw Failure.missingOutput }
                    let milliseconds = (CACurrentMediaTime() - start) * 1000
                    count("predictionCount")
                    onInferenceCompleted?(frame, milliseconds)
                    let outputStride = UInt64(CVPixelBufferGetBytesPerRow(image))
                    lock.lock()
                    measured["actualOutputRowStride"] = outputStride
                    lock.unlock()
                    let usedBacking = Unmanaged.passUnretained(image).toOpaque() == Unmanaged.passUnretained(backing).toOpaque()
                    count(usedBacking ? "outputBackingMatches" : "outputBackingReplacements")
                    // Core ML may legitimately supply another IOSurface instead of
                    // the requested backing. Wrap that actual output directly; no
                    // full-frame CPU copy is needed in either case.
                    guard CVPixelBufferGetPixelFormatType(image) == kCVPixelFormatType_OneComponent16Half,
                          CVPixelBufferGetWidth(image) == DepthModelKind.daV2Small.inputSize.x,
                          CVPixelBufferGetHeight(image) == DepthModelKind.daV2Small.inputSize.y else { throw Failure.incompatibleModel }
                    guard accepts(token) else { finish(); return }
                    if frame.imageMode, let key = frame.reconstructImageKey {
                        Self.imageCache.insert(.init(image: image, modelToImage: input.modelToImage,
                            validModelRect: input.validModelRect, milliseconds: milliseconds), for: key)
                    }
                    try publish(image: image, modelToImage: input.modelToImage, validModelRect: input.validModelRect,
                                frame: frame, token: token, milliseconds: milliseconds)

                } catch {
                    if accepts(token) { onFailure(error) }
                    finish()
                }
            }
        }
    }

    private func publish(image: CVPixelBuffer, modelToImage: simd_float3x3, validModelRect: CGRect,
                         frame: FramePacket, token: UInt64, milliseconds: Double) throws {
        guard accepts(token) else { finish(); return }
        if textureCache == nil {
            var cache: CVMetalTextureCache?
            guard CVMetalTextureCacheCreate(kCFAllocatorDefault, nil, device, nil, &cache) == kCVReturnSuccess,
                  let cache else { throw Failure.texture }
            textureCache = cache
        }
        guard let textureCache else { throw Failure.texture }
        var wrapper: CVMetalTexture?
        guard CVMetalTextureCacheCreateTextureFromImage(kCFAllocatorDefault, textureCache, image, nil,
            .r16Float, CVPixelBufferGetWidth(image), CVPixelBufferGetHeight(image), 0, &wrapper) == kCVReturnSuccess,
              let wrapper, let texture = CVMetalTextureGetTexture(wrapper) else {
            count("outputTextureWrapFailures"); throw Failure.texture
        }
        let lease = OutputTextureLease(image: image, wrapper: wrapper, cache: textureCache)
        renderer.submitTexture(texture, frame: frame, modelToImage: modelToImage,
                               validModelRect: validModelRect, generation: token) { [self, lease] result in
            withExtendedLifetime(lease) {
                if accepts(token) {
                    switch result {
                    case .success: onPrediction?(frame, milliseconds)
                    case .failure(let error): onFailure(error)
                    }
                }
                worker.async { self.finish() }
            }
        }
    }

    // Completing a prediction can close the worker before Metal disposes of
    // its completion block. Core Video needs the originating cache while it
    // returns the texture backing, including during that final release.
    private final class OutputTextureLease {
        let image: CVPixelBuffer
        let cache: CVMetalTextureCache
        var wrapper: CVMetalTexture?

        init(image: CVPixelBuffer, wrapper: CVMetalTexture, cache: CVMetalTextureCache) {
            self.image = image
            self.cache = cache
            self.wrapper = wrapper
        }

        deinit {
            withExtendedLifetime((image, cache)) { wrapper = nil }
        }
    }

    private func finish() {
        lock.lock()
        if !closed, !failed, pending != nil { lock.unlock(); worker.async { self.pump() }; return }
        active = false
        let done = waiters; waiters.removeAll()
        let dispose = closed
        lock.unlock()
        if dispose { model = nil; outputPool = nil; textureCache = nil }
        done.forEach { $0.resume() }
    }
}

/// Bounded immutable Core ML image outputs; CVPixelBuffer keeps its IOSurface alive.
/// Keys include source content, model manifest, and reconstruction version.
private final class ReconstructImageOutputCache: @unchecked Sendable {
    struct Value {
        let image: CVPixelBuffer
        let modelToImage: simd_float3x3
        let validModelRect: CGRect
        let milliseconds: Double
    }
    private let lock = NSLock()
    private var entries: [String: Value] = [:]
    private var order: [String] = []
    func value(for key: String) -> Value? {
        lock.lock(); defer { lock.unlock() }
        guard let value = entries[key] else { return nil }
        order.removeAll { $0 == key }; order.append(key)
        return value
    }
    func insert(_ value: Value, for key: String) {
        lock.lock(); defer { lock.unlock() }
        entries[key] = value; order.removeAll { $0 == key }; order.append(key)
        // At most two outputs from any one three-buffer Core ML pool remain cached.
        while order.count > 2 { entries.removeValue(forKey: order.removeFirst()) }
    }
}
