import Foundation
import QuartzCore
import MetalKit
import UIKit
import CryptoKit
import Darwin
import simd

struct ReconstructBenchmarkVariant: Codable, Equatable {
    let pipeline: String
    let model: String
    var timing = "matched"
    var id: String { "\(pipeline)-\(model)-\(timing)" }
    static let all: [Self] = ["typegpu", "typegpuMetal"].flatMap { pipeline in
        ["depthartSmall", "depthartBase", "depthartLarge"].map { Self(pipeline: pipeline, model: $0) }
    } + [Self(pipeline: "coremlMetal", model: "daV2Small")]
}

/// Explicit launch-only 21-case device sweep. JS observes the normal registry
/// session and services its normal TypeGPU worker; no benchmark inference or
/// rendering implementation substitutes for the production pipeline.
@MainActor
final class ReconstructBenchmark: NSObject {
    struct Hooks {
        /// Resolve after applying configuration, without waiting for lazy model
        /// loading. Warmup supplies frames until a first relit output is shown.
        let configure: (ReconstructBenchmarkVariant, [LightState], UInt64) async throws -> Void
        let submit: (FramePacket) -> Void
        /// Stop accepting replay frames, then await CPU/ANE/JS/Metal work and
        /// native drawable ownership handoff before the next configuration.
        let drain: () async -> Void
        /// Flat counters or nested diagnostics; baseline and final values are
        /// both persisted, so missing counters are never represented as zero.
        let diagnostics: () -> [String: Any]
    }
    nonisolated static var enabled: Bool { ProcessInfo.processInfo.arguments.contains("-ReconstructBenchmark") }
    nonisolated static var captureEnabled: Bool { ProcessInfo.processInfo.arguments.contains("-ReconstructBenchmarkCapture") }
    /// Unverified hardware timestamp investigation is separate from a normal
    /// benchmark and must never change the normal app's render pass.
    nonisolated static var experimentalTimestampProbeEnabled:Bool {
        enabled && ProcessInfo.processInfo.arguments.contains("-ReconstructBenchmarkTimestampProbe")
    }
    nonisolated static var requestedReplayDirectory: URL? {
        let args = ProcessInfo.processInfo.arguments
        guard let index = args.firstIndex(of: "-ReconstructBenchmarkReplay"), args.indices.contains(index + 1) else { return nil }
        return URL(fileURLWithPath: args[index + 1], isDirectory: true)
    }
    private let outputDirectory: URL
    private let replay: ReconstructReplaySequence
    private let hooks: Hooks
    private let onProgress: ([String: Any]) -> Void
    private let duration: Double
    private let warmup: Double
    private let readyTimeout: Double
    private let variants: [ReconstructBenchmarkVariant]
    private let groups: [LampGroup]
    private var finalDrain: [String: Any] = [:]
    let runID: String
    private var link: CADisplayLink?
    private var phase: Phase?
    private var phaseCompletion: CheckedContinuation<Void, Never>?
    private var cancelled = false
    private var running = false
    private var finished = false
    private var rows: [[String: Any]] = []
    private var errors: [String] = []
    private var nextFrameID: UInt64 = 1
    private var runEpoch: UInt64 = 10_000
    private var currentIndex = 0
    private var currentVariant: ReconstructBenchmarkVariant?
    private var currentGroup: LampGroup?
    private var lastProgressSecond = -1
    private var createdAt = Date()
    private var diagnosticBaseline: [String: Any] = [:]
    private var samples = ReconstructBenchmarkSamples()
    private var environment: [[String: Any]] = []
    private var inputHash = SHA256()
    private var measuredInputIDs: Set<UInt64> = []
    private var warmupPrediction = false
    private var warmupRelitPresentation = false
    private var lastWarmupSeconds = 0.0
    private var configurationStarted = 0.0
    private var firstRelitMilliseconds: Double?
    private var warmupEnvironment: [[String: Any]] = []

    private struct Phase {
        let start: TimeInterval
        let duration: TimeInterval
        let measured: Bool
        var lastInputSlot = -1
    }
    private enum LampGroup: String, CaseIterable {
        case onePoint, threeMixed, eightArea
        var count: Int { switch self { case .onePoint: return 1; case .threeMixed: return 3; case .eightArea: return 8 } }
    }

