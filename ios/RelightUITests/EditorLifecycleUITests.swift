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
        let open = app.buttons["打开旧版 AR / LiDAR"]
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

/// Real-camera acceptance only. No benchmark/replay launch arguments, AR mocks,
/// or app-private test hooks. A person moves the phone for mapping/relocalization.
final class ReconstructARUITests: XCTestCase {
    private var app: XCUIApplication!
    private var mappingTimeout: TimeInterval = 180

    override func setUpWithError() throws {
        #if targetEnvironment(simulator)
        throw XCTSkip("Real AR acceptance requires a physical iPhone; simulator/replay cannot satisfy it.")
        #else
        let env = ProcessInfo.processInfo.environment
        guard env["RELIGHT_REAL_AR_UI"] == "1" || env["TEST_RUNNER_RELIGHT_REAL_AR_UI"] == "1" else {
            throw XCTSkip("Run tools/test_reconstruct_ar_ui.sh after the benchmark, with a person ready to move the phone.")
        }
        mappingTimeout = min(600, max(30, Double(env["TEST_RUNNER_RELIGHT_AR_MAPPING_TIMEOUT"] ?? env["RELIGHT_AR_MAPPING_TIMEOUT"] ?? "180") ?? 180))
        continueAfterFailure = false
        XCUIDevice.shared.orientation = .portrait
        app = XCUIApplication()
        app.launchArguments = []
        app.launch()
        #endif
    }

    private var preview: XCUIElement {
        app.descendants(matching: .any).matching(identifier: "spatial-relight-preview").firstMatch
    }
    private var controls: XCUIElement {
        app.scrollViews.matching(identifier: "editor-scroll").firstMatch
    }
    private func wait(_ message: String, seconds: TimeInterval = 30, until condition: @escaping () -> Bool,
                      file: StaticString = #filePath, line: UInt = #line) {
        let expectation = XCTNSPredicateExpectation(predicate: NSPredicate { _, _ in condition() }, object: nil)
        XCTAssertEqual(XCTWaiter.wait(for: [expectation], timeout: seconds), .completed,
                       "\(message)\n\(app.debugDescription)", file: file, line: line)
    }
    private func attach(_ name: String) {
        let image = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
        image.name = name; image.lifetime = .keepAlways; add(image)
        let tree = XCTAttachment(string: app.debugDescription)
        tree.name = name + "-accessibility"; tree.lifetime = .keepAlways; add(tree)
    }
    private func reveal(_ element: XCUIElement) {
        guard !element.isHittable else { return }
        let scroll = controls.exists ? controls : app.scrollViews.firstMatch
        for _ in 0..<8 where !element.isHittable { scroll.swipeUp() }
        for _ in 0..<8 where !element.isHittable { scroll.swipeDown() }
        XCTAssertTrue(element.isHittable, element.debugDescription)
    }
    private func tap(_ label: String) {
        let button = app.buttons[label]
        XCTAssertTrue(button.waitForExistence(timeout: 20), label)
        reveal(button)
        wait("Button enabled: " + label) { button.isEnabled }
        button.tap()
    }
    private func count(_ number: Int) -> XCUIElement {
        app.staticTexts.matching(NSPredicate(format: "label BEGINSWITH %@", "\(number) / 8 盏已启用")).firstMatch
    }
    private func waitForTracking(seconds: TimeInterval? = nil) {
        wait("Physical AR tracking must become normal", seconds: seconds ?? mappingTimeout) {
            self.app.staticTexts.matching(NSPredicate(format: "label BEGINSWITH %@", "追踪：正常")).firstMatch.exists
        }
    }
    private func waitForPrediction() {
        wait("A real completed model prediction must be reported", seconds: 120) {
            self.app.staticTexts.matching(NSPredicate(format: "label MATCHES %@", "深度模型：就绪.*实际推理 [1-9][0-9]* 次")).firstMatch.exists
        }
    }
    private func select(_ label: String) {
        tap(label)
        wait("Native selection acknowledged: " + label, seconds: 120) {
            self.app.buttons[label].isSelected && self.app.buttons[label].isEnabled &&
            !self.app.staticTexts["计算管线 · 切换中…"].exists
        }
        waitForPrediction()
    }
    private func waitForOneLight() {
        wait("Exactly one enabled point light survives the operation") {
            self.count(1).exists && self.app.buttons["点光源 1"].exists && !self.app.buttons["点光源 2"].exists
        }
    }
    private func acceptCameraPermissionIfPresent() {
        // Only the standard camera permission is accepted. Existing app settings
        // are otherwise untouched; denial appears as a failed tracking check.
        let alert = XCUIApplication(bundleIdentifier: "com.apple.springboard").alerts.firstMatch
        if alert.waitForExistence(timeout: 2) {
            let allow = alert.buttons.matching(NSPredicate(format: "label IN %@", ["Allow", "允许", "OK", "好"])).firstMatch
            if allow.exists { allow.tap() }
        }
    }

