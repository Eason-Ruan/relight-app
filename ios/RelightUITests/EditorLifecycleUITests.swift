import XCTest

/// Release app acceptance: real Expo module/View and offline resources, no Metro or fake AR.
final class EditorLifecycleUITests: XCTestCase {
    func testRepeatedEditorEntryExitAndRotationOnSimulator() throws {
        continueAfterFailure = false
        let app = XCUIApplication()
        app.launch()
        let open = app.buttons.matching(NSPredicate(format: "label CONTAINS %@", "打开演示")).firstMatch
        XCTAssertTrue(open.waitForExistence(timeout: 30))
        for index in 0..<3 {
            open.tap()
            XCTAssertTrue(app.staticTexts["空间补光"].waitForExistence(timeout: 15))
            XCTAssertTrue(app.staticTexts["深度模型：就绪"].waitForExistence(timeout: 60))
            let unavailable = app.staticTexts.matching(NSPredicate(format: "label CONTAINS %@", "模拟器无法提供相机和空间追踪")).firstMatch
            XCTAssertTrue(unavailable.exists)
            XCUIDevice.shared.orientation = .landscapeLeft
            XCTAssertTrue(app.staticTexts["深度模型：就绪"].exists)
            let landscape = XCTAttachment(screenshot: app.screenshot())
            landscape.name = "editor-landscape-\(index)"; landscape.lifetime = .keepAlways; add(landscape)
            XCUIDevice.shared.orientation = .portrait
            XCTAssertTrue(app.staticTexts["深度模型：就绪"].exists)
            if index == 0 {
                let portrait = XCTAttachment(screenshot: app.screenshot())
                portrait.name = "editor-portrait"; portrait.lifetime = .keepAlways; add(portrait)
            }
            app.buttons["‹ 返回"].tap()
            XCTAssertTrue(open.waitForExistence(timeout: 15))
        }
        app.terminate()
        app.launch()
        XCTAssertTrue(open.waitForExistence(timeout: 30))
    }
}
