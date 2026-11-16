import XCTest
import CoreVideo
import Metal
import QuartzCore
import IOSurface
import simd
@testable import RelightCore

final class ReconstructBridgeTests: XCTestCase {
    private func makeBridge(pipeline: String = "typegpu", timing: String = "matched") throws -> ReconstructBridge {
        let device = MTLCreateSystemDefaultDevice()
        if pipeline == "typegpuMetal", device == nil { throw XCTSkip("Native Metal GPU access is unavailable in this test sandbox") }
        let bridge = ReconstructBridge(device: device)
        bridge.onAcquirePresentation = { _,done in done() }
        let layer = CAMetalLayer(); layer.device = device; layer.pixelFormat = .bgra8Unorm
        layer.drawableSize = CGSize(width: 320, height: 480)
        bridge.attach(layer: layer)
        bridge.configure(pipeline: pipeline, timing: timing, model: .depthartSmall, epoch: 1, generation: 1)
        return bridge
    }
    private func frame(_ id: UInt64) throws -> FramePacket {
        var image: CVPixelBuffer?
        XCTAssertEqual(CVPixelBufferCreate(kCFAllocatorDefault, 16, 12, kCVPixelFormatType_32BGRA,
            nil, &image), kCVReturnSuccess)
        return FramePacket(geometry: FrameGeometry(id: id, timestamp: Double(id), epoch: 1, imageWidth: 16, imageHeight: 12,
            intrinsics: matrix_identity_float3x3, cameraToWorld: matrix_identity_float4x4), image: try XCTUnwrap(image),
            displayTransform: .identity, projection: matrix_identity_float4x4, trackingNormal: true, calibration: nil)
    }
    private func receipt(_ generation: UInt64 = 1, fences: [[String: String]]? = nil, error: String? = nil) -> [String: Any] {
        var value: [String: Any] = ["generation": generation, "milliseconds": 4.0, "presented": true, "cpuReadbackBytes": 0,"releasedModel":true]
        value["error"] = error ?? NSNull() as Any
        if let fences { value["producerFences"] = fences }
        return value
    }
    private func next(_ bridge: ReconstructBridge) async throws -> [String: Any] {
        let value = await bridge.next()
        return try XCTUnwrap(value)
    }
    private func load(_ bridge: ReconstructBridge) async throws {
        let load = try await next(bridge)
        XCTAssertEqual(load["kind"] as? String, "load")
        XCTAssertTrue(bridge.finish(id: try XCTUnwrap(load["id"] as? String), receipt: receipt()))
    }
    private func string(_ work: [String: Any], _ key: String) throws -> String { try XCTUnwrap(work[key] as? String) }

    func testAsyncNextWakesOnNewFrameAndMailboxReplacesSupersededCandidates() async throws {
        let bridge = try makeBridge()
        try await load(bridge)
        let first = expectation(description: "waiting native next receives frame")
        var firstWork: [String: Any]?
        bridge.next { work in
            firstWork = work
            XCTAssertEqual((work?["frameId"] as? NSNumber)?.uint64Value, 1)
            first.fulfill()
        }
        bridge.offer(frame: try frame(1))
        await fulfillment(of: [first], timeout: 1)
        // While frame 1 is borrowed, only frame 3 survives the replaceable slot.
        bridge.offer(frame: try frame(2)); bridge.offer(frame: try frame(3))
        let newest = expectation(description: "only newest queued frame is delivered")
        bridge.next { work in
            XCTAssertEqual((work?["frameId"] as? NSNumber)?.uint64Value, 3)
            newest.fulfill()
        }
        let secondConsumer = await bridge.next()
        XCTAssertNil(secondConsumer, "Concurrent borrowed work must not be offered twice")
        XCTAssertTrue(bridge.finish(id: try string(try XCTUnwrap(firstWork), "id"), receipt: receipt()))
        await fulfillment(of: [newest], timeout: 1)
        // Close retains the borrowed newest lease.
        bridge.close()
        XCTAssertFalse(bridge.isDrained)
        bridge.abandonDestroyedJavaScriptRuntime()
        XCTAssertTrue(bridge.isDrained)
    }

