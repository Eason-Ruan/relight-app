import Foundation
import CoreGraphics
import simd

/// Photo Z is signed, in image short-side units; it is never an AR distance.
enum PhotoLightDepth {
    static let minimum: Float = -0.66
    static let maximum: Float = 2
    static func contains(_ value: Float) -> Bool { value.isFinite && (minimum...maximum).contains(value) }
    static func pinched(start: Float, scale: Float) -> Float {
        guard contains(start), scale.isFinite, scale > 0 else { return start }
        // A spread brings the lamp toward the viewer. Addition allows a lamp on
        // either side of zero to cross it; multiplicative distance cannot do so.
        return max(minimum,min(maximum,start + log(scale)))
    }
}

/// Still-image depth is a relative preview surface measured in image short-side units.
/// It never claims AR metres or depends on a selected plane.
enum ImageGeometry {
    static func aimOrientation(light: LightState, targetUV: SIMD2<Float>, targetZ: Float,
                               originZ: Float, imageSize: CGSize) -> [Float]? {
        let aspect=Float(imageSize.width/max(1,imageSize.height))
        let scale=SIMD2(max(1,aspect),max(1,1/aspect))
        let direction=SIMD3((targetUV.x-light.u)*scale.x,(light.v-targetUV.y)*scale.y,targetZ-originZ)
        guard simd_length_squared(direction)>1e-10 else { return nil }
        let q=simd_quatf(from:SIMD3(0,0,-1),to:simd_normalize(direction)).vector
        return [q.x,q.y,q.z,q.w]
    }
    struct LampMarker {
        let center: CGPoint
        let path: CGPath
        func contains(_ point: CGPoint) -> Bool {
            hypot(point.x-center.x,point.y-center.y) <= 22 || path.contains(point) || path.copy(strokingWithWidth:24,lineCap:.round,lineJoin:.round,miterLimit:2).contains(point)
        }
    }
    /// Both shading and overlays start in image short-side units, then aspect-fit
    /// into the viewport. Z never changes a photo lamp's imageUV location.
    static func marker(_ light: LightState, imageSize: CGSize, viewport: CGSize,
                       imageToDisplay: CGAffineTransform) -> LampMarker {
        let aspect = Float(imageSize.width / max(1,imageSize.height))
        let scale = SIMD2(max(1,aspect),max(1,1/aspect))
        let center = SIMD3((light.u-0.5)*scale.x,(0.5-light.v)*scale.y,Float(0))
        func project(_ p: SIMD3<Float>) -> CGPoint {
            let uv = CGPoint(x:CGFloat(p.x/scale.x+0.5),y:CGFloat(0.5-p.y/scale.y)).applying(imageToDisplay)
            return CGPoint(x:uv.x*viewport.width,y:uv.y*viewport.height)
        }
        let q = light.orientationQuat
        let rotation = q.count == 4 ? simd_quatf(vector:SIMD4(q[0],q[1],q[2],q[3])).normalized : simd_quatf(angle:0,axis:SIMD3(0,1,0))
        let right = rotation.act(SIMD3<Float>(1,0,0)), up = rotation.act(SIMD3<Float>(0,1,0))
        let projectedCenter = project(center)
        let c = CGPoint(x:max(18,min(viewport.width-18,projectedCenter.x)),y:max(18,min(viewport.height-18,projectedCenter.y)))
        let path = CGMutablePath()
        if c != projectedCenter {
            // Keep an off-canvas lamp selectable while its actual UV remains untouched.
            let dx=projectedCenter.x-c.x,dy=projectedCenter.y-c.y,length=max(1,hypot(dx,dy))
            let tip=CGPoint(x:c.x+dx/length*10,y:c.y+dy/length*10)
            path.addLines(between:[CGPoint(x:c.x-dy/length*6,y:c.y+dx/length*6),tip,CGPoint(x:c.x+dy/length*6,y:c.y-dx/length*6)])
            path.closeSubpath();path.addEllipse(in:CGRect(x:c.x-12,y:c.y-12,width:24,height:24))
            return LampMarker(center:c,path:path)
        }
        if light.kind == "area" {
            let x = right*light.areaWidth/2, y = up*light.areaHeight/2
            path.addLines(between:[project(center-x-y),project(center+x-y),project(center+x+y),project(center-x+y)])
            path.closeSubpath()
        } else if light.kind == "spot" {
            var tip = project(center+rotation.act(SIMD3<Float>(0,0,-0.3)))
            if hypot(tip.x-c.x,tip.y-c.y) < 12 { tip = CGPoint(x:c.x,y:c.y+24) }
            let dx=tip.x-c.x,dy=tip.y-c.y,length=max(1,hypot(dx,dy))
            let side=CGPoint(x:-dy/length*9,y:dx/length*9)
            path.addLines(between:[c,CGPoint(x:tip.x+side.x,y:tip.y+side.y),CGPoint(x:tip.x-side.x,y:tip.y-side.y)])
            path.closeSubpath()
        } else { path.addEllipse(in:CGRect(x:c.x-8,y:c.y-8,width:16,height:16)) }
        path.addEllipse(in:CGRect(x:c.x-3,y:c.y-3,width:6,height:6))
        return LampMarker(center:c,path:path)
    }
    static func displayTransform(imageSize: CGSize, viewport: CGSize) -> CGAffineTransform {
        guard imageSize.width > 0, imageSize.height > 0, viewport.width > 0, viewport.height > 0 else { return .identity }
        let fit = min(viewport.width / imageSize.width, viewport.height / imageSize.height)
        let sx = imageSize.width * fit / viewport.width, sy = imageSize.height * fit / viewport.height
        return CGAffineTransform(a: sx,b: 0,c: 0,d: sy,tx: (1-sx)/2,ty: (1-sy)/2)
    }
    static func projection(imageSize: CGSize, imageToDisplay: CGAffineTransform) -> simd_float4x4 {
        let aspect = Float(imageSize.width / max(1,imageSize.height))
        let width = max(1,aspect), height = max(1,1/aspect)
        var result = matrix_identity_float4x4
        result.columns.0.x = 2 * Float(imageToDisplay.a) / width
        result.columns.1.y = 2 * Float(imageToDisplay.d) / height
        result.columns.2.z = -0.05
        result.columns.3 = SIMD4(Float(imageToDisplay.a + 2*imageToDisplay.tx - 1),
            Float(1-imageToDisplay.d-2*imageToDisplay.ty),0.5,1)
        return result
    }
    static func makeSnapshot(frame: FramePacket, raw: RawDepth, modelVersion: String, inferenceMilliseconds: Double) throws -> DepthSnapshot {
        guard raw.width >= 3, raw.height >= 3, raw.values.count == raw.width*raw.height,
              raw.semantics == .affineDisparity ? raw.validity?.count == raw.values.count : raw.confidence.count == raw.values.count else {
            throw GeometryError.invalidInput
        }
        let aspect = Float(frame.geometry.imageWidth) / Float(frame.geometry.imageHeight)
        let widthScale = max(1,aspect), heightScale = max(1,1/aspect)
        func valid(_ i: Int) -> Bool {
            let value = raw.values[i]
            return value.isFinite && (raw.semantics == .affineDisparity ? raw.validity?[i] == true && value >= 0 : value > 0 && raw.confidence[i].isFinite && raw.confidence[i] > 0)
        }
        let samples = stride(from: 0,to: raw.values.count,by: max(1,raw.values.count/4096)).filter(valid).map { raw.values[$0] }.sorted()
        guard samples.count >= 16 else { throw GeometryError.emptySurface }
        let lo = samples[Int(Double(samples.count-1)*0.02)], hi = samples[Int(Double(samples.count-1)*0.98)]
        let span = max(hi-lo,0.000001)
        var metric = [Float](repeating:0,count:raw.values.count), support = metric
        var vertices = [SurfaceVertex](repeating: SurfaceVertex(position:.zero,normal:.zero), count:raw.values.count)
        for y in 0..<raw.height { for x in 0..<raw.width {
            let i = y*raw.width+x
            guard valid(i) else { continue }
            let image = raw.modelToImage * SIMD3(Float(x),Float(y),1)
            let u = (image.x/image.z+0.5)/Float(frame.geometry.imageWidth)
            let v = (image.y/image.z+0.5)/Float(frame.geometry.imageHeight)
            guard u.isFinite,v.isFinite,(0...1).contains(u),(0...1).contains(v) else { continue }
            let normalized = min(1,max(0,(raw.values[i]-lo)/span))
            let z = 0.5 + (raw.semantics == .affineDisparity ? 1-normalized : normalized)
            metric[i] = z; support[i] = 1
            vertices[i].position = SIMD4((u-0.5)*widthScale,(0.5-v)*heightScale,-z,1)
        } }
        var indices: [UInt32] = []; indices.reserveCapacity((raw.width-1)*(raw.height-1)*6)
        var normals = [SIMD3<Float>](repeating:.zero,count:vertices.count)
        func triangle(_ a:Int,_ b:Int,_ c:Int) {
            guard support[a]>0,support[b]>0,support[c]>0,
                  max(abs(metric[a]-metric[b]),max(abs(metric[a]-metric[c]),abs(metric[b]-metric[c]))) < 0.2 else { return }
            func point(_ i:Int)->SIMD3<Float>{let p=vertices[i].position;return SIMD3(p.x,p.y,p.z)}
            var n = simd_cross(point(b)-point(a),point(c)-point(a))
            if n.z < 0 { n = -n }
            guard simd_length_squared(n) > 1e-14 else { return }
            indices.append(contentsOf:[UInt32(a),UInt32(b),UInt32(c)])
            normals[a] += n; normals[b] += n; normals[c] += n
        }
        for y in 0..<(raw.height-1) { for x in 0..<(raw.width-1) {
            let a=y*raw.width+x,b=a+1,c=a+raw.width,d=c+1
            triangle(a,b,c); triangle(b,d,c)
        } }
        for i in vertices.indices where support[i]>0 {
            let n=normals[i]; vertices[i].normal=SIMD4(simd_length_squared(n)>1e-14 ? simd_normalize(n) : SIMD3(0,0,1),0)
        }
        guard !indices.isEmpty else { throw GeometryError.emptySurface }
        return DepthSnapshot(source:frame.geometry,width:raw.width,height:raw.height,metricDepth:metric,confidence:support,
            modelToImage:raw.modelToImage,scale:1,calibrationResidual:0,vertices:vertices,indices:indices,
            modelVersion:modelVersion,inferenceMilliseconds:inferenceMilliseconds)
    }
    static func surfaceDepth(_ snapshot: DepthSnapshot, imageSize: SIMD2<Int>, uv: SIMD2<Float>) -> Float? {
        let inverse=simd_inverse(snapshot.modelToImage)
        let model=inverse*SIMD3(uv.x*Float(imageSize.x)-0.5,uv.y*Float(imageSize.y)-0.5,1)
        guard model.x.isFinite,model.y.isFinite,model.z.isFinite,abs(model.z)>1e-7 else {return nil}
        let x=Int((model.x/model.z).rounded()),y=Int((model.y/model.z).rounded())
        guard x>=0,y>=0,x<snapshot.width,y<snapshot.height else {return nil}
        let depth=snapshot.metricDepth[y*snapshot.width+x]
        return depth.isFinite && depth>0 ? depth : nil
    }
    static func rebased(_ snapshot: DepthSnapshot, source: FrameGeometry) -> DepthSnapshot {
        DepthSnapshot(source:source,width:snapshot.width,height:snapshot.height,metricDepth:snapshot.metricDepth,
            confidence:snapshot.confidence,modelToImage:snapshot.modelToImage,scale:snapshot.scale,
            calibrationResidual:snapshot.calibrationResidual,vertices:snapshot.vertices,indices:snapshot.indices,
            modelVersion:snapshot.modelVersion,inferenceMilliseconds:snapshot.inferenceMilliseconds,calibrationShift:snapshot.calibrationShift)
    }
}


