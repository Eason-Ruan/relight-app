import XCTest
import Metal
import simd
@testable import RelightCore

/// Runs the product reconstruction fragment, rather than the separate legacy
/// relightTypeGPULook shader. All assertions inspect real offscreen GPU pixels.
final class ReconstructLightingTests: XCTestCase {
    private struct Color {
        var red = SIMD4<Float>.zero, green = SIMD4<Float>.zero, blue = SIMD4<Float>.zero
        var sourceToSRGB = matrix_identity_float3x3
        var transfer = SIMD4<Float>(0, 0, 0, 1)
    }
    // Binary contracts shared with ReconstructMetal and RelightShaders.metal.
    private struct Draw {
        var displayToImage = matrix_identity_float3x3, surfaceFromDisplay = matrix_identity_float3x3
        var color = Color()
        var aspect = SIMD2<Float>(1, 1)
        var mode: UInt32 = 1, lightCount: UInt32 = 0, hasDepth: UInt32 = 1, showBulbs: UInt32 = 0
        var viewportSize = SIMD2<Float>(65, 65)
        var look = SIMD4<Float>(0.2, 0.85, 0.22, 0)
        var effects = SIMD4<Float>(0, 1, 0, 0)
        var contentRect = SIMD4<Float>(0, 0, 1, 1)
        var tileRect = SIMD4<Float>(0, 0, 1, 1), cameraRect = SIMD4<Float>(0, 0, 1, 1)
        var cameraRayFromDisplay = simd_float3x3(columns: (SIMD3(1, 0, 0), SIMD3(0, 1, 0), SIMD3(-0.5, -0.5, -1)))
        var displayFromCamera = simd_float3x3(columns: (SIMD3(1, 0, 0), SIMD3(0, 1, 0), SIMD3(-0.5, -0.5, -1)))
        var depthMapping = SIMD4<Float>(0, 0, 0, 1)
        init() { displayFromCamera = simd_inverse(cameraRayFromDisplay) }
    }
    private struct Lamp {
        var position = SIMD4<Float>(0, 0, -1, 0), direction = SIMD4<Float>(0, 0, -1, .pi / 12)
        var right = SIMD4<Float>(1, 0, 0, 0), up = SIMD4<Float>(0, 1, 0, 0)
        var colorIntensity = SIMD4<Float>(1, 0.7, 0.4, 1), options = SIMD4<Float>(0.5, 0, 0, 0)
        var sample0 = SIMD4<Float>(0, 0, -1, 0), sample1 = SIMD4<Float>.zero, sample2 = SIMD4<Float>.zero
        var sample3 = SIMD4<Float>.zero, sample4 = SIMD4<Float>.zero, sample5 = SIMD4<Float>.zero
        var sample6 = SIMD4<Float>.zero, sample7 = SIMD4<Float>.zero, sample8 = SIMD4<Float>.zero
        mutating func samples(_ values: [SIMD3<Float>]) {
            let v = values.map { SIMD4($0, 0) }
            sample0 = v[0]; sample1 = v[1]; sample2 = v[2]; sample3 = v[3]; sample4 = v[4]
            sample5 = v[5]; sample6 = v[6]; sample7 = v[7]; sample8 = v[8]
        }
    }
    private final class GPU {
        let device: MTLDevice, queue: MTLCommandQueue, pipeline: MTLRenderPipelineState
        init() throws {
            guard let device = MTLCreateSystemDefaultDevice() else { throw XCTSkip("Metal device unavailable") }
            self.device = device; queue = try XCTUnwrap(device.makeCommandQueue())
            let source = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent()
                .deletingLastPathComponent().appendingPathComponent("ios/Rendering/RelightShaders.metal")
            let library = try device.makeLibrary(source: String(contentsOf: source, encoding: .utf8), options: nil)
            let descriptor = MTLRenderPipelineDescriptor()
            descriptor.vertexFunction = library.makeFunction(name: "relightFullscreenVertex")
            descriptor.fragmentFunction = library.makeFunction(name: "reconstructFragment")
            descriptor.colorAttachments[0].pixelFormat = .rgba32Float
            pipeline = try device.makeRenderPipelineState(descriptor: descriptor)
        }
        private func texture(_ values: [SIMD4<Float>]? = nil) throws -> MTLTexture {
            let d = MTLTextureDescriptor.texture2DDescriptor(pixelFormat: .rgba32Float, width: 65, height: 65, mipmapped: false)
            d.usage = [.shaderRead, .renderTarget]; d.storageMode = .shared
            let t = try XCTUnwrap(device.makeTexture(descriptor: d))
            if let values { values.withUnsafeBytes { t.replace(region: MTLRegionMake2D(0, 0, 65, 65), mipmapLevel: 0, withBytes: $0.baseAddress!, bytesPerRow: 65 * 16) } }
            return t
        }
        func pixel(disparity: Float, lamps: [Lamp], draw: Draw = Draw(), x: Int = 32, y: Int = 32,
                   surfaceValues: [SIMD4<Float>]? = nil) throws -> SIMD4<Float> {
            let camera = try texture(Array(repeating: SIMD4(0.4, 0.3, 0.2, 1), count: 65 * 65))
            let surface = try texture(surfaceValues ?? Array(repeating: SIMD4(0, 0, 1, disparity), count: 65 * 65))
            let output = try texture()
            let pass = MTLRenderPassDescriptor(); pass.colorAttachments[0].texture = output
            pass.colorAttachments[0].loadAction = .dontCare; pass.colorAttachments[0].storeAction = .store
            let command = try XCTUnwrap(queue.makeCommandBuffer()), encoder = try XCTUnwrap(command.makeRenderCommandEncoder(descriptor: pass))
            encoder.setRenderPipelineState(pipeline)
            var uniforms = draw; uniforms.lightCount = UInt32(lamps.count)
            encoder.setFragmentBytes(&uniforms, length: MemoryLayout<Draw>.stride, index: 0)
            let bound = lamps.isEmpty ? [Lamp()] : lamps
            bound.withUnsafeBytes { encoder.setFragmentBytes($0.baseAddress!, length: $0.count, index: 1) }
            for (i, t) in [camera, camera, surface].enumerated() { encoder.setFragmentTexture(t, index: i) }
            encoder.drawPrimitives(type: .triangle, vertexStart: 0, vertexCount: 3)
            encoder.endEncoding(); command.commit(); command.waitUntilCompleted()
            XCTAssertNil(command.error)
            var value = SIMD4<Float>.zero
            output.getBytes(&value, bytesPerRow: 16, from: MTLRegionMake2D(x, y, 1, 1), mipmapLevel: 0)
            for i in 0..<4 { XCTAssertTrue(value[i].isFinite, "Nonfinite production pixel: \(value)") }
            return value
        }
    }
    private func disparity(depth: Float, fitted: Bool) -> Float {
        fitted ? 0.4 / depth + 0.08 : 0.5 - 0.25 * log2(depth)
    }
    private func draw(fitted: Bool) -> Draw {
        var result = Draw(); result.depthMapping = fitted ? SIMD4(0.4, 0.08, 1, 1) : SIMD4(0, 0, 0, 1)
        return result
    }
    /// Independent arithmetic oracle for a flat front-facing center receiver.
    /// Includes the existing product material/tone curve, avoiding snapshots
    /// which could silently bless a changed light-space convention.
    private func expectedPixel(depth: Float, samples: [SIMD3<Float>], area: Bool = false) -> SIMD4<Float> {
        let camera = SIMD3<Float>(0.4,0.3,0.2), tint = SIMD3<Float>(1,0.7,0.4)
        let albedo = SIMD3(pow(camera.x,2.2),pow(camera.y,2.2),pow(camera.z,2.2))
        var lit = albedo * SIMD3<Float>(0.78,0.86,1) * 0.2
        for source in samples {
            let delta = source-SIMD3<Float>(0,0,-depth), distance = simd_length(delta)
            let direction = delta/distance
            let lambert = max(direction.z,0)
            let half = simd_normalize(direction+SIMD3<Float>(0,0,1))
            let highlight = pow(max(0,min(1,half.z)),36)*0.06
            let cone = area ? max(direction.z,0) : 1
            let energy = cone/(1+distance*distance/(0.85*0.85))/Float(samples.count)
            lit += tint*(albedo*lambert+SIMD3(repeating:highlight*0.22))*energy
        }
        let luminance = max(simd_dot(lit,SIMD3<Float>(0.2126,0.7152,0.0722)),0.0001)
        let mapped = luminance*(luminance/(2.6*2.6)+1)/(luminance+1)
        let channel = lit*(lit/SIMD3(repeating:2.6*2.6)+SIMD3(repeating:1))/(lit+SIMD3(repeating:1))
        let blend = pow(max(0,min(1,mapped)),2)
        let tone = lit*(mapped/luminance)*(1-blend)+channel*blend
        func fract(_ v: Float) -> Float { v-floor(v) }
        let noise = (fract(52.9829189*fract(0.06711056*512+0.00583715*512))-0.5)/255
        return SIMD4(pow(tone.x,1/2.2)+noise,pow(tone.y,1/2.2)+noise,pow(tone.z,1/2.2)+noise,1)
    }
    func testOverlappingPointLightCannotIlluminatePalmInFrontOfItButLightsReceiverBehindIt() throws {
        let gpu = try GPU()
        XCTAssertEqual(MemoryLayout<Draw>.stride, 432)
        XCTAssertEqual(MemoryLayout<Lamp>.stride, 240)
        for fitted in [false, true] {
            let u = draw(fitted: fitted)
            // Both receiver centers and the source project to exactly (.5,.5).
            // The palm at .5 m faces the camera; the source at 1 m is behind it.
            let palm = disparity(depth: 0.5, fitted: fitted), wall = disparity(depth: 2, fitted: fitted)
            let unlit = try gpu.pixel(disparity: palm, lamps: [], draw: u)
            let near = try gpu.pixel(disparity: palm, lamps: [Lamp()], draw: u)
            let far = try gpu.pixel(disparity: wall, lamps: [Lamp()], draw: u)
            XCTAssertLessThan(simd_distance(near, unlit), 0.0001, "Foreground palm received a source behind it; fitted=\(fitted)")
            XCTAssertGreaterThan(far.x - unlit.x, 0.08, "Wall behind source was not lit; fitted=\(fitted)")
            XCTAssertLessThan(simd_distance(far,expectedPixel(depth:2,samples:[SIMD3(0,0,-1)])),0.0003)
        }
    }
    func testOverlappingSpotReceiversRequireBothDepthAndEmissionCone() throws {
        let gpu = try GPU()
        var intoScene = Lamp(); intoScene.position.w = 1
        var towardCamera = intoScene; towardCamera.direction.z = 1
        for fitted in [false, true] {
            let u = draw(fitted: fitted), wall = disparity(depth: 2, fitted: fitted)
            let unlit = try gpu.pixel(disparity: wall, lamps: [], draw: u)
            let inBeam = try gpu.pixel(disparity: wall, lamps: [intoScene], draw: u)
            let offBeam = try gpu.pixel(disparity: wall, lamps: [towardCamera], draw: u)
            XCTAssertGreaterThan(inBeam.x - unlit.x, 0.08)
            XCTAssertLessThan(simd_distance(offBeam, unlit), 0.0001, "Projected overlap bypassed the spot cone")
            let palm = disparity(depth: 0.5, fitted: fitted)
            let palmUnlit = try gpu.pixel(disparity: palm, lamps: [], draw: u)
            XCTAssertLessThan(simd_distance(try gpu.pixel(disparity: palm, lamps: [intoScene], draw: u), palmUnlit), 0.0001)
        }
    }
    func testAreaIntegratesEveryCameraSpaceSampleAndRejectsItsBackFace() throws {
        let gpu = try GPU()
        var area = Lamp(); area.position.w = 2
        let samples = (-1...1).flatMap { j in (-1...1).map { i in SIMD3<Float>(Float(i) * 0.15, Float(j) * 0.1, -1 + Float(i) * 0.2) } }
        area.samples(samples)
        var reversed = area; reversed.direction.z = 1
        var collapsed = area; collapsed.samples(Array(repeating: SIMD3(0, 0, -1), count: 9))
        for fitted in [false, true] {
            let u = draw(fitted: fitted), wall = disparity(depth: 2, fitted: fitted)
            let unlit = try gpu.pixel(disparity: wall, lamps: [], draw: u)
            let lit = try gpu.pixel(disparity: wall, lamps: [area], draw: u)
            let centerOnly = try gpu.pixel(disparity: wall, lamps: [collapsed], draw: u)
            XCTAssertGreaterThan(lit.x - unlit.x, 0.08)
            XCTAssertLessThan(simd_distance(lit,expectedPixel(depth:2,samples:samples,area:true)),0.0003)
            XCTAssertGreaterThan(simd_distance(lit, centerOnly), 0.001, "Area ignored per-sample metric positions")
            XCTAssertLessThan(simd_distance(try gpu.pixel(disparity: wall, lamps: [reversed], draw: u), unlit), 0.0001)
        }
    }
    func testPhotoAndLegacyDemoKeepArtisticCoordinatesAndIgnoreMetricMapping() throws {
        let gpu = try GPU()
        var lamp = Lamp(); lamp.position.z = 0.42; lamp.sample0.z = 0.42
        for photo: Float in [0, 1] {
            var u = Draw(); u.depthMapping.w = 0; u.effects.w = photo
            let reference = try gpu.pixel(disparity: 0.5, lamps: [lamp], draw: u)
            u.depthMapping = SIMD4(9, -4, 1, 0)
            u.cameraRayFromDisplay = simd_float3x3(diagonal: SIMD3(3, 4, 5))
            u.displayFromCamera = simd_inverse(u.cameraRayFromDisplay)
            let changed = try gpu.pixel(disparity: 0.5, lamps: [lamp], draw: u)
            XCTAssertLessThan(simd_distance(reference, changed), 0.00001)
            let unlit = try gpu.pixel(disparity: 0.5, lamps: [], draw: u)
            XCTAssertGreaterThan(reference.x - unlit.x, 0.08)
        }
    }
    func testOffCanvasPhotoLightContributesToCleanExportPixels() throws {
        let gpu = try GPU()
        var draw = Draw()
        draw.effects.w = 1  // Product photo coordinates, as used by the export pass.
        draw.depthMapping.w = 0
        draw.showBulbs = 0
        var light = Lamp()
        // For a square image the right edge is x = 0.5. Place the emitter at u = 1.12.
        light.position = SIMD4(0.62, 0, 0.42, 0)
        light.sample0 = light.position
        let unlit = try gpu.pixel(disparity: 0.5, lamps: [], draw: draw)
        let lit = try gpu.pixel(disparity: 0.5, lamps: [light], draw: draw)
        XCTAssertGreaterThan(lit.x - unlit.x, 0.015)
    }

