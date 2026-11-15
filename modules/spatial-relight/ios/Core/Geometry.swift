import Foundation
import simd

enum DepthTiming {
    static func minimumUpdateInterval(thermalState: ProcessInfo.ThermalState) -> TimeInterval {
        thermalState == .serious || thermalState == .critical ? 0.5 : 0.2
    }

    static func freshness(age: TimeInterval, thermalState: ProcessInfo.ThermalState = .nominal) -> Float {
        guard age.isFinite, age >= 0 else { return 0 }
        // Age starts at camera capture, before inference, fitting and mesh upload.
        // Allow the scheduled interval plus processing time before fading.
        let fadeStart = max(0.5, minimumUpdateInterval(thermalState: thermalState) + 0.3)
        return Float(max(0, min(1, 1 - (age - fadeStart) / 0.15)))
    }
}

enum GeometryError: Error, LocalizedError {
    case invalidInput
    case calibrationUnavailable
    case insufficientCalibration
    case inconsistentCalibration
    case emptySurface
    case insufficientDepthVariation

    func guidance(manualLocked: Bool, sensorDepth: Bool = false) -> String {
        let reason: String
        switch self {
        case .invalidInput: reason = "深度数据或同帧相机参数无效。"
        case .calibrationUnavailable: reason = "当前没有可验证的可见平面。"
        case .insufficientCalibration: reason = "该区域的可靠深度或投影支持不足。"
        case .inconsistentCalibration: reason = "模型深度与 AR 平面拟合不一致。"
        case .insufficientDepthVariation: reason = "V2 校准区域的远近跨度不足。"
        case .emptySurface: reason = "当前深度没有连续可用表面。"
        }
        if sensorDepth { return reason + "等待传感器数据恢复。" }
        return reason + (manualLocked ? "请对准锁定区域并避开遮挡，或在校准页解除锁定。" : "正在自动寻找其他可见平面，请缓慢扫向有纹理、无遮挡的区域。")
    }

    var errorDescription: String? {
        switch self {
        case .invalidInput: return "深度数据或相机参数无效。"
        case .calibrationUnavailable: return "请先在稳定跟踪的平面上选择校准区域。"
        case .insufficientCalibration: return "校准区域的可靠深度不足，请靠近并完整拍摄所选平面。"
        case .inconsistentCalibration: return "深度与所选平面不一致，请避开遮挡后重新校准。"
        case .insufficientDepthVariation: return "深度校准需要不同距离：请斜拍无遮挡桌面或地面，不要正对平面。"
        case .emptySurface: return "当前深度没有可用于补光的连续表面。"
        }
    }
}

enum Geometry {
    private static let minimumSamples = 32
    private static let maximumResidual: Float = 0.15

    /// Camera image pixels use +Y down / +Z forward. ARKit uses +Y up / -Z forward.
    static func unproject(pixel: SIMD2<Float>, axialDepth: Float,
                          geometry: FrameGeometry) -> SIMD3<Float>? {
        guard let camera = Camera(geometry), axialDepth.isFinite, axialDepth > 0 else { return nil }
        return camera.worldPoint(pixel: pixel, depth: axialDepth)
    }

    static func project(world: SIMD3<Float>, geometry: FrameGeometry) -> SIMD2<Float>? {
        guard let camera = Camera(geometry), finite(world) else { return nil }
        let local = camera.worldToCamera * SIMD4(world, 1)
        let cv = SIMD3(local.x, -local.y, -local.z)
        guard cv.z > 0.0001 else { return nil }
        let image = geometry.intrinsics * cv
        guard finite(image), abs(image.z) > 0.0001 else { return nil }
        return SIMD2(image.x, image.y) / image.z
    }

    /// The result is axial Z in meters, not the Euclidean ray length.
    static func planeAxialDepth(pixel: SIMD2<Float>, geometry: FrameGeometry,
                                patch: CalibrationPatch) -> Float? {
        guard let camera = Camera(geometry), valid(patch) else { return nil }
        return planeSample(pixel: pixel, camera: camera, patch: patch)?.depth
    }

    /// Freeze full-strength geometry for 500 ms, then remove stale relighting by 650 ms.
    static func freshness(age: TimeInterval) -> Float {
        DepthTiming.freshness(age: age)
    }