/// Host-owned LRU. Snapshots share immutable array storage with the active renderer;
/// eviction removes only cache ownership, never a frame already in use by Metal.
final class ImageDepthCache: @unchecked Sendable {
    struct Key: Hashable, Sendable {
        let sourceAssetId: String
        let sourceIdentity: String
        let modelFingerprint: String
        let geometryVersion = "relative-preview-mesh-v1"
    }
    private struct Entry {let snapshot:DepthSnapshot;let cost:Int;var access:UInt64}
    private let lock=NSLock()
    private let byteBudget:Int
    private var entries:[Key:Entry]=[:]
    private var bytes=0
    private var clock:UInt64=0
    init(byteBudget:Int=64*1024*1024) {self.byteBudget=max(0,byteBudget)}
    func value(for key:Key)->DepthSnapshot? {
        lock.lock();defer{lock.unlock()}
        guard var entry=entries[key] else{return nil}
        clock &+= 1;entry.access=clock;entries[key]=entry
        return entry.snapshot
    }
    func insert(_ snapshot:DepthSnapshot,for key:Key) {
        let cost=(snapshot.metricDepth.count+snapshot.confidence.count)*MemoryLayout<Float>.stride
            + snapshot.vertices.count*MemoryLayout<SurfaceVertex>.stride + snapshot.indices.count*MemoryLayout<UInt32>.stride
        lock.lock();defer{lock.unlock()}
        guard cost<=byteBudget else{return}
        if let old=entries.removeValue(forKey:key){bytes-=old.cost}
        while bytes+cost>byteBudget,let victim=entries.min(by:{$0.value.access<$1.value.access}) {
            bytes-=victim.value.cost;entries.removeValue(forKey:victim.key)
        }
        clock &+= 1;entries[key]=Entry(snapshot:snapshot,cost:cost,access:clock);bytes+=cost
    }
    func removeAll(){lock.lock();defer{lock.unlock()};entries.removeAll();bytes=0}
    var retainedBytes:Int {lock.lock();defer{lock.unlock()};return bytes}
}

