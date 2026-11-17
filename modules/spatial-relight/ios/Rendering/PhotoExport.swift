import Foundation
import CoreImage
import CoreVideo
import ImageIO
import Metal
import CryptoKit
import UniformTypeIdentifiers
import simd

/// This job has no reference to the preview, a view, or a mutable session.
/// The caller supplies a resolved saved revision and its persistent original.
final class PhotoExport: @unchecked Sendable {
    struct Request {
        let sourceAssetId, sourceURI, revisionID, format, quality: String
        let lights: [LightDraft]
        let ambient: Float
        init(_ value: [String: Any]) throws {
            guard let asset = value["sourceAssetId"] as? String, !asset.isEmpty,
                  let uri = value["sourceUri"] as? String, let url = URL(string: uri), url.isFileURL,
                  let revision = value["revisionId"] as? String, !revision.isEmpty,
                  let format = value["format"] as? String, ["JPG", "PNG"].contains(format),
                  let quality = value["quality"] as? String, ["original", "small"].contains(quality),
                  let snapshot = value["snapshot"] as? [String: Any],
                  let values = snapshot["lights"] as? [[String: Any]], values.count <= 128 else {
                throw RelightError(code: "INVALID_EXPORT", message: "Export requires an original, saved revision and JPG/PNG settings.")
            }
            let ambient = try SceneAppearance.parseAmbient(snapshot["ambientExposure"]) ?? 0.5
            let drafts = try JSONDecoder().decode([LightDraft].self, from: JSONSerialization.data(withJSONObject: values))
            guard drafts.filter({ $0.enabled }).count <= 8 else {
                throw RelightError(code: "INVALID_EXPORT", message: "Enable at most eight lights before exporting.")
            }
            for light in drafts {
                try light.validate()
                guard light.space == "imageUV" else { throw RelightError(code: "INVALID_EXPORT", message: "Photo export requires image-space lights.") }
            }
            sourceAssetId = asset; sourceURI = uri; revisionID = revision; self.format = format; self.quality = quality
            lights = drafts; self.ambient = Float(ambient)
        }
    }
    private let resourceBundle: Bundle
    private let device: MTLDevice
    private let renderer: ReconstructMetal
    private let preprocessor: PhotoExportPreprocessor
    private let tileEdge: Int
    init(resourceBundle: Bundle, tileEdge: Int = PhotoExportGeometry.tileEdge, shaderLibrary: MTLLibrary? = nil) throws {
        guard let device = MTLCreateSystemDefaultDevice() else { throw ReconstructMetal.Failure.unavailable }
        self.resourceBundle = resourceBundle; self.device = device
        self.tileEdge = min(PhotoExportGeometry.tileEdge, max(1, tileEdge))
        renderer = try ReconstructMetal(device: device, resourceBundle: resourceBundle, shaderLibrary: shaderLibrary)
        preprocessor = try PhotoExportPreprocessor(device: device, resourceBundle: resourceBundle, shaderLibrary: shaderLibrary)
    }

