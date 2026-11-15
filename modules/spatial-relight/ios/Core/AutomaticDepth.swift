import Foundation
import CoreVideo
import simd

/// Retains the ARDepthData buffers alongside the exact camera frame that produced them.
struct SensorDepthBuffers: @unchecked Sendable {
    let depth: CVPixelBuffer
    let confidence: CVPixelBuffer?
}

enum SensorDepthReader {
    static func read(_ buffers: SensorDepthBuffers, imageWidth: Int, imageHeight: Int) throws -> RawDepth {
        let depth = buffers.depth, confidence = buffers.confidence
        let width = CVPixelBufferGetWidth(depth), height = CVPixelBufferGetHeight(depth)
        guard width >= 3, height >= 3, width <= 4096, height <= 4096, imageWidth > 0, imageHeight > 0,
              CVPixelBufferGetPixelFormatType(depth) == kCVPixelFormatType_DepthFloat32,
              CVPixelBufferGetPlaneCount(depth) == 0,
              CVPixelBufferLockBaseAddress(depth, .readOnly) == kCVReturnSuccess else { throw GeometryError.invalidInput }
        defer { CVPixelBufferUnlockBaseAddress(depth, .readOnly) }
        guard let base = CVPixelBufferGetBaseAddress(depth), CVPixelBufferGetBytesPerRow(depth) >= width * 4 else { throw GeometryError.invalidInput }
        var confidenceBase: UnsafeMutableRawPointer?
        var confidenceStride = 0
        if let confidence {
            guard CVPixelBufferGetWidth(confidence) == width, CVPixelBufferGetHeight(confidence) == height,
                  CVPixelBufferGetPixelFormatType(confidence) == kCVPixelFormatType_OneComponent8,
                  CVPixelBufferLockBaseAddress(confidence, .readOnly) == kCVReturnSuccess else { throw GeometryError.invalidInput }
            confidenceBase = CVPixelBufferGetBaseAddress(confidence)
            confidenceStride = CVPixelBufferGetBytesPerRow(confidence)
            guard confidenceBase != nil, confidenceStride >= width else {
                CVPixelBufferUnlockBaseAddress(confidence, .readOnly); throw GeometryError.invalidInput
            }
        }
        defer { if let confidence { CVPixelBufferUnlockBaseAddress(confidence, .readOnly) } }
        var values = [Float](repeating: 0, count: width * height)
        var support = values
        for y in 0..<height {
            let row = base.advanced(by: y * CVPixelBufferGetBytesPerRow(depth)).assumingMemoryBound(to: Float.self)
            let scores = confidenceBase?.advanced(by: y * confidenceStride).assumingMemoryBound(to: UInt8.self)
            for x in 0..<width {
                let value = row[x]
                // ARConfidenceLevel.low == 0; reject it. No confidence map means depth-only validity.
                guard value.isFinite, (0.05...50).contains(value), scores == nil || (1...2).contains(scores![x]) else { continue }
                values[y * width + x] = value
                support[y * width + x] = scores == nil ? 1 : Float(scores![x]) / 2
            }
        }
        // Pixel-center resize, in the original sensor orientation. No portrait rotation is applied.
        let sx = Float(imageWidth) / Float(width), sy = Float(imageHeight) / Float(height)
        let mapping = simd_float3x3(columns: (SIMD3(sx,0,0), SIMD3(0,sy,0), SIMD3((sx-1)/2,(sy-1)/2,1)))
        return RawDepth(width: width, height: height, values: values, confidence: support,
                        modelToImage: mapping, semantics: .metricDepth)
    }
}

/// Changes only after validation, so a rejected alternative never destroys the current surface.
struct CalibrationSelection: Sendable {
    private(set) var current: UUID?
    private(set) var challenger: UUID?
    private var consecutive = 0
    mutating func breakContinuity(currentID: UUID? = nil, replaceCurrent: Bool = false) {
        if replaceCurrent { current = currentID }
        challenger = nil; consecutive = 0
    }
    mutating func resolve(successful ids: [UUID], locked: Bool) -> UUID? {
        if let current, ids.contains(current) { challenger = nil; consecutive = 0; return current }
        guard let first = ids.first else { challenger = nil; consecutive = 0; return nil }
        if locked || current == nil { current = first; challenger = nil; consecutive = 0; return first }
        if challenger == first { consecutive += 1 } else { challenger = first; consecutive = 1 }
        guard consecutive >= 2 else { return nil }
        current = first; challenger = nil; consecutive = 0
        return first
    }
}

