import Foundation

struct RelightError: LocalizedError, Sendable {
    let code: String
    let message: String
    var recoverable = true
    var errorDescription: String? { message }
    var dictionary: [String: Any] { ["code": code, "message": message, "recoverable": recoverable] }
}

struct CommandContext: Sendable {
    let sessionId: String
    let sceneEpoch: UInt64
    let requestId: String
    init(_ value: [String: Any]) throws {
        guard let session = value["sessionId"] as? String, !session.isEmpty,
              let epoch = value["sceneEpoch"] as? NSNumber,
              epoch.doubleValue >= 0, epoch.doubleValue <= 9_007_199_254_740_991,
              epoch.doubleValue.rounded() == epoch.doubleValue,
              let request = value["requestId"] as? String, !request.isEmpty else {
            throw RelightError(code: "INVALID_CONTEXT", message: "A sessionId, integer sceneEpoch and requestId are required.")
        }
        sessionId = session; sceneEpoch = epoch.uint64Value; requestId = request
    }
}

/// Separates the stable bridge identity from generations used to invalidate pipeline work.
struct RuntimeVersions: Sendable {
    let sessionId: String
    let sceneEpoch: UInt64
    private(set) var processingEpoch: UInt64 = 1
    private(set) var stateRevision: UInt64 = 0
    private(set) var eventSeq: UInt64 = 0
    private(set) var appliedDraftSeq: UInt64 = 0
    private(set) var latestDraftSeq: UInt64 = 0
    private(set) var closed = false

    func validate(_ context: CommandContext) throws {
        guard context.sessionId == sessionId, context.sceneEpoch == sceneEpoch else {
            throw RelightError(code: "STALE_SESSION", message: "The command belongs to an obsolete scene.")
        }
        guard !closed else { throw RelightError(code: "SESSION_CLOSED", message: "This scene is closed.") }
    }
    mutating func requestDraft(_ sequence: UInt64) -> Bool {
        guard sequence > latestDraftSeq else { return false }
        latestDraftSeq = sequence; return true
    }
    mutating func applyDraft(_ sequence: UInt64) { appliedDraftSeq = sequence }
    mutating func commit() { stateRevision += 1; eventSeq += 1 }
    mutating func invalidate() { processingEpoch += 1 }
    mutating func close() { closed = true; invalidate() }
    func accepts(_ epoch: UInt64) -> Bool { !closed && processingEpoch == epoch }
}

struct PositionM: Codable, Equatable, Sendable {
    var x: Float
    var y: Float
    var z: Float
    var dictionary: [String: Any] { ["x": x, "y": y, "z": z] }
}
struct LightPose: Codable, Equatable, Sendable {
    var positionM: PositionM
    var orientationQuat: [Float]
}
struct LightDraft: Codable, Equatable, Sendable {
    var lightId: String
    var space: String
    var pose: LightPose
    var colorMode: String
    var colorInputRGB: [Float]?
    var colorTemperatureK: Float?
    var intensityScale: Float

    func validate() throws {
        guard !lightId.isEmpty, lightId.count <= 128 else { throw RelightError(code: "INVALID_LIGHT", message: "A stable lightId is required.") }
        guard space == "arWorld", colorMode == "rgb", colorTemperatureK == nil else {
            throw RelightError(code: "UNSUPPORTED_LIGHT", message: "This version supports arWorld lights and linear RGB only.")
        }
        guard pose.orientationQuat == [0, 0, 0, 1] else { throw RelightError(code: "UNSUPPORTED_ORIENTATION", message: "Point lights require identity orientation.") }
        guard let rgb = colorInputRGB, rgb.count == 3, rgb.allSatisfy({ $0.isFinite && (0...1).contains($0) }),
              intensityScale.isFinite, (0...20).contains(intensityScale),
              [pose.positionM.x, pose.positionM.y, pose.positionM.z].allSatisfy({ $0.isFinite && abs($0) <= 1000 }) else {
            throw RelightError(code: "INVALID_LIGHT", message: "Light position, linear RGB and intensity must contain finite values in range.")
        }
    }
}
struct LightSnapshot: Codable, Equatable, Sendable {
    var lightId: String
    var space = "arWorld"
    var pose: LightPose
    var colorMode = "rgb"
    var colorInputRGB: [Float]
    var intensityScale: Float
    var colorLinearRGB: [Float]
    var colorTransformVersion = "linear-srgb-v1"
    var basePositionM: PositionM
    var heightM: Float

    var dictionary: [String: Any] {
        ["lightId": lightId, "space": space,
         "pose": ["positionM": pose.positionM.dictionary, "orientationQuat": pose.orientationQuat],
         "colorMode": colorMode, "colorInputRGB": colorInputRGB, "intensityScale": intensityScale,
         "colorLinearRGB": colorLinearRGB, "colorTransformVersion": colorTransformVersion,
         "basePositionM": basePositionM.dictionary, "heightM": heightM]
    }
}
struct MapAssetRefs: Codable, Equatable, Sendable {
    let worldMapAssetId: String
    let mapPreviewAssetId: String?
}
struct CapturedSnapshot: Codable, Equatable, Sendable {
    var schemaVersion = 1
    let mapId: String
    let lights: [LightSnapshot]
    let appliedDraftSeq: UInt64
    let stateRevision: UInt64
    let createdAt: String
    let referenceImageUri: String?
    let mapAssetRefs: MapAssetRefs
    var dictionary: [String: Any] {
        var refs: [String: Any] = ["worldMapAssetId": mapAssetRefs.worldMapAssetId]
        if let preview = mapAssetRefs.mapPreviewAssetId { refs["mapPreviewAssetId"] = preview }
        var result: [String: Any] = ["schemaVersion": schemaVersion, "mapId": mapId,
            "lights": lights.map(\.dictionary), "appliedDraftSeq": appliedDraftSeq,
            "stateRevision": stateRevision, "createdAt": createdAt, "mapAssetRefs": refs]
        if let uri = referenceImageUri { result["referenceImageUri"] = uri }
        return result
    }
}
