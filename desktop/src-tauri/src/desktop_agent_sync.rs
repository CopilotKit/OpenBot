/*!
Claude Code, Codex and Cursor kept in step with the OpenBot this app shows, on a schedule. The work
is in `openbot_desktop_lib::agent_sync`; this is the wiring:

- `view`: what Settings' Coding agents screen shows: which tools are on this computer (only
  whether their folder is there), which the person turned on and what each brings, and how the last
  sync went.
- `ask`: the person's yes, in a native dialog the page can't draw, answer or put away. It names the
  server and what goes there, and counts for that server only (`agent_sync::server_of`). Nothing of
  a source is read or sent without it, checked before every request. Closing the dialog is a no. A
  no is kept, and the page is refused from then on; only `chose`, the app's own menu, asks again.
- `set`: a source turned on or off, or what it brings, as the page asks. On asks the person first,
  when there is no yes for this server yet; then it syncs at once, and every hour. Off asks nothing.
- `sync_now`: Sync now, for one source or every one that is on.
- `start`: the schedule, on a thread of its own: it wakes every five minutes, or when Settings asks,
  and syncs each source that is on and due. It sends to the OpenBot the window shows: the one on
  this computer, with the install's token, or the one the app is connected to, as the person signed
  in there and in the organization they work in. While neither is there it waits for the next turn.
*/

use crate::{desktop_connected, desktop_move};
use openbot_desktop_lib::agent_sync::{self, upload, Choice, Homes, Saved, Source};
use serde::Serialize;
use std::collections::BTreeSet;
use std::sync::{Condvar, Mutex};
use std::time::{Duration, SystemTime};
use tauri::Manager;
use tauri_plugin_dialog::MessageDialogResult;
#[cfg(not(test))]
use tauri_plugin_dialog::{DialogExt, MessageDialogButtons, MessageDialogKind};

/// The menu's item that asks the person, and the one that stops every sync.
pub const SYNC_MENU_ID: &str = "sync-coding-agents";
pub const STOP_MENU_ID: &str = "stop-coding-agents";

const SEND: &str = "Send";
#[cfg(not(test))]
const DONT_SEND: &str = "Don't Send";

/// What the page is told once the person said no.
const DECLINED: &str =
    "You chose not to send anything to this OpenBot. To change that, choose Sync \
                        Coding Agents… in the app's menu.";

/// How often the schedule looks for a source that is due.
const TURN: Duration = Duration::from_secs(5 * 60);

#[derive(Default)]
pub struct State {
    /// `agent-sync.json` is read and written under this, one change at a time.
    file: Mutex<()>,
    /// The sources syncing now, for the screen.
    syncing: Mutex<BTreeSet<Source>>,
    /// Set by Settings to wake the schedule before its next turn.
    woken: Mutex<bool>,
    wake: Condvar,
    /// Held while the dialog is up: one at a time.
    asking: Mutex<()>,
    /// The servers said no to since launch, kept here too in case the file can't be.
    declined: Mutex<BTreeSet<String>>,
    /// How a test answers the dialog, in place of showing it (`show`).
    #[cfg(test)]
    answer_for_test: Mutex<Option<AnswerDialog>>,
}

#[cfg(test)]
type AnswerDialog = Box<dyn FnMut(&str, &str) -> MessageDialogResult + Send>;

/// One source, as the screen shows it.
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SourceView {
    pub id: &'static str,
    pub name: &'static str,
    /// The tool is on this computer.
    pub found: bool,
    pub on: bool,
    pub conversations: bool,
    pub setup: bool,
    pub syncing: bool,
    /// When the last sync finished, in milliseconds since 1970.
    pub last_synced_at: Option<u64>,
    pub last_error: Option<String>,
    pub last_conversations: Option<u64>,
    pub last_secrets_dropped: u32,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct View {
    pub sources: Vec<SourceView>,
    pub every_minutes: u64,
    pub window_days: u64,
}

fn state<R: tauri::Runtime>(app: &tauri::AppHandle<R>) -> Option<tauri::State<'_, State>> {
    app.try_state::<State>()
}

fn read<R: tauri::Runtime>(app: &tauri::AppHandle<R>) -> Saved {
    desktop_connected::config_dir(app)
        .map(|dir| Saved::read(&dir))
        .unwrap_or_default()
}

/// What `destination` names the OpenBot this app runs on this computer, which is also what its
/// yes is kept under.
const THIS_COMPUTER: &str = agent_sync::THIS_COMPUTER;

