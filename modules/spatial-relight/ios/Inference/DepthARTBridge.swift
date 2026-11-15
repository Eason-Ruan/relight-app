import Foundation
import CoreVideo
import simd

/// A bounded native lease for the TypeGPU runner. Camera bytes never enter JS:
/// only the CVPixelBuffer pointer and immutable, same-frame geometry cross JSI.
/// DA3Engine owns scheduling (one in flight and one replaceable latest frame).
final class DepthARTBridge: @unchecked Sendable {
    private struct Work {
        let id: String
        let descriptor: [String: Any]
        let frame: FramePacket?
        let mapping: CameraModelMapping?
        let completion: (Result<Data, Error>, Double) -> Void
        var borrowed = false
    }
    private let lock = NSLock()
    private var work: Work?

    func load(_ selection: DepthModelSelection.Token, completion: @escaping (Result<Data, Error>, Double) -> Void) {
        let id = UUID().uuidString
        lock.lock(); defer { lock.unlock() }
        precondition(work == nil)
        work = Work(id: id, descriptor: ["kind": "load", "id": id,
            "model": selection.model.rawValue, "generation": selection.generation],
            frame: nil, mapping: nil, completion: completion)
    }

    func infer(_ frame: FramePacket, model: DepthModelKind, generation: UInt64 = 0,
               completion: @escaping (Result<RawDepth, Error>, Double) -> Void) {
        let size = model.inputSize
        guard let mapping = CameraModelMapping.fullFrame(imageSize: SIMD2(frame.geometry.imageWidth, frame.geometry.imageHeight),
                modelSize: size, displayTransform: frame.displayTransform) else {
            completion(.failure(GeometryError.invalidInput), 0); return
        }
        let id = UUID().uuidString
        let m = mapping.modelToImage
        // Decimal text preserves all pointer bits across the Expo/JS boundary.
        let pointer = String(UInt(bitPattern: Unmanaged.passUnretained(frame.image).toOpaque()))
        let descriptor: [String: Any] = ["kind": "frame", "id": id, "model": model.rawValue,
            "generation": generation, "pointer": pointer, "frameId": frame.geometry.id, "epoch": frame.geometry.epoch,
            "timestamp": frame.geometry.timestamp, "imageWidth": frame.geometry.imageWidth,
            "imageHeight": frame.geometry.imageHeight, "width": size.x, "height": size.y,
            "modelToImage": [m.columns.0.x,m.columns.0.y,m.columns.0.z,m.columns.1.x,m.columns.1.y,m.columns.1.z,m.columns.2.x,m.columns.2.y,m.columns.2.z],
            "contentRect": [mapping.contentRect.x,mapping.contentRect.y,mapping.contentRect.z,mapping.contentRect.w]]
        lock.lock(); defer { lock.unlock() }
        precondition(work == nil)
        work = Work(id: id, descriptor: descriptor, frame: frame, mapping: mapping, completion: { result, milliseconds in
            completion(result.flatMap { bytes in Result {
                try Self.readOutput(bytes, size: size, mapping: mapping)
            } }, milliseconds)
        })
    }

    var hasUnborrowedFrame: Bool {
        lock.lock(); defer { lock.unlock() }
        return work?.frame != nil && work?.borrowed == false
    }

    /// Taking a job leases the retained CVPixelBuffer until complete() acknowledges it.
    /// Do not release it on suspension/model switch: JS may be importing the pointer.
    func take() -> [String: Any]? {
        lock.lock(); defer { lock.unlock() }
        guard var current = work, !current.borrowed else { return nil }
        current.borrowed = true; work = current
        return current.descriptor
    }

    @discardableResult
    func complete(id: String, data: Data, milliseconds: Double, error: String?) -> Bool {
        lock.lock()
        guard let current = work, current.id == id, current.borrowed else { lock.unlock(); return false }
        work = nil; lock.unlock()
        let result: Result<Data, Error>
        if let error { result = .failure(RelightError(code: "WEBGPU_UNAVAILABLE", message: error)) }
        else if !milliseconds.isFinite || milliseconds < 0 { result = .failure(GeometryError.invalidInput) }
        else { result = .success(data) }
        // Keep the lease through callback/geometry completion, not just through readback.
        withExtendedLifetime(current.frame) { current.completion(result, milliseconds) }
        return true
    }

    /// Closing before JS has leased a job needs no GPU drain. Borrowed jobs are
    /// acknowledged by the runner, which remains alive until native close resolves.
    func cancelUnborrowed(except selection: DepthModelSelection.Token? = nil, framesOnly: Bool = false) {
        lock.lock()
        guard let current = work, !current.borrowed,
              !framesOnly || current.frame != nil else { lock.unlock(); return }
        if let selection, !selection.sceneDepth,
           current.descriptor["model"] as? String == selection.model.rawValue,
           (current.descriptor["generation"] as? NSNumber)?.uint64Value == selection.generation {
            lock.unlock(); return
        }
        work = nil; lock.unlock()
        current.completion(.failure(RelightError(code: "DEPTHART_CANCELLED", message: "DepthART request was invalidated.")), 0)
    }

    /// Only the Expo host teardown calls this: its JS runtime can no longer
    /// import a borrowed pointer or acknowledge a pending request. Dawn-owned
    /// NativeVideoFrames retain any surfaces already imported by that runtime.
    func abandonDestroyedJavaScriptRuntime() {
        lock.lock(); let current = work; work = nil; lock.unlock()
        current?.completion(.failure(RelightError(code: "HOST_CLOSED", message: "The JavaScript runtime was destroyed.")), 0)
    }

    static func readOutput(_ data: Data, size: SIMD2<Int>, mapping: CameraModelMapping) throws -> RawDepth {
        let count = size.x * size.y
        // Upstream output is f32 HWC4. Preserve signed relative disparity, without
        // the browser demo's percentile normalization, blur or synthetic confidence.
        guard size.x > 0, size.y > 0, data.count == count * 16 else { throw GeometryError.invalidInput }
        var values = [Float](repeating: 0, count: count)
        var validity = [Bool](repeating: false, count: count)
        data.withUnsafeBytes { bytes in
            for y in 0..<size.y {
                for x in 0..<size.x {
                    let index = y * size.x + x
                    let value = bytes.loadUnaligned(fromByteOffset: index * 16, as: Float.self)
                    guard value.isFinite, mapping.contains(modelPixel: SIMD2(Float(x), Float(y)), modelSize: size) else { continue }
                    values[index] = value; validity[index] = true
                }
            }
        }
        guard validity.contains(true) else { throw GeometryError.invalidInput }
        return RawDepth(width: size.x, height: size.y, values: values, confidence: [], validity: validity,
                        modelToImage: mapping.modelToImage, semantics: .affineDisparity)
    }
}
