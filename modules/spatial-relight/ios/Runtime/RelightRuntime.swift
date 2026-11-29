import ARKit
import AVFoundation
import Foundation
import ImageIO
import CryptoKit
import MetalKit
import UIKit

/// A scene's native authority. No UIKit, ARKit or Metal object crosses this boundary.
@MainActor
final class RelightRuntime {
    typealias EventSink = (String, [String: Any]) -> Void
    let sessionId: String
    let projectId: String
    let sceneMode: String
    let sourceAssetId: String?
    private var sourceImage: CVPixelBuffer?
    private let imageDepthCache: ImageDepthCache
    private var imageCacheKeys: [DepthModelKind:ImageDepthCache.Key] = [:]
    private var imageFrame: FramePacket?
    private var lastMetricTime: TimeInterval = 0
    private var metricMinimumTimestamp = ProcessInfo.processInfo.systemUptime
    private var metricIntervals: [Double] = []
    private(set) var versions: RuntimeVersions
    private let exchange = FrameExchange()
    private let profiler = PipelineProfiler()
    private let store: SceneStore
    private let eventSink: EventSink
    private var renderer: RelightRenderer!
    private var engine: DA3Engine!
    private var coordinator: SessionCoordinator!
    private(set) var reconstruction: ReconstructSession?
    var isReconstruct: Bool { reconstruction != nil }
    /// Registry supplies one cached native/resource prediction per module host.
    /// Selection still runs real Dawn/Core ML preflight and reports that failure
    /// separately; a Metal device alone is not an available pipeline/model pair.
    var availableReconstructCombinations: [[String:String]] = []
    var rejectedReconstructCombinations: [[String:String]] = []
    static func combinations(resourceBundle:Bundle) -> ReconstructCapabilityProbe.Report {
        ReconstructCapabilityProbe.inspect(resourceBundle:resourceBundle,arSupported:arSupported)
    }
    private var restore: LoadedScene?
    private weak var attachedView: MTKView?
    private var lifecycle = "created"
    private var previewReady = false
    private var depthModel: DepthModelKind
    private let depthARTDemo: Bool
    private let productReconstruct: Bool
    private var committedAmbientExposure: Double = 0.5
    private var previewAmbientExposure: Double = 0.5
    private var deviceDefault: Bool
    private var usesSceneDepth: Bool
    private var frontFacing = false
    private var modelGeneration: UInt64 = 0
    private var modelState = "loading"
    private var modelMessage: String?
    private var message: String?
    private var status = SessionStatus()
    private var geometryStatus = "waitingCalibration"
    private var geometryMessage: String?
    private var geometryEventRevision: UInt64 = 0
    private var geometryEventFrame: UInt64 = 0
    private var depthDiagnostics = DepthTransitionDiagnostics()
    private var publishedLights: [LightState] = []
    private var viewportRevision: UInt64 = 0
    private var viewport = CGSize.zero
    private var viewportOrientation: UIInterfaceOrientation = .unknown
    private var templateCylinderPlaced = false
    private var templatePlacementVersion: UInt64 = 0
    private var cylinderGesture: (cylinder: TemplateCylinder, uv: CGPoint, distance: Float, operation: String, projection: TemplateCylinder.Projection)?
    private var freeGesture: (id: String, distance: Float, uv: CGPoint, revision: UInt64)?
    private var mutationLocked = false
    private var mutationWaiters: [CheckedContinuation<Void, Never>] = []
    private var closeWaiters: [CheckedContinuation<Void, Never>] = []
    private var closing = false
    private var closeFinished = false
    private var activeCapturePermit: ArchiveCommitPermit?
    private var thermalObserver: NSObjectProtocol?
    private var freshnessTimer: Timer?
    var onPreviewReady: (([String: Any]) -> Void)?

    init(sessionId: String, sceneEpoch: UInt64, projectId: String, resourceBundle: Bundle,
         store: SceneStore, restored: LoadedScene?, mode: String = "ar", sourceAssetId: String? = nil, image: CVPixelBuffer? = nil, imageIdentity: String? = nil, imageDepthCache: ImageDepthCache = ImageDepthCache(), depthModel: DepthModelKind = .defaultModel, deviceDefault: Bool = true, depthARTDemo: Bool = false, reconstruct: Bool = false, productReconstruct: Bool = false, eventSink: @escaping EventSink) throws {
        if mode == "image", image == nil || sourceAssetId?.isEmpty != false {throw RelightError(code:"INVALID_SOURCE",message:"Image scenes require decoded pixels and a sourceAssetId.")}
        self.imageDepthCache=imageDepthCache
        self.sceneMode = mode; self.sourceAssetId = sourceAssetId; self.sourceImage = image
        self.depthARTDemo = depthARTDemo
        self.productReconstruct = productReconstruct
        self.committedAmbientExposure = restored?.ambientExposure ?? 0.5
        self.previewAmbientExposure = restored?.ambientExposure ?? 0.5
        self.depthModel = depthModel
        self.deviceDefault = deviceDefault
        self.usesSceneDepth = !reconstruct && mode == "ar" && deviceDefault && Self.supportsSceneDepth
        self.sessionId = sessionId; self.projectId = projectId
        versions = RuntimeVersions(sessionId: sessionId, sceneEpoch: sceneEpoch)
        self.store = store; self.restore = restored; self.eventSink = eventSink
        if mode == "image" {geometryStatus="stale"}
        publishedLights = restored?.lights ?? []
        exchange.update {
            $0.lights = publishedLights
            $0.imageMode = mode == "image"
            $0.productPreview = productReconstruct
            if mode == "image" && productReconstruct { $0.bulbDisplayMode = .body; $0.showBulbs = true }
            $0.ambientExposure = Float(committedAmbientExposure)
        }
        if mode == "image",let sourceAssetId,let imageIdentity,let root=resourceBundle.resourceURL {
            for model in DepthModelKind.allCases where !model.isDepthART {
                let names=[root.appendingPathComponent(model.resourceName+".manifest.json"),root.appendingPathComponent("Models/"+model.resourceName+".manifest.json")]
                if let data=names.compactMap({try? Data(contentsOf:$0)}).first {
                    let fingerprint=SHA256.hash(data:data).map{String(format:"%02x",$0)}.joined()
                    imageCacheKeys[model]=ImageDepthCache.Key(sourceAssetId:sourceAssetId,sourceIdentity:imageIdentity,modelFingerprint:fingerprint)
                }
            }
        }
        let exchange = self.exchange, profiler = self.profiler
        renderer = try RelightRenderer(exchange: exchange, resourceBundle: resourceBundle, profiler: profiler,
            onMetrics: { [weak self] value in Task { @MainActor [weak self] in self?.metricsChanged(value) } })
        let isImage = mode == "image"
        let automatic = AutomaticGeometry()
        engine = DA3Engine(model: depthModel, sceneDepth: usesSceneDepth || reconstruct, preprocessor: renderer, resourceBundle: resourceBundle, profiler: profiler,
            onRawDepth: { [weak self] frame, raw, version, milliseconds, revision in
                let state = exchange.read()
                guard state.acceptsDepth(from: frame, revision: revision) else { return }
                defer {
                    if !isImage {
                        exchange.update {
                            guard $0.epoch == frame.geometry.epoch, $0.depthRevision == revision,
                                  $0.calibrationContinuity == frame.calibrationContinuity else { return }
                            $0.calibrationFailures = automatic.failures; $0.pendingCalibrationID = automatic.pendingCandidateID
                        }
                    }
                }
                do {
                    let snapshot: DepthSnapshot
                    var selected: CalibrationPatch?
                    if isImage {
                        snapshot = try ImageGeometry.makeSnapshot(frame: frame, raw: raw, modelVersion: version, inferenceMilliseconds: milliseconds)
                    } else {
                        let result = try automatic.makeSnapshot(frame: frame, raw: raw, version: version, milliseconds: milliseconds,
                                                                revision: revision, profiler: profiler)
                        guard let ready = result.0 else {
                            Task { @MainActor [weak self] in self?.geometryFailed(epoch: frame.geometry.epoch, revision: revision, frameID: frame.geometry.id, continuity: frame.calibrationContinuity,
                                error: RelightError(code: "VERIFYING_CANDIDATE", message: "等待同一区域再次通过验证后切换。")) }
                            return
                        }
                        snapshot = ready; selected = result.1
                    }
                    var accepted = false
                    exchange.update {
                        guard $0.acceptsDepth(from: frame, revision: revision) else { return }
                        $0.depth = snapshot; $0.selectedCalibration = selected; accepted = true
                    }
                    guard accepted else { return }
                    profiler.latency(.depthReadyAge, frame: frame.geometry)
                    Task { @MainActor [weak self] in self?.geometryReady(epoch: frame.geometry.epoch, revision: revision, frameID: frame.geometry.id, continuity: frame.calibrationContinuity) }
                } catch {
                    Task { @MainActor [weak self] in
                        self?.geometryFailed(epoch: frame.geometry.epoch, revision: revision, frameID: frame.geometry.id, continuity: frame.calibrationContinuity, error: error)
                    }
                }
            }, onStatus: { [weak self] token, status in Task { @MainActor [weak self] in self?.modelChanged(status, selection: token) } },
            onDepthFailure: { [weak self] frame, revision, error in
                guard !isImage else { return }
                let state = exchange.read()
                guard state.epoch == frame.geometry.epoch, state.depthRevision == revision,
                      isImage || state.calibrationContinuity == frame.calibrationContinuity else { return }
                automatic.invalidateChallenge()
                exchange.update {
                    if $0.acceptsDepth(from: frame, revision: revision) { $0.pendingCalibrationID = nil }
                }
                Task { @MainActor [weak self] in self?.geometryFailed(epoch: frame.geometry.epoch, revision: revision,
                    frameID: frame.geometry.id, continuity: frame.calibrationContinuity, error: error) }
            })
        if reconstruct {
            let session = try ReconstructSession(device: renderer.device, resources: resourceBundle, exchange: exchange, preprocessor: renderer)
            self.reconstruction = session
            if productReconstruct { session.selectInitial(pipeline:"coremlMetal",model:.daV2Small) }
            renderer.reconstructDraw = { [weak session] view in session?.draw(view) }
            session.onState = { [weak self] state, reason in
                guard let self, !self.versions.closed else { return }
                self.modelState = state; self.modelMessage = reason
                if let reason { self.reconstruction?.benchmark?.recordFailure(reason) }
                if state == "failed" { self.geometryStatus = "failed"; self.geometryMessage = reason }
                self.event()
            }
            session.onDepth = { [weak self] in
                guard let self, self.lifecycle == "running", self.geometryStatus != "valid" else { return }
                self.geometryStatus = "valid"; self.geometryMessage = nil
                self.depthDiagnostics.ready(at: CACurrentMediaTime(), regionID: nil, generation: self.modelGeneration)
                self.event("onGeometryState")
            }
            session.onMetrics = { [weak self] metrics in
                guard let self, self.lifecycle == "running" else { return }
                self.versions.commit(documentChanged:false)
                var data = self.currentState()
                data.merge(metrics) { _,new in new }; data["thermalState"] = self.thermalDescription
                self.eventSink("onMetrics",data)
            }
        }
        let engine = self.engine
        if mode == "ar" { coordinator = SessionCoordinator(exchange: exchange, profiler: profiler, onFrame: { if !reconstruct { engine?.submit($0) } },
            onStatus: { [weak self] status in Task { @MainActor [weak self] in self?.sessionChanged(status) } },
            onMessage: { [weak self] epoch, text in Task { @MainActor [weak self] in self?.sessionMessage(epoch: epoch, text: text) } },
            onLight: { [weak self] epoch, light in Task { @MainActor [weak self] in self?.anchorChanged(epoch: epoch, light: light) } },
            onError: { [weak self] epoch, error in Task { @MainActor [weak self] in self?.sessionError(epoch: epoch, error: error) } }) }
        thermalObserver = NotificationCenter.default.addObserver(forName: ProcessInfo.thermalStateDidChangeNotification,
            object: nil, queue: .main) { [weak self] _ in
                Task { @MainActor [weak self] in self?.engine?.setThermalState(ProcessInfo.processInfo.thermalState) }
            }
        engine?.setThermalState(ProcessInfo.processInfo.thermalState)
        freshnessTimer = Timer.scheduledTimer(withTimeInterval: 0.5, repeats: true) { [weak self] _ in
            Task { @MainActor [weak self] in self?.refreshFreshness() }
        }
    }