/// The server a sync would go to now, without asking it or the engine anything: the name the
/// person's yes to it is kept under.
fn server<R: tauri::Runtime>(app: &tauri::AppHandle<R>) -> Option<String> {
    if let Some(address) = desktop_connected::connected_address(app) {
        return agent_sync::server_of(&address);
    }
    #[cfg(any(
        all(target_os = "macos", target_arch = "aarch64"),
        all(target_os = "windows", target_arch = "x86_64")
    ))]
    if let Some(native) = native_server(app) {
        return native.map(|(_, key)| key);
    }
    let ports = crate::ports_for_shell(app).ok()?;
    agent_sync::this_computer(&format!("http://127.0.0.1:{}", ports.server))
}

/// The name the person's yes is kept under for requests to `address`, the OpenBot on this
/// computer: in native Self-Contained, its installation's own (`native_server`), only when
/// `address` is where the native server this app started answers now; otherwise this computer's
/// (`agent_sync::this_computer`).
fn this_computers<R: tauri::Runtime>(app: &tauri::AppHandle<R>, address: &str) -> Option<String> {
    #[cfg(any(
        all(target_os = "macos", target_arch = "aarch64"),
        all(target_os = "windows", target_arch = "x86_64")
    ))]
    if let Some(native) = native_server(app) {
        let (ours, key) = native?;
        return (agent_sync::server_of(address)? == ours).then_some(key);
    }
    #[cfg(not(any(
        all(target_os = "macos", target_arch = "aarch64"),
        all(target_os = "windows", target_arch = "x86_64")
    )))]
    let _ = app;
    agent_sync::this_computer(address)
}

/// The native installation's identity, by its name in that installation's credential store.
#[cfg(any(
    all(target_os = "macos", target_arch = "aarch64"),
    all(target_os = "windows", target_arch = "x86_64")
))]
const IDENTITY: &str = "AGENT_SYNC_INSTALLATION_ID";

/**
The native installation at `root`'s own identity: 32 random bytes the app made, kept in that
installation's credential store (`vault`). Made now when there is none there, or what is there is
not one, so a new installation, or one made again by a reset, gets a new one, and the person is
asked again. `None` when the store can't be read or written: then nothing is sent.
*/
#[cfg(any(
    all(target_os = "macos", target_arch = "aarch64"),
    all(target_os = "windows", target_arch = "x86_64")
))]
fn installation_identity(root: &std::path::Path) -> Option<String> {
    use openbot_desktop_lib::vault;
    let made_here = |id: &str| {
        id.len() == 64
            && id
                .bytes()
                .all(|byte| byte.is_ascii_digit() || (b'a'..=b'f').contains(&byte))
    };
    // From the store, never the process's cache, which still holds the identity of an installation
    // a reset in this session replaced.
    match vault::recall_from_the_store(root, IDENTITY) {
        Ok(Some(id)) if made_here(&id) => return Some(id),
        Ok(_) => {}
        Err(problem) => {
            log::warn!(
                "[agent-sync] couldn't read this installation's identity: {}",
                problem.said
            );
            return None;
        }
    }
    let bytes: [u8; 32] = rand::random();
    let id: String = bytes.iter().map(|byte| format!("{byte:02x}")).collect();
    match vault::remember(root, IDENTITY, &id) {
        Ok(()) => Some(id),
        Err(problem) => {
            log::warn!(
                "[agent-sync] couldn't keep this installation's identity: {}",
                problem.said
            );
            None
        }
    }
}

/**
Native Self-Contained: `None` when the OpenBot on this computer is not native. Otherwise the native
OpenBot server this app started in this session, while it runs: where it answers
(`agent_sync::server_of` of its address), and the name a yes to it is kept under, `THIS_COMPUTER`
then its installation's own identity (`installation_identity`). Never its address, which is a new
port at every Start and Restart, and never anything the server says about itself. `Some(None)` while
it doesn't run, or its installation has no identity: nothing is sent then.
*/
#[cfg(any(
    all(target_os = "macos", target_arch = "aarch64"),
    all(target_os = "windows", target_arch = "x86_64")
))]
fn native_server<R: tauri::Runtime>(app: &tauri::AppHandle<R>) -> Option<Option<(String, String)>> {
    let shell = app.try_state::<crate::Shell>()?;
    let local = shell.local();
    let crate::local_openbot::LocalOpenBot::Native { root } = &local else {
        return None;
    };
    let running = || {
        let api = local.server_api(&shell).ok()?;
        let origin = agent_sync::server_of(&api.url)?;
        let id = installation_identity(root)?;
        Some((origin, format!("{THIS_COMPUTER}:{id}")))
    };
    Some(running())
}