    func run(_ request: Request) async throws -> [String: Any] {
        let source = try ImageSceneSource.load(request.sourceURI)
        guard let url = URL(string: request.sourceURI),
              let original = CIImage(contentsOf: url, options: [.applyOrientationProperty: true]),
              original.extent.width.isFinite, original.extent.height.isFinite else {
            throw RelightError(code: "SOURCE_UNAVAILABLE", message: "The original image could not be opened.")
        }
        let width = Int(original.extent.width.rounded()), height = Int(original.extent.height.rounded())
        // Explicitly reject impossible disk/codec sizes instead of crashing allocations.
        guard width >= 3, height >= 3, width <= 100_000, height <= 100_000,
              Int64(width) * Int64(height) <= 1_000_000_000 else {
            throw RelightError(code: "INVALID_EXPORT", message: "This image is too large to export.")
        }
        let sourceVersion = try Self.sourceVersion(url)
        let size = PhotoExportGeometry.outputSize(width: width, height: height, small: request.quality == "small")
        let geometry = FrameGeometry(id: 1, timestamp: ProcessInfo.processInfo.systemUptime, epoch: 1,
            imageWidth: CVPixelBufferGetWidth(source.image), imageHeight: CVPixelBufferGetHeight(source.image),
            intrinsics: matrix_identity_float3x3, cameraToWorld: matrix_identity_float4x4)
        var frame = FramePacket(geometry: geometry, image: source.image, displayTransform: .identity,
            projection: matrix_identity_float4x4, trackingNormal: true, calibration: nil)
        frame.imageMode = true
        if let root = resourceBundle.resourceURL {
            for directory in [root, root.appendingPathComponent("Models")] {
                let manifest = directory.appendingPathComponent("DepthAnythingV2SmallF16.manifest.json")
                if let bytes = try? Data(contentsOf: manifest) {
                    let fingerprint = SHA256.hash(data: bytes).map { String(format: "%02x", $0) }.joined()
                    let digest = source.identity.split(separator: "|").last.map(String.init) ?? source.identity
                    frame.reconstructImageKey = digest + "|" + fingerprint + "|reconstruct-v2-surface-v1"
                    break
                }
            }
        }
        let once = PhotoExportCompletion()
        let inference = ReconstructV2(preprocessor: preprocessor, resourceBundle: resourceBundle,
            renderer: renderer, device: device, onStatus: { _ in }, onFailure: { once.finish($0) })
        inference.reset(generation: 1)
        do {
            try await withCheckedThrowingContinuation { (continuation: CheckedContinuation<Void, Error>) in
                once.register(continuation)
                inference.onPrediction = { _, _ in once.finish(nil) }
                inference.submit(frame, generation: 1)
            }
            inference.close(); await inference.drain()
            var state = RenderState()
            state.frame = frame; state.epoch = 1; state.imageMode = true; state.mode = .relight
            state.productPreview = true; state.showBulbs = false; state.ambientExposure = request.ambient
            state.lights = request.lights.map { draft in
                var light = LightState(basePosition: .zero)
                light.lightId = draft.lightId; light.space = "imageUV"; light.kind = draft.kind; light.enabled = draft.enabled
                light.u = draft.pose.u!; light.v = draft.pose.v!; light.zPreview = draft.pose.zPreview!
                light.orientationQuat = draft.pose.orientationQuat; light.areaWidth = draft.areaWidth; light.areaHeight = draft.areaHeight
                light.softness = draft.softness; light.coneAngleDeg = draft.coneAngleDeg; light.intensity = draft.intensityScale
                let rgb = draft.linearRGB; light.color = SIMD3(rgb[0], rgb[1], rgb[2])
                return light
            }
            return try await encode(original: original, size: size, state: state, request: request, sourceVersion: sourceVersion)
        } catch {
            inference.close(); await inference.drain(); throw error
        }
    }

    private func encode(original: CIImage, size: SIMD2<Int>, state: RenderState, request: Request, sourceVersion: String) async throws -> [String: Any] {
        let manager = FileManager.default
        let directory = manager.temporaryDirectory.appendingPathComponent("LightStudioExports", isDirectory: true)
        try manager.createDirectory(at: directory, withIntermediateDirectories: true)
        let token = UUID().uuidString
        let raw = directory.appendingPathComponent(token + ".bgra")
        let output = directory.appendingPathComponent("LightStudio-" + token + (request.format == "PNG" ? ".png" : ".jpg"))
        guard manager.createFile(atPath: raw.path, contents: nil) else { throw CocoaError(.fileWriteUnknown) }
        let writer = try FileHandle(forWritingTo: raw)
        var succeeded = false
        defer { try? writer.close(); try? manager.removeItem(at: raw); if !succeeded { try? manager.removeItem(at: output) } }
        try writer.truncate(atOffset: UInt64(size.x) * UInt64(size.y) * 4)
        // CPU decoding keeps original-size color out of Metal. Core Image remains
        // lazy; only a color tile plus gutters is uploaded to the rendering device.
        let context = CIContext(options: [.useSoftwareRenderer: true, .cacheIntermediates: false])
        let sRGB = CGColorSpace(name: CGColorSpace.sRGB)!
        let normalized = original.transformed(by: CGAffineTransform(translationX: -original.extent.minX, y: -original.extent.minY))
        let scaled = normalized.transformed(by: CGAffineTransform(scaleX: CGFloat(size.x) / original.extent.width,
                                                                  y: CGFloat(size.y) / original.extent.height))
        for tile in PhotoExportGeometry.tiles(size: size, edge: tileEdge) {
            try Task.checkCancellation()
            let rect = PhotoExportGeometry.colorRect(tile: tile, size: size)
            let pixels: CVPixelBuffer = try autoreleasepool {
                // CI's bottom-up crop rectangle becomes a normal top-row-first CGImage.
                let crop = CGRect(x: rect.minX, y: CGFloat(size.y) - rect.maxY, width: rect.width, height: rect.height)
                guard let image = context.createCGImage(scaled, from: crop, format: .BGRA8, colorSpace: sRGB) else {
                    throw RelightError(code: "EXPORT_DECODE_FAILED", message: "Could not decode an original-image tile.")
                }
                return try Self.buffer(image)
            }
            let cameraRect = SIMD4(Float(rect.minX) / Float(size.x), Float(rect.minY) / Float(size.y),
                                   Float(rect.width) / Float(size.x), Float(rect.height) / Float(size.y))
            let bytes = try await renderer.renderPhotoTile(state: state, outputSize: size, tile: tile,
                                                          colorImage: pixels, cameraRect: cameraRect)
            for row in 0..<Int(tile.height) {
                let offset = ((Int(tile.minY) + row) * size.x + Int(tile.minX)) * 4
                try writer.seek(toOffset: UInt64(offset))
                let start = row * Int(tile.width) * 4
                try writer.write(contentsOf: bytes.subdata(in: start..<(start + Int(tile.width) * 4)))
            }
            context.clearCaches()
        }
        guard let sourceURL = URL(string: request.sourceURI), try Self.sourceVersion(sourceURL) == sourceVersion else {
            throw RelightError(code: "SOURCE_CHANGED", message: "The original changed during export. Open the project again.")
        }
        try writer.synchronize(); try writer.close()
        let mapped = try Data(contentsOf: raw, options: .alwaysMapped)
        guard let provider = CGDataProvider(data: mapped as CFData),
              let image = CGImage(width: size.x, height: size.y, bitsPerComponent: 8, bitsPerPixel: 32,
                bytesPerRow: size.x * 4, space: sRGB,
                bitmapInfo: CGBitmapInfo(rawValue: CGImageAlphaInfo.premultipliedFirst.rawValue | CGBitmapInfo.byteOrder32Little.rawValue),
                provider: provider, decode: nil, shouldInterpolate: false, intent: .defaultIntent),
              let destination = CGImageDestinationCreateWithURL(output as CFURL,
                (request.format == "PNG" ? UTType.png.identifier : UTType.jpeg.identifier) as CFString, 1, nil) else {
            throw RelightError(code: "EXPORT_ENCODE_FAILED", message: "Could not create the export file.")
        }
        CGImageDestinationAddImage(destination, image, [kCGImageDestinationLossyCompressionQuality: 0.95,
            kCGImagePropertyOrientation: 1, kCGImagePropertyProfileName: "sRGB IEC61966-2.1"] as CFDictionary)
        guard CGImageDestinationFinalize(destination) else { throw RelightError(code: "EXPORT_ENCODE_FAILED", message: "Could not finish the export file. Check free storage and retry.") }
        succeeded = true
        return ["uri": output.absoluteString, "width": size.x, "height": size.y, "format": request.format,
                "revisionId": request.revisionID, "sourceAssetId": request.sourceAssetId]
    }

