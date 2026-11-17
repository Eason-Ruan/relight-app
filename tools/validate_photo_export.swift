// Real headless exporter acceptance: compile with Core/*.swift, RuntimeContracts,
// DA3Engine, ReconstructV2, CameraModelMapping, ReconstructMetal, PhotoExport,
// ImageSceneSource. Pass a macOS resources bundle containing the production model
// and freshly compiled RelightShaders.metallib. No view or active session is used.
import Foundation
import CoreGraphics
import ImageIO
import Metal
import UniformTypeIdentifiers

struct ReconstructGPUFence { let event: MTLSharedEvent; let value: UInt64 }
struct ExportCheckFailure: Error { let message: String }
func requireExport(_ condition: @autoclosure () -> Bool, _ message: String) throws {
    if !condition() { throw ExportCheckFailure(message: message) }
}
@main struct ValidatePhotoExport {
    static func main() async throws {
        guard CommandLine.arguments.count == 2, let bundle = Bundle(path: CommandLine.arguments[1]) else {
            throw ExportCheckFailure(message: "usage: validate_photo_export RESOURCES.bundle")
        }
        let metalSource = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent().appendingPathComponent("modules/spatial-relight/ios/Rendering/RelightShaders.metal")
        let library = try await MTLCreateSystemDefaultDevice()!.makeLibrary(source: String(contentsOf: metalSource, encoding: .utf8), options: nil)
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent("photo-export-fixtures-" + UUID().uuidString)
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: directory) }
        let source = directory.appendingPathComponent("original-exif6.jpg")
        // Both dimensions differ from model/input/preview; oriented long edge >2048.
        let w = 2051, h = 1013
        var pixels = [UInt8](repeating: 255, count: w * h * 4)
        for y in 0..<h { for x in 0..<w {
            let i = (y * w + x) * 4
            pixels[i] = UInt8(35 + 150 * x / w); pixels[i + 1] = UInt8(40 + 120 * y / h)
            pixels[i + 2] = UInt8(70 + 40 * (x + y) / (w + h))
        } }
        let image = CGImage(width: w, height: h, bitsPerComponent: 8, bitsPerPixel: 32, bytesPerRow: w * 4,
            space: CGColorSpace(name: CGColorSpace.sRGB)!, bitmapInfo: CGBitmapInfo(rawValue: CGImageAlphaInfo.noneSkipLast.rawValue),
            provider: CGDataProvider(data: Data(pixels) as CFData)!, decode: nil, shouldInterpolate: false, intent: .defaultIntent)!
        let destination = CGImageDestinationCreateWithURL(source as CFURL, UTType.jpeg.identifier as CFString, 1, nil)!
        CGImageDestinationAddImage(destination, image, [kCGImagePropertyOrientation: 6, kCGImageDestinationLossyCompressionQuality: 1] as CFDictionary)
        try requireExport(CGImageDestinationFinalize(destination), "fixture encoding failed")
        let base: [String: Any] = ["sourceAssetId": "fixture-original", "sourceUri": source.absoluteString,
            "revisionId": "saved-revision-123", "format": "PNG", "quality": "original",
            "snapshot": ["lights": [[String: Any]](), "ambientExposure": 0.5]]
        let request = try PhotoExport.Request(base)
        let original = try await PhotoExport(resourceBundle: bundle, shaderLibrary: library).run(request)
        try requireExport(original["width"] as? Int == h && original["height"] as? Int == w, "full original EXIF orientation or dimensions lost")
        try requireExport(original["revisionId"] as? String == "saved-revision-123", "saved revision identity lost")
        let a = try decode(original)
        let alternate = try await PhotoExport(resourceBundle: bundle, tileEdge: 333, shaderLibrary: library).run(request)
        let b = try decode(alternate)
        var seamMax = 0, allMax = 0
        for y in 0..<w { for x in 0..<h { for channel in 0..<3 {
            let i = (y * h + x) * 4 + channel, difference = abs(Int(a[i]) - Int(b[i]))
            allMax = max(allMax, difference)
            if x % 333 <= 1 || y % 333 <= 1 || x % 1024 <= 1 || y % 1024 <= 1 { seamMax = max(seamMax, difference) }
        } } }
        try requireExport(allMax <= 2 && seamMax <= 2, "tile seams differ: max=\(allMax), seam=\(seamMax)")
        // Compare against ImageIO's EXIF-normalized source pixels, including the
        // edges. This catches y flips, crop loss and color profile mishandling.
        let imageSource = CGImageSourceCreateWithURL(source as CFURL, nil)!
        let normalized = CGImageSourceCreateThumbnailAtIndex(imageSource, 0, [kCGImageSourceCreateThumbnailFromImageAlways: true,
            kCGImageSourceCreateThumbnailWithTransform: true, kCGImageSourceThumbnailMaxPixelSize: w] as CFDictionary)!
        let expected = rgba(normalized)
        var orientationMax = 0
        for (x,y) in [(10,10),(h-11,10),(10,w-11),(h-11,w-11),(h/2,w/2)] {
            for channel in 0..<3 { let i = (y*h+x)*4+channel; orientationMax = max(orientationMax, abs(Int(a[i])-Int(expected[i]))) }
        }
        try requireExport(orientationMax <= 4, "orientation/color pixel mismatch \(orientationMax)")
        var smallInput = base; smallInput["quality"] = "small"; smallInput["format"] = "JPG"
        let small = try await PhotoExport(resourceBundle: bundle, shaderLibrary: library).run(PhotoExport.Request(smallInput))
        try requireExport(small["height"] as? Int == 2048 && small["width"] as? Int == 1012, "small export long-edge bound failed")
        _ = try decode(small)
        var ambientInput = base; ambientInput["snapshot"] = ["lights": [[String:Any]](), "ambientExposure": 1.2]
        let bright = try await PhotoExport(resourceBundle: bundle, shaderLibrary: library).run(PhotoExport.Request(ambientInput))
        let c = try decode(bright)
        let light: [String:Any] = ["lightId":"point", "space":"imageUV", "kind":"point", "enabled":true,
            "pose":["u":0.5,"v":0.5,"zPreview":0.6,"orientationQuat":[0,0,0,1]],
            "colorMode":"rgb","colorInputRGB":[1,0.5,0.25],"intensityScale":3]
        var litInput = base; litInput["snapshot"] = ["lights":[light],"ambientExposure":0.5]
        let lit = try await PhotoExport(resourceBundle: bundle, shaderLibrary: library).run(PhotoExport.Request(litInput))
        let d = try decode(lit)
        let litAlternate = try await PhotoExport(resourceBundle: bundle, tileEdge: 333, shaderLibrary: library).run(PhotoExport.Request(litInput))
        let litAlternatePixels = try decode(litAlternate)
        let litSeamMax = zip(d, litAlternatePixels).map { abs(Int($0) - Int($1)) }.max() ?? 0
        try requireExport(litSeamMax <= 2, "lit/shadow tile seam mismatch \(litSeamMax)")
        func difference(_ lhs:[UInt8],_ rhs:[UInt8])->Double { Double(zip(lhs,rhs).reduce(0){$0+abs(Int($1.0)-Int($1.1))}) / Double(lhs.count) }
        try requireExport(difference(a,c) > 2, "ambient ignored")
        try requireExport(difference(a,d) > 2, "lighting ignored; source was copied")
        var manyInput = base
        let many = (0..<128).map { index -> [String: Any] in var item = light; item["lightId"] = "light-\(index)"; item["enabled"] = index < 8; return item }
        manyInput["snapshot"] = ["lights":many,"ambientExposure":0.5]
        let manyRequest = try PhotoExport.Request(manyInput)
        try requireExport(manyRequest.lights.count == 128, "disabled archived lights rejected")
        var invalidEnabled = base
        invalidEnabled["snapshot"] = ["lights": (0..<9).map { index -> [String: Any] in
            var item = light; item["lightId"] = "enabled-\(index)"; return item
        }, "ambientExposure": 0.5]
        var invalidArchive = base
        invalidArchive["snapshot"] = ["lights": many + [many[127]], "ambientExposure": 0.5]
        for (label, input) in [("9 enabled", invalidEnabled), ("129 archived", invalidArchive)] {
            var rejected = false
            do { _ = try PhotoExport.Request(input) }
            catch let error as RelightError { rejected = error.code == "INVALID_EXPORT" }
            try requireExport(rejected, "export accepted \(label) lights")
        }
        print("PASS real PhotoExport V2+Metal: PNG/JPG, full original \(h)x\(w), EXIF6/sRGB pixels max=\(orientationMax), small 1012x2048, tile 1024 vs333 max=\(allMax) seam=\(seamMax), ambient delta=\(difference(a,c)), lighting delta=\(difference(a,d)), lit/shadow tile max=\(litSeamMax), 128 archived/8 enabled lights accepted; 129 archived/9 enabled rejected")
    }
    static func decode(_ result: [String:Any]) throws -> [UInt8] {
        guard let path = result["uri"] as? String, let url = URL(string:path), let source = CGImageSourceCreateWithURL(url as CFURL,nil),
              let image = CGImageSourceCreateImageAtIndex(source,0,nil) else { throw ExportCheckFailure(message:"export file cannot be decoded") }
        try requireExport(image.width == result["width"] as? Int && image.height == result["height"] as? Int, "encoded dimensions mismatch")
        let type = CGImageSourceGetType(source) as String?
        try requireExport(type == ((result["format"] as? String == "PNG") ? UTType.png.identifier : UTType.jpeg.identifier), "encoded file type mismatch")
        return rgba(image)
    }
    static func rgba(_ image: CGImage) -> [UInt8] {
        var output = [UInt8](repeating:0,count:image.width*image.height*4)
        output.withUnsafeMutableBytes { bytes in
            let context = CGContext(data:bytes.baseAddress,width:image.width,height:image.height,bitsPerComponent:8,bytesPerRow:image.width*4,
                space:CGColorSpace(name:CGColorSpace.sRGB)!,bitmapInfo:CGImageAlphaInfo.premultipliedLast.rawValue)!
            context.draw(image,in:CGRect(x:0,y:0,width:image.width,height:image.height))
        }
        return output
    }
}
