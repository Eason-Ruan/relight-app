import XCTest
import Metal
import simd
@testable import RelightCore

/// Executes the production Metal entry points on deterministic metric surfaces.
/// These fixtures test screen-space limitations as well as positive lighting.
final class TypeGPULookTests: XCTestCase {
    private struct Color {
        var red = SIMD4<Float>(0, 0, 0, 0), green = SIMD4<Float>(0, 0, 0, 0), blue = SIMD4<Float>(0, 0, 0, 0)
        var sourceToSRGB = matrix_identity_float3x3
        var transfer = SIMD4<Float>(0, 0, 0, 1)
    }
    // Shared binary contract with FrameUniforms in RelightRenderer/RelightShaders.
    private struct Frame {
        var viewProjection = simd_float4x4(diagonal: SIMD4<Float>(2, 2, -0.1, 1))
        var cameraPosition = SIMD4<Float>(0, 0, 0, 1)
        var displayToImage = matrix_identity_float3x3
        var color = Color()
        var lightPosition = SIMD4<Float>.zero, lightColorIntensity = SIMD4<Float>.zero
        var options = SIMD4<Float>(1, 1, 1, 0)
        var worldToCamera = matrix_identity_float4x4
        var look = SIMD4<Float>(1, 0, 0, 0)
    }
    private struct Lamp {
        var position = SIMD4<Float>(0.25, 0, -0.3, 0)
        var colorIntensity = SIMD4<Float>(1, 0.7, 0.4, 1)
        var direction = SIMD4<Float>(0, 0, -1, .pi / 4)
        var right = SIMD4<Float>(1, 0, 0, 0.3)
        var up = SIMD4<Float>(0, 1, 0, 0.2)
        var options = SIMD4<Float>(0.5, 0, 0, 0)
    }
    private final class GPU {
        let device: MTLDevice, queue: MTLCommandQueue, library: MTLLibrary
        init() throws {
            guard let availableDevice = MTLCreateSystemDefaultDevice() else {
                throw XCTSkip("Metal device unavailable; run these offscreen tests in a GPU-accessible host")
            }
            device = availableDevice
            queue = try XCTUnwrap(device.makeCommandQueue())
            let source = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent()
                .deletingLastPathComponent().appendingPathComponent("ios/Rendering/RelightShaders.metal")
            library = try device.makeLibrary(source: String(contentsOf: source, encoding: .utf8), options: nil)
        }
        func texture(size: Int, values: [SIMD4<Float>]? = nil) throws -> MTLTexture {
            let d = MTLTextureDescriptor.texture2DDescriptor(pixelFormat: .rgba32Float, width: size, height: size, mipmapped: false)
            d.usage = [.shaderRead, .shaderWrite, .renderTarget]; d.storageMode = .shared
            let t = try XCTUnwrap(device.makeTexture(descriptor: d))
            if let values { values.withUnsafeBytes { t.replace(region: MTLRegionMake2D(0, 0, size, size), mipmapLevel: 0, withBytes: $0.baseAddress!, bytesPerRow: size * 16) } }
            return t
        }
        func read(_ t: MTLTexture, x: Int, y: Int) -> SIMD4<Float> {
            var value = SIMD4<Float>.zero
            t.getBytes(&value, bytesPerRow: 16, from: MTLRegionMake2D(x, y, 1, 1), mipmapLevel: 0)
            return value
        }
        func effects(_ positions: MTLTexture, lamps: [Lamp], frame: Frame = Frame()) throws -> [MTLTexture] {
            let normals = try texture(size: positions.width, values: Array(repeating: SIMD4(0, 0, 1, 1), count: positions.width * positions.height))
            let outputs = try (0..<3).map { _ in try texture(size: (positions.width + 1) / 2) }
            let pipeline = try device.makeComputePipelineState(function: XCTUnwrap(library.makeFunction(name: "relightTypeGPULook")))
            let c = try XCTUnwrap(queue.makeCommandBuffer()), encoder = try XCTUnwrap(c.makeComputeCommandEncoder())
            encoder.setComputePipelineState(pipeline)
            for (i, texture) in ([positions, normals] + outputs).enumerated() { encoder.setTexture(texture, index: i) }
            var u = frame; u.options.z = Float(lamps.count)
            encoder.setBytes(&u, length: MemoryLayout<Frame>.stride, index: 0)
            let boundLamps = lamps.isEmpty ? [Lamp()] : lamps
            boundLamps.withUnsafeBytes { encoder.setBytes($0.baseAddress!, length: $0.count, index: 1) }
            encoder.dispatchThreads(MTLSize(width: outputs[0].width, height: outputs[0].height, depth: 1), threadsPerThreadgroup: MTLSize(width: 8, height: 8, depth: 1))
            encoder.endEncoding(); c.commit(); c.waitUntilCompleted()
            XCTAssertNil(c.error)
            return outputs
        }
        func composite(_ positions: MTLTexture, effects: [MTLTexture], lamps: [Lamp], frame: Frame = Frame()) throws -> MTLTexture {
            let size = positions.width
            let camera = try texture(size: size, values: Array(repeating: SIMD4(0.4, 0.3, 0.2, 1), count: size * size))
            let normals = try texture(size: size, values: Array(repeating: SIMD4(0, 0, 1, 1), count: size * size))
            let output = try texture(size: size)
            let descriptor = MTLRenderPipelineDescriptor()
            descriptor.vertexFunction = library.makeFunction(name: "relightFullscreenVertex")
            descriptor.fragmentFunction = library.makeFunction(name: "relightCompositeFragment")
            descriptor.colorAttachments[0].pixelFormat = .rgba32Float
            let pipeline = try device.makeRenderPipelineState(descriptor: descriptor)
            let pass = MTLRenderPassDescriptor(); pass.colorAttachments[0].texture = output
            pass.colorAttachments[0].loadAction = .dontCare; pass.colorAttachments[0].storeAction = .store
            let c = try XCTUnwrap(queue.makeCommandBuffer()), encoder = try XCTUnwrap(c.makeRenderCommandEncoder(descriptor: pass))
            encoder.setRenderPipelineState(pipeline)
            var u = frame; u.options.z = Float(lamps.count)
            encoder.setFragmentBytes(&u, length: MemoryLayout<Frame>.stride, index: 0)
            let boundLamps = lamps.isEmpty ? [Lamp()] : lamps
            boundLamps.withUnsafeBytes { encoder.setFragmentBytes($0.baseAddress!, length: $0.count, index: 1) }
            for (i, texture) in ([camera, camera, positions, normals] + effects).enumerated() { encoder.setFragmentTexture(texture, index: i) }
            encoder.drawPrimitives(type: .triangle, vertexStart: 0, vertexCount: 3)
            encoder.endEncoding(); c.commit(); c.waitUntilCompleted()
            XCTAssertNil(c.error)
            return output
        }
    }
    private func plane(size: Int = 64, depth: Float = 1) -> [SIMD4<Float>] {
        (0..<size * size).map { i in
            SIMD4((Float(i % size) + 0.5) / Float(size) - 0.5, 0.5 - (Float(i / size) + 0.5) / Float(size), -depth, 1)
        }
    }
    private func assertFinite(_ value: SIMD4<Float>, file: StaticString = #filePath, line: UInt = #line) {
        for i in 0..<4 { XCTAssertTrue(value[i].isFinite, "Non-finite output: \(value)", file: file, line: line) }
    }
    func testAllThreeEmittersAndEightLightsProduceFiniteAdditiveIllumination() throws {
        let gpu = try GPU(), positions = try gpu.texture(size: 64, values: plane())
        var energy: [Float] = []
        for kind in 0..<3 {
            var light = Lamp(); light.position.w = Float(kind)
            let effect = try gpu.effects(positions, lamps: [light])
            let diffuse = gpu.read(effect[1], x: 16, y: 16)
            assertFinite(diffuse); XCTAssertGreaterThan(diffuse.x, 0.1)
            XCTAssertEqual(gpu.read(effect[0], x: 16, y: 16).w, 1, accuracy: 0.0001, "A flat plane must not self-occlude")
            energy.append(diffuse.x)
        }
        let multiple = try gpu.effects(positions, lamps: Array(repeating: Lamp(), count: 8))
        XCTAssertEqual(gpu.read(multiple[1], x: 16, y: 16).x, energy[0] * 8, accuracy: 0.005)
    }
    func testProjectedBlockerCastsShadowButMissingAndBeyondLightGeometryDoNot() throws {
        let gpu = try GPU()
        func diffuse(blockerDepth: Float?, hole: Bool = false) throws -> Float {
            var values = plane()
            if let blockerDepth {
                for y in 0..<64 { for x in 23..<39 { values[y * 64 + x].z = -blockerDepth; if hole { values[y * 64 + x].w = 0 } } }
            }
            let positions = try gpu.texture(size: 64, values: values)
            return gpu.read(try gpu.effects(positions, lamps: [Lamp()])[1], x: 7, y: 16).x
        }
        let clear = try diffuse(blockerDepth: nil)
        XCTAssertLessThan(try diffuse(blockerDepth: 0.65), clear * 0.97)
        XCTAssertEqual(try diffuse(blockerDepth: 0.65, hole: true), clear, accuracy: 0.0001)
        XCTAssertEqual(try diffuse(blockerDepth: 0.1), clear, accuracy: 0.0001, "Geometry in front of the lamp cannot shadow the receiver")
    }
    func testZeroLightsInvalidGeometryAndCameraModePreserveCameraWhileLookChangesLitImage() throws {
        let gpu = try GPU(), positions = try gpu.texture(size: 64, values: plane())
        let effects = try gpu.effects(positions, lamps: [Lamp()])
        let camera = SIMD4<Float>(0.4, 0.3, 0.2, 1)
        let noLights = try gpu.composite(positions, effects: effects, lamps: [])
        let raw = gpu.read(noLights, x: 32, y: 32)
        for i in 0..<4 { XCTAssertEqual(raw[i], camera[i], accuracy: 0.00001) }
        var u = Frame(); u.options.y = 0
        let cameraMode = try gpu.composite(positions, effects: effects, lamps: [Lamp()], frame: u)
        XCTAssertEqual(gpu.read(cameraMode, x: 32, y: 32), raw)
        let enhanced = gpu.read(try gpu.composite(positions, effects: effects, lamps: [Lamp()]), x: 32, y: 32)
        u.options.y = 1; u.look.x = 0
        let classic = gpu.read(try gpu.composite(positions, effects: effects, lamps: [Lamp()], frame: u), x: 32, y: 32)
        assertFinite(enhanced); XCTAssertGreaterThan(simd_length(enhanced - classic), 0.02)
        // Independent numeric oracle for the existing point-light composite.
        let point = SIMD3<Float>(Float(32.5) / 64 - 0.5, 0.5 - Float(32.5) / 64, -1)
        let delta = SIMD3<Float>(0.25, 0, -0.3) - point
        let d2 = simd_length_squared(delta), cosine = delta.z / sqrt(d2)
        let lambert = pow(max(0, min(1, (cosine + 0.25) / 1.25)), 2)
        let illumination = SIMD3<Float>(1, 0.7, 0.4) * (lambert / (1 + d2 / (0.85 * 0.85)))
        for i in 0..<3 {
            let baseline = camera[i] <= 0.04045 ? camera[i] / 12.92 : pow((camera[i] + 0.055) / 1.055, 2.4)
            let added = baseline * illumination[i]
            let linear = baseline + (1 - baseline) * added / (1 + added)
            let expected = linear <= 0.0031308 ? linear * 12.92 : 1.055 * pow(linear, 1 / 2.4) - 0.055
            XCTAssertEqual(classic[i], expected, accuracy: 0.0001, "Classic appearance must retain the original numerical result")
        }
        let holes = try gpu.texture(size: 64, values: Array(repeating: .zero, count: 64 * 64))
        XCTAssertEqual(gpu.read(try gpu.composite(holes, effects: effects, lamps: [Lamp()]), x: 32, y: 32), raw)
    }
    func testValidSilhouettesKeepTheTypeGPULookAtHolesAndDepthSteps() throws {
        let gpu = try GPU(), size = 65
        let flat = plane(size: size)
        var lamp = Lamp()
        lamp.position = SIMD4(0, 0, -0.4, 0)
        func render(_ values: [SIMD4<Float>]) throws -> MTLTexture {
            let positions = try gpu.texture(size: size, values: values)
            let effects = try gpu.effects(positions, lamps: [lamp])
            return try gpu.composite(positions, effects: effects, lamps: [lamp])
        }
        let flatImage = try render(flat)
        let camera = SIMD4<Float>(0.4, 0.3, 0.2, 1)
        for edge in [32, 33] {
            for backgroundDepth: Float in [0, 2] {
                var values = flat
                for y in 0..<size {
                    for x in edge..<size {
                        let i = y * size + x
                        if backgroundDepth == 0 { values[i] = .zero }
                        else { values[i].z = -backgroundDepth }
                    }
                }
                let image = try render(values)
                let edgeColor = gpu.read(image, x: edge - 1, y: 32)
                let reference = gpu.read(flatImage, x: edge - 1, y: 32)
                XCTAssertLessThan(simd_distance(edgeColor, reference), 0.01, "Edge at \(edge), background depth \(backgroundDepth)")
                if backgroundDepth == 0 {
                    let justOutside = gpu.read(image, x: edge, y: 32)
                    XCTAssertLessThan(simd_distance(justOutside, reference), 0.015)
                    XCTAssertLessThan(simd_distance(gpu.read(image, x: edge + 15, y: 32), camera), 0.0001)
                }
            }
        }

        // Neither receiver has a cached sample: one is a single pixel, the other
        // is at the corner where all but one half-resolution tap is out of bounds.
        var isolated = Array(repeating: SIMD4<Float>.zero, count: flat.count)
        for index in [0, 32 * size + 32] { isolated[index] = flat[index] }
        let image = try render(isolated)
        for coordinate in [0, 32] {
            let pixel = gpu.read(image, x: coordinate, y: coordinate)
            let reference = gpu.read(flatImage, x: coordinate, y: coordinate)
            XCTAssertLessThan(simd_distance(pixel, reference), 0.015, "Isolated receiver at \(coordinate)")
        }
    }

