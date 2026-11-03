import Foundation

struct ArchivedLight: Codable, Sendable {
    let nativeId: UUID
    let snapshot: LightSnapshot
}
struct SceneArchive: Codable, Sendable {
    let version: Int
    let snapshot: CapturedSnapshot
    let worldMap: Data
    let light: ArchivedLight
    let referenceJPEG: Data?
}

/// Linearizes archive publication against scene close. Expensive encoding happens outside
/// this short critical section; a closed scene can never publish a subsequently prepared map.
final class ArchiveCommitPermit: @unchecked Sendable {
    private let lock = NSLock()
    private var valid = true
    func invalidate() { lock.lock(); valid = false; lock.unlock() }
    func commit(_ body: () throws -> Void) throws {
        lock.lock(); defer { lock.unlock() }
        guard valid else { throw RelightError(code: "STALE_OPERATION", message: "The scene closed before its map archive could be published.") }
        try body()
    }
}

/// Owns only immutable native map assets and the demo's most recent snapshot index.
/// Project documents remain entirely outside the native runtime.
actor ImmutableSceneArchives {
    let root: URL
    init(root: URL) { self.root = root }

    nonisolated static func validateMapId(_ mapId: String) throws {
        guard let parsed = UUID(uuidString: mapId), parsed.uuidString.lowercased() == mapId.lowercased() else {
            throw RelightError(code: "INVALID_MAP_ID", message: "mapId must be a native archive UUID.")
        }
    }
    nonisolated func directory(for mapId: String) throws -> URL {
        try Self.validateMapId(mapId)
        return root.appendingPathComponent(mapId.lowercased(), isDirectory: true)
    }
    func save(_ archive: SceneArchive, permit: ArchiveCommitPermit? = nil) throws {
        let manager = FileManager.default
        let destination = try directory(for: archive.snapshot.mapId)
        try manager.createDirectory(at: root, withIntermediateDirectories: true)
        guard !manager.fileExists(atPath: destination.path) else {
            throw RelightError(code: "IMMUTABLE_MAP", message: "Native map archives cannot be overwritten.")
        }
        let staging = root.appendingPathComponent(".pending-\(UUID().uuidString)", isDirectory: true)
        try manager.createDirectory(at: staging, withIntermediateDirectories: false)
        defer { try? manager.removeItem(at: staging) }
        let encoder = PropertyListEncoder(); encoder.outputFormat = .binary
        try encoder.encode(archive).write(to: staging.appendingPathComponent("archive.plist"), options: .atomic)
        try archive.worldMap.write(to: staging.appendingPathComponent("world-map.archive"), options: .atomic)
        if let jpeg = archive.referenceJPEG { try jpeg.write(to: staging.appendingPathComponent("reference.jpg"), options: .atomic) }
        let index = try encoder.encode(["mapId": archive.snapshot.mapId.lowercased()])
        let publish = {
            // Renaming the complete directory exposes all map assets at once.
            try manager.moveItem(at: staging, to: destination)
            // A failed index write leaves the prior index and immutable archives intact.
            try index.write(to: self.root.appendingPathComponent("latest-demo.plist"), options: .atomic)
        }
        if let permit { try permit.commit(publish) } else { try publish() }
    }
    func load(mapId: String) throws -> SceneArchive {
        let source = try directory(for: mapId).appendingPathComponent("archive.plist")
        guard FileManager.default.fileExists(atPath: source.path) else {
            throw RelightError(code: "MAP_NOT_FOUND", message: "The saved native map is unavailable on this device.")
        }
        let archive = try PropertyListDecoder().decode(SceneArchive.self, from: Data(contentsOf: source))
        guard archive.version == 1, archive.snapshot.schemaVersion == 1,
              archive.snapshot.mapId.lowercased() == mapId.lowercased(), !archive.worldMap.isEmpty else {
            throw RelightError(code: "CORRUPT_MAP", message: "The saved native map is corrupt or incompatible.")
        }
        return archive
    }
    func latestSnapshot() throws -> CapturedSnapshot? {
        let index = root.appendingPathComponent("latest-demo.plist")
        guard FileManager.default.fileExists(atPath: index.path) else { return nil }
        let value = try PropertyListDecoder().decode([String: String].self, from: Data(contentsOf: index))
        guard let id = value["mapId"] else { throw RelightError(code: "CORRUPT_INDEX", message: "The native demo index is invalid.") }
        return try load(mapId: id).snapshot
    }
}