    private static func sourceVersion(_ url: URL) throws -> String {
        let values = try FileManager.default.attributesOfItem(atPath: url.path)
        return [String(describing: values[.systemFileNumber]), String(describing: values[.size]),
                String(describing: values[.modificationDate])].joined(separator: "|")
    }

    private static func buffer(_ image: CGImage) throws -> CVPixelBuffer {
        var buffer: CVPixelBuffer?
        guard CVPixelBufferCreate(kCFAllocatorDefault, image.width, image.height, kCVPixelFormatType_32BGRA,
            [kCVPixelBufferMetalCompatibilityKey: true, kCVPixelBufferIOSurfacePropertiesKey: [:]] as CFDictionary, &buffer) == kCVReturnSuccess,
              let buffer else { throw ReconstructMetal.Failure.unavailable }
        CVPixelBufferLockBaseAddress(buffer, []); defer { CVPixelBufferUnlockBaseAddress(buffer, []) }
        guard let context = CGContext(data: CVPixelBufferGetBaseAddress(buffer), width: image.width, height: image.height,
            bitsPerComponent: 8, bytesPerRow: CVPixelBufferGetBytesPerRow(buffer), space: CGColorSpace(name: CGColorSpace.sRGB)!,
            bitmapInfo: CGImageAlphaInfo.premultipliedFirst.rawValue | CGBitmapInfo.byteOrder32Little.rawValue) else { throw ReconstructMetal.Failure.unavailable }
        context.setFillColor(CGColor(gray: 0, alpha: 1)); context.fill(CGRect(x: 0, y: 0, width: image.width, height: image.height))
        context.draw(image, in: CGRect(x: 0, y: 0, width: image.width, height: image.height))
        return buffer
    }
}

private final class PhotoExportCompletion: @unchecked Sendable {
    private let lock = NSLock()
    private var continuation: CheckedContinuation<Void, Error>?
    func register(_ continuation: CheckedContinuation<Void, Error>) {
        lock.lock(); self.continuation = continuation; lock.unlock()
    }
    func finish(_ error: Error?) {
        lock.lock(); let continuation = self.continuation; self.continuation = nil; lock.unlock()
        if let error { continuation?.resume(throwing: error) } else { continuation?.resume() }
    }
}

