import XCTest
import CoreVideo
import simd
@testable import RelightCore

final class ReconstructProjectionTests: XCTestCase {
    private func frame(display: CGAffineTransform = .identity, pose: simd_float4x4 = matrix_identity_float4x4) throws -> FramePacket {
        var image: CVPixelBuffer?
        XCTAssertEqual(CVPixelBufferCreate(kCFAllocatorDefault, 2, 2, kCVPixelFormatType_32BGRA, nil, &image), kCVReturnSuccess)
        let k = simd_float3x3(columns: (SIMD3(500,0,0),SIMD3(0,500,0),SIMD3(320,240,1)))
        return FramePacket(geometry:FrameGeometry(id:1,timestamp:1,epoch:1,imageWidth:640,imageHeight:480,intrinsics:k,cameraToWorld:pose),image:try XCTUnwrap(image),displayTransform:display,projection:matrix_identity_float4x4,trackingNormal:true,calibration:nil)
    }
    func testFreePlacementUsesOneMetreRaysAndPreservesDistanceAtEdges() throws {
        let f=try frame()
        let center=ReconstructProjection.worldPoint(CGPoint(x:0.5,y:0.5),distance:1,frame:f)
        XCTAssertEqual(simd_distance(center,SIMD3(0,0,-1)),0,accuracy:1e-6)
        for uv in [CGPoint.zero,CGPoint(x:1,y:1),CGPoint(x:0.1,y:0.8)] {
            let p=ReconstructProjection.worldPoint(uv,distance:1,frame:f)
            XCTAssertEqual(simd_length(p),1,accuracy:1e-6)
            XCTAssertLessThan(p.z,0)
            let pixel=f.geometry.intrinsics * SIMD3(p.x,-p.y,-p.z)
            XCTAssertEqual(pixel.x/pixel.z/640,Float(uv.x),accuracy:1e-6)
            XCTAssertEqual(pixel.y/pixel.z/480,Float(uv.y),accuracy:1e-6)
        }
    }
    func testRotationMirrorAndCameraPoseDoNotChangeTheSensorRay() throws {
        let sensor=CGPoint(x:0.23,y:0.71),base=try frame()
        let expected=ReconstructProjection.worldPoint(sensor,distance:2.4,frame:base)
        let transforms=[CGAffineTransform(a:0,b:1,c:-1,d:0,tx:1,ty:0),CGAffineTransform(a:-1,b:0,c:0,d:1,tx:1,ty:0)]
        for transform in transforms {
            let p=ReconstructProjection.worldPoint(sensor.applying(transform),distance:2.4,frame:try frame(display:transform))
            XCTAssertEqual(simd_distance(p,expected),0,accuracy:1e-6)
        }
        let q=simd_quatf(angle:.pi/3,axis:SIMD3(0,1,0))
        var pose=simd_float4x4(q);pose.columns.3=SIMD4(3,-2,5,1)
        let world=ReconstructProjection.worldPoint(sensor,distance:2.4,frame:try frame(pose:pose))
        XCTAssertEqual(simd_distance(world,q.act(expected)+SIMD3(3,-2,5)),0,accuracy:1e-6)
    }
    func testProjectedDistanceIsMonotonicAndOneMetreUsesUpstreamReferenceZ() {
        XCTAssertEqual(ReconstructProjection.artisticZ(distance:1),0.42,accuracy:1e-6)
        let distances:[Float]=[0.08,0.5,1,2,20]
        let depths=distances.map(ReconstructProjection.artisticZ)
        for i in 1..<depths.count {XCTAssertLessThan(depths[i],depths[i-1])}
        XCTAssertTrue(depths.allSatisfy {$0.isFinite && $0 > -0.66 && $0 < 1.65})
    }
    func testFreeWorldLightArchiveRetainsOrientationDimensionsAndHeight() throws {
        var light=LightState(basePosition:SIMD3(1.2,-0.7,-2.1));light.kind="area";light.height=0.4
        light.orientationQuat=[0,0.70710677,0,0.70710677];light.areaWidth=0.63;light.areaHeight=0.41
        let recovered=try JSONDecoder().decode(LightState.self,from:JSONEncoder().encode(light))
        XCTAssertEqual(recovered.worldPosition,light.worldPosition)
        XCTAssertEqual(recovered.orientationQuat,light.orientationQuat)
        XCTAssertEqual(recovered.areaWidth,light.areaWidth);XCTAssertEqual(recovered.areaHeight,light.areaHeight)
        XCTAssertEqual(recovered.lightId,light.lightId);XCTAssertEqual(recovered.kind,"area")
    }
    func testProductAreaUsesRigidCameraCoordinatesForEverySampleAndCornerWhileDemoKeepsArtisticProjection() throws {
        var f=try frame()
        var projection=matrix_identity_float4x4
        projection.columns.2.w = -1; projection.columns.3.w = 0
        f=FramePacket(geometry:f.geometry,image:f.image,displayTransform:f.displayTransform,projection:projection,trackingNormal:true,calibration:nil)
        var hidden=LightState(basePosition:SIMD3(0,0,2)); hidden.height=0; hidden.lightId="culled"
        var area=LightState(basePosition:SIMD3(0.2,0,-1)); area.height=0; area.lightId="selected"; area.kind="area"
        let rotation=simd_quatf(angle:.pi/4,axis:SIMD3<Float>(0,1,0))
        area.orientationQuat=[rotation.vector.x,rotation.vector.y,rotation.vector.z,rotation.vector.w]
        area.areaWidth=0.6; area.areaHeight=0.3
        var state=RenderState(); state.productPreview=true; state.lights=[hidden,area]
        let lamps=ReconstructProjection.lamps(frame:f,state:state,viewport:CGSize(width:400,height:400))
        XCTAssertEqual(lamps.map(\.lightId),["culled","selected"],"A source behind the camera can illuminate the visible scene")
        XCTAssertEqual(lamps[0].position,SIMD3(0,0,2))
        let lamp=try XCTUnwrap(lamps.last); XCTAssertEqual(lamp.editorCorners.count,4)
        let world=area.worldPosition-rotation.act(SIMD3<Float>(1,0,0))*area.areaWidth/2-rotation.act(SIMD3<Float>(0,1,0))*area.areaHeight/2
        XCTAssertEqual(simd_distance(lamp.position,SIMD3(0.2,0,-1)),0,accuracy:1e-6)
        XCTAssertEqual(simd_distance(lamp.editorCorners[0],SIMD3(world.x,-world.y,world.z)),0,accuracy:1e-6)
        XCTAssertEqual(lamp.samples.count,9)
        for (index,sample) in lamp.samples.enumerated() {
            let expected=area.worldPosition+rotation.act(SIMD3<Float>(1,0,0))*(Float(index%3-1)*area.areaWidth/3)
                + rotation.act(SIMD3<Float>(0,1,0))*(Float(index/3-1)*area.areaHeight/3)
            XCTAssertEqual(simd_distance(sample,SIMD3(expected.x,-expected.y,expected.z)),0,accuracy:1e-6)
        }
        XCTAssertEqual(simd_length(lamp.right),1,accuracy:1e-6)
        XCTAssertEqual(simd_length(lamp.up),1,accuracy:1e-6)
        XCTAssertEqual(simd_length(lamp.direction),1,accuracy:1e-6)
        state.productPreview=false
        let demo=try XCTUnwrap(ReconstructProjection.lamps(frame:f,state:state,viewport:CGSize(width:400,height:400)).first)
        XCTAssertTrue(demo.editorCorners.isEmpty)
        XCTAssertEqual(demo.position.x,0.1,accuracy:1e-6)
        XCTAssertEqual(demo.position.z,ReconstructProjection.artisticZ(distance:simd_length(area.worldPosition)),accuracy:1e-6)
        XCTAssertNotEqual(demo.samples,lamp.samples)
        XCTAssertNotEqual(demo.position,lamp.position)
    }

