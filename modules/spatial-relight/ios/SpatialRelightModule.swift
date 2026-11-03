import ExpoModulesCore
import Foundation

public final class SpatialRelightModule: Module {
    @MainActor private var registry: RelightRegistry?

    @MainActor private func host() throws -> RelightRegistry {
        if let registry { return registry }
        let owner = Bundle(for: SpatialRelightModule.self)
        let candidates = [owner, Bundle.main]
        guard let url = candidates.compactMap({ $0.url(forResource: "SpatialRelightResources", withExtension: "bundle") }).first,
              let resources = Bundle(url: url) else {
            throw RelightError(code: "RESOURCES_MISSING", message: "SpatialRelightResources.bundle was not packaged.", recoverable: false)
        }
        let registry = RelightRegistry(resourceBundle: resources) { [weak self] name, body in
            self?.sendEvent(name, body)
        }
        self.registry = registry
        return registry
    }

    private func perform(_ promise: Promise, _ operation: @escaping @MainActor () async throws -> Any?) {
        Task { @MainActor in
            do { promise.resolve(try await operation()) }
            catch let error as RelightError { promise.reject(error.code, error.message) }
            catch { promise.reject("NATIVE_ERROR", error.localizedDescription) }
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
        Events("onStateChanged", "onLightChanged", "onGeometryState", "onError")

        AsyncFunction("getCapabilities") { (promise: Promise) in
            self.perform(promise) { try self.host().getCapabilities() }
        }
        AsyncFunction("openScene") { (options: [String: Any], promise: Promise) in
            self.perform(promise) { try await self.host().openScene(options) }
        }
        AsyncFunction("startScene") { (context: [String: Any], promise: Promise) in
            self.perform(promise) { try await self.host().runtime(for: context).startScene(context) }
        }
        AsyncFunction("getState") { (context: [String: Any], promise: Promise) in
            self.perform(promise) { try self.host().runtime(for: context).getState(context) }
        }
        AsyncFunction("applyDraft") { (context: [String: Any], sequence: Double, lights: [[String: Any]], promise: Promise) in
            self.perform(promise) {
                try await self.host().runtime(for: context).applyDraft(context, draftSeq: Self.sequence(sequence), lights: lights)
            }
        }
        AsyncFunction("selectCalibration") { (context: [String: Any], point: [String: Any], revision: Double, promise: Promise) in
            self.perform(promise) {
                try await self.host().runtime(for: context).selectCalibration(context, point: point, viewportRevision: Self.sequence(revision))
            }
        }
        AsyncFunction("placeOrMoveLight") { (context: [String: Any], lightId: String, point: [String: Any], revision: Double, promise: Promise) in
            self.perform(promise) {
                try await self.host().runtime(for: context).placeOrMoveLight(context, lightId: lightId, point: point, viewportRevision: Self.sequence(revision))
            }
        }
        AsyncFunction("captureSnapshot") { (context: [String: Any], sequence: Double, revision: Double, promise: Promise) in
            self.perform(promise) {
                try await self.host().runtime(for: context).captureSnapshot(context, expectedDraftSeq: Self.sequence(sequence), expectedStateRevision: Self.sequence(revision))
            }
        }
        AsyncFunction("suspendScene") { (context: [String: Any], promise: Promise) in
            self.perform(promise) { try await self.host().runtime(for: context).suspendScene(context) }
        }
        AsyncFunction("resumeScene") { (context: [String: Any], promise: Promise) in
            self.perform(promise) { try await self.host().runtime(for: context).resumeScene(context) }
        }
        AsyncFunction("closeScene") { (sessionId: String, promise: Promise) in
            self.perform(promise) { await self.registry?.closeScene(sessionId); return nil }
        }
        AsyncFunction("getLastDemoSnapshot") { (promise: Promise) in
            self.perform(promise) { try await self.host().getLastDemoSnapshot() }
        }
        OnAppEntersBackground {
            Task { @MainActor in await self.registry?.suspendAll() }
        }
        OnAppContextDestroys {
            Task { @MainActor in await self.registry?.closeAll(); self.registry = nil }
        }
        View(SpatialRelightView.self) {
            Events("onPreviewReady", "onViewError")
            Prop("sessionId") { (view: SpatialRelightView, id: String) in
                MainActor.assumeIsolated {
                    do { try view.bind(self.host().runtime(sessionId: id)) }
                    catch { view.report(error) }
                }
            }
            Prop("renderMode") { (view: SpatialRelightView, mode: String) in
                MainActor.assumeIsolated { view.setRenderMode(mode) }
            }
            Prop("interactionMode") { (view: SpatialRelightView, mode: String) in
                MainActor.assumeIsolated { view.interactionMode = mode }
            }
        }
    }
}
