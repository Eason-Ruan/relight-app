import CoreGraphics
import CoreVideo
import XCTest
import simd
@testable import RelightCore

/// Independent bridge/mapping/metric acceptance checks; no GPU success is
/// inferred from these host-side synthetic tensors.
final class DepthARTIndependentTests: XCTestCase {
    private final class NoPreprocessing: CameraPreprocessing {
        func prepareInput(_ frame: FramePacket, modelSize: SIMD2<Int>, completion: @escaping (Result<PreparedCameraInput, Error>) -> Void) {
            XCTFail("Unexpected preprocessing in scheduler race test")
            completion(.failure(GeometryError.invalidInput))
        }
    }
    private func packet() throws -> FramePacket {
        var image: CVPixelBuffer?
        XCTAssertEqual(CVPixelBufferCreate(kCFAllocatorDefault, 8, 8, kCVPixelFormatType_32BGRA, nil, &image), kCVReturnSuccess)
        return FramePacket(geometry: FrameGeometry(id: 42, timestamp: 12.5, epoch: 7,
            imageWidth: 8, imageHeight: 8, intrinsics: matrix_identity_float3x3,
            cameraToWorld: matrix_identity_float4x4), image: try XCTUnwrap(image), displayTransform: .identity,
            projection: matrix_identity_float4x4, trackingNormal: true, calibration: nil)
    }

    func testHWC4ReadsOnlySignedXAndMasksNonfiniteAndLetterbox() throws {
        let size = SIMD2(8, 8)
        let mapping = try XCTUnwrap(CameraModelMapping.fullFrame(imageSize: SIMD2(8, 4), modelSize: size, displayTransform: .identity))
        var lanes = [Float](repeating: 777, count: 64 * 4)
        for i in 0..<64 { lanes[4 * i] = Float(i) - 30 }
        lanes[4 * 17] = .nan; lanes[4 * 18] = .infinity; lanes[4 * 19] = -.infinity
        let bytes = lanes.withUnsafeBytes { Data($0) }
        let result = try DepthARTBridge.readOutput(bytes, size: size, mapping: mapping)
        XCTAssertEqual(result.semantics, .affineDisparity)
        XCTAssertTrue(result.confidence.isEmpty)
        XCTAssertEqual(result.validity?.filter { $0 }.count, 29)
        for y in 0..<8 { for x in 0..<8 {
            let i = y * 8 + x
            let valid = (2..<6).contains(y) && ![17,18,19].contains(i)
            XCTAssertEqual(result.validity?[i], valid)
            XCTAssertEqual(result.values[i], valid ? Float(i) - 30 : 0)
        } }
        XCTAssertEqual(result.values[30], 0)
        XCTAssertEqual(result.validity?[30], true, "Real zero disparity must remain valid")
        XCTAssertEqual(result.values[16], -14)
        XCTAssertThrowsError(try DepthARTBridge.readOutput(Data(bytes.dropLast()), size: size, mapping: mapping))
        let invalid = [Float](repeating: .nan, count: 64 * 4).withUnsafeBytes { Data($0) }
        XCTAssertThrowsError(try DepthARTBridge.readOutput(invalid, size: size, mapping: mapping))
    }

    func testBorrowedBridgeLeaseSurvivesCancelAndRequiresMatchingSingleAcknowledgement() throws {
        let bridge = DepthARTBridge()
        var calls = 0
        bridge.load(DepthModelSelection.Token(model: .depthartSmall, generation: 3)) { result, _ in
            if case .failure(let error) = result { XCTFail("Unexpected bridge error: \(error)") }
            calls += 1
        }
        let work = try XCTUnwrap(bridge.take())
        XCTAssertEqual(work["generation"] as? UInt64, 3)
        let id = try XCTUnwrap(work["id"] as? String)
        XCTAssertNil(bridge.take())
        bridge.cancelUnborrowed()
        XCTAssertEqual(calls, 0)
        XCTAssertFalse(bridge.complete(id: "late-old-id", data: Data(), milliseconds: 0, error: nil))
        XCTAssertTrue(bridge.complete(id: id, data: Data(), milliseconds: 0, error: nil))
        XCTAssertEqual(calls, 1)
        XCTAssertFalse(bridge.complete(id: id, data: Data(), milliseconds: 0, error: nil))
        XCTAssertEqual(calls, 1)
        bridge.load(DepthModelSelection.Token(model: .depthartBase, generation: 4)) { result, _ in
            if case .success = result { XCTFail("Cancellation must fail") }
            calls += 1
        }
        bridge.cancelUnborrowed()
        XCTAssertEqual(calls, 2)
        XCTAssertNil(bridge.take())
    }

