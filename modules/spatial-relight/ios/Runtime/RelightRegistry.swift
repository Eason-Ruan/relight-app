import Foundation
import ARKit
import Metal

/// One registry per Expo module host. Nothing here is process-global or bridges native handles.
@MainActor
final class RelightRegistry {
    private let resourceBundle: Bundle
    private let eventSink: RelightRuntime.EventSink
    private let store: SceneStore
    private let imageDepthCache=ImageDepthCache()
    private var runtimes: [String: RelightRuntime] = [:]
    private var nextEpoch: UInt64 = 0
    private var opening = false
    private var hostClosed = false
    /// Only metadata and tiny native probes are cached; no weights, models,
    /// cameras, textures or queues are retained by this capability report.
    private lazy var reconstructAvailability = RelightRuntime.combinations(resourceBundle:resourceBundle)

    private lazy var productAvailability = ReconstructCapabilityProbe.inspectProduct(resourceRoot:resourceBundle.resourceURL,native:reconstructAvailability.native)

    init(resourceBundle: Bundle, eventSink: @escaping RelightRuntime.EventSink) {
        self.resourceBundle = resourceBundle; self.eventSink = eventSink; self.store = SceneStore()
    }
    var capabilities: [String: Any] {
        ["apiVersion":2,"supportedModes":["ar","image"],"arSupported": RelightRuntime.arSupported, "supportsSceneDepth": RelightRuntime.supportsSceneDepth, "supportsFrontCamera": ARFaceTrackingConfiguration.isSupported && ARFaceTrackingConfiguration.supportsWorldTracking, "imageSupported": true, "maxLights": 8,
         "supportedSpaces": ["arWorld","imageUV"], "supportedColorModes": ["rgb","temperature"], "orientationSupported": true, "supportedLightKinds": ["point","area","spot"], "temperatureRangeK":[2700,8000],
         "parameterRanges":["intensityScale":[0,4],"areaSizeM":[0.05,2],"areaSizeImage":[0.02,1],"softness":[0,1],"coneAngleDeg":[5,120],"heightM":[0,10]],
         "reconstructCombinations": reconstructAvailability.combinations, "reconstructSupport":reconstructAvailability.dictionary,
         "productReconstructCombinations":productAvailability.combinations,"productReconstructSupport":ReconstructCapabilityProbe.productDictionary(productAvailability),
         "models": reconstructAvailability.models.map(\.rawValue), "renderModes": ["camera", "relight", "depth", "normals"],
         "computePolicy": "DA V2/DA3: cpuAndNeuralEngine; DepthART: TypeGPU/WebGPU"]
    }
    func getCapabilities() -> [String: Any] { capabilities }
    func openScene(_ options: [String: Any]) async throws -> [String: Any] {
        guard !hostClosed else { throw RelightError(code: "HOST_CLOSED", message: "The native module host has closed.") }
        guard !opening else { throw RelightError(code: "OPEN_IN_PROGRESS", message: "A scene is already being opened.") }
        guard let project = options["projectId"] as? String, !project.isEmpty,
              let mode = options["mode"] as? String else {
            throw RelightError(code: "INVALID_SCENE", message: "projectId and mode are required.")
        }
        guard ["ar","image"].contains(mode) else {
            throw RelightError(code:"UNSUPPORTED_MODE",message:"Supported scene modes are ar and image.")
        }
        let sourceAssetId = options["sourceAssetId"] as? String
        var sourceUri = options["sourceUri"] as? String
        if mode == "image" {
            guard options["mapId"] == nil else { throw RelightError(code:"UNSUPPORTED_MODE",message:"Image scenes do not accept an AR mapId.") }
            guard let sourceAssetId,!sourceAssetId.isEmpty else {
                throw RelightError(code:"INVALID_SOURCE",message:"Image scenes require a sourceAssetId.")
            }
            sourceUri=try ImageSceneSource.resolveAssetURI(sourceAssetId,explicitURI:sourceUri)
        } else if sourceAssetId != nil || sourceUri != nil {
            throw RelightError(code:"INVALID_SOURCE",message:"AR scenes do not accept an image source.")
        }
        let productReconstruct = options["depthProfile"] as? String == "productReconstruct"
        let reconstruct = productReconstruct || (mode == "ar" && options["depthProfile"] as? String == "computeReconstruct")
        let depthARTDemo = mode == "ar" && options["depthProfile"] as? String == "depthartDemo"
        let requestedPair: [String: String]?
        if productReconstruct {
            guard options["depthModel"] == nil || options["depthModel"] as? String == "daV2Small" else {
                throw RelightError(code:"UNSUPPORTED_DEPTH_MODEL",message:"Product reconstruction uses DA V2 Small.")
            }
            guard let nativePair = productAvailability.combinations.first else {
                let reason = productAvailability.rejected.first
                throw RelightError(code:reason?["code"] ?? "RECONSTRUCT_UNAVAILABLE",
                    message:reason?["message"] ?? "Native V2 reconstruction is unavailable.")
            }
            requestedPair = nativePair
        } else if reconstruct, RelightRuntime.arSupported, !ReconstructBenchmark.enabled {
            let requestedModel = options["depthModel"] as? String
            requestedPair = reconstructAvailability.combinations.first { requestedModel == nil || $0["model"] == requestedModel }
            guard requestedPair != nil else {
                let reason = reconstructAvailability.rejected.first { requestedModel == nil || $0["model"] == requestedModel }
                throw RelightError(code: reason?["code"] ?? "UNSUPPORTED_PIPELINE",
                                  message: reason?["message"] ?? "当前设备或安装包没有可用的计算管线。")
            }
        } else { requestedPair = nil }
        let depthModel: DepthModelKind
        if let supplied = options["depthModel"] {
            guard let value = supplied as? String, let parsed = DepthModelKind(rawValue: value) else {
                throw RelightError(code: "UNSUPPORTED_DEPTH_MODEL", message: "Unknown depthModel.")
            }
            depthModel = parsed
        } else if let value = requestedPair?["model"], let selected = DepthModelKind(rawValue: value) {
            depthModel = selected
        } else { depthModel = (depthARTDemo || reconstruct) ? .depthartSmall : .defaultModel }
        guard !depthModel.isDepthART || mode == "ar" else {
            throw RelightError(code: "UNSUPPORTED_DEPTH_MODEL", message: "DepthART is available for AR scenes.")
        }
        opening = true; defer { opening = false }
        let image: ImageSceneSource?
        if mode == "image", let sourceUri { image = try await Task.detached { try ImageSceneSource.load(sourceUri) }.value }
        else { image = nil }
        let restored: LoadedScene?
        if let mapId = options["mapId"] as? String {
            let loaded=try await store.load(mapId:mapId)
            guard loaded.map != nil else {throw RelightError(code:"INVALID_SCENE",message:"An image archive cannot be restored as an AR map.")}
            restored=loaded
        }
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
            resourceBundle: resourceBundle, store: store, restored: restored, mode: mode, sourceAssetId: sourceAssetId, image: image?.image, imageIdentity: image?.identity, imageDepthCache:imageDepthCache, depthModel: depthModel, deviceDefault: !productReconstruct && options["depthModel"] == nil, depthARTDemo: depthARTDemo, reconstruct: reconstruct, productReconstruct: productReconstruct, eventSink: eventSink)
        if reconstruct {
            runtime.availableReconstructCombinations = productReconstruct ? productAvailability.combinations : reconstructAvailability.combinations
            runtime.rejectedReconstructCombinations = productReconstruct ? productAvailability.rejected : reconstructAvailability.rejected
            if let pipeline = requestedPair?["pipeline"], let driver = runtime.reconstruction {
                driver.selectInitial(pipeline: pipeline, model: depthModel)
            }
        }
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
    /// Drain-only completion path remains available after RuntimeVersions.close.
    /// The broker still requires the exact leased work ID and can deliver no stale depth.
    func completeDepthARTWork(_ context: [String: Any], id: String, data: Data, milliseconds: Double, error: String?) throws {
        let command = try CommandContext(context)
        guard let runtime = runtimes[command.sessionId] else { return }
        try runtime.completeDepthARTWork(context, id: id, data: data, milliseconds: milliseconds, error: error)
    }
    func reconstructBroker(_ id: String) -> ReconstructBridge? { runtimes[id]?.reconstruction?.bridge }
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
    func closeAll(abandonDestroyedJavaScriptRuntime: Bool = false) async {
        hostClosed = true
        let all = Array(runtimes.values)
        for runtime in all { await runtime.close(abandonDestroyedJavaScriptRuntime: abandonDestroyedJavaScriptRuntime) }
        runtimes.removeAll(); imageDepthCache.removeAll()
    }
}
