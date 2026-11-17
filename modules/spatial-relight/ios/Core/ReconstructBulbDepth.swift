import Foundation
import simd

/// Same-source normalized disparity calibration shared by AR geometry, visibility,
/// direct lighting, shadows and explicit aiming. Photo/demo retain artistic depth.
enum ReconstructBulbDepth {
    static let maximumSamples = 64
    struct Location: Sendable {
        let pixel: SIMD2<Int>
        let cameraDepthM: Float
    }
    struct Observation: Sendable {
        let disparity: Float
        let cameraDepthM: Float
    }
    struct Fit: Sendable {
        /// normalized disparity = slope / axial camera distance + intercept.
        let slope, intercept, minimumInverseDepth, maximumInverseDepth: Float
        let sampleCount, inlierCount: Int
        let medianResidual, rSquared: Float
    }
    struct Placement: Sendable {
        let surfaceZ: Float
        let fitted: Bool
    }
    struct Context: Sendable {
        let epoch, generation, frameID: UInt64
        let timestamp: TimeInterval
        let cameraToWorld: simd_float4x4
        let normalizationRange: SIMD2<Float>
        let trackingNormal: Bool
    }
    struct Resolution: Sendable {
        let fit: Fit?
        let held: Bool
        var evidenceFrameID: UInt64? = nil
    }
    /// Only the lamp-to-surface mapping is stabilized. Current surface pixels,
    /// including a moving hand, are never delayed or filtered by this state.
    struct Stabilizer: Sendable {
        private var trusted: (fit: Fit, context: Context)?
        mutating func reset() { trusted = nil }
        mutating func resolve(candidate: Fit?, context: Context) -> Resolution {
            guard context.trackingNormal, context.timestamp.isFinite,
                  context.normalizationRange.x.isFinite, context.normalizationRange.y.isFinite,
                  context.normalizationRange.y-context.normalizationRange.x >= 0.001 else {
                reset(); return Resolution(fit:nil,held:false)
            }
            let previous = trusted.flatMap { compatible($0.context,context) ? $0 : nil }
            if let candidate {
                var result = candidate
                if let previous {
                    let low = candidate.minimumInverseDepth, high = candidate.maximumInverseDepth
                    let delta = max(abs((candidate.slope-previous.fit.slope)*low+candidate.intercept-previous.fit.intercept),
                                    abs((candidate.slope-previous.fit.slope)*high+candidate.intercept-previous.fit.intercept))
                    // Small recovery jitter is limited to .03 normalized units
                    // per new depth. A large disagreement is real changed scale;
                    // honoring the new evidence is safer than easing a bad fit.
                    if delta <= 0.12 {
                        let blend = min(Float(0.4),0.03/max(delta,0.000001))
                        result = Fit(slope:previous.fit.slope+(candidate.slope-previous.fit.slope)*blend,
                            intercept:previous.fit.intercept+(candidate.intercept-previous.fit.intercept)*blend,
                            minimumInverseDepth:low,maximumInverseDepth:high,
                            sampleCount:candidate.sampleCount,inlierCount:candidate.inlierCount,
                            medianResidual:candidate.medianResidual,rSquared:candidate.rSquared)
                    }
                }
                trusted = (result,context)
                return Resolution(fit:result,held:false,evidenceFrameID:context.frameID)
            }
            if let previous {
                // Holding does not refresh time/pose/range evidence. A run of
                // missing points cannot extend the original .2 s deadline.
                return Resolution(fit:previous.fit,held:true,evidenceFrameID:previous.context.frameID)
            }
            reset(); return Resolution(fit:nil,held:false)
        }
        private func compatible(_ old: Context, _ current: Context) -> Bool {
            let age = current.timestamp-old.timestamp
            guard old.epoch == current.epoch, old.generation == current.generation,
                  current.frameID >= old.frameID, age >= 0, age <= 0.2 else { return false }
            let p = old.cameraToWorld.columns.3, q = current.cameraToWorld.columns.3
            guard simd_distance(SIMD3(p.x,p.y,p.z),SIMD3(q.x,q.y,q.z)) <= 0.03 else { return false }
            let a = simd_quatf(simd_float3x3(columns:(SIMD3(old.cameraToWorld.columns.0.x,old.cameraToWorld.columns.0.y,old.cameraToWorld.columns.0.z),
                SIMD3(old.cameraToWorld.columns.1.x,old.cameraToWorld.columns.1.y,old.cameraToWorld.columns.1.z),SIMD3(old.cameraToWorld.columns.2.x,old.cameraToWorld.columns.2.y,old.cameraToWorld.columns.2.z))))
            let b = simd_quatf(simd_float3x3(columns:(SIMD3(current.cameraToWorld.columns.0.x,current.cameraToWorld.columns.0.y,current.cameraToWorld.columns.0.z),
                SIMD3(current.cameraToWorld.columns.1.x,current.cameraToWorld.columns.1.y,current.cameraToWorld.columns.1.z),SIMD3(current.cameraToWorld.columns.2.x,current.cameraToWorld.columns.2.y,current.cameraToWorld.columns.2.z))))
            let turn = 2*acos(min(1,abs(simd_dot(a.vector,b.vector))))
            guard turn.isFinite, turn <= .pi/60 else { return false }
            // Both old normalization endpoints must still agree within .03
            // current displayed disparity units. Otherwise the old fit belongs
            // to a changed surface coordinate system, even with a still camera.
            let span = current.normalizationRange.y-current.normalizationRange.x
            let change = max(abs(old.normalizationRange.x-current.normalizationRange.x),
                             abs(old.normalizationRange.y-current.normalizationRange.y))/span
            return change <= 0.03
        }
    }

