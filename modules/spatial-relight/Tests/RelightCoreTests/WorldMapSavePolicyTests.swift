import XCTest
@testable import RelightCore

final class WorldMapSavePolicyTests: XCTestCase {
    func testBothUsableARKitMapStatesAllowSaving() {
        for mapping in ["extending", "mapped"] {
            XCTAssertTrue(WorldMapSavePolicy.canSave(mapping: mapping, trackingNormal: true,
                restoring: false, restoreTimedOut: false), mapping)
        }
    }

    func testIncompleteMapsCannotBeSaved() {
        for mapping in ["notAvailable", "limited"] {
            XCTAssertFalse(WorldMapSavePolicy.canSave(mapping: mapping, trackingNormal: true,
                restoring: false, restoreTimedOut: false), mapping)
        }
    }

    func testUsableMapDoesNotBypassTrackingAndRestorationGuards() {
        for mapping in ["extending", "mapped"] {
            XCTAssertFalse(WorldMapSavePolicy.canSave(mapping: mapping, trackingNormal: false,
                restoring: false, restoreTimedOut: false), mapping)
            XCTAssertFalse(WorldMapSavePolicy.canSave(mapping: mapping, trackingNormal: true,
                restoring: true, restoreTimedOut: false), mapping)
            XCTAssertFalse(WorldMapSavePolicy.canSave(mapping: mapping, trackingNormal: true,
                restoring: false, restoreTimedOut: true), mapping)
        }
    }
}
