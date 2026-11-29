import Foundation
import CoreVideo
import Metal
import simd

enum RenderMode: Int, CaseIterable, Identifiable {
    case camera, relight, depth, normals, calibration, lightReference
    var id: Int { rawValue }
    var title: String { ["原图", "补光", "深度", "法线", "校准", "灯位参考"][rawValue] }
}

struct FrameGeometry: @unchecked Sendable {
    let id: UInt64
    let timestamp: TimeInterval
    let epoch: UInt64
    let imageWidth: Int
    let imageHeight: Int
    let intrinsics: simd_float3x3
    let cameraToWorld: simd_float4x4
}

struct FramePacket: @unchecked Sendable {
    var reconstructImageKey: String? = nil
    let geometry: FrameGeometry
    let image: CVPixelBuffer
    /// Image normalized UV -> displayed normalized UV, from ARFrame.displayTransform.
    let displayTransform: CGAffineTransform
    /// AR projection * orientation-specific view * physical cameraToWorld.
    /// Multiply by inverse(cameraToWorld) to get the displayed view-projection.
    let projection: simd_float4x4
    let trackingNormal: Bool
    let calibration: CalibrationPatch?
    /// Set only on the displayed product AR packet. Retains its immutable surface for a tap.
    var sampleDisplayedAxialDepth: ((SIMD2<Float>) async -> Float?)? = nil
    /// Bounded same-frame ARKit world feature points for depth scale.
    var reconstructFeaturePoints: [SIMD3<Float>] = []
    var productReconstructAR = false
    var imageMode = false
    var sceneDepth: SensorDepthBuffers? = nil
    var calibrationCandidates: [CalibrationPatch] = []
    var calibrationLocked = false
    var calibrationContinuity: UInt64 = 0
    var selectableOutlines: [[SIMD3<Float>]] = []
    var planeOutlines: [[SIMD3<Float>]] = []
}

struct CalibrationPatch: Sendable {
    let anchorID: UUID
    let center: SIMD3<Float>
    let normal: SIMD3<Float>
    let tangent: SIMD3<Float>
    let bitangent: SIMD3<Float>
    let halfExtent: Float
}

/// Models share the scheduler and renderer; their output semantics remain distinct.
enum DepthModelKind: String, CaseIterable, Identifiable, Sendable {
    case daV2Small, da3, depthartSmall, depthartBase, depthartLarge
    static let defaultModel: Self = .daV2Small
    var id: String { rawValue }
    var isDepthART: Bool { self == .depthartSmall || self == .depthartBase || self == .depthartLarge }
    var usesAffineDisparity: Bool { self != .da3 }
    var backend: String { isDepthART ? "TypeGPU/WebGPU" : "CoreML CPU+ANE" }
    var title: String {
        switch self {
        case .daV2Small: return "Depth Anything V2 Small · 518×392"
        case .da3: return "DA3-Small · 336×252"
        case .depthartSmall: return "DepthART Small · 448×448"
        case .depthartBase: return "DepthART Base · 448×448"
        case .depthartLarge: return "DepthART Large · 448×448"
        }
    }
    var resourceName: String {
        switch self {
        case .daV2Small: return "DepthAnythingV2SmallF16"
        case .da3: return "DA3Small"
        case .depthartSmall: return "depthart-relative-s-448-balanced"
        case .depthartBase: return "depthart-relative-b-448-balanced"
        case .depthartLarge: return "depthart-relative-l-448-balanced"
        }
    }
    var inputSize: SIMD2<Int> { isDepthART ? SIMD2(448, 448) : self == .da3 ? SIMD2(336, 252) : SIMD2(518, 392) }
}

enum DepthSemantics: Sendable {
    case relativeDepth, affineDisparity, metricDepth
}

struct RawDepth: Sendable {
    let width: Int
    let height: Int
    let values: [Float]
    let confidence: [Float]
    /// V2 has no confidence head. Validity is separate from disparity, where zero is valid.
    var validity: [Bool]? = nil
    /// Model pixel coordinates -> original capturedImage pixel coordinates.
    let modelToImage: simd_float3x3
    var semantics: DepthSemantics = .relativeDepth
}

struct SurfaceVertex: Sendable {
    // SIMD4 keeps Swift and Metal layouts identical (32 bytes).
    var position: SIMD4<Float>
    var normal: SIMD4<Float>
}

struct DepthSnapshot: Sendable {
    let source: FrameGeometry
    let width: Int
    let height: Int
    let metricDepth: [Float]
    let confidence: [Float]
    let modelToImage: simd_float3x3
    let scale: Float
    let calibrationResidual: Float
    let vertices: [SurfaceVertex]
    let indices: [UInt32]
    let modelVersion: String
    let inferenceMilliseconds: Double
    var calibrationShift: Float = 0
}