/// The dialog's words for `server`.
fn question(server: &str) -> (String, String) {
    let server = if server.starts_with(THIS_COMPUTER) {
        "OpenBot on this computer"
    } else {
        server
    };
    (
        format!("Send your coding agent history to {server}?"),
        format!(
            "{server} would get, from this computer:\n\n\
             • your conversations of the last {} days from Claude Code, Codex and Cursor\n\
             • their instructions, memory, skills and app settings\n\n\
             The app sends them now, and what is new every hour, until you turn it off. Keys or \
             passwords shown in those conversations go along.\n\n\
             Choose Send only if you trust this server with them.",
            agent_sync::WINDOW.as_secs() / 86_400
        ),
    )
}

/// Only Send is a yes. Closed, the dialog answers Cancel, or on Linux its last button's label.
fn said_yes(result: &MessageDialogResult) -> bool {
    matches!(result, MessageDialogResult::Custom(label) if label == SEND)
}

/// Put the dialog on the screen and wait for its answer. Never on the main thread.
#[cfg(not(test))]
fn show<R: tauri::Runtime>(
    app: &tauri::AppHandle<R>,
    title: &str,
    message: &str,
) -> Result<MessageDialogResult, String> {
    let window = app
        .get_webview_window("main")
        .ok_or("OpenBot has no window to ask you in.")?;
    window.show().map_err(|error| error.to_string())?;
    crate::focus(&window, "it asks before sending coding agent history");
    // The first button is the default everywhere, and closing never answers with the second.
    Ok(app
        .dialog()
        .message(message)
        .title(title)
        .kind(MessageDialogKind::Warning)
        .buttons(MessageDialogButtons::YesNoCancelCustom(
            DONT_SEND.into(),
            SEND.into(),
            "Cancel".into(),
        ))
        .parent(&window)
        .blocking_show_with_result())
}

#[cfg(test)]
fn show<R: tauri::Runtime>(
    app: &tauri::AppHandle<R>,
    title: &str,
    message: &str,
) -> Result<MessageDialogResult, String> {
    let state = state(app).ok_or("no state")?;
    let mut answer = state.answer_for_test.lock().unwrap();
    let answer = answer.as_mut().ok_or("the test answers no dialog")?;
    Ok(answer(title, message))
}

#[cfg(test)]
pub(crate) fn answer_for_test<R: tauri::Runtime>(
    app: &tauri::AppHandle<R>,
    answer: impl FnMut(&str, &str) -> MessageDialogResult + Send + 'static,
) {
    *state(app).unwrap().answer_for_test.lock().unwrap() = Some(Box::new(answer));
}

/// Ask the person whether `server` may be sent their coding agents' history, and keep the answer.
/// Once they said no, only the menu (`from_menu`) asks again. An error is a sentence for the page.
fn ask<R: tauri::Runtime>(
    app: &tauri::AppHandle<R>,
    server: &str,
    from_menu: bool,
) -> Result<(), String> {
    let state = state(app).ok_or("OpenBot couldn't ask you.")?;
    let dir = desktop_connected::config_dir(app).ok_or("OpenBot couldn't save this setting.")?;
    let Ok(_asking) = state.asking.try_lock() else {
        return Err("OpenBot is already asking you in the app.".into());
    };
    let declined = state.declined.lock().unwrap().contains(server)
        || Saved::read(&dir).declined.contains(server);
    if declined && !from_menu {
        return Err(DECLINED.into());
    }
    let (title, message) = question(server);
    let yes = said_yes(&show(app, &title, &message)?);
    log::info!(
        "[agent-sync] the person said {} to {server}",
        if yes { "yes" } else { "no" }
    );
    {
        let mut declined = state.declined.lock().unwrap();
        if yes {
            declined.remove(server);
        } else {
            declined.insert(server.to_owned());
        }
    }
    {
        let _file = state.file.lock().unwrap();
        let mut saved = Saved::read(&dir);
        if yes {
            saved.allow(server);
            for kept in saved.sources.values_mut() {
                kept.last_synced_at = None;
            }
        } else {
            saved.decline(server);
        }
        saved.write(&dir)?;
    }
    crate::refresh_menus(app);
    if yes {
        Ok(())
    } else {
        Err(DECLINED.into())
    }
}

/// The menus' item: Stop while a source is on for a server the person said yes to, else Sync.
pub fn menu_entry<R: tauri::Runtime>(app: &tauri::AppHandle<R>) -> (&'static str, &'static str) {
    let saved = read(app);
    let syncs = saved.allowed.keys().any(|server| {
        Source::ALL
            .into_iter()
            .any(|source| saved.may_send(source, server))
    });
    if syncs {
        (STOP_MENU_ID, "Stop Syncing Coding Agents")
    } else {
        (SYNC_MENU_ID, "Sync Coding Agents…")
    }
}

