import Foundation
import os

enum PipelineStage: String, CaseIterable, Sendable {
    case arDelivery, arCallback, depthInputAge, preprocessWall, preprocessGPU, inference, outputRead
    case calibration, mesh, depthPipeline, depthReadyAge, renderCPU, drawableWait, renderEncoding, renderQueue, renderGPU
    case reprojectGPU, coverageGPU, compositeGPU, cameraPresentationAge
    var title: String {
        switch self {
        case .arDelivery: return "AR 帧交付延迟"
        case .arCallback: return "AR 回调处理 · CPU"
        case .depthInputAge: return "推理输入年龄"
        case .preprocessWall: return "预处理等待＋执行"
        case .preprocessGPU: return "预处理 · GPU"
        case .inference: return "Core ML 推理"
        case .outputRead: return "深度读取与掩码 · CPU"
        case .calibration: return "有效性与尺度校准 · CPU"
        case .mesh: return "网格与法线生成 · CPU"
        case .depthPipeline: return "深度处理总墙钟"
        case .depthReadyAge: return "有效深度发布年龄"
        case .renderCPU: return "渲染主线程总墙钟"
        case .drawableWait: return "等待显示缓冲 · 墙钟"
        case .renderEncoding: return "渲染准备与编码 · CPU"
        case .renderQueue: return "渲染提交至 GPU 开始"
        case .renderGPU: return "渲染总计 · GPU"
        case .reprojectGPU: return "重投影 pass · GPU"
        case .coverageGPU: return "覆盖率统计 · GPU"
        case .compositeGPU: return "补光合成 pass · GPU"
        case .cameraPresentationAge: return "相机帧到呈现延迟"
        }
    }
}

struct PipelineSample: Sendable {
    let stage: PipelineStage
    let frame: UInt64
    let epoch: UInt64
    let start: TimeInterval
    let milliseconds: Double
    let succeeded: Bool
    let note: String
}

struct PipelineSummary: Identifiable, Sendable {
    let stage: PipelineStage
    let count: Int
    let failures: Int
    let median: Double
    let p95: Double
    let hz: Double
    var id: String { stage.rawValue }
}

/// Separate bounded rings per stage keep high-frequency rendering from evicting depth samples.
/// All clocks are monotonic uptime. Wall time includes scheduling; it is not CPU utilization.
final class PipelineProfiler: @unchecked Sendable {
    struct Span {
        let stage: PipelineStage
        let frame: UInt64
        let epoch: UInt64
        let start: TimeInterval
        let signpost: OSSignpostID
    }
    private struct Ring {
        var samples: [PipelineSample] = []
        var next = 0
        mutating func append(_ sample: PipelineSample, capacity: Int) {
            if samples.count < capacity { samples.append(sample) }
            else { samples[next] = sample; next = (next + 1) % capacity }
        }
    }
    private let lock = NSLock()
    private var rings: [PipelineStage: Ring] = [:]
    private let capacity: Int
    private let log = OSLog(subsystem: "com.easonruan.spatialrelight", category: .pointsOfInterest)
    init(capacity: Int = 36_000) { self.capacity = max(1, capacity) }
    static var now: TimeInterval { ProcessInfo.processInfo.systemUptime }

    func begin(_ stage: PipelineStage, frame: FrameGeometry) -> Span {
        let span = Span(stage: stage, frame: frame.id, epoch: frame.epoch, start: Self.now,
                        signpost: OSSignpostID(log: log))
        os_signpost(.begin, log: log, name: "Pipeline", signpostID: span.signpost,
                    "%{public}s frame=%llu epoch=%llu", stage.rawValue, frame.id, frame.epoch)
        return span
    }
    func end(_ span: Span, succeeded: Bool = true, note: String = "") {
        let end = Self.now
        os_signpost(.end, log: log, name: "Pipeline", signpostID: span.signpost,
                    "%{public}s success=%d", span.stage.rawValue, succeeded ? 1 : 0)
        record(span.stage, frame: span.frame, epoch: span.epoch, start: span.start,
               milliseconds: (end - span.start) * 1000, succeeded: succeeded, note: note)
    }
    func record(_ stage: PipelineStage, frame: UInt64, epoch: UInt64, start: TimeInterval,
                milliseconds: Double, succeeded: Bool = true, note: String = "") {
        guard start.isFinite, milliseconds.isFinite, milliseconds >= 0 else { return }
        let sample = PipelineSample(stage: stage, frame: frame, epoch: epoch, start: start,
                                    milliseconds: milliseconds, succeeded: succeeded, note: note)
        lock.lock(); defer { lock.unlock() }
        rings[stage, default: Ring()].append(sample, capacity: capacity)
    }
    func latency(_ stage: PipelineStage, frame: FrameGeometry, until end: TimeInterval = PipelineProfiler.now) {
        record(stage, frame: frame.id, epoch: frame.epoch, start: frame.timestamp,
               milliseconds: (end - frame.timestamp) * 1000)
    }
    func snapshot() -> [PipelineSample] {
        lock.lock(); defer { lock.unlock() }
        return rings.values.flatMap(\.samples)
    }
    func summary(now: TimeInterval = PipelineProfiler.now, window: TimeInterval = 5) -> [PipelineSummary] {
        let recent = snapshot().filter { $0.start + $0.milliseconds / 1000 >= now - window && $0.start <= now }
        return PipelineStage.allCases.compactMap { stage in
            let rows = recent.filter { $0.stage == stage }
            guard !rows.isEmpty else { return nil }
            let values = rows.map(\.milliseconds).sorted()
            return PipelineSummary(stage: stage, count: rows.count, failures: rows.filter { !$0.succeeded }.count,
                median: values[(values.count - 1) / 2],
                p95: values[min(values.count - 1, Int(ceil(Double(values.count) * 0.95)) - 1)],
                hz: Double(rows.count) / max(window, 0.001))
        }
    }
    func reset() { lock.lock(); rings.removeAll(keepingCapacity: true); lock.unlock() }
    static func csvField(_ text: String) -> String { "\"" + text.replacingOccurrences(of: "\"", with: "\"\"") + "\"" }
    func exportCSV() -> String {
        var csv = "stage,frame_id,epoch,start_uptime_s,duration_ms,succeeded,note\n"
        for row in snapshot().sorted(by: { $0.start < $1.start }) {
            csv += "\(row.stage.rawValue),\(row.frame),\(row.epoch),\(row.start),\(row.milliseconds),\(row.succeeded ? 1 : 0),\(Self.csvField(row.note))\n"
        }
        return csv
    }
}
