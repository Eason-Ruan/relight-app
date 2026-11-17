// Standalone production-kernel checks. Pass RelightShaders.metal for runtime
// source compilation, or a precompiled macOS metallib. CPU texture reads
// are deliberately limited to test fixtures and never occur in the app path.
import Foundation
import Metal
import simd

struct DepthParams {
    var size: SIMD2<UInt32>
    var origin: SIMD2<UInt32>
    var reset: UInt32
    var validEnd = SIMD3<UInt32>.zero
}
struct CameraColorParams {
    var red, green, blue: SIMD4<Float>
    var sourceToSRGB: simd_float3x3
    var transfer: SIMD4<Float>
}
struct DrawParams {
    var displayToImage = matrix_identity_float3x3
    var surfaceFromDisplay = matrix_identity_float3x3
    var color = CameraColorParams(red: .zero, green: .zero, blue: .zero, sourceToSRGB: matrix_identity_float3x3, transfer: SIMD4(0, 0, 0, 1))
    var aspect = SIMD2<Float>(1, 1)
    var mode: UInt32 = 1
    var lightCount: UInt32 = 8
    var hasDepth: UInt32 = 1
    var showBulbs: UInt32 = 1
    var viewportSize = SIMD2<Float>(32,32)
    var look = SIMD4<Float>(0.12, 1, 1, 1)
    var effects = SIMD4<Float>(1, 1, 1, 0)
    var contentRect = SIMD4<Float>(0,0,1,1)
    var tileRect = SIMD4<Float>(0,0,1,1)
    var cameraRect = SIMD4<Float>(0,0,1,1)
    var cameraRayFromDisplay = matrix_identity_float3x3
    var displayFromCamera = matrix_identity_float3x3
    var depthMapping = SIMD4<Float>.zero
}
struct CheckFailure: Error, CustomStringConvertible { let description: String }
func check(_ value: @autoclosure () -> Bool, _ message: String) throws {
    if !value() { throw CheckFailure(description: message) }
}
final class Harness {
    let device: MTLDevice
    let queue: MTLCommandQueue
    let pipelines: [String: MTLComputePipelineState]
    let library: MTLLibrary
    let stats: MTLBuffer
    let range: MTLBuffer
    init(path: String) throws {
        guard let device = MTLCreateSystemDefaultDevice(), let queue = device.makeCommandQueue(),
              let stats = device.makeBuffer(length: 259 * 4, options: .storageModeShared),
              let range = device.makeBuffer(length: 16, options: .storageModeShared) else {
            throw CheckFailure(description: "Metal unavailable")
        }
        self.device = device; self.queue = queue; self.stats = stats; self.range = range
        let library: MTLLibrary
        if URL(fileURLWithPath: path).pathExtension == "metal" {
            library = try device.makeLibrary(source: String(contentsOfFile: path, encoding: .utf8), options: nil)
        } else { library = try device.makeLibrary(URL: URL(fileURLWithPath: path)) }
        self.library = library
        var pipelines: [String: MTLComputePipelineState] = [:]
        for name in ["reconstructRangeReset", "reconstructRangeReduce", "reconstructHistogram", "reconstructRangeFinalize", "reconstructNormalize", "reconstructSurface"] {
            pipelines[name] = try device.makeComputePipelineState(function: library.makeFunction(name: name)!)
        }
        self.pipelines = pipelines
    }
    func texture(_ format: MTLPixelFormat, width: Int, height: Int) -> MTLTexture {
        let descriptor = MTLTextureDescriptor.texture2DDescriptor(pixelFormat: format, width: width, height: height, mipmapped: false)
        descriptor.storageMode = .shared; descriptor.usage = [.shaderRead, .shaderWrite, .renderTarget]
        return device.makeTexture(descriptor: descriptor)!
    }
    func upload(_ values: [Float], to texture: MTLTexture) {
        values.withUnsafeBytes { texture.replace(region: MTLRegionMake2D(0, 0, texture.width, texture.height), mipmapLevel: 0,
                                                 withBytes: $0.baseAddress!, bytesPerRow: texture.width * 4) }
    }
    func run(raw: MTLTexture, history: MTLTexture, surface: MTLTexture, origin: SIMD2<UInt32> = .zero, validEnd: SIMD2<UInt32>? = nil, reset: Bool) throws {
        var params = DepthParams(size: SIMD2(UInt32(history.width), UInt32(history.height)), origin: origin, reset: reset ? 1 : 0, validEnd: SIMD3(validEnd?.x ?? UInt32(history.width), validEnd?.y ?? UInt32(history.height), 0))
        let command = queue.makeCommandBuffer()!
        for name in ["reconstructRangeReset", "reconstructRangeReduce", "reconstructHistogram", "reconstructRangeFinalize", "reconstructNormalize", "reconstructSurface"] {
            let encoder = command.makeComputeCommandEncoder()!, pipeline = pipelines[name]!
            encoder.setComputePipelineState(pipeline)
            encoder.setBytes(&params, length: MemoryLayout<DepthParams>.stride, index: 0)
            encoder.setBuffer(stats, offset: 0, index: 1); encoder.setBuffer(range, offset: 0, index: 2)
            encoder.setTexture(raw, index: 0); encoder.setTexture(history, index: 1); encoder.setTexture(surface, index: 2)
            if name == "reconstructRangeReset" {
                encoder.dispatchThreads(MTLSize(width: 256, height: 1, depth: 1), threadsPerThreadgroup: MTLSize(width: 256, height: 1, depth: 1))
            } else if name == "reconstructRangeFinalize" {
                encoder.dispatchThreads(MTLSize(width: 1, height: 1, depth: 1), threadsPerThreadgroup: MTLSize(width: 1, height: 1, depth: 1))
            } else {
                encoder.dispatchThreads(MTLSize(width: history.width, height: history.height, depth: 1), threadsPerThreadgroup: MTLSize(width: 8, height: 8, depth: 1))
            }
            encoder.endEncoding()
        }
        command.commit(); command.waitUntilCompleted()
        try check(command.status == .completed, "GPU command failed: \(String(describing: command.error))")
    }
    var stableRange: SIMD2<Float> { range.contents().load(as: SIMD2<Float>.self) }
    var count: UInt32 { stats.contents().assumingMemoryBound(to: UInt32.self)[2] }
    func read(_ texture: MTLTexture) -> [Float] {
        var output = [Float](repeating: 0, count: texture.width * texture.height)
        output.withUnsafeMutableBytes { texture.getBytes($0.baseAddress!, bytesPerRow: texture.width * 4,
                                                        from: MTLRegionMake2D(0, 0, texture.width, texture.height), mipmapLevel: 0) }
        return output
    }
    func readSurface(_ texture: MTLTexture) -> [Float16] {
        var output = [Float16](repeating: 0, count: texture.width * texture.height * 4)
        output.withUnsafeMutableBytes { texture.getBytes($0.baseAddress!, bytesPerRow: texture.width * 8,
                                                        from: MTLRegionMake2D(0, 0, texture.width, texture.height), mipmapLevel: 0) }
        return output
    }
    /// Deterministic photo/AR appearance acceptance against production fragment entry point.
    func checkAppearance() throws {
        let camera = texture(.bgra8Unorm, width: 2, height: 2)
        let rgb = SIMD3<Float>(90 / 255, 130 / 255, 170 / 255)
        let pixels: [UInt8] = Array(repeating: [170,130,90,255], count: 4).flatMap { $0 }
        pixels.withUnsafeBytes { camera.replace(region: MTLRegionMake2D(0,0,2,2), mipmapLevel: 0, withBytes: $0.baseAddress!, bytesPerRow: 8) }
        var surface = texture(.rgba16Float, width: 2, height: 2)
        let field = Array(repeating: SIMD4<Float16>(0,0,1,0.5), count: 4)
        field.withUnsafeBytes { surface.replace(region: MTLRegionMake2D(0,0,2,2), mipmapLevel: 0, withBytes: $0.baseAddress!, bytesPerRow: 16) }
        let target = texture(.rgba16Float, width: 32, height: 32)
        let descriptor = MTLRenderPipelineDescriptor()
        descriptor.vertexFunction = library.makeFunction(name: "relightFullscreenVertex")
        descriptor.fragmentFunction = library.makeFunction(name: "reconstructFragment")
        descriptor.colorAttachments[0].pixelFormat = .rgba16Float
        let pipeline = try device.makeRenderPipelineState(descriptor: descriptor)
        // All 15 float4s belong to one production lamp, including nine source samples.
        var lamp: [SIMD4<Float>] = [SIMD4(0,0,0.5,0),SIMD4(0,0,-1,0.5),SIMD4(1,0,0,0),SIMD4(0,1,0,0),SIMD4(1,0.72,0.46,0.8),SIMD4(0.5,0,0,0)] + Array(repeating: SIMD4(0,0,0.5,0), count: 9)
        func draw(ambient: Float, mode: UInt32 = 1, count: UInt32 = 0, displayToImage: simd_float3x3 = matrix_identity_float3x3,
                  bulbs: Bool = false, photo: Bool = false) throws -> [Float] {
            var params = DrawParams(); params.lightCount = count; params.showBulbs = bulbs ? 1 : 0; params.mode = mode; params.displayToImage = displayToImage
            params.look = SIMD4(ambient,0.85,0.22,0); params.effects = SIMD4(0.55,1,1,photo ? 1 : 0)
            let command = queue.makeCommandBuffer()!, pass = MTLRenderPassDescriptor()
            pass.colorAttachments[0].texture = target; pass.colorAttachments[0].loadAction = .clear; pass.colorAttachments[0].storeAction = .store
            let e = command.makeRenderCommandEncoder(descriptor: pass)!; e.setRenderPipelineState(pipeline)
            e.setFragmentBytes(&params,length:MemoryLayout<DrawParams>.stride,index:0)
            lamp.withUnsafeBytes { e.setFragmentBytes($0.baseAddress!,length:$0.count,index:1) }
            e.setFragmentTexture(camera,index:0); e.setFragmentTexture(camera,index:1); e.setFragmentTexture(surface,index:2)
            e.drawPrimitives(type:.triangle,vertexStart:0,vertexCount:3); e.endEncoding(); command.commit(); command.waitUntilCompleted()
            try check(command.status == .completed,"Appearance command failed")
            return readSurface(target).map(Float.init)
        }
        let original = try draw(ambient: 0.5, mode: 0, count: 1)
        let zero = try draw(ambient: 0.5)
        try check(original == zero,"Zero lamps at default ambient must preserve original pixels exactly")
        for ambient: Float in [0,0.5,1.2] {
            let cameraMode = try draw(ambient: ambient, mode: 0, count: 1)
            try check(cameraMode == original,"Original mode changed when ambient changed")
        }
        for channel in 0..<3 { try check(abs(zero[(16*32+16)*4+channel] - rgb[channel]) < 0.0005,"BGRA source color changed: actual=\(zero[(16*32+16)*4+channel]), expected=\(rgb[channel]), channel=\(channel)") }
        let fit = simd_float3x3(columns: (SIMD3(1,0,0),SIMD3(0,2,0),SIMD3(0,-0.5,1)))
        let fitted = try draw(ambient: 1.2, mode: 0, count: 1, displayToImage: fit)
        for y in 0..<32 { for x in 0..<32 {
            let index = (y*32+x)*4
            for channel in 0..<3 {
                let expected = y < 8 || y >= 24 ? Float(0) : rgb[channel]
                try check(abs(fitted[index+channel] - expected) < 0.0005,"Aspect-fit photo bounds/color changed")
            }
            try check(fitted[index+3] == 1,"Photo letterbox alpha changed")
        } }
        let dark = try draw(ambient: 0), bright = try draw(ambient: 1.2)
        let litDark = try draw(ambient: 0,count: 1), litDefault = try draw(ambient: 0.5,count: 1), litBright = try draw(ambient: 1.2,count: 1)
        for i in stride(from: 0, to: dark.count, by: 4) {
            for channel in 0..<3 {
                try check(abs(dark[i+channel]) <= 0.002,"Ambient zero retained unintended illumination")
                try check(bright[i+channel] > dark[i+channel] + 0.1,"Ambient 1.2 did not brighten zero-lamp image")
                try check(litDefault[i+channel] > litDark[i+channel] && litBright[i+channel] > litDefault[i+channel],"Ambient did not preserve monotonic lighting with fixed lamp")
            }
            try check(dark[i+3] == 1 && bright[i+3] == 1,"Appearance alpha coverage changed")
        }
        let repeated = try draw(ambient: 0.5,count: 1)
        try check(repeated == litDefault,"Unchanged lamp/ambient produced different pixels")
        print("PASS: original independent of ambient; exact zero-lamp original at 0.50; BGRA color/aspect-fit bounds; ambient 0/0.50/1.20; fixed-lamp monotonic response and deterministic redraw")

        surface = texture(.rgba16Float, width: 32, height: 32)
        func moveForeground(to column: Int) {
            let field = (0..<1024).map { SIMD4<Float16>(0, 0, 1, $0 % 32 < column ? 1 : 0) }
            field.withUnsafeBytes { surface.replace(region: MTLRegionMake2D(0, 0, 32, 32), mipmapLevel: 0,
                                                    withBytes: $0.baseAddress!, bytesPerRow: 32 * 8) }
        }
        for photo in [false, true] {
            if photo { lamp[0].z = -0.35 }
            lamp[5] = SIMD4(0.5, -0.35, photo ? 0 : 1, 0)
            func bodyDelta() throws -> [Float] {
                let on = try draw(ambient: 0.5, count: 1, bulbs: true, photo: photo)
                let off = try draw(ambient: 0.5, count: 1, photo: photo)
                return zip(on, off).map { abs($0 - $1) }
            }
            moveForeground(to: 0)
            let visible = try bodyDelta()
            let left = (16 * 32 + 15) * 4, right = left + 4
            try check(visible[left] > 0.1 && visible[right] > 0.1, "Lamp must appear over the background")
            moveForeground(to: 16)
            let partial = try bodyDelta()
            for y in 0..<32 { for x in 0..<16 {
                let i = (y * 32 + x) * 4
                try check(partial[i...i+2].allSatisfy { $0 == 0 }, "Bulb or halo leaked onto the foreground")
            } }
            try check(partial[right] > 0.1, "Partial occlusion hid the entire bulb")
            moveForeground(to: 32)
            let blocked = try bodyDelta()
            try check(blocked.allSatisfy { $0 == 0 }, "Covered bulb still visible")
            moveForeground(to: 0)
            let recovered = try bodyDelta()
            try check(recovered == visible, "Moving foreground away did not restore the bulb")
        }
        print("PASS: AR and photo bulb/halo visible → half covered → fully covered → visible; scene lighting preserved")
        // Editor strokes share this exact foreground fixture, but are isolated
        // from the bulb/glow delta so a lost rectangle/arrow cannot pass as a dot.
        for photo in [false,true] {
            for kind in 0...2 {
                let z:Float=photo ? -0.35 : 0.5
                lamp[0]=SIMD4(0,0,z,Float(kind)); lamp[1]=SIMD4(simd_normalize(SIMD3<Float>(0.7,0.25,-0.65)),0.5)
                lamp[3].w=0
                lamp[5]=SIMD4(0.5,-0.35,photo ? 0 : 1,0)
                func areaSamples(_ angle:Float) {
                    let right=SIMD3<Float>(cos(angle)*0.22,sin(angle)*0.22,0.025)
                    let up=SIMD3<Float>(-sin(angle)*0.1,cos(angle)*0.1,0.01)
                    for j in -1...1 { for i in -1...1 {
                        lamp[6+(j+1)*3+i+1]=SIMD4(SIMD3<Float>(0,0,z)+right*Float(i)+up*Float(j),0)
                    } }
                    if !photo && kind == 2 {
                        // The production AR path packs full perspective corners
                        // into spare sample w components, without changing xyz.
                        let corners=[-right*1.5-up*1.5,right*1.5-up*1.5,right*1.5+up*1.5,-right*1.5+up*1.5]
                        lamp[3].w=1
                        for index in 0..<4 {
                            let p=corners[index]
                            lamp[6+index*2].w=p.x/(1+p.z)
                            lamp[6+index*2+1].w=p.y/(1+p.z)
                        }
                    }
                }
                areaSamples(0.6)
                func hintDelta(_ selected:Bool=true,bulbs:Bool=true,mode:UInt32=1) throws -> [Float] {
                    lamp[2].w=0
                    let off=try draw(ambient:0.5,mode:mode,count:1,bulbs:bulbs,photo:photo)
                    lamp[2].w=selected ? 2 : 1
                    let on=try draw(ambient:0.5,mode:mode,count:1,bulbs:bulbs,photo:photo)
                    return zip(on,off).map { abs($0-$1) }
                }
                moveForeground(to:0)
                let visible=try hintDelta(), ordinary=try hintDelta(false)
                try check(visible.contains {$0>0.05},"Missing product editor glyph for kind \(kind), photo=\(photo)")
                try check(ordinary.contains {$0>0.05},"Unselected area/spot lost its own shape and only selected ring remains")
                try check(visible != ordinary,"Selected product glyph has no visible distinction")
                if kind == 2 {
                    areaSamples(0.6 + .pi/2)
                    let rotated=try hintDelta()
                    try check(rotated != visible,"Area editor rectangle ignored rotated source samples")
                    areaSamples(0.6)
                }
                if kind == 1 {
                    let direction=lamp[1]; lamp[1].x = -direction.x; lamp[1].y = -direction.y
                    let reversed=try hintDelta(false)
                    try check(reversed != ordinary,"Spot editor arrow ignored projected light direction")
                    lamp[1]=direction
                }
                moveForeground(to:16)
                let partial=try hintDelta()
                for y in 0..<32 { for x in 0..<16 {
                    let i=(y*32+x)*4
                    try check(partial[i...i+2].allSatisfy {$0==0},"Editor glyph pierced foreground hand: kind=\(kind), photo=\(photo)")
                } }
                try check(partial.contains {$0>0.05},"Foreground hid the whole product editor glyph")
                moveForeground(to:32)
                let blocked=try hintDelta()
                try check(blocked.allSatisfy {$0==0},"Covered product glyph remained visible")
                moveForeground(to:0)
                let recovered=try hintDelta(), clean=try hintDelta(bulbs:false)
                try check(recovered == visible,"Editor glyph did not recover after foreground moved away")
                try check(clean.allSatisfy {$0==0},"Editor glyph leaked into clean/export rendering")
                for mode:UInt32 in [0,5] { let hidden=try hintDelta(mode:mode); try check(hidden.allSatisfy {$0==0},"Editor glyph changed original/reference shader") }
            }
        }
        print("PASS: photo/AR point, rotated area, oriented spot + selected editor strokes; no hand penetration, clean/original/reference unchanged")
    }
    func checkLighting(surface: MTLTexture) throws {
        try check(MemoryLayout<DrawParams>.stride == 432, "Swift/Metal draw ABI drift")
        let camera = texture(.bgra8Unorm, width: 2, height: 2)
        let pixels: [UInt8] = [180, 140, 110, 255, 180, 140, 110, 255, 180, 140, 110, 255, 180, 140, 110, 255]
        pixels.withUnsafeBytes { camera.replace(region: MTLRegionMake2D(0, 0, 2, 2), mipmapLevel: 0, withBytes: $0.baseAddress!, bytesPerRow: 8) }
        let target = texture(.rgba16Float, width: 32, height: 24)
        let descriptor = MTLRenderPipelineDescriptor()
        descriptor.vertexFunction = library.makeFunction(name: "relightFullscreenVertex")
        descriptor.fragmentFunction = library.makeFunction(name: "reconstructFragment")
        descriptor.colorAttachments[0].pixelFormat = .rgba16Float
        let pipeline = try device.makeRenderPipelineState(descriptor: descriptor)
        var lamps: [SIMD4<Float>] = []
        for index in 0..<8 {
            let x = Float(index - 4) * 0.1
            lamps.append(SIMD4(x, 0, 0.5, Float(index % 3)))
            lamps.append(SIMD4(0, 0, -1, .pi / 4))
            lamps.append(SIMD4(0.15, 0, 0, 0)); lamps.append(SIMD4(0, 0.1, 0, 0))
            lamps.append(SIMD4(1, 0.7, 0.4, 0.75)); lamps.append(SIMD4(0.5, 0, 0, 0))
            for y in -1...1 { for sx in -1...1 { lamps.append(SIMD4(x + Float(sx) * 0.075, Float(y) * 0.05, 0.5, 0)) } }
        }
        let command = queue.makeCommandBuffer()!, pass = MTLRenderPassDescriptor()
        pass.colorAttachments[0].texture = target; pass.colorAttachments[0].loadAction = .clear; pass.colorAttachments[0].storeAction = .store
        let encoder = command.makeRenderCommandEncoder(descriptor: pass)!
        var params = DrawParams(); params.aspect = SIMD2(4 / 3, 1)
        encoder.setRenderPipelineState(pipeline)
        encoder.setFragmentBytes(&params, length: MemoryLayout<DrawParams>.stride, index: 0)
        lamps.withUnsafeBytes { encoder.setFragmentBytes($0.baseAddress!, length: $0.count, index: 1) }
        encoder.setFragmentTexture(camera, index: 0); encoder.setFragmentTexture(camera, index: 1); encoder.setFragmentTexture(surface, index: 2)
        encoder.drawPrimitives(type: .triangle, vertexStart: 0, vertexCount: 3); encoder.endEncoding()
        command.commit(); command.waitUntilCompleted()
        try check(command.status == .completed, "Eight-light fragment command failed")
        let output = readSurface(target)
        try check(output.allSatisfy { $0.isFinite }, "Lighting generated nonfinite output")
        try check(stride(from: 3, to: output.count, by: 4).allSatisfy { output[$0] == 1 }, "Native fullscreen pass left holes")
        try check(stride(from: 0, to: output.count, by: 4).contains { output[$0] > 0.2 }, "Lights did not illuminate fixture")
        print("PASS: eight-lamp native fragment, point/spot/area lights, 9×32 area shadows, bulbs, full target coverage")
    }
}

