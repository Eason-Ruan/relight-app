import Foundation
import Metal

/// One probe belongs to one command buffer until resolution finishes. Sample only every tenth frame.
final class GPUPassProbe: @unchecked Sendable {
    let buffer: MTLCounterSampleBuffer
    private var clock: (cpu: MTLTimestamp, gpu: MTLTimestamp) = (0, 0)
    private var uptime: TimeInterval = 0
    init?(device: MTLDevice) {
        guard device.supportsCounterSampling(.atStageBoundary),
              let set = device.counterSets?.first(where: { $0.name == MTLCommonCounterSet.timestamp.rawValue }) else { return nil }
        let descriptor = MTLCounterSampleBufferDescriptor()
        descriptor.counterSet = set
        descriptor.sampleCount = 10
        descriptor.storageMode = .shared
        descriptor.label = "Relight pass timestamps"
        guard let buffer = try? device.makeCounterSampleBuffer(descriptor: descriptor) else { return nil }
        self.buffer = buffer
    }
    func attach(_ pass: MTLRenderPassDescriptor, offset: Int) {
        let sample = pass.sampleBufferAttachments[0]!
        sample.sampleBuffer = buffer
        sample.startOfVertexSampleIndex = offset
        sample.endOfVertexSampleIndex = offset + 1
        sample.startOfFragmentSampleIndex = offset + 2
        sample.endOfFragmentSampleIndex = offset + 3
    }
    func attach(_ pass: MTLComputePassDescriptor) {
        let sample = pass.sampleBufferAttachments[0]!
        sample.sampleBuffer = buffer
        sample.startOfEncoderSampleIndex = 4
        sample.endOfEncoderSampleIndex = 5
    }
    func start(device: MTLDevice) { clock = device.sampleTimestamps(); uptime = PipelineProfiler.now }
    func finish(device: MTLDevice, profiler: PipelineProfiler, frame: FrameGeometry) {
        let end = device.sampleTimestamps()
        guard end.cpu > clock.cpu, end.gpu > clock.gpu,
              let data = try? buffer.resolveCounterRange(0..<10), data.count >= 10 * MemoryLayout<UInt64>.stride else { return }
        let ratio = Double(end.cpu - clock.cpu) / Double(end.gpu - clock.gpu)
        let ticks = data.withUnsafeBytes { bytes in
            (0..<10).map { bytes.loadUnaligned(fromByteOffset: $0 * MemoryLayout<UInt64>.stride, as: UInt64.self) }
        }
        for (stage, indices) in [(PipelineStage.reprojectGPU, [0, 1, 2, 3]), (.coverageGPU, [4, 5]), (.compositeGPU, [6, 7, 8, 9])] {
            let values = indices.map { ticks[$0] }
            guard values.allSatisfy({ $0 > 0 && $0 != UInt64.max }),
                  let first = values.min(), let last = values.max(), last >= first else { continue }
            let start = uptime + (Double(first) - Double(clock.gpu)) * ratio / 1_000_000_000
            profiler.record(stage, frame: frame.id, epoch: frame.epoch, start: start,
                milliseconds: Double(last - first) * ratio / 1_000_000,
                note: "GPU counter; 1/10 display submissions; pass span, not additive")
        }
    }
}