    /// Without credible metric evidence this is explicitly a relative near / mid /
    /// far approximation: 0.25 m -> near rank 1, 1 m -> mid rank .5, 4 m -> far
    /// rank 0. The metre labels locate the tracked lamp, not measured scene depth.
    static func relativeDisparity(distanceM: Float) -> Float {
        0.5 - 0.25 * log2(max(0.05, distanceM))
    }
    /// Inverse of the normalized disparity mapping, yielding positive axial
    /// camera metres. The fallback is a shared relative approximation, never
    /// presented as measured metric scene depth. Clamp before unprojection to
    /// keep rays finite outside the calibrated inverse-depth range.
    static func distanceM(disparity: Float, fit: Fit?) -> Float {
        let value = disparity.isFinite ? disparity : 0.5
        if let fit {
            return min(30, max(0.05, fit.slope / max(value-fit.intercept, fit.slope/30)))
        }
        return min(30, max(0.05, exp2(2-4*value)))
    }
    static func placement(distanceM: Float, fit: Fit?) -> Placement {
        let distance = distanceM.isFinite ? max(0.05, distanceM) : 1
        let inverse = 1 / distance
        if let fit {
            // Relative 25% endpoint margins cannot extend the far bound past
            // zero inverse depth and accidentally authorize infinite extrapolation.
            if inverse >= fit.minimumInverseDepth*0.75, inverse <= fit.maximumInverseDepth*1.25 {
                let disparity = fit.slope * inverse + fit.intercept
                if disparity.isFinite {
                    return Placement(surfaceZ: -0.7 + 0.7 * disparity, fitted: true)
                }
            }
        }
        return Placement(surfaceZ: -0.7 + 0.7 * relativeDisparity(distanceM:distance), fitted:false)
    }

    /// Sample ARKit's same-source-frame feature points on the completed surface.
    /// One texel per image grid cell bounds memory and avoids fitting a dense
    /// cluster on a single textured object. No model pixels are read here.
    static func locations(frame: FramePacket, surfaceFromDisplay: simd_float3x3,
                          size: SIMD2<Int>, contentRect: SIMD4<Float>) -> [Location] {
        guard !frame.imageMode, frame.trackingNormal, size.x > 0, size.y > 0 else { return [] }
        let cameraFromWorld = simd_inverse(frame.geometry.cameraToWorld)
        var occupied = Set<Int>(), result: [Location] = []
        for world in frame.reconstructFeaturePoints {
            let camera = cameraFromWorld * SIMD4(world, 1)
            let depth = -camera.z
            guard depth.isFinite, (0.15...30).contains(depth) else { continue }
            let pixel = frame.geometry.intrinsics * SIMD3(camera.x,-camera.y,depth)
            let imageUV = SIMD2(pixel.x / pixel.z / Float(frame.geometry.imageWidth),
                                pixel.y / pixel.z / Float(frame.geometry.imageHeight))
            guard imageUV.x.isFinite, imageUV.y.isFinite,
                  (0..<1).contains(imageUV.x), (0..<1).contains(imageUV.y) else { continue }
            let cell = Int(imageUV.y * 8) * 8 + Int(imageUV.x * 8)
            guard !occupied.contains(cell) else { continue }
            let displayed = CGPoint(x:CGFloat(imageUV.x),y:CGFloat(imageUV.y)).applying(frame.displayTransform)
            let surface = surfaceFromDisplay * SIMD3(Float(displayed.x),Float(displayed.y),1)
            guard surface.x.isFinite, surface.y.isFinite,
                  surface.x >= contentRect.x, surface.y >= contentRect.y,
                  surface.x < contentRect.z, surface.y < contentRect.w else { continue }
            occupied.insert(cell)
            result.append(Location(pixel:SIMD2(min(size.x-1,max(0,Int(surface.x*Float(size.x)))),
                                                 min(size.y-1,max(0,Int(surface.y*Float(size.y))))),cameraDepthM:depth))
            if result.count == maximumSamples { break }
        }
        return result
    }

