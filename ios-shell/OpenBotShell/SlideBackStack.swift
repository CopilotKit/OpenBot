import UIKit
import WebKit

/// The native back swipe over the 1 live web view, the way Hotwire Native iOS does it: a real
/// `UINavigationController` (bar hidden) holds 1 light view controller per page of the current
/// tab's stack (the web app owns the stack and reports its `depth`). The web view lives in the top
/// controller; each controller under it holds a picture of its page, taken with
/// `snapshotView(afterScreenUpdates: false)` at the moment the page says `will-navigate` "push"
/// (synchronous, so it is always the page that is on screen, never a stale one).
///
/// - A swipe from the left edge is UIKit's own interactive pop: the top controller (the live web
///   view) follows the finger over the picture underneath, with UIKit's parallax, dimming and
///   shadow. Released short, UIKit cancels it and nothing has changed. Completed: the web view moves
///   into the revealed controller under its picture, the page is sent `openbot:back`, and the picture
///   goes once the page's next `route` has come (2 s at most).
/// - The header's Back (`will-navigate` "back"): the current page's picture goes on the top
///   controller, the web view moves under the previous page's picture, and UIKit plays its own
///   animated pop while the page changes underneath.
/// - Tab switches and any `route` whose depth disagrees with the stack (a cold deep link, a pop to
///   root by a tab tap, an `openbot:back` from elsewhere) rebuild the stack without animation.
/// - A page under the top with no picture (a cold start into a deep page, memory pressure) never
///   slides: the swipe is left to the shell's instant back.
/// Only used when Info.plist's `OpenBotSlideBack` is on.
final class SlideBackStack: NSObject, UINavigationControllerDelegate, UIGestureRecognizerDelegate {
    let navigation: UINavigationController
    private let webView: WKWebView
    private let diagnostics: Diagnostics
    /// Sends the page `openbot:back`.
    var sendBack: (() -> Void)?
    /// The stack or its counts changed (for the debug state).
    var onChange: (() -> Void)?
    /// Whether the page keeps stacks and is deeper than its root (from `route.canGoBack`).
    var pageCanGoBack = false
    /// The colour behind the pages (the page's own background).
    var background: UIColor = .systemBackground {
        didSet { for case let page as PageController in navigation.viewControllers { page.view.backgroundColor = background } }
    }

    private(set) var tab = "home"
    /// Pictures of the pages under the top one, for the tabs not on screen, bottom first.
    private var saved: [String: [UIView?]] = [:]
    /// A pop is running (by finger or by the header's Back).
    private(set) var transitioning = false
    /// The controller whose picture waits for the page's `route` after a back.
    private weak var revealing: PageController?
    private var revealDeadline: DispatchWorkItem?
    /// The page's `route` came while the pop was still animating.
    private var routeDuringPop = false
    /// A `route` for another tab (a tab tap) that came while a pop was running: applied when the pop
    /// has ended, never in the middle of UIKit's transition.
    private var heldTabRoute: (tab: String, depth: Int?, canGoBack: Bool?)?
    /// The width the pictures were taken at: a picture is never shown at another width.
    private var pictureWidth: CGFloat = 0
    /// Counts for tests (debug state): completed and cancelled swipes.
    private(set) var completedPops = 0
    private(set) var cancelledPops = 0
    private var memoryObserver: NSObjectProtocol?

    init(webView: WKWebView, diagnostics: Diagnostics) {
        self.webView = webView
        self.diagnostics = diagnostics
        let root = PageController()
        navigation = UINavigationController(rootViewController: root)
        super.init()
        navigation.setNavigationBarHidden(true, animated: false)
        navigation.view.backgroundColor = .clear
        navigation.delegate = self
        // Hiding the bar turns the edge swipe off unless the recognizer has a delegate.
        navigation.interactivePopGestureRecognizer?.delegate = self
        navigation.interactivePopGestureRecognizer?.addTarget(self, action: #selector(popGestureChanged(_:)))
        #if compiler(>=6.2)
        if #available(iOS 26.0, *) {
            // iOS 26's back swipe from anywhere in the content would take the page's horizontal
            // drags (code blocks, carousels): only the edge.
            navigation.interactiveContentPopGestureRecognizer?.isEnabled = false
        }
        #endif
        root.host(webView, under: false)
        memoryObserver = NotificationCenter.default.addObserver(
            forName: UIApplication.didReceiveMemoryWarningNotification, object: nil, queue: .main
        ) { [weak self] _ in self?.dropPictures() }
    }