    static func makeSnapshot(frame: FramePacket, raw: RawDepth, modelVersion: String,
                             inferenceMilliseconds: Double, profiler: PipelineProfiler? = nil) throws -> DepthSnapshot {
        try makeSnapshot(geometry: frame.geometry, calibration: frame.calibration,
                         trackingNormal: frame.trackingNormal, raw: raw,
                         modelVersion: modelVersion, inferenceMilliseconds: inferenceMilliseconds, profiler: profiler)
    }

    struct Prepared {
        let geometry: FrameGeometry
        let raw: RawDepth
        fileprivate let camera: Camera
        let support: [Float]
        let disparityRange: Float
    }
    struct Fit { let scale: Float; let shift: Float; let residual: Float }

    /// Full-image support and range statistics run once per inference, independent of candidate count.
    static func prepare(geometry: FrameGeometry, raw: RawDepth) throws -> Prepared {
        guard raw.width >= 3, raw.height >= 3, raw.width <= 4096, raw.height <= 4096,
              raw.values.count == raw.width * raw.height,
              (raw.semantics == .affineDisparity ? (raw.validity?.count ?? raw.confidence.count) == raw.values.count : raw.confidence.count == raw.values.count),
              finite(raw.modelToImage), abs(simd_determinant(raw.modelToImage)) > 0.000001,
              let camera = Camera(geometry) else { throw GeometryError.invalidInput }
        var support = [Float](repeating: 0, count: raw.values.count)
        if raw.semantics == .affineDisparity {
            for index in support.indices {
                guard (raw.validity?[index] ?? (raw.confidence[index] > 0)), raw.values[index].isFinite,
                      let pixel = imagePixel(x: index % raw.width, y: index / raw.width, transform: raw.modelToImage),
                      camera.contains(pixel: pixel) else { continue }
                // Binary geometric support, never a fabricated model confidence score.
                support[index] = 1
            }
        } else {
            // DA3 confidence is a positive score, not a calibrated probability in [0, 1].
            let scores = raw.confidence.indices.compactMap { index -> Float? in
                let depth = raw.values[index], score = raw.confidence[index]
                guard let pixel = imagePixel(x: index % raw.width, y: index / raw.width, transform: raw.modelToImage),
                      camera.contains(pixel: pixel) else { return nil }
                return depth.isFinite && depth > 0 && score.isFinite && score > 0 ? score : nil
            }.sorted()
            guard scores.count >= minimumSamples else { throw GeometryError.insufficientCalibration }
            let threshold = percentile(scores, 0.20)
            let highScore = percentile(scores, 0.90)
            let scoreRange = highScore - threshold
            for index in support.indices {
                let score = raw.confidence[index], depth = raw.values[index]
                guard score.isFinite, score > 0, score >= threshold,
                      depth.isFinite, depth > 0,
                      let pixel = imagePixel(x: index % raw.width, y: index / raw.width, transform: raw.modelToImage),
                      camera.contains(pixel: pixel) else { continue }
                support[index] = scoreRange > 0.000001
                    ? 0.25 + 0.75 * min(1, max(0, (score - threshold) / scoreRange)) : 1
            }
        }

        var disparityRange: Float = 0
        if raw.semantics == .affineDisparity {
            // Bound range estimation independently of image resolution. DA3 never pays
            // for disparity statistics or changes its existing continuity criterion.
            let disparities = stride(from: 0, to: raw.values.count, by: max(1, raw.values.count / 2048))
                .filter { support[$0] > 0 }.map { raw.values[$0] }.sorted()
            if !disparities.isEmpty { disparityRange = percentile(disparities, 0.95) - percentile(disparities, 0.05) }
        }
        return Prepared(geometry: geometry, raw: raw, camera: camera, support: support, disparityRange: disparityRange)
    }

