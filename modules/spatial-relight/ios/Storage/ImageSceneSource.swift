import Foundation
import CoreVideo
import CoreGraphics
import CryptoKit
import ImageIO

/// Decode once from an explicitly supplied local source; normalize EXIF orientation and
/// color space before inference. Long-edge downsampling bounds decoded image memory.
struct ImageSceneSource: @unchecked Sendable {
    let image: CVPixelBuffer
    let identity: String
    static func resolveAssetURI(_ assetId:String,explicitURI:String?=nil,documentsRoot:URL?=nil) throws -> String {
        let forbidden=CharacterSet(charactersIn:"\\/?#:").union(.whitespacesAndNewlines).union(.controlCharacters)
        guard !assetId.isEmpty,assetId.count<=256,assetId.rangeOfCharacter(from:forbidden)==nil else {
            throw RelightError(code:"INVALID_SOURCE",message:"sourceAssetId must be a valid local asset identifier.")
        }
        if let explicitURI {
            guard !explicitURI.isEmpty else {throw RelightError(code:"INVALID_SOURCE",message:"sourceUri must not be empty.")}
            return explicitURI
        }
        guard let documents=documentsRoot ?? FileManager.default.urls(for:.documentDirectory,in:.userDomainMask).first else {
            throw RelightError(code:"SOURCE_UNAVAILABLE",message:"The local asset directory is unavailable.")
        }
        let root=documents.appendingPathComponent("RelightAssets",isDirectory:true).resolvingSymlinksInPath().standardizedFileURL
        let file=root.appendingPathComponent(assetId+".bin").resolvingSymlinksInPath().standardizedFileURL
        guard file.deletingLastPathComponent()==root else {
            throw RelightError(code:"INVALID_SOURCE",message:"The local asset must remain inside its asset directory.")
        }
        return file.absoluteString
    }
    static func load(_ uri: String) throws -> ImageSceneSource {
        do {return try decode(uri)}
        catch let error as RelightError {throw error}
        catch {throw RelightError(code:"SOURCE_UNAVAILABLE",message:"The source image is unavailable: \(error.localizedDescription)")}
    }
    private static func decode(_ uri: String) throws -> ImageSceneSource {
        guard let url=URL(string:uri),url.isFileURL else {
            throw RelightError(code:"INVALID_SOURCE",message:"Image scenes require a local file sourceUri.")
        }
        let canonical=url.resolvingSymlinksInPath().standardizedFileURL
        let before=try FileManager.default.attributesOfItem(atPath:canonical.path)
        let handle=try FileHandle(forReadingFrom:canonical)
        defer{try? handle.close()}
        var hash=SHA256()
        while let data=try handle.read(upToCount:1024*1024),!data.isEmpty {hash.update(data:data)}
        let digest=hash.finalize().map{String(format:"%02x",$0)}.joined()
        guard let source=CGImageSourceCreateWithURL(canonical as CFURL,nil),
              let image=CGImageSourceCreateThumbnailAtIndex(source,0,[
                kCGImageSourceCreateThumbnailFromImageAlways:true,
                kCGImageSourceCreateThumbnailWithTransform:true,
                kCGImageSourceThumbnailMaxPixelSize:2048,
                kCGImageSourceShouldCacheImmediately:true] as CFDictionary) else {
            throw RelightError(code:"SOURCE_UNAVAILABLE",message:"The source image is missing or could not be decoded.")
        }
        let width=image.width,height=image.height
        guard width>=3,height>=3 else { throw RelightError(code:"INVALID_SOURCE",message:"The image must contain at least three pixels in each dimension.") }
        var output:CVPixelBuffer?
        guard CVPixelBufferCreate(kCFAllocatorDefault,width,height,kCVPixelFormatType_32BGRA,[
            kCVPixelBufferMetalCompatibilityKey:true,kCVPixelBufferIOSurfacePropertiesKey:[:] as [String:Any]] as CFDictionary,&output)==kCVReturnSuccess,
            let output, CVPixelBufferLockBaseAddress(output,[]) == kCVReturnSuccess else {
            throw RelightError(code:"SOURCE_UNAVAILABLE",message:"Could not allocate image pixels.")
        }
        defer {CVPixelBufferUnlockBaseAddress(output,[])}
        guard let context=CGContext(data:CVPixelBufferGetBaseAddress(output),width:width,height:height,bitsPerComponent:8,
            bytesPerRow:CVPixelBufferGetBytesPerRow(output),space:CGColorSpace(name:CGColorSpace.sRGB)!,
            bitmapInfo:CGImageAlphaInfo.premultipliedFirst.rawValue|CGBitmapInfo.byteOrder32Little.rawValue) else {
            throw RelightError(code:"SOURCE_UNAVAILABLE",message:"Could not decode image pixels.")
        }
        context.setFillColor(CGColor(gray: 0, alpha: 1));context.fill(CGRect(x:0,y:0,width:width,height:height))
        context.draw(image,in:CGRect(x:0,y:0,width:width,height:height))
        CVBufferSetAttachment(output,kCVImageBufferColorPrimariesKey,kCVImageBufferColorPrimaries_ITU_R_709_2,.shouldPropagate)
        CVBufferSetAttachment(output,kCVImageBufferTransferFunctionKey,kCVImageBufferTransferFunction_sRGB,.shouldPropagate)
        let after=try FileManager.default.attributesOfItem(atPath:canonical.path)
        func marker(_ attributes:[FileAttributeKey:Any])->String {
            let fields:[FileAttributeKey]=[.systemNumber,.systemFileNumber,.size]
            let numbers=fields.map{(attributes[$0] as? NSNumber)?.stringValue ?? "missing"}
            let modified=(attributes[.modificationDate] as? Date)?.timeIntervalSince1970.bitPattern ?? 0
            return numbers.joined(separator:"|")+"|"+String(modified)
        }
        guard marker(before)==marker(after) else {
            throw RelightError(code:"SOURCE_CHANGED",message:"The image changed while being decoded. Open it again.")
        }
        let fileIdentity=canonical.absoluteString+"|"+marker(after)+"|"+digest
        return ImageSceneSource(image:output,identity:fileIdentity)
    }
}