    func testCloseAcceptsLateReceiptAndNeverPublishesItsFrame() async throws {
        let bridge = try makeBridge()
        try await load(bridge)
        bridge.offer(frame: try frame(1))
        let work = try await next(bridge)
        bridge.onCompletedFrame = { _ in XCTFail("A closed lease cannot publish") }
        bridge.close()
        XCTAssertFalse(bridge.isDrained)
        XCTAssertTrue(bridge.finish(id: try string(work, "id"), receipt: receipt()))
        XCTAssertFalse(bridge.isDrained, "The borrowed frame completing does not release Dawn's native canvas")
        let detach = try await next(bridge)
        XCTAssertEqual(detach["kind"] as? String, "detach")
        XCTAssertTrue(bridge.finish(id: try string(detach,"id"), receipt: receipt()))
        let finished = await bridge.next()
        XCTAssertEqual(finished?["kind"] as? String, "finished")
        XCTAssertTrue(bridge.isDrained)
        XCTAssertFalse(bridge.finish(id: try string(work, "id"), receipt: receipt()))
    }

    func testGenerationSwitchRejectsLateFrameThenLoadsNewestModel() async throws {
        let bridge = try makeBridge()
        try await load(bridge)
        bridge.offer(frame: try frame(1)); let stale = try await next(bridge)
        bridge.configure(pipeline: "typegpu", timing: "live", model: .depthartBase, epoch: 1, generation: 2)
        bridge.offer(frame: try frame(2)); bridge.offer(frame: try frame(3))
        var delivered: [UInt64] = []
        bridge.onCompletedFrame = { delivered.append($0.sourceFrame.geometry.id) }
        XCTAssertTrue(bridge.finish(id: try string(stale, "id"), receipt: receipt()))
        let load = try await next(bridge)
        XCTAssertEqual(load["model"] as? String, "depthartBase")
        XCTAssertTrue(bridge.finish(id: try string(load, "id"), receipt: receipt(2)))
        let current = try await next(bridge)
        XCTAssertEqual((current["frameId"] as? NSNumber)?.uint64Value, 3)
        XCTAssertTrue(bridge.finish(id: try string(current, "id"), receipt: receipt(2)))
        XCTAssertEqual(delivered, [3]); bridge.close()
    }

    func testDrawReusesCompletedSourceWithoutNewInferenceOrHistoryAdvance() async throws {
        let bridge = try makeBridge()
        try await load(bridge)
        var completed: ReconstructCompletion?
        bridge.onCompletedFrame = { completed = $0 }
        bridge.offer(frame: try frame(5)); let infer = try await next(bridge)
        XCTAssertTrue(bridge.finish(id: try string(infer, "id"), receipt: receipt()))
        XCTAssertNil(completed?.gpuMilliseconds,"Missing render GPU telemetry must stay unavailable, never become a fabricated zero")
        XCTAssertEqual(completed?.queueCompletionMilliseconds,4)
        XCTAssertNil(completed?.producerEncodeMilliseconds)
        bridge.offer(frame: try frame(5)) // A high-refresh view may offer the same AR frame again.
        bridge.requestDraw(); let draw = try await next(bridge)
        XCTAssertEqual(draw["op"] as? String, "draw")
        XCTAssertEqual((draw["frameId"] as? NSNumber)?.uint64Value, 5)
        XCTAssertNil(draw["outputSurface"])
        XCTAssertTrue(bridge.finish(id: try string(draw, "id"), receipt: receipt()))
        bridge.close()
    }

