/*!
Claude Code, Codex and Cursor kept in step with the OpenBot this app shows, on a schedule. The work
is in `openbot_desktop_lib::agent_sync`; this is the wiring:

- `view`: what Settings' Coding agents screen shows: which tools are on this computer (only
  whether their folder is there), which the person turned on and what each brings, and how the last
  sync went.
- `set`: a source turned on or off, or what it brings. Turning one on is the person's yes: nothing
  of a source is read before it. It syncs at once, then every hour.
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
}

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

pub fn view<R: tauri::Runtime>(app: &tauri::AppHandle<R>) -> View {
    let saved = read(app);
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
                    on: kept.on,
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

/// Change a source's setting. Turning it on, or choosing more for it, syncs it at once.
pub fn set<R: tauri::Runtime>(
    app: &tauri::AppHandle<R>,
    source: &str,
    on: Option<bool>,
    conversations: Option<bool>,
    setup: Option<bool>,
) -> Result<View, String> {
    let source = Source::from_id(source).ok_or("OpenBot doesn't know that app.")?;
    let dir = desktop_connected::config_dir(app).ok_or("OpenBot couldn't save this setting.")?;
    let sync_now = {
        let state = state(app).ok_or("OpenBot couldn't save this setting.")?;
        let _file = state.file.lock().unwrap();
        let mut saved = Saved::read(&dir);
        let kept = saved.source(source);
        let before = (kept.on, kept.choice);
        if let Some(on) = on {
            kept.on = on;
        }
        kept.choice = Choice {
            conversations: conversations.unwrap_or(kept.choice.conversations),
            setup: setup.unwrap_or(kept.choice.setup),
        };
        if !kept.choice.conversations && !kept.choice.setup {
            return Err("Choose at least one thing to bring.".into());
        }
        let more = (kept.choice.conversations && !before.1.conversations)
            || (kept.choice.setup && !before.1.setup);
        let now_on = kept.on && (!before.0 || more);
        if now_on {
            // Due at once: the first sync, or what was just chosen.
            kept.last_synced_at = None;
        }
        if !kept.on {
            kept.last_error = None;
        }
        saved.write(&dir)?;
        log::info!(
            "[agent-sync] {} {} (conversations {}, setup {})",
            source.id(),
            if kept_on(&saved, source) { "on" } else { "off" },
            saved.sources[&source].choice.conversations,
            saved.sources[&source].choice.setup,
        );
        now_on
    };
    if sync_now {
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
    let due: Vec<Source> = read(app)
        .sources
        .iter()
        .filter(|(_, kept)| agent_sync::due(kept, SystemTime::now()))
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
        Ok(api) => Ok(Some((api, "this-computer".to_owned()))),
        // Not running: the next turn tries again.
        Err(_) => Ok(None),
    }
}

/// Sync every source that is on and due, one after the other.
fn run_due<R: tauri::Runtime>(app: &tauri::AppHandle<R>) {
    let Some(dir) = desktop_connected::config_dir(app) else {
        return;
    };
    let Some(homes) = Homes::of_this_computer() else {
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
                agent_sync::due(kept, now) && agent_sync::found(**source, &homes)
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
        if !kept.on {
            continue;
        }
        state.syncing.lock().unwrap().insert(source);
        let mut importer = upload::ImportApi::new(&api);
        let outcome = agent_sync::sync(source, &homes, &mut kept, &name, &mut importer, now);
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
}