    deinit {
        if let observer = memoryObserver { NotificationCenter.default.removeObserver(observer) }
    }

    private var pages: [PageController] { navigation.viewControllers.compactMap { $0 as? PageController } }
    private var top: PageController? { pages.last }

    /// A swipe can slide now: a page underneath with its picture.
    var canSlide: Bool {
        let list = pages
        guard pageCanGoBack, !transitioning, list.count > 1, !UIAccessibility.isReduceMotionEnabled else { return false }
        return list[list.count - 2].picture != nil
    }

    /// For tests: "<pages>/<pictures under the top>/<completed>/<cancelled>".
    var debugSummary: String {
        let list = pages
        let pictures = list.dropLast().filter { $0.picture != nil }.count
        return "\(list.count)/\(pictures)/\(completedPops)/\(cancelledPops)"
    }

    // MARK: - What the page says

    /// `will-navigate` "push": the page on screen now is about to be covered by a new one. Its
    /// picture stays in its controller; a new controller takes the web view. Synchronous: the page
    /// is waiting for `openbot:navigate-ok`.
    func willPush(tab: String) {
        guard tab == self.tab, !transitioning, let current = top else {
            diagnostics.log("slide-push-skipped", ["tab": tab, "transitioning": transitioning])
            return
        }
        let picture = webView.window != nil && !webView.isHidden ? webView.snapshotView(afterScreenUpdates: false) : nil
        let next = PageController()
        next.view.backgroundColor = background
        next.view.frame = current.view.frame
        next.host(webView, under: false)
        current.setPicture(picture)
        navigation.pushViewController(next, animated: false)
        diagnostics.log("slide-push", ["tab": tab, "pages": pages.count, "picture": picture != nil])
        onChange?()
    }

    /// `will-navigate` "back" (the page's own Back control): UIKit's animated pop over the previous
    /// page's picture, the page changing under it. False when there is nothing to slide over (the
    /// stack is then put right by the next `route`).
    @discardableResult
    func willGoBackByControl(tab: String) -> Bool {
        let list = pages
        guard tab == self.tab, canSlide, list.count > 1,
              let picture = webView.snapshotView(afterScreenUpdates: false) else { return false }
        let leaving = list[list.count - 1]
        let revealed = list[list.count - 2]
        leaving.setPicture(picture)
        revealed.host(webView, under: true)
        startReveal(revealed)
        navigation.popViewController(animated: true)
        diagnostics.log("slide-back-control", ["pages": list.count - 1])
        return true
    }

    /// A `route` with the tab and depth the page is at now: the stack is made to agree, without
    /// animation, and a picture waiting for this route goes.
    func route(tab newTab: String?, depth: Int?, canGoBack: Bool?) {
        if let newTab = newTab, newTab != tab, transitioning {
            heldTabRoute = (newTab, depth, canGoBack)
            diagnostics.log("slide-tab-held", ["tab": newTab])
            return
        }
        pageCanGoBack = canGoBack ?? false
        if let newTab = newTab, newTab != tab {
            switchTab(to: newTab, depth: depth ?? 1)
        } else if let depth = depth, !transitioning, depth != pages.count {
            resize(to: depth)
        }
        if revealing != nil, transitioning { routeDuringPop = true }
        revealAfterRoute()
        onChange?()
    }