    init(outputDirectory: URL, replay: ReconstructReplaySequence, hooks: Hooks,
         onProgress: @escaping ([String: Any]) -> Void = { _ in }) throws {
        self.outputDirectory = outputDirectory; self.replay = replay; self.hooks = hooks; self.onProgress = onProgress
        let args = ProcessInfo.processInfo.arguments
        func argument(_ flag: String, fallback: Double) -> Double {
            guard let i = args.firstIndex(of: flag), args.indices.contains(i + 1), let value = Double(args[i + 1]),
                  value.isFinite, value > 0 else { return fallback }
            return value
        }
        func selected<T>(_ values: [T], flag: String, name: (T) -> String) throws -> [T] {
            guard let index = args.firstIndex(of: flag) else { return values }
            guard args.indices.contains(index + 1) else { throw ReconstructReplayError.invalid("Missing selection for " + flag) }
            let names = Set(args[index + 1].split(separator: ",").map(String.init))
            let chosen = values.filter { names.contains(name($0)) }
            guard !chosen.isEmpty, chosen.count == names.count else {
                throw ReconstructReplayError.invalid("Unknown benchmark selection for " + flag)
            }
            return chosen
        }
        variants = try selected(ReconstructBenchmarkVariant.all, flag: "-ReconstructVariants") { $0.id }
        groups = try selected(LampGroup.allCases, flag: "-ReconstructLampGroups") { $0.rawValue }
        // A short explicit smoke run is labelled as such and cannot masquerade
        // as the required 60-second measurements in the JSON artifact.
        duration = argument("-ReconstructBenchmarkSeconds", fallback: 60)
        warmup = argument("-ReconstructBenchmarkWarmupSeconds", fallback: 5)
        readyTimeout = max(warmup, argument("-ReconstructBenchmarkReadyTimeoutSeconds", fallback: 120))
        if let i = args.firstIndex(of: "-ReconstructBenchmarkRunID"), args.indices.contains(i + 1) { runID = args[i + 1] }
        else { runID = UUID().uuidString.lowercased() }
        super.init()
        try FileManager.default.createDirectory(at: outputDirectory, withIntermediateDirectories: true)
        try save()
    }
    var resultURL: URL { outputDirectory.appendingPathComponent("performance.json") }
    var progress: [String: Any] {
        ["running": running, "finished": finished, "cancelled": cancelled, "runID": runID,
         "caseIndex": currentIndex, "caseCount": variants.count * groups.count,
         "variant": currentVariant?.id ?? "", "lampGroup": currentGroup?.rawValue ?? "",
         "phase": phase.map { $0.measured ? "measuring" : "warmup" } ?? "configuring",
         "elapsedSeconds": phase.map { max(0, CACurrentMediaTime() - $0.start) } ?? 0,
         "performanceJSON": resultURL.path]
    }
    func cancel() {
        cancelled = true; finishPhase()
    }
    func run() async {
        guard !running, !finished else { return }
        running = true
        let previousIdleTimerSetting = UIApplication.shared.isIdleTimerDisabled
        UIApplication.shared.isIdleTimerDisabled = true
        defer { UIApplication.shared.isIdleTimerDisabled = previousIdleTimerSetting }
        for variant in variants {
            for group in groups {
                guard !cancelled else { break }
                currentIndex += 1; currentVariant = variant; currentGroup = group; runEpoch += 1
                errors.removeAll(); environment.removeAll(); samples = ReconstructBenchmarkSamples()
                warmupPrediction = false; warmupRelitPresentation = false
                inputHash = SHA256(); lastProgressSecond = -1
                onProgress(progress)
                do {
                    await hooks.drain()
                    configurationStarted = CACurrentMediaTime()
                    firstRelitMilliseconds = nil
                    warmupEnvironment = [Self.environmentSample(elapsed: 0)]
                    let first = replay.packet(index: 0, id: 0, epoch: runEpoch, timestamp: CACurrentMediaTime())
                    try await hooks.configure(variant, Self.lamps(group: group, pose: first.geometry.cameraToWorld), runEpoch)
                    guard !cancelled else { break }
                    await executePhase(seconds: warmup, measured: false)
                    guard !cancelled else { break }
                    guard errors.isEmpty, warmupPrediction, warmupRelitPresentation else {
                        throw ReconstructReplayError.invalid(errors.isEmpty ? "No first relit output was presented during warmup." : errors.joined(separator: "; "))
                    }
                    samples = ReconstructBenchmarkSamples(); environment.removeAll(); inputHash = SHA256()
                    measuredInputIDs.removeAll(keepingCapacity: true)
                    diagnosticBaseline = hooks.diagnostics()
                    await executePhase(seconds: duration, measured: true)
                    let measured = measuredSeconds
                    var row: [String: Any] = ["variant": variant.id, "pipeline": variant.pipeline, "model": variant.model,
                                              "timing": variant.timing, "lampGroup": group.rawValue, "lampCount": group.count,
                                              "requestedSeconds": duration, "measuredSeconds": measured,
                                              "warmupSeconds": lastWarmupSeconds,
                                              "validMeasurement": samples.presentations > 0 && !samples.predictedIDs.isEmpty,
                                              "status": cancelled ? "cancelled" : errors.isEmpty ? "complete" : "completedWithErrors",
                                              "replaySHA256": replay.sha256, "inputTimelineSHA256": Self.digest(inputHash.finalize()),
                                              "inputTargetFPS": replay.targetFPS, "samples": samples.dictionary(seconds: measured),
                                              "environment": environment, "errors": errors,
                                              "diagnosticsBaseline": diagnosticBaseline, "diagnosticsFinal": hooks.diagnostics()]
                    if let firstRelitMilliseconds { row["firstRelitMilliseconds"] = firstRelitMilliseconds }
                    row["warmupEnvironment"] = warmupEnvironment
                    row["peakSampledLoadingFootprintBytes"] = warmupEnvironment.compactMap { ($0["physicalFootprintBytes"] as? NSNumber)?.uint64Value }.max()
                    row["copyAndBackingCounterDeltas"] = Self.counterDeltas(baseline: diagnosticBaseline, final: hooks.diagnostics())
                    rows.append(row)
                } catch {
                    rows.append(["variant": variant.id, "pipeline": variant.pipeline, "model": variant.model,
                                 "timing": variant.timing, "lampGroup": group.rawValue, "lampCount": group.count,
                                 "requestedSeconds": duration, "measuredSeconds": 0, "status": "configurationFailed",
                                 "error": error.localizedDescription, "replaySHA256": replay.sha256])
                }
                try? save(); onProgress(progress)
            }
        }
        finishPhase()
        finalDrain["before"] = hooks.diagnostics()
        await hooks.drain()
        finalDrain["after"] = hooks.diagnostics()
        finalDrain["environment"] = Self.environmentSample(elapsed: 0)
        running = false; finished = true
        try? save(); onProgress(progress)
    }

