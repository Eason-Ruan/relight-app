import Foundation
import CoreFoundation

struct RelightError: LocalizedError, Sendable {
    let code: String
    let message: String
    var recoverable = true
    var errorDescription: String? { message }
    var dictionary: [String: Any] { ["code": code, "message": message, "recoverable": recoverable] }
}

/// Shared by the published save state and the capture command. ARKit's
/// extending state already contains a usable map of recently visited areas.
enum WorldMapSavePolicy {
    static func canSave(mapping: String, trackingNormal: Bool,
                        restoring: Bool, restoreTimedOut: Bool) -> Bool {
        trackingNormal && (mapping == "extending" || mapping == "mapped") &&
            !restoring && !restoreTimedOut
    }
}

/// Native validation shared by preview commands and atomic document drafts.
enum SceneAppearance {
    static let defaultAmbientExposure: Double = 0.5
    static func ambient(_ value: Double?) throws -> Double? {
        guard let value else { return nil }
        guard value.isFinite, (0...1.2).contains(value) else {
            throw RelightError(code:"INVALID_APPEARANCE",message:"Ambient exposure must be a finite number in 0...1.2.")
        }
        return value
    }
    static func parseAmbient(_ value: Any?) throws -> Double? {
        guard let value else { return nil }
        guard let number = value as? NSNumber, CFGetTypeID(number) != CFBooleanGetTypeID() else {
            throw RelightError(code:"INVALID_APPEARANCE",message:"Ambient exposure must be a number.")
        }
        return try ambient(number.doubleValue)
    }
    static func parseBulbs(_ value: Any?) throws -> Bool? {
        guard let value else { return nil }
        guard let number = value as? NSNumber, CFGetTypeID(number) == CFBooleanGetTypeID() else {
            throw RelightError(code:"INVALID_APPEARANCE",message:"showBulbs must be a boolean.")
        }
        return number.boolValue
    }
    static func parseBulbDisplayMode(_ value: Any?) throws -> BulbDisplayMode? {
        guard let value else { return nil }
        guard let string = value as? String, let mode = BulbDisplayMode(rawValue: string) else {
            throw RelightError(code:"INVALID_APPEARANCE",message:"bulbDisplayMode must be body, outline or hidden.")
        }
        return mode
    }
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
    mutating func commit(documentChanged: Bool = true) { if documentChanged { stateRevision += 1 }; eventSeq += 1 }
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
    var positionM: PositionM? = nil
    var orientationQuat: [Float] = [0,0,0,1]
    var u: Float? = nil
    var v: Float? = nil
    var zPreview: Float? = nil
}
struct LightDraft: Codable, Equatable, Sendable {
    var lightId: String
    var space: String
    var pose: LightPose
    var colorMode: String
    var colorInputRGB: [Float]?
    var colorTemperatureK: Float?
    var intensityScale: Float
    var kind = "point"
    var enabled = true
    var areaWidth: Float = 0.6
    var areaHeight: Float = 0.4
    var softness: Float = 0.5
    var coneAngleDeg: Float = 45
    var aimTarget: PositionM? = nil

