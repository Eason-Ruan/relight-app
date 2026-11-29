import AVFoundation
import CoreGraphics
import CoreVideo
import ImageIO
import Metal
import UniformTypeIdentifiers

struct CapturedLivePhoto: Sendable {
    let url: URL
    let effectApplied: Bool
}

/// The drawable is copied on the GPU. Encoding only starts after that command completes.
func writeLiveJPEG(_ texture: MTLTexture) throws -> URL {
    let width = texture.width, height = texture.height, rowBytes = width * 4
    let bitmap = CGBitmapInfo.byteOrder32Little.rawValue | CGImageAlphaInfo.noneSkipFirst.rawValue
    guard let color = CGColorSpace(name: CGColorSpace.sRGB),
          let context = CGContext(data: nil, width: width, height: height, bitsPerComponent: 8,
                                  bytesPerRow: rowBytes, space: color, bitmapInfo: bitmap),
          let bytes = context.data else {
        throw RelightError(code:"LIVE_PHOTO_ENCODE_FAILED",message:"无法生成相机照片，请重试。")
    }
    texture.getBytes(bytes, bytesPerRow: rowBytes, from: MTLRegionMake2D(0, 0, width, height), mipmapLevel: 0)
    guard let image = context.makeImage() else {
        throw RelightError(code:"LIVE_PHOTO_ENCODE_FAILED",message:"无法生成相机照片，请重试。")
    }
    let url = FileManager.default.temporaryDirectory.appendingPathComponent("lightstudio-live-\(UUID().uuidString).jpg")
    guard let destination = CGImageDestinationCreateWithURL(url as CFURL, UTType.jpeg.identifier as CFString, 1, nil) else {
        throw RelightError(code:"LIVE_PHOTO_ENCODE_FAILED",message:"无法创建照片文件，请检查存储空间。")
    }
    CGImageDestinationAddImage(destination, image, [kCGImageDestinationLossyCompressionQuality:0.94] as CFDictionary)
    guard CGImageDestinationFinalize(destination) else {
        try? FileManager.default.removeItem(at:url)
        throw RelightError(code:"LIVE_PHOTO_ENCODE_FAILED",message:"照片保存失败，请检查存储空间。")
    }
    return url
}

struct LiveVideoTarget: @unchecked Sendable {
    let buffer: CVPixelBuffer
    let wrapper: CVMetalTexture
    let texture: MTLTexture
    let time: TimeInterval
}

/// A bounded, silent video writer. The camera's final Metal pixels are copied into
/// encoder-owned buffers, so no React Native view or lamp-control overlay is recorded.
final class LiveVideoRecorder: @unchecked Sendable {
    let url: URL
    let width: Int
    let height: Int
    private let writer: AVAssetWriter
    private let input: AVAssetWriterInput
    private let adaptor: AVAssetWriterInputPixelBufferAdaptor
    private let serial = DispatchQueue(label:"lightstudio.live-video-writer")
    private let lock = NSLock()
    private var inFlight = 0
    private var lastOffered: TimeInterval = -.infinity
    private var lastAppended = CMTime.invalid
    private var frameCount = 0
    private var failed: Error?
    private let startedAt = CACurrentMediaTime()

    init(width: Int, height: Int) throws {
        guard width > 0, height > 0, width % 2 == 0, height % 2 == 0 else {
            throw RelightError(code:"LIVE_VIDEO_SIZE",message:"相机画面尺寸暂不支持录像。")
        }
        self.width=width; self.height=height
        url=FileManager.default.temporaryDirectory.appendingPathComponent("lightstudio-live-\(UUID().uuidString).mp4")
        writer=try AVAssetWriter(outputURL:url,fileType:.mp4)
        input=AVAssetWriterInput(mediaType:.video,outputSettings:[
            AVVideoCodecKey:AVVideoCodecType.h264,
            AVVideoWidthKey:width, AVVideoHeightKey:height,
            AVVideoCompressionPropertiesKey:[AVVideoAverageBitRateKey:4_000_000,AVVideoExpectedSourceFrameRateKey:30]
        ])
        input.expectsMediaDataInRealTime=true
        adaptor=AVAssetWriterInputPixelBufferAdaptor(assetWriterInput:input,sourcePixelBufferAttributes:[
            kCVPixelBufferPixelFormatTypeKey as String:kCVPixelFormatType_32BGRA,
            kCVPixelBufferWidthKey as String:width, kCVPixelBufferHeightKey as String:height,
            kCVPixelBufferMetalCompatibilityKey as String:true,
            kCVPixelBufferIOSurfacePropertiesKey as String:[:]
        ])
        guard writer.canAdd(input) else { throw RelightError(code:"LIVE_VIDEO_ENCODER",message:"无法启动视频编码器。") }
        writer.add(input)
        guard writer.startWriting() else { throw writer.error ?? RelightError(code:"LIVE_VIDEO_ENCODER",message:"录像启动失败。") }
        writer.startSession(atSourceTime:.zero)
    }

