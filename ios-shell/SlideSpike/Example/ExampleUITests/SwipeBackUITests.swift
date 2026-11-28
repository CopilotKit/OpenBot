import XCTest

/// Hotwire Native's Demo: push a web page, then drag slowly from the left edge. First a drag to a
/// third of the width, released (the pop must cancel: the pushed page stays), then a drag to 85%
/// (the pop completes: the first page is back). The run is recorded with simctl; the notes
/// "SPIKE_MARK" give the moments.
final class SwipeBackUITests: XCTestCase {
    override func setUp() {
        continueAfterFailure = true
    }

    private func mark(_ text: String) {
        print("SPIKE_MARK \(Date().timeIntervalSince1970) \(text)")
    }

    private func backButton(_ app: XCUIApplication) -> XCUIElement {
        app.navigationBars.buttons.matching(NSPredicate(format: "identifier == 'BackButton' OR label == 'Back'")).firstMatch
    }

    private func slowDrag(_ app: XCUIApplication, to x: CGFloat) {
        let start = app.coordinate(withNormalizedOffset: CGVector(dx: 0.0, dy: 0.5))
        let end = app.coordinate(withNormalizedOffset: CGVector(dx: x, dy: 0.52))
        start.press(forDuration: 0.1, thenDragTo: end, withVelocity: XCUIGestureVelocity(rawValue: 250),
                    thenHoldForDuration: 0.2)
    }

    func testSlowEdgeSwipeBack() throws {
        let app = XCUIApplication()
        app.launch()
        let web = app.webViews.firstMatch
        XCTAssertTrue(web.waitForExistence(timeout: 60), "no web view")
        let links = web.links
        XCTAssertTrue(links.firstMatch.waitForExistence(timeout: 60), "the demo page has no links")
        sleep(2)
        let labels = (0..<min(links.count, 30)).map { links.element(boundBy: $0).label }
        mark("links: \(labels)")

        // A link that pushes another web page (not a modal, not a native screen).
        let preferred = labels.enumerated().filter { _, label in
            let l = label.lowercased()
            return (l.hasPrefix("row 1:") || l.contains("navigate") || l.contains("web page") || l.contains("push"))
                && !l.contains("modal") && !l.contains("native") && !l.contains("external")
        }.map { $0.offset } + Array(0..<labels.count)
        var pushed = false
        for index in preferred.prefix(6) {
            let link = links.element(boundBy: index)
            guard link.exists, link.isHittable else { continue }
            mark("tapping link \(index): \(link.label)")
            link.tap()
            if backButton(app).waitForExistence(timeout: 10) {
                sleep(3)
                if backButton(app).exists && backButton(app).isHittable { pushed = true; break }
            }
            // A modal or something else: dismiss and try another.
            app.terminate()
            app.launch()
            XCTAssertTrue(app.webViews.firstMatch.links.firstMatch.waitForExistence(timeout: 60))
            sleep(2)
        }
        XCTAssertTrue(pushed, "no link pushed a page")
        let pushedTitle = app.navigationBars.firstMatch.identifier
        mark("pushed: nav bar '\(pushedTitle)', back '\(backButton(app).label)'")
        sleep(2)

        mark("cancel-start")
        slowDrag(app, to: 0.33)
        mark("cancel-end")
        sleep(2)
        XCTAssertTrue(backButton(app).exists, "a short slow drag popped the page")
        mark("after cancel: nav bar '\(app.navigationBars.firstMatch.identifier)'")

        mark("through-start")
        slowDrag(app, to: 0.85)
        mark("through-end")
        sleep(2)
        mark("after through: nav bar '\(app.navigationBars.firstMatch.identifier)', buttons \(app.navigationBars.buttons.count)")
        XCTAssertFalse(backButton(app).exists, "a slow full drag did not pop the page")
        let copy = app.menuItems["Copy"]
        XCTAssertFalse(copy.exists, "a slow edge drag started a text selection")
        sleep(1)
    }
}
