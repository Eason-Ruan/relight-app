import XCTest
import CoreVideo
import simd
@testable import RelightCore

final class PhotoReconstructionTests: XCTestCase {
    private func frame(viewport: CGSize) throws -> FramePacket {
        var image: CVPixelBuffer?
        XCTAssertEqual(CVPixelBufferCreate(kCFAllocatorDefault, 640, 480, kCVPixelFormatType_32BGRA,
                                           nil, &image), kCVReturnSuccess)
        let display = ImageGeometry.displayTransform(imageSize: CGSize(width: 640, height: 480), viewport: viewport)
        var result = FramePacket(geometry: FrameGeometry(id: 1, timestamp: 1, epoch: 1,
            imageWidth: 640, imageHeight: 480, intrinsics: matrix_identity_float3x3,
            cameraToWorld: matrix_identity_float4x4), image: try XCTUnwrap(image),
            displayTransform: display, projection: matrix_identity_float4x4, trackingNormal: true, calibration: nil)
        result.imageMode = true
        return result
    }

    func testPhotoProjectionMatchesAspectFitAndTouchInverseForEveryLightKind() throws {
        for viewport in [CGSize(width: 300, height: 700), CGSize(width: 900, height: 300)] {
            let frame = try frame(viewport: viewport)
            var state = RenderState(); state.lightingEnabled = true; state.productPreview = true
            for (index, kind) in ["point", "spot", "area"].enumerated() {
                var light = LightState(basePosition: SIMD3(900, 700, 500))
                light.lightId = kind; light.space = "imageUV"; light.kind = kind
                light.u = 0.2; light.v = 0.8; light.zPreview = 1.2
                state.lights.append(light)
                let display = CGPoint(x: CGFloat(light.u), y: CGFloat(light.v)).applying(frame.displayTransform)
                let roundtrip = display.applying(frame.displayTransform.inverted())
                XCTAssertEqual(roundtrip.x, CGFloat(light.u), accuracy: 1e-6)
                XCTAssertEqual(roundtrip.y, CGFloat(light.v), accuracy: 1e-6)
                let lamp = try XCTUnwrap(ReconstructProjection.lamps(frame: frame, state: state, viewport: viewport).last)
                let aspect = ReconstructProjection.aspect(CGSize(width:640,height:480))
                XCTAssertEqual(lamp.kind, index)
                XCTAssertEqual(lamp.position.x, (light.u - 0.5) * aspect.x, accuracy: 1e-6)
                XCTAssertEqual(lamp.position.y, (light.v - 0.5) * aspect.y, accuracy: 1e-6)
                let marker=ImageGeometry.marker(light,imageSize:CGSize(width:640,height:480),viewport:viewport,imageToDisplay:frame.displayTransform)
                XCTAssertEqual(marker.center.x,display.x*viewport.width,accuracy:1e-5)
                XCTAssertEqual(marker.center.y,display.y*viewport.height,accuracy:1e-5)
                XCTAssertTrue(marker.contains(marker.center))
                XCTAssertEqual(lamp.position.z, 1.2, accuracy: 1e-6)
                XCTAssertEqual(lamp.direction, SIMD3(0, 0, -1))
            }
        }
    }

    func testPhotoAreaSamplesRespectSizeQuaternionAndGestureOverride() throws {
        let viewport = CGSize(width: 640, height: 480), frame = try frame(viewport: viewport)
        var state = RenderState(); state.lightingEnabled = true; state.productPreview = true
        var light = LightState(basePosition: .zero)
        light.lightId = "area"; light.space = "imageUV"; light.kind = "area"
        light.areaWidth = 0.6; light.areaHeight = 0.3
        state.lights = [light]
        let lamp = try XCTUnwrap(ReconstructProjection.lamps(frame: frame, state: state, viewport: viewport).first)
        XCTAssertEqual(lamp.samples.count, 9)
        XCTAssertEqual(lamp.lightId,"area")
        XCTAssertEqual(lamp.samples[4], lamp.position)
        XCTAssertEqual(lamp.samples[0].x, -0.2, accuracy: 1e-6)
        XCTAssertEqual(lamp.samples[0].y, 0.1, accuracy: 1e-6)
        let q = simd_quatf(angle: .pi / 2, axis: SIMD3(0, 0, 1)).vector
        light.orientationQuat = [q.x, q.y, q.z, q.w]; light.u = 0.7; light.zPreview = 1.8
        state.gestureLight = light
        let moved = try XCTUnwrap(ReconstructProjection.lamps(frame: frame, state: state, viewport: viewport).first)
        XCTAssertEqual(moved.position.x, (0.7 - 0.5) * 4 / 3, accuracy: 1e-6)
        XCTAssertEqual(moved.position.z, 1.8, accuracy: 1e-6)
        XCTAssertEqual(moved.right.x, 0, accuracy: 1e-6)
        XCTAssertEqual(moved.right.y, -1, accuracy: 1e-6)
        XCTAssertEqual(moved.samples[0].x - moved.position.x, 0.1, accuracy: 1e-6)
        XCTAssertEqual(moved.samples[0].y - moved.position.y, 0.2, accuracy: 1e-6)
    }
}
