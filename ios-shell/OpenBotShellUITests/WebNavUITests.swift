import XCTest

/// The web navigation (Info.plist `OpenBotNavigation` = web): no native tab bar, the web app's own
/// sidebar drawer and history in a web view that runs to the screen's bottom edge, WebKit's own back
/// gesture. These tests need the app built in the DebugWebNav configuration (scheme
/// OpenBotShellWebNav; the test workflow's webnav job): on any other build they skip.
final class WebNavUITests: ShellTestCase {
    private func requireWebNav(_ app: XCUIApplication) throws {
        if stateValue(app, "navmode") != "web" {
            let expected = ProcessInfo.processInfo.environment["OPENBOT_SHELL_EXPECT_WEBNAV"] == "1"
            XCTAssertFalse(expected, "the app was built with the tab bar; the webnav job builds DebugWebNav")
            throw XCTSkip("this build has the tab bar (the web navigation is the DebugWebNav configuration)")
        }
    }

    /// The open drawer: a modal web dialog named "Sidebar" (the page hides everything outside it,
    /// its toggle included, so "Hide sidebar" is never there while it is open).
    private func drawer(_ app: XCUIApplication) -> XCUIElement {
        // An exact name on a typed query: a predicate over every element of the page timed out while
        // the drawer was open (runs 46196901125, 46204085752).
        app.webViews.otherElements["Sidebar"]
    }

    /// Opens the drawer: taps "Show sidebar" and waits for the dialog; taps again only while the
    /// dialog is not there and the toggle still is (a tap while a page is settling was lost).
    @discardableResult
    private func openDrawer(_ app: XCUIApplication) -> Bool {
        let sheet = drawer(app)
        for attempt in 1...3 {
            if sheet.exists { return true }
            let show = app.webViews.buttons["Show sidebar"]
            guard show.waitForExistence(timeout: 10) else { return sheet.exists }
            if attempt > 1 { note("the drawer did not open; tapping the toggle again (\(attempt))") }
            show.tap()
            if sheet.waitForExistence(timeout: 4) { sleep(1); return true }
        }
        return sheet.exists
    }

    private func sidebarToggle(_ app: XCUIApplication) -> XCUIElement {
        app.webViews.buttons.matching(NSPredicate(format: "label == 'Show sidebar' OR label == 'Hide sidebar'")).firstMatch
    }

    /// The account button at the drawer's foot, named "<person>, <organization>" (the mock's "Sam
    /// Rivera, Acme"); never Settings' "Name: Sam Rivera" row. Opens the drawer first.
    private func accountButton(_ app: XCUIApplication) -> XCUIElement? {
        openDrawer(app)
        return firstExisting([app.webViews.otherElements["Sam Rivera, Acme"], app.webViews.buttons["Sam Rivera, Acme"]],
                             timeout: 10)
    }

    /// A swipe from the left edge, as a person does it.
    private func edgeSwipe(_ app: XCUIApplication) {
        app.coordinate(withNormalizedOffset: CGVector(dx: 0.0, dy: 0.5))
            .press(forDuration: 0.05, thenDragTo: app.coordinate(withNormalizedOffset: CGVector(dx: 0.85, dy: 0.5)))
    }

    private func signIn(_ app: XCUIApplication) {
        let button = app.buttons["sign-in-button"]
        XCTAssertTrue(button.waitForExistence(timeout: 20), "no native Sign in button")
        screenshot("1-first-screen")
        button.tap()
        XCTAssertTrue(waitForState(app, "phase=signedIn", timeout: 90), "signing in did not finish: \(debugState(app))")
    }

