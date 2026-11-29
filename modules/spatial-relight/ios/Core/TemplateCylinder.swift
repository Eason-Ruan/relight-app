import Foundation
import CoreGraphics
import simd

/// Transient measuring subject. Photo coordinates match emitter/aimTarget coordinates.
struct TemplateCylinder: Codable, Equatable, Sendable {
    var space: String
    var center: PositionM
    var diameter: Float
    var height: Float
    var yaw: Float
    var dictionary: [String: Any] {
        ["space":space,"center":center.dictionary,"diameter":diameter,"height":height,"yaw":yaw]
    }
    func validate(space expected: String) throws {
        guard space == expected, [center.x,center.y,center.z,diameter,height,yaw].allSatisfy(\.isFinite),
              diameter >= 0.02, diameter <= 20, height >= 0.02, height <= 20 else {
            throw RelightError(code:"INVALID_CYLINDER",message:"Cylinder requires a matching space, finite center/yaw and positive dimensions in 0.02...20.")
        }
    }
    /// Resize from the bottom, so editing stature does not move the floor contact.
    func resized(diameter: Float, height: Float) -> Self {
        var result = self
        result.center.y += (height-self.height)/2
        result.height = height; result.diameter = diameter
        return result
    }
    /// Placement is resolved exactly once from the displayed source frame. A later
    /// depth result never moves a subject that was positioned with the ray fallback.
    func placedAR(at point:CGPoint,frame:FramePacket,axialDepth:Float?,previousYaw:Float?) throws -> Self {
        guard frame.trackingNormal else {
            throw RelightError(code:"TRACKING_NOT_READY",message:"Wait for normal camera tracking before placing a subject.")
        }
        let p:SIMD3<Float>
        if let axialDepth,axialDepth.isFinite,axialDepth>0 {
            p=ReconstructProjection.worldPointAxial(point,depthM:axialDepth,frame:frame)
        } else {p=ReconstructProjection.worldPoint(point,distance:1,frame:frame)}
        var result=self;result.center=PositionM(x:p.x,y:p.y,z:p.z)
        result.yaw=previousYaw ?? Self.cameraYaw(center:result.center,frame:frame)
        return result
    }
    static func cameraYaw(center: PositionM, frame: FramePacket, fallback: Float? = nil) -> Float {
        let camera = ReconstructProjection.origin(frame)
        let dx=camera.x-center.x,dz=camera.z-center.z
        if dx*dx+dz*dz < 0.0001 {
            if let fallback {return fallback}
            let up=frame.geometry.cameraToWorld.columns.1
            if up.x*up.x+up.z*up.z > 0.0001 {return atan2(up.x,up.z)}
            return 0
        }
        return atan2(dx,dz)
    }
    struct Projection {
        let center: CGPoint
        let width: CGFloat
        let height: CGFloat
        let yaw: Float
        let path: CGPath
        let diameterHandle: CGPoint
        let heightHandle: CGPoint
        let yawHandle: CGPoint
        var dictionary: [String:Any] {
            ["center":["x":center.x,"y":center.y],"width":width,"height":height,"yaw":yaw]
        }
    }
    func projection(frame: FramePacket, viewport: CGSize) -> Projection? {
        let vp = frame.projection * simd_inverse(frame.geometry.cameraToWorld)
        func project(_ p: SIMD3<Float>) -> CGPoint? {
            if space == "imageUV" {
                let scales = ReconstructProjection.aspect(CGSize(width:frame.geometry.imageWidth,height:frame.geometry.imageHeight))
                let uv = CGPoint(x:CGFloat(p.x/scales.x+0.5),y:CGFloat(0.5-p.y/scales.y)).applying(frame.displayTransform)
                // Editor-only shallow depth projection keeps front/back and yaw visible.
                let pixelsPerUnit=viewport.width*abs(frame.displayTransform.a)/CGFloat(scales.x)
                return CGPoint(x:uv.x*viewport.width,y:uv.y*viewport.height-CGFloat(p.z-center.z)*pixelsPerUnit*0.22)
            }
            let clip = vp * SIMD4(p,1)
            guard clip.w.isFinite,clip.w > 0.01 else { return nil }
            return CGPoint(x:CGFloat(0.5+0.5*clip.x/clip.w)*viewport.width,y:CGFloat(0.5-0.5*clip.y/clip.w)*viewport.height)
        }
        let c = SIMD3(center.x,center.y,center.z), half = SIMD3<Float>(0,height/2,0), r=diameter/2
        guard let middle=project(c) else { return nil }
        let path=CGMutablePath();var points:[CGPoint]=[]
        for sign:Float in [-1,1] {
            let ring=(0...48).compactMap { i -> CGPoint? in
                let angle=Float(i)*2*Float.pi/48
                return project(c + half*sign + SIMD3(sin(angle)*r,0,cos(angle)*r))
            }
            if ring.count==49 {path.addLines(between:ring)}
            points.append(contentsOf:ring)
        }
        // Visible side rails and the explicit front direction keep yaw inspectable.
        let silhouetteYaw=space == "imageUV" ? Float(0):Self.cameraYaw(center:center,frame:frame,fallback:yaw)
        for angle in [silhouetteYaw-Float.pi/2,silhouetteYaw+Float.pi/2] {
            let edge=SIMD3(sin(angle)*r,0,cos(angle)*r)
            if let bottom=project(c-half+edge),let top=project(c+half+edge) {path.move(to:bottom);path.addLine(to:top)}
        }
        var yawHandle=project(c+SIMD3(sin(yaw)*r*1.5,0,cos(yaw)*r*1.5)) ?? middle
        var dx=yawHandle.x-middle.x,dy=yawHandle.y-middle.y
        if hypot(dx,dy)<36 {
            if hypot(dx,dy)<0.1 {dx=CGFloat(sin(yaw-silhouetteYaw));dy = -CGFloat(cos(yaw-silhouetteYaw))*0.22}
            let length=max(0.001,hypot(dx,dy))
            yawHandle=CGPoint(x:middle.x+dx/length*36,y:middle.y+dy/length*36)
        }
        path.move(to:middle);path.addLine(to:yawHandle)
        path.addEllipse(in:CGRect(x:yawHandle.x-4,y:yawHandle.y-4,width:8,height:8))
        guard let minX=points.map(\.x).min(),let maxX=points.map(\.x).max(),let minY=points.map(\.y).min(),let maxY=points.map(\.y).max() else {return nil}
        let diameterHandle=CGPoint(x:maxX,y:middle.y),heightHandle=project(c+half) ?? CGPoint(x:middle.x,y:minY)
        for handle in [diameterHandle,heightHandle,yawHandle] {path.addEllipse(in:CGRect(x:handle.x-6,y:handle.y-6,width:12,height:12))}
        return Projection(center:middle,width:maxX-minX,height:maxY-minY,yaw:yaw,path:path,
                          diameterHandle:diameterHandle,heightHandle:heightHandle,yawHandle:yawHandle)
    }
}
