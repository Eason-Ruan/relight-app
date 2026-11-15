import XCTest
import CoreVideo
import simd
@testable import RelightCore

/// Native scheduling regression with explicit binary completions. Actual GPU
/// numerical validation is the launch-gated integration fixture, not this test.
final class DepthARTSchedulingTests: XCTestCase {
    private final class NoCoreML: CameraPreprocessing {
        func prepareInput(_ frame: FramePacket, modelSize: SIMD2<Int>, completion: @escaping (Result<PreparedCameraInput, Error>) -> Void) {
            XCTFail("DepthART entered CoreML preprocessing")
            completion(.failure(GeometryError.invalidInput))
        }
    }
    private final class Deliveries: @unchecked Sendable {
        let lock = NSLock()
        private var ids: [UInt64] = []
        func append(_ id: UInt64) { lock.lock(); ids.append(id); lock.unlock() }
        var value: [UInt64] { lock.lock(); defer {lock.unlock()}; return ids }
    }
    private func frame(_ id: UInt64) throws -> FramePacket {
        var image: CVPixelBuffer?
        XCTAssertEqual(CVPixelBufferCreate(kCFAllocatorDefault, 448, 448, kCVPixelFormatType_32BGRA,
            nil, &image), kCVReturnSuccess)
        let geometry = FrameGeometry(id: id, timestamp: 1, epoch: 1, imageWidth: 448, imageHeight: 448,
            intrinsics: matrix_identity_float3x3, cameraToWorld: matrix_identity_float4x4)
        var packet = FramePacket(geometry: geometry, image: try XCTUnwrap(image), displayTransform: .identity,
            projection: matrix_identity_float4x4, trackingNormal: true, calibration: nil)
        packet.imageMode = true
        return packet
    }
    private func next(_ engine: DA3Engine, kind: String, model: String, file: StaticString = #filePath, line: UInt = #line) async throws -> [String:Any] {
        for _ in 0..<400 {
            if let work = engine.depthART.take() {
                XCTAssertEqual(work["kind"] as? String, kind, file: file, line: line)
                XCTAssertEqual(work["model"] as? String, model, file: file, line: line)
                return work
            }
            try await Task.sleep(nanoseconds: 10_000_000)
        }
        XCTFail("No \(model) \(kind) work", file: file, line: line)
        throw GeometryError.invalidInput
    }
    private func complete(_ engine: DA3Engine, _ work: [String:Any], frame: Bool = false) {
        let bytes = frame ? Data(repeating: 0, count: 448*448*16) : Data()
        XCTAssertTrue(engine.depthART.complete(id: work["id"] as! String, data: bytes, milliseconds: frame ? 12 : 0, error: nil))
    }
    func testSmallBaseSmallRejectsLateResultAndKeepsOnlyLatestQueuedFrame() async throws {
        let deliveries = Deliveries()
        let engine = DA3Engine(model: .depthartSmall, preprocessor: NoCoreML(), resourceBundle: .main,
            onRawDepth: { frame, _, _, _, _ in deliveries.append(frame.geometry.id) }, onStatus: {_,_ in})
        let initialLoad = try await next(engine, kind: "load", model: "depthartSmall")
        complete(engine, initialLoad)
        engine.resume(epoch: 1); engine.submit(try frame(1))
        let first = try await next(engine, kind: "frame", model: "depthartSmall")
        complete(engine, first, frame: true)
        for _ in 0..<200 where deliveries.value.isEmpty { try await Task.sleep(nanoseconds: 10_000_000) }
        XCTAssertEqual(deliveries.value, [1]); XCTAssertEqual(engine.successfulPredictionCount, 1)
        engine.setModel(.depthartBase, generation: 1, consumerRevision: 1)
        engine.submit(try frame(2))
        let baseLoad = try await next(engine, kind: "load", model: "depthartBase")
        complete(engine, baseLoad)
        let lateBase = try await next(engine, kind: "frame", model: "depthartBase")
        engine.submit(try frame(3)); engine.submit(try frame(4))
        engine.setModel(.depthartSmall, generation: 2, consumerRevision: 2)
        engine.submit(try frame(5)); engine.submit(try frame(6))
        XCTAssertEqual(engine.successfulPredictionCount, 0)
        complete(engine, lateBase, frame: true)
        let nextLoad = try await next(engine, kind: "load", model: "depthartSmall")
        complete(engine, nextLoad)
        let current = try await next(engine, kind: "frame", model: "depthartSmall")
        XCTAssertEqual((current["frameId"] as? NSNumber)?.uint64Value, 6)
        complete(engine, current, frame: true)
        for _ in 0..<200 where deliveries.value.count < 2 { try await Task.sleep(nanoseconds: 10_000_000) }
        XCTAssertEqual(deliveries.value, [1,6]); XCTAssertEqual(engine.successfulPredictionCount, 1)
        engine.close(); await engine.drain()
    }
    func testCloseDrainsBorrowedFrameAndNeverPublishesItsLateOutput() async throws {
        let deliveries = Deliveries()
        let engine = DA3Engine(model: .depthartSmall, preprocessor: NoCoreML(), resourceBundle: .main,
            onRawDepth: { frame, _, _, _, _ in deliveries.append(frame.geometry.id) }, onStatus: {_,_ in})
        let load = try await next(engine, kind: "load", model: "depthartSmall")
        complete(engine, load); engine.resume(epoch: 1); engine.submit(try frame(1))
        let borrowed = try await next(engine, kind: "frame", model: "depthartSmall")
        engine.close()
        complete(engine, borrowed, frame: true)
        await engine.drain()
        XCTAssertEqual(deliveries.value, []); XCTAssertEqual(engine.successfulPredictionCount, 0)
        XCTAssertNil(engine.depthART.take())
    }
    func testSceneDepthNeverRequestsTypeGPUWork() async throws {
        let engine = DA3Engine(model: .depthartSmall, sceneDepth: true, preprocessor: NoCoreML(), resourceBundle: .main,
            onRawDepth: {_,_,_,_,_ in XCTFail("No sensor depth was supplied")}, onStatus: {_,_ in})
        engine.resume(epoch: 1); engine.submit(try frame(1))
        try await Task.sleep(nanoseconds: 100_000_000)
        XCTAssertNil(engine.depthART.take()); XCTAssertEqual(engine.successfulPredictionCount, 0)
        engine.close(); await engine.drain()
    }
    func testUnborrowedFrameCancellationAllowsCoreMLAndSceneDepthSwitchesWithoutJS() async throws {
        for sensor in [false, true] {
            let switched = expectation(description: sensor ? "sceneDepth ready" : "CoreML resource lookup")
            let engine = DA3Engine(model: .depthartSmall, preprocessor: NoCoreML(), resourceBundle: .main,
                onRawDepth: {_,_,_,_,_ in XCTFail("Invalidated frame must not be delivered")}, onStatus: {token,status in
                    if sensor && token.sceneDepth && status == .ready { switched.fulfill() }
                    if !sensor && token.model == .da3, case .failed = status { switched.fulfill() }
                })
            let load = try await next(engine, kind: "load", model: "depthartSmall")
            complete(engine, load); engine.resume(epoch: 1); engine.submit(try frame(1))
            for _ in 0..<200 where !engine.depthART.hasUnborrowedFrame { try await Task.sleep(nanoseconds: 5_000_000) }
            XCTAssertTrue(engine.depthART.hasUnborrowedFrame)
            engine.setModel(sensor ? .depthartSmall : .da3, generation: 1, consumerRevision: 1, sceneDepth: sensor)
            await fulfillment(of: [switched], timeout: 1)
            XCTAssertNil(engine.depthART.take()); XCTAssertEqual(engine.successfulPredictionCount, 0)
            engine.close(); await engine.drain()
        }
    }
    func testSuspendCancelsUnborrowedFrameAndCanResumeSameLoadedModel() async throws {
        let deliveries = Deliveries()
        let engine = DA3Engine(model: .depthartSmall, preprocessor: NoCoreML(), resourceBundle: .main,
            onRawDepth: {frame,_,_,_,_ in deliveries.append(frame.geometry.id)}, onStatus: {_,_ in})
        let load = try await next(engine, kind: "load", model: "depthartSmall")
        complete(engine, load); engine.resume(epoch: 1); engine.submit(try frame(1))
        for _ in 0..<200 where !engine.depthART.hasUnborrowedFrame { try await Task.sleep(nanoseconds: 5_000_000) }
        XCTAssertTrue(engine.depthART.hasUnborrowedFrame)
        engine.suspend(epoch: 1); await engine.drain()
        XCTAssertNil(engine.depthART.take()); XCTAssertEqual(deliveries.value, [])
        engine.resume(epoch: 1); engine.submit(try frame(2))
        let resumed = try await next(engine, kind: "frame", model: "depthartSmall")
        complete(engine, resumed, frame: true)
        for _ in 0..<200 where deliveries.value.isEmpty { try await Task.sleep(nanoseconds: 5_000_000) }
        XCTAssertEqual(deliveries.value, [2]); XCTAssertEqual(engine.lastSuccessfulInferenceMilliseconds, 12)
        engine.close(); await engine.drain()
    }
    func testDestroyedJavaScriptRuntimeReleasesBorrowedLeaseWithoutAcknowledgement() async throws {
        let engine = DA3Engine(model: .depthartSmall, preprocessor: NoCoreML(), resourceBundle: .main,
            onRawDepth: {_,_,_,_,_ in XCTFail("Destroyed runtime must never deliver depth")}, onStatus: {_,_ in})
        let load = try await next(engine, kind: "load", model: "depthartSmall")
        complete(engine, load); engine.resume(epoch: 1); engine.submit(try frame(1))
        let borrowed = try await next(engine, kind: "frame", model: "depthartSmall")
        engine.close(abandonDestroyedJavaScriptRuntime: true); await engine.drain()
        XCTAssertFalse(engine.depthART.complete(id: borrowed["id"] as! String, data: Data(), milliseconds: 0, error: nil))
        XCTAssertEqual(engine.successfulPredictionCount, 0)
    }

}