    static func fit(_ prepared: Prepared, patch: CalibrationPatch, trackingNormal: Bool = true,
                    profiler: PipelineProfiler? = nil) throws -> Fit {
        let span = profiler?.begin(.calibration, frame: prepared.geometry)
        defer { if let span { profiler?.end(span) } }
        guard trackingNormal, valid(patch) else { throw GeometryError.calibrationUnavailable }
        let raw = prepared.raw, camera = prepared.camera, support = prepared.support
        struct Sample {
            let ratio: Float
            let relativeDepth: Float
            let target: Float
            let bin: Int
        }
        let disparityRange = prepared.disparityRange
        var samples: [Sample] = []
        var projectedSamples = 0
        let bounds = calibrationBounds(patch: patch, geometry: prepared.geometry, raw: raw)
        for y in bounds.y {
            for x in bounds.x {
                guard let pixel = imagePixel(x: x, y: y, transform: raw.modelToImage),
                      let plane = planeSample(pixel: pixel, camera: camera, patch: patch) else { continue }
                projectedSamples += 1
                let index = y * raw.width + x
                guard support[index] > 0, locallyContinuous(x: x, y: y, raw: raw, support: support, disparityRange: disparityRange) else { continue }
                let ratio = raw.semantics == .affineDisparity ? 1 : plane.depth / raw.values[index]
                guard ratio.isFinite, ratio > 0 else { continue }
                samples.append(Sample(ratio: ratio, relativeDepth: raw.values[index],
                                      target: plane.depth, bin: plane.bin))
            }
        }
        guard samples.count >= minimumSamples, projectedSamples > 0,
              Float(samples.count) / Float(projectedSamples) >= 0.55 else {
            throw GeometryError.insufficientCalibration
        }
        let scale: Float, shift: Float, residual: Float
        if raw.semantics == .affineDisparity {
            let fitted = try fitDisparity(samples: samples.map { ($0.relativeDepth, $0.target, $0.bin) })
            scale = fitted.scale; shift = fitted.shift; residual = fitted.residual
        } else {
            let initialScale = median(samples.map(\.ratio))
            let inliers = samples.filter { abs(initialScale * $0.relativeDepth - $0.target) / $0.target <= maximumResidual }
            guard inliers.count >= minimumSamples, Float(inliers.count) / Float(samples.count) >= 0.65,
                  Set(inliers.map(\.bin)).count >= 6 else { throw GeometryError.inconsistentCalibration }
            scale = median(inliers.map(\.ratio)); shift = 0
            residual = percentile(inliers.map { abs(scale * $0.relativeDepth - $0.target) / $0.target }.sorted(), 0.90)
            guard scale.isFinite, scale > 0, residual <= maximumResidual else {
                throw GeometryError.inconsistentCalibration
            }
        }

        return Fit(scale: scale, shift: shift, residual: residual)
    }

    /// Conservative projected patch bounds; perspective extrema are corners when all corners are in front.
    static func calibrationBounds(patch: CalibrationPatch, geometry: FrameGeometry, raw: RawDepth)
        -> (x: Range<Int>, y: Range<Int>) {
        let imageToModel = simd_inverse(raw.modelToImage)
        var points: [SIMD2<Float>] = []
        for u: Float in [-1,1] { for v: Float in [-1,1] {
            let world = patch.center + patch.tangent * (u * patch.halfExtent) + patch.bitangent * (v * patch.halfExtent)
            guard let pixel = project(world: world, geometry: geometry) else { return (1..<(raw.width-1),1..<(raw.height-1)) }
            let mapped = imageToModel * SIMD3(pixel.x,pixel.y,1)
            guard finite(mapped), abs(mapped.z) > 0.00001 else { return (1..<(raw.width-1),1..<(raw.height-1)) }
            points.append(SIMD2(mapped.x,mapped.y)/mapped.z)
        }}
        func range(_ values: [Float], limit: Int) -> Range<Int> {
            let minimum = max(1,min(Float(limit-1),values.min()!-1))
            let maximum = max(1,min(Float(limit-1),values.max()!+2))
            let low = Int(floor(minimum))
            let high = max(low,Int(ceil(maximum)))
            return low..<high
        }
        return (range(points.map(\.x),limit:raw.width),range(points.map(\.y),limit:raw.height))
    }

