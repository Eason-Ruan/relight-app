import Foundation
import XCTest
@testable import RelightCore

/// Exercise persisted/bridge payloads, rather than constructing already-valid native states.
final class NativeLightContractTests: XCTestCase {
    private func payload(kind: String = "point") -> [String: Any] {
        ["lightId": "contract-lamp", "space": "arWorld", "kind": kind, "enabled": true,
         "pose": ["positionM": ["x": 0.2, "y": 0.8, "z": -1.0],
                  "orientationQuat": [0.0, 0.0, 0.0, 1.0]],
         "colorMode": "rgb", "colorInputRGB": [0.8, 0.4, 0.2], "intensityScale": 1.0,
         "areaWidth": 0.6, "areaHeight": 0.4, "softness": 0.2, "coneAngleDeg": 45.0]
    }

    private func decode(_ value: [String: Any]) throws -> LightDraft {
        try JSONDecoder().decode(LightDraft.self, from: JSONSerialization.data(withJSONObject: value))
    }
    private func bridgePayload(kind: String = "point") -> [String: Any] {
        var value = payload(kind: kind)
        let allowed: Set<String> = kind == "area" ? ["areaWidth", "areaHeight", "softness"] : kind == "spot" ? ["softness", "coneAngleDeg"] : []
        for field in Set(["areaWidth", "areaHeight", "softness", "coneAngleDeg"]).subtracting(allowed) { value.removeValue(forKey: field) }
        return value
    }
    private func validateBridge(_ value: [String: Any]) throws {
        try LightDraft.validateBridgeFields([value])
        try decode(value).validate()
    }

    private func assertInvalid(_ value: [String: Any], file: StaticString = #filePath, line: UInt = #line) {
        XCTAssertThrowsError(try decode(value).validate(), file: file, line: line)
    }

    func testLegacyPointPayloadDefaultsWithoutLosingItsPositionOrIdentity() throws {
        var old = payload()
        for key in ["kind", "enabled", "areaWidth", "areaHeight", "softness", "coneAngleDeg"] { old.removeValue(forKey: key) }
        let draft = try decode(old)
        try draft.validate()
        let encoded = try XCTUnwrap(JSONSerialization.jsonObject(with: JSONEncoder().encode(draft)) as? [String: Any])
        XCTAssertEqual(encoded["lightId"] as? String, "contract-lamp")
        XCTAssertEqual(encoded["kind"] as? String, "point")
        XCTAssertEqual(encoded["enabled"] as? Bool, true)
        let pose = try XCTUnwrap(encoded["pose"] as? [String: Any])
        XCTAssertEqual(pose["orientationQuat"] as? [Double], [0, 0, 0, 1])
        XCTAssertEqual((pose["positionM"] as? [String: Double])?["z"], -1)
    }

    func testAllKindsAcceptNormalizedDirectionalQuaternionAndRejectUndefinedRotation() throws {
        for kind in ["point", "area", "spot"] {
            var draft = try decode(payload(kind: kind))
            draft.pose.orientationQuat = [0, Float(sin(Double.pi / 4)), 0, Float(cos(Double.pi / 4))]
            XCTAssertNoThrow(try draft.validate(), kind)
            let invalidQuaternions: [[Float]] = [[], [0, 0, 1], [0, 0, 0, 0], [0, 0, 0, 2], [.nan, 0, 0, 1]]
            for quaternion in invalidQuaternions {
                draft.pose.orientationQuat = quaternion
                XCTAssertThrowsError(try draft.validate(), "\(kind): \(quaternion)")
            }
        }
        assertInvalid(payload(kind: "unknown-emitter"))
    }

    func testIntensityAndColorValidationIncludesDisabledLights() throws {
        for enabled in [true, false] {
            for intensity in [0.0, 4.0] {
                var value = payload(); value["enabled"] = enabled; value["intensityScale"] = intensity
                XCTAssertNoThrow(try decode(value).validate())
            }
            for intensity in [-0.01, 4.01] {
                var value = payload(); value["enabled"] = enabled; value["intensityScale"] = intensity
                assertInvalid(value)
            }
            var disabledPayload = payload(); disabledPayload["enabled"] = enabled
            var draft = try decode(disabledPayload)
            draft.colorInputRGB = [.nan, 0.5, 0.5]
            XCTAssertThrowsError(try draft.validate())
            draft.colorInputRGB = [1.01, 0.5, 0.5]
            XCTAssertThrowsError(try draft.validate())
        }
    }

    func testTemperatureRangeAndAreaSpotParameterBoundaries() throws {
        for kelvin in [2700.0, 8000.0] {
            var value = payload(); value["colorMode"] = "temperature"; value["colorTemperatureK"] = kelvin
            value.removeValue(forKey: "colorInputRGB")
            XCTAssertNoThrow(try decode(value).validate())
        }
        for kelvin in [2699.0, 8001.0] {
            var value = payload(); value["colorMode"] = "temperature"; value["colorTemperatureK"] = kelvin
            value.removeValue(forKey: "colorInputRGB")
            assertInvalid(value)
        }
        for (field, minimum, maximum) in [("areaWidth", 0.05, 2.0), ("areaHeight", 0.05, 2.0),
                                          ("softness", 0.0, 1.0), ("coneAngleDeg", 5.0, 120.0)] {
            for boundary in [minimum, maximum] {
                var value = payload(kind: field == "coneAngleDeg" ? "spot" : "area"); value[field] = boundary
                XCTAssertNoThrow(try decode(value).validate(), "\(field)=\(boundary)")
            }
            for outside in [minimum - 0.01, maximum + 0.01] {
                var value = payload(kind: field == "coneAngleDeg" ? "spot" : "area"); value[field] = outside
                assertInvalid(value)
            }
        }
    }

