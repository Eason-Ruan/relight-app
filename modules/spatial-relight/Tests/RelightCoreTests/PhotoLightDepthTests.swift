import CoreGraphics
import simd
import XCTest
@testable import RelightCore

final class PhotoLightDepthTests: XCTestCase {
    func testSpreadMovesTowardViewerAndClosingCrossesZeroIntoPhoto() {
        XCTAssertGreaterThan(PhotoLightDepth.pinched(start:0.4,scale:1.5),0.4)
        XCTAssertLessThan(PhotoLightDepth.pinched(start:0.4,scale:0.5),0)
        XCTAssertGreaterThan(PhotoLightDepth.pinched(start:-0.4,scale:2),0)
        XCTAssertGreaterThan(PhotoLightDepth.pinched(start:0,scale:1.1),0)
        XCTAssertLessThan(PhotoLightDepth.pinched(start:0,scale:0.9),0)
        let forward=PhotoLightDepth.pinched(start:0.25,scale:1.2)
        XCTAssertEqual(PhotoLightDepth.pinched(start:forward,scale:1/1.2),0.25,accuracy:1e-6)
        XCTAssertEqual(PhotoLightDepth.pinched(start:0.2,scale:0.001),-0.66)
        XCTAssertEqual(PhotoLightDepth.pinched(start:1.9,scale:10),2)
        for invalid:Float in [0,-1,.nan,.infinity] { XCTAssertEqual(PhotoLightDepth.pinched(start:0.25,scale:invalid),0.25) }
    }
    func testNativeRoundTripPreservesSignedZeroAndAllLegalLegacyEndpoints() throws {
        for z:Float in [-0.66,-0.2,0,0.2,1,2] {
            var light=LightState(basePosition:.zero); light.space="imageUV"; light.zPreview=z
            let recovered=try JSONDecoder().decode(LightState.self,from:JSONEncoder().encode(light))
            XCTAssertEqual(recovered.zPreview,z); XCTAssertTrue(PhotoLightDepth.contains(recovered.zPreview))
            XCTAssertEqual(PhotoLightDepth.pinched(start:recovered.zPreview,scale:1),z)
        }
    }
    func testAimUsesActualSignedLampZOnEitherSideOfTheTargetSurface() throws {
        for size in [CGSize(width:1200,height:600),CGSize(width:600,height:1200)] {
            for z:Float in [-0.66,0,0.2,2] {
                var light=LightState(basePosition:.zero); light.u=0.2; light.v=0.7; light.zPreview=z
                let target=SIMD2<Float>(0.7,0.2), targetZ:Float = -0.35
                let q=try XCTUnwrap(ImageGeometry.aimOrientation(light:light,targetUV:target,targetZ:targetZ,originZ:z,imageSize:size))
                let direction=simd_quatf(vector:SIMD4(q[0],q[1],q[2],q[3])).act(SIMD3<Float>(0,0,-1))
                let aspect=Float(size.width/size.height)
                let expected=simd_normalize(SIMD3((target.x-light.u)*max(1,aspect),(light.v-target.y)*max(1,1/aspect),targetZ-z))
                XCTAssertEqual(simd_distance(direction,expected),0,accuracy:1e-5)
                XCTAssertEqual(light.zPreview,z)
                XCTAssertEqual(direction.z > 0,z < targetZ)
            }
        }
    }
}