/// Worker-owned selection state. All candidate fits reuse one inference output.
final class AutomaticGeometry {
    private var previousDepth: DepthSnapshot?
    private var revision: UInt64?
    private var epoch: UInt64?
    private var selection = CalibrationSelection()
    private(set) var failures: [UUID: UInt64] = [:]
    private var attempt: UInt64 = 0
    private var continuity: UInt64?
    func invalidateChallenge() { selection.breakContinuity() }
    var pendingCandidateID: UUID? { selection.challenger }
    func makeSnapshot(frame: FramePacket, raw: RawDepth, version: String, milliseconds: Double,
                      revision: UInt64, profiler: PipelineProfiler?) throws -> (DepthSnapshot?, CalibrationPatch?) {
        if self.revision != revision || epoch != frame.geometry.epoch {
            previousDepth = nil
            self.revision = revision; epoch = frame.geometry.epoch; selection = CalibrationSelection(); failures.removeAll(); attempt = 0; continuity = nil
        }
        if let continuity, continuity != frame.calibrationContinuity {
            previousDepth = nil
            // The producer observed a gap even if the latest mailbox skipped all unusable frames.
            selection.breakContinuity(currentID: frame.calibration?.anchorID, replaceCurrent: true)
        }
        continuity = frame.calibrationContinuity
        if raw.semantics == .metricDepth {
            return (try Geometry.makeSnapshot(frame: frame, raw: raw, modelVersion: version,
                                             inferenceMilliseconds: milliseconds, profiler: profiler), nil)
        }
        var candidates = frame.calibrationLocked ? frame.calibration.map { [$0] } ?? [] : frame.calibrationCandidates
        if let id = selection.current, let index = candidates.firstIndex(where: { $0.anchorID == id }) {
            candidates.insert(candidates.remove(at: index), at: 0)
        }
        attempt += 1
        let prepared: Geometry.Prepared
        do { prepared = try Geometry.prepare(geometry: frame.geometry, raw: raw) }
        catch { selection.breakContinuity(); throw error }
        var successes: [(CalibrationPatch, Geometry.Fit)] = []
        var failure: Error = GeometryError.calibrationUnavailable
        for patch in candidates.prefix(3) {
            do {
                let snapshot = try Geometry.fit(prepared, patch: patch, trackingNormal: frame.trackingNormal, profiler: profiler)
                successes.append((patch, snapshot))
                failures.removeValue(forKey: patch.anchorID)
                // A passing current region or the first ever region needs no alternative fit.
                if selection.current == nil || selection.current == patch.anchorID || frame.calibrationLocked { break }
            } catch { failure = error; failures[patch.anchorID] = attempt }
        }
        if failures.count > 64 {
            failures = Dictionary(uniqueKeysWithValues: failures.sorted {$0.value > $1.value}.prefix(64).map {($0.key,$0.value)})
        }
        var proposed = selection
        guard let id = proposed.resolve(successful: successes.map { $0.0.anchorID }, locked: frame.calibrationLocked),
              let accepted = successes.first(where: { $0.0.anchorID == id }) else {
            selection = proposed
            if !successes.isEmpty { return (nil, nil) }
            throw failure
        }
        let snapshot = try Geometry.finish(prepared, fit: accepted.1, modelVersion: version,
                                          inferenceMilliseconds: milliseconds, profiler: profiler,
                                          previous: selection.current == accepted.0.anchorID ? previousDepth : nil)
        previousDepth = snapshot
        selection = proposed
        return (snapshot, accepted.0)
    }
}

/// Cheap geometric screening before inference: visible corners, sufficient projected area and axial span.
struct RankedCalibrationCandidate {
    let patch: CalibrationPatch
    let planeID: UUID
    let score: Float
}