/// Same production prepare kernel and full-frame letterbox mapping as preview.
/// Kept independent from MTKView and RelightRenderer's display lifecycle.
private final class PhotoExportPreprocessor: CameraPreprocessing, @unchecked Sendable {
    private let device: MTLDevice
    private let queue: MTLCommandQueue
    private let pipeline: MTLComputePipelineState
    private let cache: CVMetalTextureCache
    private struct Color {
        var red = SIMD4<Float>.zero, green = SIMD4<Float>.zero, blue = SIMD4<Float>.zero
        var sourceToSRGB = matrix_identity_float3x3
        var transfer = SIMD4<Float>(0, 0, 0, 1)
    }
    private struct Uniforms {
        var modelToImage: simd_float3x3
        var imageSize: SIMD2<Float>
        var padding: SIMD2<Float> = .zero
        var contentRect: SIMD4<Float>
        var color = Color()
    }
    init(device: MTLDevice, resourceBundle: Bundle, shaderLibrary: MTLLibrary?) throws {
        self.device = device
        guard let queue = device.makeCommandQueue() else { throw ReconstructMetal.Failure.unavailable }
        self.queue = queue
        let library = try shaderLibrary ?? device.makeLibrary(URL: RelightResources.shaderLibraryURL(in: resourceBundle))
        guard let function = library.makeFunction(name: "relightPrepareCamera") else { throw ReconstructMetal.Failure.unavailable }
        pipeline = try device.makeComputePipelineState(function: function)
        var cache: CVMetalTextureCache?
        guard CVMetalTextureCacheCreate(kCFAllocatorDefault, nil, device, nil, &cache) == kCVReturnSuccess, let cache else { throw ReconstructMetal.Failure.unavailable }
        self.cache = cache
    }
    func prepareInput(_ frame: FramePacket, modelSize: SIMD2<Int>, completion: @escaping (Result<PreparedCameraInput, Error>) -> Void) {
        do {
            guard let mapping = CameraModelMapping.make(imageSize: SIMD2(frame.geometry.imageWidth, frame.geometry.imageHeight),
                modelSize: modelSize, imageToDisplay: matrix_identity_float3x3) else { throw ReconstructMetal.Failure.unavailable }
            var buffer: CVPixelBuffer?
            guard CVPixelBufferCreate(kCFAllocatorDefault, modelSize.x, modelSize.y, kCVPixelFormatType_32BGRA,
                [kCVPixelBufferMetalCompatibilityKey: true, kCVPixelBufferIOSurfacePropertiesKey: [:]] as CFDictionary, &buffer) == kCVReturnSuccess,
                  let buffer else { throw ReconstructMetal.Failure.unavailable }
            let source = try texture(frame.image), output = try texture(buffer)
            var uniforms = Uniforms(modelToImage: mapping.modelToImage,
                imageSize: SIMD2(Float(frame.geometry.imageWidth), Float(frame.geometry.imageHeight)), contentRect: mapping.contentRect)
            guard let command = queue.makeCommandBuffer(), let encoder = command.makeComputeCommandEncoder() else { throw ReconstructMetal.Failure.unavailable }
            encoder.setComputePipelineState(pipeline)
            encoder.setBytes(&uniforms, length: MemoryLayout<Uniforms>.stride, index: 0)
            encoder.setTexture(source.0, index: 0); encoder.setTexture(source.0, index: 1); encoder.setTexture(output.0, index: 2)
            encoder.dispatchThreads(MTLSize(width: modelSize.x, height: modelSize.y, depth: 1), threadsPerThreadgroup: MTLSize(width: 8, height: 8, depth: 1))
            encoder.endEncoding()
            command.addCompletedHandler { [source, output, buffer, frame] completed in
                withExtendedLifetime((source, output, frame)) {
                    if completed.status == .completed {
                        completion(.success(PreparedCameraInput(image: buffer, modelToImage: mapping.modelToImage,
                            validModelRect: mapping.validPixelRect(modelSize: modelSize))))
                    } else { completion(.failure(completed.error ?? ReconstructMetal.Failure.commandFailed)) }
                }
            }
            command.commit()
        } catch { completion(.failure(error)) }
    }
    private func texture(_ buffer: CVPixelBuffer) throws -> (MTLTexture, CVMetalTexture) {
        var wrapper: CVMetalTexture?
        guard CVMetalTextureCacheCreateTextureFromImage(kCFAllocatorDefault, cache, buffer, nil, .bgra8Unorm,
            CVPixelBufferGetWidth(buffer), CVPixelBufferGetHeight(buffer), 0, &wrapper) == kCVReturnSuccess,
              let wrapper, let texture = CVMetalTextureGetTexture(wrapper) else { throw ReconstructMetal.Failure.unavailable }
        return (texture, wrapper)
    }
}