    private func acquireMutation() async {
        if mutationLocked { await withCheckedContinuation { mutationWaiters.append($0) } }
        else { mutationLocked = true }
    }
    private func releaseMutation() {
        if mutationWaiters.isEmpty { mutationLocked = false }
        else { mutationWaiters.removeFirst().resume() }
    }
    private func validate(_ context: [String: Any]) throws -> CommandContext {
        let context = try CommandContext(context); try versions.validate(context); return context
    }
    private func requireRunning() throws {
        guard lifecycle == "running" else { throw RelightError(code: "NOT_RUNNING", message: "Start or resume this scene before editing it.") }
    }
    private func ensureEpoch(_ epoch: UInt64) throws {
        guard versions.accepts(epoch) else { throw RelightError(code: "STALE_OPERATION", message: "The scene changed while this operation was running.") }
    }
    private func event(_ name: String = "onStateChanged", source: String = "system", requestId: String? = nil, documentChanged: Bool = false) {
        if documentChanged { reconstruction?.redraw() }
        versions.commit(documentChanged: documentChanged)
        var value = currentState(); value["source"] = source
        if let requestId { value["requestId"] = requestId }
        eventSink(name, value)
    }
    func emitError(_ error: Error, context: [String: Any]? = nil) {
        guard !versions.closed else { return }
        versions.commit(documentChanged: false)
        let native = error as? RelightError ?? RelightError(code: "NATIVE_ERROR", message: error.localizedDescription)
        var payload = native.dictionary; payload["sessionId"] = sessionId; payload["sceneEpoch"] = versions.sceneEpoch
        payload["eventSeq"] = versions.eventSeq; payload["stateRevision"] = versions.stateRevision; payload["appliedDraftSeq"] = versions.appliedDraftSeq
        if let request = context?["requestId"] as? String { payload["requestId"] = request }
        eventSink("onError", payload)
    }
    func currentContext() -> [String: Any] {
        ["sessionId": sessionId, "sceneEpoch": versions.sceneEpoch, "requestId": UUID().uuidString]
    }
    func currentState() -> [String: Any] {
        let lights = publishedLights.map { $0.snapshot(lightId: $0.lightId).dictionary }
        let renderState = exchange.read()
        var value: [String: Any] = ["sessionId": sessionId, "sceneEpoch": versions.sceneEpoch,
            "mode": sceneMode, "cameraFacing": frontFacing ? "front" : "back", "eventSeq": versions.eventSeq, "stateRevision": versions.stateRevision, "appliedDraftSeq": versions.appliedDraftSeq,
            "lifecycle": lifecycle, "previewReady": previewReady, "viewportRevision": viewportRevision,
            "depthModel": depthModel.rawValue, "depthSource": usesSceneDepth ? "sceneDepth" : depthModel.rawValue,
            "depthSelection": deviceDefault ? "deviceDefault" : "forcedModel", "supportsSceneDepth": Self.supportsSceneDepth,
            "inferenceBackend": usesSceneDepth ? "ARKit sceneDepth" : depthModel.backend,
            "calibrationMode": renderState.calibrationLocked ? "manualLocked" : "automatic",
            "candidateCount": renderState.candidateCount,
            "depthStatus": geometryStatus == "valid" ? "available" : (lifecycle == "created" || modelState == "loading" ? "preparing" : "waiting"),
            "modelState": modelState, "tracking": sceneMode == "image" ? "notApplicable" : status.tracking, "mapping": sceneMode == "image" ? "notApplicable" : status.mapping,
            "calibrationSelected": renderState.selectedCalibration != nil, "geometryStatus": geometryStatus,
            "lights": lights, "ambientExposure": previewAmbientExposure, "showBulbs": renderState.showBulbs, "bulbDisplayMode": renderState.effectiveBulbDisplayMode.rawValue, "canSave": lifecycle == "running" && (sceneMode == "image" || status.canSave) && !closing]
        value["templateTool"] = renderState.templateTool
        value["templatePreviewActive"] = renderState.templateLights != nil
        if let frame = renderState.shownFrame ?? renderState.frame {
            value["imageWidth"] = frame.geometry.imageWidth; value["imageHeight"] = frame.geometry.imageHeight
            if let cylinder = renderState.templateCylinder {
                value["templateCylinder"] = cylinder.dictionary
                value["templateCylinderProjection"] = cylinder.projection(frame:frame,viewport:viewport)?.dictionary
                value["templateCameraYaw"] = sceneMode == "image" ? 0 : TemplateCylinder.cameraYaw(center:cylinder.center,frame:frame,fallback:renderState.templateCylinder?.yaw)
            }
        }
        value["successfulPredictionCount"] = engine?.successfulPredictionCount ?? 0
        if let milliseconds = engine?.lastSuccessfulInferenceMilliseconds { value["inferenceMilliseconds"] = milliseconds }
        if let valueMs = depthDiagnostics.firstReadyMilliseconds { value["firstDepthReadyMilliseconds"] = valueMs }
        if let valueMs = depthDiagnostics.lastSwitchMilliseconds { value["lastRegionSwitchMilliseconds"] = valueMs }
        if let patch = renderState.selectedCalibration {
            value["calibrationRegionId"] = patch.anchorID.uuidString.lowercased()
        }
        if let r = reconstruction {
            value["pipeline"] = r.pipeline; value["timing"] = r.timing; value["showBulbs"] = renderState.showBulbs
            value["inferenceBackend"] = r.pipeline; value["successfulPredictionCount"] = r.predictions
            value["inferenceMilliseconds"] = r.inferenceMS
        }
        if let sourceAssetId { value["sourceAssetId"] = sourceAssetId }
        if let message { value["message"] = message }
        if let modelMessage { value["modelMessage"] = modelMessage }
        if let geometryMessage { value["geometryMessage"] = geometryMessage }
        return value
    }
    func pipelineSamples() -> [PipelineSample] { profiler.snapshot() }

    func takeDepthARTWork(_ context: [String: Any]) throws -> [String: Any]? {
        _ = try validate(context)
        return engine.depthART.take()
    }
    func completeDepthARTWork(_ context: [String: Any], id: String, data: Data, milliseconds: Double, error: String?) throws {
        let command = try CommandContext(context)
        guard command.sessionId == sessionId, command.sceneEpoch == versions.sceneEpoch else {
            throw RelightError(code: "STALE_SESSION", message: "The depth result belongs to an obsolete scene.")
        }
        _ = engine.depthART.complete(id: id, data: data, milliseconds: milliseconds, error: error)
    }
    func readDepthARTBundle(_ context: [String: Any], model value: String) async throws -> Data {
        let command = try validate(context)
        guard let model = DepthModelKind(rawValue: value), model.isDepthART else {
            throw RelightError(code: "UNSUPPORTED_DEPTH_MODEL", message: "Expected a DepthART model.")
        }
        guard let url = Bundle.main.url(forResource: model.resourceName, withExtension: "depthart", subdirectory: "DepthART") else {
            throw RelightError(code: "DEPTHART_MODEL_MISSING", message: "Bundled DepthART weights are missing. Rebuild the technical demo.")
        }
        let bytes = try await Task.detached(priority: .userInitiated) { try Data(contentsOf: url, options: .mappedIfSafe) }.value
        try versions.validate(command)
        return bytes
    }

    func getState(_ context: [String: Any]) throws -> [String: Any] { _ = try validate(context); return currentState() }

    func connectPlaneCoaching(_ overlay: ARCoachingOverlayView) {
        coordinator?.connectCoaching(overlay)
    }

