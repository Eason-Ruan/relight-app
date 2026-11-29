import ExpoModulesCore
import Foundation

public final class SpatialRelightModule: Module {
    @MainActor private var registry: RelightRegistry?
    @MainActor private var hostDestroyed = false
    @MainActor private var depthARTValidation: DepthARTValidation?

    @MainActor private func host() throws -> RelightRegistry {
        guard !hostDestroyed else { throw RelightError(code: "HOST_CLOSED", message: "The Expo host has been destroyed.", recoverable: false) }
        if let registry { return registry }
        let resources = try resourceBundle()
        let registry = RelightRegistry(resourceBundle: resources) { [weak self] name, body in
            guard let self, !self.hostDestroyed else { return }
            self.sendEvent(name, body)
        }
        self.registry = registry
        return registry
    }

    @MainActor private func resourceBundle() throws -> Bundle {
        let owner = Bundle(for: SpatialRelightModule.self)
        let candidates = [owner, Bundle.main]
        guard let url = candidates.compactMap({ $0.url(forResource: "SpatialRelightResources", withExtension: "bundle") }).first,
              let resources = Bundle(url: url) else {
            throw RelightError(code: "RESOURCES_MISSING", message: "SpatialRelightResources.bundle was not packaged.", recoverable: false)
        }
        return resources
    }

    private func perform(_ promise: Promise, context: [String: Any]? = nil, allowDuringHostClose: Bool = false, _ operation: @escaping @MainActor () async throws -> Any?) {
        Task { @MainActor in
            do {
                guard !hostDestroyed || allowDuringHostClose else { throw RelightError(code: "HOST_CLOSED", message: "The Expo host has been destroyed.", recoverable: false) }
                promise.resolve(try await operation())
            } catch {
                let native = error as? RelightError ?? RelightError(code: "NATIVE_ERROR", message: error.localizedDescription)
                var payload = native.dictionary
                for key in ["sessionId", "sceneEpoch", "requestId"] { payload[key] = context?[key] }
                if !hostDestroyed {
                    if let context, let registry = self.registry, let runtime = try? registry.runtime(for: context) { runtime.emitError(native,context:context) }
                    else { self.sendEvent("onError", payload) }
                }
                promise.reject(native.code, native.message)
            }
        }
    }

    private static func sequence(_ value: Double) throws -> UInt64 {
        guard value.isFinite, value >= 0, value <= 9_007_199_254_740_991, value.rounded() == value else {
            throw RelightError(code: "INVALID_SEQUENCE", message: "Versions must be nonnegative safe integers.")
        }
        return UInt64(value)
    }

