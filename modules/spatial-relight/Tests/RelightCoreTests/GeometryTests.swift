import XCTest
import simd
@testable import RelightCore

final class GeometryTests: XCTestCase {
    private func camera(width: Int = 64, height: Int = 48,
                        transform: simd_float4x4 = matrix_identity_float4x4, timestamp: TimeInterval = 100, epoch: UInt64 = 7) -> FrameGeometry {
        FrameGeometry(id: 42, timestamp: timestamp, epoch: epoch, imageWidth: width, imageHeight: height,
                      intrinsics: simd_float3x3(columns: (SIMD3(80, 0, 0), SIMD3(0, 80, 0),
                                                          SIMD3(Float(width - 1) / 2, Float(height - 1) / 2, 1))),
                      cameraToWorld: transform)
    }

    private func patch(center: SIMD3<Float> = SIMD3(0, 0, -2), halfExtent: Float = 0.18) -> CalibrationPatch {
        CalibrationPatch(anchorID: UUID(), center: center, normal: SIMD3(0, 0, 1),
                         tangent: SIMD3(1, 0, 0), bitangent: SIMD3(0, 1, 0), halfExtent: halfExtent)
    }

    private func raw(width: Int = 64, height: Int = 48, depth: Float = 1, score: Float = 3,
                     values: [Float]? = nil, confidence: [Float]? = nil,
                     transform: simd_float3x3 = matrix_identity_float3x3) -> RawDepth {
        RawDepth(width: width, height: height, values: values ?? Array(repeating: depth, count: width * height),
                 confidence: confidence ?? Array(repeating: score, count: width * height), modelToImage: transform)
    }

    func testOneDisconnectedCornerPreservesTheOtherThreeVertices() throws {
        let sampledCorners = [0, 2, 6, 8]
        for (vertex, index) in sampledCorners.enumerated() {
            for disconnectedDepth: Float in [0, 3] {
                var values = Array(repeating: Float(1), count: 9)
                values[index] = disconnectedDepth
                let raw = RawDepth(width: 3, height: 3, values: values, confidence: Array(repeating: 1, count: 9),
                                   modelToImage: matrix_identity_float3x3, semantics: .metricDepth)
                let snapshot = try Geometry.makeSnapshot(geometry: camera(width: 3, height: 3), calibration: nil,
                                                         raw: raw, modelVersion: "test")
                XCTAssertEqual(snapshot.indices.count, 3)
                XCTAssertFalse(snapshot.indices.contains(UInt32(vertex)))
            }
        }
    }

    func testScheduledDepthFramesDoNotFadeBetweenSuccessfulUpdates() {
        for state in [ProcessInfo.ThermalState.nominal, .fair, .serious, .critical] {
            let interval = DepthTiming.minimumUpdateInterval(thermalState: state)
            // At a 120 ms pipeline delay the last source is interval + 120 ms old
            // immediately before its replacement. Sweep the entire display cycle.
            for step in 0...60 {
                let age = 0.12 + interval * Double(step) / 60
                XCTAssertEqual(DepthTiming.freshness(age: age, thermalState: state), 1, "Thermal state \(state), age \(age)")
            }
            XCTAssertEqual(DepthTiming.freshness(age: 2, thermalState: state), 0)
            XCTAssertEqual(DepthTiming.freshness(age: .nan, thermalState: state), 0)
        }
        XCTAssertEqual(DepthTiming.freshness(age: 0.875, thermalState: .serious), 0.5, accuracy: 0.00001)
        XCTAssertEqual(DepthTiming.freshness(age: 0.96, thermalState: .serious), 0)
    }

    func testDepthHistoryReducesSmallJitterAndReprojectsCameraTranslation() throws {
        var input = raw(depth: 2)
        input.semantics = .metricDepth
        let previous = try Geometry.makeSnapshot(geometry: camera(timestamp: 99.5), calibration: nil,
                                                 raw: input, modelVersion: "history")
        for cameraTravel: Float in [0, 0.1] {
            var pose = matrix_identity_float4x4
            pose.columns.3.z = -cameraTravel
            let inputDepth = 2 - cameraTravel + 0.02
            var next = raw(depth: inputDepth)
            next.semantics = .metricDepth
            let prepared = try Geometry.prepare(geometry: camera(transform: pose), raw: next)
            var filtered = next.values
            Geometry.stabilizeDepth(&filtered, prepared: prepared, previous: previous)
            XCTAssertEqual(filtered[24 * 64 + 32], 2 - cameraTravel + 0.0064, accuracy: 0.00002)
        }
    }