    func attach(_ view: MTKView) throws {
        guard !versions.closed else { throw RelightError(code: "SESSION_CLOSED", message: "This scene is closed.") }
        if attachedView === view { return }
        if let previous = attachedView { renderer.detach(view: previous) }
        attachedView = view; previewReady = false; viewport = .zero; viewportOrientation = .unknown
        renderer.attach(view: view)
        reconstruction?.attach(view)
        if lifecycle == "running" { renderer.resume() }
        event()
    }
    func detach(_ view: MTKView) {
        guard attachedView === view else { return }
        detach()
    }
    func detach() {
        guard let view = attachedView else { return }
        reconstruction?.attach(nil)
        renderer.detach(view: view); attachedView = nil; previewReady = false; viewport = .zero
        if !versions.closed { event() }
    }
    @discardableResult
    func setViewport(size: CGSize, orientation: UIInterfaceOrientation, owner: MTKView? = nil) async throws -> [String: Any] {
        guard size.width > 0, size.height > 0, size.width.isFinite, size.height.isFinite else {
            throw RelightError(code: "INVALID_VIEWPORT", message: "The preview must have nonzero finite dimensions.")
        }
        await acquireMutation(); defer { releaseMutation() }
        guard !versions.closed else { throw RelightError(code: "SESSION_CLOSED", message: "This scene is closed.") }
        if let owner, attachedView !== owner {
            throw RelightError(code: "STALE_VIEWPORT", message: "This view no longer owns the native preview.")
        }
        if viewport != size || viewportOrientation != orientation {
            let epoch = versions.processingEpoch
            if sceneMode == "ar" { try await coordinator.setViewport(size, orientation: orientation); try ensureEpoch(epoch) }
            if let owner, attachedView !== owner {
                throw RelightError(code: "STALE_VIEWPORT", message: "This view no longer owns the native preview.")
            }
            viewport = size; viewportOrientation = orientation; viewportRevision += 1
            if let r = reconstruction, lifecycle == "running", sceneMode == "ar" {
                await r.change(pipeline:r.pipeline,model:depthModel,timing:r.timing,epoch:epoch,running:true)
            }
            if sceneMode == "image" { updateImageFrame(epoch: epoch); reconstruction?.metal.invalidateDraw(); reconstruction?.redraw() }
            previewReady = attachedView != nil
            event()
            if previewReady { onPreviewReady?(currentState()) }
        }
        return currentState()
    }
    func setRelightLook(_ value: String) throws {
        guard !versions.closed else { throw RelightError(code: "SESSION_CLOSED", message: "This scene is closed.") }
        guard let look = RelightLook(rawValue: value) else {
            throw RelightError(code: "UNSUPPORTED_RELIGHT_LOOK", message: "Unknown relight look: \(value)")
        }
        // No event(), revision, inference invalidation, light/anchor mutation or archive write.
        exchange.update { $0.look = look }
    }
    func setRenderMode(_ mode: String) throws {
        guard !versions.closed else { throw RelightError(code: "SESSION_CLOSED", message: "This scene is closed.") }
        let selected: RenderMode
        switch mode {
        case "camera": selected = .camera
        case "relight": selected = .relight
        case "depth": selected = .depth
        case "normals": selected = .normals
        case "lightReference": selected = .lightReference
        case "calibration": selected = usesSceneDepth ? .depth : .calibration
        default: throw RelightError(code: "UNSUPPORTED_RENDER_MODE", message: "Unknown render mode: \(mode)")
        }
        exchange.update { $0.mode = selected }; reconstruction?.redraw()
    }
    private var benchmarkHost: ReconstructBenchmarkViewHost?
    private var benchmarkRun: ReconstructBenchmark?
    func startBenchmark() throws {
        guard ReconstructBenchmark.enabled, let r = reconstruction else {
            throw RelightError(code:"BENCHMARK_DISABLED",message:"Replay requires the benchmark launch flag.")
        }
        let host = try ReconstructBenchmarkViewHost(device:renderer.device)
        benchmarkHost = host
        host.view.autoResizeDrawable = false
        let width = host.view.bounds.width
        host.view.frame.size = CGSize(width:width,height:width * 4/3)
        host.view.drawableSize = CGSize(width:720,height:960)
        try attach(host.view)
        viewport = host.view.bounds.size; previewReady = true; viewportRevision += 1
        lifecycle = "running"; renderer.resume()
        let directory = FileManager.default.urls(for:.documentDirectory,in:.userDomainMask)[0].appendingPathComponent("ReconstructBenchmark")
        let replay = try ReconstructBenchmark.requestedReplayDirectory.map { try ReconstructReplaySequence.load(directory:$0) }
            ?? ReconstructReplaySequence.deterministic(viewport:viewport)
        let hooks = ReconstructBenchmark.Hooks(configure:{ [weak self] variant, lamps, epoch in
            guard let self, let model = DepthModelKind(rawValue:variant.model) else { throw RelightError(code:"BENCHMARK_CLOSED",message:"Replay session closed.") }
            self.depthModel = model; self.publishedLights = lamps
            self.exchange.update { $0 = RenderState(lights:lamps,epoch:epoch) }
            self.modelState = "loading"; self.geometryStatus = "stale"; self.geometryMessage = nil
            await r.change(pipeline:variant.pipeline,model:model,timing:variant.timing,epoch:epoch,running:true)
            self.event()
        },submit:{ [weak self] frame in self?.exchange.update { $0.frame = frame } },drain:{
            await r.change(pipeline:r.pipeline,model:r.model,timing:r.timing,epoch:0,running:false)
        },diagnostics:{ r.diagnostics })
        let run = try ReconstructBenchmark(outputDirectory:directory,replay:replay,hooks:hooks)
        benchmarkRun = run; r.benchmark = run
        Task { @MainActor [weak self] in await run.run(); self?.benchmarkHost?.close() }
    }
    func setReconstruction(_ context: [String:Any], options: [String:Any]) async throws -> [String:Any] {
        let command = try validate(context)
        await acquireMutation(); defer { releaseMutation() }
        try versions.validate(command)
        guard let r = reconstruction else { throw RelightError(code:"UNSUPPORTED_MODE",message:"此入口使用已有补光管线。") }
        let pipeline = options["pipeline"] as? String ?? r.pipeline
        let model = options["model"] as? String ?? depthModel.rawValue
        let timing = options["timing"] as? String ?? r.timing
        guard let selected = DepthModelKind(rawValue:model), ["matched","live"].contains(timing),
              (pipeline == "coremlMetal" && selected == .daV2Small) || (["typegpu","typegpuMetal"].contains(pipeline) && selected.isDepthART) else {
            throw RelightError(code:"INVALID_PIPELINE",message:"该模型与所选管线不匹配。")
        }
        guard !productReconstruct || (pipeline == "coremlMetal" && selected == .daV2Small && timing == "matched") else {
            throw RelightError(code:"INVALID_PIPELINE",message:"Product reconstruction uses coremlMetal, DA V2 Small and matched timing.")
        }
        guard availableReconstructCombinations.contains(["pipeline":pipeline,"model":model]) else {
            let rejected = rejectedReconstructCombinations.first { $0["pipeline"] == pipeline && $0["model"] == model }
            throw RelightError(code:rejected?["code"] ?? "RECONSTRUCT_UNAVAILABLE",
                message:"Native capability/resource preflight [\(rejected?["stage"] ?? "native-prediction")]: \(rejected?["message"] ?? "This combination was not predicted available.")")
        }
        if let bulbs = options["showBulbs"] as? Bool { exchange.update { $0.showBulbs = bulbs }; r.redraw() }
        if pipeline != r.pipeline || selected != depthModel || timing != r.timing || modelState == "failed" {
            depthModel = selected; modelGeneration += 1; modelState = "loading"; modelMessage = nil; geometryMessage = nil; geometryStatus = "stale"
            depthDiagnostics.begin(at: CACurrentMediaTime(),generation:modelGeneration)
            await r.change(pipeline:pipeline,model:selected,timing:timing,epoch:versions.processingEpoch,running:lifecycle == "running")
            try versions.validate(command)
        }
        event(source:"command",requestId:command.requestId)
        return currentState()
    }
    func setDepthModel(_ context: [String: Any], model value: String) async throws -> [String: Any] {
        let command = try validate(context)
        await acquireMutation(); defer { releaseMutation() }
        try versions.validate(command)
        guard !isReconstruct else { throw RelightError(code:"INVALID_PIPELINE",message:"请同时选择管线与模型。") }
        guard let selected = DepthModelKind(rawValue: value) else {
            throw RelightError(code: "UNSUPPORTED_DEPTH_MODEL", message: "Unknown depth model: \(value)")
        }
        guard !selected.isDepthART || sceneMode == "ar" else {
            throw RelightError(code: "UNSUPPORTED_DEPTH_MODEL", message: "DepthART is available in the AR technical demo.")
        }
        if selected == depthModel, !deviceDefault, !usesSceneDepth, modelState != "failed" { return currentState() }
        depthModel = selected; deviceDefault = false; usesSceneDepth = false; modelGeneration += 1
        depthDiagnostics.begin(at: ProcessInfo.processInfo.systemUptime, generation: modelGeneration)
        modelState = "loading"; modelMessage = nil; geometryMessage = nil
        geometryStatus = sceneMode == "image" || status.calibrationSelected ? "stale" : "waitingCalibration"
        var revision: UInt64 = 0
        exchange.update { $0.depth = nil; $0.depthRevision += 1; $0.calibrationFailures = [:]; $0.pendingCalibrationID = nil; revision = $0.depthRevision }
        engine.setModel(selected, generation: modelGeneration, consumerRevision: revision)
        if sceneMode == "ar", lifecycle == "running" {
            let epoch = versions.processingEpoch
            try await coordinator.setDepthSource(sceneDepth: false, model: selected, epoch: epoch); try ensureEpoch(epoch)
        }
        event(source: "command", requestId: command.requestId)
        return currentState()
    }

