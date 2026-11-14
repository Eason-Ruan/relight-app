import ARKit
import AVFoundation
import Foundation
import MetalKit
import UIKit

/// A scene's native authority. No UIKit, ARKit or Metal object crosses this boundary.
@MainActor
final class RelightRuntime {
    typealias EventSink = (String, [String: Any]) -> Void
    let sessionId: String
    let projectId: String
    private(set) var versions: RuntimeVersions
    private let exchange = FrameExchange()
    private let profiler = PipelineProfiler()
    private let store: SceneStore
    private let eventSink: EventSink
    private var renderer: RelightRenderer!
    private var engine: DA3Engine!
    private var coordinator: SessionCoordinator!
    private var restore: LoadedScene?
    private weak var attachedView: MTKView?
    private var lifecycle = "created"
    private var previewReady = false
    private var depthModel: DepthModelKind
    private var modelGeneration: UInt64 = 0
    private var modelState = "loading"
    private var modelMessage: String?
    private var message: String?
    private var status = SessionStatus()
    private var geometryStatus = "waitingCalibration"
    private var geometryMessage: String?
    private var lightId: String?
    private var publishedLight: LightState?
    private var viewportRevision: UInt64 = 0
    private var viewport = CGSize.zero
    private var viewportOrientation: UIInterfaceOrientation = .unknown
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
         store: SceneStore, restored: LoadedScene?, depthModel: DepthModelKind = .defaultModel, eventSink: @escaping EventSink) throws {
        self.depthModel = depthModel
        self.sessionId = sessionId; self.projectId = projectId
        versions = RuntimeVersions(sessionId: sessionId, sceneEpoch: sceneEpoch)
        self.store = store; self.restore = restored; self.eventSink = eventSink
        if let restored { lightId = restored.lightId; publishedLight = restored.light; exchange.update { $0.light = restored.light } }
        let exchange = self.exchange, profiler = self.profiler
        renderer = try RelightRenderer(exchange: exchange, resourceBundle: resourceBundle, profiler: profiler,
            onMetrics: { _ in })
        engine = DA3Engine(model: depthModel, preprocessor: renderer, resourceBundle: resourceBundle, profiler: profiler,
            onRawDepth: { [weak self] frame, raw, version, milliseconds, revision in
                let state = exchange.read()
                guard state.epoch == frame.geometry.epoch, state.depthRevision == revision, state.lightingEnabled else { return }
                do {
                    let snapshot = try Geometry.makeSnapshot(frame: frame, raw: raw, modelVersion: version,
                        inferenceMilliseconds: milliseconds, profiler: profiler)
                    var accepted = false
                    exchange.update {
                        guard $0.epoch == snapshot.source.epoch, $0.depthRevision == revision, $0.lightingEnabled else { return }
                        $0.depth = snapshot; accepted = true
                    }
                    guard accepted else { return }
                    profiler.latency(.depthReadyAge, frame: frame.geometry)
                    Task { @MainActor [weak self] in self?.geometryReady(epoch: frame.geometry.epoch, revision: revision) }
                } catch {
                    Task { @MainActor [weak self] in
                        self?.geometryFailed(epoch: frame.geometry.epoch, revision: revision, error: error)
                    }
                }
            }, onStatus: { [weak self] token, status in Task { @MainActor [weak self] in self?.modelChanged(status, selection: token) } })
        let engine = self.engine
        coordinator = SessionCoordinator(exchange: exchange, profiler: profiler, onFrame: { engine?.submit($0) },
            onStatus: { [weak self] status in Task { @MainActor [weak self] in self?.sessionChanged(status) } },
            onMessage: { [weak self] epoch, text in Task { @MainActor [weak self] in self?.sessionMessage(epoch: epoch, text: text) } },
            onLight: { [weak self] epoch, light in Task { @MainActor [weak self] in self?.anchorChanged(epoch: epoch, light: light) } },
            onError: { [weak self] epoch, error in Task { @MainActor [weak self] in self?.sessionError(epoch: epoch, error: error) } })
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
    private func event(_ name: String = "onStateChanged", source: String = "system", requestId: String? = nil) {
        versions.commit()
        var value = currentState(); value["source"] = source
        if let requestId { value["requestId"] = requestId }
        eventSink(name, value)
    }
    func emitError(_ error: Error, context: [String: Any]? = nil) {
        let native = error as? RelightError ?? RelightError(code: "NATIVE_ERROR", message: error.localizedDescription)
        var payload = native.dictionary; payload["sessionId"] = sessionId; payload["sceneEpoch"] = versions.sceneEpoch
        if let request = context?["requestId"] as? String { payload["requestId"] = request }
        eventSink("onError", payload)
    }
    func currentContext() -> [String: Any] {
        ["sessionId": sessionId, "sceneEpoch": versions.sceneEpoch, "requestId": UUID().uuidString]
    }
    func currentState() -> [String: Any] {
        let lights = publishedLight.flatMap { light in lightId.map { light.snapshot(lightId: $0).dictionary } }.map { [$0] } ?? []
        var value: [String: Any] = ["sessionId": sessionId, "sceneEpoch": versions.sceneEpoch,
            "eventSeq": versions.eventSeq, "stateRevision": versions.stateRevision, "appliedDraftSeq": versions.appliedDraftSeq,
            "lifecycle": lifecycle, "previewReady": previewReady, "viewportRevision": viewportRevision,
            "depthModel": depthModel.rawValue, "modelState": modelState, "tracking": status.tracking, "mapping": status.mapping,
            "calibrationSelected": status.calibrationSelected, "geometryStatus": geometryStatus,
            "lights": lights, "canSave": lifecycle == "running" && status.canSave && publishedLight != nil && !closing]
        if let message { value["message"] = message }
        if let modelMessage { value["modelMessage"] = modelMessage }
        if let geometryMessage { value["geometryMessage"] = geometryMessage }
        return value
    }
    func getState(_ context: [String: Any]) throws -> [String: Any] { _ = try validate(context); return currentState() }

    func connectPlaneCoaching(_ overlay: ARCoachingOverlayView) {
        coordinator.connectCoaching(overlay)
    }

    func attach(_ view: MTKView) throws {
        guard !versions.closed else { throw RelightError(code: "SESSION_CLOSED", message: "This scene is closed.") }
        if attachedView === view { return }
        if let previous = attachedView { renderer.detach(view: previous) }
        attachedView = view; previewReady = false; viewport = .zero; viewportOrientation = .unknown
        renderer.attach(view: view)
        if lifecycle == "running" { renderer.resume() }
        event()
    }
    func detach(_ view: MTKView) {
        guard attachedView === view else { return }
        detach()
    }
    func detach() {
        guard let view = attachedView else { return }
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
            try await coordinator.setViewport(size, orientation: orientation); try ensureEpoch(epoch)
            if let owner, attachedView !== owner {
                throw RelightError(code: "STALE_VIEWPORT", message: "This view no longer owns the native preview.")
            }
            viewport = size; viewportOrientation = orientation; viewportRevision += 1
            previewReady = attachedView != nil
            event()
            if previewReady { onPreviewReady?(currentState()) }
        }
        return currentState()
    }
    func setRenderMode(_ mode: String) throws {
        guard !versions.closed else { throw RelightError(code: "SESSION_CLOSED", message: "This scene is closed.") }
        let selected: RenderMode
        switch mode {
        case "camera": selected = .camera
        case "relight": selected = .relight
        case "depth": selected = .depth
        case "normals": selected = .normals
        case "calibration": selected = .calibration
        default: throw RelightError(code: "UNSUPPORTED_RENDER_MODE", message: "Unknown render mode: \(mode)")
        }
        exchange.update { $0.mode = selected }
    }
    func setDepthModel(_ context: [String: Any], model value: String) throws -> [String: Any] {
        let command = try validate(context)
        guard let selected = DepthModelKind(rawValue: value) else {
            throw RelightError(code: "UNSUPPORTED_DEPTH_MODEL", message: "Unknown depth model: \(value)")
        }
        if selected == depthModel, modelState != "failed" { return currentState() }
        depthModel = selected; modelGeneration += 1
        modelState = "loading"; modelMessage = nil; geometryMessage = nil
        geometryStatus = status.calibrationSelected ? "stale" : "waitingCalibration"
        var revision: UInt64 = 0
        exchange.update { $0.depth = nil; $0.depthRevision += 1; revision = $0.depthRevision }
        engine.setModel(selected, generation: modelGeneration, consumerRevision: revision)
        event(source: "command", requestId: command.requestId)
        return currentState()
    }

    func startScene(_ context: [String: Any]) async throws -> [String: Any] {
        let command = try validate(context)
        await acquireMutation(); defer { releaseMutation() }
        try versions.validate(command)
        if lifecycle == "running" { return currentState() }
        guard lifecycle == "created" else { throw RelightError(code: "INVALID_LIFECYCLE", message: "Use resumeScene for a suspended scene.") }
        guard Self.arSupported else {
            lifecycle = "failed"; message = "AR world tracking requires a supported physical iPhone or iPad."
            event(source: "command", requestId: command.requestId)
            throw RelightError(code: "AR_UNSUPPORTED", message: message!, recoverable: false)
        }
        let epoch = versions.processingEpoch
        let authorized = await AVCaptureDevice.requestAccess(for: .video)
        try ensureEpoch(epoch)
        guard authorized else { throw RelightError(code: "CAMERA_PERMISSION_DENIED", message: "Allow camera access in Settings to start the AR scene.") }
        let saved = restore
        try await coordinator.run(epoch: epoch, map: saved?.map, light: saved?.light); try ensureEpoch(epoch)
        restore = nil; lifecycle = "running"; status = SessionStatus(epoch: epoch)
        if saved != nil { status.tracking = "relocalizing"; status.restoring = true }
        geometryStatus = "waitingCalibration"; renderer.resume(); engine.resume(epoch: epoch)
        event(source: saved == nil ? "command" : "restore", requestId: command.requestId)
        return currentState()
    }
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
        let point = try normalizedPoint(point, revision: viewportRevision), epoch = versions.processingEpoch
        try await coordinator.calibrate(at: point, epoch: epoch); try ensureEpoch(epoch)
        status.calibrationSelected = true; geometryStatus = "waitingCalibration"; geometryMessage = nil
        engine.setConsumerRevision(exchange.read().depthRevision)
        event("onGeometryState", source: source, requestId: command.requestId)
        return currentState()
    }
    func placeOrMoveLight(_ context: [String: Any], lightId proposedId: String, point: [String: Any],
                          viewportRevision: UInt64, source: String = "command") async throws -> [String: Any] {
        let command = try validate(context)
        await acquireMutation(); defer { releaseMutation() }
        try versions.validate(command); try requireRunning()
        guard !proposedId.isEmpty, proposedId.count <= 128 else { throw RelightError(code: "INVALID_LIGHT", message: "A stable lightId is required.") }
        guard lightId == nil || lightId == proposedId else { throw RelightError(code: "MAX_LIGHTS_EXCEEDED", message: "This version supports one point light per scene.") }
        let point = try normalizedPoint(point, revision: viewportRevision), epoch = versions.processingEpoch
        _ = try await coordinator.placeLight(at: point, epoch: epoch); try ensureEpoch(epoch)
        lightId = proposedId; publishedLight = exchange.read().light
        event("onLightChanged", source: source, requestId: command.requestId)
        return currentState()
    }
    func applyDraft(_ context: [String: Any], draftSeq: UInt64, lights: [[String: Any]]) async throws -> [String: Any] {
        let command = try validate(context)
        guard lights.count <= 1 else { throw RelightError(code: "MAX_LIGHTS_EXCEEDED", message: "This version supports one point light per scene.") }
        let drafts = try JSONDecoder().decode([LightDraft].self, from: JSONSerialization.data(withJSONObject: lights))
        for draft in drafts { try draft.validate() }
        guard versions.requestDraft(draftSeq) else { return ["status": "superseded", "state": currentState()] }
        await acquireMutation(); defer { releaseMutation() }
        try versions.validate(command); try requireRunning()
        guard draftSeq == versions.latestDraftSeq else { return ["status": "superseded", "state": currentState()] }
        var next: LightState?
        if let draft = drafts.first {
            guard draft.lightId == lightId, var light = exchange.read().light else {
                throw RelightError(code: "LIGHT_NOT_PLACED", message: "Place the light on a recognized plane before applying a world-space draft.")
            }
            let p = draft.pose.positionM, height = p.y-light.basePosition.y
            guard (0...10).contains(height) else { throw RelightError(code: "INVALID_HEIGHT", message: "The light emitter must be from 0 to 10 metres above its base.") }
            // Preserve base Y: the bridge position is always the emitter's world position.
            light.basePosition.x = p.x; light.basePosition.z = p.z; light.height = height
            let color = draft.colorInputRGB!
            light.color = SIMD3(color[0], color[1], color[2]); light.intensity = draft.intensityScale
            next = light
        }
        let epoch = versions.processingEpoch
        try await coordinator.applyLight(next, epoch: epoch); try ensureEpoch(epoch)
        publishedLight = exchange.read().light
        if next == nil { lightId = nil; status.canSave = false }
        versions.applyDraft(draftSeq)
        event("onLightChanged", source: "command", requestId: command.requestId)
        return ["status": "applied", "state": currentState()]
    }
    func captureSnapshot(_ context: [String: Any], expectedDraftSeq: UInt64, expectedStateRevision: UInt64) async throws -> [String: Any] {
        let command = try validate(context)
        await acquireMutation(); defer { releaseMutation() }
        try versions.validate(command); try requireRunning()
        guard expectedDraftSeq == versions.appliedDraftSeq, expectedDraftSeq == versions.latestDraftSeq,
              expectedStateRevision == versions.stateRevision else {
            throw RelightError(code: "STALE_CAPTURE", message: "Scene state or draft changed. Read the latest state before saving.")
        }
        guard let light = publishedLight, let lightId else { throw RelightError(code: "LIGHT_NOT_PLACED", message: "Place a light before saving.") }
        let epoch = versions.processingEpoch, revision = versions.stateRevision
        let frame = exchange.read().frame
        let map = try await coordinator.captureMap(epoch: epoch); try ensureEpoch(epoch)
        // Status/anchor events may have advanced while ARKit was producing the map.
        guard revision == versions.stateRevision else { throw RelightError(code: "STALE_CAPTURE", message: "The scene changed while ARKit captured the map. Try saving again.") }
        if let current = exchange.read().light,
           current.id != light.id || current.basePosition != light.basePosition || current.height != light.height ||
           current.color != light.color || current.intensity != light.intensity {
            publishedLight = current; event("onLightChanged", source: "anchor")
            throw RelightError(code: "STALE_CAPTURE", message: "The native anchor changed during capture. Read the latest state and try saving again.")
        }
        let permit = ArchiveCommitPermit(); activeCapturePermit = permit
        defer { permit.invalidate(); activeCapturePermit = nil }
        let snapshot = try await store.save(map: map, light: light, lightId: lightId, frame: frame,
            appliedDraftSeq: versions.appliedDraftSeq, stateRevision: revision, permit: permit)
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
        lifecycle = "suspended"; geometryStatus = status.calibrationSelected ? "stale" : "waitingCalibration"
        exchange.update { $0.epoch = epoch; $0.frame = nil; $0.depth = nil; $0.lightingEnabled = false }
        engine.suspend(epoch: epoch); renderer.suspend()
        try await coordinator.pause(epoch: epoch); try ensureEpoch(epoch)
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
        try await coordinator.resume(epoch: epoch); try ensureEpoch(epoch)
        lifecycle = "running"; status.tracking = "initializing"
        engine.resume(epoch: epoch); renderer.resume()
        event(source: "command", requestId: command.requestId)
        return currentState()
    }
    func close() async {
        if closeFinished { return }
        if closing { await withCheckedContinuation { closeWaiters.append($0) }; return }
        activeCapturePermit?.invalidate()
        closing = true; versions.close(); lifecycle = "closed"; previewReady = false; status.canSave = false; publishedLight = nil
        freshnessTimer?.invalidate(); freshnessTimer = nil
        if let thermalObserver { NotificationCenter.default.removeObserver(thermalObserver) }; thermalObserver = nil
        // Invalidate synchronously, before waiting on any outstanding command or Core ML call.
        exchange.update { $0.epoch = versions.processingEpoch; $0.depth = nil; $0.frame = nil; $0.lightingEnabled = false }
        engine.close(); renderer.suspend(); onPreviewReady = nil
        event()
        await acquireMutation()
        await coordinator.close(epoch: versions.processingEpoch)
        await engine.drain(); renderer.close(); attachedView = nil; restore = nil
        releaseMutation(); closeFinished = true
        let waiting = closeWaiters; closeWaiters.removeAll(); waiting.forEach { $0.resume() }
    }

    private func modelChanged(_ value: DA3ModelStatus, selection: DepthModelSelection.Token) {
        guard !versions.closed, selection.model == depthModel, selection.generation == modelGeneration else { return }
        switch value {
        case .loading: modelState = "loading"; modelMessage = nil
        case .ready: modelState = "ready"; modelMessage = nil
        case .failed(let text): modelState = "failed"; modelMessage = text
        }
        event()
        if case .failed(let text) = value { emitError(RelightError(code: "MODEL_FAILED", message: text)) }
    }
    private func sessionChanged(_ newStatus: SessionStatus) {
        guard versions.accepts(newStatus.epoch), lifecycle == "running", newStatus != status else { return }
        let lostCalibration = status.calibrationSelected && !newStatus.calibrationSelected
        status = newStatus
        if lostCalibration { geometryStatus = "waitingCalibration"; geometryMessage = nil; engine.setConsumerRevision(exchange.read().depthRevision) }
        if status.tracking != "normal", geometryStatus == "valid" { geometryStatus = "stale" }
        event()
    }
    private func sessionMessage(epoch: UInt64, text: String) {
        guard versions.accepts(epoch) else { return }; message = text; event()
    }
    private func anchorChanged(epoch: UInt64, light: LightState) {
        guard versions.accepts(epoch), lifecycle == "running", lightId != nil else { return }
        // Publish one main-actor snapshot together with its version. A delayed anchor
        // callback reads the newest committed native light instead of reviving old values.
        publishedLight = exchange.read().light
        event("onLightChanged", source: "anchor")
    }
    private func sessionError(epoch: UInt64, error: RelightError) {
        guard versions.accepts(epoch) else { return }
        message = error.message; status.canSave = false; geometryStatus = status.calibrationSelected ? "stale" : "waitingCalibration"
        engine.setConsumerRevision(exchange.read().depthRevision)
        if !error.recoverable { lifecycle = "failed"; engine.suspend(epoch: epoch); renderer.suspend() }
        event(); emitError(error)
    }
    private func geometryReady(epoch: UInt64, revision: UInt64) {
        guard versions.accepts(epoch), lifecycle == "running", exchange.read().depthRevision == revision else { return }
        if geometryStatus != "valid" || geometryMessage != nil {
            geometryStatus = "valid"; geometryMessage = nil; event("onGeometryState")
        }
    }
    private func geometryFailed(epoch: UInt64, revision: UInt64, error: Error) {
        guard versions.accepts(epoch), lifecycle == "running", exchange.read().depthRevision == revision else { return }
        let status = self.status.calibrationSelected ? "failed" : "waitingCalibration"
        if geometryStatus != status || geometryMessage != error.localizedDescription {
            geometryStatus = status; geometryMessage = error.localizedDescription; event("onGeometryState")
        }
    }
    private func refreshFreshness() {
        guard lifecycle == "running", geometryStatus == "valid" else { return }
        let state = exchange.read()
        if state.depth == nil || ProcessInfo.processInfo.systemUptime-(state.depth?.source.timestamp ?? 0) > 1 {
            geometryStatus = "stale"; event("onGeometryState")
        }
    }
}
