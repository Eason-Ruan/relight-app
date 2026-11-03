import CoreGraphics
import XCTest
@testable import RelightCore

final class ReferenceImageMappingTests: XCTestCase {
    private let sourceSize = CGSize(width: 640, height: 480)

    private func assertPoint(_ point: CGPoint, equals expected: CGPoint, file: StaticString = #filePath, line: UInt = #line) {
        XCTAssertEqual(point.x, expected.x, accuracy: 0.0001, file: file, line: line)
        XCTAssertEqual(point.y, expected.y, accuracy: 0.0001, file: file, line: line)
    }

    func testLandscapeReferenceKeepsSourceOrientation() throws {
        let mapping = try XCTUnwrap(ReferenceImageMapping.make(imageSize: sourceSize, imageToDisplay: .identity))
        XCTAssertEqual(mapping.size, CGSize(width: 480, height: 360))
        assertPoint(CGPoint(x: 0, y: 480).applying(mapping.sourceToReference), equals: CGPoint(x: 0, y: 360))
        assertPoint(CGPoint(x: 640, y: 0).applying(mapping.sourceToReference), equals: CGPoint(x: 480, y: 0))
    }

    func testBothPortraitOrientationsUseMatchingRotation() throws {
        let clockwise = CGAffineTransform(a: 0, b: 1, c: -1, d: 0, tx: 1, ty: 0)
        let counterclockwise = CGAffineTransform(a: 0, b: -1, c: 1, d: 0, tx: 0, ty: 1)
        let right = try XCTUnwrap(ReferenceImageMapping.make(imageSize: sourceSize, imageToDisplay: clockwise))
        let left = try XCTUnwrap(ReferenceImageMapping.make(imageSize: sourceSize, imageToDisplay: counterclockwise))
        XCTAssertEqual(right.size, CGSize(width: 360, height: 480))
        XCTAssertEqual(left.size, right.size)
        // A distinctive source top-left corner must move to opposite reference corners.
        assertPoint(CGPoint(x: 0, y: 480).applying(right.sourceToReference), equals: CGPoint(x: 360, y: 480))
        assertPoint(CGPoint(x: 0, y: 480).applying(left.sourceToReference), equals: CGPoint(x: 0, y: 0))
        assertPoint(CGPoint(x: 640, y: 0).applying(right.sourceToReference), equals: CGPoint(x: 0, y: 0))
    }

    func testReversedLandscapeAndDisplayCropMatchSavedViewport() throws {
        let rotation = CGAffineTransform(a: -1, b: 0, c: 0, d: -1, tx: 1, ty: 1)
        let rotated = try XCTUnwrap(ReferenceImageMapping.make(imageSize: sourceSize, imageToDisplay: rotation))
        assertPoint(CGPoint(x: 0, y: 480).applying(rotated.sourceToReference), equals: CGPoint(x: 480, y: 0))
        let crop = CGAffineTransform(a: 2, b: 0, c: 0, d: 2, tx: -0.5, ty: -0.5)
        let cropped = try XCTUnwrap(ReferenceImageMapping.make(imageSize: sourceSize, imageToDisplay: crop))
        XCTAssertEqual(cropped.size, CGSize(width: 480, height: 360))
        assertPoint(CGPoint(x: 160, y: 120).applying(cropped.sourceToReference), equals: .zero)
        assertPoint(CGPoint(x: 480, y: 360).applying(cropped.sourceToReference), equals: CGPoint(x: 480, y: 360))
    }

    func testInvalidImageAndDegenerateTransformsAreRejected() {
        XCTAssertNil(ReferenceImageMapping.make(imageSize: .zero, imageToDisplay: .identity))
        XCTAssertNil(ReferenceImageMapping.make(imageSize: sourceSize, imageToDisplay: .identity, maximumDimension: 0))
        XCTAssertNil(ReferenceImageMapping.make(imageSize: sourceSize, imageToDisplay: CGAffineTransform(scaleX: 0, y: 1)))
        XCTAssertNil(ReferenceImageMapping.make(imageSize: sourceSize,
                                                imageToDisplay: CGAffineTransform(translationX: .infinity, y: 0)))
    }
}