    static func finish(_ prepared: Prepared, fit: Fit, modelVersion: String,
                       inferenceMilliseconds: Double, profiler: PipelineProfiler? = nil,
                       previous: DepthSnapshot? = nil) throws -> DepthSnapshot {
        let geometry = prepared.geometry, raw = prepared.raw, camera = prepared.camera
        let scale = fit.scale, shift = fit.shift, residual = fit.residual
        var support = prepared.support
        var metricDepth = [Float](repeating: 0, count: support.count)
        for index in metricDepth.indices where support[index] > 0 {
            let mapped = raw.values[index] * scale + shift
            let depth = raw.semantics == .affineDisparity ? (mapped > 0 ? 1 / mapped : 0) : mapped
            if depth.isFinite && depth >= 0.05 && depth <= 50 {
                metricDepth[index] = depth
            } else {
                support[index] = 0
            }
        }
        if let previous, previous.modelVersion == modelVersion {
            stabilizeDepth(&metricDepth, prepared: prepared, previous: previous)
        }
        let span = profiler?.begin(.mesh, frame: geometry)
        defer { if let span { profiler?.end(span) } }
        let mesh = makeMesh(depth: metricDepth, confidence: support, width: raw.width,
                            height: raw.height, modelToImage: raw.modelToImage, camera: camera)
        guard !mesh.indices.isEmpty else { throw GeometryError.emptySurface }
        return DepthSnapshot(source: geometry, width: raw.width, height: raw.height,
                             metricDepth: metricDepth, confidence: support,
                             modelToImage: raw.modelToImage, scale: scale, calibrationResidual: residual,
                             vertices: mesh.vertices, indices: mesh.indices, modelVersion: modelVersion,
                             inferenceMilliseconds: inferenceMilliseconds, calibrationShift: shift)
    }

    /// Blend the same reprojected surface. Disocclusions and missing current
    /// measurements retain the new frame; history never fills geometric holes.
    static func stabilizeDepth(_ depth: inout [Float], prepared: Prepared, previous: DepthSnapshot) {
        let geometry = prepared.geometry, raw = prepared.raw
        let age = geometry.timestamp - previous.source.timestamp
        guard geometry.epoch == previous.source.epoch, age > 0, age < 0.8,
              previous.width == raw.width, previous.height == raw.height,
              previous.metricDepth.count == depth.count, previous.confidence.count == depth.count,
              finite(previous.modelToImage), abs(simd_determinant(previous.modelToImage)) > 0.000001,
              let oldCamera = Camera(previous.source) else { return }
        let oldFromCurrent = oldCamera.worldToCamera * geometry.cameraToWorld
        let currentFromOld = simd_inverse(oldFromCurrent)
        let oldModelFromImage = simd_inverse(previous.modelToImage)
        for index in depth.indices where prepared.support[index] > 0 && depth[index] > 0 {
            guard let pixel = imagePixel(x: index % raw.width, y: index / raw.width, transform: raw.modelToImage) else { continue }
            let ray = prepared.camera.inverseIntrinsics * SIMD3(pixel, 1)
            let current = SIMD4(ray.x / ray.z * depth[index], -ray.y / ray.z * depth[index], -depth[index], 1)
            let old = oldFromCurrent * current
            let expected = -old.z
            guard expected > 0 else { continue }
            let projected = previous.source.intrinsics * SIMD3(old.x, -old.y, expected)
            let image = projected / projected.z
            let model = oldModelFromImage * SIMD3(image.x, image.y, 1)
            let x = model.x / model.z, y = model.y / model.z
            guard x.isFinite, y.isFinite, x >= 0, y >= 0,
                  x < Float(previous.width - 1), y < Float(previous.height - 1) else { continue }
            let ix = Int(x), iy = Int(y), fx = x - Float(ix), fy = y - Float(iy)
            var oldDepth: Float = 0, total: Float = 0
            for dy in 0...1 { for dx in 0...1 {
                let tap = (iy + dy) * previous.width + ix + dx
                let z = previous.metricDepth[tap]
                guard previous.confidence[tap] > 0, z.isFinite, z > 0,
                      abs(z - expected) < max(0.025, expected * 0.04) else { continue }
                let weight = (dx == 0 ? 1 - fx : fx) * (dy == 0 ? 1 - fy : fy)
                oldDepth += weight * z; total += weight
            } }
            guard total > 0.99 else { continue }
            oldDepth /= total
            let oldRay = oldCamera.inverseIntrinsics * SIMD3(image.x, image.y, 1)
            let oldPoint = SIMD4(oldRay.x / oldRay.z * oldDepth, -oldRay.y / oldRay.z * oldDepth, -oldDepth, 1)
            let historicalDepth = -(currentFromOld * oldPoint).z
            guard historicalDepth.isFinite, historicalDepth > 0 else { continue }
            let motion = min(1, max(0, (abs(oldDepth - expected) / expected - 0.02) / 0.02))
            let alpha: Float = 0.32 + 0.48 * motion * motion * (3 - 2 * motion)
            depth[index] += (historicalDepth - depth[index]) * (1 - alpha)
        }
    }