    func testFrameDescriptorFreezesSameFrameIdentityAndReportsErrorsOnce() throws {
        let bridge = DepthARTBridge()
        let frame = try packet()
        var calls = 0
        bridge.infer(frame, model: .depthartSmall) { result, _ in
            if case .success = result { XCTFail("Invalid milliseconds must fail") }
            calls += 1
        }
        let work = try XCTUnwrap(bridge.take())
        XCTAssertEqual(work["frameId"] as? UInt64, 42)
        XCTAssertEqual(work["epoch"] as? UInt64, 7)
        XCTAssertEqual(work["timestamp"] as? Double, 12.5)
        XCTAssertEqual(work["pointer"] as? String, String(UInt(bitPattern: Unmanaged.passUnretained(frame.image).toOpaque())))
        XCTAssertEqual((work["modelToImage"] as? [Float])?.count, 9)
        let id = try XCTUnwrap(work["id"] as? String)
        XCTAssertTrue(bridge.complete(id: id, data: Data(), milliseconds: .nan, error: nil))
        XCTAssertEqual(calls, 1)
        XCTAssertFalse(bridge.complete(id: id, data: Data(), milliseconds: 0, error: nil))
    }

    func testFullSensorMappingStripsViewportCropAndKeepsRotationMirrorAndOddPadding() throws {
        struct Fixture { let size: SIMD2<Int>; let transform: CGAffineTransform; let content: SIMD4<Float>; let sensorTopLeft: SIMD2<Float>; let sensorBottomRight: SIMD2<Float> }
        let fixtures = [
            Fixture(size: SIMD2(640,360), transform: .identity, content: SIMD4(0,98,448,350), sensorTopLeft: SIMD2(-0.5,-0.5), sensorBottomRight: SIMD2(639.5,359.5)),
            Fixture(size: SIMD2(640,360), transform: CGAffineTransform(a:0,b:3,c:-2,d:0,tx:4,ty:-7), content: SIMD4(98,0,350,448), sensorTopLeft: SIMD2(-0.5,359.5), sensorBottomRight: SIMD2(639.5,-0.5)),
            Fixture(size: SIMD2(640,360), transform: CGAffineTransform(a:-3,b:0,c:0,d:2,tx:3,ty:-1), content: SIMD4(0,98,448,350), sensorTopLeft: SIMD2(639.5,-0.5), sensorBottomRight: SIMD2(-0.5,359.5)),
            Fixture(size: SIMD2(641,359), transform: .identity, content: SIMD4(0,98,448,349), sensorTopLeft: SIMD2(-0.5,-0.5), sensorBottomRight: SIMD2(640.5,358.5)),
        ]
        for fixture in fixtures {
            let mapping = try XCTUnwrap(CameraModelMapping.fullFrame(imageSize: fixture.size, modelSize: SIMD2(448,448), displayTransform: fixture.transform))
            let rect = mapping.contentRect * 448
            for i in 0..<4 { XCTAssertEqual(rect[i], fixture.content[i], accuracy: 0.0001) }
            let first = mapping.modelToImage * SIMD3(rect.x - 0.5, rect.y - 0.5, 1)
            let last = mapping.modelToImage * SIMD3(rect.z - 0.5, rect.w - 0.5, 1)
            XCTAssertEqual(first.x, fixture.sensorTopLeft.x, accuracy: 0.0002)
            XCTAssertEqual(first.y, fixture.sensorTopLeft.y, accuracy: 0.0002)
            XCTAssertEqual(last.x, fixture.sensorBottomRight.x, accuracy: 0.0002)
            XCTAssertEqual(last.y, fixture.sensorBottomRight.y, accuracy: 0.0002)
            let interior = SIMD2(rect.x,rect.y)
            XCTAssertTrue(mapping.contains(modelPixel: interior, modelSize: SIMD2(448,448)))
            XCTAssertFalse(mapping.contains(modelPixel: SIMD2(rect.z,rect.w), modelSize: SIMD2(448,448)))
        }
        XCTAssertNil(CameraModelMapping.fullFrame(imageSize: SIMD2(640,360), modelSize: SIMD2(448,448), displayTransform: CGAffineTransform(scaleX:0,y:1)))
    }