    /// The runtime forwards actual completed predictions here, not scheduled work.
    func recordPrediction(frame: FramePacket, milliseconds: Double) {
        guard let phase, frame.geometry.epoch == runEpoch, frame.geometry.timestamp >= phase.start else { return }
        if !phase.measured { warmupPrediction = true; return }
        samples.prediction(id: frame.geometry.id, milliseconds: milliseconds,
                           sourceAgeMilliseconds: max(0, CACurrentMediaTime() - frame.geometry.timestamp) * 1000)
    }
    /// Native Metal callers use drawable presentation callbacks. WebGPU callers
    /// report their real completed presentation receipt rather than a timer tick.
    func recordPresentation(frame: FramePacket, depthSource: FrameGeometry?, gpuMilliseconds: Double?,
                            presentedAt: TimeInterval = CACurrentMediaTime()) {
        guard let phase, frame.geometry.epoch == runEpoch else { return }
        if !phase.measured {
            if depthSource?.epoch == runEpoch, !warmupRelitPresentation {
                warmupRelitPresentation = true
                firstRelitMilliseconds = max(0, presentedAt - configurationStarted) * 1000
            }
            return
        }
        guard presentedAt >= phase.start else { return }
        let cameraID = frame.geometry.timestamp >= phase.start ? frame.geometry.id : nil
        let depth = depthSource.flatMap { $0.epoch == runEpoch && $0.timestamp >= phase.start ? $0 : nil }
        samples.presentation(cameraID: cameraID, depthID: depth?.id, time: presentedAt,
                             gpuMilliseconds: gpuMilliseconds,
                             sourceAgeMilliseconds: max(0, presentedAt - frame.geometry.timestamp) * 1000,
                             depthAgeMilliseconds: depth.map { max(0, presentedAt - $0.timestamp) * 1000 })
    }
    func recordFailure(_ message: String) {
        if errors.count < 32, !errors.contains(message) { errors.append(message) }
    }

