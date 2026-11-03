// Build from the repository root (macOS):
// xcrun swiftc modules/spatial-relight/ios/Rendering/CameraModelMapping.swift \
//   tools/validate_renderer.swift -o /tmp/validate-relight-renderer
// /tmp/validate-relight-renderer [absolute/path/to/RelightShaders.metal] [--mapping-only]
// GPU checks require access to a Metal device. No AR session or model weights are needed.
import Foundation
import CoreGraphics
import Metal
import simd

struct ColorUniforms { var red: SIMD4<Float>; var green: SIMD4<Float>; var blue: SIMD4<Float>; var sourceToSRGB: simd_float3x3; var transfer: SIMD4<Float> }
struct FrameUniforms { var viewProjection: simd_float4x4; var cameraPosition: SIMD4<Float>; var displayToImage: simd_float3x3; var color: ColorUniforms; var lightPosition: SIMD4<Float>; var lightColorIntensity: SIMD4<Float>; var options: SIMD4<Float> }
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
require(MemoryLayout<ColorUniforms>.stride == 112 && MemoryLayout<FrameUniforms>.stride == 288 && MemoryLayout<PreprocessUniforms>.stride == 192, "Swift and Metal uniform strides")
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
func render(_ mode: Float, intensity: Float, freshness: Float = 1) -> [UInt8] {
    let output = texture(.bgra8Unorm,10,10), pass = MTLRenderPassDescriptor(); pass.colorAttachments[0].texture=output;pass.colorAttachments[0].loadAction = .dontCare;pass.colorAttachments[0].storeAction = .store
    var uniforms = FrameUniforms(viewProjection:matrix_identity_float4x4,cameraPosition:SIMD4(0,0,0,1),displayToImage:matrix_identity_float3x3,color:color,lightPosition:SIMD4(0,0,0,1),lightColorIntensity:SIMD4(1,1,1,intensity),options:SIMD4(freshness,mode,0,0))
    let command=queue.makeCommandBuffer()!,encoder=command.makeRenderCommandEncoder(descriptor:pass)!
    encoder.setRenderPipelineState(compositePipeline);encoder.setFragmentBytes(&uniforms,length:MemoryLayout<FrameUniforms>.stride,index:0);encoder.setFragmentTexture(y,index:0);encoder.setFragmentTexture(cbcr,index:1);encoder.setFragmentTexture(positions,index:2);encoder.setFragmentTexture(normals,index:3);encoder.drawPrimitives(type:.triangle,vertexStart:0,vertexCount:3);encoder.endEncoding();finish(command);return bytes(output)
}
let baseline=render(0,intensity:1),zero=render(1,intensity:0),lit=render(1,intensity:1),stale=render(1,intensity:1,freshness:0)
require(baseline==zero,"intensity zero is byte-identical to camera mode")
require(baseline==stale,"expired depth is byte-identical to camera mode")
require(lit[0]>baseline[0] && lit[1]>baseline[1] && lit[2]>baseline[2],"positive intensity adds bounded RGB light")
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
