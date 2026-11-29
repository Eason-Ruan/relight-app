import AVFoundation
import CoreVideo
import Metal
import ImageIO
import XCTest
@testable import RelightCore

final class LiveVideoRecorderTests:XCTestCase {
    func testRenderedTextureProducesJPEG() throws {
        guard let device=MTLCreateSystemDefaultDevice() else { throw XCTSkip("Metal is unavailable") }
        let descriptor=MTLTextureDescriptor.texture2DDescriptor(pixelFormat:.bgra8Unorm,width:64,height:64,mipmapped:false)
        descriptor.storageMode = .shared
        guard let texture=device.makeTexture(descriptor:descriptor) else { XCTFail("Texture unavailable");return }
        let pixels=[UInt8](repeating:150,count:64*64*4)
        texture.replace(region:MTLRegionMake2D(0,0,64,64),mipmapLevel:0,withBytes:pixels,bytesPerRow:64*4)
        let url=try writeLiveJPEG(texture)
        defer { try? FileManager.default.removeItem(at:url) }
        guard let source=CGImageSourceCreateWithURL(url as CFURL,nil),let image=CGImageSourceCreateImageAtIndex(source,0,nil) else {
            XCTFail("JPEG could not be decoded");return
        }
        XCTAssertEqual(image.width,64)
        XCTAssertEqual(image.height,64)
    }

    func testRenderedFramesProducePlayableMP4() async throws {
        guard let device=MTLCreateSystemDefaultDevice() else { throw XCTSkip("Metal is unavailable") }
        var cache:CVMetalTextureCache?
        XCTAssertEqual(CVMetalTextureCacheCreate(kCFAllocatorDefault,nil,device,nil,&cache),kCVReturnSuccess)
        guard let cache else { XCTFail("Texture cache unavailable");return }
        let recorder=try LiveVideoRecorder(width:64,height:64)
        for index in 0..<6 {
            var target:LiveVideoTarget?
            for _ in 0..<100 {
                // The first offer models an odd-sized Retina drawable cropped to 64x64.
                target=recorder.target(width:index == 0 ? 65 : 64,height:index == 0 ? 65 : 64,cache:cache,
                    now:CACurrentMediaTime()+Double(index)*0.04)
                if target != nil { break }
                try await Task.sleep(for:.milliseconds(10))
            }
            guard let target else { XCTFail("Video encoder never accepted frame \(index)");recorder.cancel();return }
            CVPixelBufferLockBaseAddress(target.buffer,[])
            if let bytes=CVPixelBufferGetBaseAddress(target.buffer) {
                memset(bytes,Int32(30+index*20),CVPixelBufferGetBytesPerRow(target.buffer)*64)
            }
            CVPixelBufferUnlockBaseAddress(target.buffer,[])
            recorder.append(target)
        }
        let url=try await recorder.finish()
        defer { try? FileManager.default.removeItem(at:url) }
        let movie=AVURLAsset(url:url)
        let tracks=try await movie.loadTracks(withMediaType:.video)
        let duration=try await movie.load(.duration)
        XCTAssertEqual(tracks.count,1)
        XCTAssertGreaterThan(CMTimeGetSeconds(duration),0)
        XCTAssertGreaterThan(try Data(contentsOf:url).count,1_000)
    }
}
