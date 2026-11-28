import XCTest

/// The native slide back (Info.plist `OpenBotSlideBack`): UIKit's interactive pop over a picture of
/// the previous page (SlideBackStack.swift), on mock stack A. These tests need the app built in the
/// DebugSlide configuration (scheme OpenBotShellSlide; the test workflow's slide job): on any other
/// build they skip. The debug state's `slide=` is
/// "<pages>/<pictures under the top>/<completed swipes>/<cancelled swipes>". The frames are judged
/// from the video workflow's which=swipe recording; the "video-mark" notes give their moments.
final class SlideBackUITests: ShellTestCase {
    private func launchWithSlide() throws -> XCUIApplication {
        let app = launch(base: ShellTestCase.mockA, moment: "signed-in",
                         extra: ["OPENBOT_SHELL_TEST_PLAIN_SESSION_COOKIE": "mock"])
        XCTAssertTrue(webText(app, "Start a conversation").waitForExistence(timeout: 30), "no Home page: \(debugState(app))")
        if stateValue(app, "slide") == "-" {
            // The slide job sets OPENBOT_SHELL_EXPECT_SLIDE: there a build with the slide off is a fault.
            let expected = ProcessInfo.processInfo.environment["OPENBOT_SHELL_EXPECT_SLIDE"] == "1"
            XCTAssertFalse(expected, "the app was built with the slide back off; the slide job builds DebugSlide")
            throw XCTSkip("the slide back is off in this build (it is on in the DebugSlide configuration)")
        }
        return app
    }

    /// A moment for the recording: the video workflow's which=swipe clip (testSlideSwipeCancelThenThrough)
    /// checks its length between the first and the last mark.
    private func mark(_ text: String) {
        note("video-mark \(text == "done" ? "end" : "start") \(Date().timeIntervalSince1970) \(text)")
    }

    private func chatsList(_ app: XCUIApplication) -> XCUIElement {
        app.webViews.descendants(matching: .any).matching(NSPredicate(format: "label == 'Search conversations'")).firstMatch
    }

    private func botsList(_ app: XCUIApplication) -> XCUIElement {
        app.webViews.descendants(matching: .any).matching(NSPredicate(format: "label == 'Search Bots'")).firstMatch
    }

    private func openConversation(_ app: XCUIApplication, _ title: String) -> Bool {
        let row = app.webViews.links.matching(NSPredicate(format: "label CONTAINS %@", title)).firstMatch
        guard row.waitForExistence(timeout: 15) else { return false }
        row.tap()
        let opened = webElement(app, label: "Back").waitForExistence(timeout: 15)
        dismissKeyboardIfUp(app)
        return opened
    }

    /// A person's slow drag from the left edge to `x` (a fraction of the width), then a moment's
    /// hold before lifting the finger, so the release carries no flick.
    private func slowEdgeDrag(_ app: XCUIApplication, to x: CGFloat) {
        let start = app.coordinate(withNormalizedOffset: CGVector(dx: 0.0, dy: 0.45))
        let end = app.coordinate(withNormalizedOffset: CGVector(dx: x, dy: 0.47))
        start.press(forDuration: 0.1, thenDragTo: end, withVelocity: XCUIGestureVelocity(rawValue: 250),
                    thenHoldForDuration: 0.2)
    }

    private func slide(_ app: XCUIApplication) -> String { stateValue(app, "slide") ?? "-" }

