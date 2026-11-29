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
                                  "Sam Rivera, Acme", "Settings", "Sign out", "Ask anything", "OpenBot"]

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

    /// Opens the drawer: taps the toggle where the page says it is, then waits for the drawer's Chats.
    /// Taps again only while the toggle is still the topmost thing at its place (a first tap after a
    /// page change was lost in run 46212759733); once the drawer is open its overlay covers the
    /// toggle, so a retry can never close it.
    @discardableResult
    private func openDrawer(_ app: XCUIApplication) -> Bool {
        for attempt in 1...3 {
            if pagePoints(app)["Chats"] != nil { return true }
            if attempt > 1 { note("the drawer did not open; tapping the toggle again (\(attempt))") }
            guard tapPage(app, "Show sidebar", timeout: 5) else { return pagePoints(app)["Chats"] != nil }
            let deadline = Date().addingTimeInterval(3)
            while Date() < deadline {
                if pagePoints(app)["Chats"] != nil { sleep(1); return true }
                Thread.sleep(forTimeInterval: 0.3)
            }
        }
        return pagePoints(app)["Chats"] != nil
    }

    private func signIn(_ app: XCUIApplication) {
        let button = app.buttons["sign-in-button"]
        XCTAssertTrue(button.waitForExistence(timeout: 20), "no native Sign in button")
        screenshot("1-first-screen")
        button.tap()
        XCTAssertTrue(waitForState(app, "phase=signedIn", timeout: 90), "signing in did not finish: \(debugState(app))")
    }

    // Sign in; Home with the sidebar toggle and no tab bar, down to the bottom edge; the drawer and a
    // conversation from it; an edge swipe does nothing (WebKit's own gesture is off in this mode);
    // the way back is the drawer; relaunch signed in; sign out from the Account menu.
    func testWebNavJourney() throws {
        var app = launchWebNav(moment: "sign-in")
        signIn(app)
        try requireWebNav(app)
        XCTAssertTrue(webText(app, "Start a conversation").waitForExistence(timeout: 30), "no Home: \(debugState(app))")
        XCTAssertFalse(app.tabBars.firstMatch.exists, "a native tab bar in the web navigation")
        XCTAssertFalse(tab(app, .home).exists, "a native tab in the web navigation")
        XCTAssertTrue(app.webViews.buttons["Show sidebar"].waitForExistence(timeout: 10), "no sidebar toggle on Home")
        let web = app.webViews.firstMatch
        XCTAssertEqual(web.frame.maxY, app.windows.firstMatch.frame.maxY, accuracy: 1.5, "the web view does not run to the bottom edge")
        sleep(1)
        screenshot("2-home")

        XCTAssertTrue(openDrawer(app), "the drawer did not open")
        sleep(2)
        screenshot("3-drawer")
        XCTAssertTrue(tapPage(app, "Quarterly forecast"), "no conversation in the drawer")
        XCTAssertTrue(waitForState(app, "path=/channel", timeout: 15), "the conversation did not open: \(debugState(app))")
        sleep(2)
        screenshot("4-conversation")

        // WebKit's own back gesture is off here: an edge swipe changes nothing.
        app.coordinate(withNormalizedOffset: CGVector(dx: 0.0, dy: 0.45))
            .press(forDuration: 0.1, thenDragTo: app.coordinate(withNormalizedOffset: CGVector(dx: 0.85, dy: 0.47)))
        sleep(2)
        XCTAssertTrue(debugState(app).contains("path=/channel"), "an edge swipe moved the page: \(debugState(app))")
        XCTAssertTrue(debugState(app).contains("phase=signedIn"), "an edge swipe signed out: \(debugState(app))")

        // The way back: the drawer's OpenBot (Home).
        XCTAssertTrue(openDrawer(app), "the drawer did not open in the conversation")
        sleep(2)
        XCTAssertTrue(tapPage(app, "OpenBot"), "no OpenBot link in the drawer")
        XCTAssertTrue(waitForState(app, "path=/ ", timeout: 15), "the drawer did not go Home: \(debugState(app))")
        sleep(1)
        screenshot("5-home-again")

        // Relaunch: still signed in.
        leaveAndTerminate(app)
        app = launchWebNav(moment: "relaunch", reset: false)
        XCTAssertTrue(webText(app, "Start a conversation").waitForExistence(timeout: 45), "the relaunch did not stay signed in: \(debugState(app))")
        screenshot("6-relaunched")

        // Sign out from the web app's Account menu: the native first screen.
        XCTAssertTrue(openDrawer(app), "the drawer did not open after the relaunch")
        sleep(2)
        XCTAssertTrue(tapPage(app, "Sam Rivera, Acme"), "no account button in the drawer")
        sleep(1)
        screenshot("7-account-menu")
        XCTAssertTrue(tapPage(app, "Sign out"), "no Sign out in the Account menu")
        XCTAssertTrue(app.buttons["sign-in-button"].waitForExistence(timeout: 20), "Sign out did not bring back the native first screen: \(debugState(app))")
        sleep(1)
        screenshot("8-after-sign-out")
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

        XCTAssertTrue(openDrawer(app), "the drawer did not open")
        sleep(2)
        XCTAssertTrue(tapPage(app, "Quarterly forecast"), "no conversation in the drawer")
        sleep(3)
        if tapPage(app, "Ask anything") {
            sleep(1)
            app.typeText("Can you add a range for Q3?")
            sleep(2)
            screenshot("tour-typing")
            dragPageDown(app)
            sleep(1)
        }

        XCTAssertTrue(openDrawer(app), "the drawer did not open in the conversation")
        sleep(2)
        XCTAssertTrue(tapPage(app, "Bots"), "no Bots in the drawer")
        sleep(2)
        XCTAssertTrue(tapPage(app, "Research Bot"), "no Research Bot")
        sleep(3)
        screenshot("tour-bot")

        if pagePoints(app)["Sam Rivera, Acme"] == nil { openDrawer(app) }
        XCTAssertTrue(tapPage(app, "Sam Rivera, Acme"), "no account button")
        sleep(1)
        XCTAssertTrue(tapPage(app, "Settings"), "no Settings in the Account menu")
        sleep(3)
        screenshot("tour-settings")

        if pagePoints(app)["Sam Rivera, Acme"] == nil { openDrawer(app) }
        XCTAssertTrue(tapPage(app, "Sam Rivera, Acme"), "no account button")
        sleep(1)
        XCTAssertTrue(tapPage(app, "Sign out"), "no Sign out")
        XCTAssertTrue(app.buttons["sign-in-button"].waitForExistence(timeout: 20), "Sign out did not bring back the first screen")
        sleep(2)
        note("video-mark end \(Date().timeIntervalSince1970)")
    }
}
