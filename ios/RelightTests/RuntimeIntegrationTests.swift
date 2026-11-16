import XCTest
import MetalKit
import ImageIO
@testable internal import SpatialRelight

/// Host tests use the installed Pod resource bundle, real Metal pipeline creation and
/// real dual-model loading. They do not synthesize production camera frames or AR tracking.
@MainActor
final class RuntimeIntegrationTests: XCTestCase {
    func testProductProfileSelectsFixedNativePipelineAndPreviewAppearanceIsTransient() async throws {
        let registry = RelightRegistry(resourceBundle:try resources(),eventSink:{ _,_ in })
        let opened = try await registry.openScene(["projectId":"product-native","mode":"ar","depthProfile":"productReconstruct"])
        let runtime = try registry.runtime(sessionId:XCTUnwrap(opened["sessionId"] as? String))
        XCTAssertEqual(opened["pipeline"] as? String,"coremlMetal")
        XCTAssertEqual(opened["depthModel"] as? String,"daV2Small")
        XCTAssertEqual(opened["depthSource"] as? String,"daV2Small")
        XCTAssertEqual(opened["timing"] as? String,"matched")
        let preview = try await runtime.setSceneAppearance(runtime.currentContext(),appearance:["ambientExposure":1.2,"showBulbs":true])
        XCTAssertEqual(preview["ambientExposure"] as? Double,1.2)
        XCTAssertEqual(preview["showBulbs"] as? Bool,true)
        XCTAssertEqual(preview["stateRevision"] as? UInt64,0)
        XCTAssertEqual(preview["appliedDraftSeq"] as? UInt64,0)
        await expectError("INVALID_PIPELINE") {
            _ = try await runtime.setReconstruction(runtime.currentContext(),options:["pipeline":"coremlMetal","model":"daV2Small","timing":"live"])
        }
        await expectError("UNSUPPORTED_DEPTH_MODEL") {
            _ = try await registry.openScene(["projectId":"invalid-product","mode":"ar","depthProfile":"productReconstruct","depthModel":"da3"])
        }
        await registry.closeAll()
    }

