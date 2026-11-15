import XCTest

/// Release app acceptance: real Expo module/View and offline resources, no Metro or fake AR.
final class EditorLifecycleUITests: XCTestCase {
    /// Seed an image with tools/prepare_photo_ui_fixture.py before running this case.
    func testPhotoProjectImportMultiLightSaveAndReopen() throws {
        let environment = ProcessInfo.processInfo.environment
        guard environment["RELIGHT_PHOTO_UI_FIXTURE"] == "1" || environment["TEST_RUNNER_RELIGHT_PHOTO_UI_FIXTURE"] == "1" else {
            throw XCTSkip("Seed tools/prepare_photo_ui_fixture.py and run with TEST_RUNNER_RELIGHT_PHOTO_UI_FIXTURE=1 to validate the real photo import flow.")
        }
        continueAfterFailure = false
        XCUIDevice.shared.orientation = .portrait
        let app = XCUIApplication()
        app.launch()
        let entry = app.buttons["选择照片并打开补光"]
        XCTAssertTrue(entry.waitForExistence(timeout: 30))
        if !entry.isHittable {app.swipeDown()}
        entry.tap()
        let fixture = app.cells.matching(NSPredicate(format: "label CONTAINS %@", "relight-photo-ui-fixture")).firstMatch
        if !fixture.waitForExistence(timeout: 4) {
            let browse = app.buttons.matching(NSPredicate(format: "label IN %@", ["Browse", "浏览"])).firstMatch
            if browse.exists {browse.tap()}
            let local = app.cells.matching(NSPredicate(format: "label CONTAINS %@", "iPhone")).firstMatch
            if local.waitForExistence(timeout: 5) {local.tap()}
            let downloads = app.cells.matching(NSPredicate(format: "identifier IN %@", ["Downloads", "下载"])).firstMatch
            if downloads.waitForExistence(timeout: 5) {downloads.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.25)).tap()}
        }
        XCTAssertTrue(fixture.waitForExistence(timeout: 10), app.debugDescription)
        fixture.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.25)).tap()
        let preview = app.descendants(matching: .any).matching(identifier: "photo-relight-preview").firstMatch
        XCTAssertTrue(preview.waitForExistence(timeout: 30), app.debugDescription)
        func scrollControls(up: Bool) {
            let start = app.coordinate(withNormalizedOffset: CGVector(dx: 0.90, dy: up ? 0.88 : 0.64))
            let end = app.coordinate(withNormalizedOffset: CGVector(dx: 0.90, dy: up ? 0.64 : 0.88))
            start.press(forDuration: 0.05, thenDragTo: end)
        }
        func reveal(_ element: XCUIElement) {
            for _ in 0..<7 where !element.isHittable {scrollControls(up: true)}
            XCTAssertTrue(element.isHittable, element.debugDescription)
        }
        app.buttons["＋矩形面光"].tap()
        let singleLight = app.staticTexts.matching(NSPredicate(format: "label CONTAINS %@", "1 / 8 启用")).firstMatch
        let saveEnabled = XCTNSPredicateExpectation(predicate: NSPredicate { _, _ in
            app.buttons["保存"].isEnabled && singleLight.exists
        }, object: nil)
        XCTAssertEqual(XCTWaiter.wait(for: [saveEnabled], timeout: 120), .completed)
        XCTAssertTrue(app.buttons["经典"].isSelected)
        for look in ["经典", "TypeGPU", "经典"] {
            app.buttons[look].tap()
            XCTAssertTrue(app.buttons[look].isSelected)
            XCTAssertTrue(singleLight.exists)
            let image = XCTAttachment(screenshot: preview.screenshot())
            image.name = "photo-single-area-\(look)"
            image.lifetime = .keepAlways
            add(image)
        }
        for name in ["＋点光", "＋聚光"] {app.buttons[name].tap()}
        XCTAssertTrue(app.staticTexts.matching(NSPredicate(format: "label CONTAINS %@", "3 / 8 启用")).firstMatch.exists)
        app.buttons["1 · 矩形面光"].tap()
        let initialShot = XCTAttachment(screenshot: XCUIScreen.main.screenshot()); initialShot.name = "photo-demo-three-lights"; initialShot.lifetime = .keepAlways; add(initialShot)
        let aim = app.buttons["选点瞄准"]
        reveal(aim); aim.tap()
        let angle = app.descendants(matching: .any).matching(NSPredicate(format: "label == %@", "水平角度 °")).firstMatch
        reveal(angle)
        let angleLabel = app.staticTexts.matching(NSPredicate(format: "label BEGINSWITH %@", "水平角度 ° ·")).firstMatch
        let before = angleLabel.label
        preview.coordinate(withNormalizedOffset: CGVector(dx: 0.65, dy: 0.45)).tap()
        let aimed = XCTNSPredicateExpectation(predicate: NSPredicate {_,_ in angleLabel.label != before}, object: nil)
        XCTAssertEqual(XCTWaiter.wait(for: [aimed], timeout: 15), .completed)
        let distance = app.descendants(matching: .any).matching(NSPredicate(format: "label == %@", "前后距离 / 原图短边")).firstMatch
        for _ in 0..<7 where !distance.isHittable {scrollControls(up: false)}
        reveal(distance)
        distance.coordinate(withNormalizedOffset: CGVector(dx: 0.444, dy: 0.5)).press(forDuration: 0.05, thenDragTo: distance.coordinate(withNormalizedOffset: CGVector(dx: 0.65, dy: 0.5)))
        let save = app.buttons["保存"]
        let ready = XCTNSPredicateExpectation(predicate: NSPredicate {_,_ in save.isEnabled}, object: nil)
        XCTAssertEqual(XCTWaiter.wait(for: [ready], timeout: 120), .completed)
        save.tap()
        XCTAssertTrue(app.staticTexts["已保存照片布光"].waitForExistence(timeout: 20))
        let shot = XCTAttachment(screenshot: XCUIScreen.main.screenshot()); shot.name = "photo-demo-multilight"; shot.lifetime = .keepAlways; add(shot)
        app.buttons["返回"].tap()
        XCTAssertTrue(entry.waitForExistence(timeout: 15))
        let project = app.buttons["打开"].firstMatch
        for _ in 0..<6 where !project.isHittable {app.swipeUp()}
        XCTAssertTrue(project.exists, app.debugDescription)
        project.tap()
        XCTAssertTrue(preview.waitForExistence(timeout: 30))
        XCTAssertTrue(app.staticTexts.matching(NSPredicate(format: "label CONTAINS %@", "3 / 8 启用")).firstMatch.waitForExistence(timeout: 20))
    }
    private func waitForPreview(_ app: XCUIApplication, landscape: Bool) {
        let preview = app.descendants(matching: .any).matching(identifier: "spatial-relight-preview").firstMatch
        let laidOut = XCTNSPredicateExpectation(predicate: NSPredicate { _, _ in
            guard preview.exists else { return false }
            let frame = preview.frame
            return frame.width > 0 && frame.height > 0 && (landscape ? frame.width > frame.height : frame.height > frame.width)
        }, object: nil)
        XCTAssertEqual(XCTWaiter.wait(for: [laidOut], timeout: 15), .completed,
                       "Expected landscape=\(landscape), app=\(app.frame), preview=\(preview.frame)")
    }

    private func assertControlsFitHorizontally(_ app: XCUIApplication) {
        for id in ["editor-controls", "editor-notice", "editor-placement-card", "editor-placement-help"] {
            let element = app.descendants(matching: .any).matching(identifier: id).firstMatch
            XCTAssertTrue(element.exists, id)
            XCTAssertGreaterThanOrEqual(element.frame.minX, app.frame.minX - 1, id)
            XCTAssertLessThanOrEqual(element.frame.maxX, app.frame.maxX + 1, id)
        }
    }

    func testRepeatedEditorEntryExitAndRotationOnSimulator() throws {
        continueAfterFailure = false
        XCUIDevice.shared.orientation = .portrait
        let app = XCUIApplication()
        app.launch()
        func readyModel(_ backend: String) -> XCUIElement {
            app.staticTexts.matching(NSPredicate(format: "label BEGINSWITH %@", "深度模型：就绪 · " + backend)).firstMatch
        }
        let coreMLReady = readyModel("CoreML CPU+ANE")
        let open = app.buttons.matching(NSPredicate(format: "label CONTAINS %@", "打开演示")).firstMatch
        XCTAssertTrue(open.waitForExistence(timeout: 30))
        for index in 0..<3 {
            open.tap()
            XCTAssertTrue(app.staticTexts["空间补光"].waitForExistence(timeout: 15))
            waitForPreview(app, landscape: false)
            let unavailable = app.staticTexts.matching(NSPredicate(format: "label CONTAINS %@", "模拟器无法提供相机和空间追踪")).firstMatch
            XCTAssertTrue(unavailable.exists)
            assertControlsFitHorizontally(app)
            app.buttons["校准"].tap()
            XCTAssertTrue(app.staticTexts["自动选面与手动锁定"].exists)
            waitForPreview(app, landscape: false)
            app.buttons["灯光"].tap()
            XCTAssertTrue(app.staticTexts["离地高度"].exists)
            app.buttons["存档"].tap()
            XCTAssertTrue(app.staticTexts["本机保存"].exists)
            app.buttons["对比"].tap()
            let defaultSource = app.staticTexts["当前来源：DepthART Small · 448×448"]
            XCTAssertTrue(defaultSource.waitForExistence(timeout: 60))
            XCTAssertTrue(app.buttons["经典"].isSelected)
            app.buttons["TypeGPU"].tap()
            XCTAssertTrue(app.buttons["TypeGPU"].isSelected)
            XCTAssertTrue(app.buttons["设备默认"].isSelected, "Every reopened editor starts with device default selection")
            XCTAssertFalse(app.buttons["DA V2 Small"].isSelected)
            XCTAssertTrue(app.buttons["DepthART Base"].exists)
            if index == 0 {
                for model in ["DepthART Base", "DepthART Small"] {
                    app.buttons[model].tap()
                    XCTAssertTrue(app.buttons[model].isSelected)
                    XCTAssertTrue(readyModel("TypeGPU/WebGPU").waitForExistence(timeout: 60))
                    XCTAssertTrue(app.buttons["TypeGPU"].isSelected)
                }
            }
            app.buttons["DA V2 Small"].tap()
            XCTAssertTrue(coreMLReady.waitForExistence(timeout: 60))
            XCUIDevice.shared.orientation = .landscapeLeft
            waitForPreview(app, landscape: true)
            app.buttons["原图"].tap() // An interaction also waits for rotation animations to settle.
            XCTAssertTrue(app.buttons["原图"].isSelected)
            if index == 0 {
                for mode in ["原图", "补光", "深度", "法线"] {
                    app.buttons[mode].tap()
                    for model in ["DA3", "DA V2 Small"] {
                        app.buttons[model].tap()
                        let selected = XCTNSPredicateExpectation(predicate: NSPredicate { _, _ in
                            app.buttons[model].isSelected && coreMLReady.exists
                        }, object: nil)
                        XCTAssertEqual(XCTWaiter.wait(for: [selected], timeout: 60), .completed)
                        XCTAssertFalse(app.buttons["设备默认"].isSelected, "Explicit models force the monocular source")
                        XCTAssertTrue(app.buttons[mode].isSelected, "Switching models preserves preview mode")
                        XCTAssertTrue(app.descendants(matching: .any).matching(identifier: "spatial-relight-preview").firstMatch.exists)
                    }
                }
                app.buttons["设备默认"].tap()
                XCTAssertTrue(app.buttons["设备默认"].isSelected)
                XCTAssertFalse(app.buttons["DA V2 Small"].isSelected)
                XCTAssertTrue(defaultSource.waitForExistence(timeout: 15))
                app.buttons["DA V2 Small"].tap()
                app.buttons["原图"].tap()
            }
            XCTAssertTrue(coreMLReady.waitForExistence(timeout: 60))
            let landscape = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
            landscape.name = "editor-landscape-\(index)"; landscape.lifetime = .keepAlways; add(landscape)
            XCUIDevice.shared.orientation = .portrait
            waitForPreview(app, landscape: false)
            app.buttons["补光"].tap()
            XCTAssertTrue(app.buttons["补光"].isSelected)
            XCTAssertTrue(app.buttons["TypeGPU"].isSelected)
            XCTAssertTrue(coreMLReady.exists)
            if index == 0 {
                let portrait = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
                portrait.name = "editor-portrait"; portrait.lifetime = .keepAlways; add(portrait)
            }
            // Leave DA3 selected so reopening must reset rather than reuse JS state.
            app.buttons["DA3"].tap()
            XCTAssertTrue(app.buttons["DA3"].isSelected)
            app.buttons["‹ 返回"].tap()
            XCTAssertTrue(open.waitForExistence(timeout: 15))
        }
        app.terminate()
        app.launch()
        XCTAssertTrue(open.waitForExistence(timeout: 30))
    }
}