    /// Robust positive inverse-depth fit, with gates against unobservable scale,
    /// moving/outlier features and inconsistent monocular geometry. A failed fit
    /// is preferable to claiming an absolute scale from an unrelated surface.
    static func fit(_ observations: [Observation]) -> Fit? {
        let samples = observations.filter {
            $0.disparity.isFinite && (0...1).contains($0.disparity) &&
            $0.cameraDepthM.isFinite && (0.15...30).contains($0.cameraDepthM)
        }.map { SIMD2(1 / $0.cameraDepthM,$0.disparity) }
        guard samples.count >= 8 else { return nil }
        let xs = samples.map(\.x), ys = samples.map(\.y)
        guard let low = xs.min(), let high = xs.max(), high-low >= 0.15,
              high/max(low,0.001) >= 1.5, (ys.max() ?? 0)-(ys.min() ?? 0) >= 0.12 else { return nil }
        var slopes: [Float] = []
        for i in 0..<samples.count {
            for j in (i+1)..<samples.count {
                let dx = samples[j].x-samples[i].x
                if abs(dx) >= (high-low)*0.1 { slopes.append((samples[j].y-samples[i].y)/dx) }
            }
        }
        guard !slopes.isEmpty else { return nil }
        let slope = median(slopes)
        guard slope.isFinite, slope > 0.01 else { return nil }
        let intercept = median(samples.map { $0.y-slope*$0.x })
        let errors = samples.map { abs($0.y-(slope*$0.x+intercept)) }
        let threshold = max(0.035,2.5*median(errors))
        let inliers = samples.filter { abs($0.y-(slope*$0.x+intercept)) <= threshold }
        guard inliers.count >= 8, Float(inliers.count)/Float(samples.count) >= 0.7 else { return nil }
        let mean = inliers.reduce(SIMD2<Float>.zero,+)/Float(inliers.count)
        let variance = inliers.reduce(Float(0)) { $0+pow($1.x-mean.x,2) }
        guard variance > 1e-6 else { return nil }
        let refinedSlope = inliers.reduce(Float(0)) { $0+($1.x-mean.x)*($1.y-mean.y) }/variance
        let refinedIntercept = mean.y-refinedSlope*mean.x
        let residuals = inliers.map { abs($0.y-(refinedSlope*$0.x+refinedIntercept)) }
        let total = inliers.reduce(Float(0)) { $0+pow($1.y-mean.y,2) }
        let squared = residuals.reduce(Float(0)) { $0+$1*$1 }
        let rSquared = total > 1e-6 ? 1-squared/total : 0
        let error = median(residuals)
        guard refinedSlope.isFinite, refinedSlope > 0.01, refinedIntercept.isFinite,
              rSquared >= 0.75, error <= 0.05,
              percentile(residuals,0.9) <= 0.1 else { return nil }
        let inlierX = inliers.map(\.x)
        guard let inlierLow = inlierX.min(), let inlierHigh = inlierX.max(),
              inlierHigh-inlierLow >= 0.15, inlierHigh/max(inlierLow,0.001) >= 1.5 else { return nil }
        return Fit(slope:refinedSlope,intercept:refinedIntercept,
            minimumInverseDepth:inlierLow,maximumInverseDepth:inlierHigh,
            sampleCount:samples.count,inlierCount:inliers.count,medianResidual:error,rSquared:rSquared)
    }
    private static func median(_ values: [Float]) -> Float {
        let sorted = values.sorted(), middle = sorted.count/2
        return sorted.count%2 == 1 ? sorted[middle] : (sorted[middle-1]+sorted[middle])*0.5
    }
    private static func percentile(_ values: [Float], _ fraction: Float) -> Float {
        let sorted = values.sorted()
        return sorted[Int(Float(sorted.count-1)*fraction)]
    }
}
