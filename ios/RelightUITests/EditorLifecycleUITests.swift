import XCTest

/// Release app acceptance: real Expo module/View and offline resources, no Metro or fake AR.
final class EditorLifecycleUITests: XCTestCase {
    private func waitForPreview(_ app: XCUIApplication, landscape: Bool) {
        let preview = app.descendants(matching: .any).matching(identifier: "spatial-relight-preview").firstMatch
        let laidOut = XCTNSPredicateExpectation(predicate: NSPredicate { _, _ in
            guard preview.exists else { return false }
            let frame = preview.frame
            return frame.width > 0 && frame.height > 0 && (landscape ? frame.width > frame.height : frame.height > frame.width)
        }, object: nil)
        XCTAssertEqual(XCTWaiter.wait(for: [laidOut], timeout: 15), .completed)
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
        let app = XCUIApplication()
        app.launch()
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
            XCTAssertTrue(app.staticTexts["校准可视化"].exists)
            waitForPreview(app, landscape: false)
            app.buttons["灯光"].tap()
            XCTAssertTrue(app.staticTexts["离地高度"].exists)
            app.buttons["存档"].tap()
            XCTAssertTrue(app.staticTexts["本机保存"].exists)
            app.buttons["对比"].tap()
            XCTAssertTrue(app.staticTexts["深度模型：就绪"].waitForExistence(timeout: 60))
            XCTAssertTrue(app.buttons["DA V2 Small"].isSelected, "Every reopened editor starts with native V2 default")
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
                            app.buttons[model].isSelected && app.staticTexts["深度模型：就绪"].exists
                        }, object: nil)
                        XCTAssertEqual(XCTWaiter.wait(for: [selected], timeout: 60), .completed)
                        XCTAssertTrue(app.buttons[mode].isSelected, "Switching models preserves preview mode")
                        XCTAssertTrue(app.descendants(matching: .any).matching(identifier: "spatial-relight-preview").firstMatch.exists)
                    }
                }
                app.buttons["原图"].tap()
            }
            XCTAssertTrue(app.staticTexts["深度模型：就绪"].exists)
            let landscape = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
            landscape.name = "editor-landscape-\(index)"; landscape.lifetime = .keepAlways; add(landscape)
            XCUIDevice.shared.orientation = .portrait
            waitForPreview(app, landscape: false)
            app.buttons["补光"].tap()
            XCTAssertTrue(app.buttons["补光"].isSelected)
            XCTAssertTrue(app.staticTexts["深度模型：就绪"].exists)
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