    // Sign in, Home with the sidebar toggle and no tab bar, the drawer, a conversation from it,
    // WebKit's back gesture, the first page staying put, sign-out from the Account menu.
    func testWebNavJourney() throws {
        var app = launch(base: ShellTestCase.mockA, moment: "sign-in", auto: true)
        signIn(app)
        try requireWebNav(app)
        XCTAssertTrue(webText(app, "Start a conversation").waitForExistence(timeout: 30), "no Home: \(debugState(app))")
        XCTAssertFalse(tab(app, .home).exists, "a native tab bar in the web navigation")
        XCTAssertFalse(app.tabBars.firstMatch.exists, "a native tab bar in the web navigation")
        let toggle = sidebarToggle(app)
        XCTAssertTrue(toggle.waitForExistence(timeout: 10), "no sidebar toggle on Home")
        // The web view runs to the screen's bottom edge; the page keeps clear of the home indicator.
        let web = app.webViews.firstMatch
        let window = app.windows.firstMatch
        XCTAssertEqual(web.frame.maxY, window.frame.maxY, accuracy: 1.5, "the web view does not run to the bottom edge")
        note("home: web view \(web.frame), window \(window.frame); \(debugState(app))")
        sleep(1)
        screenshot("2-home")

        // The drawer, then a conversation from it.
        XCTAssertTrue(openDrawer(app), "the drawer did not open")
        var row = app.webViews.links.matching(NSPredicate(format: "label CONTAINS 'Quarterly forecast'")).firstMatch
        if !row.waitForExistence(timeout: 8) {
            // The drawer opened on another section: Chats first.
            let chats = app.webViews.switches["Chats"]
            if chats.waitForExistence(timeout: 5) { chats.tap() }
            row = app.webViews.links.matching(NSPredicate(format: "label CONTAINS 'Quarterly forecast'")).firstMatch
        }
        sleep(1)
        screenshot("3-drawer")
        attachText("3-drawer-labels", webLabels(app).joined(separator: "\n"))
        XCTAssertTrue(row.waitForExistence(timeout: 10), "no conversation in the drawer")
        row.tap()
        let transcript = firstExisting([webText(app, "Here is the first draft."), webText(app, "Can you draft the quarterly forecast?")], timeout: 20)
        XCTAssertNotNil(transcript, "the conversation did not open: \(debugState(app))")
        dismissKeyboardIfUp(app)
        sleep(1)
        screenshot("4-conversation")
        XCTAssertTrue(waitForState(app, "back=web ", timeout: 5), "not WebKit's own back: \(debugState(app))")

        // Back by WebKit's own edge swipe: Home again. A quick swipe first, then a person's slow drag
        // if the quick one did nothing; the notes say which (and WebKit's own history: wkback=).
        let commits = stateValue(app, "commits")
        note("before the edge swipe: \(debugState(app))")
        edgeSwipe(app)
        var home = webText(app, "Start a conversation").waitForExistence(timeout: 8)
        note("after the quick edge swipe: Home \(home)")
        if !home {
            app.coordinate(withNormalizedOffset: CGVector(dx: 0.0, dy: 0.45))
                .press(forDuration: 0.1, thenDragTo: app.coordinate(withNormalizedOffset: CGVector(dx: 0.85, dy: 0.47)),
                       withVelocity: XCUIGestureVelocity(rawValue: 250), thenHoldForDuration: 0.2)
            home = webText(app, "Start a conversation").waitForExistence(timeout: 8)
            note("after the slow edge drag: Home \(home)")
        }
        sleep(1)
        screenshot("5-after-edge-swipe")
        note("after the edge swipe: Home \(home); \(debugState(app))")
        XCTAssertTrue(home, "the edge swipe did not go back to Home: \(debugState(app))")
        XCTAssertFalse(drawer(app).exists, "the edge swipe opened the drawer")

        // At the first page the swipe goes nowhere: never the launch page, the hand-off or /sign.
        edgeSwipe(app)
        sleep(2)
        XCTAssertTrue(webText(app, "Start a conversation").exists, "an edge swipe at the first page left Home: \(debugState(app))")
        XCTAssertTrue(waitForState(app, "phase=signedIn", timeout: 3), "an edge swipe at the first page signed out: \(debugState(app))")
        note("swipe at the first page: commits \(commits ?? "?") then \(stateValue(app, "commits") ?? "?"); \(debugState(app))")
        screenshot("6-first-page-swipe")

        // Relaunch: still signed in.
        leaveAndTerminate(app)
        app = launch(base: ShellTestCase.mockA, moment: "relaunch", reset: false, auto: true)
        XCTAssertTrue(webText(app, "Start a conversation").waitForExistence(timeout: 45), "the relaunch did not stay signed in: \(debugState(app))")
        XCTAssertTrue(waitForState(app, "phase=signedIn", timeout: 5))
        screenshot("7-relaunched")

        // Sign out from the web app's Account menu: the native first screen.
        guard let account = accountButton(app) else {
            XCTFail("no account button in the drawer")
            return
        }
        account.tap()
        let signOut = firstExisting([app.webViews.menuItems["Sign out"], app.webViews.buttons["Sign out"]], timeout: 10)
        sleep(1)
        screenshot("8-account-menu")
        guard let signOut = signOut else {
            XCTFail("the Account menu has no Sign out")
            return
        }
        signOut.tap()
        XCTAssertTrue(app.buttons["sign-in-button"].waitForExistence(timeout: 20), "Sign out did not bring back the native first screen: \(debugState(app))")
        sleep(1)
        screenshot("9-after-sign-out")
    }