    func useDeviceDepth(_ context: [String: Any]) async throws -> [String: Any] {
        let command = try validate(context)
        await acquireMutation(); defer { releaseMutation() }
        try versions.validate(command)
        guard !isReconstruct else { throw RelightError(code:"INVALID_PIPELINE",message:"此场景使用相对视差管线。") }
        deviceDefault = true; usesSceneDepth = sceneMode == "ar" && Self.supportsSceneDepth
        depthModel = depthARTDemo && sceneMode == "ar" ? .depthartSmall : .defaultModel; modelGeneration += 1; modelMessage = nil; geometryMessage = nil
        depthDiagnostics.begin(at: ProcessInfo.processInfo.systemUptime, generation: modelGeneration)
        modelState = usesSceneDepth ? "ready" : "loading"; geometryStatus = "stale"
        var revision: UInt64 = 0
        exchange.update { $0.depth = nil; $0.depthRevision += 1; $0.calibrationFailures = [:]; $0.pendingCalibrationID = nil; revision = $0.depthRevision }
        engine.setModel(depthModel, generation: modelGeneration, consumerRevision: revision, sceneDepth: usesSceneDepth)
        if sceneMode == "ar", lifecycle == "running" {
            let epoch = versions.processingEpoch
            try await coordinator.setDepthSource(sceneDepth: usesSceneDepth, model: depthModel, epoch: epoch); try ensureEpoch(epoch)
        }
        event("onGeometryState", source: "command", requestId: command.requestId)
        return currentState()
    }
    func resumeAutomaticCalibration(_ context: [String: Any]) async throws -> [String: Any] {
        let command = try validate(context)
        await acquireMutation(); defer { releaseMutation() }
        try versions.validate(command); try requireRunning()
        guard sceneMode == "ar" else { throw RelightError(code: "UNSUPPORTED_MODE", message: "Image scenes do not use calibration regions.") }
        let epoch = versions.processingEpoch
        try await coordinator.resumeAutomaticCalibration(epoch: epoch); try ensureEpoch(epoch)
        engine.setConsumerRevision(exchange.read().depthRevision)
        status.calibrationSelected = false; status.calibrationLocked = false; geometryStatus = "stale"; geometryMessage = nil
        event("onGeometryState", source: "command", requestId: command.requestId)
        return currentState()
    }
    func startScene(_ context: [String: Any]) async throws -> [String: Any] {
        let command = try validate(context)
        await acquireMutation(); defer { releaseMutation() }
        try versions.validate(command)
        if lifecycle == "running" { return currentState() }
        guard lifecycle == "created" else { throw RelightError(code: "INVALID_LIFECYCLE", message: "Use resumeScene for a suspended scene.") }
        if sceneMode == "image" {
            lifecycle = "running"; status = SessionStatus(epoch: versions.processingEpoch)
            exchange.update { $0.epoch = versions.processingEpoch; $0.imageMode = true; $0.lightingEnabled = true }
            updateImageFrame(epoch: versions.processingEpoch)
            renderer.resume()
            if let r = reconstruction {
                await r.change(pipeline:r.pipeline,model:depthModel,timing:r.timing,epoch:versions.processingEpoch,running:true)
            } else { engine.resume(epoch: versions.processingEpoch) }
            submitImageIfNeeded()
            event(source: "command", requestId: command.requestId)
            return currentState()
        }
        guard Self.arSupported else {
            lifecycle = "failed"; message = "AR world tracking requires a supported physical iPhone or iPad."
            event(source: "command", requestId: command.requestId)
            throw RelightError(code: "AR_UNSUPPORTED", message: message!, recoverable: false)
        }
        let epoch = versions.processingEpoch
        depthDiagnostics.begin(at: ProcessInfo.processInfo.systemUptime, generation: modelGeneration)
        let authorized = await AVCaptureDevice.requestAccess(for: .video)
        try ensureEpoch(epoch)
        guard authorized else { throw RelightError(code: "CAMERA_PERMISSION_DENIED", message: "Allow camera access in Settings to start the AR scene.") }
        let saved = restore
        try await coordinator.run(epoch: epoch, map: saved?.map, lights: saved?.lights ?? [], sceneDepth: usesSceneDepth, model: depthModel, freePlacement: isReconstruct); try ensureEpoch(epoch)
        restore = nil; lifecycle = "running"; status = SessionStatus(epoch: epoch)
        if saved != nil { status.tracking = "relocalizing"; status.restoring = true }
        if let r = reconstruction {
            geometryStatus = "stale"
            await r.change(pipeline:r.pipeline,model:depthModel,timing:r.timing,epoch:epoch,running:true)
        } else { geometryStatus = "waitingCalibration"; engine.resume(epoch:epoch) }
        renderer.resume()
        event(source: saved == nil ? "command" : "restore", requestId: command.requestId)
        return currentState()
    }
    static var supportsSceneDepth: Bool { ARWorldTrackingConfiguration.supportsFrameSemantics(.sceneDepth) }
    static var arSupported: Bool {
        #if targetEnvironment(simulator)
        return false
        #else
        return ARWorldTrackingConfiguration.isSupported
        #endif
    }
    private func normalizedPoint(_ value: [String: Any], revision: UInt64) throws -> CGPoint {
        guard previewReady, revision == viewportRevision, revision > 0 else {
            throw RelightError(code: "STALE_VIEWPORT", message: "The preview changed. Use the latest viewport revision and try again.")
        }
        guard let x = value["x"] as? NSNumber, let y = value["y"] as? NSNumber,
              x.doubleValue.isFinite, y.doubleValue.isFinite,
              (0...1).contains(x.doubleValue), (0...1).contains(y.doubleValue) else {
            throw RelightError(code: "INVALID_POINT", message: "Preview coordinates must be normalized values from 0 to 1.")
        }
        return CGPoint(x: x.doubleValue, y: y.doubleValue)
    }
    func selectCalibration(_ context: [String: Any], point: [String: Any], viewportRevision: UInt64,
                           source: String = "command") async throws -> [String: Any] {
        let command = try validate(context)
        await acquireMutation(); defer { releaseMutation() }
        try versions.validate(command); try requireRunning()
        guard sceneMode == "ar" else { throw RelightError(code: "UNSUPPORTED_MODE", message: "Still images do not require plane calibration.") }
        guard !isReconstruct else { throw RelightError(code: "UNSUPPORTED_MODE", message: "计算重建使用全幅相对视差。") }
        guard !usesSceneDepth else { throw RelightError(code: "SENSOR_DEPTH_NO_CALIBRATION", message: "LiDAR 使用原始传感器深度，无需选择校准区域。") }
        let point = try normalizedPoint(point, revision: viewportRevision), epoch = versions.processingEpoch
        try await coordinator.calibrate(at: point, epoch: epoch); try ensureEpoch(epoch)
        status.calibrationSelected = true; status.calibrationLocked = true; geometryStatus = "waitingCalibration"; geometryMessage = nil
        engine.setConsumerRevision(exchange.read().depthRevision)
        event("onGeometryState", source: source, requestId: command.requestId)
        return currentState()
    }
    var displayedGestureFrame: FramePacket? { isReconstruct ? exchange.read().shownFrame : nil }
    var isProductPhoto: Bool { sceneMode == "image" && productReconstruct }
    var isProductAR: Bool { sceneMode == "ar" && productReconstruct }
    func referenceLight(at point: CGPoint) -> String? {
        let state = exchange.read()
        guard isProductAR, state.mode == .lightReference else { return nil }
        return renderer.referenceLight(at: point, lights: state.selectableLights)
    }

