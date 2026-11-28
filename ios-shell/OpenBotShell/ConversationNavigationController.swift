import UIKit
import WebKit

/// UIKit animates a list and its conversation. The visible page owns the one live web view.
/// The list underneath a conversation is a temporary, noninteractive snapshot.
final class ConversationNavigationController: UINavigationController, UINavigationControllerDelegate, UIGestureRecognizerDelegate {
    private let list = UIViewController()
    private let web: WKWebView
    private let goBack: (ShellTab) -> Void
    private var parentTab: ShellTab?
    private var listSnapshot: UIView?
    private var departingSnapshot: UIView?
    private var webShowsDetail = false
    private var animateReturn = false
    private var showingDetail = false
    private var waitingForRouter = false
    private var recovery: DispatchWorkItem?
    private(set) var enabled = false

    init(web: WKWebView, goBack: @escaping (ShellTab) -> Void) {
        self.web = web
        self.goBack = goBack
        super.init(nibName: nil, bundle: nil)
        setViewControllers([list], animated: false)
        setNavigationBarHidden(true, animated: false)
        delegate = self
        attachWeb(to: list)
    }

    required init?(coder: NSCoder) { fatalError("init(coder:) is not used") }

    override func viewDidLoad() {
        super.viewDidLoad()
        view.accessibilityIdentifier = "conversation-navigation-stack"
        // The page draws the conversation header. UIKit normally gates its edge gesture on
        // a visible navigation bar, so enable it only while there is an actual detail to pop.
        interactivePopGestureRecognizer?.delegate = self
        if #available(iOS 26.0, *) { interactiveContentPopGestureRecognizer?.isEnabled = false }
    }

    func setEnabled(_ value: Bool) {
        if !value {
            recovery?.cancel()
            waitingForRouter = false
            webShowsDetail = false
            animateReturn = false
            clearSnapshots()
            parentTab = nil
            if viewControllers.count > 1 { setViewControllers([list], animated: false) }
            attachWeb(to: list)
            showingDetail = false
        }
        enabled = value
        web.allowsBackForwardNavigationGestures = !value
    }

    func prepare(push: Bool, tab: ShellTab) {
        guard enabled, !waitingForRouter else { return }
        if push, topViewController === list {
            clearSnapshots()
            parentTab = tab
            listSnapshot = snapshot()
        } else if !push, tab == parentTab, topViewController !== list {
            departingSnapshot = snapshot()
        }
    }

    func settled(path: String, tab: ShellTab?, conversation: Bool) {
        guard enabled else { return }
        webShowsDetail = conversation && tab != nil && tab == parentTab
        animateReturn = !conversation && tab == parentTab && path == parentTab?.path
        if !webShowsDetail {
            recovery?.cancel()
            waitingForRouter = false
        }
        reconcile()
    }

    /// Wait for a running UIKit transition to finish before applying a newer router report.
    private func reconcile() {
        guard transitionCoordinator == nil, !waitingForRouter else { return }
        if webShowsDetail, topViewController === list, let snapshot = listSnapshot {
            place(snapshot, in: list)
            let conversation = UIViewController()
            conversation.view.accessibilityIdentifier = "native-conversation-detail"
            attachWeb(to: conversation)
            pushViewController(conversation, animated: !UIAccessibility.isReduceMotionEnabled)
        } else if !webShowsDetail {
            if let detail = topViewController, detail !== list {
                if let snapshot = departingSnapshot { place(snapshot, in: detail) }
                attachWeb(to: list)
                clearListSnapshot()
                popToRootViewController(animated: animateReturn && departingSnapshot != nil && !UIAccessibility.isReduceMotionEnabled)
            } else {
                attachWeb(to: list)
                clearSnapshots()
                parentTab = nil
            }
        }
    }

    func navigationController(_ navigationController: UINavigationController, didShow controller: UIViewController, animated: Bool) {
        let poppedByGesture = controller === list && showingDetail && webShowsDetail && enabled
        showingDetail = controller !== list
        if poppedByGesture, let tab = parentTab {
            // A cancelled drag shows the detail again and never reaches this branch.
            waitingForRouter = true
            attachWeb(to: list, below: listSnapshot)
            let retry = DispatchWorkItem { [weak self] in
                guard let self, self.waitingForRouter else { return }
                // A web route guard may leave the user in the conversation.
                self.waitingForRouter = false
                self.reconcile()
            }
            recovery?.cancel()
            recovery = retry
            DispatchQueue.main.asyncAfter(deadline: .now() + 2, execute: retry)
            goBack(tab)
        } else {
            DispatchQueue.main.async { [weak self] in self?.reconcile() }
        }
    }

    func gestureRecognizerShouldBegin(_ gestureRecognizer: UIGestureRecognizer) -> Bool {
        enabled && showingDetail && webShowsDetail && !waitingForRouter && transitionCoordinator == nil
    }

    private func snapshot() -> UIView? {
        guard web.window != nil, let view = web.snapshotView(afterScreenUpdates: false) else { return nil }
        view.isUserInteractionEnabled = false
        view.accessibilityElementsHidden = true
        return view
    }

    private func place(_ view: UIView, in controller: UIViewController) {
        controller.view.addSubview(view)
        view.frame = controller.view.bounds
        view.autoresizingMask = [.flexibleWidth, .flexibleHeight]
    }

    private func attachWeb(to controller: UIViewController, below cover: UIView? = nil) {
        guard web.superview !== controller.view else { return }
        place(web, in: controller)
        if let cover, cover.superview === controller.view { controller.view.bringSubviewToFront(cover) }
    }

    private func clearListSnapshot() {
        listSnapshot?.removeFromSuperview()
        listSnapshot = nil
    }

    private func clearSnapshots() {
        clearListSnapshot()
        departingSnapshot?.removeFromSuperview()
        departingSnapshot = nil
    }
}