    func validate() throws {
        guard !lightId.isEmpty, lightId.count <= 128 else { throw RelightError(code: "INVALID_LIGHT", message: "A stable lightId is required.") }
        guard ["point","area","spot"].contains(kind), ["arWorld","imageUV"].contains(space) else {
            throw RelightError(code: "UNSUPPORTED_LIGHT", message: "Supported lights are point, area and spot in arWorld or imageUV.")
        }
        if let target = aimTarget, ![target.x,target.y,target.z].allSatisfy(\.isFinite) {
            throw RelightError(code:"INVALID_AIM",message:"Aim target must contain finite x/y/z coordinates.")
        }
        let q = pose.orientationQuat
        guard q.count == 4, q.allSatisfy(\.isFinite), abs(q.reduce(0) { $0 + $1*$1 } - 1) <= 0.01 else {
            throw RelightError(code: "UNSUPPORTED_ORIENTATION", message: "Light orientation must be a finite normalized quaternion.")
        }
        if space == "arWorld" {
            guard pose.u == nil, pose.v == nil, pose.zPreview == nil, let p = pose.positionM, [p.x,p.y,p.z].allSatisfy({ $0.isFinite && abs($0) <= 1000 }) else {
                throw RelightError(code: "INVALID_LIGHT", message: "arWorld lights require a finite positionM.")
            }
        } else {
            guard pose.positionM == nil, let u = pose.u, let v = pose.v, let z = pose.zPreview,
                  u.isFinite, v.isFinite, PhotoLightDepth.contains(z) else {
                throw RelightError(code: "INVALID_LIGHT", message: "imageUV lights require finite u/v and signed zPreview in -0.66...2.")
            }
        }
        if colorMode == "rgb" {
            guard colorTemperatureK == nil, let rgb = colorInputRGB, rgb.count == 3, rgb.allSatisfy({ $0.isFinite && (0...1).contains($0) }) else {
                throw RelightError(code: "INVALID_LIGHT", message: "Linear RGB values must be finite and in 0...1.")
            }
        } else if colorMode == "temperature" {
            guard colorInputRGB == nil, let kelvin = colorTemperatureK, kelvin.isFinite, (2700...8000).contains(kelvin) else {
                throw RelightError(code: "INVALID_LIGHT", message: "Color temperature must be between 2700 and 8000 K.")
            }
        } else { throw RelightError(code: "UNSUPPORTED_LIGHT", message: "Unknown light color mode.") }
        let range: ClosedRange<Float> = space == "arWorld" ? 0.05...2 : 0.02...1
        guard intensityScale.isFinite, (0...4).contains(intensityScale),
              areaWidth.isFinite, areaHeight.isFinite, range.contains(areaWidth), range.contains(areaHeight),
              softness.isFinite, (0...1).contains(softness), coneAngleDeg.isFinite, (5...120).contains(coneAngleDeg) else {
            throw RelightError(code: "INVALID_LIGHT", message: "Light intensity, dimensions, softness or cone angle is out of range.")
        }
    }
    /// Validate field presence before decoding applies compatibility defaults. This
    /// boundary is for external v2 drafts; persisted v1/internal snapshots stay readable.
    static func validateBridgeFields(_ values: [[String:Any]]) throws {
        let shapeFields:Set<String>=["areaWidth","areaHeight","softness","coneAngleDeg"]
        for value in values {
            if let supplied=value["kind"],!(supplied is String) {throw RelightError(code:"INVALID_LIGHT",message:"Light kind must be a string.")}
            if let supplied=value["enabled"] {
                guard let number=supplied as? NSNumber,CFGetTypeID(number)==CFBooleanGetTypeID() else {
                    throw RelightError(code:"INVALID_LIGHT",message:"Light enabled must be a boolean.")
                }
            }
            for field in shapeFields where value[field] != nil {
                guard let number=value[field] as? NSNumber,CFGetTypeID(number) != CFBooleanGetTypeID(),number.doubleValue.isFinite else {
                    throw RelightError(code:"INVALID_LIGHT",message:"Light shape parameters must be finite numbers.")
                }
            }
            let kind=value["kind"] as? String ?? "point"
            let allowed:Set<String>
            switch kind {
            case "point":allowed=[]
            case "area":allowed=["areaWidth","areaHeight","softness"]
            case "spot":allowed=["softness","coneAngleDeg"]
            default:throw RelightError(code:"UNSUPPORTED_LIGHT",message:"Unknown light kind.")
            }
            guard shapeFields.subtracting(allowed).allSatisfy({value[$0] == nil}) else {
                throw RelightError(code:"INVALID_LIGHT",message:"Light shape fields do not match its kind.")
            }
            if let pose=value["pose"] as? [String:Any] {
                let forbidden=value["space"] as? String == "imageUV" ? ["positionM"] : ["u","v","zPreview"]
                guard forbidden.allSatisfy({pose[$0] == nil}) else {
                    throw RelightError(code:"INVALID_LIGHT",message:"Pose fields do not match the light space.")
                }
            }
            if value["colorMode"] as? String == "temperature", value["colorInputRGB"] != nil {
                throw RelightError(code:"INVALID_LIGHT",message:"Temperature lights must not also specify RGB.")
            }
            if value["colorMode"] as? String == "rgb", value["colorTemperatureK"] != nil {
                throw RelightError(code:"INVALID_LIGHT",message:"RGB lights must not also specify temperature.")
            }
        }
    }
    static func validateCollection(_ drafts: [LightDraft], space: String? = nil) throws {
        guard Set(drafts.map(\.lightId)).count == drafts.count else {
            throw RelightError(code: "DUPLICATE_LIGHT", message: "Light identifiers must be unique.")
        }
        guard drafts.filter(\.enabled).count <= 8 else {
            throw RelightError(code: "MAX_LIGHTS_EXCEEDED", message: "A scene supports at most eight enabled lights.")
        }
        for draft in drafts {
            try draft.validate()
            if let space, draft.space != space { throw RelightError(code: "UNSUPPORTED_LIGHT", message: "Light space does not match this scene.") }
        }
    }
    var linearRGB: [Float] {
        if colorMode == "rgb" { return colorInputRGB ?? [1,1,1] }
        // Approximate black-body chromaticity in encoded sRGB, then linearize once.
        let t = Double(colorTemperatureK ?? 6500) / 100
        let r = t <= 66 ? 255 : 329.698727446 * pow(t-60,-0.1332047592)
        let g = t <= 66 ? 99.4708025861 * log(t)-161.1195681661 : 288.1221695283 * pow(t-60,-0.0755148492)
        let b = t >= 66 ? 255 : (t <= 19 ? 0 : 138.5177312231 * log(t-10)-305.0447927307)
        return [r,g,b].map { encoded in
            let c = Float(min(255,max(0,encoded))/255)
            return c <= 0.04045 ? c/12.92 : pow((c+0.055)/1.055,2.4)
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
    var kind = "point"
    var enabled = true
    var areaWidth: Float = 0.6
    var areaHeight: Float = 0.4
    var softness: Float = 0.5
    var coneAngleDeg: Float = 45
    var aimTarget: PositionM? = nil
    var colorTemperatureK: Float? = nil

    var dictionary: [String: Any] {
        var poseValue: [String: Any] = ["orientationQuat": pose.orientationQuat]
        if space == "imageUV" {
            poseValue["u"] = pose.u; poseValue["v"] = pose.v; poseValue["zPreview"] = pose.zPreview
        } else { poseValue["positionM"] = pose.positionM?.dictionary }
        var value: [String: Any] = ["lightId": lightId, "space": space, "pose": poseValue,
            "kind": kind,"enabled": enabled,
            "colorMode": colorMode,"intensityScale": intensityScale,
            "colorLinearRGB": colorLinearRGB,"colorTransformVersion": colorTransformVersion]
        if let aimTarget { value["aimTarget"] = aimTarget.dictionary }
        if kind == "area" { value["areaWidth"] = areaWidth; value["areaHeight"] = areaHeight; value["softness"] = softness }
        else if kind == "spot" { value["coneAngleDeg"] = coneAngleDeg; value["softness"] = softness }
        if colorMode == "temperature" { value["colorTemperatureK"] = colorTemperatureK }
        else { value["colorInputRGB"] = colorInputRGB }
        if space == "arWorld" { value["basePositionM"] = basePositionM.dictionary; value["heightM"] = heightM }
        return value
    }
}

// Missing extension fields in v1 documents decode to the original point-light behavior.
extension LightPose {
    enum CodingKeys: String, CodingKey { case positionM,orientationQuat,u,v,zPreview }
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.init(positionM: try c.decodeIfPresent(PositionM.self,forKey:.positionM),
            orientationQuat: try c.decodeIfPresent([Float].self,forKey:.orientationQuat) ?? [0,0,0,1],
            u: try c.decodeIfPresent(Float.self,forKey:.u), v: try c.decodeIfPresent(Float.self,forKey:.v),
            zPreview: try c.decodeIfPresent(Float.self,forKey:.zPreview))
    }
}
extension LightDraft {
    enum CodingKeys: String, CodingKey { case lightId,space,pose,colorMode,colorInputRGB,colorTemperatureK,intensityScale,kind,enabled,areaWidth,areaHeight,softness,coneAngleDeg,aimTarget }
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self), space = try c.decode(String.self,forKey:.space)
        self.init(lightId: try c.decode(String.self,forKey:.lightId), space: space,
            pose: try c.decode(LightPose.self,forKey:.pose), colorMode: try c.decode(String.self,forKey:.colorMode),
            colorInputRGB: try c.decodeIfPresent([Float].self,forKey:.colorInputRGB), colorTemperatureK: try c.decodeIfPresent(Float.self,forKey:.colorTemperatureK),
            intensityScale: try c.decode(Float.self,forKey:.intensityScale), kind: try c.decodeIfPresent(String.self,forKey:.kind) ?? "point",
            enabled: try c.decodeIfPresent(Bool.self,forKey:.enabled) ?? true,
            areaWidth: try c.decodeIfPresent(Float.self,forKey:.areaWidth) ?? (space == "imageUV" ? 0.3 : 0.6),
            areaHeight: try c.decodeIfPresent(Float.self,forKey:.areaHeight) ?? (space == "imageUV" ? 0.2 : 0.4),
            softness: try c.decodeIfPresent(Float.self,forKey:.softness) ?? 0.5,
            coneAngleDeg: try c.decodeIfPresent(Float.self,forKey:.coneAngleDeg) ?? 45,
            aimTarget: try c.decodeIfPresent(PositionM.self,forKey:.aimTarget))
    }
}
extension LightSnapshot {
    enum CodingKeys: String, CodingKey { case lightId,space,pose,colorMode,colorInputRGB,colorTemperatureK,intensityScale,colorLinearRGB,colorTransformVersion,basePositionM,heightM,kind,enabled,areaWidth,areaHeight,softness,coneAngleDeg,aimTarget }
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self), space = try c.decodeIfPresent(String.self,forKey:.space) ?? "arWorld"
        let rgb = try c.decodeIfPresent([Float].self,forKey:.colorInputRGB) ?? c.decode([Float].self,forKey:.colorLinearRGB)
        self.init(lightId: try c.decode(String.self,forKey:.lightId), space: space, pose: try c.decode(LightPose.self,forKey:.pose),
            colorMode: try c.decodeIfPresent(String.self,forKey:.colorMode) ?? "rgb", colorInputRGB: rgb,
            intensityScale: try c.decode(Float.self,forKey:.intensityScale), colorLinearRGB: try c.decode([Float].self,forKey:.colorLinearRGB),
            colorTransformVersion: try c.decodeIfPresent(String.self,forKey:.colorTransformVersion) ?? "linear-srgb-v1",
            basePositionM: try c.decodeIfPresent(PositionM.self,forKey:.basePositionM) ?? PositionM(x:0,y:0,z:0),
            heightM: try c.decodeIfPresent(Float.self,forKey:.heightM) ?? 0,
            kind: try c.decodeIfPresent(String.self,forKey:.kind) ?? "point", enabled: try c.decodeIfPresent(Bool.self,forKey:.enabled) ?? true,
            areaWidth: try c.decodeIfPresent(Float.self,forKey:.areaWidth) ?? (space == "imageUV" ? 0.3 : 0.6),
            areaHeight: try c.decodeIfPresent(Float.self,forKey:.areaHeight) ?? (space == "imageUV" ? 0.2 : 0.4),
            softness: try c.decodeIfPresent(Float.self,forKey:.softness) ?? 0.5, coneAngleDeg: try c.decodeIfPresent(Float.self,forKey:.coneAngleDeg) ?? 45,
            aimTarget: try c.decodeIfPresent(PositionM.self,forKey:.aimTarget),
            colorTemperatureK: try c.decodeIfPresent(Float.self,forKey:.colorTemperatureK))
    }
}
struct MapAssetRefs: Codable, Equatable, Sendable {
    let worldMapAssetId: String
    let mapPreviewAssetId: String?
}
struct CapturedSnapshot: Codable, Equatable, Sendable {
    var schemaVersion = 2
    let mapId: String?
    let lights: [LightSnapshot]
    let appliedDraftSeq: UInt64
    let stateRevision: UInt64
    let createdAt: String
    let referenceImageUri: String?
    let mapAssetRefs: MapAssetRefs?
    var sourceAssetId: String? = nil
    var ambientExposure: Double? = nil
    var dictionary: [String: Any] {
        var result: [String: Any] = ["schemaVersion": schemaVersion,
            "lights": lights.map(\.dictionary), "appliedDraftSeq": appliedDraftSeq,
            "stateRevision": stateRevision, "createdAt": createdAt,
            "ambientExposure": ambientExposure ?? SceneAppearance.defaultAmbientExposure]
        if let mapId { result["mapId"] = mapId }
        if let refs = mapAssetRefs {
            var value: [String: Any] = ["worldMapAssetId": refs.worldMapAssetId]
            if let preview = refs.mapPreviewAssetId { value["mapPreviewAssetId"] = preview }
            result["mapAssetRefs"] = value
        }
        if let sourceAssetId { result["sourceAssetId"] = sourceAssetId }
        if let uri = referenceImageUri { result["referenceImageUri"] = uri }
        return result
    }
}