    func testDepthHistoryReprojectsRotationBeforeBlending() throws {
        var input = raw(depth: 2)
        input.semantics = .metricDepth
        let previous = try Geometry.makeSnapshot(geometry: camera(timestamp: 99.8), calibration: nil,
                                                 raw: input, modelVersion: "history")
        let pose = simd_float4x4(simd_quatf(angle: 0.1, axis: SIMD3(0, 1, 0)))
        let moved = camera(transform: pose)
        let surface = patch(halfExtent: 3)
        let metric = try (0..<(64 * 48)).map {
            try XCTUnwrap(Geometry.planeAxialDepth(pixel: SIMD2(Float($0 % 64), Float($0 / 64)), geometry: moved, patch: surface))
        }
        let noisy = raw(values: metric.map { $0 + 0.01 })
        var filtered = noisy.values
        Geometry.stabilizeDepth(&filtered, prepared: try Geometry.prepare(geometry: moved, raw: noisy), previous: previous)
        XCTAssertEqual(filtered[24 * 64 + 32], metric[24 * 64 + 32] + 0.0032, accuracy: 0.00002)
    }

    func testDepthHistoryRejectsDisocclusionsHolesOldFramesAndOtherEpochs() throws {
        var input = raw(depth: 2)
        input.semantics = .metricDepth
        let previous = try Geometry.makeSnapshot(geometry: camera(timestamp: 99.5), calibration: nil,
                                                 raw: input, modelVersion: "history")
        var values = Array(repeating: Float(2.02), count: 64 * 48)
        values[24 * 64 + 32] = 1
        values[24 * 64 + 33] = 0
        let next = raw(values: values)
        let prepared = try Geometry.prepare(geometry: camera(), raw: next)
        var filtered = next.values
        Geometry.stabilizeDepth(&filtered, prepared: prepared, previous: previous)
        XCTAssertEqual(filtered[24 * 64 + 32], 1, "Moving foreground must immediately replace background")
        XCTAssertEqual(filtered[24 * 64 + 33], 0, "Missing current depth must stay missing")
        for geometry in [camera(timestamp: 101), camera(epoch: 8)] {
            var filtered = next.values
            Geometry.stabilizeDepth(&filtered, prepared: try Geometry.prepare(geometry: geometry, raw: next), previous: previous)
            XCTAssertEqual(filtered, next.values)
        }
    }

    func testProjectionRoundTripAndImageToARAxisSigns() throws {
        let geometry = camera()
        let center = try XCTUnwrap(Geometry.unproject(pixel: SIMD2(31.5, 23.5), axialDepth: 2, geometry: geometry))
        XCTAssertEqual(center.x, 0, accuracy: 0.00001)
        XCTAssertEqual(center.y, 0, accuracy: 0.00001)
        XCTAssertEqual(center.z, -2, accuracy: 0.00001)
        let lowerRight = try XCTUnwrap(Geometry.unproject(pixel: SIMD2(47.5, 39.5), axialDepth: 2, geometry: geometry))
        XCTAssertGreaterThan(lowerRight.x, 0)
        XCTAssertLessThan(lowerRight.y, 0)

        var pose = simd_float4x4(simd_quatf(angle: .pi / 5, axis: SIMD3(0, 1, 0)))
        pose.columns.3 = SIMD4(1, 2, -3, 1)
        let moved = camera(transform: pose)
        for pixel in [SIMD2<Float>(3, 8), SIMD2<Float>(31.5, 23.5), SIMD2<Float>(60, 44)] {
            let world = try XCTUnwrap(Geometry.unproject(pixel: pixel, axialDepth: 2.7, geometry: moved))
            let result = try XCTUnwrap(Geometry.project(world: world, geometry: moved))
            XCTAssertEqual(result.x, pixel.x, accuracy: 0.0001)
            XCTAssertEqual(result.y, pixel.y, accuracy: 0.0001)
        }
        XCTAssertNil(Geometry.project(world: SIMD3(0, 0, 1), geometry: geometry))
        XCTAssertNil(Geometry.unproject(pixel: SIMD2(0, 0), axialDepth: -.infinity, geometry: geometry))
    }

