// Build from the repository root (macOS):
// xcrun swiftc modules/spatial-relight/ios/Rendering/CameraModelMapping.swift \
//   tools/validate_renderer.swift -o /tmp/validate-relight-renderer
// /tmp/validate-relight-renderer [absolute/path/to/RelightShaders.metal] [--mapping-only]
// Classic checks bind the same legal 1x1 look placeholders as the production renderer.
// TypeGPU metric lighting/occlusion fixtures live in TypeGPULookTests.swift.
// GPU checks require access to a Metal device. No AR session or model weights are needed.
import Foundation
import CoreGraphics
import Metal
import simd

struct ColorUniforms { var red: SIMD4<Float>; var green: SIMD4<Float>; var blue: SIMD4<Float>; var sourceToSRGB: simd_float3x3; var transfer: SIMD4<Float> }
struct FrameUniforms { var viewProjection: simd_float4x4; var cameraPosition: SIMD4<Float>; var displayToImage: simd_float3x3; var color: ColorUniforms; var lightPosition: SIMD4<Float>; var lightColorIntensity: SIMD4<Float>; var options: SIMD4<Float>; var worldToCamera = matrix_identity_float4x4; var look = SIMD4<Float>.zero }
struct LightUniforms {
    var position: SIMD4<Float>
    var colorIntensity: SIMD4<Float>
    var direction: SIMD4<Float>
    var right: SIMD4<Float>
    var up: SIMD4<Float>
    var options: SIMD4<Float>
    static let zero = LightUniforms(position: .zero, colorIntensity: .zero, direction: .zero,
                                   right: .zero, up: .zero, options: .zero)
    static func lamp(kind: Float = 0, intensity: Float = 1, rgb: SIMD3<Float> = SIMD3(repeating: 1),
                     position: SIMD3<Float> = .zero, direction: SIMD3<Float> = SIMD3(0,0,-1),
                     width: Float = 0.6, height: Float = 0.4, cone: Float = 45, softness: Float = 0.5) -> Self {
        Self(position: SIMD4(position,kind), colorIntensity: SIMD4(rgb,intensity),
             direction: SIMD4(direction, cone * .pi / 360), right: SIMD4(1,0,0,width),
             up: SIMD4(0,1,0,height), options: SIMD4(softness,0,0,0))
    }
}
struct PreprocessUniforms { var modelToImage: simd_float3x3; var imageSize: SIMD2<Float>; var padding: SIMD2<Float>; var contentRect: SIMD4<Float>; var color: ColorUniforms }
func require(_ condition: @autoclosure () -> Bool, _ label: String) { if !condition() { fatalError(label) }; print("PASS \(label)") }