/// `menu_entry`'s item chosen. Stop turns every source off and asks nothing. Sync asks, whatever
/// was answered before; a yes turns on the coding agents found here when none is on.
pub fn chose<R: tauri::Runtime>(app: &tauri::AppHandle<R>, item: &str) {
    let app = app.clone();
    let stop = item == STOP_MENU_ID;
    // Off the main thread, which the dialog needs.
    std::thread::spawn(move || {
        let done = if stop {
            stop_all(&app)
        } else {
            sync_from_menu(&app)
        };
        if let Err(said) = done {
            log::info!("[agent-sync] from the menu: {said}");
        }
    });
}

fn stop_all<R: tauri::Runtime>(app: &tauri::AppHandle<R>) -> Result<(), String> {
    change(app, |saved| {
        for source in Source::ALL {
            saved.turn_off(source);
        }
    })?;
    log::info!("[agent-sync] every source off");
    crate::refresh_menus(app);
    Ok(())
}

fn sync_from_menu<R: tauri::Runtime>(app: &tauri::AppHandle<R>) -> Result<(), String> {
    let server = server(app).ok_or("no OpenBot to sync with")?;
    ask(app, &server, true)?;
    let homes = Homes::of_this_computer().ok_or("no home folder")?;
    change(app, |saved| {
        if !Source::ALL.into_iter().any(|source| kept_on(saved, source)) {
            for source in Source::ALL {
                saved.source(source).on = agent_sync::found(source, &homes);
            }
        }
    })?;
    crate::refresh_menus(app);
    wake(app);
    Ok(())
}

/// One change to what is kept.
fn change<R: tauri::Runtime>(
    app: &tauri::AppHandle<R>,
    make: impl FnOnce(&mut Saved),
) -> Result<(), String> {
    let dir = desktop_connected::config_dir(app).ok_or("OpenBot couldn't save this setting.")?;
    let state = state(app).ok_or("OpenBot couldn't save this setting.")?;
    let _file = state.file.lock().unwrap();
    let mut saved = Saved::read(&dir);
    make(&mut saved);
    saved.write(&dir)
}

pub fn view<R: tauri::Runtime>(app: &tauri::AppHandle<R>) -> View {
    let saved = read(app);
    let server = server(app);
    let homes = Homes::of_this_computer();
    let syncing = state(app)
        .map(|state| state.syncing.lock().unwrap().clone())
        .unwrap_or_default();
    View {
        sources: Source::ALL
            .into_iter()
            .map(|source| {
                let kept = saved.sources.get(&source).cloned().unwrap_or_default();
                SourceView {
                    id: source.id(),
                    name: source.name(),
                    found: homes
                        .as_ref()
                        .is_some_and(|homes| agent_sync::found(source, homes)),
                    // On, and the person said yes to the server the window shows.
                    on: server
                        .as_ref()
                        .is_some_and(|server| saved.may_send(source, server)),
                    conversations: kept.choice.conversations,
                    setup: kept.choice.setup,
                    syncing: syncing.contains(&source),
                    last_synced_at: kept.last_synced_at.map(|at| at * 1000),
                    last_error: kept.last_error,
                    last_conversations: kept.last_conversations,
                    last_secrets_dropped: kept.last_secrets_dropped,
                }
            })
            .collect(),
        every_minutes: agent_sync::EVERY.as_secs() / 60,
        window_days: agent_sync::WINDOW.as_secs() / 86_400,
    }
}

