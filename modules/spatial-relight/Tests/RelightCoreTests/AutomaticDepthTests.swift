import CoreVideo
import XCTest
import simd
@testable import RelightCore

final class AutomaticDepthTests: XCTestCase {
    private func geometry() -> FrameGeometry {
        FrameGeometry(id: 7, timestamp: 1, epoch: 3, imageWidth: 160, imageHeight: 120,
            intrinsics: simd_float3x3(columns: (SIMD3(200,0,0),SIMD3(0,200,0),SIMD3(79.5,59.5,1))), cameraToWorld: matrix_identity_float4x4)
    }
    private func patch(_ id: UUID = UUID(), frontal: Bool = false) -> CalibrationPatch {
        CalibrationPatch(anchorID: id, center: SIMD3(0,0,-1),
            normal: frontal ? SIMD3(0,0,1) : simd_normalize(SIMD3<Float>(0,1,1)), tangent: SIMD3(1,0,0),
            bitangent: frontal ? SIMD3(0,1,0) : simd_normalize(SIMD3<Float>(0,1,-1)), halfExtent: 0.18)
    }
    private func buffer(width: Int, height: Int, format: OSType, stride: Int) throws -> CVPixelBuffer {
        let memory = UnsafeMutableRawPointer.allocate(byteCount: stride * height, alignment: 64)
        memory.initializeMemory(as: UInt8.self, repeating: 0xff, count: stride * height)
        var result: CVPixelBuffer?
        let status = CVPixelBufferCreateWithBytes(kCFAllocatorDefault,width,height,format,memory,stride,
            { _, p in if let p { UnsafeMutableRawPointer(mutating: p).deallocate() } },nil,nil,&result)
        if status != kCVReturnSuccess { memory.deallocate(); throw GeometryError.invalidInput }
        return try XCTUnwrap(result)
    }
    private func frame(_ patches: [CalibrationPatch], manual: Bool = false) throws -> FramePacket {
        var frame = FramePacket(geometry: geometry(),image: try buffer(width:160,height:120,format:kCVPixelFormatType_32BGRA,stride:640),
            displayTransform: .identity,projection:matrix_identity_float4x4,trackingNormal:true,calibration:manual ? patches.first : nil)
        frame.calibrationCandidates = patches; frame.calibrationLocked = manual
        return frame
    }
    private func raw(for plane: CalibrationPatch) -> RawDepth {
        let g = geometry()
        let values = (0..<120).flatMap { y in (0..<160).map { x -> Float in
            // Extend the same plane beyond the small calibration patch.
            let wide = CalibrationPatch(anchorID: plane.anchorID,center:plane.center,normal:plane.normal,tangent:plane.tangent,bitangent:plane.bitangent,halfExtent:4)
            let z = Geometry.planeAxialDepth(pixel: SIMD2(Float(x),Float(y)),geometry:g,patch:wide)!
            return (1/z - 0.2)/0.4
        }}
        return RawDepth(width:160,height:120,values:values,confidence:[],validity:Array(repeating:true,count:values.count),modelToImage:matrix_identity_float3x3,semantics:.affineDisparity)
    }
    func testSensorReaderHonorsIndependentPaddedRowsAndBuildsMetricGeometryWithoutCalibration() throws {
        let depth = try buffer(width:6,height:4,format:kCVPixelFormatType_DepthFloat32,stride:64)
        let confidence = try buffer(width:6,height:4,format:kCVPixelFormatType_OneComponent8,stride:32)
        CVPixelBufferLockBaseAddress(depth,[]); CVPixelBufferLockBaseAddress(confidence,[])
        for y in 0..<4 {
            let row = CVPixelBufferGetBaseAddress(depth)!.advanced(by:y*64).assumingMemoryBound(to:Float.self)
            let scores = CVPixelBufferGetBaseAddress(confidence)!.advanced(by:y*32).assumingMemoryBound(to:UInt8.self)
            for x in 0..<6 { row[x] = 2; scores[x] = 2 }
        }
        CVPixelBufferGetBaseAddress(depth)!.assumingMemoryBound(to:Float.self)[1] = .nan
        CVPixelBufferGetBaseAddress(confidence)!.advanced(by:32).assumingMemoryBound(to:UInt8.self)[2] = 0
        CVPixelBufferUnlockBaseAddress(depth,[]); CVPixelBufferUnlockBaseAddress(confidence,[])
        let raw = try SensorDepthReader.read(SensorDepthBuffers(depth:depth,confidence:confidence),imageWidth:160,imageHeight:120)
        XCTAssertEqual(raw.values[2*6+3],2); XCTAssertEqual(raw.values[1],0); XCTAssertEqual(raw.confidence[8],0)
        XCTAssertEqual(raw.semantics,.metricDepth)
        let snapshot = try Geometry.makeSnapshot(geometry:geometry(),calibration:nil,raw:raw,modelVersion:"sceneDepth")
        XCTAssertEqual(snapshot.scale,1); XCTAssertEqual(snapshot.calibrationShift,0)
        XCTAssertFalse(snapshot.indices.isEmpty)
        for vertex in snapshot.vertices where vertex.position.w > 0 { XCTAssertEqual(vertex.position.z,-2,accuracy:0.00001) }
        XCTAssertThrowsError(try Geometry.makeSnapshot(geometry:geometry(),calibration:nil,trackingNormal:false,raw:raw,modelVersion:"sceneDepth"))
        XCTAssertEqual(Geometry.freshness(age:0.66),0)
    }
    func testSensorMeshUsesSameFrameIntrinsicsPoseAndOriginalImageOrientation() throws {
        let depth = try buffer(width:6,height:4,format:kCVPixelFormatType_DepthFloat32,stride:64)
        CVPixelBufferLockBaseAddress(depth,[])
        for y in 0..<4 { let row = CVPixelBufferGetBaseAddress(depth)!.advanced(by:y*64).assumingMemoryBound(to:Float.self); for x in 0..<6 { row[x] = 2 } }
        CVPixelBufferUnlockBaseAddress(depth,[])
        let raw = try SensorDepthReader.read(SensorDepthBuffers(depth:depth,confidence:nil),imageWidth:160,imageHeight:120)
        var pose = simd_float4x4(simd_quatf(angle:0.4,axis:SIMD3(0,1,0)))
        pose.columns.3 = SIMD4(1,2,3,1)
        let sameFrame = FrameGeometry(id:9,timestamp:7,epoch:4,imageWidth:160,imageHeight:120,intrinsics:geometry().intrinsics,cameraToWorld:pose)
        let snapshot = try Geometry.makeSnapshot(geometry:sameFrame,calibration:nil,raw:raw,modelVersion:"sceneDepth")
        XCTAssertEqual(snapshot.source.id,9); XCTAssertEqual(snapshot.source.timestamp,7)
        let first = snapshot.vertices[0].position
        let expectedPixel = raw.modelToImage * SIMD3<Float>(0,0,1)
        let expected = try XCTUnwrap(Geometry.unproject(pixel:SIMD2(expectedPixel.x,expectedPixel.y),axialDepth:2,geometry:sameFrame))
        XCTAssertEqual(first.x,expected.x,accuracy:0.00001); XCTAssertEqual(first.y,expected.y,accuracy:0.00001); XCTAssertEqual(first.z,expected.z,accuracy:0.00001)
        let projected = try XCTUnwrap(Geometry.project(world:expected,geometry:sameFrame))
        XCTAssertEqual(projected.x,expectedPixel.x,accuracy:0.0001); XCTAssertEqual(projected.y,expectedPixel.y,accuracy:0.0001)
    }
    func testCurrentSurfaceWinsAndAlternativeRequiresTwoConsecutivePasses() {
        let a = UUID(), b = UUID(), c = UUID()
        var selection = CalibrationSelection()
        XCTAssertEqual(selection.resolve(successful:[a],locked:false),a)
        XCTAssertNil(selection.resolve(successful:[b],locked:false))
        XCTAssertEqual(selection.current,a)
        XCTAssertEqual(selection.resolve(successful:[b,a],locked:false),a)
        XCTAssertNil(selection.resolve(successful:[b],locked:false))
        XCTAssertNil(selection.resolve(successful:[],locked:false))
        XCTAssertNil(selection.resolve(successful:[b],locked:false))
        XCTAssertNil(selection.resolve(successful:[c],locked:false))
        XCTAssertEqual(selection.resolve(successful:[c],locked:false),c)
    }
    func testManualLockNeverUsesAutomaticCandidatesAndUnlockInvalidatesSelection() throws {
        let engine = AutomaticGeometry(), plane = patch(), alternative = patch()
        let raw = raw(for:plane)
        var locked = try frame([alternative],manual:true)
        locked = FramePacket(geometry:locked.geometry,image:locked.image,displayTransform:.identity,projection:matrix_identity_float4x4,trackingNormal:true,calibration:nil)
        locked.calibrationLocked = true; locked.calibrationCandidates = [alternative]
        XCTAssertThrowsError(try engine.makeSnapshot(frame:locked,raw:raw,version:"V2",milliseconds:1,revision:1,profiler:nil))
        let unlocked = try engine.makeSnapshot(frame:frame([plane]),raw:raw,version:"V2",milliseconds:1,revision:2,profiler:nil)
        XCTAssertNotNil(unlocked.0); XCTAssertEqual(unlocked.1?.anchorID,plane.anchorID)
    }
    func testLargePlaneFindsVisibleCenterWhenCentroidAndOriginalVerticesAreOffscreen() throws {
        let angle = -Float.pi/3
        let pose = simd_float4x4(columns:(SIMD4(1,0,0,0),SIMD4(0,cos(angle),sin(angle),0),SIMD4(0,-sin(angle),cos(angle),0),SIMD4(0,1.2,0,1)))
        let geometry = FrameGeometry(id:1,timestamp:1,epoch:1,imageWidth:1920,imageHeight:1440,
            intrinsics:simd_float3x3(columns:(SIMD3(1400,0,0),SIMD3(0,1400,0),SIMD3(959.5,719.5,1))),cameraToWorld:pose)
        let region:[SIMD2<Float>] = [SIMD2(-5,-12),SIMD2(5,-12),SIMD2(5,0),SIMD2(-5,0)]
        func makePatch(_ point:SIMD2<Float>) -> CalibrationPatch {
            CalibrationPatch(anchorID:UUID(),center:SIMD3(point.x,0,point.y),normal:SIMD3(0,1,0),tangent:SIMD3(1,0,0),bitangent:SIMD3(0,0,1),halfExtent:0.18)
        }
        let oldCentroid = region.reduce(SIMD2<Float>.zero,+)/Float(region.count)
        let oldCenters = [oldCentroid]+region.map {$0*0.8+oldCentroid*0.2}
        XCTAssertTrue(oldCenters.allSatisfy {CalibrationCandidateRanking.score(makePatch($0),geometry:geometry,displayTransform:.identity) == nil})
        for display in [CGAffineTransform.identity,CGAffineTransform(a:0,b:1,c:-1,d:0,tx:1,ty:0),CGAffineTransform(a:1.3,b:0,c:0,d:1.2,tx:-0.15,ty:-0.1)] {
            let visible = CalibrationCandidateRanking.visibleCenters(in:region,planeToWorld:matrix_identity_float4x4,geometry:geometry,displayTransform:display)
            XCTAssertGreaterThanOrEqual(visible.count,3)
            let center = visible.reduce(SIMD2<Float>.zero,+)/Float(visible.count)
            XCTAssertNotNil(CalibrationCandidateRanking.score(makePatch(center),geometry:geometry,displayTransform:display),"A V2-ready 36cm region remains in view")
            XCTAssertNotNil(CalibrationFootprint.center(near:center,in:region))
            for point in visible {
                for x:Float in [-0.18,0.18] { for z:Float in [-0.18,0.18] {
                    let pixel = try XCTUnwrap(Geometry.project(world:SIMD3(point.x+x,0,point.y+z),geometry:geometry))
                    let shown = CGPoint(x:CGFloat(pixel.x)/1920,y:CGFloat(pixel.y)/1440).applying(display)
                    XCTAssertTrue((0.02...0.98).contains(shown.x)); XCTAssertTrue((0.02...0.98).contains(shown.y))
                }}
            }
        }
    }
    func testSamePlaneOcclusionFindsAnotherRegionAndRetainsOtherPlaneRepresentatives() throws {
        let engine = AutomaticGeometry(), current = patch(), table = UUID(), wall = UUID(), floor = UUID()
        let left = CalibrationPatch(anchorID:UUID(),center:SIMD3(-0.3,0,-1),normal:current.normal,tangent:current.tangent,bitangent:current.bitangent,halfExtent:0.18)
        let right = CalibrationPatch(anchorID:UUID(),center:SIMD3(0.3,0,-1),normal:current.normal,tangent:current.tangent,bitangent:current.bitangent,halfExtent:0.18)
        let all = [RankedCalibrationCandidate(patch:current,planeID:table,score:3),RankedCalibrationCandidate(patch:left,planeID:table,score:2),RankedCalibrationCandidate(patch:right,planeID:table,score:1)]
        let original = raw(for:current)
        _ = try engine.makeSnapshot(frame:frame([current]),raw:original,version:"V2",milliseconds:1,revision:1,profiler:nil)
        var validity = original.validity!
        // A foreground object invalidates all samples in the old center block; other table blocks remain clear.
        for y in 0..<120 { for x in 0..<160 {
            if Geometry.planeAxialDepth(pixel:SIMD2(Float(x),Float(y)),geometry:geometry(),patch:current) != nil { validity[y*160+x] = false }
        }}
        let occluded = RawDepth(width:160,height:120,values:original.values,confidence:[],validity:validity,modelToImage:original.modelToImage,semantics:.affineDisparity)
        let chosen = CalibrationCandidateRanking.choose(all,currentID:current.anchorID,pendingID:nil,failures:[:])
        XCTAssertEqual(chosen.count,3)
        let first = try engine.makeSnapshot(frame:frame(chosen),raw:occluded,version:"V2",milliseconds:1,revision:1,profiler:nil)
        XCTAssertNil(first.0); let pending = try XCTUnwrap(engine.pendingCandidateID)
        XCTAssertNotEqual(pending,current.anchorID)
        let second = try engine.makeSnapshot(frame:frame(chosen),raw:occluded,version:"V2",milliseconds:1,revision:1,profiler:nil)
        XCTAssertEqual(second.1?.anchorID,pending)
        let other1 = patch(), other2 = patch()
        let diverse = all + [RankedCalibrationCandidate(patch:other1,planeID:wall,score:0.5),RankedCalibrationCandidate(patch:other2,planeID:floor,score:0.4)]
        let ordinary = CalibrationCandidateRanking.choose(diverse,currentID:current.anchorID,pendingID:nil,failures:[:])
        XCTAssertEqual(Set(ordinary.map(\.anchorID)),Set([current.anchorID,other1.anchorID,other2.anchorID]))
        let failedRepresentatives = [current.anchorID:UInt64(1),other1.anchorID:1,other2.anchorID:1]
        let untried = CalibrationCandidateRanking.choose(diverse,currentID:current.anchorID,pendingID:nil,failures:failedRepresentatives)
        XCTAssertEqual(Set(untried.map(\.anchorID)),Set([current.anchorID,left.anchorID,right.anchorID]),"Recently failed faces cannot starve clear regions on the current face")
        let verifying = CalibrationCandidateRanking.choose(diverse,currentID:current.anchorID,pendingID:pending,failures:engine.failures)
        XCTAssertEqual(verifying.count,3); XCTAssertTrue(verifying.contains {$0.anchorID == pending}); XCTAssertTrue(verifying.contains {$0.anchorID == other1.anchorID || $0.anchorID == other2.anchorID})
    }
    func testEmptyCandidateGapSurvivesMailboxSkippingAndRejectsLatePublication() throws {
        let engine = AutomaticGeometry(), a = patch(), b = patch(), raw = raw(for:patch())
        _ = try engine.makeSnapshot(frame:frame([a]),raw:raw,version:"V2",milliseconds:1,revision:1,profiler:nil)
        XCTAssertNil(try engine.makeSnapshot(frame:frame([b]),raw:raw,version:"V2",milliseconds:1,revision:1,profiler:nil).0)
        XCTAssertNotNil(try engine.makeSnapshot(frame:frame([b]),raw:raw,version:"V2",milliseconds:1,revision:1,profiler:nil).0,"An in-flight second B fit may finish but must not publish across a gap")
        var producer = CalibrationContinuity()
        XCTAssertEqual(producer.observe(usable:true),0)
        // The unusable frame is replaced in the latest mailbox and never reaches the worker.
        let gap = producer.observe(usable:false)
        var resumed = try frame([b]); resumed.calibrationContinuity = producer.observe(usable:true)
        resumed = FramePacket(geometry:resumed.geometry,image:resumed.image,displayTransform:.identity,projection:resumed.projection,trackingNormal:true,calibration:a,calibrationContinuity:gap)
        resumed.calibrationCandidates = [b]
        XCTAssertNil(try engine.makeSnapshot(frame:resumed,raw:raw,version:"V2",milliseconds:1,revision:1,profiler:nil).0,"B must pass twice after the gap")
        var render = RenderState(epoch:3,depthRevision:1); render.calibrationContinuity = gap
        XCTAssertFalse(render.acceptsDepth(from:try frame([b]),revision:1),"A pre-gap result cannot publish after the gap")
        XCTAssertTrue(render.acceptsDepth(from:resumed,revision:1))
        XCTAssertEqual(try engine.makeSnapshot(frame:resumed,raw:raw,version:"V2",milliseconds:1,revision:1,profiler:nil).1?.anchorID,b.anchorID)
    }
    func testInvalidRawPreparationInterruptsChallengeWithoutDiscardingCurrentSurface() throws {
        let engine = AutomaticGeometry(), a = patch(), b = patch(), raw = raw(for:patch())
        _ = try engine.makeSnapshot(frame:frame([a]),raw:raw,version:"V2",milliseconds:1,revision:1,profiler:nil)
        XCTAssertNil(try engine.makeSnapshot(frame:frame([b]),raw:raw,version:"V2",milliseconds:1,revision:1,profiler:nil).0)
        let invalid = RawDepth(width:1,height:1,values:[1],confidence:[],modelToImage:matrix_identity_float3x3)
        XCTAssertThrowsError(try engine.makeSnapshot(frame:frame([b]),raw:invalid,version:"V2",milliseconds:1,revision:1,profiler:nil))
        XCTAssertNil(engine.pendingCandidateID)
        XCTAssertNil(try engine.makeSnapshot(frame:frame([b]),raw:raw,version:"V2",milliseconds:1,revision:1,profiler:nil).0)
        engine.invalidateChallenge()
        XCTAssertNil(try engine.makeSnapshot(frame:frame([b]),raw:raw,version:"V2",milliseconds:1,revision:1,profiler:nil).0)
    }
    func testTransitionTimingsResetCurrentRegionAndRejectOldSourceRoundsAndTimestamps() {
        var diagnostics = DepthTransitionDiagnostics()
        let a = UUID(), b = UUID(), c = UUID()
        diagnostics.begin(at:100,generation:1)
        diagnostics.ready(at:101,regionID:a,generation:1)
        XCTAssertEqual(diagnostics.firstReadyMilliseconds,1000)
        diagnostics.lost(at:102,generation:1); diagnostics.ready(at:103,regionID:b,generation:1)
        XCTAssertEqual(diagnostics.lastSwitchMilliseconds,1000)
        diagnostics.begin(at:200,generation:2)
        diagnostics.lost(at:201,generation:1); diagnostics.ready(at:202,regionID:a,generation:1)
        diagnostics.ready(at:199,regionID:a,generation:2)
        XCTAssertNil(diagnostics.firstReadyMilliseconds); XCTAssertNil(diagnostics.lastSwitchMilliseconds)
        diagnostics.ready(at:202,regionID:c,generation:2)
        XCTAssertEqual(diagnostics.firstReadyMilliseconds,2000)
        XCTAssertNil(diagnostics.lastSwitchMilliseconds,"The first region of a new source cannot count as a switch")
        diagnostics.lost(at:203,generation:2); diagnostics.ready(at:204,regionID:a,generation:1)
        diagnostics.ready(at:201,regionID:a,generation:2)
        diagnostics.ready(at:205,regionID:c,generation:2)
        XCTAssertNil(diagnostics.lastSwitchMilliseconds,"Old timestamps cannot rewind the current region")
        diagnostics.lost(at:206,generation:2); diagnostics.ready(at:208,regionID:b,generation:2)
        XCTAssertEqual(diagnostics.lastSwitchMilliseconds,2000)
    }
    func testFailureGuidanceExplainsAutomaticSearchWithoutRequestingManualCalibration() {
        for error in [GeometryError.invalidInput,.calibrationUnavailable,.insufficientCalibration,.inconsistentCalibration,.insufficientDepthVariation,.emptySurface] {
            let automatic = error.guidance(manualLocked:false)
            XCTAssertTrue(automatic.contains("正在自动寻找")); XCTAssertFalse(automatic.contains("重新校准")); XCTAssertFalse(automatic.contains("解除锁定"))
            XCTAssertTrue(error.guidance(manualLocked:true).contains("解除锁定"))
            XCTAssertTrue(error.guidance(manualLocked:false,sensorDepth:true).contains("等待传感器数据恢复"))
        }
    }
    func testV2RejectsFrontalCandidateWhileDA3AllowsIt() {
        let plane = patch(frontal:true)
        XCTAssertNil(CalibrationCandidateRanking.score(plane,geometry:geometry(),displayTransform:.identity))
        XCTAssertNotNil(CalibrationCandidateRanking.score(plane,geometry:geometry(),displayTransform:.identity,requiresDepthVariation:false))
        XCTAssertNotNil(CalibrationCandidateRanking.score(patch(),geometry:geometry(),displayTransform:.identity))
    }
    func testThreeCandidatesSharePreparationAndOnlyWinnerBuildsOneMesh() throws {
        let engine = AutomaticGeometry(), valid = patch(), first = patch(frontal:true)
        let raw = raw(for:valid), profiler = PipelineProfiler()
        let bounds = Geometry.calibrationBounds(patch:valid,geometry:geometry(),raw:raw)
        XCTAssertLessThan(bounds.x.count * bounds.y.count,raw.width * raw.height / 2)
        let result = try engine.makeSnapshot(frame:frame([first,valid,patch()]),raw:raw,version:"V2",milliseconds:1,revision:1,profiler:profiler)
        XCTAssertEqual(result.1?.anchorID,valid.anchorID)
        XCTAssertEqual(profiler.snapshot().filter {$0.stage == .mesh}.count,1)
        XCTAssertEqual(profiler.snapshot().filter {$0.stage == .calibration}.count,2)
        let direct = try Geometry.makeSnapshot(geometry:geometry(),calibration:valid,raw:raw,modelVersion:"V2")
        XCTAssertEqual(result.0?.metricDepth,direct.metricDepth)
        XCTAssertEqual(result.0?.indices,direct.indices)
    }
    private final class RejectPreprocessing: CameraPreprocessing {
        func prepareInput(_ frame: FramePacket, modelSize: SIMD2<Int>, completion: @escaping (Result<PreparedCameraInput, Error>) -> Void) {
            XCTFail("Sensor source must never invoke model preprocessing")
            completion(.failure(GeometryError.invalidInput))
        }
    }
    func testSensorEngineReadiesWithoutLoadingAnyModelAndNeverInvokesPreprocessing() async throws {
        let ready = expectation(description:"sensor ready"), received = expectation(description:"sensor raw")
        let engine = DA3Engine(sceneDepth:true,preprocessor:RejectPreprocessing(),resourceBundle:Bundle(for:Self.self),
            onRawDepth: { frame, raw, version, _, _ in
                XCTAssertEqual(frame.geometry.id,7); XCTAssertEqual(raw.semantics,.metricDepth)
                XCTAssertEqual(version,"ARKit sceneDepth"); received.fulfill()
            },onStatus: { _, status in
                if status == .ready { ready.fulfill() }
                else { XCTFail("Sensor source must be ready without model loading: \(status)") }
            })
        await fulfillment(of:[ready],timeout:2)
        let depth = try buffer(width:6,height:4,format:kCVPixelFormatType_DepthFloat32,stride:64)
        CVPixelBufferLockBaseAddress(depth,[])
        for y in 0..<4 { let row = CVPixelBufferGetBaseAddress(depth)!.advanced(by:y*64).assumingMemoryBound(to:Float.self); for x in 0..<6 { row[x] = 1 } }
        CVPixelBufferUnlockBaseAddress(depth,[])
        var packet = try frame([])
        packet.sceneDepth = SensorDepthBuffers(depth:depth,confidence:nil)
        engine.resume(epoch:3); engine.submit(packet)
        await fulfillment(of:[received],timeout:2)
        XCTAssertEqual(engine.successfulPredictionCount,0)
        engine.close(); await engine.drain()
    }
    func testSourceSwitchAndUnlockRejectLateWorkWithoutChangingLightVersions() {
        let selection = DepthModelSelection(model:.daV2Small,sceneDepth:true)
        let sensor = selection.current
        selection.select(.daV2Small,generation:1)
        XCTAssertFalse(selection.accepts(sensor)); XCTAssertFalse(selection.current.sceneDepth)
        selection.select(.daV2Small,generation:2,sceneDepth:true)
        XCTAssertFalse(selection.accepts(sensor)); XCTAssertTrue(selection.current.sceneDepth)
        let gate = DepthWorkGate(); gate.resume(epoch:3)
        let locked = gate.token(for:3)!
        gate.setRevision(2)
        XCTAssertFalse(gate.accepts(locked))
        var versions = RuntimeVersions(sessionId:"s",sceneEpoch:1)
        versions.commit(documentChanged:false); versions.commit(documentChanged:false)
        XCTAssertEqual(versions.stateRevision,0); XCTAssertEqual(versions.appliedDraftSeq,0)
    }
}