enum CalibrationCandidateRanking {
    /// Reserve one slot per represented plane before trying extra blocks on the same plane.
    /// Recent failed blocks move behind untried/older failures; a passing challenger stays stable.
    static func choose(_ candidates: [RankedCalibrationCandidate], currentID: UUID?, pendingID: UUID?,
                       failures: [UUID: UInt64], limit: Int = 3) -> [CalibrationPatch] {
        guard limit > 0 else { return [] }
        func preferred(_ a: RankedCalibrationCandidate, _ b: RankedCalibrationCandidate) -> Bool {
            if (a.patch.anchorID == currentID) != (b.patch.anchorID == currentID) { return a.patch.anchorID == currentID }
            if (a.patch.anchorID == pendingID) != (b.patch.anchorID == pendingID) { return a.patch.anchorID == pendingID }
            let af = failures[a.patch.anchorID] ?? 0, bf = failures[b.patch.anchorID] ?? 0
            if af != bf { return af < bf }
            if a.score != b.score { return a.score > b.score }
            return a.patch.anchorID.uuidString < b.patch.anchorID.uuidString
        }
        let sorted = candidates.sorted(by:preferred)
        var selected = Array(sorted.filter {$0.patch.anchorID == currentID || $0.patch.anchorID == pendingID}.prefix(limit))
        if selected.count == limit { return selected.map(\.patch) }
        var represented = Set(selected.map(\.planeID))
        let priorities = Set(sorted.map {failures[$0.patch.anchorID] ?? 0}).sorted()
        for priority in priorities {
            let bucket = sorted.filter {candidate in (failures[candidate.patch.anchorID] ?? 0) == priority && !selected.contains(where: {$0.patch.anchorID == candidate.patch.anchorID})}
            // Prefer distinct faces among equally tried blocks; recent failures must not starve an untried same-face region.
            for candidate in bucket where !represented.contains(candidate.planeID) {
                selected.append(candidate); represented.insert(candidate.planeID)
                if selected.count == limit { return selected.map(\.patch) }
            }
            for candidate in bucket where !selected.contains(where: {$0.patch.anchorID == candidate.patch.anchorID}) {
                selected.append(candidate); represented.insert(candidate.planeID)
                if selected.count == limit { return selected.map(\.patch) }
            }
        }
        return selected.map(\.patch)
    }
    /// Clip the already footprint-eroded center polygon against the displayed camera frustum.
    /// Each homogeneous half-plane is eroded by the square's support function, so all four
    /// corners fit. This finds visible portions even when the plane's centroid and vertices are offscreen.
    static func visibleCenters(in region: [SIMD2<Float>], planeToWorld: simd_float4x4,
                               geometry: FrameGeometry, displayTransform: CGAffineTransform) -> [SIMD2<Float>] {
        guard region.count >= 3, geometry.imageWidth > 0, geometry.imageHeight > 0,
              abs(simd_determinant(geometry.cameraToWorld)) > 0.000001 else { return [] }
        let localToCamera = simd_inverse(geometry.cameraToWorld) * planeToWorld
        func homogeneous(_ column: SIMD4<Float>) -> SIMD3<Float> {
            let image = geometry.intrinsics * SIMD3(column.x,-column.y,-column.z)
            let x = image.x / Float(geometry.imageWidth), y = image.y / Float(geometry.imageHeight)
            return SIMD3(Float(displayTransform.a)*x + Float(displayTransform.c)*y + Float(displayTransform.tx)*image.z,
                         Float(displayTransform.b)*x + Float(displayTransform.d)*y + Float(displayTransform.ty)*image.z, image.z)
        }
        let transform = simd_float3x3(columns: (homogeneous(localToCamera.columns.0), homogeneous(localToCamera.columns.2), homogeneous(localToCamera.columns.3)))
        let rowX = SIMD3(transform.columns.0.x,transform.columns.1.x,transform.columns.2.x)
        let rowY = SIMD3(transform.columns.0.y,transform.columns.1.y,transform.columns.2.y)
        let rowZ = SIMD3(transform.columns.0.z,transform.columns.1.z,transform.columns.2.z)
        let near = SIMD3(-localToCamera.columns.0.z,-localToCamera.columns.2.z,-localToCamera.columns.3.z-0.1001)
        // Slightly inward from score's 2% border to tolerate Float projection error at clip edges.
        let constraints = [rowX-0.0201*rowZ,0.9799*rowZ-rowX,rowY-0.0201*rowZ,0.9799*rowZ-rowY,near]
        var polygon = region
        for constraint in constraints {
            guard constraint.x.isFinite, constraint.y.isFinite, constraint.z.isFinite,
                  let last = polygon.last else { return [] }
            let offset = CalibrationFootprint.halfExtent * (abs(constraint.x)+abs(constraint.y))
            func distance(_ p: SIMD2<Float>) -> Float { constraint.x*p.x + constraint.y*p.y + constraint.z - offset }
            var clipped: [SIMD2<Float>] = [], a = last, da = distance(last)
            for b in polygon {
                let db = distance(b)
                if (da < 0) != (db < 0) { clipped.append(a + (b-a)*(da/(da-db))) }
                if db >= 0 { clipped.append(b) }
                a = b; da = db
            }
            polygon = clipped
        }
        return polygon
    }
    static func score(_ patch: CalibrationPatch, geometry: FrameGeometry,
                      displayTransform: CGAffineTransform, requiresDepthVariation: Bool = true) -> Float? {
        let corners = [(-1 as Float,-1 as Float),(1,-1),(1,1),(-1,1)].map {
            patch.center + patch.tangent * ($0.0 * patch.halfExtent) + patch.bitangent * ($0.1 * patch.halfExtent)
        }
        var points: [SIMD2<Float>] = [], depths: [Float] = []
        let inverse = simd_inverse(geometry.cameraToWorld)
        for corner in corners {
            guard let pixel = Geometry.project(world: corner, geometry: geometry) else { return nil }
            let shown = CGPoint(x: CGFloat(pixel.x) / CGFloat(geometry.imageWidth),
                                y: CGFloat(pixel.y) / CGFloat(geometry.imageHeight)).applying(displayTransform)
            guard (0.02...0.98).contains(shown.x), (0.02...0.98).contains(shown.y) else { return nil }
            points.append(SIMD2(Float(shown.x), Float(shown.y)))
            depths.append(-(inverse * SIMD4(corner,1)).z)
        }
        var area: Float = 0
        for i in points.indices { let a = points[i], b = points[(i+1)%4]; area += a.x*b.y-a.y*b.x }
        area = abs(area)/2
        guard area >= 0.003, let near = depths.min(), let far = depths.max(), near > 0.1,
              !requiresDepthVariation || (far-near) / ((far+near)/2) > 0.085 else { return nil }
        return area * (requiresDepthVariation ? min(1,(far-near)/near) : 1)
    }
}