    func testInactiveHandoffDrainsOnlyAfterExplicitCanvasDetachReceipt() async throws {
        let bridge = try makeBridge()
        try await load(bridge)
        bridge.offer(frame: try frame(1)); let frame = try await next(bridge)
        XCTAssertTrue(bridge.finish(id: try string(frame,"id"), receipt: receipt()))
        bridge.configure(pipeline: "coremlMetal", timing: "matched", model: .depthartSmall, epoch: 1, generation: 2, active: false)
        let drainFinished = expectation(description: "safe drawable owner handoff")
        let drainTask = Task { await bridge.drain(); drainFinished.fulfill() }
        let detach = try await next(bridge)
        XCTAssertEqual(detach["kind"] as? String, "detach")
        XCTAssertFalse(bridge.isDrained)
        XCTAssertTrue(bridge.finish(id: try string(detach,"id"), receipt: receipt()))
        await fulfillment(of: [drainFinished], timeout: 1)
        await drainTask.value
        // Inactive selection keeps a waiter; it does not destroy model weights.
        let restarted = expectation(description: "same worker wakes on reselection")
        bridge.next { work in
            XCTAssertEqual(work?["kind"] as? String, "load")
            XCTAssertEqual((work?["generation"] as? NSNumber)?.uint64Value, 3)
            restarted.fulfill()
        }
        bridge.configure(pipeline: "typegpu", timing: "matched", model: .depthartSmall, epoch: 1, generation: 3)
        await fulfillment(of: [restarted], timeout: 1)
        bridge.abandonDestroyedJavaScriptRuntime()
    }

    func testCameraPrerollRemainsNativeUntilMetalDrainAcknowledgesDawnAcquisition() async throws {
        let bridge=try makeBridge()
        XCTAssertTrue(bridge.nativePrerollAllowed)
        XCTAssertFalse(bridge.dawnOwnsPresentation)
        try await load(bridge)
        var acquired:(()->Void)?
        bridge.onAcquirePresentation={ generation,done in XCTAssertEqual(generation,1);acquired=done }
        bridge.offer(frame:try frame(1))
        var delivered:[String:Any]?
        bridge.next { delivered=$0 }
        XCTAssertNotNil(acquired)
        XCTAssertNil(delivered,"Dawn cannot receive the layer while native Metal work is draining")
        XCTAssertFalse(bridge.nativePrerollAllowed,"Stop new native drawable acquisitions before drain begins")
        XCTAssertFalse(bridge.dawnOwnsPresentation)
        bridge.offer(frame:try frame(2))
        acquired?()
        XCTAssertEqual((delivered?["frameId"] as? NSNumber)?.uint64Value,2)
        XCTAssertTrue(bridge.dawnOwnsPresentation)
        XCTAssertFalse(bridge.nativePrerollAllowed)
        bridge.abandonDestroyedJavaScriptRuntime()
    }

    func testLeavingDepthARTDuringLoadRetiresModelEvenWithoutDawnCanvas() async throws {
        let bridge=try makeBridge()
        let loading=try await next(bridge)
        XCTAssertTrue(bridge.modelResourcesResident,"A borrowed load may already allocate weights")
        XCTAssertFalse(bridge.dawnOwnsPresentation)
        bridge.configure(pipeline:"typegpu",timing:"matched",model:.depthartSmall,epoch:1,generation:2,active:false,releaseModel:true)
        XCTAssertTrue(bridge.finish(id:try string(loading,"id"),receipt:receipt()))
        let retirement=try await next(bridge)
        XCTAssertEqual(retirement["kind"] as? String,"detach")
        XCTAssertEqual(retirement["releaseModel"] as? Bool,true)
        XCTAssertFalse(bridge.isDrained)
        XCTAssertTrue(bridge.modelResourcesResident)
        XCTAssertTrue(bridge.finish(id:try string(retirement,"id"),receipt:receipt(2)))
        XCTAssertFalse(bridge.modelResourcesResident)
        XCTAssertTrue(bridge.isDrained)
        bridge.close()
    }

