/*!
The main window before its page has painted: OpenBot's own ground with "Getting OpenBot ready" on
it, never a blank white window.

The main window is built visible (`build_main_window`), and everything inside it is the webview's.
On Windows, WebView2 shows its default background until the page paints, and that default is white
([`DefaultBackgroundColor`][background]). On a clean Windows Server 2022 that had just installed
WebView2 with OpenBot (box H, public 1.0.2), the window stayed blank white for about a minute after
the installer's Finish: WebView2 started its processes within two seconds, then took most of a
minute to write its new profile and load the setup page, with Microsoft Defender watching each of
its processes as children of an OpenBot it had not seen before.

So on Windows the window is built on the setup screens' ground, which WebView2 also takes as its
default background (Tauri's [`background_color`][tauri]), and from the moment the window first shows
a native window of OpenBot's own sits over the webview and says "Getting OpenBot ready", until the
setup page's first heartbeat says it has painted (`setup_heartbeat`). It is a child of the main
window, so it moves, resizes, hides and closes with it; the webview under it keeps loading, never
hidden, so nothing here brings back the hidden window that stopped taking updates (PR 1416).

`build()` shows the window and then waits for WebView2's environment and controller, handing on the
thread's messages while it waits (webview2-com's `wait_with_pump`), so that is where the cover has
to appear. An out-of-context WinEvent hook on the main thread hears the window being shown and runs
there, on the thread that installed it, from that same message loop ([`SetWinEventHook`][hook]).

On macOS the window showed a blank dark grey (the system's own window background, #1b1b1b in
Dark Mode) for up to half a second, then one to three white frames (WKWebView's default white),
before the setup page painted, and blank white in light. So on macOS too the window is built on the
setup screens' ground, in light or dark from the start: Tauri's `background_color` sets the
window's background ([`NSWindow.backgroundColor`][nswindow]), and wry turns off the webview's own
white (`drawsBackground`) and sets the colour behind its page ([`underPageBackgroundColor`][under],
wry 0.54.2 and later), so the ground shows through until the page paints. No cover is needed there:
the wait is a fraction of a second, not Windows' minute.

That ground is all a page that never draws leaves on screen, and on a Mac after an update (1.2.0-rc.3)
it stayed so across two launches. So on every platform the setup page's heartbeat is watched as well
(`stall::PageWatch`, `desktop_stall`): a setup page that hasn't answered with something drawn ten
seconds after it loaded, or goes quiet, is reloaded once, and if it is still quiet OpenBot says so in
a native alert with Restart and Get logs. The cover here is left as it was.

[background]: https://learn.microsoft.com/microsoft-edge/webview2/reference/win32/icorewebview2controller2#put_defaultbackgroundcolor
[tauri]: https://docs.rs/tauri/2/tauri/webview/struct.WebviewWindowBuilder.html#method.background_color
[hook]: https://learn.microsoft.com/windows/win32/api/winuser/nf-winuser-setwineventhook
[nswindow]: https://developer.apple.com/documentation/appkit/nswindow/backgroundcolor
[under]: https://developer.apple.com/documentation/webkit/wkwebview/underpagebackgroundcolor
*/

/// The cover's heading: the words the setup page uses while OpenBot gets ready.
pub const HEADING: &str = "Getting OpenBot ready";
/// The cover's second line.
#[cfg_attr(not(windows), allow(dead_code))]
pub const LINE: &str = "This can take a minute.";

/// The setup screens' colours, as RGB, from `desktop/src/styles.css`: the ground (`--surface-main`,
/// which is `--sidebar`), the card (`--card`) and its edge (`--border`), the heading's ink
/// (`--foreground`) and the line's (`--muted-foreground`).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Palette {
    pub ground: (u8, u8, u8),
    pub card: (u8, u8, u8),
    pub border: (u8, u8, u8),
    pub ink: (u8, u8, u8),
    pub soft: (u8, u8, u8),
}

/// Light: the scheme's sidebar, card, border, foreground and muted-foreground, in sRGB.
pub const LIGHT: Palette = Palette {
    // tokens/src/scheme.ts, light: ground=sidebar card=card border=border ink=foreground soft=muted-foreground (bun run tokens:generate)
    ground: (0xe0, 0xe1, 0xe6),
    card: (0xff, 0xff, 0xff),
    border: (0xe7, 0xe7, 0xe8),
    ink: (0x10, 0x11, 0x16),
    soft: (0x56, 0x58, 0x5d),
    // end of tokens/src/scheme.ts
};

/// Dark: the same five, in sRGB.
pub const DARK: Palette = Palette {
    // tokens/src/scheme.ts, dark: ground=sidebar card=card border=border ink=foreground soft=muted-foreground (bun run tokens:generate)
    ground: (0x09, 0x09, 0x0a),
    card: (0x16, 0x16, 0x18),
    border: (0x30, 0x30, 0x32),
    ink: (0xf2, 0xf2, 0xf4),
    soft: (0xa4, 0xa4, 0xa5),
    // end of tokens/src/scheme.ts
};