func runChecks(path: String) throws {
    try check(MemoryLayout<DepthParams>.stride == 48, "Swift/Metal depth ABI drift")
    let h = try Harness(path: path)
    try h.checkAppearance()
    let raw = h.texture(.r32Float, width: 8, height: 6), history = h.texture(.r32Float, width: 8, height: 6)
    let surface = h.texture(.rgba16Float, width: 8, height: 6)
    var data = [Float](repeating: 1000, count: 48)
    for y in 1...4 { for x in 2...5 { data[y * 8 + x] = 5 } }
    data[1 * 8 + 2] = .nan; data[2 * 8 + 2] = .infinity
    h.upload(data, to: raw)
    try h.run(raw: raw, history: history, surface: surface, origin: SIMD2(2, 1), validEnd: SIMD2(6,5), reset: true)
    try check(h.count == 14, "Padding or nonfinite values entered range histogram")
    try check(abs(h.stableRange.x - 5) < 0.00001 && abs(h.stableRange.y - 5.005) < 0.00001, "Constant-field finite range wrong")
    try check(h.read(history).filter { $0 >= 0 }.count == 14 && h.read(history).allSatisfy { $0 == 0 || $0 == -1 }, "Constant disparity must normalize to zero")
    let field = h.readSurface(surface)
    for i in stride(from: 0, to: field.count, by: 4) {
        try check(field[i] == 0 && field[i + 1] == 0 && field[i + 2] == 1 && (field[i + 3] == 0 || field[i + 3] == -1), "Flat surface slope/AO wrong")
    }
    for y in 1...4 { for x in 2...5 { data[y * 8 + x] = 9 } }
    h.upload(data, to: raw)
    try h.run(raw: raw, history: history, surface: surface, origin: SIMD2(2, 1), validEnd: SIMD2(6,5), reset: false)
    try check(abs(h.stableRange.x - 5.48) < 0.00001, "Range EMA does not use 0.12")
    try check(h.read(history).filter { $0 >= 0 }.count == 16 && h.read(history).allSatisfy { $0 == -1 || $0 == 1 || abs($0 - 0.8) < 0.00001 }, "Motion history does not use 0.8 alpha")
    print("PASS: cropped histogram, NaN/Inf exclusion, constant range, flat slope/AO, range EMA, motion history")

    let oddRaw = h.texture(.r32Float, width: 129, height: 33), oddHistory = h.texture(.r32Float, width: 129, height: 33)
    let oddSurface = h.texture(.rgba16Float, width: 129, height: 33)
    var ramp = [Float](repeating: .infinity, count: 129 * 33)
    for y in 1...31 { for x in 1...127 { ramp[y * 129 + x] = -10 + Float(x - 1) / 126 * 20 } }
    h.upload(ramp, to: oddRaw)
    try h.run(raw: oddRaw, history: oddHistory, surface: oddSurface, origin: SIMD2(1, 1), validEnd: SIMD2(128,32), reset: true)
    try check(h.count == 127 * 31, "Odd dimensions lost GPU lanes")
    try check(abs(h.stableRange.x - (-9.6875)) < 0.00001 && abs(h.stableRange.y - 9.6875) < 0.00001, "Signed disparity Q02/Q98 bin edges wrong: \(h.stableRange)")
    try check(h.read(oddHistory).allSatisfy { $0.isFinite && $0 >= -1 && $0 <= 1 }, "Normalized disparity out of bounds")
    try check(h.readSurface(oddSurface).allSatisfy { $0.isFinite }, "Dense surface is nonfinite")
    print("PASS: signed disparity, Q02/Q98 histogram bins, odd dispatch bounds, finite dense surface")

    let center = 16 * 129 + 64
    ramp[center] += (h.stableRange.y - h.stableRange.x) * 0.01
    h.upload(ramp, to: oddRaw)
    try h.run(raw: oddRaw, history: oddHistory, surface: oddSurface, origin: SIMD2(1, 1), validEnd: SIMD2(128,32), reset: false)
    try check(abs(h.read(oddHistory)[16 * 129 + 64] - 0.5032) < 0.00001, "Static history does not use 0.32 alpha")
    let rampSurface = h.readSurface(oddSurface)
    try check(rampSurface[(16 * 129 + 64) * 4] > 0 && rampSurface[(16 * 129 + 64) * 4] < 0.009,
              "Radius-seven slope direction or compression wrong")
    print("PASS: static 0.32 history alpha and radius-seven compressed slope")
    try h.checkLighting(surface: oddSurface)

    h.upload([Float](repeating: .nan, count: 129 * 33), to: oddRaw)
    try h.run(raw: oddRaw, history: oddHistory, surface: oddSurface, origin: SIMD2(1, 1), validEnd: SIMD2(128,32), reset: true)
    try check(h.count == 0 && h.stableRange == SIMD2(0, 1), "Empty finite range fallback wrong")
    try check(h.read(oddHistory).allSatisfy { $0 == -1 }, "Reset retained stale history")
    print("PASS: empty histogram fallback and generation reset")
}

