import Foundation
import CoreVideo
import CoreGraphics
import CryptoKit
import simd

enum ReconstructReplayError: LocalizedError {
    case invalid(String)
    var errorDescription: String? { if case .invalid(let text) = self { return text }; return nil }
}

/// Immutable, preloaded NV12 images. Playback changes only small FrameGeometry
/// values; loading/capture copies happen before the measured sweep starts.
final class ReconstructReplaySequence: @unchecked Sendable {
    struct Manifest: Codable {
        var schema = 1
        let kind: String
        let targetFPS: Double
        let frames: [Record]
    }
    struct Patch: Codable {
        let id: UUID
        let center, normal, tangent, bitangent: [Float]
        let halfExtent: Float
        init(_ patch: CalibrationPatch) {
            id = patch.anchorID; center = Self.array(patch.center); normal = Self.array(patch.normal)
            tangent = Self.array(patch.tangent); bitangent = Self.array(patch.bitangent); halfExtent = patch.halfExtent
        }
        var value: CalibrationPatch {
            CalibrationPatch(anchorID: id, center: Self.vector(center), normal: Self.vector(normal),
                             tangent: Self.vector(tangent), bitangent: Self.vector(bitangent), halfExtent: halfExtent)
        }
        private static func array(_ p: SIMD3<Float>) -> [Float] { [p.x, p.y, p.z] }
        private static func vector(_ p: [Float]) -> SIMD3<Float> { SIMD3(p[0], p[1], p[2]) }
    }
    struct Record: Codable {
        let file: String
        let width, height: Int
        let pixelFormat: UInt32
        let sourceTimestamp: Double
        let intrinsics, cameraToWorld, projection: [Float]
        let displayTransform: [Double]
        let colorAttachments: [String: String]
        let calibration: Patch?
        let candidates: [Patch]
    }
    struct Image {
        let image: CVPixelBuffer
        let record: Record
    }
    let manifest: Manifest
    let sha256: String
    private let images: [Image]
    var frameCount: Int { images.count }
    var targetFPS: Double { manifest.targetFPS }
    var summary: [String: Any] {
        ["kind": manifest.kind, "sha256": sha256, "frameCount": frameCount,
         "targetFPS": targetFPS, "width": images[0].record.width, "height": images[0].record.height,
         "pixelFormat": "NV12", "preloadedImmutableBuffers": true,
         "playbackCPUImageCopies": 0, "posesAndColorsIdenticalForEveryVariant": true]
    }
    private init(manifest: Manifest, images: [Image], sha256: String) {
        self.manifest = manifest; self.images = images; self.sha256 = sha256
    }

    static func load(directory: URL) throws -> ReconstructReplaySequence {
        let data = try Data(contentsOf: directory.appendingPathComponent("replay.json"))
        let manifest = try JSONDecoder().decode(Manifest.self, from: data)
        guard manifest.schema == 1, manifest.targetFPS > 0, !manifest.frames.isEmpty, manifest.frames.count <= 120 else {
            throw ReconstructReplayError.invalid("Invalid replay manifest.")
        }
        var images: [Image] = [], hash = SHA256(), totalBytes = 0
        hash.update(data: try canonical(manifest))
        for record in manifest.frames {
            guard URL(fileURLWithPath: record.file).lastPathComponent == record.file,
                  record.width > 0, record.height > 0, record.width <= 4096, record.height <= 4096,
                  record.width % 2 == 0, record.height % 2 == 0,
                  record.intrinsics.count == 9, record.cameraToWorld.count == 16, record.projection.count == 16,
                  record.displayTransform.count == 6,
                  record.candidates.allSatisfy(validPatch), record.calibration.map(validPatch) ?? true else {
                throw ReconstructReplayError.invalid("Invalid replay frame metadata.")
            }
            let expectedBytes = record.width * record.height * 3 / 2
            totalBytes += expectedBytes
            guard totalBytes <= 64 * 1024 * 1024 else { throw ReconstructReplayError.invalid("Replay exceeds the 64 MB preloaded fixture limit.") }
            let bytes = try Data(contentsOf: directory.appendingPathComponent(record.file), options: .mappedIfSafe)
            guard bytes.count == expectedBytes else {
                throw ReconstructReplayError.invalid("Truncated NV12 replay frame.")
            }
            hash.update(data: bytes)
            let image = try makeImage(width: record.width, height: record.height, format: record.pixelFormat)
            try write(bytes, to: image)
            for (key, value) in record.colorAttachments {
                CVBufferSetAttachment(image, key as CFString, value as CFString, .shouldPropagate)
            }
            images.append(Image(image: image, record: record))
        }
        return ReconstructReplaySequence(manifest: manifest, images: images, sha256: digest(hash.finalize()))
    }