/**
Where the setup page puts its page and the page's first two lines, in a client area `width` by
`height` physical pixels at `scale`, so the cover's heading sits where the page's will. Setup is a
sidebar on the ground with the step as an inset page beside it (`main > .rail + .sheet` in
styles.css): the sidebar 320px wide (`--rail-width`), 248px in a window 860px wide or less; the
page 10px in from the window's top, right and bottom edges (`margin: 10px 10px 10px 0`) inside a
1px edge, with corners of 14px (`calc(var(--radius) * 1.4)`). Its column is 36rem at most
(`--measure`), centred in the page with at least 48px each side (`--sheet-pad`, 32px in the narrow
window). Its heading shares a line with the sidebar's title: under Windows' own title bar the
sidebar starts 24px down (`--rail-top`), then the 32px lockup and the 20px gap under it, so 76px
(`--head-top`); in a window 640px tall or less 20px, 32px and 12px, so 64px. Then the h1's line
(22.5px at 1.3) and the gap after it (8px), and the lede's line (22px). Rectangles are left, top,
right, bottom.
*/
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Sheet {
    pub card: [i32; 4],
    pub radius: i32,
    pub heading: [i32; 4],
    pub heading_px: i32,
    pub line: [i32; 4],
    pub line_px: i32,
}

#[cfg_attr(not(windows), allow(dead_code))]
pub fn sheet(width: i32, height: i32, scale: f64) -> Sheet {
    let px = |css: f64| (css * scale).round() as i32;
    let (css_width, css_height) = (f64::from(width) / scale, f64::from(height) / scale);
    let (rail, pad) = if css_width <= 860.0 {
        (248.0, 32.0)
    } else {
        (320.0, 48.0)
    };
    let head_top = if css_height <= 640.0 {
        20.0 + 32.0 + 12.0
    } else {
        24.0 + 32.0 + 20.0
    };
    let left = px(rail).min(width);
    let right = (width - px(10.0)).max(left);
    let top = px(10.0);
    let bottom = (height - px(10.0)).max(top);
    // The column, centred in what the page has inside its margins and edges, or the page's padding.
    let inline = ((css_width - rail - 12.0 - 576.0) / 2.0).max(pad);
    let text_left = left + px(1.0 + inline);
    let text_right = (text_left + px(576.0))
        .min(right - px(1.0 + pad))
        .max(text_left);
    let heading_top = px(head_top);
    let heading_bottom = heading_top + px(22.5 * 1.3);
    let line_top = heading_bottom + px(8.0);
    let line_bottom = line_top + px(22.0);
    Sheet {
        card: [left, top, right, bottom],
        radius: px(14.0),
        heading: [text_left, heading_top, text_right, heading_bottom],
        heading_px: px(22.5),
        line: [text_left, line_top, text_right, line_bottom],
        line_px: px(15.0),
    }
}

pub fn palette(dark: bool) -> Palette {
    if dark {
        DARK
    } else {
        LIGHT
    }
}

/// Whether Windows is set to dark for apps, which the setup screens follow when OpenBot's own page
/// has not said yet (`AppsUseLightTheme` 0, as tao reads it for the window's theme).
#[cfg(windows)]
pub fn system_dark() -> bool {
    windows_registry::CURRENT_USER
        .open(r"Software\Microsoft\Windows\CurrentVersion\Themes\Personalize")
        .and_then(|key| key.get_u32("AppsUseLightTheme"))
        .is_ok_and(|light| light == 0)
}

/**
Whether macOS is in Dark Mode, which the setup screens follow when OpenBot's own page has not said
yet: the application's effective appearance matched to Aqua or Dark Aqua, as tao reads it for the
window's theme ([`effectiveAppearance`][app], [`bestMatch(from:)`][match]). The main window is built
before it has a theme of its own to ask, so this asks the application. AppKit answers on the main
thread only, which is where `build_main_window` runs; anywhere else this says light.

[app]: https://developer.apple.com/documentation/appkit/nsapplication/effectiveappearance
[match]: https://developer.apple.com/documentation/appkit/nsappearance/bestmatch(from:)
*/
#[cfg(target_os = "macos")]
pub fn system_dark() -> bool {
    objc2::MainThreadMarker::new().is_some_and(|main_thread| {
        dark_appearance(
            &objc2_app_kit::NSApplication::sharedApplication(main_thread).effectiveAppearance(),
        )
    })
}

/// Whether `appearance` is a dark one: closer to Dark Aqua than to Aqua.
#[cfg(target_os = "macos")]
fn dark_appearance(appearance: &objc2_app_kit::NSAppearance) -> bool {
    use objc2_app_kit::{NSAppearanceNameAqua, NSAppearanceNameDarkAqua};
    // SAFETY: AppKit's own appearance names, constants for the life of the process.
    let (light, dark) = unsafe { (NSAppearanceNameAqua, NSAppearanceNameDarkAqua) };
    appearance
        .bestMatchFromAppearancesWithNames(&objc2_foundation::NSArray::from_slice(&[light, dark]))
        .is_some_and(|name| &*name == dark)
}

