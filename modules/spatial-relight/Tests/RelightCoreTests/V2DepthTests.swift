import CoreVideo
import XCTest
import simd
@testable import RelightCore

final class V2DepthTests: XCTestCase {
    func testFloat16ImageUsesPaddedRowsAndSeparatesZeroNonfiniteAndLetterbox() throws {
        let width = 518, height = 392, rowBytes = 1088
        let memory = UnsafeMutableRawPointer.allocate(byteCount: rowBytes * height, alignment: 64)
        memory.assumingMemoryBound(to: Float16.self).initialize(repeating: -777, count: rowBytes * height / 2)
        for y in 0..<height {
            let row = memory.advanced(by: y * rowBytes).assumingMemoryBound(to: Float16.self)
            for x in 0..<width { row[x] = Float16(Float((x + y * 3) % 100) / 128) }
        }
        let row = memory.advanced(by: rowBytes).assumingMemoryBound(to: Float16.self)
        row[3] = 0; row[4] = .nan; row[5] = .infinity; row[6] = -0.5
        var buffer: CVPixelBuffer?
        let status = CVPixelBufferCreateWithBytes(kCFAllocatorDefault, width, height,
            kCVPixelFormatType_OneComponent16Half, memory, rowBytes,
            { _, base in if let base { UnsafeMutableRawPointer(mutating: base).deallocate() } }, nil, nil, &buffer)
        guard status == kCVReturnSuccess else { memory.deallocate(); XCTFail("Pixel buffer creation failed"); return }
        let image = try XCTUnwrap(buffer)
        let decoded = try DA3Engine.readDisparity(image, validRect: CGRect(x: 2.5, y: 1, width: 513, height: 390))
        XCTAssertEqual(decoded.width, width); XCTAssertEqual(decoded.height, height)
        XCTAssertEqual(decoded.data[width + 3], 0)
        XCTAssertTrue(decoded.validity[width + 3], "A real zero disparity must survive")
        for x in [4, 5, 6] { XCTAssertFalse(decoded.validity[width + x]) }
        XCTAssertFalse(decoded.validity[0]); XCTAssertFalse(decoded.validity[width + 2])
        XCTAssertFalse(decoded.validity[width + 516]); XCTAssertFalse(decoded.validity[(height - 1) * width + 3])
        for y in 2..<391 {
            for x in 3..<516 {
                XCTAssertTrue(decoded.validity[y * width + x])
                XCTAssertEqual(decoded.data[y * width + x], Float((x + y * 3) % 100) / 128)
            }
        }
        XCTAssertThrowsError(try DA3Engine.readDisparity(image, validRect: CGRect(x: Double.nan, y: 0, width: 1, height: 1)))
        XCTAssertThrowsError(try DA3Engine.readDisparity(image, validRect: .zero, expectedSize: SIMD2(336,252)))
    }

    func testAffineFitPreservesZeroWithoutModelConfidenceAndRefitsEachFrame() throws {
        let geometry = FrameGeometry(id: 1, timestamp: 1, epoch: 1, imageWidth: 64, imageHeight: 48,
            intrinsics: simd_float3x3(columns: (SIMD3(80,0,0), SIMD3(0,80,0), SIMD3(31.5,23.5,1))),
            cameraToWorld: matrix_identity_float4x4)
        let patch = CalibrationPatch(anchorID: UUID(), center: SIMD3(0,0,-2),
            normal: simd_normalize(SIMD3<Float>(0,1,1)), tangent: SIMD3(1,0,0),
            bitangent: simd_normalize(SIMD3<Float>(0,1,-1)), halfExtent: 2)
        let metric = (0..<48).flatMap { y in (0..<64).map { x in
            Geometry.planeAxialDepth(pixel: SIMD2(Float(x),Float(y)), geometry: geometry, patch: patch)!
        } }
        let minimumInverse = metric.map { 1 / $0 }.min()!
        for scale: Float in [0.3, 0.7] {
            let values = metric.map { (1 / $0 - minimumInverse) / scale }
            var validity = Array(repeating: true, count: values.count)
            validity[10 * 64 + 10] = false
            let raw = RawDepth(width: 64, height: 48, values: values, confidence: [], validity: validity,
                               modelToImage: matrix_identity_float3x3, semantics: .affineDisparity)
            let snapshot = try Geometry.makeSnapshot(geometry: geometry, calibration: patch, raw: raw, modelVersion: "V2")
            XCTAssertEqual(snapshot.scale, scale, accuracy: 0.00001)
            XCTAssertEqual(snapshot.calibrationShift, minimumInverse, accuracy: 0.00001)
            let zero = try XCTUnwrap(values.firstIndex(of: 0))
            XCTAssertEqual(snapshot.metricDepth[zero], metric[zero], accuracy: 0.0001)
            XCTAssertEqual(snapshot.confidence[zero], 1)
            XCTAssertEqual(snapshot.metricDepth[10 * 64 + 10], 0)
        }
    }

    func testModelGenerationRejectsAToBToAAndCannotReopenAfterClose() {
        let selection = DepthModelSelection(model: .daV2Small)
        let firstA = selection.current
        let work = DepthWorkGate(); work.resume(epoch: 7)
        let oldFrame = work.token(for: 7)!
        selection.select(.da3, generation: 1); work.setRevision(1)
        let b = selection.current
        selection.select(.daV2Small, generation: 2); work.setRevision(2)
        XCTAssertFalse(selection.accepts(firstA)); XCTAssertFalse(selection.accepts(b))
        XCTAssertFalse(work.accepts(oldFrame))
        XCTAssertTrue(selection.accepts(selection.current))
        let running = work.token(for: 7)!
        work.suspend(epoch: 8)
        XCTAssertFalse(work.accepts(running))
        selection.close(); work.close()
        selection.select(.da3, generation: 3); work.resume(epoch: 9)
        XCTAssertFalse(selection.accepts(selection.current)); XCTAssertNil(work.token(for: 9))
    }
}
