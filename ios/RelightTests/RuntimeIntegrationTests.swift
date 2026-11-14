import XCTest
import MetalKit
@testable internal import SpatialRelight

/// Host tests use the installed Pod resource bundle, real Metal pipeline creation and
/// real dual-model loading. They do not synthesize production camera frames or AR tracking.
@MainActor
final class RuntimeIntegrationTests: XCTestCase {
    func testArchiveFileDescriptorsHashOnlyNativeOwnedFiles() async throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: root) }
        let archives = ImmutableSceneArchives(root: root)
        let mapId = UUID().uuidString.lowercased()
        let light = LightSnapshot(lightId: "lamp", pose: LightPose(positionM: PositionM(x: 1,y: 2,z: 3),
            orientationQuat: [0,0,0,1]), colorInputRGB: [1,1,1], intensityScale: 1,
            colorLinearRGB: [1,1,1], basePositionM: PositionM(x: 1,y: 1,z: 3), heightM: 1)
        let snapshot = CapturedSnapshot(mapId: mapId, lights: [light], appliedDraftSeq: 1, stateRevision: 1,
            createdAt: "2026-11-04T00:00:00Z", referenceImageUri: nil,
            mapAssetRefs: MapAssetRefs(worldMapAssetId: "relight-map://\(mapId)/world-map", mapPreviewAssetId: nil))
        try await archives.save(SceneArchive(version: 1, snapshot: snapshot, worldMap: Data([1,2,3]),
            light: ArchivedLight(nativeId: UUID(),snapshot: light), referenceJPEG: nil))
        let store = SceneStore(root: root)
        let info = try await store.archiveFiles(mapId: mapId)
        let world = try XCTUnwrap(info["worldMap"] as? [String: Any])
        XCTAssertEqual(world["byteSize"] as? Int, 3)
        XCTAssertEqual((world["sha256"] as? String)?.count, 64)
        XCTAssertNil(info["preview"])
        await expectError("INVALID_MAP_ID") { _ = try await store.archiveFiles(mapId: "../outside") }
        try Data([9]).write(to: root.appendingPathComponent(mapId).appendingPathComponent("world-map.archive"))
        await expectError("CORRUPT_MAP") { _ = try await store.archiveFiles(mapId: mapId) }
    }
    private func resources() throws -> Bundle {
        let candidates = [Bundle.main, Bundle(for: RelightRuntime.self), Bundle(for: Self.self)] + Bundle.allFrameworks
        for container in candidates {
            if let url = container.url(forResource: "SpatialRelightResources", withExtension: "bundle"),
               let bundle = Bundle(url: url) { return bundle }
        }
        throw RelightError(code: "TEST_RESOURCE_MISSING", message: "The app host has not installed SpatialRelightResources.bundle.", recoverable: false)
    }
    private func expectError(_ code: String, operation: () async throws -> Void) async {
        do { try await operation(); XCTFail("Expected \(code)") }
        catch { XCTAssertEqual((error as? RelightError)?.code, code, error.localizedDescription) }
    }
    private func draft(orientation: [Double] = [0,0,0,1], color: [Double] = [1,1,1]) -> [String: Any] {
        ["lightId": "lamp-1", "space": "arWorld", "pose": ["positionM": ["x": 0, "y": 0.6, "z": 0],
            "orientationQuat": orientation], "colorMode": "rgb", "colorInputRGB": color, "intensityScale": 1]
    }

    func testInstalledBundleInitializesMetalLoadsDefaultV2AndReadiesPreviewWithoutCamera() async throws {
        let bundle = try resources()
        XCTAssertEqual(try RelightResources.shaderLibraryURL(in: bundle).pathExtension, "metallib")
        XCTAssertTrue(["mlmodelc", "mlpackage"].contains(try RelightResources.modelURL(in: bundle, model: .da3).pathExtension))
        XCTAssertTrue(["mlmodelc", "mlpackage"].contains(try RelightResources.modelURL(in: bundle, model: .daV2Small).pathExtension))
        let registry = RelightRegistry(resourceBundle: bundle, eventSink: { _, _ in })
        XCTAssertEqual(registry.capabilities["models"] as? [String], ["daV2Small", "da3"])
        let state = try await registry.openScene(["projectId": "integration-resources", "mode": "ar"])
        XCTAssertEqual(state["depthModel"] as? String, "daV2Small")
        let runtime = try registry.runtime(sessionId: XCTUnwrap(state["sessionId"] as? String))
        let view = MTKView(frame: CGRect(x: 0, y: 0, width: 320, height: 480))
        try runtime.attach(view)
        let ready = try await runtime.setViewport(size: view.bounds.size, orientation: .portrait)
        XCTAssertEqual(ready["previewReady"] as? Bool, true)
        XCTAssertEqual(ready["lifecycle"] as? String, "created")
        XCTAssertGreaterThan(try XCTUnwrap(ready["viewportRevision"] as? UInt64), 0)
        let deadline = Date().addingTimeInterval(60)
        while runtime.currentState()["modelState"] as? String == "loading", Date() < deadline {
            try await Task.sleep(nanoseconds: 50_000_000)
        }
        let final = runtime.currentState()
        XCTAssertEqual(final["modelState"] as? String, "ready", final["modelMessage"] as? String ?? "Depth model load timed out")
        XCTAssertEqual(final["tracking"] as? String, "initializing")
        runtime.detach(view)
        XCTAssertEqual(runtime.currentState()["previewReady"] as? Bool, false)
        await registry.closeAll()
        XCTAssertEqual(runtime.currentState()["lifecycle"] as? String, "closed")
    }

    func testExplicitDA3RapidSwitchCloseAndReopenRestoreNativeDefault() async throws {
        var states: [[String: Any]] = []
        let registry = RelightRegistry(resourceBundle: try resources(), eventSink: { _, value in states.append(value) })
        let opened = try await registry.openScene(["projectId": "switch-models", "mode": "ar", "depthModel": "da3"])
        XCTAssertEqual(opened["depthModel"] as? String, "da3")
        let runtime = try registry.runtime(sessionId: XCTUnwrap(opened["sessionId"] as? String))
        let view = MTKView(frame: CGRect(x: 0,y: 0,width: 320,height: 480))
        try runtime.attach(view)
        _ = try await runtime.setViewport(size: view.bounds.size, orientation: .portrait)
        try runtime.setRenderMode("normals")
        let context = runtime.currentContext(), viewport = runtime.currentState()["viewportRevision"] as? UInt64
        _ = try runtime.setDepthModel(context, model: "daV2Small")
        _ = try runtime.setDepthModel(context, model: "da3")
        let selected = try runtime.setDepthModel(context, model: "daV2Small")
        XCTAssertEqual(selected["depthModel"] as? String, "daV2Small")
        XCTAssertEqual(selected["modelState"] as? String, "loading")
        XCTAssertEqual(selected["sessionId"] as? String, opened["sessionId"] as? String)
        XCTAssertEqual(selected["viewportRevision"] as? UInt64, viewport)
        XCTAssertTrue(selected["previewReady"] as? Bool == true)
        let deadline = Date().addingTimeInterval(60)
        while runtime.currentState()["modelState"] as? String == "loading", Date() < deadline {
            try await Task.sleep(nanoseconds: 50_000_000)
        }
        XCTAssertEqual(runtime.currentState()["depthModel"] as? String, "daV2Small")
        XCTAssertEqual(runtime.currentState()["modelState"] as? String, "ready", runtime.currentState()["modelMessage"] as? String ?? "Timed out")
        XCTAssertFalse(states.contains { $0["modelState"] as? String == "failed" })
        _ = try runtime.setDepthModel(context, model: "da3")
        await registry.closeScene(try XCTUnwrap(opened["sessionId"] as? String))
        let closedEvents = states.count
        try await Task.sleep(nanoseconds: 100_000_000)
        XCTAssertEqual(states.count, closedEvents, "Late model callbacks must not publish after close")
        XCTAssertThrowsError(try runtime.setDepthModel(context, model: "daV2Small"))
        let next = try await registry.openScene(["projectId": "fresh-default", "mode": "ar"])
        XCTAssertEqual(next["depthModel"] as? String, "daV2Small")
        await registry.closeAll()
    }

    func testUnknownDepthModelsAndStaleSwitchContextAreExplicitErrors() async throws {
        let registry = RelightRegistry(resourceBundle: try resources(), eventSink: { _, _ in })
        await expectError("UNSUPPORTED_DEPTH_MODEL") {
            _ = try await registry.openScene(["projectId": "invalid", "mode": "ar", "depthModel": "unknown"])
        }
        await expectError("UNSUPPORTED_DEPTH_MODEL") {
            _ = try await registry.openScene(["projectId": "invalid", "mode": "ar", "depthModel": NSNull()])
        }
        let opened = try await registry.openScene(["projectId": "valid", "mode": "ar"])
        let runtime = try registry.runtime(sessionId: XCTUnwrap(opened["sessionId"] as? String))
        await expectError("UNSUPPORTED_DEPTH_MODEL") { _ = try runtime.setDepthModel(runtime.currentContext(), model: "unknown") }
        var stale = runtime.currentContext(); stale["sceneEpoch"] = 0
        await expectError("STALE_SESSION") { _ = try runtime.setDepthModel(stale, model: "da3") }
        XCTAssertEqual(runtime.currentState()["depthModel"] as? String, "daV2Small")
        await registry.closeAll()
    }

    func testRegistryReplacementClosesPriorRuntimeAndCloseIsIdempotent() async throws {
        let registry = RelightRegistry(resourceBundle: try resources(), eventSink: { _, _ in })
        let first = try await registry.openScene(["projectId": "integration-a", "mode": "ar"])
        let id = try XCTUnwrap(first["sessionId"] as? String)
        let old = try registry.runtime(sessionId: id)
        let second = try await registry.openScene(["projectId": "integration-b", "mode": "ar"])
        XCTAssertEqual(old.currentState()["lifecycle"] as? String, "closed")
        XCTAssertNotEqual(id, second["sessionId"] as? String)
        XCTAssertGreaterThan(try XCTUnwrap(second["sceneEpoch"] as? UInt64), try XCTUnwrap(first["sceneEpoch"] as? UInt64))
        XCTAssertThrowsError(try registry.runtime(sessionId: id))
        await registry.closeScene(id)
        await registry.suspendAll() // Created resources have no camera session to suspend.
        let nextId = try XCTUnwrap(second["sessionId"] as? String)
        await registry.closeScene(nextId); await registry.closeScene(nextId)
        await registry.closeAll()
    }

    func testClosedHostRejectsOpenWhileAFreshHostCanOpen() async throws {
        let bundle = try resources()
        let registry = RelightRegistry(resourceBundle: bundle, eventSink: { _, _ in })
        let state = try await registry.openScene(["projectId": "integration-host-close", "mode": "ar"])
        let id = try XCTUnwrap(state["sessionId"] as? String)
        await registry.closeAll()
        await registry.closeAll()
        XCTAssertThrowsError(try registry.runtime(sessionId: id))
        await expectError("HOST_CLOSED") {
            _ = try await registry.openScene(["projectId": "must-not-revive", "mode": "ar"])
        }
        // A new Expo host owns a new registry; shutdown is scoped to the former host.
        let fresh = RelightRegistry(resourceBundle: bundle, eventSink: { _, _ in })
        let next = try await fresh.openScene(["projectId": "integration-fresh-host", "mode": "ar"])
        XCTAssertEqual(next["lifecycle"] as? String, "created")
        await fresh.closeAll()
    }

    func testHostShutdownDuringReplacementCannotLeaveAResurrectedRuntime() async throws {
        let oldRuntimeClosing = expectation(description: "Replacement started closing the old native runtime")
        var observedClose = false
        let registry = RelightRegistry(resourceBundle: try resources(), eventSink: { _, state in
            if state["lifecycle"] as? String == "closed", !observedClose {
                observedClose = true; oldRuntimeClosing.fulfill()
            }
        })
        _ = try await registry.openScene(["projectId": "integration-before-shutdown", "mode": "ar"])
        // Closing the real renderer/model is an await point in replacement. This races
        // shutdown with real resource draining and never manufactures camera frames.
        let opening = Task { @MainActor in
            try await registry.openScene(["projectId": "integration-pending-shutdown", "mode": "ar"])
        }
        await fulfillment(of: [oldRuntimeClosing], timeout: 10)
        await registry.closeAll()
        do {
            let result = try await opening.value
            // If replacement won the race, shutdown must have closed that new scene too.
            let id = try XCTUnwrap(result["sessionId"] as? String)
            XCTAssertThrowsError(try registry.runtime(sessionId: id))
        } catch {
            XCTAssertEqual((error as? RelightError)?.code, "HOST_CLOSED")
        }
        await expectError("HOST_CLOSED") {
            _ = try await registry.openScene(["projectId": "must-stay-closed", "mode": "ar"])
        }
    }

    func testStaleViewCannotDetachNewPreviewOwner() async throws {
        let registry = RelightRegistry(resourceBundle: try resources(), eventSink: { _, _ in })
        let scene = try await registry.openScene(["projectId": "integration-view", "mode": "ar"])
        let runtime = try registry.runtime(sessionId: XCTUnwrap(scene["sessionId"] as? String))
        let first = MTKView(frame: CGRect(x: 0, y: 0, width: 320, height: 480))
        let second = MTKView(frame: first.frame)
        try runtime.attach(first); _ = try await runtime.setViewport(size: first.bounds.size, orientation: .portrait)
        try runtime.attach(second); _ = try await runtime.setViewport(size: second.bounds.size, orientation: .portrait)
        let revision = runtime.currentState()["viewportRevision"] as? UInt64
        runtime.detach(first)
        await expectError("STALE_VIEWPORT") {
            _ = try await runtime.setViewport(size: first.bounds.size, orientation: .landscapeLeft, owner: first)
        }
        XCTAssertEqual(runtime.currentState()["viewportRevision"] as? UInt64, revision)
        XCTAssertEqual(runtime.currentState()["previewReady"] as? Bool, true)
        XCTAssertNil(first.delegate)
        XCTAssertNotNil(second.delegate)
        await registry.closeAll()
    }

    func testUnsupportedImageMultipleLightsOrientationAndColorAreExplicitErrors() async throws {
        let registry = RelightRegistry(resourceBundle: try resources(), eventSink: { _, _ in })
        await expectError("UNSUPPORTED_MODE") {
            _ = try await registry.openScene(["projectId": "unsupported", "mode": "image", "sourceAssetId": "photo"])
        }
        let scene = try await registry.openScene(["projectId": "integration-contract", "mode": "ar"])
        let runtime = try registry.runtime(sessionId: XCTUnwrap(scene["sessionId"] as? String))
        let context = runtime.currentContext()
        await expectError("MAX_LIGHTS_EXCEEDED") { _ = try await runtime.applyDraft(context, draftSeq: 1, lights: [self.draft(), self.draft()]) }
        await expectError("UNSUPPORTED_ORIENTATION") { _ = try await runtime.applyDraft(context, draftSeq: 1, lights: [self.draft(orientation: [0,1,0,0])]) }
        await expectError("INVALID_LIGHT") { _ = try await runtime.applyDraft(context, draftSeq: 1, lights: [self.draft(color: [2,1,1])]) }
        var temperature = self.draft()
        temperature["colorMode"] = "temperature"
        temperature.removeValue(forKey: "colorInputRGB")
        temperature["colorTemperatureK"] = 6500
        await expectError("UNSUPPORTED_LIGHT") { _ = try await runtime.applyDraft(context, draftSeq: 1, lights: [temperature]) }
        await registry.closeAll()
    }

    #if targetEnvironment(simulator)
    func testSimulatorRejectsARStartAndNeverReportsSyntheticTrackingOrSaveReadiness() async throws {
        let registry = RelightRegistry(resourceBundle: try resources(), eventSink: { _, _ in })
        XCTAssertEqual(registry.capabilities["arSupported"] as? Bool, false)
        let scene = try await registry.openScene(["projectId": "integration-simulator", "mode": "ar"])
        let runtime = try registry.runtime(sessionId: XCTUnwrap(scene["sessionId"] as? String))
        await expectError("AR_UNSUPPORTED") { _ = try await runtime.startScene(runtime.currentContext()) }
        XCTAssertEqual(runtime.currentState()["lifecycle"] as? String, "failed")
        XCTAssertEqual(runtime.currentState()["canSave"] as? Bool, false)
        XCTAssertEqual(runtime.currentState()["geometryStatus"] as? String, "waitingCalibration")
        XCTAssertNotEqual(runtime.currentState()["tracking"] as? String, "normal")
        await registry.closeAll()
    }
    #endif
}