#[cfg(not(any(windows, target_os = "macos")))]
pub fn system_dark() -> bool {
    false
}

#[cfg(windows)]
pub use native::{cover_now, page_painted, shown_after_start, uncover_unless_painted, watch};

#[cfg(not(windows))]
pub use elsewhere::{page_painted, shown_after_start, uncover_unless_painted, watch};

/// Off Windows nothing is covered. On macOS the window and its webview are built on the setup
/// screens' ground (`build_main_window`), so that ground is what shows until the page paints.
#[cfg(not(windows))]
mod elsewhere {
    use super::Palette;
    use std::time::Duration;

    pub struct Watch;
    impl Drop for Watch {
        fn drop(&mut self) {
            // Nothing was watched.
        }
    }
    pub fn watch(_palette: Palette) -> Watch {
        Watch
    }
    pub fn page_painted() -> Option<Duration> {
        None
    }
    pub fn uncover_unless_painted(_after: Duration) {}
    pub fn shown_after_start() -> Option<Duration> {
        None
    }
}

#[cfg(windows)]
mod native {
    use super::{Palette, HEADING, LINE};
    use std::sync::atomic::{AtomicIsize, Ordering};
    use std::sync::Mutex;
    use std::time::{Duration, Instant};
    use windows::core::{w, PCWSTR};
    use windows::Win32::Foundation::{
        COLORREF, FILETIME, HINSTANCE, HWND, LPARAM, LRESULT, RECT, WPARAM,
    };
    use windows::Win32::Graphics::Gdi::{
        BeginPaint, CreateFontW, CreatePen, CreateSolidBrush, DeleteObject, DrawTextW, EndPaint,
        FillRect, RoundRect, SelectObject, SetBkMode, SetTextColor, CLEARTYPE_QUALITY,
        CLIP_DEFAULT_PRECIS, DEFAULT_CHARSET, DT_END_ELLIPSIS, DT_LEFT, DT_NOPREFIX, DT_SINGLELINE,
        DT_VCENTER, HFONT, OUT_DEFAULT_PRECIS, PAINTSTRUCT, PS_SOLID, TRANSPARENT,
    };
    use windows::Win32::System::LibraryLoader::GetModuleHandleW;
    use windows::Win32::System::SystemInformation::GetSystemTimeAsFileTime;
    use windows::Win32::System::Threading::{
        GetCurrentProcess, GetCurrentProcessId, GetCurrentThreadId, GetProcessTimes,
    };
    use windows::Win32::UI::Accessibility::{SetWinEventHook, UnhookWinEvent, HWINEVENTHOOK};
    use windows::Win32::UI::HiDpi::GetDpiForWindow;
    use windows::Win32::UI::Shell::{DefSubclassProc, RemoveWindowSubclass, SetWindowSubclass};
    use windows::Win32::UI::WindowsAndMessaging::{
        CreateWindowExW, DefWindowProcW, GetAncestor, GetClientRect, IsWindow, LoadCursorW,
        PostMessageW, RegisterClassExW, SetWindowPos, CS_HREDRAW, CS_VREDRAW, EVENT_OBJECT_SHOW,
        GA_ROOT, HWND_TOP, IDC_APPSTARTING, OBJID_WINDOW, SWP_NOACTIVATE, SWP_NOMOVE, SWP_NOSIZE,
        WINEVENT_OUTOFCONTEXT, WM_CLOSE, WM_DESTROY, WM_ERASEBKGND, WM_PAINT, WM_SIZE, WNDCLASSEXW,
        WS_CHILD, WS_CLIPSIBLINGS, WS_EX_NOPARENTNOTIFY, WS_VISIBLE,
    };

    /// The cover's window class.
    const CLASS: PCWSTR = w!("OpenBotGettingReady");
    /// The cover's id among the main window's subclasses, which keep it the window's size.
    const FOLLOW: usize = 0x0B07;

    /// The cover, while it is up.
    static COVER: AtomicIsize = AtomicIsize::new(0);
    /// The window it covers.
    static COVERED: AtomicIsize = AtomicIsize::new(0);
    static PALETTE: Mutex<Palette> = Mutex::new(super::LIGHT);
    /// When the cover went up, and how long after this process started that was.
    static SHOWN: Mutex<Option<(Instant, Option<Duration>)>> = Mutex::new(None);

    fn hwnd(raw: isize) -> HWND {
        HWND(raw as *mut _)
    }

    /// Watching this thread for the main window's first show. Dropped, it stops watching.
    pub struct Watch(Option<HWINEVENTHOOK>);

    impl Drop for Watch {
        fn drop(&mut self) {
            if let Some(hook) = self.0.take() {
                // SAFETY: the hook this thread installed in `watch` and nothing has removed.
                let _ = unsafe { UnhookWinEvent(hook) };
            }
        }
    }