    func testABHandoffRetainsModelAndGPUFailureReturnsCameraOnlyAfterDetach() async throws {
        let bridge=try makeBridge()
        try await load(bridge)
        bridge.offer(frame:try frame(1));let infer=try await next(bridge)
        XCTAssertTrue(bridge.finish(id:try string(infer,"id"),receipt:receipt(error:"GPU inference failed")))
        XCTAssertFalse(bridge.nativePrerollAllowed)
        let detach=try await next(bridge)
        XCTAssertEqual(detach["releaseModel"] as? Bool,false)
        XCTAssertTrue(bridge.finish(id:try string(detach,"id"),receipt:receipt()))
        XCTAssertTrue(bridge.modelResourcesResident,"Renderer-only detach preserves same-model A↔B reuse")
        XCTAssertTrue(bridge.nativePrerollAllowed)
        XCTAssertFalse(bridge.dawnOwnsPresentation)
        bridge.abandonDestroyedJavaScriptRuntime()
    }

    func testLivePresentsNewestCameraWithCompletedDepthBeforeNextInference() async throws {
        let bridge = try makeBridge(timing: "live")
        try await load(bridge)
        bridge.offer(frame: try frame(1)); let infer = try await next(bridge)
        bridge.offer(frame: try frame(2)); bridge.offer(frame: try frame(3))
        XCTAssertTrue(bridge.finish(id: try string(infer,"id"), receipt: receipt()))
        let liveDraw = try await next(bridge)
        XCTAssertEqual(liveDraw["op"] as? String, "draw")
        XCTAssertEqual((liveDraw["frameId"] as? NSNumber)?.uint64Value, 1)
        XCTAssertEqual((liveDraw["cameraFrameId"] as? NSNumber)?.uint64Value, 3)
        XCTAssertTrue(bridge.finish(id: try string(liveDraw,"id"), receipt: receipt()))
        let nextInfer = try await next(bridge)
        XCTAssertEqual(nextInfer["op"] as? String, "infer")
        XCTAssertEqual((nextInfer["frameId"] as? NSNumber)?.uint64Value, 3)
        bridge.abandonDestroyedJavaScriptRuntime()
    }

    func testObsoleteHybridProducerIsDrainedWithoutPublishingOrCallingConsumer() async throws {
        let bridge = try makeBridge(pipeline: "typegpuMetal")
        try await load(bridge)
        let device = try XCTUnwrap(MTLCreateSystemDefaultDevice())
        let queue = try XCTUnwrap(device.makeCommandQueue())
        let producer = try XCTUnwrap(device.makeSharedEvent())
        bridge.offer(frame: try frame(4)); let stale = try await next(bridge)
        let output = try XCTUnwrap(stale["outputSurface"] as? [String: Any])
        let wait = try XCTUnwrap(output["waitFence"] as? [String: String])
        let raw = try XCTUnwrap(UnsafeRawPointer(bitPattern: try XCTUnwrap(UInt(try XCTUnwrap(wait["pointer"])))))
        let release = try XCTUnwrap(Unmanaged<AnyObject>.fromOpaque(raw).takeUnretainedValue() as? MTLSharedEvent)
        bridge.configure(pipeline: "coremlMetal", timing: "matched", model: .depthartSmall, epoch: 1, generation: 2, active: false)
        bridge.onHybridWork = { _,_ in XCTFail("Obsolete shared data must not reach Metal history") }
        bridge.onCompletedFrame = { _ in XCTFail("Obsolete shared data must not publish") }
        XCTAssertTrue(bridge.finish(id: try string(stale,"id"), receipt: receipt(fences: [[
            "pointer": String(UInt(bitPattern: Unmanaged.passUnretained(producer as AnyObject).toOpaque())),"value":"8"]])))
        XCTAssertFalse(bridge.isDrained)
        let command = try XCTUnwrap(queue.makeCommandBuffer())
        command.encodeSignalEvent(producer, value: 8); command.commit()
        await bridge.drain()
        XCTAssertEqual(release.signaledValue, 1)
        bridge.close()
    }

