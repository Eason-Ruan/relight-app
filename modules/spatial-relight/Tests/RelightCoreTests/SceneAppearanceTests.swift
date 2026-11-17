import Foundation
import XCTest
@testable import RelightCore

final class SceneAppearanceTests: XCTestCase {
    func testPhotoDisplayModesAndReferenceRetainDisabledNumberedLamps() throws {
        var state=RenderState(); state.productPreview=true; state.imageMode=true
        var on=LightState(basePosition:.zero); on.lightId="on"
        var off=on; off.lightId="off"; off.enabled=false
        var zero=on; zero.lightId="zero"; zero.intensity=0
        state.lights=[on,off,zero]
        for mode in [BulbDisplayMode.body,.outline,.hidden] {
            state.bulbDisplayMode=mode
            XCTAssertEqual(state.markerLights.count,mode == .outline ? 1 : 0)
            XCTAssertEqual(state.selectableLights.count,mode == .hidden ? 0 : 1)
            XCTAssertEqual(state.drawsBulbBodies,mode == .body)
            state.mode = .camera; XCTAssertTrue(state.markerLights.isEmpty); XCTAssertFalse(state.drawsBulbBodies)
            state.mode = .lightReference; XCTAssertEqual(state.markerLights.map(\.lightId),["on","off","zero"]); XCTAssertFalse(state.drawsBulbBodies)
            state.mode = .relight
        }
        XCTAssertEqual(try SceneAppearance.parseBulbDisplayMode("outline"),.outline)
        for invalid:Any in ["invalid",true,1] { XCTAssertThrowsError(try SceneAppearance.parseBulbDisplayMode(invalid)) }
    }
    func testARMapRestorePreservesProductAppearanceAndResetsTracking() {
        let lamp = LightState(basePosition: .zero)
        var state = RenderState(showBulbs: true, productPreview: true, ambientExposure: 0.85,
                                activeLightId: lamp.lightId, mode: .camera, look: .typegpu)
        state.calibrationLocked = true
        state.beginARSession(epoch: 2, lights: [lamp], awaitingRelocalization: true)
        XCTAssertTrue(state.productPreview)
        XCTAssertTrue(state.showBulbs)
        XCTAssertEqual(state.ambientExposure, 0.85)
        XCTAssertEqual(state.activeLightId, lamp.lightId)
        XCTAssertEqual(state.mode, .camera)
        XCTAssertEqual(state.look, .typegpu)
        XCTAssertTrue(state.markerLights.isEmpty)
        XCTAssertFalse(state.lightingEnabled)
        XCTAssertFalse(state.calibrationLocked)
    }
    func testProductMarkersFollowBulbVisibilityAndNeverCoverTheOriginal() {
        var state = RenderState()
        var light = LightState(basePosition: .zero)
        light.intensity = 1
        state.lights = [light]
        XCTAssertEqual(state.markerLights.count, 1)
        state.productPreview = true
        XCTAssertTrue(state.markerLights.isEmpty)
        state.showBulbs = true
        XCTAssertTrue(state.markerLights.isEmpty)
        XCTAssertEqual(state.selectableLights.count, 1)
        state.mode = .camera
        XCTAssertTrue(state.markerLights.isEmpty)
        state.mode = .relight
        state.lights[0].enabled = false
        XCTAssertTrue(state.markerLights.isEmpty)
    }
    func testARLightReferenceShowsDisabledAndHiddenLampsOnlyAfterRelocalization() {
        var state = RenderState()
        state.productPreview = true
        state.mode = .lightReference
        let on = LightState(basePosition: .zero)
        var off = LightState(basePosition: .zero)
        off.enabled = false
        state.lights = [on, off]
        XCTAssertEqual(state.markerLights.map(\.lightId), [on.lightId, off.lightId])
        XCTAssertFalse(state.drawsBulbBodies)
        state.lightingEnabled = false
        XCTAssertTrue(state.markerLights.isEmpty)
        state.lightingEnabled = true
        state.mode = .camera
        XCTAssertTrue(state.markerLights.isEmpty)
    }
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