    /**
    Before the main window is built, on the thread that builds it: the first top-level window this
    thread shows gets the cover, in `palette`. Only events from this process and this thread
    (`SetWinEventHook`'s `idProcess` and `idThread`), out of context, so the callback runs on this
    thread while `build()` waits for WebView2.
    */
    pub fn watch(palette: Palette) -> Watch {
        *PALETTE.lock().unwrap_or_else(|held| held.into_inner()) = palette;
        // SAFETY: a plain call; `shown` lives for the whole program.
        let hook = unsafe {
            SetWinEventHook(
                EVENT_OBJECT_SHOW,
                EVENT_OBJECT_SHOW,
                None,
                Some(shown),
                GetCurrentProcessId(),
                GetCurrentThreadId(),
                WINEVENT_OUTOFCONTEXT,
            )
        };
        Watch((!hook.is_invalid()).then_some(hook))
    }

    unsafe extern "system" fn shown(
        _hook: HWINEVENTHOOK,
        event: u32,
        window: HWND,
        object: i32,
        _child: i32,
        _thread: u32,
        _time: u32,
    ) {
        if event != EVENT_OBJECT_SHOW || object != OBJID_WINDOW.0 || window.is_invalid() {
            return;
        }
        // A top-level window, not one of its children (the webview's own).
        // SAFETY: plain calls on a window handle Windows just reported.
        if unsafe { GetAncestor(window, GA_ROOT) } != window {
            return;
        }
        cover_now(window.0 as isize);
        // Its title bar in the cover's light or dark from this first show, not from whenever
        // `build()` returns: on a new machine WebView2 can take a minute (`crate::match_title_bar`
        // takes over from there).
        if COVERED.load(Ordering::SeqCst) == window.0 as isize {
            // And without its title text: the window opens on setup, whose sidebar says OpenBot
            // (`crate::window_title_shown`). The tint below redraws the frame.
            crate::show_title_text_of(window.0 as isize, false);
            let dark = *PALETTE.lock().unwrap_or_else(|held| held.into_inner()) == super::DARK;
            crate::tint_title_bar_of(window.0 as isize, Some(dark));
        }
    }

    /**
    The cover over `window`, if it isn't there yet, and above everything else in it. Called by the
    watch as the window first shows and again once `build()` returns, in case the webview's own
    windows went over it meanwhile. On the main window's own thread.
    */
    pub fn cover_now(window: isize) {
        let parent = hwnd(window);
        // SAFETY: plain calls; the handle is checked before anything is done with it.
        unsafe {
            if !IsWindow(Some(parent)).as_bool() {
                return;
            }
            let cover = COVER.load(Ordering::SeqCst);
            if cover != 0 {
                if COVERED.load(Ordering::SeqCst) == window && IsWindow(Some(hwnd(cover))).as_bool()
                {
                    let _ = SetWindowPos(
                        hwnd(cover),
                        Some(HWND_TOP),
                        0,
                        0,
                        0,
                        0,
                        SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE,
                    );
                }
                return;
            }
            // Once: a cover taken away stays away.
            if SHOWN
                .lock()
                .unwrap_or_else(|held| held.into_inner())
                .is_some()
            {
                return;
            }
            let instance: HINSTANCE = GetModuleHandleW(PCWSTR::null())
                .map(Into::into)
                .unwrap_or_default();
            let class = WNDCLASSEXW {
                cbSize: std::mem::size_of::<WNDCLASSEXW>() as u32,
                style: CS_HREDRAW | CS_VREDRAW,
                lpfnWndProc: Some(paint),
                hInstance: instance,
                // The arrow with the busy circle: something is under way.
                hCursor: LoadCursorW(None, IDC_APPSTARTING).unwrap_or_default(),
                lpszClassName: CLASS,
                ..Default::default()
            };
            // Registered again on a second cover in the same process; that one fails harmlessly.
            RegisterClassExW(&class);
            let mut area = RECT::default();
            let _ = GetClientRect(parent, &mut area);
            let heading: Vec<u16> = HEADING.encode_utf16().chain(Some(0)).collect();
            let Ok(cover) = CreateWindowExW(
                WS_EX_NOPARENTNOTIFY,
                CLASS,
                PCWSTR(heading.as_ptr()),
                WS_CHILD | WS_VISIBLE | WS_CLIPSIBLINGS,
                0,
                0,
                area.right - area.left,
                area.bottom - area.top,
                Some(parent),
                None,
                Some(instance),
                None,
            ) else {
                log::warn!("[window] couldn't cover the window until its page paints");
                return;
            };
            let _ = SetWindowPos(
                cover,
                Some(HWND_TOP),
                0,
                0,
                0,
                0,
                SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE,
            );
            let _ = SetWindowSubclass(parent, Some(follow), FOLLOW, cover.0 as usize);
            COVERED.store(window, Ordering::SeqCst);
            COVER.store(cover.0 as isize, Ordering::SeqCst);
            *SHOWN.lock().unwrap_or_else(|held| held.into_inner()) =
                Some((Instant::now(), process_age()));
        }
    }