    func testImageAmbientDraftCapturePreservesCommittedValueAcrossPreviewAndLegacyDrafts() async throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at:root) }
        let store = SceneStore(root:root)
        var pixelBuffer: CVPixelBuffer?
        let attrs = [kCVPixelBufferMetalCompatibilityKey:true,kCVPixelBufferIOSurfacePropertiesKey:[:]] as CFDictionary
        XCTAssertEqual(CVPixelBufferCreate(kCFAllocatorDefault,8,8,kCVPixelFormatType_32BGRA,attrs,&pixelBuffer),kCVReturnSuccess)
        let runtime = try RelightRuntime(sessionId:"appearance-native",sceneEpoch:1,projectId:"appearance",resourceBundle:try resources(),
            store:store,restored:nil,mode:"image",sourceAssetId:"fixture",image:try XCTUnwrap(pixelBuffer),
            depthModel:.daV2Small,deviceDefault:false,reconstruct:true,productReconstruct:true,eventSink:{ _,_ in })
        let context = runtime.currentContext()
        _ = try await runtime.startScene(context)
        let before = runtime.currentState()
        _ = try await runtime.setSceneAppearance(context,appearance:["ambientExposure":0.8,"showBulbs":true])
        let applied = try await runtime.applyDraft(context,draftSeq:1,lights:[],ambientExposure:0.8)
        let state = try XCTUnwrap(applied["state"] as? [String:Any])
        XCTAssertEqual(state["stateRevision"] as? UInt64,(before["stateRevision"] as? UInt64 ?? 0)+1)
        _ = try await runtime.setSceneAppearance(context,appearance:["ambientExposure":1.1])
        _ = try await runtime.applyDraft(context,draftSeq:2,lights:[])
        let latest = runtime.currentState()
        let captured = try await runtime.captureSnapshot(context,expectedDraftSeq:2,expectedStateRevision:try XCTUnwrap(latest["stateRevision"] as? UInt64))
        XCTAssertEqual(captured["ambientExposure"] as? Double,0.8)
        XCTAssertNil(captured["showBulbs"])
        await expectError("INVALID_APPEARANCE") { _ = try await runtime.applyDraft(context,draftSeq:3,lights:[],ambientExposure:1.21) }
        let valid = try await runtime.applyDraft(context,draftSeq:3,lights:[],ambientExposure:0)
        XCTAssertEqual(valid["status"] as? String,"applied")
        await runtime.close()
    }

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

    func testLookSwitchIsTransientAndDoesNotMutateDocumentDepthOrSessionVersions() async throws {
        var events = 0
        let registry = RelightRegistry(resourceBundle: try resources(), eventSink: { _, _ in events += 1 })
        let opened = try await registry.openScene(["projectId": "transient-look", "mode": "ar"])
        let runtime = try registry.runtime(sessionId: XCTUnwrap(opened["sessionId"] as? String))
        let before = runtime.currentState(), epoch = runtime.versions.processingEpoch, eventCount = events
        for look in ["typegpu", "classic", "typegpu"] { try runtime.setRelightLook(look) }
        let after = runtime.currentState()
        for key in ["stateRevision", "appliedDraftSeq", "eventSeq", "sceneEpoch", "viewportRevision"] {
            XCTAssertEqual(after[key] as? UInt64, before[key] as? UInt64, key)
        }
        XCTAssertEqual(runtime.versions.processingEpoch, epoch, "Appearance cannot invalidate in-flight depth")
        XCTAssertEqual(events, eventCount, "Appearance does not publish a document mutation")
        XCTAssertNil(after["look"]); XCTAssertNil(after["relightLook"])
        XCTAssertThrowsError(try runtime.setRelightLook("unknown")) {
            XCTAssertEqual(($0 as? RelightError)?.code, "UNSUPPORTED_RELIGHT_LOOK")
        }
        await registry.closeAll()
        XCTAssertThrowsError(try runtime.setRelightLook("classic")) {
            XCTAssertEqual(($0 as? RelightError)?.code, "SESSION_CLOSED")
        }
        XCTAssertEqual(RenderState().look, .classic)
    }

    func testInstalledBundleInitializesMetalLoadsDefaultV2AndReadiesPreviewWithoutCamera() async throws {
        let bundle = try resources()
        XCTAssertEqual(try RelightResources.shaderLibraryURL(in: bundle).pathExtension, "metallib")
        XCTAssertTrue(["mlmodelc", "mlpackage"].contains(try RelightResources.modelURL(in: bundle, model: .da3).pathExtension))
        XCTAssertTrue(["mlmodelc", "mlpackage"].contains(try RelightResources.modelURL(in: bundle, model: .daV2Small).pathExtension))
        let registry = RelightRegistry(resourceBundle: bundle, eventSink: { _, _ in })
        XCTAssertEqual(Set(registry.capabilities["models"] as? [String] ?? []),
                       Set(["daV2Small", "da3", "depthartSmall", "depthartBase"]))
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
        _ = try await runtime.setDepthModel(context, model: "daV2Small")
        _ = try await runtime.setDepthModel(context, model: "da3")
        let selected = try await runtime.setDepthModel(context, model: "daV2Small")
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
        _ = try await runtime.setDepthModel(context, model: "da3")
        await registry.closeScene(try XCTUnwrap(opened["sessionId"] as? String))
        let closedEvents = states.count
        try await Task.sleep(nanoseconds: 100_000_000)
        XCTAssertEqual(states.count, closedEvents, "Late model callbacks must not publish after close")
        await expectError("SESSION_CLOSED") { _ = try await runtime.setDepthModel(context, model: "daV2Small") }
        let next = try await registry.openScene(["projectId": "fresh-default", "mode": "ar"])
        XCTAssertEqual(next["depthModel"] as? String, "daV2Small")
        await registry.closeAll()
    }

    func testDeviceDefaultAndForcedSourcesNeverMutateLightingDocumentVersions() async throws {
        let registry = RelightRegistry(resourceBundle: try resources(), eventSink: { _, _ in })
        let opened = try await registry.openScene(["projectId":"sources","mode":"ar"])
        let runtime = try registry.runtime(sessionId: XCTUnwrap(opened["sessionId"] as? String))
        let sensor = RelightRuntime.supportsSceneDepth
        XCTAssertEqual(registry.capabilities["supportsSceneDepth"] as? Bool,sensor)
        XCTAssertEqual(opened["depthSource"] as? String,sensor ? "sceneDepth" : "daV2Small")
        XCTAssertEqual(opened["depthSelection"] as? String,"deviceDefault")
        let context = runtime.currentContext()
        let forced = try await runtime.setDepthModel(context,model:"daV2Small")
        XCTAssertEqual(forced["depthSource"] as? String,"daV2Small")
        XCTAssertEqual(forced["depthSelection"] as? String,"forcedModel")
        let reset = try await runtime.useDeviceDepth(context)
        XCTAssertEqual(reset["depthSource"] as? String,sensor ? "sceneDepth" : "daV2Small")
        XCTAssertEqual(reset["stateRevision"] as? UInt64,0)
        XCTAssertEqual(reset["appliedDraftSeq"] as? UInt64,0)
        XCTAssertEqual(reset["successfulPredictionCount"] as? Int,0)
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
        await expectError("UNSUPPORTED_DEPTH_MODEL") { _ = try await runtime.setDepthModel(runtime.currentContext(), model: "unknown") }
        var stale = runtime.currentContext(); stale["sceneEpoch"] = 0
        await expectError("STALE_SESSION") { _ = try await runtime.setDepthModel(stale, model: "da3") }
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

    func testInvalidSourceAndInvalidLightParametersAreExplicitErrors() async throws {
        let registry = RelightRegistry(resourceBundle: try resources(), eventSink: { _, _ in })
        await expectError("SOURCE_UNAVAILABLE") {
            _ = try await registry.openScene(["projectId": "missing-image", "mode": "image", "sourceAssetId": "acceptance-missing-\(UUID().uuidString)"])
        }
        await expectError("INVALID_SOURCE") {
            _ = try await registry.openScene(["projectId": "missing-image-id", "mode": "image"])
        }
        await expectError("INVALID_SOURCE") {
            _ = try await registry.openScene(["projectId": "remote-source", "mode": "image", "sourceAssetId": "photo", "sourceUri": "https://example.invalid/photo.jpg"])
        }
        let scene = try await registry.openScene(["projectId": "integration-contract", "mode": "ar"])
        let runtime = try registry.runtime(sessionId: XCTUnwrap(scene["sessionId"] as? String))
        let context = runtime.currentContext()
        let nine = (0..<9).map { index -> [String: Any] in var value = self.draft(); value["lightId"] = "lamp-\(index)"; return value }
        await expectError("MAX_LIGHTS_EXCEEDED") { _ = try await runtime.applyDraft(context, draftSeq: 1, lights: nine) }
        await expectError("DUPLICATE_LIGHT") { _ = try await runtime.applyDraft(context, draftSeq: 1, lights: [self.draft(), self.draft()]) }
        await expectError("UNSUPPORTED_ORIENTATION") { _ = try await runtime.applyDraft(context, draftSeq: 1, lights: [self.draft(orientation: [0,0,0,0])]) }
        await expectError("INVALID_LIGHT") { _ = try await runtime.applyDraft(context, draftSeq: 1, lights: [self.draft(color: [2,1,1])]) }
        var mismatchedShape = self.draft(); mismatchedShape["areaWidth"] = 0.3
        await expectError("INVALID_LIGHT") { _ = try await runtime.applyDraft(context, draftSeq: 1, lights: [mismatchedShape]) }
        var wrongType = self.draft(); wrongType["kind"] = "area"; wrongType["areaWidth"] = "wide"
        do { _ = try await runtime.applyDraft(context, draftSeq: 1, lights: [wrongType]); XCTFail("Wrong-type shape fields must be rejected") }
        catch { XCTAssertTrue(error is DecodingError || (error as? RelightError)?.code == "INVALID_LIGHT", error.localizedDescription) }
        var temperature = self.draft()
        temperature["colorMode"] = "temperature"
        temperature.removeValue(forKey: "colorInputRGB")
        temperature["colorTemperatureK"] = 2600
        await expectError("INVALID_LIGHT") { _ = try await runtime.applyDraft(context, draftSeq: 1, lights: [temperature]) }
        await registry.closeAll()
    }

    /// The source is a real file with EXIF rotation; the test performs actual Metal
    /// preprocessing and Core ML inference, not injected geometry or fake camera tracking.
    func testEXIFPhotoLoadsInfersEditsCapturesAndReusesBothModelCachesWithoutCamera() async throws {
        let assetId = "acceptance-photo-\(UUID().uuidString.lowercased())"
        let assets = FileManager.default.urls(for: .documentDirectory, in: .userDomainMask)[0].appendingPathComponent("RelightAssets")
        try FileManager.default.createDirectory(at: assets, withIntermediateDirectories: true)
        let source = assets.appendingPathComponent(assetId+".bin")
        defer { try? FileManager.default.removeItem(at: source) }
        let width = 80, height = 48
        var pixels = [UInt8](repeating: 255, count: width * height * 4)
        for y in 0..<height { for x in 0..<width {
            let i = (y * width + x) * 4
            pixels[i] = x < width/2 ? 240 : 20; pixels[i+1] = 30; pixels[i+2] = x < width/2 ? 20 : 240
        } }
        let provider = try XCTUnwrap(CGDataProvider(data: Data(pixels) as CFData))
        let cg = try XCTUnwrap(CGImage(width: width, height: height, bitsPerComponent: 8, bitsPerPixel: 32,
            bytesPerRow: width*4, space: CGColorSpace(name: CGColorSpace.sRGB)!,
            bitmapInfo: CGBitmapInfo(rawValue: CGImageAlphaInfo.premultipliedLast.rawValue),
            provider: provider, decode: nil, shouldInterpolate: false, intent: .defaultIntent))
        let destination = try XCTUnwrap(CGImageDestinationCreateWithURL(source as CFURL, "public.jpeg" as CFString, 1, nil))
        CGImageDestinationAddImage(destination, cg, [kCGImagePropertyOrientation: 6,
            kCGImageDestinationLossyCompressionQuality: 1] as CFDictionary)
        XCTAssertTrue(CGImageDestinationFinalize(destination))
        let normalized = try ImageSceneSource.load(source.absoluteString).image
        XCTAssertEqual(CVPixelBufferGetWidth(normalized), height)
        XCTAssertEqual(CVPixelBufferGetHeight(normalized), width)
        CVPixelBufferLockBaseAddress(normalized, .readOnly)
        let base = try XCTUnwrap(CVPixelBufferGetBaseAddress(normalized)).assumingMemoryBound(to: UInt8.self)
        let stride = CVPixelBufferGetBytesPerRow(normalized), column = height/2
        let top = width/8 * stride + column*4, bottom = width*7/8 * stride + column*4
        XCTAssertGreaterThan(base[top+2], 200, "EXIF 6 must rotate the red left half into the top half")
        XCTAssertLessThan(base[top], 60)
        XCTAssertGreaterThan(base[bottom], 200, "EXIF 6 must rotate the blue right half into the bottom half")
        XCTAssertLessThan(base[bottom+2], 60)
        CVPixelBufferUnlockBaseAddress(normalized, .readOnly)

        let registry = RelightRegistry(resourceBundle: try resources(), eventSink: { _, _ in })
        XCTAssertEqual(registry.capabilities["imageSupported"] as? Bool, true)
        XCTAssertEqual(registry.capabilities["maxLights"] as? Int, 8)
        let opened = try await registry.openScene(["projectId": "actual-photo", "mode": "image",
            "sourceAssetId": assetId, "sourceUri": source.absoluteString])
        let runtime = try registry.runtime(sessionId: XCTUnwrap(opened["sessionId"] as? String))
        let view = MTKView(frame: CGRect(x: 0,y: 0,width: 320,height: 480))
        try runtime.attach(view); _ = try await runtime.setViewport(size: view.bounds.size, orientation: .portrait)
        let context = runtime.currentContext()
        _ = try await runtime.startScene(context)
        func waitForGeometry(_ target: RelightRuntime) async throws {
            let deadline = Date().addingTimeInterval(90)
            while Date() < deadline {
                let state = target.currentState()
                if state["modelState"] as? String == "ready", state["geometryStatus"] as? String == "valid" { return }
                if state["modelState"] as? String == "failed" || state["geometryStatus"] as? String == "failed" {
                    XCTFail("Photo pipeline failed: \(state)"); return
                }
                try await Task.sleep(nanoseconds: 50_000_000)
            }
            XCTFail("Real photo inference timed out: \(target.currentState())")
        }
        func inferenceCount() -> Int { runtime.pipelineSamples().filter { $0.stage == .inference }.count }
        try await waitForGeometry(runtime)
        XCTAssertEqual(runtime.currentState()["tracking"] as? String, "notApplicable")
        XCTAssertEqual(runtime.currentState()["calibrationSelected"] as? Bool, false)
        XCTAssertEqual(inferenceCount(), 1, "A still image needs one initial inference")
        let drafts = (0..<9).map { index -> [String: Any] in
            var value: [String: Any] = ["lightId": "photo-\(index)", "space": "imageUV",
                "kind": ["point","area","spot"][index % 3], "enabled": index < 8,
                "pose": ["u": 0.35, "v": 0.6, "zPreview": 0.8, "orientationQuat": [0.0,0.6,0.0,0.8]],
                "colorMode": "rgb", "colorInputRGB": [0.8,0.4,0.2], "intensityScale": 0.7,
                "areaWidth": 0.3, "areaHeight": 0.2, "softness": 0.8, "coneAngleDeg": 65]
            switch index % 3 {
            case 0: for field in ["areaWidth","areaHeight","softness","coneAngleDeg"] { value.removeValue(forKey: field) }
            case 1: value.removeValue(forKey: "coneAngleDeg")
            default: value.removeValue(forKey: "areaWidth"); value.removeValue(forKey: "areaHeight")
            }
            if index == 1 { value["colorMode"] = "temperature"; value["colorTemperatureK"] = 2700; value.removeValue(forKey: "colorInputRGB") }
            return value
        }
        let applied = try await runtime.applyDraft(context, draftSeq: 1, lights: drafts)
        XCTAssertEqual(applied["status"] as? String, "applied")
        let state = try XCTUnwrap(applied["state"] as? [String: Any])
        let documentRevision = try XCTUnwrap(state["stateRevision"] as? UInt64)
        XCTAssertEqual((state["lights"] as? [[String: Any]])?.count, 9, "Disabled document lights must not be truncated")
        view.frame = CGRect(x: 0,y: 0,width: 480,height: 320)
        _ = try await runtime.setViewport(size: view.bounds.size, orientation: .landscapeLeft)
        for mode in ["camera","relight","depth","normals"] { try runtime.setRenderMode(mode) }
        try await Task.sleep(nanoseconds: 1_100_000_000)
        XCTAssertEqual(inferenceCount(), 1, "Editing lights and fitting a viewport must reuse the inferred photo surface")
        XCTAssertEqual(runtime.currentState()["stateRevision"] as? UInt64, documentRevision, "Telemetry/viewport changes cannot invalidate a lighting save")
        let saved = try await runtime.captureSnapshot(context, expectedDraftSeq: 1, expectedStateRevision: documentRevision)
        XCTAssertEqual(saved["schemaVersion"] as? Int, 2)
        XCTAssertEqual(saved["sourceAssetId"] as? String, assetId)
        XCTAssertNil(saved["mapId"]); XCTAssertNil(saved["mapAssetRefs"])
        let savedLights = try XCTUnwrap(saved["lights"] as? [[String: Any]])
        XCTAssertEqual(savedLights.count, 9)
        XCTAssertEqual(savedLights[1]["kind"] as? String, "area")
        XCTAssertEqual(savedLights[1]["colorTemperatureK"] as? Float, 2700)
        XCTAssertEqual(savedLights[8]["enabled"] as? Bool, false)
        _ = try await runtime.setDepthModel(context, model: "da3"); try await waitForGeometry(runtime)
        XCTAssertEqual(inferenceCount(), 2, "Selecting a second model needs one prediction for that model")
        _ = try await runtime.setDepthModel(context, model: "daV2Small"); try await waitForGeometry(runtime)
        try await Task.sleep(nanoseconds: 600_000_000)
        XCTAssertEqual(inferenceCount(), 2, "Returning to an already-inferred model must reuse its cached geometry")
        let cleared = try await runtime.applyDraft(context, draftSeq: 2, lights: [])
        let empty = try XCTUnwrap(cleared["state"] as? [String: Any])
        XCTAssertEqual(empty["canSave"] as? Bool, true)
        let zero = try await runtime.captureSnapshot(context, expectedDraftSeq: 2,
            expectedStateRevision: XCTUnwrap(empty["stateRevision"] as? UInt64))
        XCTAssertTrue(try XCTUnwrap(zero["lights"] as? [[String: Any]]).isEmpty)
        XCTAssertEqual(zero["sourceAssetId"] as? String, assetId)
        await registry.closeScene(try XCTUnwrap(opened["sessionId"] as? String))
        func reopenPhoto() async throws -> (RelightRuntime, MTKView) {
            let state = try await registry.openScene(["projectId": "actual-photo", "mode": "image",
                "sourceAssetId": assetId])
            let target = try registry.runtime(sessionId: XCTUnwrap(state["sessionId"] as? String))
            let preview = MTKView(frame: CGRect(x: 0,y: 0,width: 320,height: 480))
            try target.attach(preview); _ = try await target.setViewport(size: preview.bounds.size, orientation: .portrait)
            _ = try await target.startScene(target.currentContext())
            return (target,preview)
        }
        let reopened = try await reopenPhoto(); try await waitForGeometry(reopened.0)
        XCTAssertEqual(reopened.0.pipelineSamples().filter { $0.stage == .inference }.count, 0,
            "Reopening unchanged source bytes must reuse the registry's cached model surface")
        await registry.closeScene(reopened.0.sessionId)
        // Change the actual file at the same URL/asset ID. Its new EXIF transform
        // changes normalized pixels, so the previous source/model cache is invalid.
        let changed = try XCTUnwrap(CGImageDestinationCreateWithURL(source as CFURL, "public.jpeg" as CFString, 1, nil))
        CGImageDestinationAddImage(changed,cg,[kCGImagePropertyOrientation: 3,
            kCGImageDestinationLossyCompressionQuality: 1] as CFDictionary)
        XCTAssertTrue(CGImageDestinationFinalize(changed))
        let replaced = try await reopenPhoto(); try await waitForGeometry(replaced.0)
        XCTAssertEqual(replaced.0.pipelineSamples().filter { $0.stage == .inference }.count, 1,
            "Changing source bytes at the same asset ID/URL must force a new prediction")
        await registry.closeAll()
    }

    func testImageAssetResolverRejectsEscapeAndMissingFilesWithoutReadingOutsideItsRoot() throws {
        let folder = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: folder) }
        let assets = folder.appendingPathComponent("RelightAssets")
        try FileManager.default.createDirectory(at: assets, withIntermediateDirectories: true)
        let normal = try ImageSceneSource.resolveAssetURI("native-source-123", documentsRoot: folder)
        XCTAssertEqual(URL(string: normal), assets.appendingPathComponent("native-source-123.bin"))
        do { _ = try ImageSceneSource.load(normal); XCTFail("Missing source must fail") }
        catch { XCTAssertEqual((error as? RelightError)?.code, "SOURCE_UNAVAILABLE") }
        for id in ["", "../escape", "a/b", "a\\b", "with space", "with\nnewline", String(repeating: "x", count: 257)] {
            XCTAssertThrowsError(try ImageSceneSource.resolveAssetURI(id, documentsRoot: folder)) {
                XCTAssertEqual(($0 as? RelightError)?.code, "INVALID_SOURCE")
            }
        }
        let outside = folder.appendingPathComponent("outside.jpg")
        try Data([1,2,3]).write(to: outside)
        try FileManager.default.createSymbolicLink(at: assets.appendingPathComponent("linked.bin"), withDestinationURL: outside)
        XCTAssertThrowsError(try ImageSceneSource.resolveAssetURI("linked", documentsRoot: folder)) {
            XCTAssertEqual(($0 as? RelightError)?.code, "INVALID_SOURCE")
        }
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
