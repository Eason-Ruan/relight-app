import XCTest
@testable import RelightCore

final class ImmutableSceneArchivesTests: XCTestCase {
    private func archive(id: String, rgb: [Float]) -> SceneArchive {
        let light = LightSnapshot(lightId: "light-1", pose: LightPose(positionM: PositionM(x: 1, y: 2.6, z: 3),
            orientationQuat: [0,0,0,1]), colorInputRGB: rgb, intensityScale: 2,
            colorLinearRGB: rgb, basePositionM: PositionM(x: 1, y: 2, z: 3), heightM: 0.6)
        return SceneArchive(version: 1, snapshot: CapturedSnapshot(mapId: id, lights: [light], appliedDraftSeq: 9,
            stateRevision: 12, createdAt: "2026-11-03T00:00:00Z", referenceImageUri: nil,
            mapAssetRefs: MapAssetRefs(worldMapAssetId: "relight-map://\(id)/world-map", mapPreviewAssetId: nil)),
            worldMap: Data([1,2,3]), light: ArchivedLight(nativeId: UUID(), snapshot: light), referenceJPEG: Data([4,5,6]))
    }
    func testArchivesAreImmutableAndLatestIndexDoesNotDestroyOlderMaps() async throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: root) }
        let store = ImmutableSceneArchives(root: root)
        let first = archive(id: UUID().uuidString.lowercased(), rgb: [1,0,0])
        let second = archive(id: UUID().uuidString.lowercased(), rgb: [0,0,1])
        try await store.save(first); try await store.save(second)
        let old = try await store.load(mapId: XCTUnwrap(first.snapshot.mapId))
        let latest = try await store.latestSnapshot()
        XCTAssertEqual(old.snapshot, first.snapshot)
        XCTAssertEqual(old.light.nativeId, first.light.nativeId)
        XCTAssertEqual(old.light.snapshot.basePositionM.y, 2)
        XCTAssertEqual(old.light.snapshot.heightM, 0.6)
        XCTAssertEqual(old.worldMap, first.worldMap)
        XCTAssertEqual(old.referenceJPEG, first.referenceJPEG)
        XCTAssertEqual(latest, second.snapshot)
        do { try await store.save(first); XCTFail("Overwriting a map must fail") }
        catch { XCTAssertEqual((error as? RelightError)?.code, "IMMUTABLE_MAP") }
        let afterFailure = try await store.latestSnapshot()
        XCTAssertEqual(afterFailure, second.snapshot)
        XCTAssertTrue(FileManager.default.fileExists(atPath: root.appendingPathComponent(try XCTUnwrap(first.snapshot.mapId)+"/world-map.archive").path))
    }
    func testMissingIndexReturnsNilAndPathTraversalNeverReadsOutsideRoot() async throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: root) }
        let store = ImmutableSceneArchives(root: root)
        let latest = try await store.latestSnapshot()
        XCTAssertNil(latest)
        do { _ = try await store.load(mapId: "../secret"); XCTFail("Traversal must fail") }
        catch { XCTAssertEqual((error as? RelightError)?.code, "INVALID_MAP_ID") }
    }
    func testClosingSceneRejectsLateArchivePublicationWithoutReplacingLatest() async throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: root) }
        let store = ImmutableSceneArchives(root: root)
        let first = archive(id: UUID().uuidString.lowercased(), rgb: [1,1,1])
        let late = archive(id: UUID().uuidString.lowercased(), rgb: [0,0,0])
        try await store.save(first)
        let permit = ArchiveCommitPermit(); permit.invalidate()
        do { try await store.save(late, permit: permit); XCTFail("Closed scene must not publish") }
        catch { XCTAssertEqual((error as? RelightError)?.code, "STALE_OPERATION") }
        let latest = try await store.latestSnapshot()
        XCTAssertEqual(latest, first.snapshot)
        XCTAssertFalse(FileManager.default.fileExists(atPath: root.appendingPathComponent(try XCTUnwrap(late.snapshot.mapId)).path))
        let children = try FileManager.default.contentsOfDirectory(atPath: root.path)
        XCTAssertFalse(children.contains { $0.hasPrefix(".pending-") })
    }

}
