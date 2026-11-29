import CoreMedia
import MetalKit
import UIKit

/// Session-local display owner. The AR delegate publishes its latest frame through FrameExchange.
@MainActor
final class ReconstructSession {
    let bridge: ReconstructBridge
    let metal: ReconstructMetal
    private let exchange: FrameExchange
    private let preprocessor: CameraPreprocessing
    private let resources: Bundle
    private var v2: ReconstructV2?
    private(set) var generation: UInt64 = 0
    private var active = false
    private var epoch: UInt64 = 0
    private(set) var pipeline = "typegpu"
    private(set) var model = DepthModelKind.depthartSmall
    private(set) var timing = "matched"
    private var lastOffered: UInt64?
    private weak var view: MTKView?
    private(set) var predictions = 0
    private(set) var inferenceMS: Double?
    private(set) var lastDepth: FrameGeometry?
    var onState: ((String, String?) -> Void)?
    var onDepth: (() -> Void)?
    var onMetrics: (([String: Any]) -> Void)?
    var onPrediction: ((FramePacket, Double) -> Void)?
    var onPresentation: ((FramePacket, FrameGeometry?, Double?) -> Void)?
    weak var benchmark: ReconstructBenchmark?
    private var capabilityReport: [String:Any] = [:]
    private var inferenceGPU: Double?
    private var renderTimestampStatusCounts:[String:Int]=[:]
    private var timestampDebugRecords:[[String:Any]]=[]
    private var producerLatency: Double?
    private var producerLatencyByFrame: [UInt64: Double] = [:]
    private var telemetryBytes = 0
    private var sampleStart = CACurrentMediaTime()
    private var submits = 0, unique = 0, predictionsAtStart = 0
    private var previousID: UInt64?
    private var lastUniqueTime: Double?
    private var intervals: [Double] = []

    init(device: MTLDevice, resources: Bundle, exchange: FrameExchange, preprocessor: CameraPreprocessing) throws {
        self.resources = resources; self.exchange = exchange; self.preprocessor = preprocessor
        bridge = ReconstructBridge(device: device)
        metal = try ReconstructMetal(device: device, resourceBundle: resources)
        bridge.drawMetadata = { [weak self] frame in MainActor.assumeIsolated {
            guard let self else { return [:] }
            return ReconstructProjection.draw(frame: frame, state: exchange.read().renderingState, viewport: self.view?.bounds.size ?? .zero)
        } }
        bridge.onAcquirePresentation = { [weak self] generation, done in
            Task { @MainActor in
                guard let self, self.active, self.generation == generation else { done(); return }
                await self.metal.drain()
                done()
            }
        }
        bridge.onCapabilities = { [weak self] info in Task { @MainActor in self?.capabilityReport = info } }
        bridge.onTiming = { [weak self] value in Task { @MainActor in
            guard let self, self.active, self.generation == value.generation else { return }
            if let ms = value.inferenceGpuMilliseconds { self.inferenceGPU = ms }
            if let ms=value.renderGpuMilliseconds,let cameraID=value.cameraFrameID {
                self.benchmark?.recordRenderGPU(workID:value.workID,cameraFrameID:cameraID,milliseconds:ms)
            }
            if let status=value.renderTimestampStatus,let cameraID=value.cameraFrameID {
                self.renderTimestampStatusCounts[status,default:0]+=1
                self.benchmark?.recordRenderTimestampStatus(workID:value.workID,cameraFrameID:cameraID,status:status)
            }
            if self.benchmark != nil,self.timestampDebugRecords.count<8,var diagnostic=value.diagnostic {
                diagnostic["workID"]=value.workID;diagnostic["sourceFrameID"]=value.frameID
                diagnostic["cameraFrameID"]=value.cameraFrameID;diagnostic["arrivalUptime"]=CACurrentMediaTime()
                self.timestampDebugRecords.append(diagnostic)
            }
            if let ms = value.producerCompletionLatencyMilliseconds {
                self.producerLatency = ms
                self.producerLatencyByFrame[value.frameID] = ms
                if self.producerLatencyByFrame.count > 32, let oldest = self.producerLatencyByFrame.keys.min() {
                    self.producerLatencyByFrame.removeValue(forKey: oldest)
                }
            }
            self.telemetryBytes += value.telemetryReadbackBytes
            self.benchmark?.recordTiming(frameID:value.frameID,inferenceGPUMilliseconds:value.inferenceGpuMilliseconds,
                producerCompletionLatencyMilliseconds:value.producerCompletionLatencyMilliseconds,telemetryReadbackBytes:value.telemetryReadbackBytes)
        } }
        bridge.onReady = { [weak self] gen in Task { @MainActor in
            guard let self, self.active, self.generation == gen else { return }; self.onState?("ready", nil)
        } }
        bridge.onFailure = { [weak self] message in Task { @MainActor in self?.onState?("failed", message) } }
        bridge.onHybridWork = { [metal] input, done in
            metal.submitTexture(input.depthTexture, frame: input.sourceFrame, modelToImage: input.mapping.modelToImage,
                validModelRect: input.mapping.validPixelRect(modelSize: SIMD2(448,448)), generation: input.generation,
                waits: input.waits, release: input.release, completion: done)
        }
        bridge.onCompletedFrame = { [weak self] receipt in Task { @MainActor in
            guard let self, self.active, self.generation == receipt.generation else { return }
            if let wall=receipt.queueCompletionMilliseconds {
                self.benchmark?.recordQueueCompletionWall(workID:receipt.workID,cameraFrameID:receipt.cameraFrame.geometry.id,milliseconds:wall)
            }
            if receipt.operation == "infer" {
                let duration = receipt.queueCompletionMilliseconds ?? self.producerLatencyByFrame.removeValue(forKey: receipt.sourceFrame.geometry.id)
                self.prediction(receipt.sourceFrame, milliseconds: duration)
                self.benchmark?.recordPrediction(frame: receipt.sourceFrame, milliseconds: duration ?? .nan)
            }
            if receipt.presented && self.pipeline == "typegpu" { self.presented(receipt.cameraFrame, gpu: receipt.gpuMilliseconds)
                self.benchmark?.recordPresentation(frame:receipt.cameraFrame,depthSource:receipt.sourceFrame.geometry,gpuMilliseconds:receipt.gpuMilliseconds) }
        } }
        metal.onPostprocessGPU = { [weak self] frame, ms in Task { @MainActor in self?.benchmark?.recordGPU(stage:"surface",frameID:frame.geometry.id,milliseconds:ms) } }
        metal.onBenchmarkPresentation = { [weak self] frame, depth, gpu, time in Task { @MainActor in
            self?.benchmark?.recordPresentation(frame:frame,depthSource:depth,gpuMilliseconds:gpu,presentedAt:time)
        } }
        metal.onPresented = { [weak self] frame, gpu in Task { @MainActor in
            guard let self, self.active, (self.pipeline != "typegpu" || !self.bridge.dawnOwnsPresentation), self.epoch == frame.geometry.epoch else { return }
            self.presented(frame, gpu: gpu)
        } }
    }