    /// The page has its route (a list returned to holds it until its scroll is back): a frame or 2
    /// to draw, then the picture fades.
    private func revealAfterRoute() {
        guard let page = revealing, page === top, !transitioning else { return }
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.12) { [weak self, weak page] in
            guard let self = self, let page = page, self.revealing === page else { return }
            self.finishReveal(animated: true)
        }
    }

    // MARK: - Keeping the stack

    private func switchTab(to newTab: String, depth: Int) {
        finishReveal(animated: false)
        saved[tab] = pages.dropLast().map { $0.takePicture() }
        tab = newTab
        var pictures = saved.removeValue(forKey: newTab) ?? []
        let wanted = max(depth, 1) - 1
        if pictures.count > wanted { pictures.removeLast(pictures.count - wanted) }
        while pictures.count < wanted { pictures.append(nil) }
        rebuild(pictures: pictures)
        diagnostics.log("slide-tab", ["tab": newTab, "depth": depth, "pictures": pictures.compactMap { $0 }.count])
    }

    private func resize(to depth: Int) {
        finishReveal(animated: false)
        var pictures = pages.dropLast().map { $0.takePicture() }
        let wanted = max(depth, 1) - 1
        // Deeper than the native stack without a push it saw (a deep link): pages with no picture.
        if pictures.count > wanted { pictures.removeLast(pictures.count - wanted) }
        while pictures.count < wanted { pictures.append(nil) }
        rebuild(pictures: pictures)
        diagnostics.log("slide-resize", ["depth": depth])
    }

    private func rebuild(pictures: [UIView?]) {
        let frame = navigation.view.bounds
        var list: [PageController] = pictures.map { picture in
            let page = PageController()
            page.view.backgroundColor = background
            page.view.frame = frame
            page.setPicture(picture)
            return page
        }
        let top = PageController()
        top.view.backgroundColor = background
        top.view.frame = frame
        top.host(webView, under: false)
        list.append(top)
        navigation.setViewControllers(list, animated: false)
    }

    /// The pages' width now (ShellContentView's layout). A change (an iPad turning, Split View)
    /// drops every picture, so one taken at the old width is never shown: the next back is the
    /// instant one until a push takes a new picture.
    func layoutWidth(_ width: CGFloat) {
        guard width > 0, width != pictureWidth else { return }
        let hadWidth = pictureWidth > 0
        pictureWidth = width
        if hadWidth { dropPictures() }
    }

    private func dropPictures() {
        for page in pages.dropLast() { page.setPicture(nil) }
        saved = saved.mapValues { $0.map { _ -> UIView? in nil } }
        diagnostics.log("slide-pictures-dropped", [:])
        onChange?()
    }

    private func startReveal(_ page: PageController) {
        revealing = page
        routeDuringPop = false
        revealDeadline?.cancel()
        // Never stuck: gone after 2 s even if the page says nothing.
        let item = DispatchWorkItem { [weak self] in self?.finishReveal(animated: true) }
        revealDeadline = item
        DispatchQueue.main.asyncAfter(deadline: .now() + 2, execute: item)
    }

    private func finishReveal(animated: Bool) {
        revealDeadline?.cancel()
        revealDeadline = nil
        guard let page = revealing else { return }
        revealing = nil
        page.removePicture(animated: animated)
    }

    // MARK: - UINavigationControllerDelegate

    func navigationController(_ navigationController: UINavigationController, willShow viewController: UIViewController, animated: Bool) {
        guard let coordinator = navigationController.transitionCoordinator,
              let from = coordinator.viewController(forKey: .from) as? PageController,
              let to = viewController as? PageController,
              !navigationController.viewControllers.contains(from) else { return }
        transitioning = true
        let interactive = coordinator.isInteractive
        coordinator.animate(alongsideTransition: nil) { [weak self] context in
            guard let self = self else { return }
            self.transitioning = false
            defer {
                self.onChange?()
                // A tab tapped during the pop: its route now, on the next turn (after UIKit's own
                // clean-up of the transition).
                if let held = self.heldTabRoute {
                    self.heldTabRoute = nil
                    DispatchQueue.main.async { [weak self] in self?.route(tab: held.tab, depth: held.depth, canGoBack: held.canGoBack) }
                }
            }
            if context.isCancelled {
                // Nothing changed: the web view never left the top controller.
                self.cancelledPops += 1
                self.diagnostics.log("slide-pop", ["cancelled": true, "interactive": interactive])
                return
            }
            if self.webView.superview !== to.view {
                // A swipe: the revealed page takes the web view under its picture, then the page
                // goes back.
                to.host(self.webView, under: true)
                self.startReveal(to)
                self.completedPops += 1
                if self.heldTabRoute == nil {
                    self.sendBack?()
                } else {
                    // A tab was tapped during the swipe: the page is on that tab now, and a back
                    // would pop the wrong stack. The old tab keeps its page; its stack is put right
                    // by its depth when it comes back.
                    self.diagnostics.log("slide-back-skipped", ["reason": "tab-tapped"])
                }
            }
            from.setPicture(nil)
            if self.routeDuringPop { self.routeDuringPop = false; self.revealAfterRoute() }
            self.diagnostics.log("slide-pop", ["cancelled": false, "interactive": interactive, "pages": self.pages.count])
        }
    }

    /// The edge swipe's start and end, for the diagnostics (where it was, how fast).
    @objc private func popGestureChanged(_ recognizer: UIGestureRecognizer) {
        guard let pan = recognizer as? UIPanGestureRecognizer, let view = pan.view else { return }
        switch pan.state {
        case .began, .ended, .cancelled, .failed:
            let move = pan.translation(in: view)
            let width = max(view.bounds.width, 1)
            diagnostics.log("slide-swipe", ["state": pan.state.rawValue, "fraction": Double(move.x / width),
                                            "velocity": Double(pan.velocity(in: view).x)])
        default:
            break
        }
    }

    // MARK: - UIGestureRecognizerDelegate (the interactive pop)

    func gestureRecognizerShouldBegin(_ gestureRecognizer: UIGestureRecognizer) -> Bool {
        guard gestureRecognizer === navigation.interactivePopGestureRecognizer else { return true }
        let begin = canSlide
        diagnostics.log("slide-swipe-begin", ["slides": begin, "pages": pages.count])
        return begin
    }

    /// WebKit's press-and-hold recognizers (text selection, the link preview) wait for the edge
    /// swipe to fail, which it does at once away from the edge: a slow drag from the edge is the
    /// swipe, not a selection.
    func gestureRecognizer(_ gestureRecognizer: UIGestureRecognizer,
                           shouldBeRequiredToFailBy other: UIGestureRecognizer) -> Bool {
        guard gestureRecognizer === navigation.interactivePopGestureRecognizer,
              let view = other.view, view.isDescendant(of: webView) else { return false }
        return other is UILongPressGestureRecognizer
    }
}