    func testPlaneCalibrationUsesAxialDepthRatherThanRayLength() throws {
        let geometry = camera()
        let pixel = SIMD2<Float>(63, 23.5)
        let z = try XCTUnwrap(Geometry.planeAxialDepth(pixel: pixel, geometry: geometry, patch: patch(halfExtent: 2)))
        let world = try XCTUnwrap(Geometry.unproject(pixel: pixel, axialDepth: z, geometry: geometry))
        XCTAssertEqual(z, 2, accuracy: 0.00001)
        XCTAssertGreaterThan(simd_length(world), z + 0.1)
    }

    func testScaleRecoveryAcceptsConfidenceScoresAboveOneAndRejectsOutliers() throws {
        var values = Array(repeating: Float(1), count: 64 * 48)
        // A small foreground obstruction inside the selected plane patch.
        for y in 20..<26 { for x in 26..<30 { values[y * 64 + x] = 0.4 } }
        values[0] = .nan
        values[1] = -.infinity
        let snapshot = try Geometry.makeSnapshot(geometry: camera(), calibration: patch(),
                                                  raw: raw(score: 8, values: values), modelVersion: "test")
        XCTAssertEqual(snapshot.scale, 2, accuracy: 0.00001)
        XCTAssertLessThan(snapshot.calibrationResidual, 0.001)
        XCTAssertEqual(snapshot.metricDepth[40 * 64 + 20], 2, accuracy: 0.00001)
        XCTAssertEqual(snapshot.metricDepth[0], 0)
        XCTAssertEqual(snapshot.confidence[0], 0)
        XCTAssertEqual(snapshot.confidence[40 * 64 + 20], 1)
        XCTAssertFalse(snapshot.indices.isEmpty)
        XCTAssertEqual(MemoryLayout<SurfaceVertex>.stride, 32)
        for index in Set(snapshot.indices) {
            let vertex = snapshot.vertices[Int(index)]
            XCTAssertEqual(vertex.position.w, 1)
            XCTAssertGreaterThan(vertex.normal.z, 0.99)
        }
    }

    func testModelToImageScalingPreservesMetricGeometry() throws {
        let mapping = simd_float3x3(columns: (SIMD3(2, 0, 0), SIMD3(0, 2, 0), SIMD3(0.5, 0.5, 1)))
        let snapshot = try Geometry.makeSnapshot(geometry: camera(), calibration: patch(),
                                                  raw: raw(width: 32, height: 24, transform: mapping), modelVersion: "test")
        XCTAssertEqual(snapshot.scale, 2, accuracy: 0.00001)
        let first = snapshot.vertices[0].position
        let expected = try XCTUnwrap(Geometry.unproject(pixel: SIMD2(0.5, 0.5), axialDepth: 2, geometry: camera()))
        XCTAssertEqual(first.x, expected.x, accuracy: 0.00001)
        XCTAssertEqual(first.y, expected.y, accuracy: 0.00001)
    }

    func testPortraitRotationPreservesMetricScaleMeshAndNormals() throws {
        // Upright portrait 48x64 model pixels -> original landscape 64x48 sensor.
        // x_sensor = y_model; y_sensor = 47 - x_model, with a non-diagonal affine map.
        let mapping = simd_float3x3(columns: (SIMD3(0, -1, 0), SIMD3(1, 0, 0), SIMD3(0, 47, 1)))
        let snapshot = try Geometry.makeSnapshot(geometry: camera(), calibration: patch(),
                                                  raw: raw(width: 48, height: 64, transform: mapping), modelVersion: "portrait")
        XCTAssertEqual(snapshot.scale, 2, accuracy: 0.00001)
        XCTAssertLessThan(snapshot.calibrationResidual, 0.001)
        let expected = try XCTUnwrap(Geometry.unproject(pixel: SIMD2(0, 47), axialDepth: 2, geometry: camera()))
        XCTAssertEqual(snapshot.vertices[0].position.x, expected.x, accuracy: 0.00001)
        XCTAssertEqual(snapshot.vertices[0].position.y, expected.y, accuracy: 0.00001)
        for index in Set(snapshot.indices) {
            let vertex = snapshot.vertices[Int(index)]
            XCTAssertEqual(vertex.position.z, -2, accuracy: 0.00001)
            XCTAssertGreaterThan(vertex.normal.z, 0.99)
        }
    }