    func testNegativeOffsetDisparityStillRecoversMetricScaleAndShift() throws {
        let geometry = FrameGeometry(id:1,timestamp:1,epoch:1,imageWidth:64,imageHeight:48,
            intrinsics:simd_float3x3(columns:(SIMD3(80,0,0),SIMD3(0,80,0),SIMD3(31.5,23.5,1))),cameraToWorld:matrix_identity_float4x4)
        let patch = CalibrationPatch(anchorID:UUID(),center:SIMD3(0,0,-2),normal:simd_normalize(SIMD3<Float>(0,1,1)),
            tangent:SIMD3(1,0,0),bitangent:simd_normalize(SIMD3<Float>(0,1,-1)),halfExtent:2)
        let metric = (0..<48).flatMap { y in (0..<64).map { x in Geometry.planeAxialDepth(pixel:SIMD2(Float(x),Float(y)),geometry:geometry,patch:patch)! } }
        // Base checkpoint has signed negative outputs. A shift must preserve them;
        // clamping negatives to zero would destroy this full-image fit.
        let raw = RawDepth(width:64,height:48,values:metric.map { (1 / $0 - 2) / 0.4 },confidence:[],
            validity:Array(repeating:true,count:64*48),modelToImage:matrix_identity_float3x3,semantics:.affineDisparity)
        XCTAssertTrue(raw.values.allSatisfy { $0 < 0 })
        let snapshot = try Geometry.makeSnapshot(geometry:geometry,calibration:patch,raw:raw,modelVersion:"DepthART Base host fixture")
        XCTAssertEqual(snapshot.scale,0.4,accuracy:0.00001)
        XCTAssertEqual(snapshot.calibrationShift,2,accuracy:0.00001)
        for i in metric.indices { XCTAssertEqual(snapshot.metricDepth[i],metric[i],accuracy:0.0001) }
    }

    func testSwitchToCoreMLCancelsUnborrowedTypeGPULoadWithoutWaitingForJS() async throws {
        let loading = expectation(description:"Small load queued")
        let switched = expectation(description:"CoreML replacement reaches resource lookup")
        let engine = DA3Engine(model:.depthartSmall,preprocessor:NoPreprocessing(),resourceBundle:.main,
            onRawDepth:{_,_,_,_,_ in XCTFail("No frame was supplied")},onStatus:{token,status in
                if token.model == .depthartSmall, status == .loading { loading.fulfill() }
                if token.model == .da3, case .failed = status { switched.fulfill() }
            })
        await fulfillment(of:[loading],timeout:1)
        // Never lease the queued load. A JS runner stops polling when CoreML is
        // selected, so native must complete this cancellation independently.
        try await Task.sleep(nanoseconds:20_000_000)
        engine.setModel(.da3,generation:1,consumerRevision:1)
        await fulfillment(of:[switched],timeout:1)
        let leftover = engine.depthART.take()
        XCTAssertNil(leftover,"A CoreML selection must not leave an unowned GPU request queued")
        // A failing implementation still gets its now-borrowed test lease back.
        if let id = leftover?["id"] as? String {
            _ = engine.depthART.complete(id:id,data:Data(),milliseconds:0,error:"Independent test cleanup")
        }
        engine.close(); await engine.drain()
    }
}
