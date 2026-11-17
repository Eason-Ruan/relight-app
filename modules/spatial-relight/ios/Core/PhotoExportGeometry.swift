import Foundation

/// Pixel-exact whole-image tiles. Neither output size nor tile size changes the
/// relative image-space geometry consumed by the lighting shader.
enum PhotoExportGeometry {
    static let tileEdge = 1024
    static func outputSize(width: Int, height: Int, small: Bool) -> SIMD2<Int> {
        let scale = small ? min(1, 2048 / Double(max(width, height))) : 1
        return SIMD2(max(1, Int((Double(width) * scale).rounded())),
                     max(1, Int((Double(height) * scale).rounded())))
    }
    static func tiles(size: SIMD2<Int>, edge: Int = tileEdge) -> [CGRect] {
        guard size.x > 0, size.y > 0, edge > 0 else { return [] }
        return stride(from: 0, to: size.y, by: edge).flatMap { y in
            stride(from: 0, to: size.x, by: edge).map { x in
                CGRect(x: x, y: y, width: min(edge, size.x - x), height: min(edge, size.y - y))
            }
        }
    }
    static func colorRect(tile: CGRect, size: SIMD2<Int>) -> CGRect {
        // One-pixel gutters preserve bilinear samples at a neighboring tile edge.
        tile.insetBy(dx: -1, dy: -1).intersection(CGRect(x: 0, y: 0, width: size.x, height: size.y))
    }
}