/// Producer-owned marker survives latest-frame coalescing and inference throttling.
struct CalibrationContinuity {
    private(set) var generation: UInt64 = 0
    private var wasUsable = false
    mutating func observe(usable: Bool) -> UInt64 {
        if wasUsable && !usable { generation &+= 1 }
        wasUsable = usable
        return generation
    }
}

/// Timings belong to one explicitly started source generation; old callbacks cannot cross rounds.
struct DepthTransitionDiagnostics {
    private var generation: UInt64 = 0
    private var start: TimeInterval?
    private var currentRegionID: UUID?
    private var lostAt: TimeInterval?
    private var lastObservation: TimeInterval?
    private(set) var firstReadyMilliseconds: Double?
    private(set) var lastSwitchMilliseconds: Double?
    mutating func begin(at time: TimeInterval, generation: UInt64) {
        self.generation = generation; start = time; lastObservation = time
        currentRegionID = nil; lostAt = nil; firstReadyMilliseconds = nil; lastSwitchMilliseconds = nil
    }
    mutating func ready(at time: TimeInterval, regionID: UUID?, generation: UInt64) {
        guard generation == self.generation, time.isFinite, let start, time >= start,
              time >= (lastObservation ?? start) else { return }
        lastObservation = time
        if firstReadyMilliseconds == nil { firstReadyMilliseconds = (time-start)*1000 }
        if let currentRegionID, let regionID, currentRegionID != regionID, let lostAt, time >= lostAt {
            lastSwitchMilliseconds = (time-lostAt)*1000
        }
        currentRegionID = regionID; lostAt = nil
    }
    mutating func lost(at time: TimeInterval, generation: UInt64) {
        guard generation == self.generation, time.isFinite, let start, time >= start,
              time >= (lastObservation ?? start), currentRegionID != nil, lostAt == nil else { return }
        lastObservation = time; lostAt = time
    }
}
