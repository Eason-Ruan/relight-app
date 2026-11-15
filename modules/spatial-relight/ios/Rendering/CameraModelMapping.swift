import Foundation
import CoreGraphics
import simd

/// An upright, aspect-preserving viewport letterboxed into the fixed model image.
/// All affine maps use pixel centers; contentRect uses normalized model-image edges.
struct CameraModelMapping: Sendable {
    let modelToImage: simd_float3x3
    let contentRect: SIMD4<Float>

    static func make(imageSize: SIMD2<Int>, modelSize: SIMD2<Int>,
                     imageToDisplay: simd_float3x3) -> CameraModelMapping? {
        guard imageSize.x > 0, imageSize.y > 0, modelSize.x > 0, modelSize.y > 0,
              abs(simd_determinant(imageToDisplay)) > 0.000001 else { return nil }
        let image = SIMD2<Float>(Float(imageSize.x), Float(imageSize.y))
        let model = SIMD2<Float>(Float(modelSize.x), Float(modelSize.y))
        let inverse = simd_inverse(imageToDisplay)
        // AR displayTransform may include a sensor crop. Its inverse basis lengths
        // recover the actual viewport aspect in sensor pixels, including portrait.
        let horizontal = SIMD2(inverse.columns.0.x * image.x, inverse.columns.0.y * image.y)
        let vertical = SIMD2(inverse.columns.1.x * image.x, inverse.columns.1.y * image.y)
        let aspect = simd_length(horizontal) / simd_length(vertical)
        guard aspect.isFinite, aspect > 0 else { return nil }
        let fitted: SIMD2<Float>
        if aspect >= model.x / model.y { fitted = SIMD2(model.x, model.x / aspect) }
        else { fitted = SIMD2(model.y * aspect, model.y) }
        // Align letterbox edges to pixels. An odd spare pixel goes on the right/bottom.
        let content = SIMD2(min(model.x, max(1, fitted.x.rounded())),
                            min(model.y, max(1, fitted.y.rounded())))
        let origin = SIMD2(floor((model.x - content.x) * 0.5), floor((model.y - content.y) * 0.5))
        let modelPixelToDisplay = simd_float3x3(columns: (
            SIMD3(1 / content.x, 0, 0), SIMD3(0, 1 / content.y, 0),
            SIMD3((0.5 - origin.x) / content.x, (0.5 - origin.y) / content.y, 1)))
        let imageUVToPixel = simd_float3x3(columns: (
            SIMD3(image.x, 0, 0), SIMD3(0, image.y, 0), SIMD3(-0.5, -0.5, 1)))
        let mapping = imageUVToPixel * inverse * modelPixelToDisplay
        guard [mapping.columns.0, mapping.columns.1, mapping.columns.2]
            .allSatisfy({ $0.x.isFinite && $0.y.isFinite && $0.z.isFinite }) else { return nil }
        return CameraModelMapping(modelToImage: mapping,
                                  contentRect: SIMD4(lowHalf: origin / model, highHalf: (origin + content) / model))
    }

    /// Full sensor coverage, upright in the current interface orientation. Strip the
    /// viewport crop/scale from ARKit's display transform before fitting the sensor.
    /// The same immutable mapping is used by WebGPU preprocessing and Swift geometry.
    static func fullFrame(imageSize: SIMD2<Int>, modelSize: SIMD2<Int>,
                          displayTransform: CGAffineTransform) -> CameraModelMapping? {
        let t = displayTransform
        let x = SIMD2(Float(t.a), Float(t.b)), y = SIMD2(Float(t.c), Float(t.d))
        guard simd_length(x) > 0.000001, simd_length(y) > 0.000001 else { return nil }
        let u = simd_normalize(x), v = simd_normalize(y)
        let origin = SIMD2<Float>(repeating: 0.5) - (u + v) * 0.5
        let upright = simd_float3x3(columns: (SIMD3(u, 0), SIMD3(v, 0), SIMD3(origin, 1)))
        return make(imageSize: imageSize, modelSize: modelSize, imageToDisplay: upright)
    }

    /// Bounds in integer model-pixel-center coordinates, not normalized UV.
    func validPixelRect(modelSize: SIMD2<Int>) -> CGRect {
        let width = Float(modelSize.x), height = Float(modelSize.y)
        let x: Float = contentRect.x * width - 0.5
        let y: Float = contentRect.y * height - 0.5
        let validWidth: Float = (contentRect.z - contentRect.x) * width
        let validHeight: Float = (contentRect.w - contentRect.y) * height
        let origin = CGPoint(x: CGFloat(x), y: CGFloat(y))
        let size = CGSize(width: CGFloat(validWidth), height: CGFloat(validHeight))
        return CGRect(origin: origin, size: size)
    }

    func contains(modelPixel: SIMD2<Float>, modelSize: SIMD2<Int>) -> Bool {
        let uv = (modelPixel + 0.5) / SIMD2(Float(modelSize.x), Float(modelSize.y))
        return uv.x >= contentRect.x && uv.y >= contentRect.y &&
            uv.x < contentRect.z && uv.y < contentRect.w
    }
}
