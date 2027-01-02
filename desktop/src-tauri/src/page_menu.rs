/*!
The menu bar items that open one of OpenBot's pages: File → New Subthread (Command-N) and
OpenBot → Settings… (Command-,), where Claude's and ChatGPT's desktop apps have File → New Chat and
Settings… with the same keys (measured from their menus, December 2026; Apple's "Mac keyboard
shortcuts" gives Command-, as "Open settings (preferences) for the front app").

Found in dogfooding: Command-N did nothing. The page's shortcuts registry
(`app/src/lib/hotkeys/hotkeys.ts`) is the one source of these keys: the page answers Command-N and
Command-, itself, in OpenBot Desktop on every platform, and Settings lists them. These items put
the same keys in the menu bar, where a Mac app's commands are found, and answer a page that
doesn't: WebKit offers a keystroke to the page first, and only one the page leaves goes on to the
menu, so a page that answers never sees the item fire as well. A page from before the keys leaves
them, and the item opens the page as a click on a notification does (`notice::open_script`): as a
route change where the page handles it, loaded at the address where it doesn't.

Windows has no menu bar (`install_menus`); there the page's own listener is the whole of it.
*/

use crate::WindowPage;
use tauri::Manager;

/// File → New Subthread: what the new design calls a new conversation with a Bot (OpenBot 1.5), as
/// the subthread list's button and the page's keyboard shortcuts say. The id stays as it was.
pub const NEW_CONVERSATION_ID: &str = "new-conversation";
pub const NEW_CONVERSATION_LABEL: &str = "New Subthread";
pub const NEW_CONVERSATION_ACCELERATOR: &str = "CmdOrCtrl+N";

/// OpenBot → Settings…: OpenBot's own Settings page, as the page's ⌘, opens it.
pub const SETTINGS_ID: &str = "openbot-settings";
pub const SETTINGS_LABEL: &str = "Settings…";
pub const SETTINGS_ACCELERATOR: &str = "CmdOrCtrl+,";

/// The page a menu item opens, by its id. None for any other item.
pub fn page_of(id: &str) -> Option<&'static str> {
    match id {
        NEW_CONVERSATION_ID => Some("/channel/new"),
        SETTINGS_ID => Some("/settings"),
        _ => None,
    }
}

/// What choosing one of these items did.
#[derive(Debug, PartialEq, Eq)]
pub enum Opened {
    /// The window came forward and OpenBot's page was asked to open the page.
    Asked,
    /// The window shows the setup screens or another page: left as it is.
    NotOpenBot,
    /// There is no main window, or it can't say where it is.
    NoWindow,
}

/// Open `path` in the main window, when it shows OpenBot's page.
pub fn open<R: tauri::Runtime>(app: &tauri::AppHandle<R>, path: &str) -> Opened {
    let Some(window) = app.get_webview_window("main") else {
        return Opened::NoWindow;
    };
    let Ok(current) = window.url() else {
        return Opened::NoWindow;
    };
    match crate::window_page(app, &current) {
        WindowPage::OwnedApp | WindowPage::LocalApp => {
            // Closed (hidden) or behind another app's window: a new conversation shows itself, as
            // File → New Chat does in Claude's and ChatGPT's apps.
            let _ = window.unminimize();
            let _ = window.show();
            let _ = window.set_focus();
            crate::navigate_to_notice_page(&current, path, |script| window.eval(script));
            Opened::Asked
        }
        WindowPage::Setup | WindowPage::Other => {
            log::info!("[window] {path} from the menu left the window as it is: it isn't on OpenBot's page");
            Opened::NotOpenBot
        }
    }
}