    func testHybridR32IOSurfaceAndBidirectionalFenceOwnership() async throws {
        let bridge = try makeBridge(pipeline: "typegpuMetal")
        guard bridge.interopCapability["r32FloatIOSurface"] as? Bool == true else {
            throw XCTSkip("Host GPU does not support R32Float IOSurface")
        }
        try await load(bridge)
        let device = try XCTUnwrap(MTLCreateSystemDefaultDevice())
        let producer = try XCTUnwrap(device.makeCommandQueue())
        let consumer = try XCTUnwrap(device.makeCommandQueue())
        let producerOne = try XCTUnwrap(device.makeSharedEvent())
        let producerTwo = try XCTUnwrap(device.makeSharedEvent())
        let pixel = try XCTUnwrap(device.makeBuffer(length: 256, options: .storageModeShared))
        let finished = expectation(description: "Metal waited for both exported events")
        let producerTimed = expectation(description: "all producer events completed")
        bridge.onTiming = { value in
            XCTAssertEqual(value.measurement,"shared-event-wall")
            XCTAssertEqual(value.frameID,9)
            XCTAssertNil(value.inferenceGpuMilliseconds,"CPU shared-event observation is not a GPU duration")
            XCTAssertNotNil(value.producerCompletionLatencyMilliseconds)
            XCTAssertEqual(value.telemetryReadbackBytes,0)
            producerTimed.fulfill()
        }
        var completion: ((Result<Void, Error>) -> Void)?
        var release: ReconstructGPUFence?
        var rawTexture: MTLTexture?
        bridge.onHybridWork = { input, done in
            XCTAssertEqual(input.depthTexture.pixelFormat, .r32Float)
            XCTAssertEqual(input.depthTexture.width, 448)
            XCTAssertEqual(input.waits.count, 2)
            XCTAssertEqual(input.sourceFrame.geometry.id, 9)
            release = input.release
            rawTexture = input.depthTexture
            let command = consumer.makeCommandBuffer()!
            for wait in input.waits { command.encodeWaitForEvent(wait.event, value: wait.value) }
            let blit = command.makeBlitCommandEncoder()!
            blit.copy(from: input.depthTexture, sourceSlice: 0, sourceLevel: 0, sourceOrigin: MTLOrigin(x:0,y:0,z:0),
                sourceSize: MTLSize(width:1,height:1,depth:1), to: pixel, destinationOffset: 0,
                destinationBytesPerRow: 256, destinationBytesPerImage: 256)
            blit.endEncoding()
            command.encodeSignalEvent(input.release.event, value: input.release.value)
            command.addCompletedHandler { _ in finished.fulfill() }
            completion = done
            command.commit()
        }
        bridge.offer(frame: try frame(9)); let work = try await next(bridge)
        let output = try XCTUnwrap(work["outputSurface"] as? [String: Any])
        XCTAssertEqual(output["format"] as? String, "r32float")
        let pointer = try XCTUnwrap(UInt(try string(output, "pointer")))
        let surface = Unmanaged<IOSurfaceRef>.fromOpaque(try XCTUnwrap(UnsafeRawPointer(bitPattern: pointer))).takeUnretainedValue()
        XCTAssertEqual(IOSurfaceGetBytesPerElement(surface), 4)
        XCTAssertEqual(IOSurfaceGetWidth(surface), 448)
        let fenceValues = [producerOne,producerTwo].map { event in
            ["pointer": String(UInt(bitPattern: Unmanaged.passUnretained(event as AnyObject).toOpaque())), "value": "7"]
        }
        XCTAssertTrue(bridge.finish(id: try string(work, "id"), receipt: receipt(fences: fenceValues)))
        XCTAssertFalse(bridge.isDrained, "JS acknowledgement does not release a Metal consumer lease")
        let command = try XCTUnwrap(producer.makeCommandBuffer())
        let pass = MTLRenderPassDescriptor()
        pass.colorAttachments[0].texture = try XCTUnwrap(rawTexture)
        pass.colorAttachments[0].loadAction = .clear
        pass.colorAttachments[0].storeAction = .store
        pass.colorAttachments[0].clearColor = MTLClearColor(red: -0.375, green: 0, blue: 0, alpha: 1)
        let render = try XCTUnwrap(command.makeRenderCommandEncoder(descriptor: pass))
        render.endEncoding()
        command.encodeSignalEvent(producerOne, value: 7)
        command.encodeSignalEvent(producerTwo, value: 7)
        command.commit()
        await fulfillment(of: [finished,producerTimed], timeout: 3)
        XCTAssertEqual(release?.event.signaledValue, 1)
        XCTAssertEqual(pixel.contents().load(as: Float.self), -0.375, accuracy: 0.000001,
            "R32Float shared render attachment must preserve signed disparity, without UNORM clamping")
        bridge.close()
        completion?(.success(()))
        XCTAssertFalse(bridge.isDrained,"Closing also waits for model-resource retirement, even in hybrid mode")
        let retirement=try await next(bridge)
        XCTAssertEqual(retirement["releaseModel"] as? Bool,true)
        XCTAssertTrue(bridge.finish(id:try string(retirement,"id"),receipt:receipt()))
        XCTAssertTrue(bridge.isDrained)
    }

