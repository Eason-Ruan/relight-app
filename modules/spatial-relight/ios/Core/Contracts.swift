import Foundation
import CoreVideo
import Metal
import simd

enum RenderMode: Int, CaseIterable, Identifiable {
    case camera, relight, depth, normals
    var id: Int { rawValue }
    var title: String { ["原图", "补光", "深度", "法线"][rawValue] }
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
    let geometry: FrameGeometry
    let image: CVPixelBuffer
    /// Image normalized UV -> displayed normalized UV, from ARFrame.displayTransform.
    let displayTransform: CGAffineTransform
    /// AR projection * orientation-specific view * physical cameraToWorld.
    /// Multiply by inverse(cameraToWorld) to get the displayed view-projection.
    let projection: simd_float4x4
    let trackingNormal: Bool
    let calibration: CalibrationPatch?
}

struct CalibrationPatch: Sendable {
    let anchorID: UUID
    let center: SIMD3<Float>
    let normal: SIMD3<Float>
    let tangent: SIMD3<Float>
    let bitangent: SIMD3<Float>
    let halfExtent: Float
}

/// The only production inference model. Geometry still supports affine disparity for archived math tests.
enum DepthModelKind: String, CaseIterable, Identifiable, Sendable {
    case da3
    var id: String { rawValue }
    var title: String { "DA3-Small · 336×252" }
    var resourceName: String { "DA3Small" }
    var inputSize: SIMD2<Int> { SIMD2(336, 252) }
}

enum DepthSemantics: Sendable {
    case relativeDepth, affineDisparity
}

struct RawDepth: Sendable {
    let width: Int
    let height: Int
    let values: [Float]
    let confidence: [Float]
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
    var anchorName: String { "relight-lamp-\(id.uuidString)" }
    var basePosition: SIMD3<Float>
    var height: Float = 0.6
    var color: SIMD3<Float> = SIMD3(1, 0.88, 0.72)
    var intensity: Float = 1.0
    var worldPosition: SIMD3<Float> { basePosition + SIMD3(0, height, 0) }
}

struct RenderState: @unchecked Sendable {
    var frame: FramePacket?
    var depth: DepthSnapshot?
    var light: LightState?
    var mode: RenderMode = .relight
    var epoch: UInt64 = 0
    var lightingEnabled = true
    var depthRevision: UInt64 = 0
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
