import Foundation
import simd

/// Projected light parameters are shared by the Metal renderer and the WebGPU work descriptor.
struct ReconstructLamp {
    let kind: Int
    let position, direction, right, up, color: SIMD3<Float>
    let samples: [SIMD3<Float>]
    let intensity, softness, coneAngleDeg: Float
    /// Axial camera distance for bulb visibility; independent of artistic light Z.
    var bulbDistanceM: Float? = nil
    /// Stable editor identity survives projection culling; never sent to the shader.
    var lightId: String = ""
    /// Full world-space emitter face, with each corner perspective-projected. Lighting keeps
    /// its original nine inner samples; these corners serve body editing only.
    var editorCorners: [SIMD3<Float>] = []

    var dictionary: [String: Any] {
        func xyz(_ value: SIMD3<Float>) -> [Float] { [value.x, value.y, value.z] }
        return ["kind": kind, "position": xyz(position), "direction": xyz(direction),
                "right": xyz(right), "up": xyz(up), "color": xyz(color), "samples": samples.map(xyz),
                "intensity": intensity, "softness": softness, "coneAngleDeg": coneAngleDeg]
    }
}

enum ReconstructProjection {
    private static let near: Float = 1.65, far: Float = -0.66, defaultZ: Float = 0.42

    static func artisticZ(distance: Float) -> Float {
        let k = (near - defaultZ) / (defaultZ - far)
        return far + (near - far) / (1 + k * max(0, distance))
    }

    static func origin(_ frame: FramePacket) -> SIMD3<Float> {
        let c = frame.geometry.cameraToWorld.columns.3
        return SIMD3(c.x, c.y, c.z)
    }

    static func worldPoint(_ point: CGPoint, distance: Float, frame: FramePacket) -> SIMD3<Float> {
        let uv = point.applying(frame.displayTransform.inverted()), g = frame.geometry
        let pixel = SIMD3(Float(uv.x) * Float(g.imageWidth), Float(uv.y) * Float(g.imageHeight), 1)
        let ray = simd_inverse(g.intrinsics) * pixel
        let direction = g.cameraToWorld * SIMD4(ray.x, -ray.y, -ray.z, 0)
        return origin(frame) + simd_normalize(SIMD3(direction.x, direction.y, direction.z)) * distance
    }

    static func aspect(_ viewport: CGSize) -> SIMD2<Float> {
        let side = max(1, min(viewport.width, viewport.height))
        return SIMD2(Float(viewport.width / side), Float(viewport.height / side))
    }

    static func lamps(frame: FramePacket, state: RenderState, viewport: CGSize) -> [ReconstructLamp] {
        guard state.lightingEnabled, viewport.width > 0, viewport.height > 0 else { return [] }
        if frame.imageMode { return imageLamps(frame: frame, state: state, viewport: viewport) }
        let camera = origin(frame), scale = aspect(viewport)
        let cameraFromWorld = simd_inverse(frame.geometry.cameraToWorld)
        let projection = frame.projection * simd_inverse(frame.geometry.cameraToWorld)
        func projected(_ world: SIMD3<Float>) -> SIMD3<Float>? {
            let clip = projection * SIMD4(world, 1)
            guard clip.w.isFinite, clip.w > 0.01 else { return nil }
            return SIMD3(0.5 * clip.x / clip.w * scale.x, -0.5 * clip.y / clip.w * scale.y,
                         artisticZ(distance: simd_distance(camera, world)))
        }
        func unit(_ vector: SIMD3<Float>, fallback: SIMD3<Float>) -> SIMD3<Float> {
            simd_length_squared(vector) > 1e-12 ? simd_normalize(vector) : fallback
        }
        return state.lights.compactMap { stored in
            let light = state.gestureLight?.lightId == stored.lightId ? state.gestureLight! : stored
            let world = light.worldPosition
            guard light.enabled, light.intensity > 0, let center = projected(world) else { return nil }
            let q = light.orientationQuat
            let rotation = q.count == 4 ? simd_quatf(vector: SIMD4(q[0], q[1], q[2], q[3])).normalized : simd_quatf(angle: 0, axis: SIMD3(0,1,0))
            let x = rotation.act(SIMD3<Float>(1,0,0)), y = rotation.act(SIMD3<Float>(0,1,0)), forward = rotation.act(SIMD3<Float>(0,0,-1))
            func basis(_ axis: SIMD3<Float>, _ fallback: SIMD3<Float>) -> SIMD3<Float> {
                unit((projected(world + axis * 0.005) ?? center) - center, fallback: fallback)
            }
            let kind = light.kind == "spot" ? 1 : light.kind == "area" ? 2 : 0
            var samples = [center]
            if kind == 2 {
                samples = (-1...1).flatMap { j in (-1...1).map { i in
                    projected(world + x * (Float(i) * light.areaWidth / 3) + y * (Float(j) * light.areaHeight / 3)) ?? center
                } }
            }
            var projectedLamp = ReconstructLamp(kind: kind, position: center, direction: basis(forward, SIMD3(0,0,-1)),
                right: basis(x, SIMD3(1,0,0)), up: basis(y, SIMD3(0,-1,0)), color: light.color,
                samples: samples, intensity: light.intensity, softness: light.softness, coneAngleDeg: light.coneAngleDeg)
            projectedLamp.bulbDistanceM = -(cameraFromWorld * SIMD4(world,1)).z
            projectedLamp.lightId = light.lightId
            if state.productPreview && kind == 2 {
                projectedLamp.editorCorners = [world-x*light.areaWidth/2-y*light.areaHeight/2,
                    world+x*light.areaWidth/2-y*light.areaHeight/2,
                    world+x*light.areaWidth/2+y*light.areaHeight/2,
                    world-x*light.areaWidth/2+y*light.areaHeight/2].compactMap(projected)
            }
            return projectedLamp
        }
    }