    // A slow swipe released at a third of the width leaves the conversation in place; a slow swipe
    // through returns to the Chats list at its scroll position, Chats highlighted.
    func testSlideSwipeCancelThenThrough() throws {
        let app = try launchWithSlide()
        tapTab(app, .conversations)
        XCTAssertTrue(chatsList(app).waitForExistence(timeout: 15), "no Chats list")
        app.webViews.firstMatch.swipeUp()
        sleep(1)
        let marker = app.webViews.links.matching(NSPredicate(format: "label CONTAINS 'Trip to Lisbon' OR label CONTAINS 'Launch announcement' OR label CONTAINS 'Board update'")).firstMatch
        let markerY = marker.exists ? marker.frame.minY : -1
        let markerLabel = marker.exists ? marker.label : ""
        note("marker '\(markerLabel.prefix(30))' at \(markerY); \(debugState(app))")

        XCTAssertTrue(openConversation(app, "Quarterly forecast"), "the conversation did not open")
        XCTAssertTrue(waitForState(app, "slide=2/1/", timeout: 5), "the push left no picture of the list: \(debugState(app))")
        sleep(2)
        screenshot("1-conversation")

        mark("cancel-start")
        slowEdgeDrag(app, to: 0.33)
        mark("cancel-end")
        sleep(2)
        XCTAssertTrue(webElement(app, label: "Back").exists, "a short slow swipe left the conversation")
        XCTAssertFalse(chatsList(app).exists, "a short slow swipe went back to the list")
        XCTAssertTrue(slide(app).hasSuffix("/0/1"), "the short swipe was not a cancelled pop: \(debugState(app))")
        XCTAssertTrue(slide(app).hasPrefix("2/1/"), "the cancelled pop changed the stack: \(debugState(app))")
        screenshot("2-after-cancelled-swipe")

        mark("through-start")
        slowEdgeDrag(app, to: 0.85)
        mark("through-end")
        XCTAssertTrue(chatsList(app).waitForExistence(timeout: 10), "the slow swipe did not land on the Chats list: \(debugState(app))")
        sleep(2)
        XCTAssertTrue(tab(app, .conversations).isSelected, "the swipe moved the tab")
        XCTAssertTrue(waitForState(app, "slide=1/0/1/1", timeout: 5), "the stack did not end at the list: \(debugState(app))")
        XCTAssertTrue(waitForState(app, "back=none", timeout: 5), "the page is not at its root: \(debugState(app))")
        if markerY >= 0 {
            let same = app.webViews.links.matching(NSPredicate(format: "label == %@", markerLabel)).firstMatch
            XCTAssertEqual(same.frame.minY, markerY, accuracy: 8, "the Chats list did not keep its scroll position")
        }
        XCTAssertFalse(app.menuItems["Copy"].exists, "a slow edge drag started a text selection")
        screenshot("3-chats-after-swipe")

        // At the root the edge does nothing.
        let commits = stateValue(app, "commits")
        slowEdgeDrag(app, to: 0.85)
        sleep(2)
        XCTAssertTrue(chatsList(app).exists, "an edge swipe at the root left the Chats list")
        XCTAssertEqual(stateValue(app, "commits"), commits, "an edge swipe at the root loaded a page")
        mark("done")
    }

    // The header's Back pops the native stack too (UIKit's animated pop); a swipe works after it.
    func testSlideHeaderBack() throws {
        let app = try launchWithSlide()
        tapTab(app, .conversations)
        XCTAssertTrue(chatsList(app).waitForExistence(timeout: 15))
        XCTAssertTrue(openConversation(app, "Quarterly forecast"))
        XCTAssertTrue(waitForState(app, "slide=2/1/", timeout: 5), "\(debugState(app))")
        sleep(1)
        mark("header-back")
        webElement(app, label: "Back").tap()
        XCTAssertTrue(chatsList(app).waitForExistence(timeout: 10), "Back did not return to the Chats list")
        XCTAssertTrue(waitForState(app, "slide=1/0/", timeout: 5), "Back left the native stack deep: \(debugState(app))")
        XCTAssertTrue(tab(app, .conversations).isSelected)
        sleep(1)
        screenshot("1-chats-after-header-back")

        XCTAssertTrue(openConversation(app, "Trip to Lisbon"), "a second conversation did not open")
        XCTAssertTrue(waitForState(app, "slide=2/1/", timeout: 5), "\(debugState(app))")
        sleep(1)
        mark("swipe-after-header-back")
        slowEdgeDrag(app, to: 0.85)
        XCTAssertTrue(chatsList(app).waitForExistence(timeout: 10), "the swipe after Back did not return to the list: \(debugState(app))")
        XCTAssertTrue(waitForState(app, "slide=1/0/1/", timeout: 5), "\(debugState(app))")
        screenshot("2-chats-after-swipe")
        mark("done")
    }