    func selectInitial(pipeline: String, model: DepthModelKind) {
        guard generation == 0, !active else { return }
        self.pipeline = pipeline
        self.model = model
    }

    func attach(_ view: MTKView?) {
        self.view = view
        metal.invalidateDraw()
        bridge.attach(layer: view?.layer as? CAMetalLayer)
    }

    func change(pipeline: String, model: DepthModelKind, timing: String, epoch: UInt64, running: Bool) async {
        metal.cancelLiveCapture()
        active = false
        generation &+= 1
        let token = generation
        bridge.configure(pipeline: self.pipeline, timing: self.timing, model: self.model, epoch: epoch, generation: token, active: false, releaseModel: pipeline == "coremlMetal" || !running)
        let old = v2
        old?.close(); v2 = nil
        metal.reset(generation: token)
        await bridge.drain(); await old?.drain(); await metal.drain()
        guard generation == token else { return }
        self.pipeline = pipeline; self.model = model; self.timing = timing; self.epoch = epoch
        lastDepth = nil; lastOffered = nil; predictions = 0; inferenceMS = nil; previousID = nil
        submits = 0; unique = 0; predictionsAtStart = 0; intervals = []; lastUniqueTime = nil; sampleStart = CACurrentMediaTime()
        exchange.update { $0.shownFrame = nil; $0.gestureLight = nil }
        inferenceGPU = nil; producerLatency = nil; producerLatencyByFrame.removeAll(); telemetryBytes = 0; capabilityReport = [:]
        renderTimestampStatusCounts.removeAll();timestampDebugRecords.removeAll()
        bridge.setTimingDebugEnabled(benchmark != nil && ReconstructBenchmark.experimentalTimestampProbeEnabled)
        active = running
        guard running else { return }
        if pipeline == "coremlMetal" {
            let worker = ReconstructV2(preprocessor: preprocessor, resourceBundle: resources, renderer: metal,
                onStatus: { [weak self] status in Task { @MainActor in
                    guard let self, self.active, self.generation == token else { return }
                    switch status { case .loading: self.onState?("loading",nil); case .ready: self.onState?("ready",nil); case .failed(let reason): self.onState?("failed",reason) }
                } }, onFailure: { [weak self] error in Task { @MainActor in
                    guard let self, self.generation == token else { return }; self.onState?("failed", error.localizedDescription)
                } })
            worker.reset(generation: token)
            worker.onPrediction = { [weak self] frame, ms in Task { @MainActor in
                guard let self, self.active, self.generation == token else { return }; self.prediction(frame, milliseconds: ms)
            } }
            worker.onInferenceCompleted = { [weak self] frame, ms in Task { @MainActor in
                guard let self, self.active, self.generation == token else { return }
                self.benchmark?.recordPrediction(frame:frame,milliseconds:ms)
            } }
            v2 = worker
            worker.prepare(generation:token)
        } else {
            bridge.configure(pipeline: pipeline, timing: timing, model: model, epoch: epoch, generation: token)
        }
    }

