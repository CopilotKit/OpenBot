import XCTest

/// The web navigation (Info.plist `OpenBotNavigation` = web): no native tab bar, the web app's own
/// sidebar drawer and history in a web view that runs to the screen's bottom edge. These tests need
/// the app built in the DebugWebNav configuration (scheme OpenBotShellWebNav; the test workflow's
/// webnav job): on any other build they skip.
///
/// The page's controls are tapped by coordinate: the app reads where each named control is from the
/// page (getBoundingClientRect, and only when it is the topmost thing at its centre) and shows the
/// window points in the DEBUG label `debug-rects` (OPENBOT_SHELL_TEST_TARGETS). Accessibility queries
/// into the page timed out while the drawer was open (runs 46196901125, 46204085752); the tap itself
/// is a real tap on the real page.
final class WebNavUITests: ShellTestCase {
    private static let targets = ["Show sidebar", "Chats", "Bots", "Quarterly forecast", "Research Bot",
                                  "Sam Rivera, Acme", "Settings", "Sign out", "Message", "OpenBot"]

    private func launchWebNav(moment: String, reset: Bool = true) -> XCUIApplication {
        launch(base: ShellTestCase.mockA, moment: moment, reset: reset, auto: true,
               extra: ["OPENBOT_SHELL_TEST_TARGETS": Self.targets.joined(separator: "|")])
    }

    private func requireWebNav(_ app: XCUIApplication) throws {
        if stateValue(app, "navmode") != "web" {
            let expected = ProcessInfo.processInfo.environment["OPENBOT_SHELL_EXPECT_WEBNAV"] == "1"
            XCTAssertFalse(expected, "the app was built with the tab bar; the webnav job builds DebugWebNav")
            throw XCTSkip("this build has the tab bar (the web navigation is the DebugWebNav configuration)")
        }
    }

    /// Where the page's named controls are now, in window points.
    private func pagePoints(_ app: XCUIApplication) -> [String: CGPoint] {
        let label = app.staticTexts["debug-rects"]
        guard label.exists else { return [:] }
        var points: [String: CGPoint] = [:]
        for item in label.label.split(separator: ";") {
            let parts = item.split(separator: "=")
            guard parts.count == 2 else { continue }
            let xy = parts[1].split(separator: ",").compactMap { Double($0) }
            if xy.count == 2 { points[String(parts[0])] = CGPoint(x: xy[0], y: xy[1]) }
        }
        return points
    }

    /// Taps the page's control named `name` where the page says it is.
    @discardableResult
    private func tapPage(_ app: XCUIApplication, _ name: String, timeout: TimeInterval = 8) -> Bool {
        let deadline = Date().addingTimeInterval(timeout)
        repeat {
            if let point = pagePoints(app)[name] {
                app.coordinate(withNormalizedOffset: .zero).withOffset(CGVector(dx: point.x, dy: point.y)).tap()
                return true
            }
            Thread.sleep(forTimeInterval: 0.3)
        } while Date() < deadline
        note("'\(name)' is not on the page; the page shows: \(app.staticTexts["debug-rects"].exists ? app.staticTexts["debug-rects"].label : "-")")
        return false
    }

    /// Opens the drawer and taps `target` in it. The target itself is the sign that the drawer is
    /// open; the toggle is tapped again only while the target is missing and the toggle is still the
    /// topmost thing at its place (an open drawer's overlay covers it, so it is never closed again).
    @discardableResult
    private func fromDrawer(_ app: XCUIApplication, _ target: String) -> Bool {
        for attempt in 1...3 {
            let points = pagePoints(app)
            if points[target] != nil { return tapPage(app, target, timeout: 2) }
            if points["Show sidebar"] != nil {
                if attempt > 1 { note("'\(target)' not in the drawer yet; tapping the toggle again (\(attempt))") }
                tapPage(app, "Show sidebar", timeout: 2)
            }
            sleep(2)
        }
        return tapPage(app, target, timeout: 3)
    }

