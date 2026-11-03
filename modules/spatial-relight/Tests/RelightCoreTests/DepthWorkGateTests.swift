import XCTest
@testable import RelightCore

final class DepthWorkGateTests: XCTestCase {
    func testSuspensionInvalidatesAlreadyRunningWorkAndRequiresExplicitResume() throws {
        let gate = DepthWorkGate()
        XCTAssertNil(gate.token(for: 7))
        gate.resume(epoch: 7)
        let old = try XCTUnwrap(gate.token(for: 7))
        gate.suspend(epoch: 7)
        XCTAssertFalse(gate.accepts(old))
        XCTAssertNil(gate.token(for: 7))
        gate.reset(epoch: 8)
        XCTAssertNil(gate.token(for: 8), "Reset must not restart a backgrounded session")
        gate.resume(epoch: 8)
        XCTAssertNotNil(gate.token(for: 8))
        XCTAssertNil(gate.token(for: 7))
        XCTAssertFalse(gate.accepts(old))
    }

    func testConsumerRevisionAndSameEpochResetInvalidateLateDepth() throws {
        let gate = DepthWorkGate()
        gate.resume(epoch: 4)
        let first = try XCTUnwrap(gate.token(for: 4))
        gate.setRevision(9)
        XCTAssertFalse(gate.accepts(first))
        let second = try XCTUnwrap(gate.token(for: 4))
        XCTAssertEqual(second.revision, 9)
        gate.reset(epoch: 4)
        XCTAssertFalse(gate.accepts(second))
        XCTAssertTrue(gate.accepts(try XCTUnwrap(gate.token(for: 4))))
    }

    func testCloseCannotBeReversedByQueuedResumeOrReset() throws {
        let gate = DepthWorkGate()
        gate.resume(epoch: 1)
        let inFlight = try XCTUnwrap(gate.token(for: 1))
        gate.close()
        for epoch in 1...10 {
            gate.resume(epoch: UInt64(epoch))
            gate.reset(epoch: UInt64(epoch))
            gate.setRevision(UInt64(epoch))
            XCTAssertNil(gate.token(for: UInt64(epoch)))
        }
        XCTAssertTrue(gate.isClosed)
        XCTAssertFalse(gate.isActive)
        XCTAssertFalse(gate.accepts(inFlight))
    }
}
