import ARKit
import CryptoKit
import CoreImage
import Foundation
import UIKit

struct LoadedScene: @unchecked Sendable {
    let map: ARWorldMap?
    let lights: [LightState]
    let referenceJPEG: Data?
    let sourceAssetId: String?
    var ambientExposure: Double = 0.5
    /// Source compatibility for the former single-light runtime.
    var light: LightState { lights[0] }
    var lightId: String { lights[0].lightId }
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
        var legacy = light; legacy.lightId = lightId
        return try await save(map: map, lights: [legacy], frame: frame,
                              appliedDraftSeq: appliedDraftSeq, stateRevision: stateRevision, permit: permit)
    }
    func save(map: ARWorldMap?, lights: [LightState], frame: FramePacket?, sourceAssetId: String? = nil,
              appliedDraftSeq: UInt64, stateRevision: UInt64, ambientExposure: Double = 0.5, permit: ArchiveCommitPermit) async throws -> CapturedSnapshot {
        _ = try SceneAppearance.ambient(ambientExposure)
        guard lights.filter(\.enabled).count <= 8, Set(lights.map(\.id)).count == lights.count,
              Set(lights.map(\.lightId)).count == lights.count else {
            throw RelightError(code: "INVALID_LIGHTS", message: "Saved lights require unique IDs and at most eight enabled emitters.")
        }
        let mapData: Data
        if let map {
            guard lights.allSatisfy({ light in light.space == "arWorld" && map.anchors.contains(where: { $0.name == light.anchorName }) }) else {
                throw RelightError(code: "MAP_ANCHOR_MISSING", message: "The world map does not contain every saved light anchor.")
            }
            mapData = try NSKeyedArchiver.archivedData(withRootObject: map, requiringSecureCoding: true)
        } else {
            guard let sourceAssetId, !sourceAssetId.isEmpty, lights.allSatisfy({ $0.space == "imageUV" }) else {
                throw RelightError(code: "INVALID_IMAGE_SCENE", message: "Image snapshots require a source asset and image-space lights.")
            }
            mapData = Data()
        }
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
        let archiveId = UUID().uuidString.lowercased()
        let directory = try archives.directory(for: archiveId)
        let snapshots = lights.map { $0.snapshot(lightId: $0.lightId) }
        let snapshot = CapturedSnapshot(mapId: map == nil ? nil : archiveId, lights: snapshots,
            appliedDraftSeq: appliedDraftSeq, stateRevision: stateRevision,
            createdAt: ISO8601DateFormatter().string(from: Date()),
            referenceImageUri: reference == nil ? nil : directory.appendingPathComponent("reference.jpg").absoluteString,
            mapAssetRefs: map == nil ? nil : MapAssetRefs(worldMapAssetId: "relight-map://\(archiveId)/world-map",
                                      mapPreviewAssetId: reference == nil ? nil : "relight-map://\(archiveId)/reference"),
            sourceAssetId: sourceAssetId, ambientExposure: ambientExposure)
        let archived = zip(lights, snapshots).map { ArchivedLight(nativeId: $0.0.id, snapshot: $0.1) }
        try await archives.save(SceneArchive(version: 2, snapshot: snapshot, worldMap: mapData,
            lights: archived, referenceJPEG: reference, archiveId: archiveId), permit: permit)
        return snapshot
    }

    func load(mapId: String) async throws -> LoadedScene {
        let archive = try await archives.load(mapId: mapId)
        let map: ARWorldMap?
        if archive.worldMap.isEmpty { map = nil }
        else {
            guard let decoded = try NSKeyedUnarchiver.unarchivedObject(ofClass: ARWorldMap.self, from: archive.worldMap) else {
                throw RelightError(code: "CORRUPT_MAP", message: "The saved AR world map could not be decoded.")
            }
            map = decoded
        }
        let lights = try archive.lights.map { saved -> LightState in
            let s = saved.snapshot, rgb = s.colorLinearRGB
            guard rgb.count == 3, rgb.allSatisfy(\.isFinite) else {
                throw RelightError(code: "CORRUPT_MAP", message: "Saved light color is invalid.")
            }
            var light = LightState(basePosition: SIMD3(s.basePositionM.x, s.basePositionM.y, s.basePositionM.z))
            light.id = saved.nativeId; light.lightId = s.lightId; light.space = s.space
            light.height = s.heightM; light.color = SIMD3(rgb[0], rgb[1], rgb[2]); light.intensity = s.intensityScale
            light.aimTarget = s.aimTarget; light.kind = s.kind; light.enabled = s.enabled; light.orientationQuat = s.pose.orientationQuat
            light.areaWidth = s.areaWidth; light.areaHeight = s.areaHeight; light.softness = s.softness; light.coneAngleDeg = s.coneAngleDeg
            light.colorMode = s.colorMode; light.colorTemperatureK = s.colorTemperatureK
            light.u = s.pose.u ?? 0.5; light.v = s.pose.v ?? 0.5; light.zPreview = s.pose.zPreview ?? 0.6
            if let map, !map.anchors.contains(where: { $0.name == light.anchorName }) {
                throw RelightError(code: "MAP_ANCHOR_MISSING", message: "The saved AR world map is missing a lamp anchor.")
            }
            return light
        }
        return LoadedScene(map: map, lights: lights, referenceJPEG: archive.referenceJPEG, sourceAssetId: archive.snapshot.sourceAssetId, ambientExposure: try SceneAppearance.ambient(archive.snapshot.ambientExposure) ?? 0.5)
    }
    /// Read only native-owned archive files. No arbitrary path is accepted across the bridge.
    func archiveFiles(mapId: String) async throws -> [String: Any] {
        let archive = try await archives.load(mapId: mapId)
        let directory = try archives.directory(for: mapId)
        func describe(_ url: URL) throws -> [String: Any] {
            let handle = try FileHandle(forReadingFrom: url)
            defer { try? handle.close() }
            var hash = SHA256(), size = 0
            while let chunk = try handle.read(upToCount: 1024 * 1024), !chunk.isEmpty {
                hash.update(data: chunk); size += chunk.count
            }
            return ["uri": url.absoluteString, "byteSize": size,
                    "sha256": hash.finalize().map { String(format: "%02x", $0) }.joined()]
        }
        func expectedHash(_ data: Data) -> String { SHA256.hash(data: data).map { String(format: "%02x", $0) }.joined() }
        var result: [String: Any] = ["archiveId": archive.archiveId ?? mapId]
        if !archive.worldMap.isEmpty {
            let world = try describe(directory.appendingPathComponent("world-map.archive"))
            guard world["sha256"] as? String == expectedHash(archive.worldMap) else {
                throw RelightError(code: "CORRUPT_MAP", message: "Exported world map does not match its immutable archive.")
            }
            result["mapId"] = archive.snapshot.mapId; result["worldMap"] = world
        }
        if let source = archive.snapshot.sourceAssetId { result["sourceAssetId"] = source }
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
        let world = worldPosition, color = [color.x, color.y, color.z]
        var pose = LightPose(positionM: space == "arWorld" ? PositionM(x: world.x, y: world.y, z: world.z) : nil,
                             orientationQuat: orientationQuat)
        if space == "imageUV" { pose.u = u; pose.v = v; pose.zPreview = zPreview }
        var snapshot = LightSnapshot(lightId: lightId, space: space, pose: pose, colorMode: colorMode,
            colorInputRGB: color, intensityScale: intensity, colorLinearRGB: color,
            basePositionM: PositionM(x: basePosition.x, y: basePosition.y, z: basePosition.z), heightM: height)
        snapshot.aimTarget = aimTarget; snapshot.kind = kind; snapshot.enabled = enabled; snapshot.areaWidth = areaWidth; snapshot.areaHeight = areaHeight
        snapshot.softness = softness; snapshot.coneAngleDeg = coneAngleDeg; snapshot.colorTemperatureK = colorTemperatureK
        return snapshot
    }
}
