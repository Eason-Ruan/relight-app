import Foundation
import XCTest
@testable import RelightCore

final class NativeSceneArchiveAcceptanceTests: XCTestCase {
    private func root() -> URL { FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString) }
    private func light(id: String, kind: String = "point", image: Bool = false, enabled: Bool = true) throws -> LightSnapshot {
        let pose: [String: Any] = image
            ? ["u": 0.25, "v": 0.75, "zPreview": 0.8, "orientationQuat": [0.0, 0.6, 0.0, 0.8]]
            : ["positionM": ["x": 1.0, "y": 2.6, "z": 3.0], "orientationQuat": [0.0, 0.6, 0.0, 0.8]]
        let value: [String: Any] = ["lightId": id, "kind": kind, "enabled": enabled,
            "space": image ? "imageUV" : "arWorld", "pose": pose,
            "colorMode": "rgb", "colorInputRGB": [0.8, 0.4, 0.2], "colorLinearRGB": [0.8, 0.4, 0.2],
            "intensityScale": 2.0, "colorTransformVersion": "linear-srgb-v1",
            "basePositionM": ["x": 1.0, "y": 2.0, "z": 3.0], "heightM": 0.6,
            "areaWidth": 0.3, "areaHeight": 0.2, "softness": 0.8, "coneAngleDeg": 65.0]
        return try JSONDecoder().decode(LightSnapshot.self, from: JSONSerialization.data(withJSONObject: value))
    }
    private func archive(id: String, lights: [LightSnapshot], image: Bool = false,
                         nativeIds: [UUID]? = nil) -> SceneArchive {
        let snapshot = CapturedSnapshot(mapId: image ? nil : id, lights: lights, appliedDraftSeq: 19,
            stateRevision: 27, createdAt: "2026-11-15T00:00:00Z", referenceImageUri: nil,
            mapAssetRefs: image ? nil : MapAssetRefs(worldMapAssetId: "relight-map://\(id)/world-map", mapPreviewAssetId: nil),
            sourceAssetId: image ? "image-source-preserved" : nil)
        return SceneArchive(version: 2, snapshot: snapshot, worldMap: image ? Data() : Data([1, 2, 3, 4]),
            lights: lights.enumerated().map { ArchivedLight(nativeId: nativeIds?[$0.offset] ?? UUID(), snapshot: $0.element) },
            referenceJPEG: Data([0xff, 0xd8, 0xff, 0xd9]), archiveId: id)
    }
    private func expectCorrupt(_ candidate: SceneArchive, store: ImmutableSceneArchives,
                               file: StaticString = #filePath, line: UInt = #line) async {
        do { try await store.save(candidate); XCTFail("Invalid archive was published", file: file, line: line) }
        catch { XCTAssertEqual((error as? RelightError)?.code, "CORRUPT_MAP", error.localizedDescription, file: file, line: line) }
    }

    func testRawV1OnDiskMigratesSinglePointWithoutRewritingHistoricalBytes() async throws {
        let directory = root(); defer { try? FileManager.default.removeItem(at: directory) }
        let id = UUID().uuidString.lowercased(), native = UUID()
        let oldLight: [String: Any] = ["lightId": "old-stable-id", "space": "arWorld",
            "pose": ["positionM": ["x": Float(1), "y": Float(2.6), "z": Float(3)], "orientationQuat": [Float(0), 0, 0, 1]],
            // Historical PropertyListEncoder stored Float values, including their
            // quantization. A hand-written Double(0.8) is a different on-disk value.
            "colorMode": "rgb", "colorInputRGB": [Float(0.8), 0.4, 0.2], "intensityScale": Float(2),
            "colorLinearRGB": [Float(0.8), 0.4, 0.2], "colorTransformVersion": "linear-srgb-v1",
            "basePositionM": ["x": Float(1), "y": Float(2), "z": Float(3)], "heightM": Float(0.6)]
        let oldSnapshot: [String: Any] = ["schemaVersion": 1, "mapId": id, "lights": [oldLight],
            "appliedDraftSeq": 9, "stateRevision": 12, "createdAt": "2026-11-03T00:00:00Z",
            "mapAssetRefs": ["worldMapAssetId": "relight-map://\(id)/world-map"]]
        let old: [String: Any] = ["version": 1, "snapshot": oldSnapshot, "worldMap": Data([1,2,3]),
            "light": ["nativeId": native.uuidString, "snapshot": oldLight], "referenceJPEG": Data([4,5,6])]
        let bytes = try PropertyListSerialization.data(fromPropertyList: old, format: .binary, options: 0)
        // Decode the historical bytes directly as well, so a codec regression reports
        // its coding path instead of only the storage boundary's CORRUPT_MAP error.
        do { _ = try PropertyListDecoder().decode(SceneArchive.self, from: bytes) }
        catch { print("Historical archive decoder error: \(error)"); throw error }
        let folder = directory.appendingPathComponent(id)
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        try bytes.write(to: folder.appendingPathComponent("archive.plist"))
        let loaded = try await ImmutableSceneArchives(root: directory).load(mapId: id)
        XCTAssertEqual(loaded.version, 1); XCTAssertEqual(loaded.snapshot.schemaVersion, 1)
        XCTAssertEqual(loaded.lights.count, 1); XCTAssertEqual(loaded.lights[0].nativeId, native)
        XCTAssertEqual(loaded.lights[0].snapshot.lightId, "old-stable-id")
        XCTAssertEqual(loaded.lights[0].snapshot.kind, "point"); XCTAssertTrue(loaded.lights[0].snapshot.enabled)
        XCTAssertEqual(loaded.lights[0].snapshot.pose.orientationQuat, [0,0,0,1])
        XCTAssertEqual(loaded.lights[0].snapshot.areaWidth, 0.6)
        XCTAssertEqual(loaded.worldMap, Data([1,2,3])); XCTAssertEqual(loaded.referenceJPEG, Data([4,5,6]))
        XCTAssertEqual(try Data(contentsOf: folder.appendingPathComponent("archive.plist")), bytes)
    }

    func testV2RoundTripPreservesEveryLightIdentityDirectionAndEmitterParameter() async throws {
        let directory = root(); defer { try? FileManager.default.removeItem(at: directory) }
        let store = ImmutableSceneArchives(root: directory)
        for image in [false, true] {
            var warm = try light(id: "warm", kind: "area", image: image)
            warm.colorMode = "temperature"; warm.colorTemperatureK = 2700
            let warmDraft = LightDraft(lightId: "warm", space: warm.space, pose: warm.pose, colorMode: "temperature",
                colorTemperatureK: 2700, intensityScale: 2, kind: "area", areaWidth: 0.3, areaHeight: 0.2)
            warm.colorLinearRGB = warmDraft.linearRGB; warm.colorInputRGB = warmDraft.linearRGB
            let lights = try [light(id: "point", image: image), light(id: "area", kind: "area", image: image),
                              light(id: "spot", kind: "spot", image: image, enabled: false), warm]
            let id = UUID().uuidString.lowercased(), candidate = archive(id: id, lights: lights, image: image)
            try await store.save(candidate)
            let loaded = try await store.load(mapId: id)
            XCTAssertEqual(loaded.version, 2); XCTAssertEqual(loaded.archiveId, id)
            XCTAssertEqual(loaded.snapshot, candidate.snapshot)
            XCTAssertEqual(loaded.lights.map(\.nativeId), candidate.lights.map(\.nativeId))
            XCTAssertEqual(loaded.lights.map(\.snapshot), lights)
            XCTAssertEqual(loaded.referenceJPEG, candidate.referenceJPEG)
            let raw = try Data(contentsOf: directory.appendingPathComponent(id).appendingPathComponent("archive.plist"))
            let plist = try XCTUnwrap(PropertyListSerialization.propertyList(from: raw, format: nil) as? [String: Any])
            XCTAssertNotNil(plist["lights"]); XCTAssertNil(plist["light"])
            XCTAssertEqual(FileManager.default.fileExists(atPath: directory.appendingPathComponent(id+"/world-map.archive").path), !image)
            if image {
                XCTAssertNil(loaded.snapshot.mapId); XCTAssertNil(loaded.snapshot.mapAssetRefs)
                XCTAssertEqual(loaded.snapshot.sourceAssetId, "image-source-preserved")
            }
        }
    }

    func testZeroLightARAndImageArchivesAreRealSaveableDocuments() async throws {
        let directory = root(); defer { try? FileManager.default.removeItem(at: directory) }
        let store = ImmutableSceneArchives(root: directory)
        var lastAR: CapturedSnapshot?
        for image in [false, true] {
            let id = UUID().uuidString.lowercased(), candidate = archive(id: id, lights: [], image: image)
            try await store.save(candidate)
            if !image { lastAR = candidate.snapshot }
            let loaded = try await store.load(mapId: id)
            XCTAssertTrue(loaded.lights.isEmpty); XCTAssertTrue(loaded.snapshot.lights.isEmpty)
            let latest = try await store.latestSnapshot()
            XCTAssertEqual(latest, lastAR, "An image document must not replace the AR demo restore target")
        }
    }

    func testImageSaveNeverReplacesTheLastARDemoIndex() async throws {
        let directory = root(); defer { try? FileManager.default.removeItem(at: directory) }
        let store = ImmutableSceneArchives(root: directory)
        let ar = archive(id: UUID().uuidString.lowercased(), lights: [try light(id: "ar")])
        try await store.save(ar)
        let index = directory.appendingPathComponent("latest-demo.plist"), before = try Data(contentsOf: index)
        let photo = archive(id: UUID().uuidString.lowercased(), lights: [try light(id: "photo", image: true)], image: true)
        try await store.save(photo)
        XCTAssertEqual(try Data(contentsOf: index), before)
        let latestAR = try await store.latestSnapshot()
        XCTAssertEqual(latestAR, ar.snapshot)
        XCTAssertTrue(FileManager.default.fileExists(atPath: directory.appendingPathComponent("latest-image.plist").path))
    }

    func testEnabledLimitAndDuplicateOrMismatchedArchiveIdentitiesAreRejected() async throws {
        let directory = root(); defer { try? FileManager.default.removeItem(at: directory) }
        let store = ImmutableSceneArchives(root: directory)
        var lights = try (0..<12).map { try light(id: "lamp-\($0)", enabled: $0 < 8) }
        let valid = archive(id: UUID().uuidString.lowercased(), lights: lights)
        try await store.save(valid)
        lights[8].enabled = true
        await expectCorrupt(archive(id: UUID().uuidString.lowercased(), lights: lights), store: store)
        lights[8].enabled = false; lights[11].lightId = lights[0].lightId
        await expectCorrupt(archive(id: UUID().uuidString.lowercased(), lights: lights), store: store)
        let pair = try [light(id: "a"), light(id: "b")], duplicate = UUID()
        await expectCorrupt(archive(id: UUID().uuidString.lowercased(), lights: pair, nativeIds: [duplicate,duplicate]), store: store)
        let original = archive(id: UUID().uuidString.lowercased(), lights: pair)
        let mismatch = SceneArchive(version: 2, snapshot: original.snapshot, worldMap: original.worldMap,
            lights: [original.lights[1], original.lights[0]], referenceJPEG: nil, archiveId: original.archiveId)
        await expectCorrupt(mismatch, store: store)
        let latest = try await store.latestSnapshot()
        XCTAssertEqual(latest, valid.snapshot)
    }

    func testMalformedEmitterMetadataAndMixedCoordinateSpacesNeverPublish() async throws {
        let directory = root(); defer { try? FileManager.default.removeItem(at: directory) }
        let store = ImmutableSceneArchives(root: directory)
        var bad = try light(id: "bad", kind: "area")
        let corruptions: [(inout LightSnapshot) -> Void] = [
            { $0.kind = "unknown" }, { $0.pose.orientationQuat = [0,0,0,0] },
            { $0.areaWidth = 3 }, { $0.intensityScale = 5 }, { $0.colorLinearRGB = [.nan,0,0] },
            { $0.colorLinearRGB = [0.1,0.2,0.3] }, { $0.heightM = 1.5 }
        ]
        for mutate in corruptions {
            bad = try light(id: "bad", kind: "area"); mutate(&bad)
            await expectCorrupt(archive(id: UUID().uuidString.lowercased(), lights: [bad]), store: store)
        }
        await expectCorrupt(archive(id: UUID().uuidString.lowercased(), lights: [try light(id:"image", image:true)]), store: store)
        await expectCorrupt(archive(id: UUID().uuidString.lowercased(), lights: [try light(id:"ar")], image:true), store: store)
        XCTAssertFalse(FileManager.default.fileExists(atPath: directory.appendingPathComponent("latest-demo.plist").path))
    }

    func testLoadingTamperedMetadataAndUndecodableArchiveReportsCorruption() async throws {
        let directory = root(); defer { try? FileManager.default.removeItem(at: directory) }
        let store = ImmutableSceneArchives(root: directory), id = UUID().uuidString.lowercased()
        let valid = archive(id: id, lights: [try light(id: "area", kind: "area")])
        try await store.save(valid)
        let file = directory.appendingPathComponent(id+"/archive.plist")
        var plist = try XCTUnwrap(PropertyListSerialization.propertyList(from: Data(contentsOf: file), format: nil) as? [String: Any])
        var native = try XCTUnwrap(plist["lights"] as? [[String: Any]])
        var nativeSnapshot = try XCTUnwrap(native[0]["snapshot"] as? [String: Any])
        nativeSnapshot["kind"] = "invalid-emitter"; native[0]["snapshot"] = nativeSnapshot; plist["lights"] = native
        var publicSnapshot = try XCTUnwrap(plist["snapshot"] as? [String: Any])
        var lights = try XCTUnwrap(publicSnapshot["lights"] as? [[String: Any]])
        lights[0]["kind"] = "invalid-emitter"; publicSnapshot["lights"] = lights; plist["snapshot"] = publicSnapshot
        try PropertyListSerialization.data(fromPropertyList: plist, format: .binary, options: 0).write(to: file)
        do { _ = try await store.load(mapId: id); XCTFail("Matching public/native metadata with an unknown kind must not load") }
        catch { XCTAssertEqual((error as? RelightError)?.code, "CORRUPT_MAP") }
        try Data([0,1,2,3]).write(to: file)
        do { _ = try await store.load(mapId: id); XCTFail("Undecodable native metadata must not load") }
        catch { XCTAssertEqual((error as? RelightError)?.code, "CORRUPT_MAP") }
        XCTAssertEqual(try Data(contentsOf: directory.appendingPathComponent(id+"/world-map.archive")), valid.worldMap)
    }
}