    func testTimestampTelemetryAcceptsOnlyCurrentKnownInferenceAndNeverRenamesWallTime() async throws {
        let bridge = try makeBridge()
        var capabilities:[String:Any]?
        bridge.onCapabilities = { capabilities=$0 }
        let load = try await next(bridge)
        XCTAssertNotNil(load["nativeCapabilities"])
        var loaded=receipt();loaded["capabilities"]=["timestampQuery":true,"r32RenderAttachment":true]
        XCTAssertTrue(bridge.finish(id:try string(load,"id"),receipt:loaded))
        XCTAssertEqual(capabilities?["timestampQuery"] as? Bool,true)
        bridge.offer(frame:try frame(7));let work=try await next(bridge)
        XCTAssertTrue(bridge.finish(id:try string(work,"id"),receipt:receipt()))
        var values:[ReconstructTimingMeasurement]=[]
        bridge.onTiming = { values.append($0) }
        let timestamp:[String:Any] = ["generation":1,"frameId":7,"measurement":"timestamp-query",
            "inferenceGpuMilliseconds":12.345,"telemetryReadbackBytes":16]
        XCTAssertFalse(bridge.reportTiming(id:"unknown",measurement:timestamp))
        XCTAssertTrue(bridge.reportTiming(id:try string(work,"id"),measurement:timestamp))
        XCTAssertFalse(bridge.reportTiming(id:try string(work,"id"),measurement:timestamp),"Duplicate query samples must not count twice")
        XCTAssertEqual(values.count,1)
        XCTAssertEqual(values.first?.inferenceGpuMilliseconds,12.345)
        XCTAssertNil(values.first?.producerCompletionLatencyMilliseconds)
        bridge.configure(pipeline:"typegpu",timing:"matched",model:.depthartBase,epoch:1,generation:2)
        XCTAssertFalse(bridge.reportTiming(id:try string(work,"id"),measurement:timestamp))
        bridge.abandonDestroyedJavaScriptRuntime()
    }