    /// Separate from pixel buffers so geometric invariants can be tested on macOS.
    static func makeSnapshot(geometry: FrameGeometry, calibration: CalibrationPatch?,
                             trackingNormal: Bool = true, raw: RawDepth, modelVersion: String,
                             inferenceMilliseconds: Double = 0, profiler: PipelineProfiler? = nil) throws -> DepthSnapshot {
        if raw.semantics == .metricDepth {
        guard raw.width >= 3, raw.height >= 3, raw.width <= 4096, raw.height <= 4096,
              raw.values.count == raw.width * raw.height,
              (raw.semantics == .affineDisparity ? (raw.validity?.count ?? raw.confidence.count) == raw.values.count : raw.confidence.count == raw.values.count),
              finite(raw.modelToImage), abs(simd_determinant(raw.modelToImage)) > 0.000001,
              let camera = Camera(geometry) else { throw GeometryError.invalidInput }
            guard trackingNormal else { throw GeometryError.calibrationUnavailable }
            var depths = raw.values, support = raw.confidence
            for i in depths.indices where !depths[i].isFinite || !(0.05...50).contains(depths[i]) || !support[i].isFinite || support[i] <= 0 {
                depths[i] = 0; support[i] = 0
            }
            let mesh = makeMesh(depth: depths, confidence: support, width: raw.width, height: raw.height, modelToImage: raw.modelToImage, camera: camera)
            guard !mesh.indices.isEmpty else { throw GeometryError.emptySurface }
            return DepthSnapshot(source: geometry, width: raw.width, height: raw.height, metricDepth: depths,
                confidence: support, modelToImage: raw.modelToImage, scale: 1, calibrationResidual: 0,
                vertices: mesh.vertices, indices: mesh.indices, modelVersion: modelVersion, inferenceMilliseconds: inferenceMilliseconds)
        }
        guard let patch = calibration else { throw GeometryError.calibrationUnavailable }
        let prepared = try prepare(geometry: geometry, raw: raw)
        let fitted = try fit(prepared, patch: patch, trackingNormal: trackingNormal, profiler: profiler)
        return try finish(prepared, fit: fitted, modelVersion: modelVersion, inferenceMilliseconds: inferenceMilliseconds, profiler: profiler)
    }

    /// Fit 1/Z = a * disparity + b. A frontal constant-depth plane cannot identify both a and b.
    private static func fitDisparity(samples: [(x: Float, z: Float, bin: Int)]) throws
        -> (scale: Float, shift: Float, residual: Float) {
        let targets = samples.map { 1 / $0.z }.sorted()
        let targetRange = percentile(targets, 0.90) - percentile(targets, 0.10)
        guard targetRange > 0.08 * median(targets) else { throw GeometryError.insufficientDepthVariation }
        // Bounded deterministic RANSAC over spatially distributed samples.
        let step = max(1, samples.count / 128)
        let probes = Array(samples.enumerated().filter { $0.offset % step == 0 }.prefix(128).map(\.element))
        var best: (a: Float, b: Float, count: Int, error: Float)?
        for i in probes.indices {
            let first = probes[i], second = probes[(i * 37 + 23) % probes.count]
            let dx = second.x - first.x, dy = 1 / second.z - 1 / first.z
            guard abs(dx) > 0.00001, abs(dy) > targetRange * 0.25 else { continue }
            let a = dy / dx, b = 1 / first.z - a * first.x
            guard a.isFinite, a > 0, b.isFinite else { continue }
            var count = 0; var error: Float = 0
            for probe in probes {
                let inverse = a * probe.x + b
                let e = inverse > 0 ? abs(1 / inverse - probe.z) / probe.z : .infinity
                if e < 0.05 { count += 1; error += e }
            }
            if best == nil || count > best!.count || (count == best!.count && error < best!.error) {
                best = (a, b, count, error)
            }
        }
        guard let best else { throw GeometryError.inconsistentCalibration }
        let inliers = samples.filter {
            let inverse = best.a * $0.x + best.b
            return inverse > 0 && abs(1 / inverse - $0.z) / $0.z < 0.05
        }
        guard inliers.count >= minimumSamples, Float(inliers.count) / Float(samples.count) >= 0.65,
              Set(inliers.map(\.bin)).count >= 6 else { throw GeometryError.inconsistentCalibration }
        // Centered Double least squares avoids cancellation with a large disparity offset.
        let meanX = inliers.reduce(0.0) { $0 + Double($1.x) } / Double(inliers.count)
        let meanY = inliers.reduce(0.0) { $0 + 1 / Double($1.z) } / Double(inliers.count)
        var covariance = 0.0, variance = 0.0
        for sample in inliers {
            let x = Double(sample.x) - meanX
            variance += x * x; covariance += x * (1 / Double(sample.z) - meanY)
        }
        guard variance > 1e-10 else { throw GeometryError.insufficientDepthVariation }
        let a = Float(covariance / variance), b = Float(meanY - Double(a) * meanX)
        let residual = percentile(inliers.map {
            let inverse = a * $0.x + b
            return inverse > 0 ? abs(1 / inverse - $0.z) / $0.z : Float.infinity
        }.sorted(), 0.90)
        guard a.isFinite, a > 0, b.isFinite, residual <= 0.05 else { throw GeometryError.inconsistentCalibration }
        return (a, b, residual)
    }