    func testAxialPlacementAndShaderCameraRaysAgreeAfterDisplayRotationAndWorldPose() throws {
        let q=simd_quatf(angle:0.7,axis:SIMD3<Float>(0,1,0))
        var pose=simd_float4x4(q); pose.columns.3=SIMD4(3,-2,5,1)
        for transform in [CGAffineTransform.identity,CGAffineTransform(a:0,b:1,c:-1,d:0,tx:1,ty:0),
                          CGAffineTransform(a:-1,b:0,c:0,d:1,tx:1,ty:0)] {
            let f=try frame(display:transform,pose:pose)
            let rayMatrix=ReconstructProjection.cameraRayFromDisplay(frame:f)
            for uv in [CGPoint(x:0.5,y:0.5),CGPoint(x:0.1,y:0.8),CGPoint(x:0.95,y:0.05)] {
                let world=ReconstructProjection.worldPointAxial(uv,depthM:1.7,frame:f)
                let camera=simd_inverse(pose)*SIMD4(world,1)
                let shader=rayMatrix*SIMD3(Float(uv.x),Float(uv.y),1)*1.7
                XCTAssertEqual(simd_distance(shader,SIMD3(camera.x,-camera.y,camera.z)),0,accuracy:1e-6)
                XCTAssertEqual(camera.z,-1.7,accuracy:1e-6)
                let projected=simd_inverse(rayMatrix)*shader
                XCTAssertEqual(projected.x/projected.z,Float(uv.x),accuracy:1e-6)
                XCTAssertEqual(projected.y/projected.z,Float(uv.y),accuracy:1e-6)
            }
        }
    }
}