@main enum RendererValidation {
    static func main() throws {

let modelSize = SIMD2(336, 252)
let clockwise = simd_float3x3(columns: (SIMD3(0,1,0), SIMD3(-1,0,0), SIMD3(1,0,1)))
let counterclockwise = simd_float3x3(columns: (SIMD3(0,-1,0), SIMD3(1,0,0), SIMD3(0,1,1)))
let upsideDown = simd_float3x3(columns: (SIMD3(-1,0,0), SIMD3(0,-1,0), SIMD3(1,1,1)))
let imageSize = SIMD2(1920, 1440)
for (index, orientation) in [matrix_identity_float3x3, clockwise, upsideDown, counterclockwise].enumerated() {
    let mapping = CameraModelMapping.make(imageSize: imageSize, modelSize: modelSize, imageToDisplay: orientation)!
    let rect = mapping.validPixelRect(modelSize: modelSize)
    let point = SIMD3<Float>(Float(rect.minX + rect.width * 0.25), Float(rect.minY + rect.height * 0.75), 1)
    let sensor = mapping.modelToImage * point
    let normalizedSensor = SIMD3((sensor.x + 0.5) / Float(imageSize.x), (sensor.y + 0.5) / Float(imageSize.y), 1)
    let displayed = orientation * normalizedSensor
    require(abs(displayed.x - 0.25) < 0.00001 && abs(displayed.y - 0.75) < 0.00001,
            "orientation \(index) model/sensor/display round trip")
    if index % 2 == 1 {
        require(abs(rect.width - 189) < 0.001 && abs(rect.height - 252) < 0.001, "portrait full-FOV letterbox dimensions")
        require(!mapping.contains(modelPixel: SIMD2(0,126), modelSize: modelSize), "portrait padding excluded")
    } else {
        require(abs(rect.width - 336) < 0.001 && abs(rect.height - 252) < 0.001, "landscape fills model")
    }
}
let croppedPortrait = simd_float3x3(columns: (SIMD3(0,1,0), SIMD3(-4.0/3,0,0), SIMD3(7.0/6,0,1)))
let cropped = CameraModelMapping.make(imageSize: SIMD2(1080,1080), modelSize: modelSize, imageToDisplay: croppedPortrait)!
let paddedPixel = SIMD2<Float>(72,126)
let paddedSource = cropped.modelToImage * SIMD3(paddedPixel,1)
require(!cropped.contains(modelPixel:paddedPixel,modelSize:modelSize) && paddedSource.x >= 0 && paddedSource.x < 1080 && paddedSource.y >= 0 && paddedSource.y < 1080,
        "explicit validity rect rejects padding that maps inside a cropped sensor")
require(CameraModelMapping.make(imageSize:imageSize,modelSize:modelSize,imageToDisplay:simd_float3x3(0)) == nil,
        "degenerate display transform rejected")
if CommandLine.arguments.contains("--mapping-only") { return }
guard let device = MTLCreateSystemDefaultDevice(), let queue = device.makeCommandQueue() else { exit(2) }
let shaderPath = CommandLine.arguments.dropFirst().first(where: { !$0.hasPrefix("--") }) ?? URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent().appendingPathComponent("modules/spatial-relight/ios/Rendering/RelightShaders.metal").path
let library: MTLLibrary
if URL(fileURLWithPath: shaderPath).pathExtension == "metallib" {
    library = try device.makeLibrary(URL: URL(fileURLWithPath: shaderPath))
} else {
    let source = try String(contentsOfFile: shaderPath, encoding: .utf8)
    library = try device.makeLibrary(source: source, options: nil)
}
func texture(_ format: MTLPixelFormat, _ width: Int, _ height: Int) -> MTLTexture {
    let descriptor = MTLTextureDescriptor.texture2DDescriptor(pixelFormat: format, width: width, height: height, mipmapped: false)
    descriptor.storageMode = .shared; descriptor.usage = [.shaderRead, .shaderWrite, .renderTarget]
    return device.makeTexture(descriptor: descriptor)!
}
func fill(_ texture: MTLTexture, _ bytes: [UInt8], row: Int) { bytes.withUnsafeBytes { texture.replace(region: MTLRegionMake2D(0, 0, texture.width, texture.height), mipmapLevel: 0, withBytes: $0.baseAddress!, bytesPerRow: row) } }
func floats(_ texture: MTLTexture, _ values: [Float]) { values.withUnsafeBytes { texture.replace(region: MTLRegionMake2D(0, 0, texture.width, texture.height), mipmapLevel: 0, withBytes: $0.baseAddress!, bytesPerRow: texture.width * 16) } }
func bytes(_ texture: MTLTexture) -> [UInt8] { var result = [UInt8](repeating: 0, count: texture.width * texture.height * 4); result.withUnsafeMutableBytes { texture.getBytes($0.baseAddress!, bytesPerRow: texture.width * 4, from: MTLRegionMake2D(0, 0, texture.width, texture.height), mipmapLevel: 0) }; return result }
func finish(_ command: MTLCommandBuffer) { command.commit(); command.waitUntilCompleted(); require(command.status == .completed, "GPU command completed") }
let ys: Float = 1; let rc: Float = 1.5748; let bc: Float = 1.8556; let gb: Float = -0.187324; let gr: Float = -0.468124; let c: Float = 128 / 255
let color = ColorUniforms(red: SIMD4(ys, 0, rc, -rc*c), green: SIMD4(ys, gb, gr, -(gb+gr)*c), blue: SIMD4(ys,bc,0,-bc*c), sourceToSRGB: matrix_identity_float3x3, transfer: .zero)
require(MemoryLayout<ColorUniforms>.stride == 112 && MemoryLayout<FrameUniforms>.stride == 368 && MemoryLayout<PreprocessUniforms>.stride == 192, "Swift and Metal uniform strides")
require(MemoryLayout<LightUniforms>.stride == 96, "six float4 light buffer stride is 96 bytes")
let y = texture(.r8Unorm, 4, 4), cbcr = texture(.rg8Unorm, 2, 2)
fill(y, [UInt8](repeating: 100, count: 16), row: 4)
fill(cbcr, [140,180,140,180,140,180,140,180], row: 4)
let rgb = texture(.bgra8Unorm, 336, 252)
let prepPipeline = try device.makeComputePipelineState(function: library.makeFunction(name: "relightPrepareCamera")!)
var prep = PreprocessUniforms(modelToImage: simd_float3x3(columns: (SIMD3(4.0/336,0,0), SIMD3(0,4.0/252,0), SIMD3(0,0,1))), imageSize: SIMD2(4,4), padding: .zero, contentRect: SIMD4(0,0,1,1), color: color)
let prepCommand = queue.makeCommandBuffer()!, prepEncoder = prepCommand.makeComputeCommandEncoder()!
prepEncoder.setComputePipelineState(prepPipeline); prepEncoder.setBytes(&prep, length: MemoryLayout<PreprocessUniforms>.stride, index: 0); prepEncoder.setTexture(y,index:0); prepEncoder.setTexture(cbcr,index:1); prepEncoder.setTexture(rgb,index:2)
prepEncoder.dispatchThreads(MTLSize(width:336,height:252,depth:1), threadsPerThreadgroup: MTLSize(width:16,height:16,depth:1)); prepEncoder.endEncoding(); finish(prepCommand)
let pixel = Array(bytes(rgb).prefix(4))
let expected: [Int] = [122, 73, 182, 255]
require(zip(pixel,expected).allSatisfy { abs(Int($0.0)-$0.1) <= 1 }, "raw BGRA preprocessing channels \(pixel)")
let positions = texture(.rgba32Float,10,10), normals = texture(.rgba32Float,10,10)
floats(positions, Array(repeating: [Float](arrayLiteral:0,0,-1,1), count:100).flatMap{$0})
floats(normals, Array(repeating: [Float](arrayLiteral:0,0,1,1), count:100).flatMap{$0})
let countPipeline = try device.makeComputePipelineState(function: library.makeFunction(name:"relightCountCoverage")!)
func coverage(_ enabledValue: UInt32) -> UInt32 {
    let count = device.makeBuffer(length:4,options:.storageModeShared)!; count.contents().storeBytes(of:UInt32(0),as:UInt32.self)
    var enabled = enabledValue
    let command = queue.makeCommandBuffer()!, encoder = command.makeComputeCommandEncoder()!
    encoder.setComputePipelineState(countPipeline); encoder.setTexture(positions,index:0); encoder.setBuffer(count,offset:0,index:0); encoder.setBytes(&enabled,length:4,index:1)
    encoder.dispatchThreads(MTLSize(width:10,height:10,depth:1),threadsPerThreadgroup:MTLSize(width:8,height:8,depth:1));encoder.endEncoding();finish(command)
    return count.contents().load(as:UInt32.self)
}
require(coverage(1) == 36, "central 60% ROI GPU coverage counts 36 of 100")
require(coverage(0) == 0, "disabled relighting cannot count as coverage")
let descriptor = MTLRenderPipelineDescriptor(); descriptor.vertexFunction = library.makeFunction(name:"relightFullscreenVertex"); descriptor.fragmentFunction = library.makeFunction(name:"relightCompositeFragment"); descriptor.colorAttachments[0].pixelFormat = .bgra8Unorm
let compositePipeline = try device.makeRenderPipelineState(descriptor: descriptor)
let lookPlaceholder = texture(.rgba32Float, 1, 1)
floats(lookPlaceholder, [0, 0, 0, 0])
func renderScene(_ mode: Float = 1, lights: [LightUniforms] = [], freshness: Float = 1,
                 surface: SIMD4<Float> = SIMD4(0,0,-1,1), normal: SIMD3<Float> = SIMD3(0,0,1),
                 image: MTLTexture? = nil, fit: simd_float3x3 = matrix_identity_float3x3) -> [UInt8] {
    floats(positions, Array(repeating: [surface.x,surface.y,surface.z,surface.w], count:100).flatMap{$0})
    floats(normals, Array(repeating: [normal.x,normal.y,normal.z,1], count:100).flatMap{$0})
    let output = texture(.bgra8Unorm,10,10), pass = MTLRenderPassDescriptor(); pass.colorAttachments[0].texture=output;pass.colorAttachments[0].loadAction = .dontCare;pass.colorAttachments[0].storeAction = .store
    var inputColor = color
    if image != nil { inputColor.transfer.w = 1 }
    var uniforms = FrameUniforms(viewProjection:matrix_identity_float4x4,cameraPosition:SIMD4(0,0,0,1),displayToImage:fit,color:inputColor,lightPosition:.zero,lightColorIntensity:.zero,options:SIMD4(freshness,mode,Float(lights.count),image == nil ? 0 : 1))
    let storage = lights.isEmpty ? [LightUniforms.zero] : lights
    let lightBuffer = storage.withUnsafeBytes { device.makeBuffer(bytes:$0.baseAddress!,length:$0.count,options:.storageModeShared)! }
    let command=queue.makeCommandBuffer()!,encoder=command.makeRenderCommandEncoder(descriptor:pass)!
    encoder.setRenderPipelineState(compositePipeline);encoder.setFragmentBytes(&uniforms,length:MemoryLayout<FrameUniforms>.stride,index:0);encoder.setFragmentBuffer(lightBuffer,offset:0,index:1);encoder.setFragmentTexture(image ?? y,index:0);encoder.setFragmentTexture(image ?? cbcr,index:1);encoder.setFragmentTexture(positions,index:2);encoder.setFragmentTexture(normals,index:3);encoder.setFragmentTexture(lookPlaceholder,index:4);encoder.setFragmentTexture(lookPlaceholder,index:5);encoder.setFragmentTexture(lookPlaceholder,index:6);encoder.drawPrimitives(type:.triangle,vertexStart:0,vertexCount:3);encoder.endEncoding();finish(command);return bytes(output)
}
func render(_ mode: Float, intensity: Float, freshness: Float = 1) -> [UInt8] {
    renderScene(mode, lights:[.lamp(intensity:intensity)], freshness:freshness)
}
let baseline=render(0,intensity:1),zero=render(1,intensity:0),lit=render(1,intensity:1),stale=render(1,intensity:1,freshness:0)
require(baseline==zero,"intensity zero is byte-identical to camera mode")
require(baseline==stale,"expired depth is byte-identical to camera mode")
require(lit[0]>baseline[0] && lit[1]>baseline[1] && lit[2]>baseline[2],"positive intensity adds bounded RGB light")
require(renderScene()==baseline,"zero lights preserve camera bytes")
require(renderScene(lights:[.lamp()],surface:SIMD4(0,0,-1,0))==baseline,"missing geometry preserves camera bytes")
require(renderScene(lights:Array(repeating:.lamp(intensity:0),count:8))==baseline,"eight zero-intensity lights preserve camera bytes")

// Compare the new array path with the original point-light law at an oblique normal.
// The reference operates on camera RGB, sums radiance, then compresses only the addition.
func linear(_ encoded: Float) -> Float { encoded <= 0.04045 ? encoded/12.92 : pow((encoded+0.055)/1.055,2.4) }
func encoded(_ value: Float) -> Float { value <= 0.0031308 ? value*12.92 : 1.055*pow(value,1/2.4)-0.055 }
let baseEncoded: [Float] = [Float(100)/255 + bc * (Float(140)/255-c),
                          Float(100)/255 + gb * (Float(140)/255-c) + gr * (Float(180)/255-c),
                          Float(100)/255 + rc * (Float(180)/255-c)]
let baseLinear = baseEncoded.map { linear(min(1,max(0,$0))) }
let obliqueNormal = SIMD3<Float>(0.8,0,0.6)
let originalFalloff: Float = 1 / (1 + 1 / (0.85 * 0.85))
let originalWrap: Float = (0.6 + 0.25) / 1.25
let originalIllumination = originalFalloff * originalWrap * originalWrap
let expectedPoint = baseLinear.map { base -> Int in
    let added = base * originalIllumination
    return Int((255 * encoded(base + (1-base) * added/(1+added))).rounded())
}
let newPoint = renderScene(lights:[.lamp()],normal:obliqueNormal)
require(zip(newPoint.prefix(3),expectedPoint).allSatisfy { abs(Int($0.0)-$0.1)<=1 },"array point light preserves original wrap and distance falloff")
require(renderScene(lights:[.lamp(softness:0)],normal:obliqueNormal)==renderScene(lights:[.lamp(softness:1)],normal:obliqueNormal),"point softness leaves the legacy diffuse law unchanged")

let one = renderScene(lights:[.lamp(intensity:0.5)]), two = renderScene(lights:[.lamp(intensity:0.5),.lamp(intensity:0.5)])
require(two==renderScene(lights:[.lamp(intensity:1)]),"coincident lights sum before nonlinear compression")
require(two[0]>one[0] && two[1]>one[1] && two[2]>one[2],"two enabled lights contribute to the same surface")
let red: LightUniforms = .lamp(rgb:SIMD3(1,0,0)), blue: LightUniforms = .lamp(rgb:SIMD3(0,0,1))
require(renderScene(lights:[red,blue])==renderScene(lights:[blue,red]),"light ordering cannot change two-color composition")
let redLit = renderScene(lights:[red])
require(redLit[0]==baseline[0] && redLit[1]==baseline[1] && redLit[2]>baseline[2],"linear red emitter adds no green or blue energy")
let eight = renderScene(lights:Array(repeating:.lamp(intensity:0.5),count:8))
require(eight==renderScene(lights:[.lamp(intensity:4)]),"all eight shader array entries are accumulated")
require(renderScene(2,lights:[red])==renderScene(2,lights:[blue]),"depth mode is independent of light settings")
require(renderScene(3,lights:[red])==renderScene(3,lights:[blue]),"normal mode is independent of light settings")

let spot: LightUniforms = .lamp(kind:1,cone:45)
require(renderScene(lights:[spot])==lit,"on-axis spot matches point contribution")
require(renderScene(lights:[.lamp(kind:1,direction:SIMD3(1,0,0))])==baseline,"rotating local minus-Z spot axis turns its beam away")
let offAxisSurface = SIMD4<Float>(0.5,0,-1,1)
let offAxisCamera = renderScene(0,surface:offAxisSurface)
require(renderScene(lights:[.lamp(kind:1,cone:30)],surface:offAxisSurface)==offAxisCamera,"spot cone is a full angle and excludes a point beyond its half-angle")
let broadSpot = renderScene(lights:[.lamp(kind:1,cone:90)],surface:offAxisSurface)
require(broadSpot[2]>offAxisCamera[2],"widening the spot cone illuminates the same off-axis receiver")
let softEdge = renderScene(lights:[.lamp(kind:1,cone:90,softness:1)],surface:offAxisSurface)
let hardEdge = renderScene(lights:[.lamp(kind:1,cone:90,softness:0)],surface:offAxisSurface)
require(softEdge[2]<hardEdge[2] && softEdge[2]>offAxisCamera[2],"spot softness changes the penumbra without leaking outside the cone")

let area: LightUniforms = .lamp(kind:2,width:1.2,height:0.6)
let front = renderScene(lights:[area])
require(front[0]>baseline[0] && front[1]>baseline[1] && front[2]>baseline[2],"front-facing finite area emitter lights the surface")
require(renderScene(lights:[.lamp(kind:2,direction:SIMD3(0,0,1))])==baseline,"area emitter is one-sided")
require(renderScene(lights:[area],surface:SIMD4(0.3,0.1,-1,1))==renderScene(lights:[area],surface:SIMD4(-0.3,-0.1,-1,1)),"rectangle sampling is symmetric about its center")
var halfTurn = area; halfTurn.right.x = -1; halfTurn.up.y = -1
require(renderScene(lights:[area],surface:offAxisSurface)==renderScene(lights:[halfTurn],surface:offAxisSurface),"a rectangular source is invariant under a half-turn around local Z")
require(renderScene(lights:[.lamp(kind:2,width:0.05,height:0.05)])==lit,"a tiny front-facing rectangle converges to the legacy point source at byte precision")

let photo = texture(.bgra8Unorm,10,10)
let photoPixel: [UInt8] = [32,128,224,255]
fill(photo,Array(repeating:photoPixel,count:100).flatMap{$0},row:40)
let photoCamera = renderScene(0,image:photo)
require(Array(photoCamera.prefix(4))==photoPixel,"photo BGRA source keeps channel order and has exactly one sRGB decode/encode")
require(renderScene(image:photo)==photoCamera,"photo zero-light preview is byte-identical to its source")
require(renderScene(lights:[.lamp()],freshness:0,image:photo)==photoCamera,"expired geometry preserves the photo source")
let photoRed = renderScene(lights:[red],image:photo)
require(photoRed[0]==32 && photoRed[1]==128 && photoRed[2]>224,"photo relighting adds only the requested linear channel")
let fitted = simd_float3x3(columns:(SIMD3(2,0,0),SIMD3(0,1,0),SIMD3(-0.5,0,1)))
let boxed = renderScene(0,image:photo,fit:fitted)
require(Array(boxed.prefix(4))==[0,0,0,255] && Array(boxed[(5*10+5)*4..<(5*10+5)*4+4])==photoPixel,"aspect-fit photo letterbox is black rather than stretched edge pixels")
require(renderScene(2,image:photo)==renderScene(2,surface:SIMD4(3,0,-1,1),image:photo),"photo depth preview uses relative axial depth rather than radial meters")

var photoColor = color; photoColor.transfer.w = 1
var photoPrep = PreprocessUniforms(modelToImage:matrix_identity_float3x3,imageSize:SIMD2(10,10),padding:.zero,contentRect:SIMD4(0,0,1,1),color:photoColor)
let photoRGB = texture(.bgra8Unorm,10,10), photoCommand = queue.makeCommandBuffer()!, photoEncoder = photoCommand.makeComputeCommandEncoder()!
photoEncoder.setComputePipelineState(prepPipeline);photoEncoder.setBytes(&photoPrep,length:MemoryLayout<PreprocessUniforms>.stride,index:0)
photoEncoder.setTexture(photo,index:0);photoEncoder.setTexture(photo,index:1);photoEncoder.setTexture(photoRGB,index:2)
photoEncoder.dispatchThreads(MTLSize(width:10,height:10,depth:1),threadsPerThreadgroup:MTLSize(width:8,height:8,depth:1));photoEncoder.endEncoding();finish(photoCommand)
require(Array(bytes(photoRGB).prefix(4))==photoPixel,"photo model preprocessing avoids YCbCr reinterpretation and double gamma")
let meshDescriptor=MTLRenderPipelineDescriptor();meshDescriptor.vertexFunction=library.makeFunction(name:"relightSurfaceVertex");meshDescriptor.fragmentFunction=library.makeFunction(name:"relightSurfaceFragment");meshDescriptor.colorAttachments[0].pixelFormat = .rgba16Float;meshDescriptor.colorAttachments[1].pixelFormat = .rgba16Float;meshDescriptor.depthAttachmentPixelFormat = .depth32Float
_ = try device.makeRenderPipelineState(descriptor:meshDescriptor)
print("PASS world-surface G-buffer render pipeline")

// A directional sensor pattern verifies actual GPU rotation, not only affine algebra.
let portraitY = texture(.r8Unorm,4,3)
let portraitCbcr = texture(.rg8Unorm,2,2)
var sensorPattern: [UInt8] = []
for row in 0..<3 { for col in 0..<4 { sensorPattern.append(UInt8(40 + col * 40 + row * 5)) } }
fill(portraitY, sensorPattern, row:4)
fill(portraitCbcr, [UInt8](repeating:128,count:8), row:4)
let upright = CameraModelMapping.make(imageSize:SIMD2(4,3),modelSize:modelSize,imageToDisplay:clockwise)!
var portraitUniforms = PreprocessUniforms(modelToImage:upright.modelToImage,imageSize:SIMD2(4,3),padding:.zero,contentRect:upright.contentRect,color:color)
let uprightRGB = texture(.bgra8Unorm,336,252)
let portraitCommand = queue.makeCommandBuffer()!, portraitEncoder = portraitCommand.makeComputeCommandEncoder()!
portraitEncoder.setComputePipelineState(prepPipeline)
portraitEncoder.setBytes(&portraitUniforms,length:MemoryLayout<PreprocessUniforms>.stride,index:0)
portraitEncoder.setTexture(portraitY,index:0); portraitEncoder.setTexture(portraitCbcr,index:1); portraitEncoder.setTexture(uprightRGB,index:2)
portraitEncoder.dispatchThreads(MTLSize(width:336,height:252,depth:1),threadsPerThreadgroup:MTLSize(width:16,height:16,depth:1));portraitEncoder.endEncoding();finish(portraitCommand)
let uprightPixels = bytes(uprightRGB)
let matte = Array(uprightPixels[(126 * 336 * 4)..<(126 * 336 * 4 + 4)])
require(zip(matte,[104,116,124,255]).allSatisfy{abs(Int($0.0)-$0.1)<=1}, "portrait padding is ImageNet mean RGB, not stretched edge pixels")
let top = Int(uprightPixels[(0 * 336 + 167) * 4])
let bottom = Int(uprightPixels[(251 * 336 + 167) * 4])
require(bottom - top > 100, "portrait GPU image is upright and retains full vertical FOV")

    }
}
