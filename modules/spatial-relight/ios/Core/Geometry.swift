import Foundation
import simd

enum GeometryError: Error, LocalizedError {
    case invalidInput
    case calibrationUnavailable
    case insufficientCalibration
    case inconsistentCalibration
    case emptySurface
    case insufficientDepthVariation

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
        guard age.isFinite, age >= 0 else { return 0 }
        return Float(max(0, min(1, (0.65 - age) / 0.15)))
    }

    static func makeSnapshot(frame: FramePacket, raw: RawDepth, modelVersion: String,
                             inferenceMilliseconds: Double, profiler: PipelineProfiler? = nil) throws -> DepthSnapshot {
        try makeSnapshot(geometry: frame.geometry, calibration: frame.calibration,
                         trackingNormal: frame.trackingNormal, raw: raw,
                         modelVersion: modelVersion, inferenceMilliseconds: inferenceMilliseconds, profiler: profiler)
    }

    /// Separate from pixel buffers so geometric invariants can be tested on macOS.
    static func makeSnapshot(geometry: FrameGeometry, calibration: CalibrationPatch?,
                             trackingNormal: Bool = true, raw: RawDepth, modelVersion: String,
                             inferenceMilliseconds: Double = 0, profiler: PipelineProfiler? = nil) throws -> DepthSnapshot {
        var active = profiler?.begin(.calibration, frame: geometry)
        var succeeded = false
        defer { if let active { profiler?.end(active, succeeded: succeeded) } }
        guard raw.width >= 3, raw.height >= 3, raw.width <= 4096, raw.height <= 4096,
              raw.values.count == raw.width * raw.height,
              (raw.semantics == .affineDisparity ? (raw.validity?.count ?? raw.confidence.count) == raw.values.count : raw.confidence.count == raw.values.count),
              finite(raw.modelToImage), abs(simd_determinant(raw.modelToImage)) > 0.000001,
              let camera = Camera(geometry) else { throw GeometryError.invalidInput }
        guard trackingNormal, let patch = calibration, valid(patch) else {
            throw GeometryError.calibrationUnavailable
        }

        var support = [Float](repeating: 0, count: raw.values.count)
        if raw.semantics == .affineDisparity {
            for index in support.indices {
                guard (raw.validity?[index] ?? (raw.confidence[index] > 0)), raw.values[index].isFinite, raw.values[index] >= 0,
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

        struct Sample {
            let ratio: Float
            let relativeDepth: Float
            let target: Float
            let bin: Int
        }
        var disparityRange: Float = 0
        if raw.semantics == .affineDisparity {
            // Bound range estimation independently of image resolution. DA3 never pays
            // for disparity statistics or changes its existing continuity criterion.
            let disparities = stride(from: 0, to: raw.values.count, by: max(1, raw.values.count / 2048))
                .filter { support[$0] > 0 }.map { raw.values[$0] }.sorted()
            if !disparities.isEmpty { disparityRange = percentile(disparities, 0.95) - percentile(disparities, 0.05) }
        }
        var samples: [Sample] = []
        var projectedSamples = 0
        for y in 1..<(raw.height - 1) {
            for x in 1..<(raw.width - 1) {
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
        if let span = active { profiler?.end(span) }
        active = profiler?.begin(.mesh, frame: geometry)
        let mesh = makeMesh(depth: metricDepth, confidence: support, width: raw.width,
                            height: raw.height, modelToImage: raw.modelToImage, camera: camera)
        guard !mesh.indices.isEmpty else { throw GeometryError.emptySurface }
        succeeded = true
        return DepthSnapshot(source: geometry, width: raw.width, height: raw.height,
                             metricDepth: metricDepth, confidence: support,
                             modelToImage: raw.modelToImage, scale: scale, calibrationResidual: residual,
                             vertices: mesh.vertices, indices: mesh.indices, modelVersion: modelVersion,
                             inferenceMilliseconds: inferenceMilliseconds, calibrationShift: shift)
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

    private struct Camera {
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
                appendTriangle(a, b, c)
                appendTriangle(b, d, c)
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