/// Keep explicit targets fixed when the emitter moves. Manual rotation removes the target in its draft.
extension LightState {
    /// Preserve floor-anchor semantics when a preview includes existing lamps.
    mutating func setTemplateEmitter(_ position:PositionM) {
        let emitter=SIMD3(position.x,position.y,position.z)
        if emitter == worldPosition {return}
        basePosition=emitter-SIMD3(0,height,0)
    }
    mutating func applyDraftEmitter(_ position:PositionM) throws {
        let nextHeight=position.y-basePosition.y
        let tolerance:Float=0.00001
        guard nextHeight >= -tolerance,nextHeight <= 10+tolerance else {
            throw RelightError(code:"INVALID_HEIGHT",message:"Light height must be 0...10 metres.")
        }
        // emitter = base + height may not subtract back to the exact same Float.
        if abs(position.y-worldPosition.y)>tolerance {height=max(0,min(10,nextHeight))}
        basePosition.x=position.x;basePosition.z=position.z
    }
    mutating func reconcileAim(previous:LightState?,imageSize:CGSize? = nil) {
        guard aimTarget != nil else{return}
        var aimed=self;aimed.updateAimOrientation(imageSize:imageSize)
        if let previous,previous.aimTarget == aimTarget,previous.orientationQuat != orientationQuat,
           aimed.orientationQuat.count == 4,orientationQuat.count == 4 {
            let dot=zip(aimed.orientationQuat,orientationQuat).reduce(Float(0)){$0+$1.0*$1.1}
            if abs(dot)<0.9999 {aimTarget=nil;return}
        }
        orientationQuat=aimed.orientationQuat
    }
    mutating func updateAimOrientation(imageSize:CGSize? = nil) {
        guard let aimTarget else {return}
        let emitter:SIMD3<Float>
        if space == "imageUV" {
            guard let imageSize else{return}
            let scales=ReconstructProjection.aspect(imageSize)
            emitter=SIMD3((u-0.5)*scales.x,(0.5-v)*scales.y,zPreview)
        } else {emitter=worldPosition}
        let direction=SIMD3(aimTarget.x,aimTarget.y,aimTarget.z)-emitter
        guard simd_length_squared(direction)>1e-10 else{return}
        let q=simd_quatf(from:SIMD3<Float>(0,0,-1),to:simd_normalize(direction)).vector
        orientationQuat=[q.x,q.y,q.z,q.w]
    }
}