    func beginFreeGesture(id: String) -> Bool {
        cancelFreeGesture()
        let state = exchange.read()
        guard isReconstruct || sceneMode == "image", lifecycle == "running", state.lightingEnabled,
              let frame = state.shownFrame ?? state.frame, frame.trackingNormal, let light = state.lights.first(where: { $0.lightId == id }) else { return false }
        if sceneMode == "image" {
            let displayed = CGPoint(x: CGFloat(light.u), y: CGFloat(light.v)).applying(frame.displayTransform)
            freeGesture = (id, light.zPreview, displayed, viewportRevision)
            return true
        }
        let clip = frame.projection * simd_inverse(frame.geometry.cameraToWorld) * SIMD4(light.worldPosition,1)
        guard clip.w > 0.01 else { return false }
        freeGesture = (id,simd_distance(light.worldPosition,ReconstructProjection.origin(frame)),
                       CGPoint(x:CGFloat(0.5+0.5*clip.x/clip.w),y:CGFloat(0.5-0.5*clip.y/clip.w)),viewportRevision)
        return true
    }
    func updateFreeGesture(translation: CGPoint = .zero, scale: CGFloat = 1) {
        let state = exchange.read()
        guard let gesture = freeGesture, gesture.revision == viewportRevision, scale.isFinite, scale > 0,
              let frame = state.shownFrame ?? state.frame, frame.trackingNormal,
              var light = state.lights.first(where: { $0.lightId == gesture.id }) else { cancelFreeGesture(); return }
        let uv = CGPoint(x:gesture.uv.x+translation.x,y:gesture.uv.y+translation.y)
        if sceneMode == "image" {
            guard let imageUV = try? imagePoint(uv, allowOutside:true) else { return }
            light.u = Float(imageUV.x); light.v = Float(imageUV.y)
            light.zPreview = isProductPhoto ? PhotoLightDepth.pinched(start:gesture.distance,scale:Float(scale)) : max(0.2, min(2, gesture.distance / Float(scale)))
            light.updateAimOrientation(imageSize:CGSize(width:frame.geometry.imageWidth,height:frame.geometry.imageHeight))
            exchange.update { $0.gestureLight = light }
            reconstruction?.redraw()
            return
        }
        let range = max(0.08,min(20,gesture.distance/Float(scale)))
        light.basePosition = ReconstructProjection.worldPoint(uv,distance:range,frame:frame) - SIMD3(0,light.height,0)
        exchange.update { $0.gestureLight = light }
        reconstruction?.redraw()
    }
    func cancelFreeGesture() {
        freeGesture = nil
        exchange.update { $0.gestureLight = nil }; reconstruction?.redraw()
    }
    func endFreeGesture() async throws {
        await acquireMutation(); defer { releaseMutation() }
        guard let gesture = freeGesture, gesture.revision == viewportRevision,
              let light = exchange.read().gestureLight, gesture.id == light.lightId else { return }
        defer { cancelFreeGesture() }
        let epoch = versions.processingEpoch
        if sceneMode == "image" {
            exchange.update { state in
                if let index = state.lights.firstIndex(where: { $0.lightId == light.lightId }) { state.lights[index] = light }
            }
        } else {
            try await coordinator.commitFreeMove(lightId:light.lightId,position:light.worldPosition,epoch:epoch)
            try ensureEpoch(epoch)
        }
        publishedLights = exchange.read().lights
        event("onLightChanged",source:"gesture",documentChanged:true)
    }
    func setActiveLight(_ lightId: String?) {
        guard !versions.closed else { return }
        if freeGesture != nil && freeGesture?.id != lightId { cancelFreeGesture() }
        exchange.update { $0.activeLightId = lightId }
        reconstruction?.redraw()
    }
    func hitPhotoLight(at point: CGPoint, viewport: CGSize) -> String? {
        let state = exchange.read()
        guard sceneMode == "image", let frame = state.shownFrame ?? state.frame else { return nil }
        return state.selectableLights.reversed().first { light in
            let shown = state.gestureLight?.lightId == light.lightId ? state.gestureLight! : light
            return ImageGeometry.marker(shown, imageSize: CGSize(width:frame.geometry.imageWidth,height:frame.geometry.imageHeight),
                                        viewport:viewport, imageToDisplay:frame.displayTransform).contains(point)
        }?.lightId
    }
    func flushGestures(_ context: [String:Any]) async throws -> [String:Any] {
        let command = try validate(context)
        try versions.validate(command)
        try await endFreeGesture()
        endCylinderGesture()
        try versions.validate(command)
        return currentState()
    }
    func placeOrMoveLight(_ context: [String: Any], lightId proposedId: String, point: [String: Any],
                          viewportRevision: UInt64, kind: String = "point", source: String = "command", displayedFrame: FramePacket? = nil) async throws -> [String: Any] {
        let tappedFrame = displayedFrame ?? displayedGestureFrame
        let command = try validate(context)
        await acquireMutation(); defer { releaseMutation() }
        try versions.validate(command); try requireRunning()
        guard !proposedId.isEmpty, proposedId.count <= 128, ["point","spot","area"].contains(kind) else {
            throw RelightError(code: "INVALID_LIGHT", message: "A stable ID and supported light kind are required.")
        }
        let existing = publishedLights.first { $0.lightId == proposedId }
        if sceneMode == "image",source == "gesture",existing == nil {throw RelightError(code:"LIGHT_NOT_PLACED",message:"The selected image light was deleted.")}
        guard existing != nil || publishedLights.filter(\.enabled).count < 8 else {
            throw RelightError(code: "MAX_LIGHTS_EXCEEDED", message: "A scene supports eight enabled lights.")
        }
        let point = try normalizedPoint(point, revision: viewportRevision), epoch = versions.processingEpoch
        if sceneMode == "image" {
            let uv = try imagePoint(point)
            var light = existing ?? LightState(basePosition: .zero)
            light.lightId = proposedId; light.space = "imageUV"; light.u = Float(uv.x); light.v = Float(uv.y)
            if let frame=imageFrame {light.updateAimOrientation(imageSize:CGSize(width:frame.geometry.imageWidth,height:frame.geometry.imageHeight))}
            if existing == nil { light.kind = kind; light.areaWidth = 0.3; light.areaHeight = 0.2 }
            var next = publishedLights
            if let index = next.firstIndex(where: { $0.lightId == proposedId }) { next[index] = light } else { next.append(light) }
            exchange.update { $0.lights = next; $0.activeLightId = proposedId }
        } else {
            _ = try await coordinator.placeLight(at: point, epoch: epoch, lightId: proposedId, kind: kind, displayedFrame: tappedFrame)
            try ensureEpoch(epoch)
        }
        let latest=exchange.read().lights
        let changed=latest.map({$0.snapshot(lightId:$0.lightId)}) != publishedLights.map({$0.snapshot(lightId:$0.lightId)})
        publishedLights = latest
        event("onLightChanged", source: source, requestId: command.requestId, documentChanged: changed)
        return currentState()
    }
    func aimLight(_ context: [String: Any], lightId: String, point: [String: Any], viewportRevision: UInt64,
                  source: String = "command", displayedFrame: FramePacket? = nil) async throws -> [String: Any] {
        let tappedFrame = displayedFrame ?? displayedGestureFrame
        let command = try validate(context)
        await acquireMutation(); defer { releaseMutation() }
        try versions.validate(command); try requireRunning()
        let point = try normalizedPoint(point, revision: viewportRevision), epoch = versions.processingEpoch
        if sceneMode == "image" {
            let uv = try imagePoint(point)
            var next = exchange.read().lights
            guard let index = next.firstIndex(where: { $0.lightId == lightId }), let frame = imageFrame else {
                throw RelightError(code: "LIGHT_NOT_PLACED", message: "Select an existing light before aiming.")
            }
            let light = next[index]
            let targetZ: Float
            let originZ: Float
            if let reconstruction {
                let sampled = await reconstruction.metal.imageSurfaceZ(at: SIMD2(Float(uv.x), Float(uv.y)), epoch: epoch)
                try ensureEpoch(epoch)
                targetZ = sampled ?? -0.35
                originZ = light.zPreview
            } else {
                guard let snapshot=exchange.read().depth,let targetDepth=ImageGeometry.surfaceDepth(snapshot,
                    imageSize:SIMD2(frame.geometry.imageWidth,frame.geometry.imageHeight),uv:SIMD2(Float(uv.x),Float(uv.y))) else {
                    throw RelightError(code:"NO_SURFACE",message:"Wait for image depth before choosing a light target.")
                }
                targetZ = -targetDepth
                originZ = -1 + light.zPreview
            }
            guard let orientation=ImageGeometry.aimOrientation(light:light,targetUV:SIMD2(Float(uv.x),Float(uv.y)),targetZ:targetZ,
                originZ:originZ,imageSize:CGSize(width:frame.geometry.imageWidth,height:frame.geometry.imageHeight)) else {
                throw RelightError(code:"INVALID_AIM",message:"Choose a target away from the emitter.")
            }
            next[index].orientationQuat = orientation
            let scale=ReconstructProjection.aspect(CGSize(width:frame.geometry.imageWidth,height:frame.geometry.imageHeight))
            next[index].aimTarget = PositionM(x:(Float(uv.x)-0.5)*scale.x,y:(0.5-Float(uv.y))*scale.y,z:isProductPhoto ? targetZ:targetZ+1)
            exchange.update { $0.lights = next }
        } else {
            var surfaceTarget: SIMD3<Float>?
            if isProductAR {
                guard let frame = tappedFrame, frame.geometry.epoch == epoch,
                      let axialDepth = await frame.sampleDisplayedAxialDepth?(SIMD2(Float(point.x), Float(point.y))) else {
                    throw RelightError(code: "NO_SURFACE", message: "等待此处的表面深度就绪，再点选照向位置。")
                }
                try ensureEpoch(epoch)
                surfaceTarget = ReconstructProjection.worldPointAxial(point, depthM: axialDepth, frame: frame)
            }
            _ = try await coordinator.aimLight(at: point, epoch: epoch, lightId: lightId,
                                                displayedFrame: tappedFrame, surfaceTarget: surfaceTarget)
            try ensureEpoch(epoch)
        }
        let latest=exchange.read().lights
        let changed=latest.map({$0.snapshot(lightId:$0.lightId)}) != publishedLights.map({$0.snapshot(lightId:$0.lightId)})
        publishedLights = latest
        event("onLightChanged",source:source,requestId:command.requestId,documentChanged:changed)
        return currentState()
    }
    private func templateLight(_ draft: LightDraft) -> LightState {
        var light = publishedLights.first(where:{$0.lightId == draft.lightId}) ?? LightState(basePosition:.zero)
        light.lightId=draft.lightId;light.space=draft.space;light.kind=draft.kind;light.enabled=draft.enabled
        if let p=draft.pose.positionM {light.setTemplateEmitter(p)}
        if let u=draft.pose.u,let v=draft.pose.v,let z=draft.pose.zPreview {light.u=u;light.v=v;light.zPreview=z}
        light.orientationQuat=draft.pose.orientationQuat;light.aimTarget=draft.aimTarget
        light.areaWidth=draft.areaWidth;light.areaHeight=draft.areaHeight;light.softness=draft.softness;light.coneAngleDeg=draft.coneAngleDeg
        light.colorMode=draft.colorMode;light.colorTemperatureK=draft.colorTemperatureK
        let rgb=draft.linearRGB;light.color=SIMD3(rgb[0],rgb[1],rgb[2]);light.intensity=draft.intensityScale
        return light
    }
    func setTemplatePreview(_ context:[String:Any],preview:[String:Any]) async throws -> [String:Any] {
        let command=try validate(context)
        guard let values=preview["lights"] as? [[String:Any]] else {throw RelightError(code:"INVALID_LIGHT",message:"Preview lights are required.")}
        try LightDraft.validateBridgeFields(values)
        let drafts=try JSONDecoder().decode([LightDraft].self,from:JSONSerialization.data(withJSONObject:values))
        try LightDraft.validateCollection(drafts,space:sceneMode == "image" ? "imageUV":"arWorld")
        let ambient=try SceneAppearance.parseAmbient(preview["ambientExposure"])
        await acquireMutation();defer{releaseMutation()};try versions.validate(command)
        let lights=drafts.map(templateLight)
        exchange.update{$0.templateLights=lights;$0.templateAmbientExposure=ambient.map(Float.init)}
        reconstruction?.redraw();event(source:"template",requestId:command.requestId)
        return currentState()
    }
    func clearTemplatePreview(_ context:[String:Any]) async throws -> [String:Any] {
        let command=try validate(context)
        await acquireMutation();defer{releaseMutation()};try versions.validate(command)
        templatePlacementVersion &+= 1
        cylinderGesture=nil;templateCylinderPlaced=false
        exchange.update{$0.templateLights=nil;$0.templateAmbientExposure=nil;$0.templateCylinder=nil}
        reconstruction?.redraw();event(source:"template",requestId:command.requestId)
        return currentState()
    }
    var templateTool: String {exchange.read().templateTool}
    func setTemplateTool(_ context:[String:Any],tool:String) throws -> [String:Any] {
        let command=try validate(context)
        guard ["place","scale","aim"].contains(tool) else {throw RelightError(code:"INVALID_TEMPLATE_TOOL",message:"Template tool must be place, scale or aim.")}
        templatePlacementVersion &+= 1
        cylinderGesture=nil;exchange.update{$0.templateTool=tool}
        event(source:"template",requestId:command.requestId);return currentState()
    }
    func setTemplateCylinder(_ context:[String:Any],value:[String:Any]?) throws -> [String:Any] {
        let command=try validate(context)
        let cylinder=try value.map{try JSONDecoder().decode(TemplateCylinder.self,from:JSONSerialization.data(withJSONObject:$0))}
        try cylinder?.validate(space:sceneMode == "image" ? "imageUV":"arWorld")
        templatePlacementVersion &+= 1
        if cylinder == nil {
            templateCylinderPlaced = false
        } else if value?["restoreOrientation"] as? Bool == true {
            templateCylinderPlaced = true
        } else if exchange.read().templateCylinder == nil {
            templateCylinderPlaced = false
        }
        exchange.update{$0.templateCylinder=cylinder};reconstruction?.redraw()
        event(source:"template",requestId:command.requestId);return currentState()
    }
    func placeTemplateCylinder(_ context:[String:Any],point:[String:Any],viewportRevision:UInt64,displayedFrame:FramePacket? = nil) async throws -> [String:Any] {
        let command=try validate(context),point=try normalizedPoint(point,revision:viewportRevision)
        let state=exchange.read(),epoch=versions.processingEpoch
        guard let frame=displayedFrame ?? state.shownFrame ?? state.frame,frame.geometry.epoch == epoch else {throw RelightError(code:"TRACKING_NOT_READY",message:"Wait for the preview before placing a subject.")}
        templatePlacementVersion &+= 1
        let placementVersion = templatePlacementVersion
        var cylinder=state.templateCylinder ?? TemplateCylinder(space:sceneMode == "image" ? "imageUV":"arWorld",center:PositionM(x:0,y:0,z:0),diameter:sceneMode == "image" ? 0.45:0.6,height:sceneMode == "image" ? 1:1.7,yaw:0)
        if sceneMode == "image" {
            let uv=try imagePoint(point),scale=ReconstructProjection.aspect(CGSize(width:frame.geometry.imageWidth,height:frame.geometry.imageHeight))
            let z=await reconstruction?.metal.imageSurfaceZ(at:SIMD2(Float(uv.x),Float(uv.y)),epoch:epoch)
            guard placementVersion == templatePlacementVersion else { return currentState() }
            try ensureEpoch(epoch)
            cylinder.center=PositionM(x:(Float(uv.x)-0.5)*scale.x,y:(0.5-Float(uv.y))*scale.y,z:z ?? -0.35)
        } else {
            guard frame.trackingNormal,status.tracking == "normal" else {
                throw RelightError(code:"TRACKING_NOT_READY",message:"Wait for normal camera tracking before placing a subject.")
            }
            let depth=await frame.sampleDisplayedAxialDepth?(SIMD2(Float(point.x),Float(point.y)))
            guard placementVersion == templatePlacementVersion else { return currentState() }
            try ensureEpoch(epoch)
            guard status.tracking == "normal" else {throw RelightError(code:"TRACKING_NOT_READY",message:"Wait for normal camera tracking before placing a subject.")}
            cylinder=try cylinder.placedAR(at:point,frame:frame,axialDepth:depth,previousYaw:templateCylinderPlaced ? cylinder.yaw:nil)
        }
        try versions.validate(command);templateCylinderPlaced=true;exchange.update{$0.templateCylinder=cylinder};reconstruction?.redraw()
        event(source:"template",requestId:command.requestId);return currentState()
    }
    func faceTemplateCylinderCamera(_ context:[String:Any]) throws -> [String:Any] {
        let command=try validate(context),state=exchange.read()
        guard var cylinder=state.templateCylinder,let frame=state.shownFrame ?? state.frame else {return currentState()}
        cylinder.yaw=sceneMode == "image" ? 0:TemplateCylinder.cameraYaw(center:cylinder.center,frame:frame,fallback:state.templateCylinder?.yaw)
        exchange.update{$0.templateCylinder=cylinder};reconstruction?.redraw();event(source:"template",requestId:command.requestId)
        return currentState()
    }
    func beginCylinderGesture(at point: CGPoint? = nil) -> Bool {
        let state=exchange.read()
        guard let cylinder=state.templateCylinder,let frame=state.shownFrame ?? state.frame,
              let projected=cylinder.projection(frame:frame,viewport:viewport) else{return false}
        let p=SIMD3(cylinder.center.x,cylinder.center.y,cylinder.center.z)
        var operation=state.templateTool == "aim" ? "yaw":state.templateTool == "scale" ? "scale":"move"
        if let point {
            func near(_ handle:CGPoint)->Bool{hypot(point.x-handle.x,point.y-handle.y)<24}
            if state.templateTool == "scale" {
                if near(projected.heightHandle){operation="height"}
                else if near(projected.diameterHandle){operation="diameter"}
            }
            let nearHandle=near(projected.heightHandle) || near(projected.diameterHandle) || near(projected.yawHandle)
            if !nearHandle && (abs(point.x-projected.center.x)>projected.width/2+24 || abs(point.y-projected.center.y)>projected.height/2+24) {return false}
        }
        cylinderGesture=(cylinder,CGPoint(x:projected.center.x/viewport.width,y:projected.center.y/viewport.height),simd_distance(p,ReconstructProjection.origin(frame)),operation,projected)
        return true
    }
    func updateCylinderGesture(translation:CGPoint = .zero,scale:CGFloat = 1) {
        guard let gesture=cylinderGesture,let frame=exchange.read().shownFrame ?? exchange.read().frame,scale.isFinite,scale>0 else{return}
        var cylinder=gesture.cylinder
        if gesture.operation == "yaw" {
            cylinder.yaw += Float(translation.x)*2*Float.pi
        } else if gesture.operation == "height" {
            let height=max(0.02,min(20,cylinder.height*(1-Float(translation.y*viewport.height/max(20,gesture.projection.height)))))
            cylinder=cylinder.resized(diameter:cylinder.diameter,height:height)
        } else if gesture.operation == "diameter" {
            let diameter=max(0.02,min(20,cylinder.diameter*(1+Float(translation.x*viewport.width/max(20,gesture.projection.width/2)))))
            cylinder=cylinder.resized(diameter:diameter,height:cylinder.height)
        } else if gesture.operation == "scale" {
            let factor=Float(scale)*exp(Float(translation.x-translation.y)*2)
            let diameter=max(0.02,min(20,cylinder.diameter*factor)),height=max(0.02,min(20,cylinder.height*factor))
            cylinder=cylinder.resized(diameter:diameter,height:height)
        } else {
        let uv=CGPoint(x:gesture.uv.x+translation.x,y:gesture.uv.y+translation.y)
        if sceneMode == "image" {
            guard let imageUV=try? imagePoint(uv,allowOutside:true) else{return}
            let dimensions=ReconstructProjection.aspect(CGSize(width:frame.geometry.imageWidth,height:frame.geometry.imageHeight))
            cylinder.center.x=(Float(imageUV.x)-0.5)*dimensions.x;cylinder.center.y=(0.5-Float(imageUV.y))*dimensions.y
            cylinder.center.z=PhotoLightDepth.pinched(start:cylinder.center.z,scale:Float(scale))
        } else {
            let p=ReconstructProjection.worldPoint(uv,distance:max(0.08,min(20,gesture.distance/Float(scale))),frame:frame)
            cylinder.center=PositionM(x:p.x,y:p.y,z:p.z)
        }
        }
        exchange.update{$0.templateCylinder=cylinder};reconstruction?.redraw();event(source:"template")
    }
    func endCylinderGesture(){cylinderGesture=nil}
    func bringLightIntoView(_ context:[String:Any],lightId:String) async throws -> [String:Any] {
        guard sceneMode == "image" else {throw RelightError(code:"UNSUPPORTED_MODE",message:"Return to view is available for photo lights.")}
        return try await placeOrMoveLight(context,lightId:lightId,point:["x":0.5,"y":0.5],viewportRevision:viewportRevision)
    }
    /// Appearance changes are transient until applyDraft commits ambient with lights.
    func setSceneAppearance(_ context: [String: Any], appearance: [String:Any]) async throws -> [String:Any] {
        let command = try validate(context)
        let ambient = try SceneAppearance.parseAmbient(appearance["ambientExposure"])
        let bulbs = try SceneAppearance.parseBulbs(appearance["showBulbs"])
        let bulbMode = try SceneAppearance.parseBulbDisplayMode(appearance["bulbDisplayMode"])
        await acquireMutation(); defer { releaseMutation() }
        try versions.validate(command)
        if let ambient { previewAmbientExposure = ambient }
        exchange.update {
            if let ambient { $0.ambientExposure = Float(ambient) }
            if let bulbs { $0.showBulbs = bulbs }
            if let bulbMode { $0.bulbDisplayMode = bulbMode; $0.showBulbs = bulbMode == .body }
            else if let bulbs, sceneMode == "image" && productReconstruct { $0.bulbDisplayMode = bulbs ? .body : .hidden }
        }
        reconstruction?.redraw()
        event(source:"command",requestId:command.requestId)
        return currentState()
    }
    func applyDraft(_ context: [String: Any], draftSeq: UInt64, lights: [[String: Any]], ambientExposure: Double? = nil) async throws -> [String: Any] {
        let command = try validate(context)
        let ambient = try SceneAppearance.ambient(ambientExposure)
        try LightDraft.validateBridgeFields(lights)
        let drafts = try JSONDecoder().decode([LightDraft].self, from: JSONSerialization.data(withJSONObject: lights))
        try LightDraft.validateCollection(drafts,space:sceneMode == "image" ? "imageUV" : "arWorld")
        guard versions.requestDraft(draftSeq) else { return ["status":"superseded","state":currentState()] }
        await acquireMutation(); defer { releaseMutation() }
        try versions.validate(command); try requireRunning()
        guard draftSeq == versions.latestDraftSeq else { return ["status":"superseded","state":currentState()] }
        var next: [LightState] = []
        for draft in drafts {
            var light: LightState
            if sceneMode == "ar" {
                guard let placed = exchange.read().templateLights?.first(where: { $0.lightId == draft.lightId }) ?? publishedLights.first(where: { $0.lightId == draft.lightId }), let p = draft.pose.positionM else {
                    throw RelightError(code:"LIGHT_NOT_PLACED",message:"Place each AR light before applying its draft.")
                }
                light = placed
                try light.applyDraftEmitter(p)
            } else {
                light = publishedLights.first(where: { $0.lightId == draft.lightId }) ?? LightState(basePosition:.zero)
                light.u=draft.pose.u!;light.v=draft.pose.v!;light.zPreview=draft.pose.zPreview!
            }
            light.lightId=draft.lightId;light.space=draft.space;light.kind=draft.kind;light.enabled=draft.enabled
            light.aimTarget=draft.aimTarget;light.orientationQuat=draft.pose.orientationQuat;light.areaWidth=draft.areaWidth;light.areaHeight=draft.areaHeight
            light.softness=draft.softness;light.coneAngleDeg=draft.coneAngleDeg
            light.colorMode=draft.colorMode;light.colorTemperatureK=draft.colorTemperatureK
            let rgb=draft.linearRGB;light.color=SIMD3(rgb[0],rgb[1],rgb[2]);light.intensity=draft.intensityScale
            let previous=publishedLights.first(where:{$0.lightId == draft.lightId})
            light.reconcileAim(previous:previous,imageSize:imageFrame.map{CGSize(width:$0.geometry.imageWidth,height:$0.geometry.imageHeight)})
            next.append(light)
        }
        let epoch=versions.processingEpoch
        if sceneMode == "ar" { try await coordinator.applyLights(next,epoch:epoch,ambientExposure:ambient.map(Float.init));try ensureEpoch(epoch) }
        else { exchange.update { $0.lights=next; if let ambient { $0.ambientExposure=Float(ambient) } } }
        templatePlacementVersion &+= 1
        templateCylinderPlaced=false
        exchange.update { $0.templateLights=nil;$0.templateAmbientExposure=nil;$0.templateCylinder=nil }
        let latest=exchange.read().lights
        let ambientChanged = ambient.map { $0 != committedAmbientExposure } ?? false
        if let ambient { committedAmbientExposure = ambient; previewAmbientExposure = ambient }
        let changed=ambientChanged || latest.map({$0.snapshot(lightId:$0.lightId)}) != publishedLights.map({$0.snapshot(lightId:$0.lightId)})
        publishedLights=latest
        versions.applyDraft(draftSeq)
        event("onLightChanged",source:"command",requestId:command.requestId,documentChanged:changed)
        return ["status":"applied","state":currentState()]
    }
    private func requireNoTemplatePreview() throws {
        let state = exchange.read()
        guard state.templateLights == nil, state.templateCylinder == nil else {
            throw RelightError(code:"TEMPLATE_PREVIEW_ACTIVE",message:"请先应用或取消布光模板。")
        }
    }
    func captureRelitPhoto(_ context:[String:Any]) async throws -> [String:Any] {
        _ = try validate(context);try requireRunning();try requireNoTemplatePreview()
        guard sceneMode == "ar",let reconstruction else { throw RelightError(code:"LIVE_CAPTURE_UNAVAILABLE",message:"当前场景无法使用实时拍照。") }
        let epoch=versions.processingEpoch
        let photo=try await reconstruction.capturePhoto()
        do { try ensureEpoch(epoch) } catch { try? FileManager.default.removeItem(at:photo.url);throw error }
        return ["uri":photo.url.absoluteString,"effectApplied":photo.effectApplied]
    }
    func getLiveCameraPose(_ context:[String:Any]) async throws -> [String:Any] {
        _ = try validate(context);try requireRunning()
        guard sceneMode == "ar" else {throw RelightError(code:"LIVE_PLAN_UNAVAILABLE",message:"只有实时相机能保存空间方案。")}
        return try await coordinator.cameraPose(epoch:versions.processingEpoch)
    }
    func switchCamera(_ context:[String:Any],front:Bool,draftSeq:UInt64) async throws -> [String:Any] {
        let command=try validate(context);try requireRunning();try requireNoTemplatePreview()
        guard isProductAR else {throw RelightError(code:"CAMERA_SWITCH_UNAVAILABLE",message:"只有实时布光工作台支持翻转摄像头。")}
        guard !front || (ARFaceTrackingConfiguration.isSupported && ARFaceTrackingConfiguration.supportsWorldTracking) else {
            throw RelightError(code:"FRONT_CAMERA_UNAVAILABLE",message:"这台设备不支持前置相机的空间追踪。")
        }
        if front == frontFacing {return currentState()}
        guard versions.requestDraft(draftSeq) else {throw RelightError(code:"STALE_OPERATION",message:"灯光设置已变化，请重试。")}
        await acquireMutation();defer{releaseMutation()}
        try versions.validate(command);try requireRunning()
        let previousLights=publishedLights, previousFacing=frontFacing, previousDepth=usesSceneDepth
        versions.invalidate();let epoch=versions.processingEpoch
        metricIntervals.removeAll();lastMetricTime=0;metricMinimumTimestamp=ProcessInfo.processInfo.systemUptime
        geometryStatus="stale";geometryMessage=nil;status=SessionStatus(epoch:epoch)
        if let r=reconstruction {await r.change(pipeline:r.pipeline,model:depthModel,timing:r.timing,epoch:epoch,running:false)}
        do {
            try await coordinator.run(epoch:epoch,lights:[],sceneDepth:false,model:depthModel,freePlacement:true,frontFacing:front)
            try ensureEpoch(epoch)
            frontFacing=front;usesSceneDepth=false;publishedLights=[]
            versions.applyDraft(draftSeq)
            if let r=reconstruction {await r.change(pipeline:r.pipeline,model:depthModel,timing:r.timing,epoch:epoch,running:true)}
            renderer.resume()
            event(source:"command",requestId:command.requestId,documentChanged:true)
            return currentState()
        }catch {
            try? await coordinator.run(epoch:epoch,lights:previousLights,sceneDepth:previousDepth,model:depthModel,freePlacement:true,frontFacing:previousFacing)
            if let r=reconstruction {await r.change(pipeline:r.pipeline,model:depthModel,timing:r.timing,epoch:epoch,running:true)}
            renderer.resume()
            throw error
        }
    }
    func applyPortablePlan(_ context:[String:Any],draftSeq:UInt64,lights:[[String:Any]],ambientExposure:Double) async throws -> [String:Any] {
        let command=try validate(context)
        let ambient=try SceneAppearance.ambient(ambientExposure)
        guard sceneMode == "ar" else {throw RelightError(code:"LIVE_PLAN_UNAVAILABLE",message:"这个方案只能用于实时相机。")}
        try LightDraft.validateBridgeFields(lights)
        let drafts=try JSONDecoder().decode([LightDraft].self,from:JSONSerialization.data(withJSONObject:lights))
        try LightDraft.validateCollection(drafts,space:"arWorld")
        guard versions.requestDraft(draftSeq) else {return ["status":"superseded","state":currentState()]}
        await acquireMutation();defer{releaseMutation()}
        try versions.validate(command);try requireRunning()
        guard draftSeq == versions.latestDraftSeq else {return ["status":"superseded","state":currentState()]}
        var next:[LightState]=[]
        for draft in drafts {
            guard let position=draft.pose.positionM else {throw RelightError(code:"INVALID_LIGHTS",message:"方案缺少空间灯位。")}
            var light=LightState(basePosition:SIMD3(position.x,position.y,position.z))
            light.lightId=draft.lightId;light.height=0;light.space=draft.space
            light.kind=draft.kind;light.enabled=draft.enabled;light.orientationQuat=draft.pose.orientationQuat
            light.areaWidth=draft.areaWidth;light.areaHeight=draft.areaHeight;light.softness=draft.softness;light.coneAngleDeg=draft.coneAngleDeg
            light.colorMode=draft.colorMode;light.colorTemperatureK=draft.colorTemperatureK
            let rgb=draft.linearRGB;light.color=SIMD3(rgb[0],rgb[1],rgb[2]);light.intensity=draft.intensityScale
            next.append(light)
        }
        let epoch=versions.processingEpoch
        try await coordinator.applyLights(next,epoch:epoch,ambientExposure:ambient.map(Float.init));try ensureEpoch(epoch)
        publishedLights=exchange.read().lights
        if let ambient{committedAmbientExposure=ambient;previewAmbientExposure=ambient}
        versions.applyDraft(draftSeq)
        event("onLightChanged",source:"command",requestId:command.requestId,documentChanged:true)
        return ["status":"applied","state":currentState()]
    }
    func startRelitVideo(_ context:[String:Any]) throws -> [String:Any] {
        _ = try validate(context);try requireRunning();try requireNoTemplatePreview()
        guard sceneMode == "ar",let reconstruction else { throw RelightError(code:"LIVE_CAPTURE_UNAVAILABLE",message:"当前场景无法使用实时录像。") }
        try reconstruction.startVideo()
        return ["recording":true]
    }
    func stopRelitVideo(_ context:[String:Any]) async throws -> [String:Any] {
        _ = try validate(context);try requireRunning()
        guard sceneMode == "ar",let reconstruction else { throw RelightError(code:"LIVE_CAPTURE_UNAVAILABLE",message:"当前场景无法停止录像。") }
        let url=try await reconstruction.stopVideo()
        return ["uri":url.absoluteString]
    }
    func captureSnapshot(_ context: [String: Any], expectedDraftSeq: UInt64, expectedStateRevision: UInt64) async throws -> [String: Any] {
        let command = try validate(context)
        await acquireMutation(); defer { releaseMutation() }
        try versions.validate(command); try requireRunning()
        try requireNoTemplatePreview()
        guard expectedDraftSeq == versions.appliedDraftSeq, expectedDraftSeq == versions.latestDraftSeq,
              expectedStateRevision == versions.stateRevision else {
            throw RelightError(code: "STALE_CAPTURE", message: "Scene state or draft changed. Read the latest state before saving.")
        }
        let epoch = versions.processingEpoch, revision = versions.stateRevision
        let frame = exchange.read().frame
        let map: ARWorldMap?
        if sceneMode == "ar" { map = try await coordinator.captureMap(epoch: epoch); try ensureEpoch(epoch) }
        else { map = nil }
        guard revision == versions.stateRevision else { throw RelightError(code:"STALE_CAPTURE",message:"Lights changed while capturing the scene.") }
        let current = exchange.read().lights
        let published = publishedLights.map { $0.snapshot(lightId:$0.lightId) }
        if current.map({ $0.snapshot(lightId:$0.lightId) }) != published {
            publishedLights=current;event("onLightChanged",source:"anchor",documentChanged:true)
            throw RelightError(code:"STALE_CAPTURE",message:"Native anchors changed during capture. Read the latest state before saving.")
        }
        let permit = ArchiveCommitPermit(); activeCapturePermit = permit
        defer { permit.invalidate(); activeCapturePermit = nil }
        let snapshot = try await store.save(map: map, lights: publishedLights, frame: frame, sourceAssetId: sourceAssetId,
            appliedDraftSeq: versions.appliedDraftSeq, stateRevision: revision, ambientExposure: committedAmbientExposure, permit: permit)
        try ensureEpoch(epoch)
        return snapshot.dictionary
    }
    func suspendScene(_ context: [String: Any]) async throws -> [String: Any] {
        let command = try validate(context)
        await acquireMutation(); defer { releaseMutation() }
        try versions.validate(command)
        if lifecycle == "suspended" { return currentState() }
        try requireRunning()
        versions.invalidate(); let epoch = versions.processingEpoch
        metricIntervals.removeAll(); lastMetricTime = 0; metricMinimumTimestamp=ProcessInfo.processInfo.systemUptime
        lifecycle = "suspended"; geometryStatus = isReconstruct || sceneMode == "image" || status.calibrationSelected ? "stale" : "waitingCalibration"
        exchange.update { $0.epoch = epoch; $0.frame = nil; $0.depth = nil; $0.lightingEnabled = false }
        renderer.suspend()
        if let r = reconstruction { await r.change(pipeline:r.pipeline,model:depthModel,timing:r.timing,epoch:epoch,running:false) }
        engine.suspend(epoch:epoch)
        if sceneMode == "ar" { try await coordinator.pause(epoch: epoch); try ensureEpoch(epoch) }
        await engine.drain(); try ensureEpoch(epoch)
        status.canSave = false; status.tracking = "unavailable"
        event(source: "command", requestId: command.requestId)
        return currentState()
    }
    func resumeScene(_ context: [String: Any]) async throws -> [String: Any] {
        let command = try validate(context)
        await acquireMutation(); defer { releaseMutation() }
        try versions.validate(command)
        if lifecycle == "running" { return currentState() }
        guard lifecycle == "suspended" else { throw RelightError(code: "INVALID_LIFECYCLE", message: "Only a suspended scene can be resumed.") }
        let epoch = versions.processingEpoch
        if sceneMode == "ar" { try await coordinator.resume(epoch: epoch, sceneDepth: usesSceneDepth, model: depthModel); try ensureEpoch(epoch) }
        else { updateImageFrame(epoch: epoch); exchange.update { $0.lightingEnabled = true } }
        metricIntervals.removeAll(); lastMetricTime = 0; metricMinimumTimestamp=ProcessInfo.processInfo.systemUptime
        lifecycle = "running"; status.tracking = "initializing"
        if let r = reconstruction { await r.change(pipeline:r.pipeline,model:depthModel,timing:r.timing,epoch:epoch,running:true) }
        else { engine.resume(epoch:epoch) }
        renderer.resume()
        if sceneMode == "image" { submitImageIfNeeded() }
        event(source: "command", requestId: command.requestId)
        return currentState()
    }
    func close(abandonDestroyedJavaScriptRuntime: Bool = false) async {
        if abandonDestroyedJavaScriptRuntime { reconstruction?.bridge.abandonDestroyedJavaScriptRuntime(); engine.close(abandonDestroyedJavaScriptRuntime: true) }
        benchmarkRun?.cancel()
        if closeFinished { return }
        if closing { await withCheckedContinuation { closeWaiters.append($0) }; return }
        activeCapturePermit?.invalidate()
        closing = true; versions.close(); lifecycle = "closed"; previewReady = false; status.canSave = false; publishedLights = []
        freshnessTimer?.invalidate(); freshnessTimer = nil
        if let thermalObserver { NotificationCenter.default.removeObserver(thermalObserver) }; thermalObserver = nil
        // Invalidate synchronously, before waiting on any outstanding command or Core ML call.
        exchange.update { $0.epoch = versions.processingEpoch; $0.depth = nil; $0.frame = nil; $0.lightingEnabled = false }
        engine.close(); renderer.suspend(); onPreviewReady = nil
        event()
        await acquireMutation()
        await coordinator?.close(epoch: versions.processingEpoch)
        await reconstruction?.close(abandon:abandonDestroyedJavaScriptRuntime)
        await engine.drain(); renderer.close(); attachedView = nil; restore = nil; imageFrame = nil; sourceImage = nil
        releaseMutation(); closeFinished = true
        let waiting = closeWaiters; closeWaiters.removeAll(); waiting.forEach { $0.resume() }
    }