    func testSourceSensorBoundsExcludePaddingFromUnprojectionAndGeometry() throws {
        let geometry = camera()
        XCTAssertNotNil(Geometry.unproject(pixel: SIMD2(-0.5, -0.5), axialDepth: 2, geometry: geometry))
        XCTAssertNil(Geometry.unproject(pixel: SIMD2(-0.5001, 0), axialDepth: 2, geometry: geometry))
        XCTAssertNil(Geometry.unproject(pixel: SIMD2(63.5, 0), axialDepth: 2, geometry: geometry))
        XCTAssertNil(Geometry.unproject(pixel: SIMD2(0, 47.5), axialDepth: 2, geometry: geometry))
        // A larger model canvas contains valid central sensor pixels and arbitrary padding.
        let mapping = simd_float3x3(columns: (SIMD3(1, 0, 0), SIMD3(0, 1, 0), SIMD3(-8, 0, 1)))
        let snapshot = try Geometry.makeSnapshot(geometry: geometry, calibration: patch(),
                                                  raw: raw(width: 80, height: 48, transform: mapping), modelVersion: "padded")
        for y in 0..<48 {
            for x in 0..<80 where x < 8 || x >= 72 {
                XCTAssertEqual(snapshot.metricDepth[y * 80 + x], 0)
                XCTAssertEqual(snapshot.confidence[y * 80 + x], 0)
            }
        }
        XCTAssertEqual(snapshot.scale, 2, accuracy: 0.00001)
        for index in Set(snapshot.indices) {
            let v = snapshot.vertices[Int(index)].position
            let projected = try XCTUnwrap(Geometry.project(world: SIMD3(v.x, v.y, v.z), geometry: geometry))
            XCTAssertGreaterThanOrEqual(projected.x, -0.5)
            XCTAssertLessThan(projected.x, 63.5)
        }
    }

    func testRejectsMissingDegenerateAndInsufficientCalibration() {
        XCTAssertThrowsError(try Geometry.makeSnapshot(geometry: camera(), calibration: nil,
                                                        raw: raw(), modelVersion: "test"))
        XCTAssertThrowsError(try Geometry.makeSnapshot(geometry: camera(), calibration: patch(), trackingNormal: false,
                                                        raw: raw(), modelVersion: "test"))
        XCTAssertThrowsError(try Geometry.makeSnapshot(geometry: camera(), calibration: patch(halfExtent: 0.005),
                                                        raw: raw(), modelVersion: "test"))
        let degenerate = CalibrationPatch(anchorID: UUID(), center: SIMD3(0, 0, -2), normal: .zero,
                                         tangent: SIMD3(1, 0, 0), bitangent: SIMD3(0, 1, 0), halfExtent: 0.18)
        XCTAssertThrowsError(try Geometry.makeSnapshot(geometry: camera(), calibration: degenerate,
                                                        raw: raw(), modelVersion: "test"))
        XCTAssertThrowsError(try Geometry.makeSnapshot(geometry: camera(), calibration: patch(),
                                                        raw: raw(confidence: []), modelVersion: "test"))
    }

    func testLowConfidencePlaneFailsInsteadOfPublishingUncalibratedDepth() {
        var confidence = Array(repeating: Float(5), count: 64 * 48)
        for y in 15...32 { for x in 22...41 { confidence[y * 64 + x] = 0.1 } }
        XCTAssertThrowsError(try Geometry.makeSnapshot(geometry: camera(), calibration: patch(),
                                                        raw: raw(confidence: confidence), modelVersion: "test"))
    }