    func testDiagonalCrackHasContinuousLightingAndKeepsInvalidDepth() throws {
        let gpu = try GPU(), size = 65
        var values = plane(size: size)
        var lamp = Lamp()
        lamp.colorIntensity.w = 0.12 // Dim light makes exposed camera pixels stand out.
        let full = try gpu.texture(size: size, values: values)
        let reference = try gpu.composite(full, effects: gpu.effects(full, lamps: [lamp]), lamps: [lamp])
        func edge(_ y: Int) -> Int { 12 + y / 3 }
        for y in 0..<size {
            for x in edge(y)..<(edge(y) + 3) { values[y * size + x] = .zero }
        }
        let positions = try gpu.texture(size: size, values: values)
        let effects = try gpu.effects(positions, lamps: [lamp])
        let output = try gpu.composite(positions, effects: effects, lamps: [lamp])
        var depthMode = Frame(); depthMode.options.y = 2
        let depth = try gpu.composite(positions, effects: effects, lamps: [lamp], frame: depthMode)
        for y in 5..<(size - 5) {
            for x in edge(y)..<(edge(y) + 3) {
                XCTAssertLessThan(simd_distance(gpu.read(output, x: x, y: y), gpu.read(reference, x: x, y: y)), 0.012)
                XCTAssertEqual(gpu.read(depth, x: x, y: y), SIMD4(0, 0, 0, 1))
            }
        }
    }