    fileprivate struct Camera {
        let inverseIntrinsics: simd_float3x3
        let cameraToWorld: simd_float4x4
        let worldToCamera: simd_float4x4
        let origin: SIMD3<Float>
        let imageSize: SIMD2<Float>

        init?(_ geometry: FrameGeometry) {
            guard geometry.imageWidth > 0, geometry.imageHeight > 0, finite(geometry.intrinsics),
                  finite(geometry.cameraToWorld), abs(simd_determinant(geometry.intrinsics)) > 0.000001,
                  abs(simd_determinant(geometry.cameraToWorld)) > 0.000001 else { return nil }
            inverseIntrinsics = simd_inverse(geometry.intrinsics)
            cameraToWorld = geometry.cameraToWorld
            worldToCamera = simd_inverse(geometry.cameraToWorld)
            imageSize = SIMD2(Float(geometry.imageWidth), Float(geometry.imageHeight))
            origin = SIMD3(geometry.cameraToWorld.columns.3.x,
                           geometry.cameraToWorld.columns.3.y, geometry.cameraToWorld.columns.3.z)
        }

        func worldRay(pixel: SIMD2<Float>) -> SIMD3<Float>? {
            guard contains(pixel: pixel) else { return nil }
            let ray = inverseIntrinsics * SIMD3(pixel.x, pixel.y, 1)
            guard finite(ray), ray.z > 0.000001 else { return nil }
            let cv = ray / ray.z
            let world = cameraToWorld * SIMD4(cv.x, -cv.y, -1, 0)
            let direction = SIMD3(world.x, world.y, world.z)
            return finite(direction) ? direction : nil
        }

        func contains(pixel: SIMD2<Float>) -> Bool {
            pixel.x.isFinite && pixel.y.isFinite && pixel.x >= -0.5 && pixel.y >= -0.5 &&
                pixel.x < imageSize.x - 0.5 && pixel.y < imageSize.y - 0.5
        }

        func worldPoint(pixel: SIMD2<Float>, depth: Float) -> SIMD3<Float>? {
            guard let ray = worldRay(pixel: pixel) else { return nil }
            let point = origin + ray * depth
            return finite(point) ? point : nil
        }
    }

    private static func planeSample(pixel: SIMD2<Float>, camera: Camera,
                                    patch: CalibrationPatch) -> (depth: Float, bin: Int)? {
        guard let ray = camera.worldRay(pixel: pixel) else { return nil }
        let denominator = simd_dot(patch.normal, ray)
        guard abs(denominator) > 0.1 * simd_length(ray) else { return nil }
        let depth = simd_dot(patch.normal, patch.center - camera.origin) / denominator
        guard depth.isFinite, depth >= 0.05, depth <= 50 else { return nil }
        let offset = camera.origin + ray * depth - patch.center
        let u = simd_dot(offset, patch.tangent) / patch.halfExtent
        let v = simd_dot(offset, patch.bitangent) / patch.halfExtent
        guard abs(u) <= 1, abs(v) <= 1 else { return nil }
        let bx = min(2, max(0, Int((u + 1) * 1.5)))
        let by = min(2, max(0, Int((v + 1) * 1.5)))
        return (depth, by * 3 + bx)
    }

