import Foundation
import CoreVideo
import CoreGraphics
import simd

/// Explicit launch-argument-only integration fixture. Uses the production native
/// CVPixelBuffer lease, TypeGPU plan, binary readback and RawDepth conversion.
/// It does not start ARKit or request camera permission.
@MainActor
final class DepthARTValidation {
    static let sessionID = "depthart-validation"
    nonisolated static var enabled: Bool { ProcessInfo.processInfo.arguments.contains("-DepthARTValidation") }
    private var engine: DA3Engine!
    var bridge: DepthARTBridge { engine.depthART }
    private let models: [DepthModelKind] = [.daV2Small, .depthartSmall, .depthartBase, .da3, .daV2Small]
    private var index = 0
    private var results: [[String: Any]] = []
    private let directory: URL
    private let frame: FramePacket
    private var finished = false

    init(resourceBundle: Bundle) throws {
        guard Self.enabled else { throw RelightError(code: "VALIDATION_DISABLED", message: "Explicit validation launch argument is required.") }
        directory = FileManager.default.urls(for: .documentDirectory, in: .userDomainMask)[0].appendingPathComponent("DepthARTValidation", isDirectory: true)
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        for name in ["metadata.json", "depthartSmall.f32", "depthartBase.f32", "depthartSmall-hwc4.f32", "depthartBase-hwc4.f32"] {
            try? FileManager.default.removeItem(at: directory.appendingPathComponent(name))
        }
        var image: CVPixelBuffer?
        let attributes: [CFString: Any] = [kCVPixelBufferMetalCompatibilityKey: true, kCVPixelBufferIOSurfacePropertiesKey: [:] as [String: Any]]
        guard CVPixelBufferCreate(kCFAllocatorDefault, 448, 448, kCVPixelFormatType_32BGRA, attributes as CFDictionary, &image) == kCVReturnSuccess,
              let image, CVPixelBufferLockBaseAddress(image, []) == kCVReturnSuccess else { throw GeometryError.invalidInput }
        guard let bytes = CVPixelBufferGetBaseAddress(image)?.assumingMemoryBound(to: UInt8.self) else {
            CVPixelBufferUnlockBaseAddress(image, []); throw GeometryError.invalidInput
        }
        let stride = CVPixelBufferGetBytesPerRow(image)
        for y in 0..<448 { for x in 0..<448 {
            let offset = y * stride + x * 4
            bytes[offset] = UInt8((3*x+5*y)%256); bytes[offset+1] = UInt8(y%256)
            bytes[offset+2] = UInt8(x%256); bytes[offset+3] = 255
        } }
        var fixture = Data(capacity: 448*448*4)
        for y in 0..<448 { fixture.append(bytes.advanced(by: y*stride), count: 448*4) }
        CVPixelBufferUnlockBaseAddress(image, [])
        try fixture.write(to: directory.appendingPathComponent("source.bgra8"), options: .atomic)
        CVBufferSetAttachment(image, kCVImageBufferColorPrimariesKey, kCVImageBufferColorPrimaries_ITU_R_709_2, .shouldPropagate)
        CVBufferSetAttachment(image, kCVImageBufferTransferFunctionKey, kCVImageBufferTransferFunction_sRGB, .shouldPropagate)
        if let srgb = CGColorSpace(name: CGColorSpace.sRGB) { CVBufferSetAttachment(image, kCVImageBufferCGColorSpaceKey, srgb, .shouldPropagate) }
        let geometry = FrameGeometry(id: 1, timestamp: ProcessInfo.processInfo.systemUptime, epoch: 1,
            imageWidth: 448, imageHeight: 448,
            intrinsics: simd_float3x3(columns: (SIMD3(448,0,0),SIMD3(0,448,0),SIMD3(223.5,223.5,1))), cameraToWorld: matrix_identity_float4x4)
        var packet = FramePacket(geometry: geometry, image: image, displayTransform: .identity,
            projection: matrix_identity_float4x4, trackingNormal: true, calibration: nil)
        packet.imageMode = true // Static input scheduling bypasses unavailable ARKit planes.
        frame = packet
        let preprocessor = try RelightRenderer(exchange: FrameExchange(), resourceBundle: resourceBundle, profiler: PipelineProfiler(), onMetrics: {_ in})
        preprocessor.resume()
        engine = DA3Engine(model: .daV2Small, preprocessor: preprocessor, resourceBundle: resourceBundle,
            onRawDepth: { [weak self] _, raw, _, milliseconds, _ in
                Task { @MainActor [weak self] in self?.record(raw: raw, milliseconds: milliseconds) }
            }, onStatus: { [weak self] token, status in
                if case .failed(let message) = status {
                    Task { @MainActor [weak self] in
                        guard let self, token.generation == UInt64(self.index) else { return }
                        self.recordFailure(RelightError(code: "VALIDATION_FAILED", message: message))
                    }
                }
            }, onDepthFailure: { [weak self] _, revision, error in
                Task { @MainActor [weak self] in
                    guard let self, revision == UInt64(self.index) else { return }
                    self.recordFailure(error)
                }
            })
        try saveMetadata()
        engine.resume(epoch: 1)
        engine.submit(frame)
    }
    func close() { engine.close(abandonDestroyedJavaScriptRuntime: true) }
    func state() -> [String: Any] {
        ["sessionId": Self.sessionID, "sceneEpoch": 1, "eventSeq": 0, "stateRevision": 0, "appliedDraftSeq": 0,
         "lifecycle": "running", "depthModel": "depthartSmall", "depthSource": "depthartSmall", "modelState": "loading"]
    }
    func take() -> [String: Any]? {
        if finished { return ["kind": "finished", "id": "finished", "model": "depthartBase"] }
        return bridge.take()
    }
    func complete(id: String, data: Data, milliseconds: Double, error: String?) throws {
        if !data.isEmpty, index < models.count, models[index].isDepthART {
            try data.write(to: directory.appendingPathComponent(models[index].rawValue + "-hwc4.f32"), options: .atomic)
        }
        _ = bridge.complete(id: id, data: data, milliseconds: milliseconds, error: error)
    }
    static func readBundle(_ value: String) throws -> Data {
        guard let model = DepthModelKind(rawValue: value), model.isDepthART,
              let url = Bundle.main.url(forResource: model.resourceName, withExtension: "depthart", subdirectory: "DepthART") else {
            throw RelightError(code: "DEPTHART_MODEL_MISSING", message: "Bundled DepthART model is missing.")
        }
        return try Data(contentsOf: url, options: .mappedIfSafe)
    }
    private func loadNext() {
        guard index < models.count else {
            finished = true; engine.close(); try? saveMetadata(); return
        }
        engine.setModel(models[index], generation: UInt64(index), consumerRevision: UInt64(index))
        engine.submit(frame)
    }
    private func record(raw: RawDepth, milliseconds: Double) {
        guard index < models.count else { return }
        let model = models[index]
        do {
            if model.isDepthART {
                let bytes = raw.values.withUnsafeBytes { Data($0) }
                try bytes.write(to: directory.appendingPathComponent(model.rawValue + ".f32"), options: .atomic)
            }
            let finite = raw.values.filter(\.isFinite)
            let m = raw.modelToImage
            var result: [String: Any] = ["model": model.rawValue, "backend": model.backend, "successfulPredictionCount": engine.successfulPredictionCount,
                "width": raw.width, "height": raw.height, "dtype": "little-endian-float32", "semantics": model.usesAffineDisparity ? "signed-relative-disparity" : "relative-depth",
                "inferenceMilliseconds": milliseconds, "validCount": raw.validity?.filter { $0 }.count ?? raw.confidence.filter { $0 > 0 }.count,
                "minimum": finite.min() ?? 0, "maximum": finite.max() ?? 0,
                "frameId": frame.geometry.id, "epoch": frame.geometry.epoch,
                "modelToImage": [m.columns.0.x,m.columns.0.y,m.columns.0.z,m.columns.1.x,m.columns.1.y,m.columns.1.z,m.columns.2.x,m.columns.2.y,m.columns.2.z]]
            if model.isDepthART { result["rawFile"] = model.rawValue + ".f32"; result["hwc4File"] = model.rawValue + "-hwc4.f32" }
            results.append(result)
            index += 1; try saveMetadata(); loadNext()
        } catch { recordFailure(error) }
    }
    private func recordFailure(_ error: Error) {
        guard index < models.count else { return }
        results.append(["model": models[index].rawValue, "error": error.localizedDescription, "successfulPredictionCount": 0])
        index += 1; try? saveMetadata(); loadNext()
    }
    private func saveMetadata() throws {
        let metadata: [String: Any] = ["finished": finished, "source": "native-CVPixelBuffer-BGRA8", "width": 448, "height": 448,
            "nativeEngine": "DA3Engine production scheduler and actual prediction counter",
            "sourceColorSpace": "sRGB/BT.709 primaries, sRGB transfer, BGRA full range RGB, CVPixelBuffer color attachments; importExternalTexture colorSpace=srgb",
            "sourceFile": "source.bgra8", "sourceRowBytes": 448*4,
            "fixture": "R=x%256,G=y%256,B=(3*x+5*y)%256,A=255", "modelCommit": "913a7c13ddfbd48549279555d1db98172e8e5e0d",
            "sequence": models.map(\.rawValue), "preprocessing": "production native CoreML preprocessing; DepthART full-frame upright letterbox, ImageNet RGB normalization, cubic A=-0.75", "models": results]
        let data = try JSONSerialization.data(withJSONObject: metadata, options: [.sortedKeys, .prettyPrinted])
        try data.write(to: directory.appendingPathComponent("metadata.json"), options: .atomic)
    }
}
