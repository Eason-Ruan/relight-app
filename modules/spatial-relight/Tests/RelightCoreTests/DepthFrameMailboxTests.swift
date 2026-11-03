import XCTest
import CoreVideo
import simd
@testable import RelightCore

final class DepthFrameMailboxTests: XCTestCase {
    private func frame(id: UInt64, calibrationID: UUID = UUID()) throws -> FramePacket {
        var image: CVPixelBuffer?
        XCTAssertEqual(CVPixelBufferCreate(kCFAllocatorDefault, 16, 16,
            kCVPixelFormatType_420YpCbCr8BiPlanarFullRange, nil, &image), kCVReturnSuccess)
        return FramePacket(
            geometry: FrameGeometry(id: id, timestamp: Double(id), epoch: 7,
                imageWidth: 16, imageHeight: 16, intrinsics: matrix_identity_float3x3,
                cameraToWorld: matrix_identity_float4x4),
            image: try XCTUnwrap(image), displayTransform: .identity,
            projection: matrix_identity_float4x4, trackingNormal: true,
            calibration: CalibrationPatch(anchorID: calibrationID, center: SIMD3(0, 0, -2),
                normal: SIMD3(0, 0, 1), tangent: SIMD3(1, 0, 0),
                bitangent: SIMD3(0, 1, 0), halfExtent: 0.2))
    }

    func testDelayedMailboxWriteCannotRelabelOldFrameWithNewConsumerRevision() throws {
        let gate = DepthWorkGate()
        let mailbox = DepthFrameMailbox()
        gate.resume(epoch: 7)
        gate.setRevision(10)
        let oldFrame = try frame(id: 1)
        // submit() has read its gate token but has not acquired the mailbox lock yet.
        let submittedToken = try XCTUnwrap(gate.token(for: oldFrame.geometry.epoch))
        gate.setRevision(11)
        mailbox.clear()
        // Resume that delayed producer after setConsumerRevision has cleared the slot.
        XCTAssertTrue(mailbox.replace(oldFrame, token: submittedToken))
        mailbox.consumeWakeup()
        XCTAssertTrue(mailbox.hasPending)
        XCTAssertNil(mailbox.takeCurrent(using: gate), "The inference dequeue boundary must discard the old calibration frame")
        XCTAssertFalse(mailbox.hasPending)

        let currentFrame = try frame(id: 2)
        let currentToken = try XCTUnwrap(gate.token(for: currentFrame.geometry.epoch))
        XCTAssertTrue(mailbox.replace(currentFrame, token: currentToken))
        mailbox.consumeWakeup()
        let accepted = try XCTUnwrap(mailbox.takeCurrent(using: gate))
        XCTAssertEqual(accepted.frame.geometry.id, 2)
        XCTAssertEqual(accepted.frame.calibration?.anchorID, currentFrame.calibration?.anchorID)
        XCTAssertNotEqual(accepted.frame.calibration?.anchorID, oldFrame.calibration?.anchorID)
        XCTAssertEqual(accepted.token.revision, 11)
        XCTAssertEqual(accepted.token, currentToken, "The original submission token must reach preprocessing unchanged")
    }

    func testDelayedWriteFromBeforeSuspensionCannotRestartAfterSameEpochResume() throws {
        let gate = DepthWorkGate()
        let mailbox = DepthFrameMailbox()
        gate.resume(epoch: 7)
        let oldFrame = try frame(id: 1)
        let submittedToken = try XCTUnwrap(gate.token(for: 7))
        gate.suspend(epoch: 7)
        mailbox.clear()
        gate.resume(epoch: 7)
        _ = mailbox.replace(oldFrame, token: submittedToken)
        mailbox.consumeWakeup()
        XCTAssertNil(mailbox.takeCurrent(using: gate))
        let currentToken = try XCTUnwrap(gate.token(for: 7))
        _ = mailbox.replace(try frame(id: 2), token: currentToken)
        let accepted = try XCTUnwrap(mailbox.takeCurrent(using: gate))
        XCTAssertEqual(accepted.frame.geometry.id, 2)
        XCTAssertEqual(accepted.token, currentToken)
        XCTAssertNotEqual(accepted.token.generation, submittedToken.generation)
    }

    func testLatestFrameReplacementKeepsOneWakeAndOneQueuedSubmission() throws {
        let gate = DepthWorkGate()
        let mailbox = DepthFrameMailbox()
        gate.resume(epoch: 7)
        let token = try XCTUnwrap(gate.token(for: 7))
        XCTAssertTrue(mailbox.replace(try frame(id: 1), token: token))
        XCTAssertFalse(mailbox.replace(try frame(id: 2), token: token))
        mailbox.clear()
        XCTAssertFalse(mailbox.replace(try frame(id: 3), token: token), "The already queued control wakeup still owns delivery")
        mailbox.consumeWakeup()
        let newest = try XCTUnwrap(mailbox.takeCurrent(using: gate))
        XCTAssertEqual(newest.frame.geometry.id, 3)
        XCTAssertEqual(newest.token, token)
        XCTAssertNil(mailbox.takeCurrent(using: gate))
        XCTAssertTrue(mailbox.replace(try frame(id: 4), token: token))
    }
}
