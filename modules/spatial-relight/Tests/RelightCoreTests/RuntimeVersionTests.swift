import XCTest
@testable import RelightCore

final class RuntimeVersionTests: XCTestCase {
    func testBridgeIdentityRemainsStableWhileSuspendRejectsLatePipelineWork() throws {
        var version = RuntimeVersions(sessionId: "session-a", sceneEpoch: 7)
        let context = try CommandContext(["sessionId": "session-a", "sceneEpoch": 7, "requestId": "r1"])
        let oldWork = version.processingEpoch
        try version.validate(context)
        version.invalidate()
        XCTAssertFalse(version.accepts(oldWork))
        XCTAssertTrue(version.accepts(version.processingEpoch))
        XCTAssertNoThrow(try version.validate(context))
        version.close()
        XCTAssertFalse(version.accepts(version.processingEpoch))
        XCTAssertThrowsError(try version.validate(context)) { XCTAssertEqual(($0 as? RelightError)?.code, "SESSION_CLOSED") }
    }
    func testDraftWatermarkCoalescesReorderedAndRepeatedRequests() {
        var version = RuntimeVersions(sessionId: "s", sceneEpoch: 1)
        XCTAssertTrue(version.requestDraft(3))
        XCTAssertFalse(version.requestDraft(2))
        XCTAssertFalse(version.requestDraft(3))
        XCTAssertEqual(version.appliedDraftSeq, 0)
        version.applyDraft(3); version.commit()
        XCTAssertEqual(version.appliedDraftSeq, 3)
        XCTAssertEqual(version.stateRevision, 1)
        XCTAssertEqual(version.eventSeq, 1)
    }
    func testContextRejectsCrossSessionAndFractionalEpochs() throws {
        let version = RuntimeVersions(sessionId: "a", sceneEpoch: 2)
        let stale = try CommandContext(["sessionId": "a", "sceneEpoch": 1, "requestId": "x"])
        XCTAssertThrowsError(try version.validate(stale)) { XCTAssertEqual(($0 as? RelightError)?.code, "STALE_SESSION") }
        XCTAssertThrowsError(try CommandContext(["sessionId": "a", "sceneEpoch": 1.5, "requestId": "x"]))
    }
    func testTelemetryCannotMakeALightingDraftStale() {
        var version = RuntimeVersions(sessionId: "s", sceneEpoch: 1)
        version.commit()
        let acknowledgedDocument = version.stateRevision
        let previousEvent = version.eventSeq
        for _ in 0..<50 { version.commit(documentChanged: false) }
        XCTAssertEqual(version.stateRevision, acknowledgedDocument)
        XCTAssertEqual(version.eventSeq, previousEvent + 50)
        version.commit()
        XCTAssertEqual(version.stateRevision, acknowledgedDocument + 1)
        XCTAssertEqual(version.eventSeq, previousEvent + 51)
    }

    func testSupportedLightingFeaturesAndNonfiniteColorValidation() throws {
        var draft = LightDraft(lightId: "light", space: "arWorld",
            pose: LightPose(positionM: PositionM(x: 0, y: 0.6, z: 0), orientationQuat: [0,0,0,1]),
            colorMode: "rgb", colorInputRGB: [1,0.5,0], intensityScale: 1)
        XCTAssertNoThrow(try draft.validate())
        draft.colorInputRGB = [.nan, 0, 0]
        XCTAssertThrowsError(try draft.validate())
        draft.colorInputRGB = [1, 1, 1]; draft.pose.orientationQuat = [0,1,0,0]
        XCTAssertNoThrow(try draft.validate())
        draft.pose.orientationQuat = [0,0,0,1]; draft.colorMode = "temperature"; draft.colorTemperatureK = 6500
        draft.colorInputRGB = nil
        XCTAssertNoThrow(try draft.validate())
        draft.colorMode = "rgb"; draft.colorTemperatureK = nil; draft.space = "imageUV"
        draft.colorInputRGB = [1, 1, 1]
        XCTAssertThrowsError(try draft.validate(), "An AR pose cannot silently become an image pose")
    }
}
