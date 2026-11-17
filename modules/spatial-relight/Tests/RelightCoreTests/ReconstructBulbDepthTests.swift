import XCTest
import CoreVideo
import simd
@testable import RelightCore

final class ReconstructBulbDepthTests: XCTestCase {
    private func fixture(display: CGAffineTransform = .identity, pose: simd_float4x4 = matrix_identity_float4x4) throws -> FramePacket {
        var image: CVPixelBuffer?
        XCTAssertEqual(CVPixelBufferCreate(kCFAllocatorDefault,2,2,kCVPixelFormatType_32BGRA,nil,&image),kCVReturnSuccess)
        let geometry = FrameGeometry(id:17,timestamp:1,epoch:3,imageWidth:640,imageHeight:480,
            intrinsics:simd_float3x3(columns:(SIMD3(500,0,0),SIMD3(0,500,0),SIMD3(320,240,1))),cameraToWorld:pose)
        return FramePacket(geometry:geometry,image:try XCTUnwrap(image),displayTransform:display,
            projection:matrix_identity_float4x4,trackingNormal:true,calibration:nil)
    }
    private func observations() -> [ReconstructBulbDepth.Observation] {
        (0..<24).map { index in
            let inverse = 0.3+Float(index)*0.07
            return .init(disparity:0.4*inverse+0.08,cameraDepthM:1/inverse)
        }
    }
    private func context(time: Double, epoch: UInt64 = 3, generation: UInt64 = 10,
                         pose: simd_float4x4 = matrix_identity_float4x4,
                         range: SIMD2<Float> = SIMD2(0,1), tracking: Bool = true) -> ReconstructBulbDepth.Context {
        .init(epoch:epoch,generation:generation,frameID:UInt64(max(0,time*100)),timestamp:time,
            cameraToWorld:pose,normalizationRange:range,trackingNormal:tracking)
    }
    func testBriefMissingFitDoesNotJumpToFallbackOrExtendItsOwnDeadline() throws {
        let fit = try XCTUnwrap(ReconstructBulbDepth.fit(observations()))
        var history = ReconstructBulbDepth.Stabilizer()
        let initial = history.resolve(candidate:fit,context:context(time:10))
        let expected = ReconstructBulbDepth.placement(distanceM:1,fit:initial.fit).surfaceZ
        for time in [10.05,10.12,10.19] {
            let held = history.resolve(candidate:nil,context:context(time:time))
            XCTAssertTrue(held.held)
            XCTAssertEqual(held.evidenceFrameID,1000)
            XCTAssertEqual(ReconstructBulbDepth.placement(distanceM:1,fit:held.fit).surfaceZ,expected,accuracy:1e-6)
        }
        let expired = history.resolve(candidate:nil,context:context(time:10.21))
        XCTAssertNil(expired.fit); XCTAssertFalse(expired.held)
        XCTAssertEqual(ReconstructBulbDepth.placement(distanceM:1,fit:expired.fit).surfaceZ,-0.35,accuracy:1e-6)
    }
    func testHeldFitRejectsTurningTranslationReopenChangedNormalizationAndTrackingLoss() throws {
        let fit = try XCTUnwrap(ReconstructBulbDepth.fit(observations()))
        var moved = matrix_identity_float4x4; moved.columns.3.x = 0.031
        let turned = simd_float4x4(simd_quatf(angle:4*Float.pi/180,axis:SIMD3(0,1,0)))
        let invalid = [context(time:10.1,epoch:4),context(time:10.1,generation:11),
            context(time:10.1,pose:moved),context(time:10.1,pose:turned),
            context(time:10.1,range:SIMD2(0.04,1.04)),context(time:10.1,tracking:false),context(time:9.99)]
        for value in invalid {
            var history = ReconstructBulbDepth.Stabilizer()
            _ = history.resolve(candidate:fit,context:context(time:10))
            XCTAssertNil(history.resolve(candidate:nil,context:value).fit)
        }
        var history = ReconstructBulbDepth.Stabilizer()
        _ = history.resolve(candidate:fit,context:context(time:10))
        XCTAssertTrue(history.resolve(candidate:nil,context:context(time:10.1,range:SIMD2(0.02,1.02))).held)
        history.reset()
        XCTAssertNil(history.resolve(candidate:nil,context:context(time:10.11)).fit)
    }
    func testRecoveryLimitsOnlyLampMappingJitterInCurrentDisparityUnits() throws {
        let fit = try XCTUnwrap(ReconstructBulbDepth.fit(observations()))
        var history = ReconstructBulbDepth.Stabilizer()
        _ = history.resolve(candidate:fit,context:context(time:10))
        XCTAssertTrue(history.resolve(candidate:nil,context:context(time:10.1)).held)
        let recovered = ReconstructBulbDepth.Fit(slope:fit.slope,intercept:fit.intercept+0.08,
            minimumInverseDepth:fit.minimumInverseDepth,maximumInverseDepth:fit.maximumInverseDepth,
            sampleCount:fit.sampleCount,inlierCount:fit.inlierCount,medianResidual:0,rSquared:1)
        let output = history.resolve(candidate:recovered,context:context(time:10.15))
        XCTAssertFalse(output.held)
        let before = ReconstructBulbDepth.placement(distanceM:1,fit:fit).surfaceZ
        let after = ReconstructBulbDepth.placement(distanceM:1,fit:output.fit).surfaceZ
        XCTAssertGreaterThan(after,before)
        XCTAssertLessThanOrEqual(after-before,0.7*0.03+0.00001)
    }
    func testRelativeNearMiddleFarCoversOneMetreAndPinchWithoutChangingArtisticLightingZ() {
        let distances: [Float] = [0.25,0.5,1,2,4]
        let depths = distances.map { ReconstructBulbDepth.placement(distanceM:$0,fit:nil) }
        XCTAssertEqual(depths[0].surfaceZ,0,accuracy:1e-6)
        XCTAssertEqual(depths[2].surfaceZ,-0.35,accuracy:1e-6)
        XCTAssertEqual(depths[4].surfaceZ,-0.7,accuracy:1e-6)
        for i in 1..<depths.count { XCTAssertLessThan(depths[i].surfaceZ,depths[i-1].surfaceZ) }
        XCTAssertTrue(depths.allSatisfy { !$0.fitted })
        // The nearest hand rank is in front of the default 1 m bulb, while the
        // far background rank is behind it. Pinching to 0.25 m puts it in front.
        let handZ: Float = -0.7+0.7*0.85, backgroundZ: Float = -0.7+0.7*0.1
        XCTAssertGreaterThan(handZ,depths[2].surfaceZ+0.05)
        XCTAssertLessThan(backgroundZ,depths[2].surfaceZ)
        XCTAssertLessThan(handZ,depths[0].surfaceZ)
        XCTAssertEqual(ReconstructProjection.artisticZ(distance:1),0.42,accuracy:1e-6)
        XCTAssertEqual(ReconstructBulbDepth.placement(distanceM:.nan,fit:nil).surfaceZ,-0.35,accuracy:1e-6)
    }
    func testSameFrameSparseFitRecoversInverseDepthWithOutliersAndGatesExtrapolation() throws {
        var data = observations()
        for index in [1,7,13,19] { data[index] = .init(disparity:0.97,cameraDepthM:data[index].cameraDepthM) }
        let fit = try XCTUnwrap(ReconstructBulbDepth.fit(data))
        XCTAssertEqual(fit.slope,0.4,accuracy:0.001)
        XCTAssertEqual(fit.intercept,0.08,accuracy:0.001)
        XCTAssertGreaterThanOrEqual(fit.inlierCount,20)
        for distance: Float in [0.5,1,2] {
            let placement = ReconstructBulbDepth.placement(distanceM:distance,fit:fit)
            XCTAssertTrue(placement.fitted)
            XCTAssertEqual(placement.surfaceZ,-0.7+0.7*(0.4/distance+0.08),accuracy:0.001)
        }
        XCTAssertFalse(ReconstructBulbDepth.placement(distanceM:0.1,fit:fit).fitted)
        XCTAssertFalse(ReconstructBulbDepth.placement(distanceM:20,fit:fit).fitted)
    }
    func testReceiverDistanceInvertsFittedAndFallbackBulbMappingWithoutUsingArtisticZ() throws {
        let fit = try XCTUnwrap(ReconstructBulbDepth.fit(observations()))
        for distance: Float in [0.5,1,2] {
            let fitted = ReconstructBulbDepth.placement(distanceM:distance,fit:fit)
            XCTAssertTrue(fitted.fitted)
            let disparity = (fitted.surfaceZ+0.7)/0.7
            XCTAssertEqual(ReconstructBulbDepth.distanceM(disparity:disparity,fit:fit),distance,accuracy:1e-5)
        }
        for distance: Float in [0.25,0.5,1,2,4] {
            let disparity = ReconstructBulbDepth.relativeDisparity(distanceM:distance)
            XCTAssertEqual(ReconstructBulbDepth.distanceM(disparity:disparity,fit:nil),distance,accuracy:1e-5)
        }
        XCTAssertEqual(ReconstructBulbDepth.distanceM(disparity:-10,fit:fit),30,accuracy:1e-5)
        XCTAssertEqual(ReconstructBulbDepth.distanceM(disparity:100,fit:fit),0.05,accuracy:1e-5)
        XCTAssertEqual(ReconstructBulbDepth.distanceM(disparity:.nan,fit:nil),1,accuracy:1e-5)
    }
    func testSparseFitRejectsInsufficientFlatInvertedAndInconsistentEvidence() {
        XCTAssertNil(ReconstructBulbDepth.fit(Array(observations().prefix(7))))
        XCTAssertNil(ReconstructBulbDepth.fit(observations().map { .init(disparity:0.5,cameraDepthM:$0.cameraDepthM) }))
        XCTAssertNil(ReconstructBulbDepth.fit(observations().map { .init(disparity:$0.disparity,cameraDepthM:1) }))
        XCTAssertNil(ReconstructBulbDepth.fit(observations().map { .init(disparity:1-$0.disparity,cameraDepthM:$0.cameraDepthM) }))
        let inconsistent = observations().enumerated().map { index, value in
            ReconstructBulbDepth.Observation(disparity:Float((index*13)%23)/23,cameraDepthM:value.cameraDepthM)
        }
        XCTAssertNil(ReconstructBulbDepth.fit(inconsistent))
        XCTAssertNil(ReconstructBulbDepth.fit(observations().map { .init(disparity:.nan,cameraDepthM:$0.cameraDepthM) }))
    }
    func testFeatureSamplesUseSameFrameCameraPoseAndUVMappingWithBoundedGridCoverage() throws {
        let transforms = [CGAffineTransform.identity,CGAffineTransform(a:0,b:1,c:-1,d:0,tx:1,ty:0),
                          CGAffineTransform(a:-1,b:0,c:0,d:1,tx:1,ty:0)]
        var pose = simd_float4x4(simd_quatf(angle:0.7,axis:SIMD3(0,1,0)))
        pose.columns.3 = SIMD4(2,-1,3,1)
        for display in transforms {
            var frame = try fixture(display:display,pose:pose)
            for y in 0..<8 { for x in 0..<8 {
                let u = (Float(x)+0.5)/8, v = (Float(y)+0.5)/8, depth: Float = 1.5
                let camera = SIMD4((u*640-320)/500*depth,-(v*480-240)/500*depth,-depth,1)
                let world = pose*camera
                frame.reconstructFeaturePoints.append(SIMD3(world.x,world.y,world.z))
                frame.reconstructFeaturePoints.append(SIMD3(world.x,world.y,world.z))
            } }
            let inverse = display.inverted()
            let surfaceFromDisplay = simd_float3x3(columns:(SIMD3(Float(inverse.a),Float(inverse.b),0),
                SIMD3(Float(inverse.c),Float(inverse.d),0),SIMD3(Float(inverse.tx),Float(inverse.ty),1)))
            let samples = ReconstructBulbDepth.locations(frame:frame,surfaceFromDisplay:surfaceFromDisplay,
                size:SIMD2(640,480),contentRect:SIMD4(0,0,1,1))
            XCTAssertEqual(samples.count,64)
            for (index,sample) in samples.enumerated() {
                XCTAssertEqual(sample.cameraDepthM,1.5,accuracy:1e-5)
                XCTAssertEqual(sample.pixel.x,Int((Float(index%8)+0.5)*80),accuracy:1)
                XCTAssertEqual(sample.pixel.y,Int((Float(index/8)+0.5)*60),accuracy:1)
            }
            frame.imageMode = true
            XCTAssertTrue(ReconstructBulbDepth.locations(frame:frame,surfaceFromDisplay:surfaceFromDisplay,
                size:SIMD2(640,480),contentRect:SIMD4(0,0,1,1)).isEmpty)
        }
    }
}
