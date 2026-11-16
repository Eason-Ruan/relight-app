// Standalone host checks for the exact production replay and metric code.
// swiftc ios/Core/*.swift ios/Runtime/ReconstructBenchmark{Replay,Metrics}.swift \
//   tools/validate_reconstruct_benchmark.swift -o /tmp/validate-benchmark
import Foundation
import CoreVideo
import simd

struct BenchmarkCheckFailure: Error, CustomStringConvertible { let description: String }
func expect(_ value: @autoclosure () -> Bool, _ message: String) throws {
    if !value() { throw BenchmarkCheckFailure(description: message) }
}
@main
struct ValidateReconstructBenchmark {
    static func main() throws {
        let first = try ReconstructReplaySequence.deterministic(), second = try ReconstructReplaySequence.deterministic()
        try expect(first.sha256 == second.sha256 && first.sha256.count == 64, "Replay fingerprint is not deterministic")
        try expect(first.frameCount == 8 && first.targetFPS == 60, "Replay shape/rate changed")
        let a = first.packet(index: 3, id: 10, epoch: 2, timestamp: 99)
        let b = second.packet(index: 3, id: 50, epoch: 5, timestamp: 199)
        try expect(a.geometry.cameraToWorld == b.geometry.cameraToWorld && a.projection == b.projection, "Variants would receive different poses")
        try expect(a.geometry.id == 10 && b.geometry.id == 50 && a.geometry.epoch == 2 && b.geometry.epoch == 5, "Replay does not assign per-run geometry identity")
        try expect(a.geometry.timestamp == 99 && b.geometry.timestamp == 199, "Replay source age does not use submission clock")
        try expect(!a.imageMode && a.trackingNormal && !a.calibrationCandidates.isEmpty, "Replay would trigger static prediction suppression or missing calibration")
        try expect(CVPixelBufferGetPlaneCount(a.image) == 2 && CVPixelBufferGetPixelFormatType(a.image) == kCVPixelFormatType_420YpCbCr8BiPlanarFullRange, "Fixture is not NV12")
        print("PASS: deterministic NV12 fingerprint, unchanged poses/colors, independent identities/timestamps, continuous scheduling")

        let directory = FileManager.default.temporaryDirectory.appendingPathComponent("relight-replay-check-\(UUID().uuidString)", isDirectory: true)
        defer { try? FileManager.default.removeItem(at: directory) }
        try first.save(directory: directory)
        let loaded = try ReconstructReplaySequence.load(directory: directory)
        try expect(loaded.sha256 == first.sha256, "Replay file roundtrip changed bytes or metadata")
        let c = loaded.packet(index: 3, id: 1, epoch: 1, timestamp: 1)
        try expect(c.geometry.intrinsics == a.geometry.intrinsics && c.displayTransform == a.displayTransform, "Replay roundtrip changed camera mapping")
        try expect((CVBufferCopyAttachment(c.image, kCVImageBufferYCbCrMatrixKey, nil) as? String) == kCVImageBufferYCbCrMatrix_ITU_R_709_2 as String, "Replay lost color metadata")
        let bad = directory.appendingPathComponent("frame-000.nv12")
        try Data([0]).write(to: bad, options: .atomic)
        var rejected = false
        do { _ = try ReconstructReplaySequence.load(directory: directory) } catch { rejected = true }
        try expect(rejected, "Truncated replay was accepted")
        print("PASS: lossless saved replay roundtrip, intrinsics/display/color tags, truncated fixture rejection")

        let captureDirectory = directory.appendingPathComponent("recorded", isDirectory: true)
        let completed = DispatchSemaphore(value: 0)
        var captureError: Error?
        let recorder = ReconstructReplayRecorder(directory: captureDirectory) { result in
            if case .failure(let error) = result { captureError = error }
            completed.signal()
        }
        var captured = false
        for i in 0..<120 {
            recorder.append(first.packet(index: i, id: UInt64(i), epoch: 1, timestamp: Double(i) * 0.11))
            if completed.wait(timeout: .now() + 0.03) == .success { captured = true; break }
        }
        try expect(captured && captureError == nil, "Capture-once recorder did not finish: \(String(describing: captureError))")
        let capturedReplay = try ReconstructReplaySequence.load(directory: captureDirectory)
        try expect(capturedReplay.frameCount == 12 && capturedReplay.manifest.kind == "recorded-iPhone-AR-NV12", "Recorded replay metadata wrong")
        try expect(capturedReplay.packet(index: 0, id: 1, epoch: 1, timestamp: 1).geometry.intrinsics == first.packet(index: 0, id: 1, epoch: 1, timestamp: 1).geometry.intrinsics,
                   "Identity-size capture changed intrinsics")
        print("PASS: capture-once NV12 recorder, bounded asynchronous work, saved twelve-frame camera replay")

        var samples = ReconstructBenchmarkSamples()
        samples.submitted = 4
        samples.prediction(id: 1, milliseconds: 8, sourceAgeMilliseconds: 11)
        samples.prediction(id: 1, milliseconds: 9, sourceAgeMilliseconds: 12)
        samples.prediction(id: 2, milliseconds: 10, sourceAgeMilliseconds: 14)
        samples.presentation(cameraID: 1, depthID: 1, time: 10, gpuMilliseconds: 1, sourceAgeMilliseconds: 10, depthAgeMilliseconds: 10)
        samples.presentation(cameraID: 1, depthID: 1, time: 10.016, gpuMilliseconds: nil, sourceAgeMilliseconds: 26, depthAgeMilliseconds: 26)
        samples.presentation(cameraID: 2, depthID: 1, time: 10.056, gpuMilliseconds: 2, sourceAgeMilliseconds: 12, depthAgeMilliseconds: 66)
        samples.gpu(stage: "inference", milliseconds: 7)
        samples.gpu(stage: "surface", milliseconds: 2)
        samples.producerTiming(milliseconds: 13, telemetryBytes: 16)
        let report = samples.dictionary(seconds: 2)
        try expect(report["submittedFPS"] as? Double == 2 && report["presentationFPS"] as? Double == 1.5, "Requested cadence leaked into measured FPS")
        try expect(report["uniqueCameraFPS"] as? Double == 1 && report["uniqueDepthFPS"] as? Double == 0.5, "Repeated source frames inflated unique FPS")
        try expect(report["predictionFPS"] as? Double == 1 && report["successfulPredictionCallbacks"] as? Int == 3, "Duplicate prediction event inflated actual unique prediction FPS")
        let timing = report["presentationIntervalMilliseconds"] as! [String: Any]
        try expect(abs((timing["p95"] as! Double) - 40) < 0.00001, "P95 frame interval calculation wrong")
        let gpu = report["renderGPUMilliseconds"] as! [String: Any]
        try expect(gpu["samples"] as? Int == 2 && gpu["mean"] as? Double == 1.5, "Missing GPU timing was counted as zero")
        let stages = report["gpuStagesMilliseconds"] as! [String: [String: Any]]
        try expect(stages["inference"]?["mean"] as? Double == 7 && stages["surface"]?["mean"] as? Double == 2,
                   "GPU inference/surface command durations were conflated")
        try expect(report["telemetryReadbackBytes"] as? Int == 16, "Timestamp telemetry bytes were hidden")
        let empty = ReconstructBenchmarkSamples.statistics([])
        try expect(empty["p95"] is NSNull, "Unmeasured latency was fabricated")
        let exact = ReconstructBenchmarkSamples.statistics((1...100).map(Double.init))
        try expect(exact["p95"] as? Double == 95, "Nearest-rank P95 wrong")
        _ = try JSONSerialization.data(withJSONObject: report, options: [.sortedKeys])
        print("PASS: genuine submitted/presentation/unique/prediction FPS, duplicate suppression, P95, missing GPU/latency values, valid JSON")
        var pure = ReconstructBenchmarkSamples()
        pure.presentation(cameraID: 3, depthID: 1, time: 12, gpuMilliseconds: nil, sourceAgeMilliseconds: 5, depthAgeMilliseconds: 80)
        pure.renderGPU(workID: "draw-live-3", milliseconds: 0.75)
        pure.renderGPU(workID: "draw-live-3", milliseconds: 0.75)
        pure.renderGPU(workID: "draw-live-4", milliseconds: 1.25)
        pure.renderGPU(workID: "invalid", milliseconds: .nan)
        pure.renderTimestampStatus(workID:"draw-live-3",status:"zero-begin")
        pure.renderTimestampStatus(workID:"draw-live-3",status:"zero-begin")
        pure.renderTimestampStatus(workID:"draw-live-4",status:"valid")
        pure.queueCompletionWall(workID:"draw-live-3",milliseconds:33)
        pure.queueCompletionWall(workID:"draw-live-3",milliseconds:33)
        pure.queueCompletionWall(workID:"draw-live-4",milliseconds:44)
        let pureReport = pure.dictionary(seconds: 1)
        let pureGPU = pureReport["renderGPUMilliseconds"] as! [String: Any]
        try expect(pureGPU["samples"] as? Int == 2 && pureGPU["mean"] as? Double == 1,
                   "Asynchronous pure render GPU duration was missing or double-counted")
        try expect(pureReport["presentations"] as? Int == 1, "GPU timing invented another presentation")
        try expect(pureReport["renderTimestampReliability"] as? String == "incomplete-or-unreliable","Counter failure was not marked unreliable")
        let queueWall=pureReport["submittedWorkQueueCompletionWallMilliseconds"] as! [String:Any]
        try expect(queueWall["samples"] as? Int==2 && queueWall["mean"] as? Double==38.5,"Queue wall time was lost or conflated with render GPU time")
        print("PASS: asynchronous pure-Dawn render GPU timing, work-ID deduplication, preserved presentation counts")
    }
}