/// Change a source's setting, as the page asks. Turning it on without a yes to this server, or
/// choosing more for one that is on, asks the person first (`ask`), so never call it on the main
/// thread; then it syncs at once.
pub fn set<R: tauri::Runtime>(
    app: &tauri::AppHandle<R>,
    source: &str,
    on: Option<bool>,
    conversations: Option<bool>,
    setup: Option<bool>,
) -> Result<View, String> {
    let source = Source::from_id(source).ok_or("OpenBot doesn't know that app.")?;
    let before = read(app);
    let kept = before.sources.get(&source).cloned().unwrap_or_default();
    let choice = Choice {
        conversations: conversations.unwrap_or(kept.choice.conversations),
        setup: setup.unwrap_or(kept.choice.setup),
    };
    if !choice.conversations && !choice.setup {
        return Err("Choose at least one thing to bring.".into());
    }
    let more = (choice.conversations && !kept.choice.conversations)
        || (choice.setup && !kept.choice.setup);
    let server = server(app);
    let allowed = server
        .as_ref()
        .and_then(|server| before.allowed.get(server))
        .is_some_and(|sources| sources.contains(&source));
    let asks = match on {
        Some(false) => false,
        Some(true) => !allowed || (kept.on && more),
        None => kept.on && allowed && more,
    };
    if asks {
        let server = server.ok_or("OpenBot isn't running, so there is nowhere to send to.")?;
        ask(app, &server, false)?;
    }
    let now_on = on.unwrap_or(kept.on) && (!kept.on || more);
    change(app, |saved| {
        if on == Some(false) {
            saved.turn_off(source);
        }
        let kept = saved.source(source);
        kept.on = on.unwrap_or(kept.on);
        kept.choice = choice;
        if now_on {
            // Due at once: the first sync, or what was just chosen.
            kept.last_synced_at = None;
        }
    })?;
    log::info!(
        "[agent-sync] {} {} (conversations {}, setup {})",
        source.id(),
        if kept_on(&read(app), source) {
            "on"
        } else {
            "off"
        },
        choice.conversations,
        choice.setup,
    );
    crate::refresh_menus(app);
    if now_on || asks {
        wake(app);
    }
    Ok(view(app))
}

fn kept_on(saved: &Saved, source: Source) -> bool {
    saved.sources.get(&source).is_some_and(|kept| kept.on)
}

/// Sync now: `source`, or every source that is on.
pub fn sync_now<R: tauri::Runtime>(
    app: &tauri::AppHandle<R>,
    source: Option<&str>,
) -> Result<View, String> {
    let only = match source {
        Some(id) => Some(Source::from_id(id).ok_or("OpenBot doesn't know that app.")?),
        None => None,
    };
    let dir = desktop_connected::config_dir(app).ok_or("OpenBot couldn't sync now.")?;
    {
        let state = state(app).ok_or("OpenBot couldn't sync now.")?;
        let _file = state.file.lock().unwrap();
        let mut saved = Saved::read(&dir);
        for (source, kept) in saved.sources.iter_mut() {
            if kept.on && only.is_none_or(|only| only == *source) {
                kept.last_synced_at = None;
            }
        }
        saved.write(&dir)?;
    }
    wake(app);
    Ok(view(app))
}

/// Wake the schedule for the sources that are now due. They show as syncing from this moment, so
/// the screen says so at once; the schedule's turn ends it either way.
fn wake<R: tauri::Runtime>(app: &tauri::AppHandle<R>) {
    let saved = read(app);
    let server = server(app);
    let due: Vec<Source> = saved
        .sources
        .iter()
        .filter(|(source, kept)| {
            agent_sync::due(kept, SystemTime::now())
                && server
                    .as_ref()
                    .is_some_and(|server| saved.may_send(**source, server))
        })
        .map(|(source, _)| *source)
        .collect();
    if let Some(state) = state(app) {
        state.syncing.lock().unwrap().extend(due);
        *state.woken.lock().unwrap() = true;
        state.wake.notify_all();
    }
}

/// The schedule, from launch until the app quits.
pub fn start<R: tauri::Runtime>(app: &tauri::AppHandle<R>) {
    app.manage(State::default());
    let app = app.clone();
    let spawned = std::thread::Builder::new()
        .name("agent-sync".into())
        .spawn(move || loop {
            run_due(&app);
            let Some(state) = state(&app) else {
                return;
            };
            // Whatever was asked for and couldn't run this turn (OpenBot not running, signed out)
            // isn't syncing; it stays due for the next.
            state.syncing.lock().unwrap().clear();
            let woken = state.woken.lock().unwrap();
            let (mut woken, _) = state
                .wake
                .wait_timeout_while(woken, TURN, |woken| !*woken)
                .unwrap();
            *woken = false;
        });
    if let Err(error) = spawned {
        log::warn!("[agent-sync] the schedule couldn't start: {error}");
    }
}

/// Where a sync goes now: the OpenBot the window shows, and a name for it that changes when it
/// does (its address and organization).
fn destination<R: tauri::Runtime>(
    app: &tauri::AppHandle<R>,
) -> Result<Option<(openbot_desktop_lib::move_to_cloud::Api, String)>, String> {
    use openbot_desktop_lib::move_to_cloud::{their_own_organization, Api};
    if let Some((address, signed_in)) = desktop_connected::signed_in_now(app) {
        let organization = desktop_connected::chosen(app).organization_id;
        let credentials = signed_in.credentials();
        let api = match &organization {
            Some(organization) => Api::at(&address, credentials, organization),
            None => Api::open(&address, credentials, their_own_organization),
        }?;
        let name = format!("{address}#{}", api.organization());
        return Ok(Some((api, name)));
    }
    if desktop_connected::connected_address(app).is_some() {
        // Connected, and signed out there: nothing to send as.
        return Ok(None);
    }
    match desktop_move::local_api(app) {
        Ok(api) => Ok(Some((api, THIS_COMPUTER.to_owned()))),
        // Not running: the next turn tries again.
        Err(_) => Ok(None),
    }
}

