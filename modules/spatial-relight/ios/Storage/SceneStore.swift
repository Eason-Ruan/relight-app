import ARKit
import CryptoKit
import CoreImage
import Foundation
import UIKit

struct LoadedScene: @unchecked Sendable {
    let map: ARWorldMap
    let light: LightState
    let lightId: String
    let referenceJPEG: Data?
}

actor SceneStore {
    private let archives: ImmutableSceneArchives
    init(root: URL? = nil) {
        let directory = root ?? FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
            .appendingPathComponent("SpatialRelight/Maps", isDirectory: true)
        archives = ImmutableSceneArchives(root: directory)
    }

    func save(map: ARWorldMap, light: LightState, lightId: String, frame: FramePacket?,
              appliedDraftSeq: UInt64, stateRevision: UInt64, permit: ArchiveCommitPermit) async throws -> CapturedSnapshot {
        guard map.anchors.contains(where: { $0.name == light.anchorName }) else {
            throw RelightError(code: "MAP_ANCHOR_MISSING", message: "The world map does not contain the saved light anchor.")
        }
        // Preserve the exact acknowledged document pose/base/height. ARKit may refine
        // its anchor when relocalizing, which is published as a later anchor event.
        let savedLight = light
        let mapData = try NSKeyedArchiver.archivedData(withRootObject: map, requiringSecureCoding: true)
        var reference: Data?
        if let frame, let mapping = ReferenceImageMapping.make(
            imageSize: CGSize(width: frame.geometry.imageWidth, height: frame.geometry.imageHeight),
            imageToDisplay: frame.displayTransform) {
            let context = CIContext(options: [.useSoftwareRenderer: true])
            let source = CIImage(cvPixelBuffer: frame.image).transformed(by: mapping.sourceToReference)
            if let cg = context.createCGImage(source, from: CGRect(origin: .zero, size: mapping.size)) {
                reference = UIImage(cgImage: cg).jpegData(compressionQuality: 0.7)
            }
        }
        let mapId = UUID().uuidString.lowercased()
        let directory = try archives.directory(for: mapId)
        let lightSnapshot = savedLight.snapshot(lightId: lightId)
        let snapshot = CapturedSnapshot(mapId: mapId, lights: [lightSnapshot],
            appliedDraftSeq: appliedDraftSeq, stateRevision: stateRevision,
            createdAt: ISO8601DateFormatter().string(from: Date()),
            referenceImageUri: reference == nil ? nil : directory.appendingPathComponent("reference.jpg").absoluteString,
            mapAssetRefs: MapAssetRefs(worldMapAssetId: "relight-map://\(mapId)/world-map",
                                      mapPreviewAssetId: reference == nil ? nil : "relight-map://\(mapId)/reference"))
        try await archives.save(SceneArchive(version: 1, snapshot: snapshot, worldMap: mapData,
            light: ArchivedLight(nativeId: savedLight.id, snapshot: lightSnapshot), referenceJPEG: reference), permit: permit)
        return snapshot
    }

    func load(mapId: String) async throws -> LoadedScene {
        let archive = try await archives.load(mapId: mapId)
        guard let map = try NSKeyedUnarchiver.unarchivedObject(ofClass: ARWorldMap.self, from: archive.worldMap) else {
            throw RelightError(code: "CORRUPT_MAP", message: "The saved AR world map could not be decoded.")
        }
        let s = archive.light.snapshot
        let rgb = s.colorLinearRGB
        guard rgb.count == 3 else { throw RelightError(code: "CORRUPT_MAP", message: "Saved light color is invalid.") }
        var light = LightState(basePosition: SIMD3(s.basePositionM.x, s.basePositionM.y, s.basePositionM.z))
        light.id = archive.light.nativeId
        light.height = s.heightM; light.color = SIMD3(rgb[0], rgb[1], rgb[2]); light.intensity = s.intensityScale
        guard map.anchors.contains(where: { $0.name == light.anchorName }) else {
            throw RelightError(code: "MAP_ANCHOR_MISSING", message: "The saved AR world map is missing its lamp anchor.")
        }
        return LoadedScene(map: map, light: light, lightId: s.lightId, referenceJPEG: archive.referenceJPEG)
    }
    /// Read only native-owned archive files. No arbitrary path is accepted across the bridge.
    func archiveFiles(mapId: String) async throws -> [String: Any] {
        let archive = try await archives.load(mapId: mapId)
        let directory = try archives.directory(for: mapId)
        func describe(_ url: URL) throws -> [String: Any] {
            let handle = try FileHandle(forReadingFrom: url)
            defer { try? handle.close() }
            var hash = SHA256()
            var size = 0
            while let chunk = try handle.read(upToCount: 1024 * 1024), !chunk.isEmpty {
                hash.update(data: chunk)
                size += chunk.count
            }
            return ["uri": url.absoluteString, "byteSize": size,
                    "sha256": hash.finalize().map { String(format: "%02x", $0) }.joined()]
        }
        func expectedHash(_ data: Data) -> String {
            SHA256.hash(data: data).map { String(format: "%02x", $0) }.joined()
        }
        let world = try describe(directory.appendingPathComponent("world-map.archive"))
        guard world["sha256"] as? String == expectedHash(archive.worldMap) else {
            throw RelightError(code: "CORRUPT_MAP", message: "Exported world map does not match its immutable archive.")
        }
        var result: [String: Any] = ["mapId": archive.snapshot.mapId, "worldMap": world]
        if let reference = archive.referenceJPEG {
            let preview = try describe(directory.appendingPathComponent("reference.jpg"))
            guard preview["sha256"] as? String == expectedHash(reference) else {
                throw RelightError(code: "CORRUPT_MAP", message: "Exported preview does not match its immutable archive.")
            }
            result["preview"] = preview
        }
        return result
    }
    func latestSnapshot() async throws -> CapturedSnapshot? { try await archives.latestSnapshot() }
}

extension LightState {
    func snapshot(lightId: String) -> LightSnapshot {
        let world = worldPosition
        let color = [color.x, color.y, color.z]
        return LightSnapshot(lightId: lightId, pose: LightPose(positionM: PositionM(x: world.x, y: world.y, z: world.z),
            orientationQuat: [0, 0, 0, 1]), colorInputRGB: color, intensityScale: intensity,
            colorLinearRGB: color, basePositionM: PositionM(x: basePosition.x, y: basePosition.y, z: basePosition.z), heightM: height)
    }
}