struct LightState: Codable, Sendable {
    var id = UUID()
    var lightId = ""
    var anchorName: String { "relight-lamp-\(id.uuidString)" }
    var basePosition: SIMD3<Float>
    var height: Float = 0.6
    var color: SIMD3<Float> = SIMD3(1, 0.88, 0.72)
    var intensity: Float = 1.0
    var kind = "point"
    var enabled = true
    var aimTarget: PositionM? = nil
    var orientationQuat: [Float] = [0,0,0,1]
    var areaWidth: Float = 0.6
    var areaHeight: Float = 0.4
    var softness: Float = 0.5
    var coneAngleDeg: Float = 45
    var colorMode = "rgb"
    var colorTemperatureK: Float?
    var space = "arWorld"
    var u: Float = 0.5
    var v: Float = 0.5
    var zPreview: Float = 0.6
    var worldPosition: SIMD3<Float> { basePosition + SIMD3(0, height, 0) }
}

/// Appearance belongs to the active native session, never a scene/light revision.
enum RelightLook: String, Sendable { case classic, typegpu }
enum BulbDisplayMode: String, Sendable { case body, outline, hidden }

struct RenderState: @unchecked Sendable {
    var showBulbs = false
    var productPreview = false
    var bulbDisplayMode: BulbDisplayMode?
    var effectiveBulbDisplayMode: BulbDisplayMode { bulbDisplayMode ?? (showBulbs ? .body : .hidden) }
    var drawsBulbBodies: Bool { effectiveBulbDisplayMode == .body && mode == .relight }
    var markerLights: [LightState] {
        // The Metal pass composites the bulb against the reconstructed scene.
        // A second Core Animation path above it would shine through occluders.
        if productPreview && drawsBulbBodies {
            return imageMode ? selectableLights.filter {!(0...1).contains($0.u) || !(0...1).contains($0.v)} : []
        }
        return selectableLights
    }
    var selectableLights: [LightState] {
        if productPreview && mode == .lightReference {
            return imageMode || lightingEnabled ? lights : []
        }
        if imageMode && productPreview {
            guard mode == .relight, effectiveBulbDisplayMode != .hidden, lightingEnabled else { return [] }
            return lights.filter { $0.enabled && $0.intensity > 0 }
        }
        guard productPreview else { return lights }
        guard mode == .relight, showBulbs, lightingEnabled else { return [] }
        return lights.filter { $0.enabled && $0.intensity > 0 }
    }
    var templateLights: [LightState]? = nil
    var templateAmbientExposure: Float? = nil
    var templateCylinder: TemplateCylinder? = nil
    var templateTool = "place"
    /// Rendering is a derived value; anchors and saved documents only read committed lights.
    var renderingState: RenderState {
        var value = self
        if let templateLights { value.lights = templateLights; value.gestureLight = nil }
        if let templateAmbientExposure { value.ambientExposure = templateAmbientExposure }
        return value
    }
    var ambientExposure: Float = 0.5
    var gestureLight: LightState?
    var shownFrame: FramePacket?
    var frame: FramePacket?
    var depth: DepthSnapshot?
    var lights: [LightState] = []
    var activeLightId: String?
    var imageMode = false
    /// Compatibility for old callers; production rendering uses the whole collection.
    var light: LightState? {
        get { lights.first }
        set { lights = newValue.map { [$0] } ?? [] }
    }
    var mode: RenderMode = .relight
    var look: RelightLook = .classic
    var epoch: UInt64 = 0
    var lightingEnabled = true
    var depthRevision: UInt64 = 0
    var selectedCalibration: CalibrationPatch?
    var calibrationLocked = false
    var calibrationContinuity: UInt64 = 0
    var candidateCount = 0
    var calibrationFailures: [UUID: UInt64] = [:]
    var pendingCalibrationID: UUID?
    mutating func beginARSession(epoch: UInt64, lights: [LightState], awaitingRelocalization: Bool) {
        self = RenderState(showBulbs: showBulbs, productPreview: productPreview, bulbDisplayMode: bulbDisplayMode,
                           ambientExposure: ambientExposure, lights: lights, activeLightId: activeLightId,
                           mode: mode, look: look, epoch: epoch, lightingEnabled: !awaitingRelocalization,
                           depthRevision: depthRevision)
    }
    func acceptsDepth(from frame: FramePacket, revision: UInt64) -> Bool {
        epoch == frame.geometry.epoch && depthRevision == revision && lightingEnabled &&
            (frame.imageMode || calibrationContinuity == frame.calibrationContinuity)
    }
}

/// One lock protects small snapshots only. No inference/GPU work occurs under it.
final class FrameExchange: @unchecked Sendable {
    private let lock = NSLock()
    private var state = RenderState()
    func read() -> RenderState { lock.lock(); defer { lock.unlock() }; return state }
    func update(_ body: (inout RenderState) -> Void) {
        lock.lock(); defer { lock.unlock() }; body(&state)
    }
}

struct RendererMetrics: Sendable {
    let timestamp: TimeInterval
    let gpuMilliseconds: Double
    let displayIntervalMilliseconds: Double
    let depthAgeMilliseconds: Double?
    let coverage: Double
    let skipped: Bool
}

struct PreparedCameraInput: @unchecked Sendable {
    let image: CVPixelBuffer
    let modelToImage: simd_float3x3
    /// Valid model pixel-center indices, minimum inclusive, maximum exclusive.
    let validModelRect: CGRect
}

protocol CameraPreprocessing: AnyObject {
    func prepareInput(_ frame: FramePacket, modelSize: SIMD2<Int>,
                      completion: @escaping (Result<PreparedCameraInput, Error>) -> Void)
}
