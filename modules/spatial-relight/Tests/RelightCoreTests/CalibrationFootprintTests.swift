import XCTest
import simd
@testable import RelightCore

final class CalibrationFootprintTests: XCTestCase {
    typealias Point = SIMD2<Float>

    func testGreenRegionAndEdgeToleranceAgreeForBothWindings() throws {
        let table = [Point(-0.5,-0.5), Point(0.5,-0.5), Point(0.5,0.5), Point(-0.5,0.5)]
        for boundary in [table, Array(table.reversed())] {
            let centers = CalibrationFootprint.selectableCenters(in: boundary)
            XCTAssertEqual(CalibrationFootprint.center(near: .zero, in: centers), .zero)
            let center = try XCTUnwrap(CalibrationFootprint.center(near: Point(0.38,0), in: centers))
            XCTAssertEqual(center.x, 0.32, accuracy: 0.00001)
            XCTAssertEqual(center.y, 0, accuracy: 0.00001)
            XCTAssertNil(CalibrationFootprint.center(near: Point(0.48,0), in: centers))
        }
    }

    func testSlantedEdgesAndInsufficientArea() {
        let diamond = [Point(0,-1), Point(1,0), Point(0,1), Point(-1,0)]
        let centers = CalibrationFootprint.selectableCenters(in: diamond)
        XCTAssertEqual(centers.count, 4)
        for p in centers {
            XCTAssertEqual(abs(p.x) + abs(p.y), 0.64, accuracy: 0.00001)
        }
        XCTAssertTrue(CalibrationFootprint.selectableCenters(in: diamond.map { $0 * 0.1 }).isEmpty)
    }
}