    /// GPU command duration is separate from fence completion latency. Native
    /// surface commands and optional JS timestamp queries can both report here.
    func recordGPU(stage: String, frameID: UInt64, milliseconds: Double) {
        guard phase?.measured == true, measuredInputIDs.contains(frameID) else { return }
        samples.gpu(stage: stage, milliseconds: milliseconds)
    }
    /// Pure-Dawn render timestamps may arrive after presentation. Match the
    /// displayed camera frame and unique work ID, not the older depth source.
    func recordRenderGPU(workID:String,cameraFrameID:UInt64,milliseconds:Double){
        guard phase?.measured==true,measuredInputIDs.contains(cameraFrameID)else{return}
        samples.renderGPU(workID:workID,milliseconds:milliseconds)
    }
    func recordRenderTimestampStatus(workID:String,cameraFrameID:UInt64,status:String){
        guard phase?.measured==true,measuredInputIDs.contains(cameraFrameID)else{return}
        samples.renderTimestampStatus(workID:workID,status:status)
    }
    /// CPU wall time for encode+submit+all submitted GPU work, which may include
    /// model inference. It is never substituted for a render GPU duration.
    func recordQueueCompletionWall(workID:String,cameraFrameID:UInt64,milliseconds:Double){
        guard phase?.measured==true,measuredInputIDs.contains(cameraFrameID)else{return}
        samples.queueCompletionWall(workID:workID,milliseconds:milliseconds)
    }
    func recordTiming(frameID: UInt64, inferenceGPUMilliseconds: Double?,
                      producerCompletionLatencyMilliseconds: Double?, telemetryReadbackBytes: Int) {
        guard phase?.measured == true, measuredInputIDs.contains(frameID) else { return }
        if let milliseconds = inferenceGPUMilliseconds { samples.gpu(stage: "inference", milliseconds: milliseconds) }
        samples.producerTiming(milliseconds: producerCompletionLatencyMilliseconds, telemetryBytes: telemetryReadbackBytes)
    }