    private static func locallyContinuous(x: Int, y: Int, raw: RawDepth, support: [Float], disparityRange: Float) -> Bool {
        let center = raw.values[y * raw.width + x]
        for (dx, dy) in [(1, 0), (-1, 0), (0, 1), (0, -1)] {
            let neighbor = raw.values[(y + dy) * raw.width + x + dx]
            if raw.semantics == .affineDisparity {
                guard support[(y + dy) * raw.width + x + dx] > 0,
                      abs(neighbor - center) <= max(0.00001, 0.15 * disparityRange) else { return false }
            } else {
                guard neighbor.isFinite, neighbor > 0,
                      abs(neighbor - center) <= 0.15 * min(center, neighbor) else { return false }
            }
        }
        return true
    }

    private static func makeMesh(depth: [Float], confidence: [Float], width: Int, height: Int,
                                 modelToImage: simd_float3x3, camera: Camera)
        -> (vertices: [SurfaceVertex], indices: [UInt32]) {
        var xs = Array(stride(from: 0, to: width, by: 2))
        var ys = Array(stride(from: 0, to: height, by: 2))
        if xs.last != width - 1 { xs.append(width - 1) }
        if ys.last != height - 1 { ys.append(height - 1) }
        let columns = xs.count
        var vertices = [SurfaceVertex](repeating: SurfaceVertex(position: .zero, normal: .zero),
                                       count: xs.count * ys.count)
        var depths = [Float](repeating: 0, count: vertices.count)
        for (gy, y) in ys.enumerated() {
            for (gx, x) in xs.enumerated() {
                let pixelIndex = y * width + x, index = gy * columns + gx
                guard confidence[pixelIndex] > 0, depth[pixelIndex] > 0,
                      let pixel = imagePixel(x: x, y: y, transform: modelToImage),
                      let point = camera.worldPoint(pixel: pixel, depth: depth[pixelIndex]) else { continue }
                vertices[index].position = SIMD4(point, 1)
                depths[index] = depth[pixelIndex]
            }
        }
        func continuous(_ a: Int, _ b: Int) -> Bool {
            depths[a] > 0 && depths[b] > 0 &&
                abs(depths[a] - depths[b]) <= max(0.03, 0.08 * min(depths[a], depths[b]))
        }
        func point(_ i: Int) -> SIMD3<Float> {
            SIMD3(vertices[i].position.x, vertices[i].position.y, vertices[i].position.z)
        }
        var indices: [UInt32] = []
        indices.reserveCapacity((xs.count - 1) * (ys.count - 1) * 6)
        var normalSums = [SIMD3<Float>](repeating: .zero, count: vertices.count)
        func appendTriangle(_ a: Int, _ b: Int, _ c: Int) {
            guard continuous(a, b), continuous(a, c), continuous(b, c) else { return }
            var normal = simd_cross(point(b) - point(a), point(c) - point(a))
            guard finite(normal), simd_length_squared(normal) > 1e-14 else { return }
            var second = b, third = c
            if simd_dot(normal, camera.origin - point(a)) < 0 {
                normal = -normal
                second = c
                third = b
            }
            indices.append(contentsOf: [UInt32(a), UInt32(second), UInt32(third)])
            normalSums[a] += normal
            normalSums[b] += normal
            normalSums[c] += normal
        }
        for gy in 0..<(ys.count - 1) {
            for gx in 0..<(xs.count - 1) {
                let a = gy * columns + gx, b = a + 1, c = a + columns, d = c + 1
                let start = indices.count
                appendTriangle(a, b, c)
                appendTriangle(b, d, c)
                // A missing corner on the shared diagonal rejects both faces, even
                // when the other three vertices belong to one continuous surface.
                if indices.count == start && continuous(a, d) {
                    appendTriangle(a, b, d)
                    appendTriangle(a, d, c)
                }
            }
        }
        for index in vertices.indices where simd_length_squared(normalSums[index]) > 1e-14 {
            vertices[index].normal = SIMD4(simd_normalize(normalSums[index]), 0)
        }
        return (vertices, indices)
    }