    // The lock screen, as in the tab mode.
    func testWebNavLock() throws {
        let app = launch(base: ShellTestCase.mockA, moment: "forced", extra: ["OPENBOT_SHELL_FORCE_OFFLINE": "1"])
        XCTAssertTrue(lockScreen(app).waitForExistence(timeout: 15), "no offline lock")
        try requireWebNav(app)
        assertLockScreen(app, reason: "no-network")
        screenshot("lock")
    }

    /// Opens the drawer and taps a section on its strip (Chats, Bots) or a row in its panel.
    private func fromDrawer(_ app: XCUIApplication, _ label: String) -> Bool {
        guard openDrawer(app) else { return false }
        // The strip's sections are switches named "Chats", "Bots" (Bots may add "2 things need you").
        let item = app.webViews.switches.matching(NSPredicate(format: "label BEGINSWITH %@", label)).firstMatch
        guard item.waitForExistence(timeout: 10) else { return false }
        sleep(1)
        item.tap()
        return true
    }

    /// The recording of the web navigation (the video workflow's which=webnav): sign-in, Home, the
    /// drawer, Chats and a conversation, typing, Bots and a Bot, Settings, sign-out.
    func testWebNavTour() throws {
        let app = launch(base: ShellTestCase.mockA, moment: "tour", auto: true)
        note("video-mark start \(Date().timeIntervalSince1970)")
        signIn(app)
        try requireWebNav(app)
        XCTAssertTrue(webText(app, "Start a conversation").waitForExistence(timeout: 90), "no Home")
        sleep(2)

        XCTAssertTrue(fromDrawer(app, "Chats"), "no Chats in the drawer")
        sleep(2)
        let row = app.webViews.links.matching(NSPredicate(format: "label CONTAINS 'Quarterly forecast'")).firstMatch
        XCTAssertTrue(row.waitForExistence(timeout: 15), "no conversation list")
        row.tap()
        XCTAssertNotNil(firstExisting([webText(app, "Here is the first draft."), webText(app, "Can you draft the quarterly forecast?")], timeout: 20),
                        "the conversation did not open")
        sleep(2)
        let composer = app.webViews.textViews.firstMatch
        if composer.waitForExistence(timeout: 10), focusComposer(app, composer) {
            composer.typeText("Can you add a range for Q3?")
            sleep(2)
            screenshot("tour-typing")
            dragPageDown(app)
            sleep(1)
        }

        XCTAssertTrue(fromDrawer(app, "Bots"), "no Bots in the drawer")
        sleep(2)
        let bot = firstExisting([webElement(app, label: "Research Bot"), webText(app, "Research Bot")], timeout: 15)
        XCTAssertNotNil(bot, "no Research Bot")
        bot?.tap()
        sleep(3)
        screenshot("tour-bot")

        var account = accountButton(app)
        XCTAssertNotNil(account, "no account button in the drawer")
        account?.tap()
        if let settings = firstExisting([app.webViews.menuItems["Settings"], app.webViews.buttons["Settings"], app.webViews.links["Settings"]], timeout: 8) {
            settings.tap()
            sleep(3)
            screenshot("tour-settings")
        }

        account = accountButton(app)
        account?.tap()
        let signOut = firstExisting([app.webViews.menuItems["Sign out"], app.webViews.buttons["Sign out"]], timeout: 10)
        XCTAssertNotNil(signOut, "the Account menu has no Sign out")
        sleep(1)
        signOut?.tap()
        XCTAssertTrue(app.buttons["sign-in-button"].waitForExistence(timeout: 20), "Sign out did not bring back the first screen")
        sleep(2)
        note("video-mark end \(Date().timeIntervalSince1970)")
    }
}