    /// The photo emitter and target use the same image-relative axes as the mesh:
    /// x right, y up, z toward the viewer. The final renderer uses screen-down y.
    static func imagePosition(uv: SIMD2<Float>, z: Float, frame: FramePacket,
                              viewport: CGSize) -> SIMD3<Float> {
        let scale = aspect(CGSize(width:frame.geometry.imageWidth,height:frame.geometry.imageHeight))
        return SIMD3((uv.x - 0.5) * scale.x, (uv.y - 0.5) * scale.y, z)
    }

    private static func imageLamps(frame: FramePacket, state: RenderState, viewport: CGSize) -> [ReconstructLamp] {
        let imageScale=aspect(CGSize(width:frame.geometry.imageWidth,height:frame.geometry.imageHeight))
        let displayScale=aspect(viewport)
        let canonical=state.productPreview
        let xScale=canonical ? 1 : Float(frame.displayTransform.a)*displayScale.x/imageScale.x
        let yScale=canonical ? 1 : Float(frame.displayTransform.d)*displayScale.y/imageScale.y
        func vector(_ value: SIMD3<Float>) -> SIMD3<Float> { SIMD3(value.x*xScale, -value.y*yScale, value.z) }
        func unit(_ value: SIMD3<Float>, fallback: SIMD3<Float>) -> SIMD3<Float> {
            simd_length_squared(value) > 1e-12 ? simd_normalize(value) : fallback
        }
        return state.lights.compactMap { stored in
            let light = state.gestureLight?.lightId == stored.lightId ? state.gestureLight! : stored
            guard light.space == "imageUV", light.enabled, light.intensity > 0 else { return nil }
            let displayed=CGPoint(x:CGFloat(light.u),y:CGFloat(light.v)).applying(frame.displayTransform)
            let center = canonical ? imagePosition(uv: SIMD2(light.u, light.v), z: light.zPreview, frame: frame, viewport: viewport)
                : SIMD3((Float(displayed.x)-0.5)*displayScale.x,(Float(displayed.y)-0.5)*displayScale.y,light.zPreview)
            let q = light.orientationQuat
            let rotation = q.count == 4 ? simd_quatf(vector: SIMD4(q[0],q[1],q[2],q[3])).normalized : simd_quatf(angle: 0, axis: SIMD3(0,1,0))
            let right = vector(rotation.act(SIMD3(1,0,0)))
            let up = vector(rotation.act(SIMD3(0,1,0)))
            let forward = vector(rotation.act(SIMD3(0,0,-1)))
            let kind = light.kind == "spot" ? 1 : light.kind == "area" ? 2 : 0
            let samples = kind == 2 ? (-1...1).flatMap { j in (-1...1).map { i in
                center + right * (Float(i) * light.areaWidth / 3) + up * (Float(j) * light.areaHeight / 3)
            } } : [center]
            return ReconstructLamp(kind: kind, position: center,
                direction: unit(forward, fallback: SIMD3(0,0,-1)),
                right: unit(right, fallback: SIMD3(1,0,0)), up: unit(up, fallback: SIMD3(0,-1,0)),
                color: light.color, samples: samples, intensity: light.intensity,
                softness: light.softness, coneAngleDeg: light.coneAngleDeg,lightId:light.lightId)
        }
    }

    static func draw(frame: FramePacket, state: RenderState, viewport: CGSize) -> [String: Any] {
        let size = aspect(viewport)
        let mode: Int
        switch state.mode { case .camera, .lightReference: mode = 1; case .depth, .calibration: mode = 2; case .normals: mode = 3; case .relight: mode = 0 }
        return ["lights": lamps(frame: frame, state: state, viewport: viewport).map(\.dictionary),
                "aspectScale": [size.x, size.y], "mode": mode, "showBulbs": state.showBulbs,
                "exposure": 0.5, "relief": 0.85, "specular": 0.22, "shadow": 0.7, "occlusion": 0.55]
    }
}
