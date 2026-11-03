import CoreGraphics
import Foundation

/// Maps Core Image's bottom-left pixel coordinates to a saved reference image.
/// ARKit's display transform instead uses top-left, normalized image/view coordinates.
struct ReferenceImageMapping {
    let sourceToReference: CGAffineTransform
    let size: CGSize

    static func make(imageSize: CGSize, imageToDisplay transform: CGAffineTransform,
                     maximumDimension: CGFloat = 480) -> ReferenceImageMapping? {
        let w = imageSize.width, h = imageSize.height
        guard w.isFinite, h.isFinite, w > 0, h > 0,
              maximumDimension.isFinite, maximumDimension >= 1,
              [transform.a, transform.b, transform.c, transform.d, transform.tx, transform.ty].allSatisfy(\.isFinite),
              abs(transform.a * transform.d - transform.b * transform.c) > 0.000001 else { return nil }
        let inverse = transform.inverted()
        let viewportWidth = hypot(inverse.a * w, inverse.b * h)
        let viewportHeight = hypot(inverse.c * w, inverse.d * h)
        let longest = max(viewportWidth, viewportHeight)
        guard longest.isFinite, longest > 0 else { return nil }
        let outputWidth = max(1, (maximumDimension * viewportWidth / longest).rounded())
        let outputHeight = max(1, (maximumDimension * viewportHeight / longest).rounded())

        // Compose source CI pixels -> normalized image UV -> normalized display UV
        // -> destination CI pixels. Both Y-axis flips are intentional.
        let mapping = CGAffineTransform(
            a: outputWidth * transform.a / w,
            b: -outputHeight * transform.b / w,
            c: -outputWidth * transform.c / h,
            d: outputHeight * transform.d / h,
            tx: outputWidth * (transform.c + transform.tx),
            ty: outputHeight * (1 - transform.d - transform.ty))
        return ReferenceImageMapping(sourceToReference: mapping,
                                     size: CGSize(width: outputWidth, height: outputHeight))
    }
}