    func testRenderTimestampMatchesDisplayedLiveCameraAndDoesNotBecomeInferenceOnRedraw() async throws {
        let bridge=try makeBridge(timing:"live")
        bridge.setTimingDebugEnabled(true)
        try await load(bridge)
        bridge.offer(frame:try frame(1));let infer=try await next(bridge)
        bridge.offer(frame:try frame(2))
        XCTAssertTrue(bridge.finish(id:try string(infer,"id"),receipt:receipt()))
        let draw=try await next(bridge)
        XCTAssertEqual(draw["op"] as? String,"draw")
        XCTAssertEqual((draw["cameraFrameId"] as? NSNumber)?.uint64Value,2)
        var values:[ReconstructTimingMeasurement]=[];bridge.onTiming={values.append($0)}
        var timing:[String:Any]=["generation":1,"frameId":1,"cameraFrameId":1,"measurement":"timestamp-query","renderGpuMilliseconds":0.75,"telemetryReadbackBytes":16]
        XCTAssertFalse(bridge.reportTiming(id:try string(draw,"id"),measurement:timing),"The previous depth source is not the displayed live camera")
        timing["cameraFrameId"]=2
        XCTAssertTrue(bridge.reportTiming(id:try string(draw,"id"),measurement:timing))
        XCTAssertEqual(values.first?.cameraFrameID,2)
        XCTAssertEqual(values.first?.renderGpuMilliseconds,0.75)
        XCTAssertNil(values.first?.inferenceGpuMilliseconds)
        XCTAssertFalse(bridge.reportTiming(id:try string(draw,"id"),measurement:timing))
        var both:[String:Any]=["generation":1,"frameId":1,"cameraFrameId":1,"measurement":"timestamp-query","renderGpuMilliseconds":0.5,"inferenceGpuMilliseconds":6.25,"telemetryReadbackBytes":32]
        XCTAssertTrue(bridge.reportTiming(id:try string(infer,"id"),measurement:both))
        both["telemetryReadbackBytes"]=16
        XCTAssertFalse(bridge.reportTiming(id:try string(infer,"id"),measurement:both))
        bridge.abandonDestroyedJavaScriptRuntime()
    }

    func testBenchmarkRawTimestampDiagnosticsAreBoundedAndInvalidRenderRemainsUnavailable() async throws {
        let bridge=try makeBridge()
        bridge.setTimingDebugEnabled(true)
        let loading=try await next(bridge)
        XCTAssertEqual(loading["timingDebug"] as? Bool,true)
        XCTAssertTrue(bridge.finish(id:try string(loading,"id"),receipt:receipt()))
        var arrivals:[ReconstructTimingMeasurement]=[];bridge.onTiming={arrivals.append($0)}
        for id in 1...10 {
            bridge.offer(frame:try frame(UInt64(id)));let work=try await next(bridge)
            let diagnostic:[String:Any]=["backend":"separate-query-sets/raw-render-pass-v2","slot":0,
                "render":["begin":"0","end":"0","status":"zero-begin"]]
            XCTAssertTrue(bridge.reportTiming(id:try string(work,"id"),measurement:["generation":1,"frameId":id,"cameraFrameId":id,
                "measurement":"timestamp-query","renderTimestampStatus":"zero-begin","diagnostic":diagnostic,"telemetryReadbackBytes":32]))
            XCTAssertTrue(bridge.finish(id:try string(work,"id"),receipt:receipt()))
        }
        XCTAssertEqual(arrivals.count,10)
        XCTAssertEqual(arrivals.filter{$0.diagnostic != nil}.count,8)
        XCTAssertTrue(arrivals.allSatisfy{$0.renderGpuMilliseconds == nil})
        XCTAssertTrue(arrivals.allSatisfy{$0.renderTimestampStatus=="zero-begin"})
        bridge.setTimingDebugEnabled(false)
        bridge.offer(frame:try frame(11));let last=try await next(bridge)
        XCTAssertFalse(bridge.reportTiming(id:try string(last,"id"),measurement:["generation":1,"frameId":11,"cameraFrameId":11,
            "measurement":"timestamp-query","renderTimestampStatus":"zero-end","diagnostic":["backend":"should-not-record"],"telemetryReadbackBytes":16]))
        XCTAssertNil(arrivals.last?.diagnostic)
        bridge.abandonDestroyedJavaScriptRuntime()
    }