    private func signIn(_ app: XCUIApplication) {
        let button = app.buttons["sign-in-button"]
        XCTAssertTrue(button.waitForExistence(timeout: 20), "no native Sign in button")
        screenshot("1-first-screen")
        button.tap()
        XCTAssertTrue(waitForState(app, "phase=signedIn", timeout: 90), "signing in did not finish: \(debugState(app))")
    }

    // Sign in; Home with the sidebar toggle and no native tab bar, the web view down to the bottom
    // edge; relaunch signed in. (The drawer's steps are in testWebNavTour, which the recording runs:
    // they are not reliable enough for this job yet.)
    func testWebNavSignInHomeRelaunch() throws {
        var app = launchWebNav(moment: "sign-in")
        signIn(app)
        try requireWebNav(app)
        XCTAssertTrue(webText(app, "Start a conversation").waitForExistence(timeout: 30), "no Home: \(debugState(app))")
        XCTAssertFalse(app.tabBars.firstMatch.exists, "a native tab bar in the web navigation")
        XCTAssertFalse(tab(app, .home).exists, "a native tab in the web navigation")
        XCTAssertTrue(app.webViews.buttons["Show sidebar"].waitForExistence(timeout: 10), "no sidebar toggle on Home")
        XCTAssertEqual(app.webViews.firstMatch.frame.maxY, app.windows.firstMatch.frame.maxY, accuracy: 1.5,
                       "the web view does not run to the bottom edge")
        XCTAssertTrue(waitForState(app, "back=web ", timeout: 5), "\(debugState(app))")
        sleep(1)
        screenshot("2-home")
        leaveAndTerminate(app)
        app = launchWebNav(moment: "relaunch", reset: false)
        XCTAssertTrue(webText(app, "Start a conversation").waitForExistence(timeout: 45), "the relaunch did not stay signed in: \(debugState(app))")
        XCTAssertFalse(app.tabBars.firstMatch.exists, "a native tab bar after the relaunch")
        screenshot("3-relaunched")
    }

    // The lock screen, as in the tab mode.
    func testWebNavLock() throws {
        let app = launch(base: ShellTestCase.mockA, moment: "forced", extra: ["OPENBOT_SHELL_FORCE_OFFLINE": "1"])
        XCTAssertTrue(lockScreen(app).waitForExistence(timeout: 15), "no offline lock")
        try requireWebNav(app)
        assertLockScreen(app, reason: "no-network")
        screenshot("lock")
    }

    /// The recording of the web navigation (the video workflow's which=webnav), 3 to 4 minutes:
    /// sign-in, Home, the drawer, a conversation, typing, the drawer on Bots, a Bot, Settings, the
    /// account, sign-out.
    func testWebNavTour() throws {
        let app = launchWebNav(moment: "tour")
        note("video-mark start \(Date().timeIntervalSince1970)")
        signIn(app)
        try requireWebNav(app)
        XCTAssertTrue(webText(app, "Start a conversation").waitForExistence(timeout: 60), "no Home")
        sleep(2)

        XCTAssertTrue(fromDrawer(app, "Quarterly forecast"), "no conversation in the drawer")
        sleep(3)
        if tapPage(app, "Message") {
            sleep(1)
            app.typeText("Can you add a range for Q3?")
            sleep(2)
            screenshot("tour-typing")
            dragPageDown(app)
            sleep(1)
        }

        XCTAssertTrue(fromDrawer(app, "Bots"), "no Bots in the drawer")
        sleep(2)
        XCTAssertTrue(tapPage(app, "Research Bot"), "no Research Bot")
        sleep(3)
        screenshot("tour-bot")

        XCTAssertTrue(fromDrawer(app, "Sam Rivera, Acme"), "no account button")
        sleep(1)
        XCTAssertTrue(tapPage(app, "Settings"), "no Settings in the Account menu")
        sleep(3)
        screenshot("tour-settings")

        XCTAssertTrue(fromDrawer(app, "Sam Rivera, Acme"), "no account button")
        sleep(1)
        XCTAssertTrue(tapPage(app, "Sign out"), "no Sign out")
        XCTAssertTrue(app.buttons["sign-in-button"].waitForExistence(timeout: 20), "Sign out did not bring back the first screen")
        sleep(2)
        note("video-mark end \(Date().timeIntervalSince1970)")
    }
}