    // Tab switches never slide and keep each tab's stack (its pictures too); tapping the current tab
    // pops to its root and the native stack follows; Settings is a push with a slide back.
    func testSlideAcrossTabs() throws {
        let app = try launchWithSlide()
        tapTab(app, .conversations)
        XCTAssertTrue(chatsList(app).waitForExistence(timeout: 15))
        XCTAssertTrue(openConversation(app, "Quarterly forecast"))
        XCTAssertTrue(waitForState(app, "slide=2/1/", timeout: 5), "\(debugState(app))")

        tapTab(app, .bots)
        XCTAssertTrue(botsList(app).waitForExistence(timeout: 15), "no Bots list")
        XCTAssertTrue(waitForState(app, "slide=1/0/", timeout: 5), "Bots' root is not a 1-page stack: \(debugState(app))")
        XCTAssertTrue(openConversation(app, "Hiring plan"), "no conversation opened from Bots")
        XCTAssertTrue(waitForState(app, "slide=2/1/", timeout: 5), "\(debugState(app))")
        XCTAssertTrue(tab(app, .bots).isSelected)

        tapTab(app, .conversations)
        let transcript = firstExisting([webText(app, "Here is the first draft."), webText(app, "Can you draft the quarterly forecast?")], timeout: 15)
        XCTAssertNotNil(transcript, "the conversation left open in Chats was not there on return")
        dismissKeyboardIfUp(app)
        XCTAssertTrue(waitForState(app, "slide=2/1/", timeout: 5), "Chats' picture was not kept across the tab switch: \(debugState(app))")
        sleep(1)
        mark("swipe-after-tab-switch")
        slowEdgeDrag(app, to: 0.85)
        XCTAssertTrue(chatsList(app).waitForExistence(timeout: 10), "the swipe after a tab switch did not return to the list: \(debugState(app))")
        XCTAssertTrue(tab(app, .conversations).isSelected)
        screenshot("1-chats-after-swipe")

        tapTab(app, .bots)
        XCTAssertTrue(waitForState(app, "slide=2/1/", timeout: 10), "Bots' stack was not kept: \(debugState(app))")
        tapTab(app, .bots)
        XCTAssertTrue(botsList(app).waitForExistence(timeout: 10), "tapping the current tab did not pop to its root")
        XCTAssertTrue(waitForState(app, "slide=1/0/", timeout: 5), "the native stack did not follow the pop to root: \(debugState(app))")
        screenshot("2-bots-popped-to-root")

        tapTab(app, .conversations)
        XCTAssertTrue(chatsList(app).waitForExistence(timeout: 10))
        let account = webElement(app, label: "Account")
        XCTAssertTrue(account.waitForExistence(timeout: 10), "no Account button on Chats")
        account.tap()
        let settings = app.webViews.descendants(matching: .any).matching(NSPredicate(format: "label == 'Settings'")).firstMatch
        XCTAssertTrue(settings.waitForExistence(timeout: 5), "no Settings in the Account menu")
        settings.tap()
        XCTAssertTrue(webElement(app, label: "Back").waitForExistence(timeout: 10), "Settings has no Back")
        XCTAssertTrue(waitForState(app, "slide=2/1/", timeout: 5), "Settings was not a push: \(debugState(app))")
        sleep(1)
        mark("swipe-from-settings")
        slowEdgeDrag(app, to: 0.85)
        XCTAssertTrue(chatsList(app).waitForExistence(timeout: 10), "the swipe from Settings did not return to Chats: \(debugState(app))")
        screenshot("3-chats-after-settings-swipe")
        mark("done")
    }
}