    func testHybridKeepsOneInferenceUntilMetalCompletesAndOnlyQueuesLatestCamera() async throws {
        let bridge=try makeBridge(pipeline:"typegpuMetal")
        XCTAssertEqual(bridge.interopCapability["slots"] as? Int,3)
        try await load(bridge)
        var done:((Result<Void,Error>)->Void)?
        var input:ReconstructHybridInput?
        var consumerCount=0
        bridge.onHybridWork={ value,completion in input=value;done=completion;consumerCount += 1 }
        bridge.offer(frame:try frame(1));let first=try await next(bridge)
        XCTAssertTrue(bridge.finish(id:try string(first,"id"),receipt:receipt(fences:[])))
        bridge.offer(frame:try frame(2));bridge.offer(frame:try frame(3));bridge.offer(frame:try frame(4))
        var nextWork:[String:Any]?
        bridge.next { nextWork=$0 }
        XCTAssertNil(nextWork,"EndAccess/submission is not a GPU-completion boundary")
        XCTAssertEqual(consumerCount,1,"A second NN inference must not reach a busy Metal postprocessor")
        let previous=try XCTUnwrap(input)
        previous.release.event.signaledValue=previous.release.value
        done?(.success(()))
        XCTAssertEqual((nextWork?["frameId"] as? NSNumber)?.uint64Value,4)
        let surface=try XCTUnwrap(nextWork?["outputSurface"] as? [String:Any])
        let fence=try XCTUnwrap(surface["waitFence"] as? [String:String])
        XCTAssertEqual(fence["value"],"1")
        bridge.abandonDestroyedJavaScriptRuntime()
    }

    func testRecoverableConsumerDropKeepsLatestDepthAndFatalErrorPreservesDetails() async throws {
        let bridge=try makeBridge(pipeline:"typegpuMetal")
        try await load(bridge)
        var done:((Result<Void,Error>)->Void)?
        var input:ReconstructHybridInput?
        bridge.onHybridWork={ value,completion in input=value;done=completion }
        bridge.onCompletedFrame={_ in XCTFail("A rejected raw depth must not publish a new surface")}
        var failures:[String]=[]
        bridge.onFailure={failures.append($0)}
        bridge.offer(frame:try frame(1));let first=try await next(bridge)
        XCTAssertTrue(bridge.finish(id:try string(first,"id"),receipt:receipt(fences:[])))
        let dropped=expectation(description:"recoverable drop releases pending inference")
        bridge.offer(frame:try frame(2))
        var nextWork:[String:Any]?
        bridge.next { nextWork=$0;dropped.fulfill() }
        let previous=try XCTUnwrap(input)
        previous.release.event.signaledValue=previous.release.value
        done?(.failure(NSError(domain:"Relight.ReconstructMetal",code:2,userInfo:[NSLocalizedDescriptionKey:"postprocess output slot busy","ReconstructRecoverableDrop":true])))
        await fulfillment(of:[dropped],timeout:2)
        XCTAssertTrue(failures.isEmpty)
        XCTAssertEqual((bridge.ownershipDiagnostics["recoverableDropCount"] as? NSNumber)?.uint64Value,1)
        let second=try XCTUnwrap(nextWork)
        XCTAssertTrue(bridge.finish(id:try string(second,"id"),receipt:receipt(fences:[])))
        let failed=expectation(description:"fatal GPU error is preserved")
        bridge.onFailure={ message in failures.append(message);failed.fulfill() }
        done?(.failure(NSError(domain:"MTLCommandBufferErrorDomain",code:8,userInfo:[NSLocalizedDescriptionKey:"GPU page fault at raw-depth read"])))
        await fulfillment(of:[failed],timeout:2)
        XCTAssertTrue(failures.last?.contains("MTLCommandBufferErrorDomain:8")==true)
        XCTAssertTrue(failures.last?.contains("GPU page fault at raw-depth read")==true)
        XCTAssertTrue(failures.last?.contains("frame=2 generation=1")==true)
        bridge.abandonDestroyedJavaScriptRuntime()
    }
}
