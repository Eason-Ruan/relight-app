import XCTest
import CoreVideo
import simd
@testable import RelightCore

final class TemplateCylinderTests:XCTestCase {
    private func frame(pose:simd_float4x4 = matrix_identity_float4x4,trackingNormal:Bool = true) throws -> FramePacket {
        var image:CVPixelBuffer?
        XCTAssertEqual(CVPixelBufferCreate(kCFAllocatorDefault,2,2,kCVPixelFormatType_32BGRA,nil,&image),kCVReturnSuccess)
        return FramePacket(geometry:FrameGeometry(id:1,timestamp:1,epoch:1,imageWidth:1200,imageHeight:600,
            intrinsics:simd_float3x3(columns:(SIMD3(600,0,0),SIMD3(0,600,0),SIMD3(600,300,1))),cameraToWorld:pose),image:try XCTUnwrap(image),displayTransform:.identity,
            projection:matrix_identity_float4x4,trackingNormal:trackingNormal,calibration:nil)
    }
    func testARPlacementFallsBackToOneMetreDisplayedRayAndRejectsNonNormalTracking() throws {
        var pose=matrix_identity_float4x4;pose.columns.3=SIMD4(2,3,4,1)
        let f=try frame(pose:pose),tap=CGPoint(x:0.8,y:0.2)
        let cylinder=TemplateCylinder(space:"arWorld",center:PositionM(x:0,y:0,z:0),diameter:0.6,height:1.7,yaw:0)
        let fallback=try cylinder.placedAR(at:tap,frame:f,axialDepth:nil,previousYaw:nil)
        let p=SIMD3(fallback.center.x,fallback.center.y,fallback.center.z)
        XCTAssertEqual(simd_distance(p,ReconstructProjection.origin(f)),1,accuracy:1e-5)
        XCTAssertEqual(simd_distance(p,ReconstructProjection.worldPoint(tap,distance:1,frame:f)),0,accuracy:1e-5)
        let measured=try cylinder.placedAR(at:tap,frame:f,axialDepth:2,previousYaw:nil)
        XCTAssertEqual(measured.center.z,2,accuracy:1e-5)
        XCTAssertThrowsError(try cylinder.placedAR(at:tap,frame:frame(trackingNormal:false),axialDepth:nil,previousYaw:nil)) {
            XCTAssertEqual(($0 as? RelightError)?.code,"TRACKING_NOT_READY")
        }
    }
    func testARRepositionPreservesYawAndInitialOverheadUsesCameraImageUp() throws {
        let cylinder=TemplateCylinder(space:"arWorld",center:PositionM(x:0,y:0,z:0),diameter:0.6,height:1.7,yaw:0.123)
        let first=try cylinder.placedAR(at:CGPoint(x:0.5,y:0.5),frame:frame(),axialDepth:nil,previousYaw:nil)
        let moved=try first.placedAR(at:CGPoint(x:0.1,y:0.9),frame:frame(),axialDepth:2,previousYaw:first.yaw)
        XCTAssertEqual(moved.yaw,first.yaw)
        let down=simd_float4x4(simd_quatf(angle:-Float.pi/2,axis:SIMD3(1,0,0)))
        let overhead=try cylinder.placedAR(at:CGPoint(x:0.5,y:0.5),frame:frame(pose:down),axialDepth:nil,previousYaw:nil)
        let expected=atan2(down.columns.1.x,down.columns.1.z)
        XCTAssertEqual(overhead.yaw,expected,accuracy:1e-5)
        XCTAssertNotEqual(overhead.yaw,cylinder.yaw)
        let retained=try cylinder.placedAR(at:CGPoint(x:0.5,y:0.5),frame:frame(pose:down),axialDepth:nil,previousYaw:1.7)
        XCTAssertEqual(retained.yaw,1.7)
    }
    func testAppendPreviewRetainsExistingFloorAnchorAndEmitterHeightExactly() throws {
        var original=LightState(basePosition:SIMD3(0.25,-0.37,-1.2));original.height=0.6
        let emitter=original.worldPosition,position=PositionM(x:emitter.x,y:emitter.y,z:emitter.z)
        var appended=original;appended.setTemplateEmitter(position);try appended.applyDraftEmitter(position)
        XCTAssertEqual(appended.id,original.id);XCTAssertEqual(appended.basePosition,original.basePosition)
        XCTAssertEqual(appended.height,original.height);XCTAssertEqual(appended.worldPosition,original.worldPosition)
        let moved=PositionM(x:1,y:-2,z:-3)
        appended.setTemplateEmitter(moved);try appended.applyDraftEmitter(moved)
        XCTAssertEqual(appended.height,original.height)
        XCTAssertEqual(simd_distance(appended.worldPosition,SIMD3(1,-2,-3)),0,accuracy:1e-6)
        var fresh=LightState(basePosition:.zero);let defaultHeight=fresh.height
        fresh.setTemplateEmitter(moved);try fresh.applyDraftEmitter(moved)
        XCTAssertEqual(fresh.height,defaultHeight)
        XCTAssertEqual(fresh.basePosition.y,moved.y-defaultHeight)
    }
    func testPreviewDerivedStateLeavesDocumentAndSelectionUntouched() {
        var state=RenderState(ambientExposure:0.5)
        var original=LightState(basePosition:SIMD3(1,2,3));original.lightId="original"
        var candidate=LightState(basePosition:SIMD3(2,3,4));candidate.lightId="candidate"
        state.lights=[original];state.activeLightId="original"
        state.templateLights=[candidate];state.templateAmbientExposure=0.1
        XCTAssertEqual(state.lights.map(\.lightId),["original"])
        XCTAssertEqual(state.ambientExposure,0.5)
        XCTAssertEqual(state.renderingState.lights.map(\.lightId),["candidate"])
        XCTAssertEqual(state.renderingState.ambientExposure,0.1)
        XCTAssertEqual(state.renderingState.activeLightId,"original")
        state.templateLights=nil;state.templateAmbientExposure=nil
        XCTAssertEqual(state.renderingState.lights.map(\.lightId),["original"])
        XCTAssertEqual(state.renderingState.ambientExposure,0.5)
    }
    func testResizeKeepsBottomFixedAndYawSurvivesTopDownCamera() throws {
        let cylinder=TemplateCylinder(space:"imageUV",center:PositionM(x:0,y:0.2,z:-0.3),diameter:0.5,height:1,yaw:1.2)
        let resized=cylinder.resized(diameter:0.8,height:2)
        XCTAssertEqual(resized.center.y-resized.height/2,cylinder.center.y-cylinder.height/2,accuracy:1e-6)
        XCTAssertEqual(resized.center.z,cylinder.center.z)
        XCTAssertEqual(TemplateCylinder.cameraYaw(center:PositionM(x:0,y:-2,z:0),frame:try frame(),fallback:1.2),1.2)
    }
    func testPhotoOverlayHasEllipticalRingsAndReadableFrontAcrossYaw() throws {
        let f=try frame(),viewport=CGSize(width:600,height:300)
        var cylinder=TemplateCylinder(space:"imageUV",center:PositionM(x:0,y:0,z:-0.3),diameter:0.5,height:1,yaw:0)
        let front=try XCTUnwrap(cylinder.projection(frame:f,viewport:viewport))
        XCTAssertLessThan(front.yawHandle.y,front.center.y)
        XCTAssertEqual(front.yawHandle.x,front.center.x,accuracy:1e-4)
        cylinder.yaw = .pi/2
        let right=try XCTUnwrap(cylinder.projection(frame:f,viewport:viewport))
        XCTAssertGreaterThan(right.yawHandle.x,right.center.x)
        cylinder.yaw = -.pi/2
        let left=try XCTUnwrap(cylinder.projection(frame:f,viewport:viewport))
        XCTAssertLessThan(left.yawHandle.x,left.center.x)
        XCTAssertGreaterThan(front.path.boundingBox.height,front.height-1)
    }
    func testEmitterMoveAndHeightRetainTargetButManualRotationClearsIt() {
        var original=LightState(basePosition:SIMD3(0,0,1));original.height=0.5
        original.aimTarget=PositionM(x:0,y:0,z:0);original.updateAimOrientation()
        var moved=original;moved.basePosition.x=1;moved.height=1
        moved.reconcileAim(previous:original)
        XCTAssertEqual(moved.aimTarget,original.aimTarget)
        let q=simd_quatf(vector:SIMD4(moved.orientationQuat[0],moved.orientationQuat[1],moved.orientationQuat[2],moved.orientationQuat[3]))
        XCTAssertEqual(simd_distance(q.act(SIMD3(0,0,-1)),simd_normalize(-moved.worldPosition)),0,accuracy:1e-5)
        var rotated=original;rotated.orientationQuat=[0,0,0,1]
        rotated.reconcileAim(previous:original)
        XCTAssertNil(rotated.aimTarget);XCTAssertEqual(rotated.orientationQuat,[0,0,0,1])
    }
    func testOffCanvasLampHasSelectableEdgeMarkerWithoutChangingItsUV() {
        var light=LightState(basePosition:.zero);light.space="imageUV";light.u = -3;light.v=2
        let marker=ImageGeometry.marker(light,imageSize:CGSize(width:600,height:600),viewport:CGSize(width:300,height:300),imageToDisplay:.identity)
        XCTAssertEqual(marker.center,CGPoint(x:18,y:282));XCTAssertTrue(marker.contains(marker.center))
        XCTAssertEqual(light.u,-3);XCTAssertEqual(light.v,2)
    }
}