    private static func imagePixel(x: Int, y: Int, transform: simd_float3x3) -> SIMD2<Float>? {
        let value = transform * SIMD3(Float(x), Float(y), 1)
        guard finite(value), abs(value.z) > 0.000001 else { return nil }
        return SIMD2(value.x, value.y) / value.z
    }

    private static func valid(_ patch: CalibrationPatch) -> Bool {
        guard finite(patch.center), finite(patch.normal), finite(patch.tangent), finite(patch.bitangent),
              patch.halfExtent.isFinite, patch.halfExtent > 0 else { return false }
        let axes = [patch.normal, patch.tangent, patch.bitangent]
        return axes.allSatisfy { abs(simd_length($0) - 1) < 0.01 } &&
            abs(simd_dot(axes[0], axes[1])) < 0.01 &&
            abs(simd_dot(axes[0], axes[2])) < 0.01 &&
            abs(simd_dot(axes[1], axes[2])) < 0.01
    }

    private static func finite(_ value: SIMD3<Float>) -> Bool { value.x.isFinite && value.y.isFinite && value.z.isFinite }
    private static func finite(_ value: SIMD4<Float>) -> Bool { value.x.isFinite && value.y.isFinite && value.z.isFinite && value.w.isFinite }
    private static func finite(_ matrix: simd_float3x3) -> Bool { finite(matrix.columns.0) && finite(matrix.columns.1) && finite(matrix.columns.2) }
    private static func finite(_ matrix: simd_float4x4) -> Bool { finite(matrix.columns.0) && finite(matrix.columns.1) && finite(matrix.columns.2) && finite(matrix.columns.3) }
    private static func median(_ values: [Float]) -> Float { percentile(values.sorted(), 0.5) }
    private static func percentile(_ sorted: [Float], _ fraction: Float) -> Float {
        sorted[min(sorted.count - 1, max(0, Int(Float(sorted.count - 1) * fraction)))]
    }
}

/// ARKit supplies a convex boundary in plane-local X/Z coordinates.
enum CalibrationFootprint {
    static let halfExtent: Float = 0.18
    static let tapTolerance: Float = 0.08

    /// Intersect the inward half-planes where an axis-aligned square fits.
    static func selectableCenters(in boundary: [SIMD2<Float>]) -> [SIMD2<Float>] {
        guard boundary.count >= 3 else { return [] }
        var signedArea: Float = 0
        var previous = boundary.last!
        for point in boundary {
            signedArea += previous.x * point.y - previous.y * point.x
            previous = point
        }
        guard abs(signedArea) > 0.000001 else { return [] }
        let winding: Float = signedArea > 0 ? 1 : -1
        var result = boundary
        var start = boundary.last!
        for end in boundary {
            let edge = end - start
            let inward = SIMD2(-edge.y, edge.x) * winding
            let offset = halfExtent * (abs(inward.x) + abs(inward.y))
            defer { start = end }
            guard let last = result.last else { return [] }
            var clipped = [SIMD2<Float>]()
            var a = last
            var da = simd_dot(inward, a - start) - offset
            for b in result {
                let db = simd_dot(inward, b - start) - offset
                if (da < 0) != (db < 0) {
                    clipped.append(a + (b - a) * (da / (da - db)))
                }
                if db >= 0 { clipped.append(b) }
                a = b
                da = db
            }
            result = clipped
        }
        return result
    }

    static func center(near tap: SIMD2<Float>, in region: [SIMD2<Float>]) -> SIMD2<Float>? {
        guard var a = region.last else { return nil }
        var twiceArea: Float = 0
        var positive = false
        var negative = false
        var closest = a
        var best = Float.infinity
        for b in region {
            twiceArea += a.x * b.y - a.y * b.x
            let edge = b - a
            let delta = tap - a
            let side = edge.x * delta.y - edge.y * delta.x
            positive = positive || side > 0
            negative = negative || side < 0
            let lengthSquared = simd_length_squared(edge)
            let t = lengthSquared > 0 ? min(1, max(0, simd_dot(delta, edge) / lengthSquared)) : 0
            let point = a + t * edge
            let distance = simd_distance_squared(tap, point)
            if distance < best { closest = point; best = distance }
            a = b
        }
        if abs(twiceArea) > 0.0000001 && !(positive && negative) { return tap }
        return best <= tapTolerance * tapTolerance ? closest : nil
    }
}