    func testMetricShadowUsesOnlyGeometryBetweenReceiverAndEmitterAlongItsProjectedRay() throws {
        let gpu = try GPU()
        var lamp = Lamp(); lamp.position.x = 0.15; lamp.sample0.x = 0.15
        for fitted in [false,true] {
            var u = draw(fitted:fitted); u.look.w = 1
            let wall = disparity(depth:2,fitted:fitted)
            let clear = try gpu.pixel(disparity:wall,lamps:[lamp],draw:u)
            func withBlocker(columns: Range<Int>, depth: Float) throws -> SIMD4<Float> {
                var values = Array(repeating:SIMD4<Float>(0,0,1,wall),count:65*65)
                for y in 0..<65 { for x in columns { values[y*65+x].w = disparity(depth:depth,fitted:fitted) } }
                return try gpu.pixel(disparity:wall,lamps:[lamp],draw:u,surfaceValues:values)
            }
            // Receiver (0,0,-2) -> emitter (.15,0,-1). The blocker is
            // visible at UV .55-.61 and lies in front of the intermediate ray.
            let blocked = try withBlocker(columns:35..<40,depth:1.25)
            XCTAssertGreaterThan(clear.x-blocked.x,0.015,"Intermediate geometry did not cast a metric shadow")
            // Extending the receiver->emitter segment past the source reaches
            // (.225,0,-.5), UV .95. It is visible but beyond the trace endpoint.
            XCTAssertLessThan(simd_distance(try withBlocker(columns:60..<65,depth:0.5),clear),0.0001)
            XCTAssertLessThan(simd_distance(try withBlocker(columns:20..<25,depth:1.25),clear),0.0001)
            u.look.w = 0
            var values = Array(repeating:SIMD4<Float>(0,0,1,wall),count:65*65)
            for y in 0..<65 { for x in 35..<40 { values[y*65+x].w = disparity(depth:1.25,fitted:fitted) } }
            XCTAssertLessThan(simd_distance(try gpu.pixel(disparity:wall,lamps:[lamp],draw:u,surfaceValues:values),clear),0.0001)
        }
    }
    func testMetricBulbBodyAndHaloCannotShowThroughForegroundPalm() throws {
        let gpu = try GPU()
        for fitted in [false,true] {
            let u = draw(fitted:fitted)
            var bulbs = u; bulbs.showBulbs = 1
            let palm = disparity(depth:0.5,fitted:fitted), wall = disparity(depth:2,fitted:fitted)
            let hidden = try gpu.pixel(disparity:palm,lamps:[Lamp()],draw:bulbs)
            let bodyOff = try gpu.pixel(disparity:palm,lamps:[Lamp()],draw:u)
            XCTAssertLessThan(simd_distance(hidden,bodyOff),0.0001,"Bulb body or halo showed through the palm")
            let exposed = try gpu.pixel(disparity:wall,lamps:[Lamp()],draw:bulbs)
            let wallBodyOff = try gpu.pixel(disparity:wall,lamps:[Lamp()],draw:u)
            XCTAssertGreaterThan(exposed.x-wallBodyOff.x,0.1,"Bulb fixture did not expose the source on the wall")
        }
    }
}