// Cross-backend acceptance exports. These CPU reads are fixture-only.
func exportCrossBackend(h: Harness, directory: String, oracle: String? = nil) throws {
    let dir = URL(fileURLWithPath: directory, isDirectory: true)
    try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
    func save(_ name: String, _ values: [Float]) throws {
        try values.withUnsafeBytes { try Data($0).write(to: dir.appendingPathComponent(name + ".f32")) }
    }
    var w = 64, hgt = 48
    var raw = h.texture(.r32Float, width: w, height: hgt), history = h.texture(.r32Float, width: w, height: hgt)
    var surface = h.texture(.rgba16Float, width: w, height: hgt)
    var values: [Float] = []
    for y in 0..<hgt { for x in 0..<w {
        let dx = Float(x - 29), dy = Float(y - 23)
        values.append(-2 + Float(x) / 31 + Float(y) / 71 + (dx * dx + dy * dy < 110 ? 1.6 : 0))
    } }
    for (label, data, reset) in [("reset", values, true), ("next", values.map { $0 * 1.13 + 0.17 }, false)] {
        h.upload(data, to: raw); try h.run(raw: raw, history: history, surface: surface, reset: reset)
        try save("range-" + label, [h.stableRange.x, h.stableRange.y]); try save("history-" + label, h.read(history))
        try save("surface-" + label, h.readSurface(surface).map(Float.init))
    }
    let camera = h.texture(.bgra8Unorm, width: 2, height: 2)
    let rgb: [UInt8] = Array(repeating: [170,130,90,255], count: 4).flatMap { $0 }
    rgb.withUnsafeBytes { camera.replace(region: MTLRegionMake2D(0,0,2,2), mipmapLevel: 0, withBytes: $0.baseAddress!, bytesPerRow: 8) }
    let target = h.texture(.rgba16Float, width: 32, height: 32)
    let descriptor = MTLRenderPipelineDescriptor()
    descriptor.vertexFunction = h.library.makeFunction(name: "relightFullscreenVertex")
    descriptor.fragmentFunction = h.library.makeFunction(name: "reconstructFragment")
    descriptor.colorAttachments[0].pixelFormat = .rgba16Float
    let pipeline = try h.device.makeRenderPipelineState(descriptor: descriptor)
    func draw(_ name: String, mode: UInt32 = 1, transform: simd_float3x3 = matrix_identity_float3x3,
              aspect: SIMD2<Float> = SIMD2(1,1), count: Int = 1, kind: Int = 0, softness: Float = 0.5, bulbs: Bool = false, shadow: Float = 0.7, contentRect: SIMD4<Float> = SIMD4(0,0,1,1)) throws {
        var params = DrawParams(); params.surfaceFromDisplay = transform; params.aspect = aspect; params.mode = mode
        params.contentRect = contentRect
        params.look = SIMD4(0.5,0.85,0.22,shadow); params.effects = SIMD4(0.55,1,1,0)
        params.lightCount = UInt32(count); params.showBulbs = bulbs ? 1 : 0
        var lamps: [SIMD4<Float>] = []
        for index in 0..<max(1,count) {
            let center = SIMD3<Float>(Float(index % 4) * 0.12 - 0.16, Float(index / 4) * 0.12 - 0.05, 0.42)
            lamps += [SIMD4(center, Float(kind)), SIMD4(0.35,0,-sqrt(1 - 0.35 * 0.35),Float.pi / 6), SIMD4(1,0,0,0), SIMD4(0,1,0,0), SIMD4(1,0.72,0.46,0.8),SIMD4(softness,0,0,0)]
            for j in 0..<9 { lamps.append(SIMD4(kind == 2 ? center + SIMD3(Float(j % 3 - 1)*0.06,Float(j / 3 - 1)*0.04,0) : center,0)) }
        }
        let command = h.queue.makeCommandBuffer()!, pass = MTLRenderPassDescriptor()
        pass.colorAttachments[0].texture = target; pass.colorAttachments[0].loadAction = .clear; pass.colorAttachments[0].storeAction = .store
        let e = command.makeRenderCommandEncoder(descriptor: pass)!; e.setRenderPipelineState(pipeline)
        e.setFragmentBytes(&params,length:MemoryLayout<DrawParams>.stride,index:0)
        lamps.withUnsafeBytes { e.setFragmentBytes($0.baseAddress!,length:$0.count,index:1) }
        e.setFragmentTexture(camera,index:0); e.setFragmentTexture(camera,index:1); e.setFragmentTexture(surface,index:2)
        e.drawPrimitives(type:.triangle,vertexStart:0,vertexCount:3);e.endEncoding();command.commit();command.waitUntilCompleted()
        try check(command.status == .completed,"cross render failed")
        try save("render-" + name,h.readSurface(target).map(Float.init))
    }
    try draw("zero",count:0)
    try draw("point");try draw("point-no-shadow",shadow:0)
    try draw("spot-soft",kind:1,softness:0.9)
    try draw("spot-hard",kind:1,softness:0.05)
    try draw("shadow-hard",softness:0.05)
    try draw("shadow-soft",softness:0.9)
    try draw("area",kind:2)
    try draw("eight-area",count:8,kind:2)
    try draw("bulbs",bulbs:true)
    try draw("normal",mode:3)
    let rotate=simd_float3x3(columns:(SIMD3(0,-1,0),SIMD3(1,0,0),SIMD3(0,1,1)))
    let mirror=simd_float3x3(columns:(SIMD3(-1,0,0),SIMD3(0,1,0),SIMD3(1,0,1)))
    try draw("normal-rotate",mode:3,transform:rotate)
    try draw("normal-mirror",mode:3,transform:mirror)
    try draw("normal-aspect",mode:3,aspect:SIMD2(4/3,1))
    try draw("rotate",transform:rotate)
    try draw("mirror",transform:mirror)
    var invalid=values;invalid[23*w+29] = .nan
    h.upload(invalid,to:raw);try h.run(raw:raw,history:history,surface:surface,reset:true)
    try save("range-invalid",[h.stableRange.x,h.stableRange.y]);try save("history-invalid",h.read(history));try save("surface-invalid",h.readSurface(surface).map(Float.init))
    try draw("invalid")
    var cropValues=values
    for y in 0..<hgt { for x in 0..<w { if x < 7 || y < 5 || x >= 58 || y >= 43 { cropValues[y*w+x] = (x+y)%2 == 0 ? 10000 : -10000 } } }
    cropValues[23*w+29] = .nan
    h.upload(cropValues,to:raw);try h.run(raw:raw,history:history,surface:surface,origin:SIMD2(7,5),validEnd:SIMD2(58,43),reset:true)
    try save("range-crop",[h.stableRange.x,h.stableRange.y]);try save("history-crop",h.read(history));try save("surface-crop",h.readSurface(surface).map(Float.init))
    let cropRect=SIMD4<Float>(7/64,5/48,58/64,43/48)
    let cropMatrix=simd_float3x3(columns:(SIMD3(51/64,0,0),SIMD3(0,38/48,0),SIMD3(7/64,5/48,1)))
    try draw("crop-normal",mode:3,transform:cropMatrix,aspect:SIMD2(4/3,1),contentRect:cropRect)
    try draw("crop-point",transform:cropMatrix,aspect:SIMD2(4/3,1),contentRect:cropRect)
    try draw("crop-area",transform:cropMatrix,aspect:SIMD2(4/3,1),count:8,kind:2,contentRect:cropRect)
    if let oracle {
        for model in ["small","base","large"] {
            let bytes=try Data(contentsOf:URL(fileURLWithPath:oracle).appendingPathComponent("upstream-"+model+".hwc4-f32"))
            try check(bytes.count == 448*448*16,"HWC4 model output fixture size")
            let packed=bytes.withUnsafeBytes { Array($0.bindMemory(to:Float.self)) }
            w=448;hgt=448
            raw=h.texture(.r32Float,width:w,height:hgt);history=h.texture(.r32Float,width:w,height:hgt);surface=h.texture(.rgba16Float,width:w,height:hgt)
            let scalar=stride(from:0,to:packed.count,by:4).map {packed[$0]}
            h.upload(scalar,to:raw);try h.run(raw:raw,history:history,surface:surface,reset:true)
            try save("range-"+model+"-reset",[h.stableRange.x,h.stableRange.y]);try save("history-"+model+"-reset",h.read(history));try save("surface-"+model+"-reset",h.readSurface(surface).map(Float.init))
            try draw(model+"-point");try draw(model+"-eight-area",count:8,kind:2);try draw(model+"-normal-rotate",mode:3,transform:rotate)
        }
    }
    print("PASS: exported synthetic stages,20 synthetic renders and optional real S/B/L stages/renders")
}

do {
    guard CommandLine.arguments.count >= 2 else { throw CheckFailure(description: "usage: validate_reconstruct metallib [export-directory]") }
    if CommandLine.arguments.count > 2 { try exportCrossBackend(h: Harness(path:CommandLine.arguments[1]),directory:CommandLine.arguments[2],oracle:CommandLine.arguments.count>3 ? CommandLine.arguments[3] : nil) }
    else { try runChecks(path: CommandLine.arguments[1]) }
} catch { fputs("\(error)\n", stderr); exit(1) }
