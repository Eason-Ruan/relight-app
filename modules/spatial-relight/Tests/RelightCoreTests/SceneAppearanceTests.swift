import Foundation
import XCTest
@testable import RelightCore

final class SceneAppearanceTests: XCTestCase {
    func testAmbientRangeAndStrictBridgeTypes() throws {
        XCTAssertNil(try SceneAppearance.parseAmbient(nil))
        for value in [0.0, 0.5, 1.2] { XCTAssertEqual(try SceneAppearance.parseAmbient(value), value) }
        for value: Any in [-0.01, 1.21, Double.nan, Double.infinity, true, "0.5"] {
            XCTAssertThrowsError(try SceneAppearance.parseAmbient(value))
        }
        XCTAssertEqual(try SceneAppearance.parseBulbs(false), false)
        XCTAssertThrowsError(try SceneAppearance.parseBulbs(NSNumber(value:1)))
    }
    func testLegacySnapshotDefaultsAndAmbientRoundTripDoNotPersistBulbs() throws {
        let legacy: [String:Any] = ["schemaVersion":1,"lights":[],"appliedDraftSeq":0,"stateRevision":0,"createdAt":"legacy"]
        let decoded = try JSONDecoder().decode(CapturedSnapshot.self,from:JSONSerialization.data(withJSONObject:legacy))
        XCTAssertNil(decoded.ambientExposure)
        XCTAssertEqual(decoded.dictionary["ambientExposure"] as? Double, 0.5)
        var captured = decoded; captured.ambientExposure = 1.2
        let roundTrip = try JSONDecoder().decode(CapturedSnapshot.self,from:JSONEncoder().encode(captured))
        XCTAssertEqual(roundTrip.ambientExposure, 1.2)
        XCTAssertNil(roundTrip.dictionary["showBulbs"])
    }
}