    func testRealARPlacementGesturesPipelinesTimingSaveAndRestore() throws {
        let entry = app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", "打开计算管线对比")).firstMatch
        XCTAssertTrue(entry.waitForExistence(timeout: 30))
        reveal(entry); entry.tap(); acceptCameraPermissionIfPresent()
        XCTAssertTrue(app.staticTexts["空间补光"].waitForExistence(timeout: 20))
        XCTAssertTrue(preview.waitForExistence(timeout: 20))
        XCTAssertFalse(app.buttons["校准"].exists, "Reconstruction must not require the legacy plane-calibration panel")
        print("REAL_AR_OPERATOR: Hold the phone facing a textured real scene; move gently until tracking is normal.")
        waitForTracking()
        tap("对比")
        XCTAssertTrue(app.buttons["① TypeGPU"].isSelected)
        XCTAssertTrue(app.buttons["同帧"].isSelected)
        waitForPrediction(); attach("real-ar-entry-model-ready")

        tap("放置"); tap("放置 / 移动灯")
        preview.coordinate(withNormalizedOffset: CGVector(dx: 0.48, dy: 0.52)).tap()
        tap("灯光"); waitForOneLight(); tap("点光源 1")
        XCTAssertTrue(app.buttons["点光源 1"].isSelected)
        // A distinctive public UI value makes persistence observable without
        // exposing app-private state or reading another app's sandbox.
        tap("粉色 #FF7D9C")
        let hex = app.textFields["六位 RGB 颜色"]
        wait("Chosen color acknowledged") { (hex.value as? String)?.uppercased() == "#FF7D9C" }
        tap("移动选中灯"); attach("real-ar-before-drag")
        let start = preview.coordinate(withNormalizedOffset: CGVector(dx: 0.48, dy: 0.52))
        let end = preview.coordinate(withNormalizedOffset: CGVector(dx: 0.63, dy: 0.57))
        start.press(forDuration: 0.05, thenDragTo: end)
        attach("real-ar-after-drag")
        preview.pinch(withScale: 1.35, velocity: 0.6)
        attach("real-ar-after-pinch")
        tap("灯光"); waitForOneLight()
        XCTAssertTrue(app.buttons["点光源 1"].isSelected)
        XCTAssertEqual((hex.value as? String)?.uppercased(), "#FF7D9C")

        tap("对比")
        for pipeline in ["② TypeGPU + Metal", "③ Core ML + Metal", "① TypeGPU"] {
            select(pipeline)
            for timing in ["实时", "同帧"] {
                select(timing)
                XCTAssertTrue(app.buttons[pipeline].isSelected)
                XCTAssertTrue(app.descendants(matching: .any).matching(identifier: "reconstruction-metrics").firstMatch.exists)
                attach("real-ar-\(pipeline)-\(timing)")
            }
            tap("灯光"); waitForOneLight()
            XCTAssertEqual((hex.value as? String)?.uppercased(), "#FF7D9C")
            tap("对比")
        }
        tap("存档")
        print("REAL_AR_OPERATOR: Slowly translate/rotate the phone over the SAME textured scene until Save enables (up to \(mappingTimeout)s). No plane selection is needed.")
        attach("real-ar-awaiting-map")
        let save = app.buttons["保存"]
        wait("Real ARWorldMap must become mapped before save", seconds: mappingTimeout) { save.exists && save.isEnabled }
        save.tap()
        let reference = app.images["最近存档的原场景参考图"]
        wait("Real map/lights/reference snapshot saved", seconds: 45) {
            reference.exists && self.app.buttons["恢复最近"].isEnabled && self.app.buttons["保存"].exists && self.app.buttons["保存"].isEnabled
        }
        attach("real-ar-saved")

        tap("新场景"); waitForTracking()
        tap("灯光")
        wait("New scene is empty before restoring") { self.count(0).exists && !self.app.buttons["点光源 1"].exists }
        tap("存档"); tap("恢复最近")
        print("REAL_AR_OPERATOR: Return to the SAME saved viewpoint/scene and move gently now; production relocalization times out after30s.")
        attach("real-ar-awaiting-relocalization")
        waitForTracking(seconds: 35)
        wait("Relocalized scene can save again", seconds: 35) {
            self.app.buttons["保存"].exists && self.app.buttons["保存"].isEnabled
        }
        tap("灯光"); waitForOneLight(); tap("点光源 1")
        wait("Saved point-light color restored") { (hex.value as? String)?.uppercased() == "#FF7D9C" }
        attach("real-ar-restored-one-light")
        tap("‹ 返回")
        XCTAssertTrue(entry.waitForExistence(timeout: 30))
    }
}