    func testMeshNeverBridgesDepthDiscontinuities() throws {
        var values = Array(repeating: Float(1), count: 64 * 48)
        for y in 0..<48 { for x in 32..<64 { values[y * 64 + x] = 2 } }
        let snapshot = try Geometry.makeSnapshot(geometry: camera(), calibration: patch(center: SIMD3(-0.4, 0, -2)),
                                                  raw: raw(values: values), modelVersion: "test")
        var nearTriangles = 0, farTriangles = 0
        for offset in stride(from: 0, to: snapshot.indices.count, by: 3) {
            let zs = (0..<3).map { -snapshot.vertices[Int(snapshot.indices[offset + $0])].position.z }
            XCTAssertLessThan((zs.max() ?? 0) - (zs.min() ?? 0), 0.001)
            if zs[0] < 3 { nearTriangles += 1 } else { farTriangles += 1 }
        }
        XCTAssertGreaterThan(nearTriangles, 0)
        XCTAssertGreaterThan(farTriangles, 0)
    }

    func testDisparityCalibrationRecoversScaleShiftAndRejectsFrontalDegeneracy() throws {
        let geometry = camera()
        let normal = simd_normalize(SIMD3<Float>(0, 1, 1))
        let tilted = CalibrationPatch(anchorID: UUID(), center: SIMD3(0, 0, -2), normal: normal,
            tangent: SIMD3(1, 0, 0), bitangent: simd_normalize(SIMD3(0, 1, -1)), halfExtent: 0.8)
        var z = [Float](repeating: 0, count: 64 * 48)
        for y in 0..<48 { for x in 0..<64 {
            z[y * 64 + x] = Geometry.planeAxialDepth(pixel: SIMD2(Float(x), Float(y)),
                geometry: geometry, patch: tilted) ?? 0
        } }
        var disparity = z.map { $0 > 0 ? (1 / $0 - 0.1) / 0.2 : 0 }
        // Disconnected foreground is not allowed to determine the fit.
        for y in 20..<24 { for x in 26..<30 { disparity[y * 64 + x] = 5 } }
        var input = raw(values: disparity)
        input.semantics = .affineDisparity
        let snapshot = try Geometry.makeSnapshot(geometry: geometry, calibration: tilted,
                                                  raw: input, modelVersion: "DepthART")
        XCTAssertEqual(snapshot.scale, 0.2, accuracy: 0.00001)
        XCTAssertEqual(snapshot.calibrationShift, 0.1, accuracy: 0.00001)
        XCTAssertEqual(snapshot.metricDepth[10 * 64 + 30], z[10 * 64 + 30], accuracy: 0.0001)
        XCTAssertLessThan(snapshot.calibrationResidual, 0.001)
        var frontal = raw(depth: 2)
        frontal.semantics = .affineDisparity
        XCTAssertThrowsError(try Geometry.makeSnapshot(geometry: geometry, calibration: patch(),
                                                       raw: frontal, modelVersion: "DepthART")) { error in
            XCTAssertEqual(error as? GeometryError, .insufficientDepthVariation)
        }
    }

    func testFreshnessAndLatestOnlyMailbox() {
        XCTAssertEqual(Geometry.freshness(age: 0), 1)
        XCTAssertEqual(Geometry.freshness(age: 0.5), 1, accuracy: 0.00001)
        XCTAssertEqual(Geometry.freshness(age: 0.575), 0.5, accuracy: 0.00001)
        XCTAssertEqual(Geometry.freshness(age: 0.65), 0)
        XCTAssertEqual(Geometry.freshness(age: 1), 0)
        XCTAssertEqual(Geometry.freshness(age: -.infinity), 0)
        let mailbox = LatestMailbox<Int>()
        mailbox.replace(with: 1)
        mailbox.replace(with: 2)
        XCTAssertEqual(mailbox.take(), 2)
        XCTAssertNil(mailbox.take())
        mailbox.replace(with: 3)
        mailbox.clear()
        XCTAssertNil(mailbox.take())
    }
}