    /// The main window resized: the cover with it, still on top.
    unsafe extern "system" fn follow(
        window: HWND,
        message: u32,
        wparam: WPARAM,
        lparam: LPARAM,
        _id: usize,
        cover: usize,
    ) -> LRESULT {
        // SAFETY: called by Windows on the window's own thread with its own message.
        unsafe {
            if message == WM_SIZE {
                let width = (lparam.0 & 0xffff) as i32;
                let height = ((lparam.0 >> 16) & 0xffff) as i32;
                let _ = SetWindowPos(
                    hwnd(cover as isize),
                    Some(HWND_TOP),
                    0,
                    0,
                    width,
                    height,
                    SWP_NOACTIVATE,
                );
            }
            DefSubclassProc(window, message, wparam, lparam)
        }
    }

    fn colorref((red, green, blue): (u8, u8, u8)) -> COLORREF {
        COLORREF(u32::from(red) | (u32::from(green) << 8) | (u32::from(blue) << 16))
    }

    /// Segoe UI, `px` physical pixels high, at `weight`.
    unsafe fn font(px: i32, weight: i32) -> HFONT {
        // SAFETY: a plain call.
        unsafe {
            CreateFontW(
                -px,
                0,
                0,
                0,
                weight,
                0,
                0,
                0,
                DEFAULT_CHARSET,
                OUT_DEFAULT_PRECIS,
                CLIP_DEFAULT_PRECIS,
                CLEARTYPE_QUALITY,
                0,
                w!("Segoe UI"),
            )
        }
    }

    /// The cover's window procedure: the ground, then the heading and the line, centred.
    unsafe extern "system" fn paint(
        window: HWND,
        message: u32,
        wparam: WPARAM,
        lparam: LPARAM,
    ) -> LRESULT {
        // SAFETY: called by Windows on the cover's own thread with its own message.
        unsafe {
            match message {
                WM_ERASEBKGND => LRESULT(1),
                WM_PAINT => {
                    let palette = *PALETTE.lock().unwrap_or_else(|held| held.into_inner());
                    let mut sheet = PAINTSTRUCT::default();
                    let canvas = BeginPaint(window, &mut sheet);
                    let mut area = RECT::default();
                    let _ = GetClientRect(window, &mut area);
                    let ground = CreateSolidBrush(colorref(palette.ground));
                    FillRect(canvas, &area, ground);
                    let _ = DeleteObject(ground.into());
                    // The setup page, inset beside the sidebar where the page puts it, with its heading and a line.
                    let scale = f64::from(GetDpiForWindow(window).max(96)) / 96.0;
                    let at = super::sheet(area.right - area.left, area.bottom - area.top, scale);
                    let card = CreateSolidBrush(colorref(palette.card));
                    let edge = CreatePen(PS_SOLID, 1, colorref(palette.border));
                    let old_brush = SelectObject(canvas, card.into());
                    let old_pen = SelectObject(canvas, edge.into());
                    let [left, top, right, bottom] = at.card;
                    let _ = RoundRect(
                        canvas,
                        left,
                        top,
                        right,
                        bottom,
                        2 * at.radius,
                        2 * at.radius,
                    );
                    SelectObject(canvas, old_pen);
                    SelectObject(canvas, old_brush);
                    let _ = DeleteObject(card.into());
                    let _ = DeleteObject(edge.into());
                    SetBkMode(canvas, TRANSPARENT);
                    for (text, [left, top, right, bottom], px, weight, ink) in [
                        (HEADING, at.heading, at.heading_px, 600, palette.ink),
                        (LINE, at.line, at.line_px, 400, palette.soft),
                    ] {
                        let face = font(px, weight);
                        let old = SelectObject(canvas, face.into());
                        SetTextColor(canvas, colorref(ink));
                        let mut words: Vec<u16> = text.encode_utf16().collect();
                        let mut line = RECT {
                            left,
                            top,
                            right,
                            bottom,
                        };
                        DrawTextW(
                            canvas,
                            &mut words,
                            &mut line,
                            DT_LEFT | DT_VCENTER | DT_SINGLELINE | DT_NOPREFIX | DT_END_ELLIPSIS,
                        );
                        SelectObject(canvas, old);
                        let _ = DeleteObject(face.into());
                    }
                    let _ = EndPaint(window, &sheet);
                    LRESULT(0)
                }
                WM_DESTROY => {
                    let covered = COVERED.swap(0, Ordering::SeqCst);
                    if covered != 0 {
                        let _ = RemoveWindowSubclass(hwnd(covered), Some(follow), FOLLOW);
                    }
                    let _ = COVER.compare_exchange(
                        window.0 as isize,
                        0,
                        Ordering::SeqCst,
                        Ordering::SeqCst,
                    );
                    DefWindowProcW(window, message, wparam, lparam)
                }
                _ => DefWindowProcW(window, message, wparam, lparam),
            }
        }
    }