    func testCollectionLimitCountsEnabledLightsAndNeverSilentlyDropsDocuments() throws {
        XCTAssertNoThrow(try LightDraft.validateCollection([], space: "arWorld"))
        var drafts: [LightDraft] = []
        for index in 0..<20 {
            var value = payload(); value["lightId"] = "lamp-\(index)"; value["enabled"] = index < 8
            drafts.append(try decode(value))
        }
        XCTAssertNoThrow(try LightDraft.validateCollection(drafts, space: "arWorld"))
        drafts[8].enabled = true
        XCTAssertThrowsError(try LightDraft.validateCollection(drafts, space: "arWorld")) {
            XCTAssertEqual(($0 as? RelightError)?.code, "MAX_LIGHTS_EXCEEDED")
        }
        drafts[8].enabled = false
        drafts[19].lightId = drafts[0].lightId
        XCTAssertThrowsError(try LightDraft.validateCollection(drafts, space: "arWorld"), "Disabled duplicate IDs still corrupt editing identity")
    }

    func testImagePoseAndDimensionsUseTheirOwnBounds() throws {
        var image = payload(kind: "area")
        image["space"] = "imageUV"
        image["pose"] = ["u": 0.5, "v": 0.5, "zPreview": 1.0, "orientationQuat": [0.0, 0.0, 0.0, 1.0]]
        for size in [0.02, 1.0] {
            image["areaWidth"] = size; image["areaHeight"] = size
            XCTAssertNoThrow(try decode(image).validate())
        }
        for size in [0.019, 1.01] {
            image["areaWidth"] = size; image["areaHeight"] = 0.2
            assertInvalid(image)
        }
        image["areaWidth"] = 0.3
        for (field, good, bad) in [("u", [-20.0, -0.01, 0.0, 1.0, 1.01, 20.0], []), ("v", [-20.0, -0.01, 0.0, 1.0, 1.01, 20.0], []),
                                  ("zPreview", [-0.66, -0.2, 0.0, 0.2, 2.0], [-0.661, 2.01])] {
            for value in good {
                var variant = image
                var pose = try XCTUnwrap(image["pose"] as? [String: Any]); pose[field] = value; variant["pose"] = pose
                XCTAssertNoThrow(try decode(variant).validate())
            }
            for value in bad {
                var variant = image
                var pose = try XCTUnwrap(image["pose"] as? [String: Any]); pose[field] = value; variant["pose"] = pose
                assertInvalid(variant)
            }
        }
        let photo = try decode(image), ar = try decode(payload())
        XCTAssertThrowsError(try LightDraft.validateCollection([photo, ar], space: "imageUV"))
        XCTAssertThrowsError(try LightDraft.validateCollection([photo], space: "arWorld"))
    }

    func testAimTargetRoundTripAndFiniteOffCanvasCoordinates() throws {
        var value=bridgePayload();value["aimTarget"]=["x":0.4,"y":1.2,"z":-3.0]
        let draft=try decode(value);try draft.validate()
        let decoded=try JSONDecoder().decode(LightDraft.self,from:JSONEncoder().encode(draft))
        XCTAssertEqual(decoded.aimTarget,PositionM(x:0.4,y:1.2,z:-3))
        var invalid=draft;invalid.aimTarget=PositionM(x:.nan,y:0,z:0)
        XCTAssertThrowsError(try invalid.validate())
        var photo=draft;photo.space="imageUV";photo.pose=LightPose(u:-5,v:8,zPreview:0)
        XCTAssertNoThrow(try photo.validate())
        photo.pose.u = .infinity;XCTAssertThrowsError(try photo.validate())
    }
    func testBridgeRejectsWrongTypesAndFieldsThatContradictTheSelectedColorOrSpace() throws {
        XCTAssertNoThrow(try validateBridge(bridgePayload()))
        for (field, wrong) in [("enabled", 1 as Any), ("kind", 2 as Any),
                               ("areaWidth", "wide" as Any), ("softness", NSNull() as Any)] {
            var value = bridgePayload(kind: field == "areaWidth" || field == "softness" ? "area" : "point"); value[field] = wrong
            XCTAssertThrowsError(try validateBridge(value), field)
        }
        var rgbWithKelvin = bridgePayload(); rgbWithKelvin["colorTemperatureK"] = 2700
        XCTAssertThrowsError(try LightDraft.validateBridgeFields([rgbWithKelvin]))
        var temperatureWithRGB = bridgePayload(); temperatureWithRGB["colorMode"] = "temperature"; temperatureWithRGB["colorTemperatureK"] = 2700
        XCTAssertThrowsError(try LightDraft.validateBridgeFields([temperatureWithRGB]))
        var arWithImagePose = bridgePayload(), pose = try XCTUnwrap(arWithImagePose["pose"] as? [String: Any])
        pose["u"] = NSNull(); arWithImagePose["pose"] = pose
        XCTAssertThrowsError(try LightDraft.validateBridgeFields([arWithImagePose]), "Even null foreign pose fields must not leak across coordinate spaces")
    }
}