    public func definition() -> ModuleDefinition {
        Name("SpatialRelight")
        Events("onStateChanged", "onLightChanged", "onGeometryState", "onError", "onMetrics")

        AsyncFunction("getCapabilities") { (promise: Promise) in
            self.perform(promise) { try self.host().getCapabilities() }
        }
        AsyncFunction("exportPhoto") { (options: [String: Any], promise: Promise) in
            self.perform(promise) {
                let request = try PhotoExport.Request(options)
                let resources = try self.resourceBundle()
                // Model loading, decoding, tiling and encoding never occupy the UI actor.
                return try await Task.detached(priority: .userInitiated) {
                    try await PhotoExport(resourceBundle: resources).run(request)
                }.value
            }
        }
        AsyncFunction("shareExport") { (uri: String, promise: Promise) in
            self.perform(promise) { try await PhotoExportSharing.share(uri: uri) }
        }
        AsyncFunction("openScene") { (options: [String: Any], promise: Promise) in
            self.perform(promise) { try await self.host().openScene(options) }
        }
        AsyncFunction("startScene") { (context: [String: Any], promise: Promise) in
            self.perform(promise, context: context) { try await self.host().runtime(for: context).startScene(context) }
        }
        AsyncFunction("getState") { (context: [String: Any], promise: Promise) in
            self.perform(promise, context: context) { try self.host().runtime(for: context).getState(context) }
        }
        Function("reconstructBenchmarkEnabled") { ReconstructBenchmark.enabled }
        AsyncFunction("beginReconstructBenchmark") { (promise: Promise) in
            self.perform(promise) {
                let registry = try self.host()
                let state = try await registry.openScene(["mode":"ar","projectId":"device-replay","depthProfile":"computeReconstruct"])
                let runtime = try registry.runtime(sessionId:state["sessionId"] as! String)
                try runtime.startBenchmark()
                return runtime.currentState()
            }
        }
        Function("depthARTValidationEnabled") { DepthARTValidation.enabled }
        AsyncFunction("beginDepthARTValidation") { (promise: Promise) in
            self.perform(promise) {
                if self.depthARTValidation == nil { self.depthARTValidation = try DepthARTValidation(resourceBundle: self.resourceBundle()) }
                return self.depthARTValidation?.state()
            }
        }
        AsyncFunction("takeDepthARTWork") { (context: [String: Any], promise: Promise) in
            self.perform(promise, context: context) {
                if context["sessionId"] as? String == DepthARTValidation.sessionID, let validation = self.depthARTValidation { return validation.take() }
                return try self.host().runtime(for: context).takeDepthARTWork(context)
            }
        }
        AsyncFunction("readDepthARTBundle") { (context: [String: Any], model: String, promise: Promise) in
            self.perform(promise, context: context) {
                if context["sessionId"] as? String == DepthARTValidation.sessionID, self.depthARTValidation != nil {
                    return ArrayBuffer.wrap(dataWithoutCopy: try DepthARTValidation.readBundle(model))
                }
                return ArrayBuffer.wrap(dataWithoutCopy: try await self.host().runtime(for: context).readDepthARTBundle(context, model: model))
            }
        }
        AsyncFunction("completeDepthARTWork") { (context: [String: Any], id: String, bytes: ArrayBuffer, milliseconds: Double, error: String?, promise: Promise) in
            self.perform(promise, context: context, allowDuringHostClose: true) {
                let data = bytes.withUnsafeBytes { Data($0) }
                if context["sessionId"] as? String == DepthARTValidation.sessionID, let validation = self.depthARTValidation {
                    try validation.complete(id: id, data: data, milliseconds: milliseconds, error: error)
                } else {
                    try self.registry?.completeDepthARTWork(context, id: id, data: data, milliseconds: milliseconds, error: error)
                }
                return nil
            }
        }
        AsyncFunction("setReconstruction") { (context: [String:Any], options: [String:Any], promise: Promise) in
            self.perform(promise, context: context) { try await self.host().runtime(for:context).setReconstruction(context,options:options) }
        }
        AsyncFunction("nextReconstructWork") { (context: [String:Any], promise: Promise) in
            self.perform(promise, allowDuringHostClose: true) {
                guard let id = context["sessionId"] as? String, let broker = self.registry?.reconstructBroker(id) else { return ["kind":"finished"] }
                return await broker.next()
            }
        }
        AsyncFunction("finishReconstructWork") { (context: [String:Any], id: String, receipt: [String:Any], promise: Promise) in
            self.perform(promise, allowDuringHostClose:true) {
                self.registry?.reconstructBroker(context["sessionId"] as? String ?? "")?.finish(id:id,receipt:receipt) ?? false
            }
        }
        AsyncFunction("reportReconstructTiming") { (context: [String:Any], id: String, info: [String:Any], promise: Promise) in
            self.perform(promise, allowDuringHostClose:true) {
                self.registry?.reconstructBroker(context["sessionId"] as? String ?? "")?.reportTiming(id:id,measurement:info) ?? false
            }
        }
        AsyncFunction("setDepthModel") { (context: [String: Any], model: String, promise: Promise) in
            self.perform(promise, context: context) { try await self.host().runtime(for: context).setDepthModel(context, model: model) }
        }
        AsyncFunction("useDeviceDepth") { (context: [String: Any], promise: Promise) in
            self.perform(promise, context: context) { try await self.host().runtime(for: context).useDeviceDepth(context) }
        }
        AsyncFunction("resumeAutomaticCalibration") { (context: [String: Any], promise: Promise) in
            self.perform(promise, context: context) { try await self.host().runtime(for: context).resumeAutomaticCalibration(context) }
        }
        AsyncFunction("setSceneAppearance") { (context: [String:Any], appearance: [String:Any], promise: Promise) in
            self.perform(promise, context:context) { try await self.host().runtime(for:context).setSceneAppearance(context,appearance:appearance) }
        }
        AsyncFunction("setTemplatePreview") { (context:[String:Any], preview:[String:Any], promise:Promise) in
            self.perform(promise,context:context) {try await self.host().runtime(for:context).setTemplatePreview(context,preview:preview)}
        }
        AsyncFunction("clearTemplatePreview") { (context:[String:Any], promise:Promise) in
            self.perform(promise,context:context) {try await self.host().runtime(for:context).clearTemplatePreview(context)}
        }
        AsyncFunction("setTemplateTool") { (context:[String:Any], tool:String, promise:Promise) in
            self.perform(promise,context:context) {try self.host().runtime(for:context).setTemplateTool(context,tool:tool)}
        }
        AsyncFunction("setTemplateCylinder") { (context:[String:Any], value:[String:Any]?, promise:Promise) in
            self.perform(promise,context:context) {try self.host().runtime(for:context).setTemplateCylinder(context,value:value)}
        }
        AsyncFunction("placeTemplateCylinder") { (context:[String:Any], point:[String:Any], revision:Double, promise:Promise) in
            self.perform(promise,context:context) {try await self.host().runtime(for:context).placeTemplateCylinder(context,point:point,viewportRevision:Self.sequence(revision))}
        }
        AsyncFunction("faceTemplateCylinderCamera") { (context:[String:Any], promise:Promise) in
            self.perform(promise,context:context) {try self.host().runtime(for:context).faceTemplateCylinderCamera(context)}
        }
        AsyncFunction("bringLightIntoView") { (context:[String:Any], id:String, promise:Promise) in
            self.perform(promise,context:context) {try await self.host().runtime(for:context).bringLightIntoView(context,lightId:id)}
        }
        AsyncFunction("applyDraft") { (context: [String: Any], sequence: Double, lights: [[String: Any]], ambientExposure: Double?, promise: Promise) in
            self.perform(promise, context: context) {
                try await self.host().runtime(for: context).applyDraft(context, draftSeq: Self.sequence(sequence), lights: lights, ambientExposure: ambientExposure)
            }
        }
        AsyncFunction("getLiveCameraPose") { (context:[String:Any],promise:Promise) in
            self.perform(promise,context:context) { try await self.host().runtime(for:context).getLiveCameraPose(context) }
        }
        AsyncFunction("switchCamera") { (context:[String:Any],front:Bool,sequence:Double,promise:Promise) in
            self.perform(promise,context:context) { try await self.host().runtime(for:context).switchCamera(context,front:front,draftSeq:Self.sequence(sequence)) }
        }
        AsyncFunction("applyPortablePlan") { (context:[String:Any],sequence:Double,lights:[[String:Any]],ambientExposure:Double,promise:Promise) in
            self.perform(promise,context:context) {
                try await self.host().runtime(for:context).applyPortablePlan(context,draftSeq:Self.sequence(sequence),lights:lights,ambientExposure:ambientExposure)
            }
        }
        AsyncFunction("selectCalibration") { (context: [String: Any], point: [String: Any], revision: Double, promise: Promise) in
            self.perform(promise, context: context) {
                try await self.host().runtime(for: context).selectCalibration(context, point: point, viewportRevision: Self.sequence(revision))
            }
        }
        AsyncFunction("placeOrMoveLight") { (context: [String: Any], lightId: String, point: [String: Any], revision: Double, promise: Promise) in
            self.perform(promise, context: context) {
                try await self.host().runtime(for: context).placeOrMoveLight(context, lightId: lightId, point: point, viewportRevision: Self.sequence(revision))
            }
        }
        AsyncFunction("flushGestures") { (context: [String:Any], promise: Promise) in
            self.perform(promise) { try await self.host().runtime(for:context).flushGestures(context) }
        }
        AsyncFunction("aimLight") { (context: [String: Any], lightId: String, point: [String: Any], revision: Double, promise: Promise) in
            self.perform(promise, context: context) {
                try await self.host().runtime(for: context).aimLight(context, lightId: lightId, point: point, viewportRevision: Self.sequence(revision))
            }
        }
        AsyncFunction("captureRelitPhoto") { (context:[String:Any],promise:Promise) in
            self.perform(promise,context:context) { try await self.host().runtime(for:context).captureRelitPhoto(context) }
        }
        AsyncFunction("startRelitVideo") { (context:[String:Any],promise:Promise) in
            self.perform(promise,context:context) { try self.host().runtime(for:context).startRelitVideo(context) }
        }
        AsyncFunction("stopRelitVideo") { (context:[String:Any],promise:Promise) in
            self.perform(promise,context:context) { try await self.host().runtime(for:context).stopRelitVideo(context) }
        }
        AsyncFunction("captureSnapshot") { (context: [String: Any], sequence: Double, revision: Double, promise: Promise) in
            self.perform(promise, context: context) {
                try await self.host().runtime(for: context).captureSnapshot(context, expectedDraftSeq: Self.sequence(sequence), expectedStateRevision: Self.sequence(revision))
            }
        }
        AsyncFunction("suspendScene") { (context: [String: Any], promise: Promise) in
            self.perform(promise, context: context) { try await self.host().runtime(for: context).suspendScene(context) }
        }
        AsyncFunction("resumeScene") { (context: [String: Any], promise: Promise) in
            self.perform(promise, context: context) { try await self.host().runtime(for: context).resumeScene(context) }
        }
        AsyncFunction("closeScene") { (sessionId: String, promise: Promise) in
            self.perform(promise) { await self.registry?.closeScene(sessionId); return nil }
        }
        AsyncFunction("getLastDemoSnapshot") { (promise: Promise) in
            self.perform(promise) { try await self.host().getLastDemoSnapshot() }
        }
        AsyncFunction("getArchiveFiles") { (mapId: String, promise: Promise) in
            self.perform(promise) { try await self.host().archiveFiles(mapId: mapId) }
        }
        OnAppEntersBackground {
            Task { @MainActor in await self.registry?.suspendAll() }
        }
        OnAppContextDestroys {
            Task { @MainActor in
                self.hostDestroyed = true
                self.depthARTValidation?.close()
                await self.registry?.closeAll(abandonDestroyedJavaScriptRuntime: true)
                self.registry = nil
            }
        }
        View(SpatialRelightView.self) {
            Events("onPreviewReady", "onViewError", "onSelectLight", "onAimComplete")
            Prop("sessionId") { (view: SpatialRelightView, id: String) in
                MainActor.assumeIsolated {
                    do { try view.bind(self.host().runtime(sessionId: id)) }
                    catch { view.report(error) }
                }
            }
            Prop("relightLook") { (view: SpatialRelightView, look: String?) in
                MainActor.assumeIsolated { view.setRelightLook(look ?? "classic") }
            }
            Prop("renderMode") { (view: SpatialRelightView, mode: String) in
                MainActor.assumeIsolated { view.setRenderMode(mode) }
            }
            Prop("activeLightId") { (view: SpatialRelightView, id: String?) in
                MainActor.assumeIsolated { view.setActiveLight(id) }
            }
            Prop("placementKind") { (view: SpatialRelightView, kind: String) in
                MainActor.assumeIsolated { view.placementKind = kind }
            }
            Prop("interactionMode") { (view: SpatialRelightView, mode: String) in
                MainActor.assumeIsolated { view.interactionMode = mode }
            }
        }
    }
}