    /**
    The page has painted: the cover goes, from whichever thread says so (it is closed on its own
    thread, by a posted WM_CLOSE). How long it was up, the first time; None once it is gone.
    */
    pub fn page_painted() -> Option<Duration> {
        let cover = COVER.swap(0, Ordering::SeqCst);
        if cover == 0 {
            return None;
        }
        // SAFETY: a plain call; a cover already gone makes it fail, which changes nothing.
        let _ = unsafe { PostMessageW(Some(hwnd(cover)), WM_CLOSE, WPARAM(0), LPARAM(0)) };
        SHOWN
            .lock()
            .unwrap_or_else(|held| held.into_inner())
            .map(|(at, _)| at.elapsed())
    }

    /**
    The page loaded: if it has not said it painted within `after`, the cover goes anyway, so a page
    that never sends a heartbeat is never hidden behind it.
    */
    pub fn uncover_unless_painted(after: Duration) {
        if COVER.load(Ordering::SeqCst) == 0 {
            return;
        }
        let _ = std::thread::Builder::new()
            .name("openbot-first-paint".into())
            .spawn(move || {
                std::thread::sleep(after);
                if let Some(up) = page_painted() {
                    log::warn!(
                        "[window] the page loaded but never said it painted; uncovered it after {:.1}s",
                        up.as_secs_f64()
                    );
                }
            });
    }

    /// How long after this process started the window first showed, with the cover on it.
    pub fn shown_after_start() -> Option<Duration> {
        SHOWN
            .lock()
            .unwrap_or_else(|held| held.into_inner())
            .and_then(|(_, age)| age)
    }

    /// How long ago Windows created this process.
    fn process_age() -> Option<Duration> {
        let ticks =
            |time: FILETIME| (u64::from(time.dwHighDateTime) << 32) | u64::from(time.dwLowDateTime);
        let mut created = FILETIME::default();
        let mut exited = FILETIME::default();
        let mut kernel = FILETIME::default();
        let mut user = FILETIME::default();
        // SAFETY: plain calls on this process's own pseudo-handle.
        unsafe {
            GetProcessTimes(
                GetCurrentProcess(),
                &mut created,
                &mut exited,
                &mut kernel,
                &mut user,
            )
            .ok()?;
            let now = ticks(GetSystemTimeAsFileTime());
            // FILETIME counts 100 ns.
            Some(Duration::from_nanos(now.checked_sub(ticks(created))? * 100))
        }
    }

    #[cfg(test)]
    mod tests {
        use super::*;
        use windows::Win32::UI::WindowsAndMessaging::{
            DestroyWindow, DispatchMessageW, GetWindow, GetWindowRect, IsWindowVisible,
            PeekMessageW, ShowWindow, TranslateMessage, GW_CHILD, MSG, PM_REMOVE, SW_SHOW,
            WS_OVERLAPPEDWINDOW,
        };

        /// What the thread's message loop does while `build()` waits for WebView2.
        fn pump(for_: Duration) {
            let until = Instant::now() + for_;
            while Instant::now() < until {
                let mut message = MSG::default();
                // SAFETY: plain calls with a message this thread owns.
                unsafe {
                    while PeekMessageW(&mut message, None, 0, 0, PM_REMOVE).as_bool() {
                        let _ = TranslateMessage(&message);
                        DispatchMessageW(&message);
                    }
                }
                std::thread::sleep(Duration::from_millis(10));
            }
        }

        unsafe extern "system" fn plain(
            window: HWND,
            message: u32,
            wparam: WPARAM,
            lparam: LPARAM,
        ) -> LRESULT {
            // SAFETY: Windows's own handling of a window's message.
            unsafe { DefWindowProcW(window, message, wparam, lparam) }
        }

        /// A window as tao builds the main one: top-level, created hidden, then shown.
        fn main_window() -> HWND {
            // SAFETY: plain calls.
            unsafe {
                let instance: HINSTANCE = GetModuleHandleW(PCWSTR::null()).map(Into::into).unwrap();
                let class = WNDCLASSEXW {
                    cbSize: std::mem::size_of::<WNDCLASSEXW>() as u32,
                    lpfnWndProc: Some(plain),
                    hInstance: instance,
                    lpszClassName: w!("OpenBotFirstPaintTest"),
                    ..Default::default()
                };
                RegisterClassExW(&class);
                let window = CreateWindowExW(
                    Default::default(),
                    w!("OpenBotFirstPaintTest"),
                    w!("OpenBot"),
                    WS_OVERLAPPEDWINDOW,
                    100,
                    100,
                    800,
                    600,
                    None,
                    None,
                    Some(instance),
                    None,
                )
                .unwrap();
                let _ = ShowWindow(window, SW_SHOW);
                window
            }
        }

        /// A child standing in for the webview's own window: a new child goes under its siblings,
        /// and wry then puts its container on top of them (`SetWindowPos` with `HWND_TOP`).
        fn webview_in(window: HWND) -> HWND {
            // SAFETY: plain calls.
            unsafe {
                let instance: HINSTANCE = GetModuleHandleW(PCWSTR::null()).map(Into::into).unwrap();
                let webview = CreateWindowExW(
                    Default::default(),
                    w!("Static"),
                    w!("webview"),
                    WS_CHILD | WS_VISIBLE,
                    0,
                    0,
                    780,
                    560,
                    Some(window),
                    None,
                    Some(instance),
                    None,
                )
                .unwrap();
                let _ = SetWindowPos(
                    webview,
                    Some(HWND_TOP),
                    0,
                    0,
                    0,
                    0,
                    SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE,
                );
                webview
            }
        }