/// 1 page of the tab's stack: the live web view when on top, else the page's picture.
final class PageController: UIViewController {
    private(set) var picture: UIView?

    override func loadView() {
        let view = UIView()
        view.backgroundColor = .systemBackground
        view.clipsToBounds = true
        self.view = view
    }

    /// Puts the web view in this page, filling it; under the page's picture if `under`.
    func host(_ webView: WKWebView, under: Bool) {
        loadViewIfNeeded()
        webView.removeFromSuperview()
        webView.transform = .identity
        webView.frame = view.bounds
        webView.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        if under, let picture = picture {
            view.insertSubview(webView, belowSubview: picture)
        } else {
            view.addSubview(webView)
            if !under { picture?.removeFromSuperview(); picture = nil }
        }
    }

    func setPicture(_ new: UIView?) {
        loadViewIfNeeded()
        picture?.removeFromSuperview()
        picture = new
        guard let new = new else { return }
        new.alpha = 1
        // The picture keeps its size, pinned to the top left (the web view's own size when taken).
        new.frame = CGRect(origin: .zero, size: new.bounds.size)
        new.autoresizingMask = [.flexibleRightMargin, .flexibleBottomMargin]
        view.addSubview(new)
    }

    /// Hands the picture over (for the tab's saved stack) and forgets it.
    func takePicture() -> UIView? {
        let taken = picture
        taken?.removeFromSuperview()
        picture = nil
        return taken
    }

    func removePicture(animated: Bool) {
        guard let old = picture else { return }
        picture = nil
        guard animated else { old.removeFromSuperview(); return }
        UIView.animate(withDuration: 0.15, animations: { old.alpha = 0 }) { _ in old.removeFromSuperview() }
    }
}