    private var measuredSeconds = 0.0
    private func executePhase(seconds: Double, measured: Bool) async {
        await withCheckedContinuation { continuation in
            phaseCompletion = continuation
            phase = Phase(start: CACurrentMediaTime(), duration: measured ? seconds : readyTimeout, measured: measured)
            lastProgressSecond = -1
            let link = CADisplayLink(target: self, selector: #selector(tick(_:)))
            link.preferredFrameRateRange = CAFrameRateRange(minimum: Float(replay.targetFPS), maximum: Float(replay.targetFPS), preferred: Float(replay.targetFPS))
            self.link = link; link.add(to: .main, forMode: .common)
        }
    }
    @objc private func tick(_ displayLink: CADisplayLink) {
        guard var current = phase else { return }
        let now = CACurrentMediaTime(), elapsed = max(0, now - current.start)
        if !current.measured {
            if !errors.isEmpty || (warmupPrediction && warmupRelitPresentation && elapsed >= warmup) {
                finishPhase(); return
            }
            if elapsed >= current.duration {
                recordFailure("First relit output readiness timeout (\(readyTimeout) seconds).")
                finishPhase(); return
            }
        }
        if cancelled || elapsed >= current.duration { measuredSeconds = elapsed; finishPhase(); return }
        let inputSlot = Int(floor(elapsed * replay.targetFPS))
        if inputSlot > current.lastInputSlot {
            let missed = max(0, inputSlot - current.lastInputSlot - 1)
            current.lastInputSlot = inputSlot; phase = current
            let frame = replay.packet(index: inputSlot, id: nextFrameID, epoch: runEpoch, timestamp: now)
            nextFrameID += 1
            if current.measured {
                samples.submitted += 1; samples.inputDeadlineMisses += missed
                measuredInputIDs.insert(frame.geometry.id)
                var words = SIMD2<UInt32>(UInt32(inputSlot), UInt32(inputSlot % replay.frameCount))
                withUnsafeBytes(of: &words) { inputHash.update(data: $0) }
            }
            hooks.submit(frame)
        }
        let second = Int(elapsed)
        if second != lastProgressSecond {
            lastProgressSecond = second
            if current.measured { environment.append(Self.environmentSample(elapsed: elapsed)) }
            else { warmupEnvironment.append(Self.environmentSample(elapsed: now - configurationStarted)) }
            onProgress(progress)
        }
    }
    private func finishPhase() {
        if let phase, phase.measured {
            measuredSeconds = max(0, CACurrentMediaTime() - phase.start)
            let expected = Int(ceil(min(measuredSeconds, phase.duration) * replay.targetFPS))
            samples.inputDeadlineMisses = max(samples.inputDeadlineMisses, expected - samples.submitted)
        } else if let phase {
            lastWarmupSeconds = max(0, CACurrentMediaTime() - phase.start)
        }
        link?.invalidate(); link = nil; phase = nil
        let completion = phaseCompletion; phaseCompletion = nil; completion?.resume()
    }
    private func save() throws {
        var system = utsname(); uname(&system)
        let machineCapacity = MemoryLayout.size(ofValue: system.machine)
        let machine = withUnsafePointer(to: &system.machine) {
            $0.withMemoryRebound(to: CChar.self, capacity: machineCapacity) { String(cString: $0) }
        }
        #if targetEnvironment(simulator)
        let physicalDevice = false
        #else
        let physicalDevice = true
        #endif
        let requiredSweepCompleted = physicalDevice && duration == 60 && rows.count == 21 && rows.allSatisfy {
            ($0["status"] as? String) == "complete" && ($0["validMeasurement"] as? Bool) == true && ($0["measuredSeconds"] as? Double ?? 0) >= 60
        }
        let report: [String: Any] = ["schema": "relight-reconstruct-performance-v1", "runID": runID, "createdAt": ISO8601DateFormatter().string(from: createdAt),
                                    "finished": finished, "cancelled": cancelled, "device": machine,
                                    "systemVersion": UIDevice.current.systemVersion, "systemName": UIDevice.current.systemName,
                                    "appVersion": Bundle.main.infoDictionary?["CFBundleShortVersionString"] ?? "",
                                    "build": Bundle.main.infoDictionary?["CFBundleVersion"] ?? "",
                                    "physicalDevice": physicalDevice, "required60SecondSweep": duration == 60,
                                    "requiredSweepCompleted": requiredSweepCompleted,
                                    "secondsPerCase": duration, "minimumWarmupSeconds": warmup, "readinessTimeoutSeconds": readyTimeout,
                                    "caseCount": variants.count * groups.count, "postDrain": finalDrain, "completedCaseCount": rows.count, "replay": replay.summary,
                                    "variants": variants.map { ["id": $0.id, "pipeline": $0.pipeline, "model": $0.model, "timing": $0.timing] },
                                    "lampGroups": groups.map { ["id": $0.rawValue, "count": $0.count] as [String: Any] },
                                    "measurementPolicy": ["input": "preloaded immutable NV12 replay at the recorded targetFPS (60Hz for synthetic); missed input deadlines counted",
                                                          "presentationFPS": "actual drawable presentation or completed WebGPU presentation receipts",
                                                          "uniqueFPS": "unique source frame IDs only; repeated display draws do not count as new depth",
                                                          "GPU": "measured GPU command timing; missing backend timing is null, never inferred from CPU wall time",
                                                          "temperature": "public iOS thermalState sampled once per second; Celsius unavailable through public API",
                                                          "memory": "task_vm_info physical footprint and resident bytes sampled once per second",
                                                          "copies": "fixture capture/load excluded; measured copy/backing counters from production runtime"],
                                    "runs": rows]
        let data = try JSONSerialization.data(withJSONObject: report, options: [.sortedKeys, .prettyPrinted])
        try data.write(to: resultURL, options: .atomic)
    }
    private static func counterDeltas(baseline: [String: Any], final: [String: Any]) -> [String: Any] {
        var result: [String: Any] = [:]
        for (key, value) in final {
            if let nested = value as? [String: Any] { result[key] = counterDeltas(baseline: baseline[key] as? [String: Any] ?? [:], final: nested) }
            else if let end = value as? NSNumber, let start = baseline[key] as? NSNumber {
                let lower = key.lowercased()
                if lower.contains("count") || lower.contains("bytes") || lower.contains("backing") || lower.contains("readback") || lower.contains("copies") || lower.contains("requests") || lower.contains("matches") || lower.contains("replacements") {
                    result[key] = max(0, end.doubleValue - start.doubleValue)
                }
            }
        }
        return result
    }
    private static func environmentSample(elapsed: Double) -> [String: Any] {
        var info = task_vm_info_data_t()
        var count = mach_msg_type_number_t(MemoryLayout<task_vm_info_data_t>.size / MemoryLayout<integer_t>.size)
        let status = withUnsafeMutablePointer(to: &info) {
            $0.withMemoryRebound(to: integer_t.self, capacity: Int(count)) { task_info(mach_task_self_, task_flavor_t(TASK_VM_INFO), $0, &count) }
        }
        let state = ProcessInfo.processInfo.thermalState
        let name: String
        switch state { case .nominal: name = "nominal"; case .fair: name = "fair"; case .serious: name = "serious"; case .critical: name = "critical"; @unknown default: name = "unknown" }
        return ["elapsedSeconds": elapsed, "thermalState": name, "thermalStateRaw": state.rawValue,
                "temperatureCelsius": NSNull(),
                "physicalFootprintBytes": status == KERN_SUCCESS ? info.phys_footprint as Any : NSNull(),
                "residentBytes": status == KERN_SUCCESS ? info.resident_size as Any : NSNull(),
                "lowPowerMode": ProcessInfo.processInfo.isLowPowerModeEnabled]
    }
    private static func digest(_ digest: SHA256.Digest) -> String { digest.map { String(format: "%02x", $0) }.joined() }
    private static func lamps(group: LampGroup, pose: simd_float4x4) -> [LightState] {
        let x = pose.columns.0, y = pose.columns.1, z = pose.columns.2
        let q = simd_quatf(simd_float3x3(columns: (SIMD3(x.x, x.y, x.z), SIMD3(y.x, y.y, y.z), SIMD3(z.x, z.y, z.z))))
        return (0..<group.count).map { index in
            let local: SIMD3<Float>
            if group == .eightArea { local = SIMD3((Float(index % 4) - 1.5) * 0.18, (Float(index / 4) - 0.5) * 0.2, -0.8) }
            else { local = SIMD3((Float(index) - Float(group.count - 1) * 0.5) * 0.25, 0.05, -0.8) }
            let world = pose * SIMD4(local, 1)
            var light = LightState(basePosition: SIMD3(world.x, world.y, world.z))
            light.id = UUID(uuidString: String(format: "BEE00000-0000-4000-8000-%012d", index + 1))!
            light.lightId = "benchmark-\(index)"; light.height = 0
            light.kind = group == .eightArea ? "area" : group == .threeMixed ? ["point", "spot", "area"][index] : "point"
            light.color = index % 2 == 0 ? SIMD3(1, 0.82, 0.63) : SIMD3(0.68, 0.82, 1)
            light.intensity = 1; light.softness = 0.5; light.coneAngleDeg = 60; light.areaWidth = 0.22; light.areaHeight = 0.16
            light.orientationQuat = [q.imag.x, q.imag.y, q.imag.z, q.real]
            return light
        }
    }
}

/// A real attached drawable lifecycle for launch-only benchmarks. A hidden or
/// detached MTKView can stop presenting and would produce misleading FPS. This
/// dedicated non-key window is removed when the registry closes the benchmark.
@MainActor
final class ReconstructBenchmarkViewHost {
    let view: MTKView
    private let window: UIWindow
    init(device: MTLDevice) throws {
        guard let scene = UIApplication.shared.connectedScenes.compactMap({ $0 as? UIWindowScene }).first(where: { $0.activationState == .foregroundActive || $0.activationState == .foregroundInactive }) else {
            throw ReconstructReplayError.invalid("A foreground UIWindowScene is required for real benchmark drawables.")
        }
        window = UIWindow(windowScene: scene)
        let controller = UIViewController(); controller.view.backgroundColor = .black
        view = MTKView(frame: scene.effectiveGeometry.coordinateSpace.bounds, device: device)
        view.autoresizingMask = [.flexibleWidth, .flexibleHeight]; view.colorPixelFormat = .bgra8Unorm
        view.depthStencilPixelFormat = .invalid; view.framebufferOnly = true; view.preferredFramesPerSecond = 60
        controller.view.addSubview(view); window.rootViewController = controller
        window.frame = scene.effectiveGeometry.coordinateSpace.bounds; window.windowLevel = .normal + 1; window.isHidden = false
        controller.view.frame = window.bounds; view.frame = controller.view.bounds
        controller.view.layoutIfNeeded(); view.layoutIfNeeded()
    }
    func close() { view.isPaused = true; view.delegate = nil; window.isHidden = true; window.rootViewController = nil }
}