        fn rect(window: HWND) -> RECT {
            let mut area = RECT::default();
            // SAFETY: a plain call.
            let _ = unsafe { GetWindowRect(window, &mut area) };
            area
        }

        /**
        Box H: the window stayed blank white for a minute until WebView2 painted the setup page.
        The window shows covered, the cover goes over the webview's own window, takes the
        window's size when it changes, and goes once the page says it painted, never to return.
        */
        #[test]
        fn the_window_says_getting_openbot_ready_from_its_first_show_until_the_page_paints() {
            let watching = watch(super::super::LIGHT);
            let window = main_window();
            // The webview's environment being made: the thread's messages are handed on.
            pump(Duration::from_millis(300));
            let cover = hwnd(COVER.load(Ordering::SeqCst));
            assert!(
                !cover.is_invalid(),
                "nothing covered the window as it showed"
            );
            // SAFETY: plain calls on windows this test made.
            unsafe {
                assert!(IsWindowVisible(cover).as_bool());
                assert_eq!(GetAncestor(cover, GA_ROOT), window);
            }
            // The webview's own window put on top of it meanwhile; once `build()` returns the cover
            // is put back on top.
            let webview = webview_in(window);
            // SAFETY: plain calls on windows this test made.
            unsafe {
                assert_eq!(GetWindow(window, GW_CHILD).ok(), Some(webview));
            }
            cover_now(window.0 as isize);
            drop(watching);
            // SAFETY: plain calls on windows this test made.
            unsafe {
                assert_eq!(
                    GetWindow(window, GW_CHILD).ok(),
                    Some(cover),
                    "the webview is on top"
                );
                let mut area = RECT::default();
                let _ = GetClientRect(window, &mut area);
                let cover_area = rect(cover);
                assert_eq!(
                    (
                        cover_area.right - cover_area.left,
                        cover_area.bottom - cover_area.top
                    ),
                    (area.right - area.left, area.bottom - area.top),
                    "the cover doesn't fill the window"
                );
                // The person makes the window bigger.
                let _ = SetWindowPos(window, None, 0, 0, 1100, 900, SWP_NOMOVE | SWP_NOACTIVATE);
                pump(Duration::from_millis(100));
                let _ = GetClientRect(window, &mut area);
                let cover_area = rect(cover);
                assert_eq!(
                    (
                        cover_area.right - cover_area.left,
                        cover_area.bottom - cover_area.top
                    ),
                    (area.right - area.left, area.bottom - area.top),
                    "the cover didn't follow the window's size"
                );
            }
            assert!(shown_after_start().is_some());
            // The setup page's first heartbeat.
            assert!(page_painted().is_some());
            pump(Duration::from_millis(200));
            // SAFETY: plain calls on windows this test made.
            unsafe {
                assert!(
                    !IsWindow(Some(cover)).as_bool(),
                    "the cover stayed after the page painted"
                );
                assert_eq!(GetWindow(window, GW_CHILD).ok(), Some(webview));
            }
            assert_eq!(page_painted(), None);
            // Never again in this launch, for any window this thread shows.
            cover_now(window.0 as isize);
            assert_eq!(COVER.load(Ordering::SeqCst), 0);
            // SAFETY: a window this test made.
            let _ = unsafe { DestroyWindow(window) };
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// `name`'s value in `mode` (`light` or `dark`) in `tokens/src/scheme.ts`.
    fn scheme_value(mode: &str, name: &str) -> String {
        let scheme = include_str!("../../../tokens/src/scheme.ts");
        let start = scheme
            .find(&format!("const {mode}: Palette = {{"))
            .unwrap_or_else(|| panic!("scheme.ts has no {mode} palette"));
        let block = &scheme[start..];
        let block = &block[..block.find("\n};").unwrap()];
        let key = if name.contains('-') {
            format!("\n  \"{name}\": \"")
        } else {
            format!("\n  {name}: \"")
        };
        let at = block
            .find(&key)
            .unwrap_or_else(|| panic!("scheme.ts has no {mode} {name}"))
            + key.len();
        block[at..][..block[at..].find('"').unwrap()].to_string()
    }

    /// The cover is drawn as the setup page draws its first card: its colours, its words, and its
    /// card where the page puts it, as `desktop/src/styles.css` has them.
    #[test]
    fn the_cover_is_the_setup_pages_own_card_in_its_own_colours_and_words() {
        let styles = include_str!("../../src/styles.css");
        // The five colours the palette mirrors are the scheme's, light and dark, as styles.css
        // declares them. The palette's sRGB values are held to the scheme by tokens' own test.
        for mode in ["light", "dark"] {
            for name in [
                "sidebar",
                "card",
                "border",
                "foreground",
                "muted-foreground",
            ] {
                let token = format!("--{name}: {};", scheme_value(mode, name));
                assert!(
                    styles.contains(&token),
                    "styles.css no longer has {mode} {token}"
                );
            }
        }
        let own = include_str!("first_paint.rs");
        for mode in ["light", "dark"] {
            assert!(own.contains(&format!(
                "// tokens/src/scheme.ts, {mode}: ground=sidebar card=card border=border ink=foreground soft=muted-foreground (bun run tokens:generate)"
            )));
        }
        for token in [
            "--surface-main: var(--sidebar);",
            // The sidebar, the inset page and its lines.
            "--rail-width: 320px;",
            "@media (max-width: 860px) {",
            "--rail-width: 248px;",
            "margin: 10px 10px 10px 0;",
            "--sheet-pad: 48px;",
            "--sheet-pad: 32px;",
            "--sheet-ground: var(--card);",
            "--measure: 36rem;",
            "calc((100% - 12px - var(--measure)) / 2)",
            "padding: calc(var(--head-top) - 11px) var(--page-inline) var(--sheet-pad);",
            "--head-top: calc(var(--rail-top) + 32px + var(--lockup-gap));",
            "--rail-top: 24px;",
            "--lockup-gap: 20px;",
            "@media (max-height: 640px) {",
            "--rail-top: 20px;",
            "--lockup-gap: 12px;",
            "--radius: 0.625rem;",
            "border-radius: calc(var(--radius) * 1.4);",
            "--text-2xl: 1.40625rem; /* 22.5px */",
            "--text-base: 0.9375rem; /* 15px */",
        ] {
            assert!(styles.contains(token), "styles.css no longer has {token}");
        }
        // The ground the window is built on is the one the title bar already takes: main.rs reads
        // it from this palette rather than keeping a copy of its own.
        assert_eq!(palette(false), LIGHT);
        assert_eq!(palette(true), DARK);
        let main = include_str!("main.rs");
        assert!(main.contains(
            "const SETUP_BACKGROUND: tauri::window::Color = ground_color(first_paint::LIGHT);"
        ));
        assert!(main.contains(
            "const SETUP_BACKGROUND_DARK: tauri::window::Color = ground_color(first_paint::DARK);"
        ));
        // The words the setup page uses while OpenBot gets ready.
        assert!(include_str!("../../src/App.tsx")
            .contains(&format!("<h1 className=\"rail-title\">{HEADING}</h1>")));
        assert_eq!(LINE, "This can take a minute.");
        // Box H's window, 1000 by 838 at 100%: the page beside the 320px sidebar, 10px in from
        // the other edges; its heading 76px down, on the sidebar title's line, and 49px in (its
        // 48px padding and 1px edge), since the column is wider than what the page has.
        let at = sheet(1000, 838, 1.0);
        assert_eq!(at.card, [320, 10, 990, 828]);
        assert_eq!(at.heading[..2], [369, 76]);
        assert_eq!(at.heading[2], 990 - 49);
        assert_eq!((at.heading_px, at.line_px, at.radius), (23, 15, 14));
        // A wide window: the 36rem column centred in the page.
        let wide = sheet(1600, 1000, 1.0);
        assert_eq!(wide.heading[0], 320 + 1 + (1280 - 12 - 576) / 2);
        assert_eq!(wide.heading[2] - wide.heading[0], 576);
        // At 150% the same page in physical pixels.
        assert_eq!(sheet(1500, 1257, 1.5).card[..3], [480, 15, 1485]);
        // The window's least size: the narrow sidebar and padding, and the short window's line.
        let least = sheet(720, 560, 1.0);
        assert_eq!(least.card[..3], [248, 10, 710]);
        assert_eq!(least.heading[..2], [281, 64]);
    }

    /// A fresh Mac in Dark Mode opened setup on the light ground: before OpenBot's page has said
    /// light or dark, the window follows the system's, and every dark appearance AppKit has reads
    /// as dark.
    #[cfg(target_os = "macos")]
    #[test]
    fn a_dark_mac_builds_the_window_on_the_dark_ground() {
        use objc2_app_kit::{
            NSAppearance, NSAppearanceNameAqua, NSAppearanceNameDarkAqua,
            NSAppearanceNameVibrantDark, NSAppearanceNameVibrantLight,
        };
        let dark = |name: &objc2_app_kit::NSAppearanceName| {
            dark_appearance(&NSAppearance::appearanceNamed(name).expect("AppKit has it"))
        };
        // SAFETY: AppKit's own appearance names, constants for the life of the process.
        let (aqua, dark_aqua, vibrant_light, vibrant_dark) = unsafe {
            (
                NSAppearanceNameAqua,
                NSAppearanceNameDarkAqua,
                NSAppearanceNameVibrantLight,
                NSAppearanceNameVibrantDark,
            )
        };
        assert!(dark(dark_aqua));
        assert!(dark(vibrant_dark));
        assert!(!dark(aqua));
        assert!(!dark(vibrant_light));
    }
}