    func testIntermediatePixelInterpolatesNormalsOnlyOnItsOwnDepthLayer() throws {
        let gpu = try GPU(), size = 6
        let positions = try gpu.texture(size: size, values: plane(size: size))
        var u = Frame(); u.options.y = 3
        let left = SIMD4<Float>(0, 0, 1, 1), right = SIMD4<Float>(1, 0, 0, 1)
        let normals = try gpu.texture(size: 3, values: (0..<9).map { $0 % 3 == 0 ? left : right })
        let specular = try gpu.texture(size: 3)
        for depth: Float in [1, 3] {
            let light = try gpu.texture(size: 3, values: (0..<9).map { SIMD4(0, 0, 0, $0 % 3 == 0 ? 1 : depth) })
            let image = try gpu.composite(positions, effects: [normals, light, specular], lamps: [], frame: u)
            let pixel = gpu.read(image, x: 2, y: 1)
            let n = depth == 1 ? simd_normalize(SIMD3<Float>(1, 0, 1)) : SIMD3<Float>(0, 0, 1)
            XCTAssertLessThan(simd_distance(pixel, SIMD4(n * 0.5 + 0.5, 1)), 0.001)
        }
    }

    func testContactAOIsLocalAndAreaEmitterRetainsTwoDimensionalSymmetry() throws {
        let gpu = try GPU(); var values = plane()
        // A nearby ridge occupies the AO ring but is too close to the receiver
        // to satisfy the cast-shadow bias. The contact term should still change.
        for y in 20..<44 { for x in 32..<38 { values[y * 64 + x].z = -0.92 } }
        let ridge = try gpu.effects(gpu.texture(size: 64, values: values), lamps: [Lamp()])
        XCTAssertLessThan(gpu.read(ridge[0], x: 14, y: 16).w, 0.999)
        XCTAssertEqual(gpu.read(ridge[0], x: 5, y: 16).w, 1, accuracy: 0.0001)
        var area = Lamp(); area.position = SIMD4(0, 0, -0.3, 2)
        let flat = try gpu.texture(size: 64, values: plane())
        let normal = try gpu.effects(flat, lamps: [area])
        area.right.x = -1; area.up.y = -1
        let rotated = try gpu.effects(flat, lamps: [area])
        let a = gpu.read(normal[1], x: 8, y: 12), b = gpu.read(rotated[1], x: 8, y: 12)
        XCTAssertEqual(a.x, b.x, accuracy: 0.0001, "Half-turn must preserve the full rectangular source")
        XCTAssertEqual(a.y, b.y, accuracy: 0.0001)
        XCTAssertEqual(a.z, b.z, accuracy: 0.0001)
    }

    func testHolesEdgesAndDepthDiscontinuitiesKeepNormalsFinite() throws {
        let gpu = try GPU(); var values = plane()
        for y in 0..<64 { for x in 0..<64 {
            if x < 12 { values[y * 64 + x].w = 0 }
            if x > 32 { values[y * 64 + x].z = -3 }
        } }
        let result = try gpu.effects(gpu.texture(size: 64, values: values), lamps: [Lamp()])
        for y in 0..<32 { for x in 0..<32 {
            let normal = gpu.read(result[0], x: x, y: y); assertFinite(normal)
            if x < 6 { XCTAssertEqual(normal, .zero) }
            else { XCTAssertGreaterThan(normal.z, 0.99) }
        } }
    }
}
