import Foundation

/// Actual observed events, not requested timer rates or nominal screen FPS.
struct ReconstructBenchmarkSamples {
    var submitted = 0
    var inputDeadlineMisses = 0
    var presentations = 0
    var predictionCallbacks = 0
    var presentedCameraIDs: Set<UInt64> = []
    var presentedDepthIDs: Set<UInt64> = []
    var predictedIDs: Set<UInt64> = []
    var presentationTimes: [Double] = []
    var predictionMilliseconds: [Double] = []
    var renderGPUMilliseconds: [Double] = []
    var sourceToPredictionMilliseconds: [Double] = []
    var sourceToPresentationMilliseconds: [Double] = []
    var depthAgeMilliseconds: [Double] = []
    var stageGPUMilliseconds: [String: [Double]] = [:]
    var producerCompletionLatencyMilliseconds: [Double] = []
    var telemetryReadbackBytes = 0
    private var renderGPUWorkIDs:Set<String>=[]
    private var renderStatusWorkIDs:Set<String>=[]
    private var queueWallWorkIDs:Set<String>=[]
    var renderTimestampStatusCounts:[String:Int]=[:]
    var submittedWorkQueueCompletionWallMilliseconds:[Double]=[]

    mutating func renderTimestampStatus(workID:String,status:String){
        if renderStatusWorkIDs.insert(workID).inserted {renderTimestampStatusCounts[status,default:0]+=1}
    }
    mutating func queueCompletionWall(workID:String,milliseconds:Double){
        guard milliseconds.isFinite,milliseconds>=0,queueWallWorkIDs.insert(workID).inserted else{return}
        submittedWorkQueueCompletionWallMilliseconds.append(milliseconds)
    }

    mutating func renderGPU(workID:String,milliseconds:Double){
        guard milliseconds.isFinite,milliseconds>0,renderGPUWorkIDs.insert(workID).inserted else{return}
        renderGPUMilliseconds.append(milliseconds)
        gpu(stage:"render",milliseconds:milliseconds)
    }

    mutating func gpu(stage: String, milliseconds: Double) {
        if milliseconds.isFinite, milliseconds >= 0 { stageGPUMilliseconds[stage, default: []].append(milliseconds) }
    }
    mutating func producerTiming(milliseconds: Double?, telemetryBytes: Int) {
        Self.append(milliseconds, to: &producerCompletionLatencyMilliseconds)
        telemetryReadbackBytes += max(0, telemetryBytes)
    }

    mutating func presentation(cameraID: UInt64?, depthID: UInt64?, time: Double,
                               gpuMilliseconds: Double?, sourceAgeMilliseconds: Double?, depthAgeMilliseconds: Double?) {
        presentations += 1
        presentationTimes.append(time)
        if let cameraID { presentedCameraIDs.insert(cameraID) }
        if let depthID { presentedDepthIDs.insert(depthID) }
        Self.append(gpuMilliseconds, to: &renderGPUMilliseconds)
        Self.append(sourceAgeMilliseconds, to: &sourceToPresentationMilliseconds)
        Self.append(depthAgeMilliseconds, to: &self.depthAgeMilliseconds)
    }
    mutating func prediction(id: UInt64, milliseconds: Double, sourceAgeMilliseconds: Double) {
        predictionCallbacks += 1
        guard predictedIDs.insert(id).inserted else { return }
        Self.append(milliseconds, to: &predictionMilliseconds)
        Self.append(sourceAgeMilliseconds, to: &sourceToPredictionMilliseconds)
    }
    func dictionary(seconds: Double) -> [String: Any] {
        let duration = max(seconds, 0.000001)
        let times = presentationTimes.sorted()
        let intervals = zip(times.dropFirst(), times).map { max(0, ($0 - $1) * 1000) }
        return ["submittedFrames": submitted, "submittedFPS": Double(submitted) / duration,
                "inputDeadlineMisses": inputDeadlineMisses,
                "presentations": presentations, "presentationFPS": Double(presentations) / duration,
                "uniquePresentedCameraFrames": presentedCameraIDs.count,
                "uniqueCameraFPS": Double(presentedCameraIDs.count) / duration,
                "uniquePresentedDepthFrames": presentedDepthIDs.count,
                "uniqueDepthFPS": Double(presentedDepthIDs.count) / duration,
                "successfulPredictionCallbacks": predictionCallbacks,
                "uniqueSuccessfulPredictions": predictedIDs.count,
                "predictionFPS": Double(predictedIDs.count) / duration,
                "presentationIntervalMilliseconds": Self.statistics(intervals),
                "predictionMilliseconds": Self.statistics(predictionMilliseconds),
                "renderGPUMilliseconds": Self.statistics(renderGPUMilliseconds),
                "renderTimestampStatusCounts":renderTimestampStatusCounts,
                "renderTimestampReliability":renderTimestampStatusCounts.isEmpty ? "unavailable" : renderTimestampStatusCounts.keys.allSatisfy{$0=="valid"} ? "observed-valid" : "incomplete-or-unreliable",
                "submittedWorkQueueCompletionWallMilliseconds":Self.statistics(submittedWorkQueueCompletionWallMilliseconds),
                "gpuStagesMilliseconds": stageGPUMilliseconds.mapValues(Self.statistics),
                "producerCompletionLatencyMilliseconds": Self.statistics(producerCompletionLatencyMilliseconds),
                "telemetryReadbackBytes": telemetryReadbackBytes,
                "sourceToPredictionMilliseconds": Self.statistics(sourceToPredictionMilliseconds),
                "sourceToPresentationMilliseconds": Self.statistics(sourceToPresentationMilliseconds),
                "depthAgeMilliseconds": Self.statistics(depthAgeMilliseconds)]
    }
    static func statistics(_ values: [Double]) -> [String: Any] {
        let sorted = values.filter { $0.isFinite && $0 >= 0 }.sorted()
        guard !sorted.isEmpty else { return ["samples": 0, "mean": NSNull(), "p50": NSNull(), "p95": NSNull(), "maximum": NSNull()] }
        return ["samples": sorted.count, "mean": sorted.reduce(0, +) / Double(sorted.count),
                "p50": percentile(sorted, 0.5), "p95": percentile(sorted, 0.95), "maximum": sorted.last!]
    }
    static func percentile(_ sorted: [Double], _ p: Double) -> Double {
        sorted[min(sorted.count - 1, max(0, Int(ceil(Double(sorted.count) * p)) - 1))]
    }
    private static func append(_ value: Double?, to array: inout [Double]) {
        if let value, value.isFinite, value >= 0 { array.append(value) }
    }
}
