import CoreML
import XCTest
@testable import RelightCore

final class DA3ReadImageTests: XCTestCase {
    private let width = 336
    private let height = 252

    /// Core ML is allowed to return views whose physical storage exceeds shape.count.
    /// Fill padding with an unmistakable value so a contiguous-copy implementation fails.
    private func stridedArray(type: MLMultiArrayDataType, rowStride: Int, columnStride: Int,
                              leadingSingletons: Int = 0,
                              value: (Int, Int) -> Float) throws -> MLMultiArray {
        let elementSize = type == .float16 ? MemoryLayout<Float16>.stride : MemoryLayout<Float>.stride
        let storageCount = (height - 1) * rowStride + (width - 1) * columnStride + 1
        let pointer = UnsafeMutableRawPointer.allocate(byteCount: storageCount * elementSize, alignment: 16)
        if type == .float16 {
            pointer.assumingMemoryBound(to: Float16.self).initialize(repeating: -777, count: storageCount)
            for y in 0..<height {
                for x in 0..<width { pointer.assumingMemoryBound(to: Float16.self)[y * rowStride + x * columnStride] = Float16(value(x, y)) }
            }
        } else {
            pointer.assumingMemoryBound(to: Float.self).initialize(repeating: -777, count: storageCount)
            for y in 0..<height {
                for x in 0..<width { pointer.assumingMemoryBound(to: Float.self)[y * rowStride + x * columnStride] = value(x, y) }
            }
        }
        let shape = Array(repeating: 1, count: leadingSingletons) + [height, width]
        let strides = Array(repeating: storageCount + 101, count: leadingSingletons) + [rowStride, columnStride]
        do {
            return try MLMultiArray(dataPointer: pointer, shape: shape.map(NSNumber.init(value:)),
                                    dataType: type, strides: strides.map(NSNumber.init(value:)),
                                    deallocator: { $0.deallocate() })
        } catch {
            pointer.deallocate()
            throw error
        }
    }

    func testFloat32HonorsPaddedRowsAndColumns() throws {
        let array = try stridedArray(type: .float32, rowStride: width * 2 + 7, columnStride: 2) {
            Float(1 + $1 * self.width + $0)
        }
        let decoded = try DA3Engine.readImage(array)
        XCTAssertEqual(decoded.width, width)
        XCTAssertEqual(decoded.height, height)
        XCTAssertEqual(decoded.data.count, width * height)
        for i in decoded.data.indices { XCTAssertEqual(decoded.data[i], Float(i + 1)) }
    }

    func testFloat16HonorsPaddedRowsColumnsAndLeadingSingletonAxes() throws {
        let array = try stridedArray(type: .float16, rowStride: width * 3 + 11, columnStride: 3,
                                     leadingSingletons: 2) { x, y in
            2 + Float((x + y * 3) % 100) / 16
        }
        let decoded = try DA3Engine.readImage(array)
        for y in 0..<height {
            for x in 0..<width {
                XCTAssertEqual(decoded.data[y * width + x], 2 + Float((x + y * 3) % 100) / 16)
            }
        }
    }

    func testMasksInvalidSamplesAndPreservesConfidenceScoresAboveOne() throws {
        for type in [MLMultiArrayDataType.float16, .float32] {
            let array = try stridedArray(type: type, rowStride: width + 9, columnStride: 1) { x, y in
                guard y == 0 else { return 8 }
                switch x {
                case 0: return .nan
                case 1: return .infinity
                case 2: return -.infinity
                case 3: return -2
                case 4: return 0
                default: return 8
                }
            }
            let decoded = try DA3Engine.readImage(array)
            XCTAssertEqual(Array(decoded.data.prefix(5)), Array(repeating: 0, count: 5))
            XCTAssertEqual(decoded.data[5], 8)
            XCTAssertEqual(decoded.data.last, 8)
        }
    }

    func testRejectsIncompatibleDimensionsAndNonSingletonLeadingAxes() throws {
        for shape in [[252, 335], [251, 336], [1, 2, 252, 336], [336]] {
            let array = try MLMultiArray(shape: shape.map(NSNumber.init(value:)), dataType: .float32)
            XCTAssertThrowsError(try DA3Engine.readImage(array), "Invalid shape \(shape) must not reach geometry")
        }
        let integer = try MLMultiArray(shape: [252, 336], dataType: .int32)
        XCTAssertThrowsError(try DA3Engine.readImage(integer))
    }

    func testDepthARTSizesRequireExplicitModelContract() throws {
        for size in [224, 448] {
            let array = try MLMultiArray(shape: [1, 1, NSNumber(value: size), NSNumber(value: size)], dataType: .float32)
            for i in 0..<array.count { array[i] = 2 }
            XCTAssertThrowsError(try DA3Engine.readImage(array))
            let decoded = try DA3Engine.readImage(array, expectedSize: SIMD2(size, size))
            XCTAssertEqual(decoded.data.count, size * size)
            XCTAssertEqual(decoded.data.first, 2)
        }
    }

    func testPaddingMaskUsesFractionalMinInclusiveMaxExclusivePixelCenters() throws {
        var depth = Array(repeating: Float(2), count: 6 * 4)
        var confidence = Array(repeating: Float(8), count: 6 * 4)
        // x = 2, 3 are inside; x = 4 lies exactly on the exclusive maximum.
        // y = 0, 1, 2 are inside; y = 3 lies on the exclusive maximum.
        try DA3Engine.maskPadding(depth: &depth, confidence: &confidence, width: 6, height: 4,
                                  validRect: CGRect(x: 1.5, y: -0.5, width: 2.5, height: 3.5))
        for y in 0..<4 {
            for x in 0..<6 {
                let valid = (x == 2 || x == 3) && y < 3
                XCTAssertEqual(depth[y * 6 + x], valid ? 2 : 0)
                XCTAssertEqual(confidence[y * 6 + x], valid ? 8 : 0)
            }
        }
        depth = Array(repeating: 2, count: 24)
        confidence = Array(repeating: 8, count: 24)
        try DA3Engine.maskPadding(depth: &depth, confidence: &confidence, width: 6, height: 4,
                                  validRect: CGRect(x: 2, y: 1, width: 1, height: 1))
        XCTAssertEqual(depth[1 * 6 + 2], 2) // Exact minimum is included.
        XCTAssertEqual(depth.filter { $0 > 0 }.count, 1)
    }

    func testPaddingMaskRejectsNonfiniteRectAndArraySizeMismatch() {
        var depth = Array(repeating: Float(2), count: 24)
        var confidence = Array(repeating: Float(8), count: 24)
        XCTAssertThrowsError(try DA3Engine.maskPadding(depth: &depth, confidence: &confidence, width: 6, height: 4,
                                                       validRect: CGRect(x: CGFloat.infinity, y: 0, width: 2, height: 2)))
        confidence.removeLast()
        XCTAssertThrowsError(try DA3Engine.maskPadding(depth: &depth, confidence: &confidence, width: 6, height: 4,
                                                       validRect: CGRect(x: 0, y: 0, width: 6, height: 4)))
    }
}