    /// Eight 640×480 moving NV12 test images, with deterministic sensor poses and
    /// a front-facing calibration patch. This is labelled synthetic in the report.
    static func deterministic(viewport: CGSize = CGSize(width: 390, height: 844)) throws -> ReconstructReplaySequence {
        let width = 640, height = 480, count = 8
        let patch = CalibrationPatch(anchorID: UUID(uuidString: "BEE00000-0000-4000-8000-000000000001")!,
                                     center: SIMD3(0, 0, -1.5), normal: SIMD3(0, 0, 1),
                                     tangent: SIMD3(1, 0, 0), bitangent: SIMD3(0, 1, 0), halfExtent: 0.65)
        let aspect = Float(width) / Float(height), displayed = Float(viewport.width / max(viewport.height, 1))
        let sx = max(1, aspect / displayed), sy = max(1, displayed / aspect)
        let transform = CGAffineTransform(a: CGFloat(sx), b: 0, c: 0, d: CGFloat(sy), tx: CGFloat((1 - sx) * 0.5), ty: CGFloat((1 - sy) * 0.5))
        let intrinsics = simd_float3x3(columns: (SIMD3(560, 0, 0), SIMD3(0, 560, 0), SIMD3(319.5, 239.5, 1)))
        let projection = simd_float4x4(columns: (SIMD4(1.75, 0, 0, 0), SIMD4(0, 2.3333333, 0, 0),
                                                SIMD4(0, 0, -1.0001, -1), SIMD4(0, 0, -0.010001, 0)))
        var images: [Image] = [], payloads: [Data] = []
        for index in 0..<count {
            let image = try makeImage(width: width, height: height, format: kCVPixelFormatType_420YpCbCr8BiPlanarFullRange)
            var bytes = Data(count: width * height * 3 / 2)
            bytes.withUnsafeMutableBytes { raw in
                let p = raw.baseAddress!.assumingMemoryBound(to: UInt8.self)
                for y in 0..<height { for x in 0..<width {
                    let checker = ((x + index * 9) / 48 + y / 48) % 2
                    p[y * width + x] = UInt8(24 + ((x * 3 / 8 + y / 4 + checker * 55 + index * 3) % 208))
                } }
                let offset = width * height
                for y in 0..<height / 2 { for x in 0..<width / 2 {
                    p[offset + y * width + 2 * x] = UInt8(80 + ((x / 20 + index) % 6) * 14)
                    p[offset + y * width + 2 * x + 1] = UInt8(82 + ((y / 16 + index) % 6) * 14)
                } }
            }
            try write(bytes, to: image)
            let tags = defaultTags
            for (key, value) in tags { CVBufferSetAttachment(image, key as CFString, value as CFString, .shouldPropagate) }
            var pose = matrix_identity_float4x4
            pose.columns.3.x = Float(index - 4) * 0.003
            let record = Record(file: String(format: "frame-%03d.nv12", index), width: width, height: height,
                                pixelFormat: kCVPixelFormatType_420YpCbCr8BiPlanarFullRange, sourceTimestamp: Double(index) / 60,
                                intrinsics: array(intrinsics), cameraToWorld: array(pose), projection: array(projection),
                                displayTransform: affine(transform), colorAttachments: tags,
                                calibration: Patch(patch), candidates: [Patch(patch)])
            images.append(Image(image: image, record: record)); payloads.append(bytes)
        }
        let manifest = Manifest(kind: "deterministic-NV12-60Hz-v1", targetFPS: 60, frames: images.map(\.record))
        var hash = SHA256(); hash.update(data: try canonical(manifest)); payloads.forEach { hash.update(data: $0) }
        return ReconstructReplaySequence(manifest: manifest, images: images, sha256: digest(hash.finalize()))
    }