    func target(width: Int, height: Int, cache: CVMetalTextureCache, now: TimeInterval) -> LiveVideoTarget? {
        // At most one outer pixel is cropped when the drawable size is odd.
        guard width >= self.width, width - self.width <= 1,
              height >= self.height, height - self.height <= 1 else { return nil }
        lock.lock()
        guard inFlight < 3, now-lastOffered >= 1.0/30.0, input.isReadyForMoreMediaData,
              let pool=adaptor.pixelBufferPool else { lock.unlock(); return nil }
        var output: CVPixelBuffer?
        let status=CVPixelBufferPoolCreatePixelBuffer(kCFAllocatorDefault,pool,&output)
        guard status == kCVReturnSuccess, let output else { lock.unlock(); return nil }
        var wrapper: CVMetalTexture?
        let textureStatus=CVMetalTextureCacheCreateTextureFromImage(kCFAllocatorDefault,cache,output,nil,
            .bgra8Unorm,self.width,self.height,0,&wrapper)
        guard textureStatus == kCVReturnSuccess, let wrapper, let texture=CVMetalTextureGetTexture(wrapper) else {
            lock.unlock(); return nil
        }
        inFlight += 1; lastOffered=now
        lock.unlock()
        return LiveVideoTarget(buffer:output,wrapper:wrapper,texture:texture,time:now-startedAt)
    }

    func discard(_ target:LiveVideoTarget) {
        withExtendedLifetime(target) { lock.lock(); inFlight -= 1; lock.unlock() }
    }

    func append(_ target:LiveVideoTarget) {
        serial.async { [self,target] in
            defer { discard(target) }
            guard writer.status == .writing, input.isReadyForMoreMediaData else { return }
            let time=CMTime(seconds:max(0,target.time),preferredTimescale:600)
            guard !lastAppended.isValid || time > lastAppended else { return }
            guard adaptor.append(target.buffer,withPresentationTime:time) else {
                failed=writer.error ?? RelightError(code:"LIVE_VIDEO_WRITE_FAILED",message:"视频写入失败，请重试。")
                return
            }
            frameCount += 1; lastAppended=time
        }
    }

    func finish() async throws -> URL {
        try await withCheckedThrowingContinuation { continuation in
            serial.async { [self] in finishWhenDrained(continuation) }
        }
    }

    private func finishWhenDrained(_ continuation:CheckedContinuation<URL,Error>) {
        lock.lock(); let pending=inFlight; lock.unlock()
        if pending > 0 {
            serial.asyncAfter(deadline:.now()+0.01) { [self] in finishWhenDrained(continuation) }
            return
        }
        guard frameCount > 0, failed == nil else {
            writer.cancelWriting(); try? FileManager.default.removeItem(at:url)
            continuation.resume(throwing:failed ?? RelightError(code:"LIVE_VIDEO_EMPTY",message:"没有录到画面，请重新录像。")); return
        }
        input.markAsFinished()
        writer.finishWriting { [self] in
            if writer.status == .completed { continuation.resume(returning:url) }
            else { try? FileManager.default.removeItem(at:url); continuation.resume(throwing:writer.error ?? RelightError(code:"LIVE_VIDEO_WRITE_FAILED",message:"视频保存失败。")) }
        }
    }

    func cancel() {
        serial.async { [self] in writer.cancelWriting(); try? FileManager.default.removeItem(at:url) }
    }
}
