import Foundation

struct ArchivedLight: Codable, Sendable {
    let nativeId: UUID
    let snapshot: LightSnapshot
}
struct SceneArchive: Codable, Sendable {
    let version: Int
    let archiveId: String?
    let snapshot: CapturedSnapshot
    let worldMap: Data
    let lights: [ArchivedLight]
    let referenceJPEG: Data?
    /// Legacy callers only; new code handles an empty lights array explicitly.
    var light: ArchivedLight { lights[0] }

    init(version: Int, snapshot: CapturedSnapshot, worldMap: Data, lights: [ArchivedLight],
         referenceJPEG: Data?, archiveId: String? = nil) {
        self.version = version; self.archiveId = archiveId; self.snapshot = snapshot
        self.worldMap = worldMap; self.lights = lights; self.referenceJPEG = referenceJPEG
    }
    init(version: Int, snapshot: CapturedSnapshot, worldMap: Data, light: ArchivedLight, referenceJPEG: Data?) {
        self.init(version: version, snapshot: snapshot, worldMap: worldMap, lights: [light], referenceJPEG: referenceJPEG)
    }
    private enum CodingKeys: String, CodingKey { case version, archiveId, snapshot, worldMap, lights, light, referenceJPEG }
    init(from decoder: Decoder) throws {
        let values = try decoder.container(keyedBy: CodingKeys.self)
        version = try values.decode(Int.self, forKey: .version)
        archiveId = try values.decodeIfPresent(String.self, forKey: .archiveId)
        snapshot = try values.decode(CapturedSnapshot.self, forKey: .snapshot)
        worldMap = try values.decodeIfPresent(Data.self, forKey: .worldMap) ?? Data()
        if let multiple = try values.decodeIfPresent([ArchivedLight].self, forKey: .lights) { lights = multiple }
        else if let legacy = try values.decodeIfPresent(ArchivedLight.self, forKey: .light) { lights = [legacy] }
        else { lights = [] }
        referenceJPEG = try values.decodeIfPresent(Data.self, forKey: .referenceJPEG)
    }
    func encode(to encoder: Encoder) throws {
        var values = encoder.container(keyedBy: CodingKeys.self)
        try values.encode(version, forKey: .version)
        try values.encodeIfPresent(archiveId, forKey: .archiveId)
        try values.encode(snapshot, forKey: .snapshot)
        try values.encode(worldMap, forKey: .worldMap)
        // Keep actual v1 fixture serialization compatible; production always writes v2.
        if version == 1, lights.count == 1 { try values.encode(lights[0], forKey: .light) }
        else { try values.encode(lights, forKey: .lights) }
        try values.encodeIfPresent(referenceJPEG, forKey: .referenceJPEG)
    }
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
        guard let archiveId = archive.archiveId ?? archive.snapshot.mapId else {
            throw RelightError(code: "INVALID_MAP_ID", message: "A native archive UUID is required.")
        }
        try validateArchive(archive, identifier: archiveId)
        let destination = try directory(for: archiveId)
        try manager.createDirectory(at: root, withIntermediateDirectories: true)
        guard !manager.fileExists(atPath: destination.path) else {
            throw RelightError(code: "IMMUTABLE_MAP", message: "Native map archives cannot be overwritten.")
        }
        let staging = root.appendingPathComponent(".pending-\(UUID().uuidString)", isDirectory: true)
        try manager.createDirectory(at: staging, withIntermediateDirectories: false)
        defer { try? manager.removeItem(at: staging) }
        let encoder = PropertyListEncoder(); encoder.outputFormat = .binary
        try encoder.encode(archive).write(to: staging.appendingPathComponent("archive.plist"), options: .atomic)
        if !archive.worldMap.isEmpty { try archive.worldMap.write(to: staging.appendingPathComponent("world-map.archive"), options: .atomic) }
        if let jpeg = archive.referenceJPEG { try jpeg.write(to: staging.appendingPathComponent("reference.jpg"), options: .atomic) }
        let index = try encoder.encode(["mapId": archiveId.lowercased()])
        let indexName = archive.snapshot.mapId == nil ? "latest-image.plist" : "latest-demo.plist"
        let publish = {
            // Renaming the complete directory exposes all map assets at once.
            try manager.moveItem(at: staging, to: destination)
            // A failed index write leaves the prior index and immutable archives intact.
            try index.write(to: self.root.appendingPathComponent(indexName), options: .atomic)
        }
        if let permit { try permit.commit(publish) } else { try publish() }
    }
    func load(mapId: String) throws -> SceneArchive {
        let source = try directory(for: mapId).appendingPathComponent("archive.plist")
        guard FileManager.default.fileExists(atPath: source.path) else {
            throw RelightError(code: "MAP_NOT_FOUND", message: "The saved native map is unavailable on this device.")
        }
        let archive: SceneArchive
        do { archive = try PropertyListDecoder().decode(SceneArchive.self, from: Data(contentsOf: source)) }
        catch { throw RelightError(code: "CORRUPT_MAP", message: "The saved native archive could not be decoded: \(error.localizedDescription)") }
        try validateArchive(archive, identifier: mapId)
        return archive
    }
    private func validateArchive(_ archive: SceneArchive, identifier: String) throws {
        let snapshot = archive.snapshot
        guard (1...2).contains(archive.version), (1...2).contains(snapshot.schemaVersion),
              (archive.archiveId ?? snapshot.mapId)?.lowercased() == identifier.lowercased(),
              Set(archive.lights.map(\.nativeId)).count == archive.lights.count,
              Set(archive.lights.map { $0.snapshot.lightId }).count == archive.lights.count,
              archive.lights.count == snapshot.lights.count,
              archive.lights.map(\.snapshot) == snapshot.lights else {
            throw RelightError(code: "CORRUPT_MAP", message: "The saved native archive is corrupt or incompatible.")
        }
        if let mapId = snapshot.mapId {
            guard mapId.lowercased() == identifier.lowercased(), !archive.worldMap.isEmpty,
                  snapshot.mapAssetRefs != nil, snapshot.sourceAssetId == nil,
                  snapshot.lights.allSatisfy({ $0.space == "arWorld" }) else {
                throw RelightError(code: "CORRUPT_MAP", message: "The saved AR archive is missing its world map or contains incompatible lights.")
            }
        } else {
            guard archive.version == 2, snapshot.schemaVersion == 2,
                  let source = snapshot.sourceAssetId, !source.isEmpty,
                  snapshot.mapAssetRefs == nil, archive.worldMap.isEmpty,
                  snapshot.lights.allSatisfy({ $0.space == "imageUV" }) else {
                throw RelightError(code: "CORRUPT_MAP", message: "The saved image archive contains incompatible source, map, or light data.")
            }
        }
        do {
            let drafts = snapshot.lights.map { light in
                LightDraft(lightId: light.lightId, space: light.space, pose: light.pose,
                    colorMode: light.colorMode, colorInputRGB: light.colorMode == "rgb" ? light.colorInputRGB : nil,
                    colorTemperatureK: light.colorTemperatureK, intensityScale: light.intensityScale,
                    kind: light.kind, enabled: light.enabled, areaWidth: light.areaWidth,
                    areaHeight: light.areaHeight, softness: light.softness, coneAngleDeg: light.coneAngleDeg)
            }
            try LightDraft.validateCollection(drafts)
            for (light, draft) in zip(snapshot.lights, drafts) {
                guard light.colorTransformVersion == "linear-srgb-v1", light.colorLinearRGB.count == 3,
                      light.colorLinearRGB.allSatisfy({ $0.isFinite && (0...1).contains($0) }),
                      zip(light.colorLinearRGB, draft.linearRGB).allSatisfy({ abs($0.0-$0.1) <= 0.0001 }),
                      [light.basePositionM.x, light.basePositionM.y, light.basePositionM.z, light.heightM].allSatisfy(\.isFinite) else {
                    throw RelightError(code: "CORRUPT_MAP", message: "The saved light contains invalid derived color or position data.")
                }
                if light.space == "arWorld" {
                    guard let p = light.pose.positionM, (0...10).contains(light.heightM),
                          abs(p.x-light.basePositionM.x) < 0.0001,
                          abs(p.y-light.basePositionM.y-light.heightM) < 0.0001,
                          abs(p.z-light.basePositionM.z) < 0.0001 else {
                        throw RelightError(code: "CORRUPT_MAP", message: "The saved emitter pose does not match its anchor base and height.")
                    }
                }
            }
        } catch {
            throw RelightError(code: "CORRUPT_MAP", message: "Saved lights are invalid: \(error.localizedDescription)")
        }
    }

    func latestSnapshot() throws -> CapturedSnapshot? {
        let index = root.appendingPathComponent("latest-demo.plist")
        guard FileManager.default.fileExists(atPath: index.path) else { return nil }
        let value = try PropertyListDecoder().decode([String: String].self, from: Data(contentsOf: index))
        guard let id = value["mapId"] else { throw RelightError(code: "CORRUPT_INDEX", message: "The native demo index is invalid.") }
        let snapshot = try load(mapId: id).snapshot
        // A prior experimental image save may have written the shared index. Never
        // offer it as an AR map even when the archive itself is perfectly valid.
        return snapshot.mapId == nil ? nil : snapshot
    }
}