    private func modelChanged(_ value: DA3ModelStatus, selection: DepthModelSelection.Token) {
        guard !isReconstruct, !versions.closed, selection.model == depthModel, selection.generation == modelGeneration, selection.sceneDepth == usesSceneDepth else { return }
        switch value {
        case .loading: modelState = "loading"; modelMessage = nil
        case .ready: modelState = "ready"; modelMessage = nil
        case .failed(let text): modelState = "failed"; modelMessage = text
        }
        if value == .ready, sceneMode == "image" { submitImageIfNeeded() }
        event()
        if case .failed(let text) = value { emitError(RelightError(code: "MODEL_FAILED", message: text)) }
    }
    private func sessionChanged(_ newStatus: SessionStatus) {
        guard versions.accepts(newStatus.epoch), lifecycle == "running", newStatus != status, newStatus.depthRevision == exchange.read().depthRevision else { return }
        let lostCalibration = newStatus.calibrationLocked && status.calibrationSelected && !newStatus.calibrationSelected
        status = newStatus
        if !isReconstruct, !usesSceneDepth, !status.calibrationLocked, status.candidateCount == 0, status.tracking == "normal", geometryStatus != "valid" {
            geometryMessage = depthModel.usesAffineDisparity ? "等待可见、投影足够且有远近跨度的 36 厘米平面，请斜拍并缓慢移动。" : "等待完整可见的 36 厘米平面，请缓慢移动设备。"
        }
        if lostCalibration { geometryStatus = "waitingCalibration"; geometryMessage = nil; engine.setConsumerRevision(exchange.read().depthRevision) }
        if status.tracking != "normal", geometryStatus == "valid" { geometryStatus = "stale" }
        event()
    }
    private func sessionMessage(epoch: UInt64, text: String) {
        guard versions.accepts(epoch) else { return }; message = text; event()
    }
    private func anchorChanged(epoch: UInt64, light: LightState) {
        guard versions.accepts(epoch), lifecycle == "running", publishedLights.contains(where: { $0.lightId == light.lightId }) else { return }
        // Publish one main-actor snapshot together with its version. A delayed anchor
        // callback reads the newest committed native light instead of reviving old values.
        let latest = exchange.read().lights
        guard latest.map({$0.snapshot(lightId:$0.lightId)}) != publishedLights.map({$0.snapshot(lightId:$0.lightId)}) else { return }
        publishedLights = latest
        event("onLightChanged", source: "anchor", documentChanged: true)
    }
    private func sessionError(epoch: UInt64, error: RelightError) {
        guard versions.accepts(epoch) else { return }
        message = error.message; status.canSave = false; geometryStatus = isReconstruct || status.calibrationSelected ? "stale" : "waitingCalibration"
        engine.setConsumerRevision(exchange.read().depthRevision)
        if !error.recoverable { lifecycle = "failed"; engine.suspend(epoch: epoch); renderer.suspend() }
        event(); emitError(error)
    }
    private func acceptGeometryEvent(revision: UInt64, frameID: UInt64) -> Bool {
        if revision != geometryEventRevision { geometryEventRevision = revision; geometryEventFrame = 0 }
        guard frameID >= geometryEventFrame else { return false }
        geometryEventFrame = frameID; return true
    }
    private func geometryReady(epoch: UInt64, revision: UInt64, frameID: UInt64, continuity: UInt64) {
        guard versions.accepts(epoch), lifecycle == "running", exchange.read().depthRevision == revision else { return }
        guard sceneMode == "image" || exchange.read().calibrationContinuity == continuity,
              acceptGeometryEvent(revision: revision, frameID: frameID) else { return }
        depthDiagnostics.ready(at: ProcessInfo.processInfo.systemUptime,
                               regionID: exchange.read().selectedCalibration?.anchorID, generation: modelGeneration)
        if sceneMode == "image",let snapshot=exchange.read().depth,let key=imageCacheKeys[depthModel] {imageDepthCache.insert(snapshot,for:key)}
        if geometryStatus != "valid" || geometryMessage != nil {
            geometryStatus = "valid"; geometryMessage = nil; event("onGeometryState")
        }
    }
    private func geometryFailed(epoch: UInt64, revision: UInt64, frameID: UInt64, continuity: UInt64, error: Error) {
        guard versions.accepts(epoch), lifecycle == "running", exchange.read().depthRevision == revision else { return }
        guard sceneMode == "image" || exchange.read().calibrationContinuity == continuity,
              acceptGeometryEvent(revision: revision, frameID: frameID) else { return }
        if sceneMode == "ar" { depthDiagnostics.lost(at: ProcessInfo.processInfo.systemUptime, generation: modelGeneration) }
        let status = sceneMode == "image" ? "failed" : "stale"
        let guidance = sceneMode == "ar" ? (error as? GeometryError)?.guidance(manualLocked: exchange.read().calibrationLocked, sensorDepth: usesSceneDepth) ?? error.localizedDescription : error.localizedDescription
        if geometryStatus != status || geometryMessage != guidance {
            geometryStatus = status; geometryMessage = guidance; event("onGeometryState")
        }
    }
    private func updateImageFrame(epoch: UInt64) {
        guard let image=sourceImage else { return }
        let width=CVPixelBufferGetWidth(image),height=CVPixelBufferGetHeight(image)
        let size=CGSize(width:width,height:height)
        let display=ImageGeometry.displayTransform(imageSize:size,viewport:viewport)
        let geometry=FrameGeometry(id:1,timestamp:ProcessInfo.processInfo.systemUptime,epoch:epoch,imageWidth:width,imageHeight:height,
            intrinsics:matrix_identity_float3x3,cameraToWorld:matrix_identity_float4x4)
        var frame=FramePacket(geometry:geometry,image:image,displayTransform:display,
            projection:ImageGeometry.projection(imageSize:size,imageToDisplay:display),trackingNormal:true,calibration:nil)
        frame.imageMode=true
        if let key = imageCacheKeys[depthModel] {
            let content = key.sourceIdentity.split(separator: "|").last.map(String.init) ?? key.sourceIdentity
            frame.reconstructImageKey = content + "|" + key.modelFingerprint + "|reconstruct-v2-surface-v1"
        }
        imageFrame=frame
        exchange.update { $0.frame=frame;$0.epoch=epoch;$0.imageMode=true }
    }
    private func submitImageIfNeeded() {
        guard !isReconstruct, sceneMode == "image", lifecycle == "running", modelState == "ready", let frame=imageFrame else { return }
        if let key=imageCacheKeys[depthModel],let cached=imageDepthCache.value(for:key) {
            exchange.update { $0.depth=ImageGeometry.rebased(cached,source:frame.geometry) }
            if geometryStatus != "valid" { geometryStatus="valid";geometryMessage=nil;event("onGeometryState") }
        } else if exchange.read().depth == nil { engine.submit(frame) }
    }
    private func imagePoint(_ point: CGPoint, allowOutside: Bool = false) throws -> CGPoint {
        guard let frame=imageFrame else { throw RelightError(code:"SOURCE_UNAVAILABLE",message:"The image has not loaded.") }
        let uv=point.applying(frame.displayTransform.inverted())
        guard uv.x.isFinite,uv.y.isFinite,allowOutside || ((0...1).contains(uv.x) && (0...1).contains(uv.y)) else {
            throw RelightError(code:"OUTSIDE_IMAGE",message:"Tap inside the photo rather than its borders.")
        }
        return uv
    }
    private var thermalDescription: String {
        switch ProcessInfo.processInfo.thermalState {
        case .nominal:return "nominal"
        case .fair:return "fair"
        case .serious:return "serious"
        case .critical:return "critical"
        @unknown default:return "unknown"
        }
    }
    private func metricsChanged(_ metric: RendererMetrics) {
        guard !versions.closed,lifecycle == "running",metric.timestamp>=metricMinimumTimestamp else { return }
        if !metric.skipped, metric.displayIntervalMilliseconds>0 { metricIntervals.append(metric.displayIntervalMilliseconds) }
        if metricIntervals.count>120 { metricIntervals.removeFirst(metricIntervals.count-120) }
        guard metric.timestamp-lastMetricTime>=1 else { return };lastMetricTime=metric.timestamp
        versions.commit(documentChanged:false)
        let mean=metricIntervals.isEmpty ? 0 : metricIntervals.reduce(0,+)/Double(metricIntervals.count)
        var value:[String:Any]=["sessionId":sessionId,"sceneEpoch":versions.sceneEpoch,"eventSeq":versions.eventSeq,
            "stateRevision":versions.stateRevision,"appliedDraftSeq":versions.appliedDraftSeq,"fps":mean>0 ? 1000/mean : 0,
            "gpuMilliseconds":metric.gpuMilliseconds,"coverage":metric.coverage,
            "inferenceMilliseconds":engine.lastSuccessfulInferenceMilliseconds ?? 0,
            "inferenceBackend": usesSceneDepth ? "ARKit sceneDepth" : depthModel.backend,
            "thermalState":thermalDescription]
        value["successfulPredictionCount"] = engine.successfulPredictionCount
        if let age = metric.depthAgeMilliseconds {
            value["depthAgeMilliseconds"] = age
            value["depthFreshness"] = DepthTiming.freshness(age: age / 1000, thermalState: ProcessInfo.processInfo.thermalState)
        }
        if let valueMs = depthDiagnostics.firstReadyMilliseconds { value["firstDepthReadyMilliseconds"] = valueMs }
        if let valueMs = depthDiagnostics.lastSwitchMilliseconds { value["lastRegionSwitchMilliseconds"] = valueMs }
        if !metricIntervals.isEmpty {let sorted=metricIntervals.sorted();value["p95FrameMilliseconds"]=sorted[Int(Double(sorted.count-1)*0.95)]}
        eventSink("onMetrics",value)
    }
    private func refreshFreshness() {
        if isReconstruct { return }
        if sceneMode == "image" { submitImageIfNeeded(); return }
        guard lifecycle == "running", geometryStatus == "valid" else { return }
        let state = exchange.read()
        let age = ProcessInfo.processInfo.systemUptime - (state.depth?.source.timestamp ?? 0)
        if state.depth == nil || DepthTiming.freshness(age: age, thermalState: ProcessInfo.processInfo.thermalState) == 0 {
            depthDiagnostics.lost(at: ProcessInfo.processInfo.systemUptime, generation: modelGeneration)
            geometryStatus = "stale"; event("onGeometryState")
        }
    }
}
