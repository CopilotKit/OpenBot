/*!
The Mac's Accessibility > Display > "Reduce transparency" on OpenBot's page.

OpenBot draws some surfaces as glass, and draws them opaque for a person who asked the system for
less transparency. A browser says so to the page through the `prefers-reduced-transparency` media
feature, and WebView2 (Chromium) on Windows does; WebKit, and so the Mac's WKWebView, has no such
feature ([WebKit bug 175497][webkit], open as of 2026-12-31). So on macOS the shell asks AppKit
([`accessibilityDisplayShouldReduceTransparency`][read]) and tells OpenBot's page: its root carries
`data-reduce-transparency` while the setting is on (`reduce-transparency.js`). It does so as each of
OpenBot's pages loads, and again in every window showing one whenever the setting changes, which
NSWorkspace posts on its own notification center and on no other
([`accessibilityDisplayOptionsDidChangeNotification`][changed]). Electron gives its pages the same
setting from the same place (`nativeTheme.prefersReducedTransparency`).

Nothing on Windows, whose webview answers the media feature itself, or on Linux.

[webkit]: https://bugs.webkit.org/show_bug.cgi?id=175497
[read]: https://developer.apple.com/documentation/appkit/nsworkspace/accessibilitydisplayshouldreducetransparency
[changed]: https://developer.apple.com/documentation/appkit/nsworkspace/accessibilitydisplayoptionsdidchangenotification
*/

use crate::WindowPage;

/// The page's side, run with the setting as it stands (`script`).
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
const PAGE: &str = include_str!("reduce-transparency.js");

/// What a page is told: `reduce`, then the script that puts it on the page's root.
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
pub fn script(reduce: bool) -> String {
    format!("window.__openbotReduceTransparency = {reduce};\n{PAGE}")
}

/// Whether a page is told: OpenBot's own pages only, never the setup screens or another site.
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
fn told(page: WindowPage) -> bool {
    matches!(page, WindowPage::OwnedApp | WindowPage::LocalApp)
}

/// As one of the window's pages loads: OpenBot's page is told the setting.
pub fn page_loaded<R: tauri::Runtime>(webview: &tauri::Webview<R>, page: WindowPage) {
    #[cfg(target_os = "macos")]
    if told(page) {
        let _ = webview.eval(script(reduces()));
    }
    #[cfg(not(target_os = "macos"))]
    let _ = (webview, page);
}

/// From now on, every window showing OpenBot's page is told each change of the setting.
#[cfg(target_os = "macos")]
pub fn watch<R: tauri::Runtime>(app: &tauri::AppHandle<R>) {
    use objc2_app_kit::{NSWorkspace, NSWorkspaceAccessibilityDisplayOptionsDidChangeNotification};

    let app = app.clone();
    let changed = block2::RcBlock::new(
        move |_: std::ptr::NonNull<objc2_foundation::NSNotification>| {
            tell_every_window(&app);
        },
    );
    let center = NSWorkspace::sharedWorkspace().notificationCenter();
    // SAFETY: AppKit's own notification name, a constant for the life of the process; any object
    // (the workspace is the only one that posts it); and the main queue, so the block runs on the
    // main thread, where the windows are.
    let observer = unsafe {
        center.addObserverForName_object_queue_usingBlock(
            Some(NSWorkspaceAccessibilityDisplayOptionsDidChangeNotification),
            None,
            Some(&objc2_foundation::NSOperationQueue::mainQueue()),
            &changed,
        )
    };
    // Watched for as long as the app runs: never removed.
    std::mem::forget(observer);
}

/// What macOS says now.
#[cfg(target_os = "macos")]
fn reduces() -> bool {
    use objc2_app_kit::NSWorkspace;
    NSWorkspace::sharedWorkspace().accessibilityDisplayShouldReduceTransparency()
}

#[cfg(target_os = "macos")]
fn tell_every_window<R: tauri::Runtime>(app: &tauri::AppHandle<R>) {
    let script = script(reduces());
    for window in tauri::Manager::webview_windows(app).values() {
        let Ok(url) = window.url() else { continue };
        if told(crate::window_page(app, &url)) {
            let _ = window.eval(script.as_str());
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The page's script runs with the setting first, so what it reads is what macOS said.
    #[test]
    fn the_page_is_told_the_setting_before_its_script_runs() {
        for reduce in [true, false] {
            let told = script(reduce);
            let (setting, rest) = told.split_once('\n').unwrap();
            assert_eq!(
                setting,
                format!("window.__openbotReduceTransparency = {reduce};")
            );
            assert_eq!(rest, PAGE);
        }
    }

    /// Only OpenBot's own pages: not the setup screens, nor any other site a window shows.
    #[test]
    fn only_openbots_pages_are_told() {
        assert!(told(WindowPage::OwnedApp));
        assert!(told(WindowPage::LocalApp));
        assert!(!told(WindowPage::Setup));
        assert!(!told(WindowPage::Other));
    }
}