/// Ask about a server a source is on for and the person hasn't answered for: another OpenBot than
/// before, or a sync turned on before the app asked. Once, while they have the window in front of
/// them.
fn ask_about_a_new_server<R: tauri::Runtime>(app: &tauri::AppHandle<R>, homes: &Homes) {
    let Some(server) = server(app) else {
        return;
    };
    let saved = read(app);
    let waiting = Source::ALL.into_iter().any(|source| {
        kept_on(&saved, source)
            && !saved.may_send(source, &server)
            && agent_sync::found(source, homes)
    });
    if !waiting || saved.declined.contains(&server) {
        return;
    }
    let seen = app
        .get_webview_window("main")
        .is_some_and(|window| window.is_visible().unwrap_or(false));
    let there =
        desktop_connected::connected_address(app).is_some() || desktop_move::local_api(app).is_ok();
    if seen && there {
        let _ = ask(app, &server, false);
    }
}

/// Sync every source that is on, due and allowed, one after the other.
pub(crate) fn run_due<R: tauri::Runtime>(app: &tauri::AppHandle<R>) {
    let Some(dir) = desktop_connected::config_dir(app) else {
        return;
    };
    let Some(homes) = Homes::of_this_computer() else {
        return;
    };
    ask_about_a_new_server(app, &homes);
    let Some(server) = server(app) else {
        return;
    };
    let now = SystemTime::now();
    let due: Vec<Source> = {
        let Some(state) = state(app) else {
            return;
        };
        let _file = state.file.lock().unwrap();
        let saved = Saved::read(&dir);
        saved
            .sources
            .iter()
            .filter(|(source, kept)| {
                agent_sync::due(kept, now)
                    && saved.may_send(**source, &server)
                    && agent_sync::found(**source, &homes)
            })
            .map(|(source, _)| *source)
            .collect()
    };
    if due.is_empty() {
        return;
    }
    let (api, name) = match destination(app) {
        Ok(Some(found)) => found,
        Ok(None) => return,
        Err(detail) => {
            log::warn!("[agent-sync] couldn't open OpenBot's API: {detail}");
            return;
        }
    };
    // Where the requests really go, whatever the window shows by now.
    let server = if name == THIS_COMPUTER {
        this_computers(app, api.address())
    } else {
        agent_sync::server_of(api.address())
    };
    let Some(server) = server else {
        return;
    };
    for source in due {
        let Some(state) = state(app) else {
            return;
        };
        let mut kept = {
            let _file = state.file.lock().unwrap();
            Saved::read(&dir)
                .sources
                .get(&source)
                .cloned()
                .unwrap_or_default()
        };
        let started = kept.choice;
        let allowed = || {
            let saved = Saved::read(&dir);
            saved.may_send(source, &server)
                && saved.sources.get(&source).is_some_and(|kept| {
                    (kept.choice.conversations || !started.conversations)
                        && (kept.choice.setup || !started.setup)
                })
        };
        if !allowed() {
            continue;
        }
        state.syncing.lock().unwrap().insert(source);
        let mut importer = upload::ImportApi::new(&api, &allowed);
        let outcome = agent_sync::sync(
            source,
            &homes,
            &mut kept,
            &name,
            &mut importer,
            &allowed,
            now,
        );
        state.syncing.lock().unwrap().remove(&source);
        let _file = state.file.lock().unwrap();
        let mut saved = Saved::read(&dir);
        let latest = saved.source(source);
        // What the person changed meanwhile stands; what the sync did is added to it.
        latest.sent = kept.sent;
        latest.destination = kept.destination;
        match outcome {
            Ok(synced) => {
                log::info!(
                    "[agent-sync] {}: {} files in {} uploads",
                    source.id(),
                    synced.files,
                    synced.uploads
                );
                latest.last_synced_at = Some(agent_sync::seconds(SystemTime::now()));
                latest.last_error = None;
                if synced.uploads > 0 {
                    latest.last_conversations = synced.conversations;
                }
                latest.last_secrets_dropped = synced.secrets_dropped;
            }
            Err(_) if !allowed() => {
                log::info!("[agent-sync] {} stopped: turned off", source.id());
            }
            Err(said) => {
                log::warn!("[agent-sync] {} didn't sync: {said}", source.id());
                // Tried: the next try is at the next hour, and what wasn't sent goes then.
                latest.last_synced_at = Some(agent_sync::seconds(SystemTime::now()));
                latest.last_error = Some(said);
            }
        }
        if let Err(error) = saved.write(&dir) {
            log::warn!("[agent-sync] couldn't keep what the sync did: {error}");
        }
    }
}

