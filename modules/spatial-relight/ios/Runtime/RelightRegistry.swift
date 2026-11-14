import Foundation

/// One registry per Expo module host. Nothing here is process-global or bridges native handles.
@MainActor
final class RelightRegistry {
    private let resourceBundle: Bundle
    private let eventSink: RelightRuntime.EventSink
    private let store: SceneStore
    private var runtimes: [String: RelightRuntime] = [:]
    private var nextEpoch: UInt64 = 0
    private var opening = false
    private var hostClosed = false

    init(resourceBundle: Bundle, eventSink: @escaping RelightRuntime.EventSink) {
        self.resourceBundle = resourceBundle; self.eventSink = eventSink; self.store = SceneStore()
    }
    var capabilities: [String: Any] {
        ["arSupported": RelightRuntime.arSupported, "imageSupported": false, "maxLights": 1,
         "supportedSpaces": ["arWorld"], "supportedColorModes": ["rgb"], "orientationSupported": false,
         "models": DepthModelKind.allCases.map(\.rawValue), "renderModes": ["camera", "relight", "depth", "normals"],
         "computePolicy": "cpuAndNeuralEngine"]
    }
    func getCapabilities() -> [String: Any] { capabilities }
    func openScene(_ options: [String: Any]) async throws -> [String: Any] {
        guard !hostClosed else { throw RelightError(code: "HOST_CLOSED", message: "The native module host has closed.") }
        guard !opening else { throw RelightError(code: "OPEN_IN_PROGRESS", message: "A scene is already being opened.") }
        guard let project = options["projectId"] as? String, !project.isEmpty,
              let mode = options["mode"] as? String else {
            throw RelightError(code: "INVALID_SCENE", message: "projectId and mode are required.")
        }
        guard mode == "ar", options["sourceAssetId"] == nil else {
            throw RelightError(code: "UNSUPPORTED_MODE", message: "This version supports live AR camera scenes only.")
        }
        let depthModel: DepthModelKind
        if let supplied = options["depthModel"] {
            guard let value = supplied as? String, let parsed = DepthModelKind(rawValue: value) else {
                throw RelightError(code: "UNSUPPORTED_DEPTH_MODEL", message: "depthModel must be daV2Small or da3.")
            }
            depthModel = parsed
        } else { depthModel = .defaultModel }
        opening = true; defer { opening = false }
        let restored: LoadedScene?
        if let mapId = options["mapId"] as? String { restored = try await store.load(mapId: mapId) }
        else { restored = nil }
        guard !hostClosed else { throw RelightError(code: "HOST_CLOSED", message: "The native module host has closed.") }
        // A host may retain a runtime while its view detaches, but runs only one AR scene.
        let previous = Array(runtimes.values)
        for runtime in previous { await runtime.close() }
        runtimes.removeAll()
        guard !hostClosed else { throw RelightError(code: "HOST_CLOSED", message: "The native module host has closed.") }
        nextEpoch += 1
        let id = UUID().uuidString.lowercased()
        let runtime = try RelightRuntime(sessionId: id, sceneEpoch: nextEpoch, projectId: project,
            resourceBundle: resourceBundle, store: store, restored: restored, depthModel: depthModel, eventSink: eventSink)
        runtimes[id] = runtime
        return runtime.currentState()
    }
    func runtime(for context: [String: Any]) throws -> RelightRuntime {
        let command = try CommandContext(context)
        guard let runtime = runtimes[command.sessionId] else {
            throw RelightError(code: "SESSION_NOT_FOUND", message: "This native session no longer exists.")
        }
        try runtime.versions.validate(command)
        return runtime
    }
    func runtime(sessionId: String) throws -> RelightRuntime {
        guard let runtime = runtimes[sessionId], !runtime.versions.closed else {
            throw RelightError(code: "SESSION_NOT_FOUND", message: "This native session no longer exists.")
        }
        return runtime
    }
    func closeScene(_ sessionId: String) async {
        guard let runtime = runtimes[sessionId] else { return }
        await runtime.close()
        if runtimes[sessionId] === runtime { runtimes.removeValue(forKey: sessionId) }
    }
    func archiveFiles(mapId: String) async throws -> [String: Any] { try await store.archiveFiles(mapId: mapId) }
    func lastDemoSnapshot() async throws -> [String: Any]? { try await store.latestSnapshot()?.dictionary }
    func getLastDemoSnapshot() async throws -> [String: Any]? { try await lastDemoSnapshot() }
    func suspendAll() async {
        for runtime in Array(runtimes.values) where runtime.currentState()["lifecycle"] as? String == "running" {
            let context = runtime.currentContext()
            do { _ = try await runtime.suspendScene(context) }
            catch { runtime.emitError(error, context: context) }
        }
    }
    func closeAll() async {
        hostClosed = true
        let all = Array(runtimes.values)
        for runtime in all { await runtime.close() }
        runtimes.removeAll()
    }
}