    func draw(_ view: MTKView) {
        guard active, let frame = exchange.read().frame, frame.geometry.epoch == epoch else { return }
        if frame.geometry.id != lastOffered {
            lastOffered = frame.geometry.id
            if pipeline == "coremlMetal" { v2?.submit(frame, generation: generation) }
            else { bridge.offer(frame: frame) }
        }
        if pipeline != "typegpu" || bridge.nativePrerollAllowed {
            let state = exchange.read().renderingState
            _ = metal.draw(in: view, state: state, timing: timing, showBulbs: state.drawsBulbBodies, viewport: view.bounds.size)
        }
    }

    func redraw() { if active && pipeline == "typegpu" { bridge.requestDraw() } }
    func capturePhoto() async throws -> CapturedLivePhoto {
        guard active,pipeline == "coremlMetal",view != nil else {
            throw RelightError(code:"LIVE_CAPTURE_UNAVAILABLE",message:"请等待实时相机画面就绪后拍照。")
        }
        return try await metal.captureLivePhoto()
    }
    func startVideo() throws {
        guard active,pipeline == "coremlMetal",let view else {
            throw RelightError(code:"LIVE_CAPTURE_UNAVAILABLE",message:"请等待实时相机画面就绪后录像。")
        }
        // H.264 requires even dimensions; a Retina drawable may have an odd pixel width.
        let width = Int(view.drawableSize.width) & ~1
        let height = Int(view.drawableSize.height) & ~1
        try metal.startLiveVideo(width:width,height:height)
    }
    func stopVideo() async throws -> URL { try await metal.stopLiveVideo() }
    var diagnostics: [String: Any] { var d = bridge.interopCapability; d.merge(bridge.ownershipDiagnostics) { _, new in new }; d["presentationSource"] = pipeline == "typegpu" ? "WebGPU queue completion after present" : "Metal presented drawable (simulator uses command completion)"; d["cpuPixelTransferBytes"] = 0; d["telemetryReadbackBytes"] = telemetryBytes; d["capabilities"] = capabilityReport; d["renderTimestampStatusCounts"]=renderTimestampStatusCounts;d["timestampArrivalDebug"]=timestampDebugRecords;d["renderTimestampReliability"]=renderTimestampStatusCounts.isEmpty ? "unavailable" : renderTimestampStatusCounts.keys.allSatisfy{$0=="valid"} ? "observed-valid":"incomplete-or-unreliable"; d["metal"] = metal.diagnostics; if let v2 { d["coreml"] = v2.diagnostics }; return d }
    func close(abandon: Bool) async {
        metal.cancelLiveCapture()
        active = false; generation &+= 1
        if abandon { bridge.abandonDestroyedJavaScriptRuntime() } else { bridge.close() }
        v2?.close(); await v2?.drain(); await bridge.drain(); await metal.drain(); v2 = nil
    }
    private func prediction(_ frame: FramePacket, milliseconds: Double?) {
        predictions += 1; inferenceMS = milliseconds; lastDepth = frame.geometry
        if let milliseconds { onPrediction?(frame, milliseconds) }; onDepth?()
    }
    private func presented(_ frame: FramePacket, gpu: Double?) {
        let now = CACurrentMediaTime()
        exchange.update { $0.shownFrame = frame }
        submits += 1
        if previousID != frame.geometry.id {
            previousID = frame.geometry.id; unique += 1
            if let lastUniqueTime { intervals.append((now - lastUniqueTime) * 1000) }
            self.lastUniqueTime = now
        }
        onPresentation?(frame, lastDepth, gpu)
        let elapsed = now - sampleStart
        guard elapsed >= 1 else { return }
        let sorted = intervals.sorted()
        var m: [String: Any] = ["fps": Double(unique) / elapsed, "presentationFPS": Double(submits) / elapsed,
            "inferenceFPS": Double(predictions - predictionsAtStart) / elapsed, "successfulPredictionCount": predictions,
            "coverage": lastDepth == nil ? 0 : 1, "p95FrameMilliseconds": sorted.isEmpty ? 0 : sorted[Int(Double(sorted.count-1)*0.95)]]
        if pipeline != "typegpu",let gpu {m["gpuMilliseconds"] = gpu}; if let inferenceGPU { m["inferenceGpuMilliseconds"] = inferenceGPU }
        if let lastDepth { m["depthAgeMilliseconds"] = max(0, (now - lastDepth.timestamp)*1000) }
        if let inferenceMS { m["inferenceMilliseconds"] = inferenceMS }
        onMetrics?(m)
        predictionsAtStart = predictions; sampleStart = now; submits = 0; unique = 0; intervals.removeAll(keepingCapacity: true)
    }
}