/// Native Self-Contained, with its OpenBot server running: agent sync sends there.
#[allow(
    clippy::mixed_attributes_style,
    reason = "the guards pass over a test module only when `#[cfg(test)]` comes right before `mod`"
)]
#[cfg(test)]
mod native_server_tests {
    #![cfg(any(
        all(target_os = "macos", target_arch = "aarch64"),
        all(target_os = "windows", target_arch = "x86_64")
    ))]

    use super::*;

    /// Not connected elsewhere, a sync goes to the native server running here, with the install's
    /// token. It is never skipped as if OpenBot weren't running.
    #[test]
    fn a_sync_goes_to_the_running_native_server() {
        let (app, server) = crate::local_openbot::testing::native_app("agent-sync-native");
        let found = destination(app.handle())
            .unwrap_or_else(|detail| panic!("agent sync couldn't open OpenBot's API: {detail}"));
        let Some((mut api, name)) = found else {
            panic!("agent sync was skipped with native OpenBot running");
        };
        assert_eq!(name, "this-computer");
        if let Err(detail) = openbot_desktop_lib::move_to_cloud::Local::estimate(&mut api) {
            panic!("the native server didn't answer: {detail}");
        }
        assert_eq!(
            server.authorized(),
            ["/api/v2/organizations/default/export-estimate"]
        );
    }

    /// The import requests a stand-in server was sent with the install's token.
    #[cfg(not(windows))]
    fn imports(server: &crate::local_openbot::testing::StandIn) -> usize {
        server
            .authorized()
            .iter()
            .filter(|path| path.contains("/assistant-imports"))
            .count()
    }

    /**
    The person's yes to the native OpenBot this app started holds when a Restart puts that server
    on a new port, with nothing asked again; the server left on the old port, which is no longer
    this app's, gets nothing. On a home folder of the test's own with one Claude Code conversation,
    through the page's own steps (`set`, `sync_now`) and the schedule's turn (`run_due`).
    */
    #[cfg(not(windows))] // Windows finds the home folder through the system, never the environment.
    #[test]
    fn a_yes_follows_this_apps_server_to_a_new_port_and_no_other_server() {
        const NAME: &str = "desktop_agent_sync::native_server_tests::\
                            a_yes_follows_this_apps_server_to_a_new_port_and_no_other_server";
        if crate::test_support::isolated_process(NAME) {
            return;
        }
        let home = a_home_with_one_conversation("agent-sync-native-home");

        let (app, before) = crate::local_openbot::testing::native_app("agent-sync-new-port");
        app.manage(State::default());
        let asked = std::sync::Arc::new(Mutex::new(0usize));
        let counted = asked.clone();
        answer_for_test(app.handle(), move |_, _| {
            *counted.lock().unwrap() += 1;
            MessageDialogResult::Custom(SEND.into())
        });
        let turned_on = set(app.handle(), "claude-code", Some(true), None, None).map(|_| ());
        run_due(app.handle());
        let sent_before = imports(&before);

        // Restart: this app's server answers on a new port now. The one on the old port keeps
        // answering, as any program that took that port would, and is not this app's.
        let (moved_to, after) = crate::local_openbot::testing::stand_in();
        app.state::<crate::Shell>()
            .native_serving_for_test
            .lock()
            .unwrap()
            .as_mut()
            .unwrap()
            .url = moved_to;
        let synced_now = sync_now(app.handle(), None).map(|_| ());
        run_due(app.handle());
        let sent_after = imports(&after);
        let old_port_later = imports(&before) - sent_before;
        let asked = *asked.lock().unwrap();
        println!(
            "NEW_PORT turned_on={turned_on:?} sent_before={sent_before} sync_now={synced_now:?} \
             sent_after={sent_after} old_port_later={old_port_later} asked={asked}"
        );
        let _ = std::fs::remove_dir_all(&home);

        assert!(turned_on.is_ok(), "the yes was refused: {turned_on:?}");
        assert!(sent_before > 0, "nothing was sent after the yes");
        assert!(
            sent_after > 0,
            "the yes was lost when the server moved to a new port"
        );
        assert_eq!(asked, 1, "asked again after a restart on a new port");
        assert_eq!(
            old_port_later, 0,
            "the server on the old port was sent the history"
        );
    }

    /**
    A reset makes the installation again, with a credential store of its own. In the same session,
    the yes to the installation before it doesn't carry over: nothing is sent until the person is
    asked again.
    */
    #[cfg(not(windows))] // Windows finds the home folder through the system, never the environment.
    #[test]
    fn a_reset_in_the_same_session_sends_nothing_until_asked_again() {
        const NAME: &str = "desktop_agent_sync::native_server_tests::\
                            a_reset_in_the_same_session_sends_nothing_until_asked_again";
        if crate::test_support::isolated_process(NAME) {
            return;
        }
        let home = a_home_with_one_conversation("agent-sync-reset-home");
        let (app, server) = crate::local_openbot::testing::native_app("agent-sync-reset");
        app.manage(State::default());
        answer_for_test(app.handle(), |_, _| {
            MessageDialogResult::Custom(SEND.into())
        });
        let turned_on = set(app.handle(), "claude-code", Some(true), None, None).map(|_| ());
        run_due(app.handle());
        let sent_before = imports(&server);

        // Reset: the installation and its credential store are made again, in this session.
        let root = app
            .state::<crate::Shell>()
            .native_serving_for_test
            .lock()
            .unwrap()
            .as_ref()
            .unwrap()
            .root
            .clone();
        let _ = std::fs::remove_dir_all(&root);
        std::fs::create_dir_all(&root).unwrap();
        let synced_now = sync_now(app.handle(), None).map(|_| ());
        run_due(app.handle());
        let sent_after_reset = imports(&server) - sent_before;
        println!(
            "RESET turned_on={turned_on:?} sent_before={sent_before} sync_now={synced_now:?} \
             sent_after_reset={sent_after_reset}"
        );
        let _ = std::fs::remove_dir_all(&home);

        assert!(turned_on.is_ok(), "the yes was refused: {turned_on:?}");
        assert!(sent_before > 0, "nothing was sent after the yes");
        assert_eq!(
            sent_after_reset, 0,
            "the installation made again was sent the history without asking"
        );
    }

    /// A home folder of the test's own, with one Claude Code conversation from now, set as this
    /// process's (the test runs in a process of its own: `isolated_process`).
    #[cfg(not(windows))]
    fn a_home_with_one_conversation(label: &str) -> std::path::PathBuf {
        let home = crate::test_support::temp_root(label);
        let project = home.join(".claude").join("projects").join("-work-shed");
        std::fs::create_dir_all(&project).unwrap();
        let now = time::OffsetDateTime::now_utc()
            .format(&time::format_description::well_known::Rfc3339)
            .unwrap();
        std::fs::write(
            project.join("11111111-aaaa.jsonl"),
            format!(
                "{}\n",
                serde_json::json!({
                    "type": "user", "uuid": "u1", "sessionId": "11111111-aaaa",
                    "timestamp": now,
                    "message": { "role": "user", "content": "a made-up conversation" },
                })
            ),
        )
        .unwrap();
        std::env::set_var("HOME", &home);
        std::env::set_var("XDG_CONFIG_HOME", home.join(".config"));
        std::env::set_var("DO_NOT_TRACK", "1");
        home
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// What the person is asked says where everything goes, what goes, how often, and that keys
    /// go along. Only Send is a yes: not a closed dialog, however the platform answers it.
    #[test]
    fn the_question_says_what_is_sent_and_only_send_is_a_yes() {
        let (title, message) = question("https://openbot.example.com:8443");
        for said in [&title, &message] {
            assert!(said.contains("https://openbot.example.com:8443"), "{said}");
        }
        for said in [
            "last 30 days",
            "Claude Code, Codex and Cursor",
            "instructions, memory, skills",
            "every hour",
            "Keys or passwords",
        ] {
            assert!(message.contains(said), "{said}: {message}");
        }
        assert!(said_yes(&MessageDialogResult::Custom("Send".into())));
        for no in [
            MessageDialogResult::Cancel,
            MessageDialogResult::No,
            MessageDialogResult::Yes,
            MessageDialogResult::Ok,
            MessageDialogResult::Custom("Cancel".into()),
            MessageDialogResult::Custom("Don't Send".into()),
        ] {
            assert!(!said_yes(&no), "{no:?}");
        }
        // The dialog itself can't be shown in a test: Send is never the default (the first
        // button), nor the last, which Linux answers with when the dialog is closed.
        let source = include_str!("desktop_agent_sync.rs");
        assert!(source.contains(
            "YesNoCancelCustom(\n            DONT_SEND.into(),\n            SEND.into(),\n"
        ));
    }
}