    func packet(index: Int, id: UInt64, epoch: UInt64, timestamp: TimeInterval) -> FramePacket {
        let source = images[index % images.count], r = source.record
        let geometry = FrameGeometry(id: id, timestamp: timestamp, epoch: epoch, imageWidth: r.width, imageHeight: r.height,
                                     intrinsics: Self.matrix3(r.intrinsics), cameraToWorld: Self.matrix4(r.cameraToWorld))
        let t = r.displayTransform
        var frame = FramePacket(geometry: geometry, image: source.image,
                                displayTransform: CGAffineTransform(a: t[0], b: t[1], c: t[2], d: t[3], tx: t[4], ty: t[5]),
                                projection: Self.matrix4(r.projection), trackingNormal: true, calibration: r.calibration?.value)
        frame.calibrationCandidates = r.candidates.map(\.value)
        frame.calibrationContinuity = 1
        // Continuous camera scheduling is intentional: imageMode would suppress
        // predictions after one static image and inflate apparent display FPS.
        frame.imageMode = false
        return frame
    }

    func save(directory: URL) throws {
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        for source in images { try Self.packed(source.image).write(to: directory.appendingPathComponent(source.record.file), options: .atomic) }
        try Self.canonical(manifest).write(to: directory.appendingPathComponent("replay.json"), options: .atomic)
    }

    fileprivate static let attachmentKeys: [CFString] = [kCVImageBufferYCbCrMatrixKey, kCVImageBufferColorPrimariesKey, kCVImageBufferTransferFunctionKey]
    fileprivate static var defaultTags: [String: String] {
        [kCVImageBufferYCbCrMatrixKey as String: kCVImageBufferYCbCrMatrix_ITU_R_709_2 as String,
         kCVImageBufferColorPrimariesKey as String: kCVImageBufferColorPrimaries_ITU_R_709_2 as String,
         kCVImageBufferTransferFunctionKey as String: kCVImageBufferTransferFunction_ITU_R_709_2 as String]
    }
    fileprivate static func makeImage(width: Int, height: Int, format: UInt32) throws -> CVPixelBuffer {
        guard [kCVPixelFormatType_420YpCbCr8BiPlanarFullRange, kCVPixelFormatType_420YpCbCr8BiPlanarVideoRange].contains(format) else {
            throw ReconstructReplayError.invalid("Replay requires 8-bit bi-planar NV12.")
        }
        var image: CVPixelBuffer?
        let attributes: [CFString: Any] = [kCVPixelBufferMetalCompatibilityKey: true, kCVPixelBufferIOSurfacePropertiesKey: [:] as [String: Any]]
        guard CVPixelBufferCreate(kCFAllocatorDefault, width, height, format, attributes as CFDictionary, &image) == kCVReturnSuccess,
              let image else { throw ReconstructReplayError.invalid("Could not allocate replay NV12 image.") }
        return image
    }
    fileprivate static func write(_ data: Data, to image: CVPixelBuffer) throws {
        guard CVPixelBufferLockBaseAddress(image, []) == kCVReturnSuccess else { throw ReconstructReplayError.invalid("NV12 fixture lock failed.") }
        defer { CVPixelBufferUnlockBaseAddress(image, []) }
        let width = CVPixelBufferGetWidth(image), height = CVPixelBufferGetHeight(image)
        data.withUnsafeBytes { source in
            for plane in 0..<2 {
                let base = CVPixelBufferGetBaseAddressOfPlane(image, plane)!, stride = CVPixelBufferGetBytesPerRowOfPlane(image, plane)
                let offset = plane == 0 ? 0 : width * height, rows = plane == 0 ? height : height / 2
                for y in 0..<rows { memcpy(base.advanced(by: y * stride), source.baseAddress!.advanced(by: offset + y * width), width) }
            }
        }
    }
    fileprivate static func packed(_ image: CVPixelBuffer) throws -> Data {
        guard CVPixelBufferLockBaseAddress(image, .readOnly) == kCVReturnSuccess else { throw ReconstructReplayError.invalid("NV12 fixture lock failed.") }
        defer { CVPixelBufferUnlockBaseAddress(image, .readOnly) }
        let width = CVPixelBufferGetWidth(image), height = CVPixelBufferGetHeight(image)
        var output = Data(capacity: width * height * 3 / 2)
        for plane in 0..<2 {
            guard let base = CVPixelBufferGetBaseAddressOfPlane(image, plane) else { throw ReconstructReplayError.invalid("Missing NV12 plane.") }
            let stride = CVPixelBufferGetBytesPerRowOfPlane(image, plane), rows = plane == 0 ? height : height / 2
            for y in 0..<rows { output.append(base.advanced(by: y * stride).assumingMemoryBound(to: UInt8.self), count: width) }
        }
        return output
    }
    fileprivate static func canonical(_ manifest: Manifest) throws -> Data {
        let encoder = JSONEncoder(); encoder.outputFormatting = [.sortedKeys, .prettyPrinted]; return try encoder.encode(manifest)
    }
    fileprivate static func affine(_ t: CGAffineTransform) -> [Double] { [Double(t.a), Double(t.b), Double(t.c), Double(t.d), Double(t.tx), Double(t.ty)] }
    fileprivate static func array(_ m: simd_float3x3) -> [Float] { [m.columns.0, m.columns.1, m.columns.2].flatMap { [$0.x, $0.y, $0.z] } }
    fileprivate static func array(_ m: simd_float4x4) -> [Float] { [m.columns.0, m.columns.1, m.columns.2, m.columns.3].flatMap { [$0.x, $0.y, $0.z, $0.w] } }
    private static func matrix3(_ a: [Float]) -> simd_float3x3 { simd_float3x3(columns: (SIMD3(a[0], a[1], a[2]), SIMD3(a[3], a[4], a[5]), SIMD3(a[6], a[7], a[8]))) }
    private static func matrix4(_ a: [Float]) -> simd_float4x4 { simd_float4x4(columns: (SIMD4(a[0], a[1], a[2], a[3]), SIMD4(a[4], a[5], a[6], a[7]), SIMD4(a[8], a[9], a[10], a[11]), SIMD4(a[12], a[13], a[14], a[15]))) }
    private static func validPatch(_ p: Patch) -> Bool { [p.center, p.normal, p.tangent, p.bitangent].allSatisfy { $0.count == 3 && $0.allSatisfy(\.isFinite) } }
    private static func digest(_ d: SHA256.Digest) -> String { d.map { String(format: "%02x", $0) }.joined() }
}

/// Optional capture-once recorder for the normal AR session. The measured sweep
/// subsequently loads this fixture, so every backend sees identical camera bytes.
final class ReconstructReplayRecorder: @unchecked Sendable {
    private let lock = NSLock()
    private let queue = DispatchQueue(label: "relight.benchmark.capture", qos: .utility)
    private let directory: URL
    private let onFinished: (Result<URL, Error>) -> Void
    private var records: [ReconstructReplaySequence.Record] = []
    private var busy = false
    private var finished = false
    private var nextCapture: TimeInterval = -.infinity
    private let maximumFrames = 12
    init(directory: URL, onFinished: @escaping (Result<URL, Error>) -> Void) {
        self.directory = directory; self.onFinished = onFinished
    }
    func append(_ frame: FramePacket) {
        lock.lock()
        guard !finished, !busy, frame.geometry.timestamp >= nextCapture,
              frame.trackingNormal, frame.calibration != nil || !frame.calibrationCandidates.isEmpty,
              CVPixelBufferGetPlaneCount(frame.image) == 2 else { lock.unlock(); return }
        busy = true; nextCapture = frame.geometry.timestamp + 0.1
        lock.unlock()
        queue.async { [self, frame] in
            do {
                try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
                let sourceWidth = CVPixelBufferGetWidth(frame.image), sourceHeight = CVPixelBufferGetHeight(frame.image)
                let scale = min(1, 640 / Double(max(sourceWidth, sourceHeight)))
                let width = max(2, Int(Double(sourceWidth) * scale) / 2 * 2), height = max(2, Int(Double(sourceHeight) * scale) / 2 * 2)
                let format = CVPixelBufferGetPixelFormatType(frame.image)
                let image = try ReconstructReplaySequence.makeImage(width: width, height: height, format: format)
                try downsample(source: frame.image, destination: image)
                var tags = ReconstructReplaySequence.defaultTags
                for key in ReconstructReplaySequence.attachmentKeys {
                    if let value = CVBufferCopyAttachment(frame.image, key, nil) as? String { tags[key as String] = value }
                }
                var k = frame.geometry.intrinsics
                let sx = Float(width) / Float(sourceWidth), sy = Float(height) / Float(sourceHeight)
                k.columns.0.x *= sx; k.columns.1.y *= sy
                k.columns.2.x = (k.columns.2.x + 0.5) * sx - 0.5; k.columns.2.y = (k.columns.2.y + 0.5) * sy - 0.5
                let file = String(format: "frame-%03d.nv12", records.count)
                try ReconstructReplaySequence.packed(image).write(to: directory.appendingPathComponent(file), options: .atomic)
                records.append(.init(file: file, width: width, height: height, pixelFormat: format,
                                     sourceTimestamp: frame.geometry.timestamp, intrinsics: ReconstructReplaySequence.array(k),
                                     cameraToWorld: ReconstructReplaySequence.array(frame.geometry.cameraToWorld), projection: ReconstructReplaySequence.array(frame.projection),
                                     displayTransform: ReconstructReplaySequence.affine(frame.displayTransform), colorAttachments: tags,
                                     calibration: frame.calibration.map(ReconstructReplaySequence.Patch.init),
                                     candidates: frame.calibrationCandidates.map(ReconstructReplaySequence.Patch.init)))
                let done = records.count == maximumFrames
                if done {
                    let manifest = ReconstructReplaySequence.Manifest(kind: "recorded-iPhone-AR-NV12", targetFPS: 30, frames: records)
                    try ReconstructReplaySequence.canonical(manifest).write(to: directory.appendingPathComponent("replay.json"), options: .atomic)
                }
                lock.lock(); busy = false; finished = done; lock.unlock()
                if done { onFinished(.success(directory)) }
            } catch {
                lock.lock(); busy = false; finished = true; lock.unlock(); onFinished(.failure(error))
            }
        }
    }
    private func downsample(source: CVPixelBuffer, destination: CVPixelBuffer) throws {
        guard CVPixelBufferLockBaseAddress(source, .readOnly) == kCVReturnSuccess else { throw ReconstructReplayError.invalid("Camera capture lock failed.") }
        defer { CVPixelBufferUnlockBaseAddress(source, .readOnly) }
        guard CVPixelBufferLockBaseAddress(destination, []) == kCVReturnSuccess else { throw ReconstructReplayError.invalid("Replay capture lock failed.") }
        defer { CVPixelBufferUnlockBaseAddress(destination, []) }
        for plane in 0..<2 {
            let components = plane == 0 ? 1 : 2
            let sw = CVPixelBufferGetWidthOfPlane(source, plane), sh = CVPixelBufferGetHeightOfPlane(source, plane)
            let dw = CVPixelBufferGetWidthOfPlane(destination, plane), dh = CVPixelBufferGetHeightOfPlane(destination, plane)
            guard let src = CVPixelBufferGetBaseAddressOfPlane(source, plane)?.assumingMemoryBound(to: UInt8.self),
                  let dst = CVPixelBufferGetBaseAddressOfPlane(destination, plane)?.assumingMemoryBound(to: UInt8.self) else {
                throw ReconstructReplayError.invalid("Missing camera plane.")
            }
            let ss = CVPixelBufferGetBytesPerRowOfPlane(source, plane), ds = CVPixelBufferGetBytesPerRowOfPlane(destination, plane)
            for y in 0..<dh { for x in 0..<dw {
                let sourceX = min(sw - 1, (2 * x + 1) * sw / (2 * dw)), sourceY = min(sh - 1, (2 * y + 1) * sh / (2 * dh))
                for c in 0..<components { dst[y * ds + x * components + c] = src[sourceY * ss + sourceX * components + c] }
            } }
        }
    }
}
