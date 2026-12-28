//! What the Windows uninstaller stops, and with "Delete the application data" removes, before it
//! removes OpenBot.
//!
//! Uninstalling OpenBot from Windows' Apps closed the app and left everything it runs behind:
//! OpenBot's Podman machine (`acquire::MACHINE`), OpenBot's containers in it and the backend's
//! cluster, with no app left to stop them. So the uninstaller first runs this app headless
//! (`NSIS_HOOK_PREUNINSTALL` in `windows/hooks.nsh`), as `openbot-desktop.exe --stop-for-uninstall`,
//! with `--delete-data` added when the person ticked "Delete the application data".
//!
//! It stops what Stop stops, then OpenBot's own machine, and nothing else:
//! - OpenBot's containers, with Compose (`stack::down`), on the engine the installation runs on;
//! - the backend, with the CLI's `local stop`, and only when OpenBot created it;
//! - OpenBot's machine, `openbot`, when there is one.
//!
//! Deleting the data also removes what a new installation would otherwise find and take for its own:
//! the backend OpenBot created (the CLI's `local delete`), OpenBot's machine, and OpenBot's files in
//! the installation folder with its downloads in `~\OpenBot\openbot-engine` (`remove_installation`).
//! Box I found why: with the machine gone and the folder left complete, the next install opened on
//! a Start that could never work. Otherwise the machine is left stopped, with everything in it and
//! the downloads kept, so installing OpenBot again finds it.
//!
//! The person's own machines and containers are never touched. An OpenBot that ran in a machine of
//! theirs has its containers taken down there, and their machine is left running.
//!
//! Not on an update: the installer runs the old uninstaller with `/UPDATE`, and the hook then leaves
//! everything running for the new version.

use std::ffi::OsString;
use std::path::Path;
use std::time::Duration;

use crate::engine::Address;

/// The argument the uninstaller starts the app with.
pub const COMMAND: &str = "--stop-for-uninstall";

/// Added when the person ticked "Delete the application data".
pub const DELETE_DATA: &str = "--delete-data";

/// How long the whole stop may take before the uninstaller goes on without it. The backend's stop
/// alone may take two minutes (`local_eval::Limits::for_quit`).
pub const LIMIT: Duration = Duration::from_secs(5 * 60);

/// What the uninstaller asked for.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Asked {
    pub delete_data: bool,
}

/// The uninstaller's request, from the program's arguments (the program first), or `None` for any
/// other launch. Anything after `--stop-for-uninstall` but `--delete-data` is passed over: a run the
/// uninstaller started must never open the app's window.
pub fn asked(args: &[OsString]) -> Option<Asked> {
    let mut rest = args.iter().skip(1);
    if rest.next()? != COMMAND {
        return None;
    }
    Some(Asked {
        delete_data: rest.any(|arg| arg == DELETE_DATA),
    })
}

/// What the stop does on a computer, so the order and the choices can be tested without one.
pub trait Computer {
    /// The engine the installation at `root` runs on, when it answers.
    fn engine(&mut self, root: &Path) -> Option<Address>;
    /// OpenBot's containers at `root`, taken down with Compose.
    fn compose_down(&mut self, engine: &Address, root: &Path) -> Result<(), String>;
    /// The backend, stopped with the CLI, when OpenBot created it.
    fn stop_backend(&mut self, engine: &Address, root: &Path) -> Result<(), String>;
    /// The backend deleted with the CLI, when OpenBot created it.
    fn delete_backend(&mut self, engine: &Address, root: &Path) -> Result<(), String>;
    /// The volumes the installation at `root` provably owns (`stack::leftover_volumes`), with the
    /// stopped containers still holding them, removed. Never a volume of anything else.
    fn remove_volumes(&mut self, engine: &Address, root: &Path) -> Result<(), String>;
    /// The images OpenBot pulled for the installation at `root` and its earlier releases, removed
    /// one reference at a time and never forced. Never an image of anything else.
    fn remove_images(&mut self, engine: &Address, root: &Path) -> Result<(), String>;
    /// The Podman machine `name`: `None` when there is none (or no Podman), else whether it runs.
    fn machine(&mut self, name: &str) -> Result<Option<bool>, String>;
    fn stop_machine(&mut self, name: &str) -> Result<(), String>;
    fn remove_machine(&mut self, name: &str) -> Result<(), String>;
    /// Every container in the machine `name` stopped, taking its port rules with it.
    fn stop_containers(&mut self, name: &str) -> Result<(), String>;
    /// Every one of OpenBot's port rules in the machine `name` removed, when its containers wouldn't stop.
    fn clear_port_rules(&mut self, name: &str) -> Result<(), String>;
    /// OpenBot's files in the installation folder `root`, and its downloads
    /// (`remove_installation`). With `keep_engine`, its `engine` folder and the downloads stay:
    /// WSL may still have the machine whose disk is there.
    fn remove_installation(&mut self, root: &Path, keep_engine: bool) -> Result<(), String>;
}

/// Stop what OpenBot runs for the installation at `root`, and with `delete_data` remove it, saying
/// each step to `say` in plain words. Every step is tried, whatever happened to the one before.
/// What failed is returned in plain words too, and the engine's own words go to the log.
pub fn stop_with(
    computer: &mut dyn Computer,
    root: &Path,
    asked: Asked,
    say: &mut dyn FnMut(&str),
) -> Vec<String> {
    log::info!(
        "[uninstall] stopping what OpenBot runs for {}{}",
        root.display(),
        if asked.delete_data {
            ", and deleting its data"
        } else {
            ""
        }
    );
    let mut failures = Vec::new();

    // No engine answering: nothing of OpenBot's runs there to take down.
    match computer.engine(root) {
        Some(engine) => {
            log::info!("[uninstall] on {engine:?}");
            say("Stopping OpenBot.");
            let down = computer.compose_down(&engine, root);
            note(
                &mut failures,
                "Couldn't stop OpenBot.",
                "compose down",
                down,
            );
            say("Stopping OpenBot's services.");
            let backend = computer.stop_backend(&engine, root);
            note(
                &mut failures,
                "Couldn't stop OpenBot's services.",
                "the backend's stop",
                backend,
            );
            if asked.delete_data {
                say("Removing OpenBot's services.");
                let deleted = computer.delete_backend(&engine, root);
                note(
                    &mut failures,
                    "Couldn't remove OpenBot's services.",
                    "the backend's delete",
                    deleted,
                );
                // On an engine that isn't OpenBot's own machine (Docker Desktop, or a Podman
                // machine of the person's), the data and the software stayed there after the
                // containers went: nothing removes a volume or an image by itself. In OpenBot's
                // machine they go with the machine too, and asking first changes nothing.
                say("Removing OpenBot's data.");
                let volumes = computer.remove_volumes(&engine, root);
                note(
                    &mut failures,
                    "Couldn't remove all of OpenBot's data.",
                    "removing the installation's volumes",
                    volumes,
                );
                say("Removing OpenBot's software.");
                let images = computer.remove_images(&engine, root);
                note(
                    &mut failures,
                    "Couldn't remove all of OpenBot's software.",
                    "removing the installation's images",
                    images,
                );
            }
        }
        None => log::info!("[uninstall] no engine answers for this installation"),
    }

    let own = crate::acquire::MACHINE;
    // Whether OpenBot's machine is gone, so nothing in WSL uses the disk in `<install>\engine`.
    let mut machine_gone = false;
    match computer.machine(own) {
        Ok(Some(running)) => {
            // Before the machine goes, its containers stop, and their port rules go with them. In
            // WSL's shared network namespace they would outlive the machine, ahead of the next
            // OpenBot's rules for the same ports (box I: the backend wouldn't stop, its cluster's
            // rules stayed, and the next install failed at "Opening OpenBot"). If they won't stop,
            // OpenBot's rules are removed instead, while the machine can still be reached.
            if asked.delete_data && running {
                match computer.stop_containers(own) {
                    Ok(()) => log::info!("[uninstall] stopped every container in {own}"),
                    Err(error) => {
                        log::warn!(
                            "[uninstall] podman stop --all in {own} failed ({error}); removing its port rules instead"
                        );
                        if let Err(error) = computer.clear_port_rules(own) {
                            log::warn!("[uninstall] could not remove {own}'s port rules: {error}");
                        }
                    }
                }
            }
            if running {
                say("Stopping the software OpenBot runs on.");
                let stopped = computer.stop_machine(own);
                note(
                    &mut failures,
                    "Couldn't stop the software OpenBot runs on.",
                    &format!("podman machine stop {own}"),
                    stopped,
                );
            }
            if asked.delete_data {
                say("Removing the software OpenBot runs on.");
                let removed = computer.remove_machine(own);
                machine_gone = removed.is_ok();
                note(
                    &mut failures,
                    "Couldn't remove the software OpenBot runs on.",
                    &format!("podman machine rm {own}"),
                    removed,
                );
            }
        }
        Ok(None) => {
            log::info!("[uninstall] no Podman machine named {own}");
            machine_gone = true;
        }
        Err(error) => note(
            &mut failures,
            "Couldn't check the software OpenBot runs on.",
            "podman machine list",
            Err(error),
        ),
    }

    // Last, once nothing of OpenBot's runs from it.
    if asked.delete_data {
        say("Removing OpenBot's files.");
        if !machine_gone {
            log::warn!(
                "[uninstall] {own} was not removed, so its engine folder and the downloads stay"
            );
        }
        let removed = computer.remove_installation(root, !machine_gone);
        note(
            &mut failures,
            "Couldn't remove all of OpenBot's files.",
            "removing the installation's files",
            removed,
        );
    }
    failures
}

/// A failed step: the person's line, and the engine's own words in the log. The uninstaller adds
/// that it goes on anyway (`UNINSTALLING_ANYWAY`); the move to OpenBot Cloud shows the line as is.
fn note(failures: &mut Vec<String>, sentence: &str, step: &str, result: Result<(), String>) {
    match result {
        Ok(()) => log::info!("[uninstall] {step}: done"),
        Err(error) => {
            log::warn!("[uninstall] {step} failed: {error}");
            failures.push(sentence.to_owned());
        }
    }
}

/// What the uninstaller says after each failed step's line: it goes on either way.
pub const UNINSTALLING_ANYWAY: &str = "Uninstalling anyway.";

/**
Everything of OpenBot's in the installation folder `root` that `remove_installation` removes, and
its downloads in the home folder `home`: what the move to OpenBot Cloud measures before and after,
to say how much space it freed. Nothing when `root` holds no installation OpenBot recorded.
*/
pub fn installation_parts(root: &Path, home: Option<&Path>) -> Vec<std::path::PathBuf> {
    let mut parts = Vec::new();
    let native = native(root);
    if native || RECORDS.iter().any(|record| root.join(record).exists()) {
        if let Ok(entries) = std::fs::read_dir(root) {
            for entry in entries.flatten() {
                if native || openbots(&entry.file_name().to_string_lossy()) {
                    parts.push(entry.path());
                }
            }
        }
    }
    if let Some(home) = home {
        let downloads = crate::acquire::download_dir(&crate::stack::default_root_in(home));
        if !parts.iter().any(|part| downloads.starts_with(part)) {
            parts.push(downloads);
        }
    }
    parts.sort();
    parts
}

/// Only OpenBot writes these, so a folder with one of them is an OpenBot installation.
const RECORDS: [&str; 3] = [
    ".openbot-deployment",
    crate::preparation::FILE,
    crate::preparation::ENGINE,
];

/// The record of a native Self-Contained installation (`native_lifecycle`). Its folder is OpenBot's
/// alone: native refuses a folder that already holds anything else (`NativeHost::root`).
pub const NATIVE_RECORD: &str = ".openbot-native-vnext.json";

/// Whether `root` is a native installation: its record is a file there, not a link.
fn native(root: &Path) -> bool {
    std::fs::symlink_metadata(root.join(NATIVE_RECORD)).is_ok_and(|found| found.is_file())
}

/// The installation's own files besides `upgrade::KEPT` and every `.openbot…` record: its settings
/// and keys, the backend's tool's project and the sign-in store the containers keep there, the log of
/// processes an older version ran, the engine tools OpenBot downloaded, and `engine`, where Windows
/// keeps OpenBot's Podman machine disk. `stop_with` removes the machine first, and that deletes the
/// disk, but Podman can leave the folders around it.
const OWN: [&str; 7] = [
    ".env",
    ".secrets",
    ".copilotkit",
    ".langchain",
    ".logs",
    "openbot-engine",
    ENGINE,
];

/// The folder in an installation where Windows keeps OpenBot's Podman machine disk.
const ENGINE: &str = "engine";

/// Whether the entry `name` in an installation folder is OpenBot's own.
fn openbots(name: &str) -> bool {
    crate::upgrade::KEPT.contains(&name)
        || OWN.contains(&name)
        || name.starts_with(".openbot")
        || name.starts_with(".env.openbot")
}

/**
OpenBot's files in the installation folder `root` (`remove_installation_files`), and unless
`keep_engine`, OpenBot's downloads in the home folder `home` (`remove_downloads`).

The downloads are not in the installation folder: they are always in `openbot-engine` in the default
one, `~\OpenBot` (`acquire::download_dir` of `stack::default_root`), whichever folder OpenBot was
installed in. Removing only the installation folder left them, about 128 MB on a Windows box, after
"Delete the application data". They stay with the machine (`keep_engine`): the record of the
person's own default Podman connection, which removing the machine puts back, is kept there.
*/
pub fn remove_installation(
    root: &Path,
    home: Option<&Path>,
    keep_engine: bool,
) -> Result<(), String> {
    let installation = remove_installation_files(root, home, keep_engine);
    let downloads = match home {
        Some(home) if !keep_engine => remove_downloads(home),
        _ => Ok(()),
    };
    match (installation, downloads) {
        (Ok(()), Ok(())) => Ok(()),
        (Err(error), Ok(())) | (Ok(()), Err(error)) => Err(error),
        (Err(installation), Err(downloads)) => Err(format!("{installation}; {downloads}")),
    }
}

/**
A native Self-Contained installation at `root` removed whole, with its folder: the database, logs,
keys and stored files (`remove_installation_files`, which keeps its refusals of the home folder and
above). Refused, with nothing removed, when `root` holds no native record. Regular's downloads in
`home` stay: they are not native's.
*/
pub fn remove_native_installation(root: &Path, home: Option<&Path>) -> Result<(), String> {
    if !native(root) {
        return Err(format!(
            "{} holds no native OpenBot installation",
            root.display()
        ));
    }
    remove_installation_files(root, home, false)
}

/**
OpenBot's download folder, `openbot-engine` in the default installation folder in `home`, removed:
the engine installers, the tools and the machine image OpenBot downloaded. Then that installation
folder too, only when nothing at all is left in it. Nothing else in `home` is touched. A link is
removed as a link, never followed.
*/
fn remove_downloads(home: &Path) -> Result<(), String> {
    let folder = crate::stack::default_root_in(home);
    let downloads = crate::acquire::download_dir(&folder);
    match std::fs::symlink_metadata(&downloads) {
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
        Err(error) => return Err(format!("{}: {error}", downloads.display())),
        Ok(found) => {
            let removed = if found.file_type().is_symlink() {
                // A link to a folder is a directory entry on Windows, a file elsewhere.
                std::fs::remove_file(&downloads).or_else(|_| std::fs::remove_dir(&downloads))
            } else if found.is_dir() {
                std::fs::remove_dir_all(&downloads)
            } else {
                std::fs::remove_file(&downloads)
            };
            removed.map_err(|error| format!("{}: {error}", downloads.display()))?;
            log::info!("[uninstall] removed {}", downloads.display());
        }
    }
    // Fails, and changes nothing, when anything is left in it.
    if std::fs::remove_dir(&folder).is_ok() {
        log::info!("[uninstall] removed {}, which was empty", folder.display());
    }
    Ok(())
}

/**
OpenBot's files in the installation folder `root`, removed, then the folder itself once nothing else
is left in it: what a new installation would otherwise find and take for its own.

Only a folder OpenBot recorded as an installation, by a record only it writes (`RECORDS`), and never
the home folder `home`, a folder above it or the root of a drive. Inside it only OpenBot's own entries
go (`openbots`): a file of the person's stays, and with it the folder. The backend's tool also leaves
a `.gitignore` in the folder it runs in, which goes only when nothing but it is left. Links are
removed as links, never followed.
*/
fn remove_installation_files(
    root: &Path,
    home: Option<&Path>,
    keep_engine: bool,
) -> Result<(), String> {
    if !root.is_absolute() || root.parent().is_none() {
        return Err(format!("{} is not a folder OpenBot made", root.display()));
    }
    if let Some(home) = home {
        if root == home || home.starts_with(root) {
            return Err(format!("{} is the home folder or above it", root.display()));
        }
    }
    let native = native(root);
    if !native && !RECORDS.iter().any(|record| root.join(record).exists()) {
        log::info!(
            "[uninstall] {} holds no OpenBot installation; nothing removed",
            root.display()
        );
        return Ok(());
    }
    // The Computer's run folders a crash left go with a native installation (never one in use, a
    // link, or anything not named exactly as one).
    if native {
        if let Some(parent) = crate::native_dirs::run_folder_parent() {
            crate::native_dirs::remove_leftover_run_folders(&parent);
        }
    }
    let entries = |root: &Path| -> Result<Vec<std::fs::DirEntry>, String> {
        std::fs::read_dir(root)
            .and_then(|entries| entries.collect())
            .map_err(|error| format!("{}: {error}", root.display()))
    };
    let remove = |entry: &std::fs::DirEntry| -> Result<(), String> {
        let path = entry.path();
        let directory = entry.file_type().map(|kind| kind.is_dir()).unwrap_or(false);
        let removed = if directory {
            std::fs::remove_dir_all(&path)
        } else {
            std::fs::remove_file(&path)
        };
        removed.map_err(|error| format!("{}: {error}", path.display()))
    };
    let mut failed = Vec::new();
    let mut record = None;
    for entry in entries(root)? {
        let name = entry.file_name().to_string_lossy().into_owned();
        if keep_engine && name == ENGINE {
            continue;
        }
        // The native record goes last, and only once everything else went: a folder left with
        // data and no record is one native refuses to use again.
        if native && name == NATIVE_RECORD {
            record = Some(entry);
            continue;
        }
        // A native installation's folder holds nothing but OpenBot's: its database, logs and keys.
        if native || openbots(&name) {
            if let Err(error) = remove(&entry) {
                failed.push(error);
            }
        }
    }
    if let Some(record) = record.filter(|_| failed.is_empty()) {
        if let Err(error) = remove(&record) {
            failed.push(error);
        }
    }
    let left = entries(root)?;
    if left.iter().all(|entry| entry.file_name() == ".gitignore") {
        for entry in &left {
            if let Err(error) = remove(entry) {
                failed.push(error);
            }
        }
        if let Err(error) = std::fs::remove_dir(root) {
            failed.push(format!("{}: {error}", root.display()));
        }
    } else {
        log::info!(
            "[uninstall] {} keeps files that are not OpenBot's",
            root.display()
        );
    }
    if failed.is_empty() {
        Ok(())
    } else {
        Err(failed.join("; "))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::engine::Engine;

    /// A computer that records what was asked of it.
    #[derive(Default)]
    struct Recorded {
        engine: Option<Address>,
        machine: Option<bool>,
        failing: Vec<&'static str>,
        calls: Vec<String>,
    }

    impl Recorded {
        fn with_machine(running: bool) -> Self {
            Self {
                engine: Some(Address::new(
                    Engine::Podman,
                    Some(format!("{}-root", crate::acquire::MACHINE)),
                )),
                machine: Some(running),
                ..Self::default()
            }
        }

        fn result(&mut self, call: String) -> Result<(), String> {
            let failed = self.failing.iter().any(|name| call.starts_with(name));
            self.calls.push(call.clone());
            if failed {
                Err(format!("{call} failed"))
            } else {
                Ok(())
            }
        }
    }

    impl Computer for Recorded {
        fn engine(&mut self, root: &Path) -> Option<Address> {
            self.calls.push(format!("engine {}", root.display()));
            self.engine.clone()
        }
        fn compose_down(&mut self, _engine: &Address, root: &Path) -> Result<(), String> {
            self.result(format!("compose down {}", root.display()))
        }
        fn stop_backend(&mut self, _engine: &Address, root: &Path) -> Result<(), String> {
            self.result(format!("stop backend {}", root.display()))
        }
        fn delete_backend(&mut self, _engine: &Address, root: &Path) -> Result<(), String> {
            self.result(format!("delete backend {}", root.display()))
        }
        fn remove_volumes(&mut self, _engine: &Address, root: &Path) -> Result<(), String> {
            self.result(format!("remove volumes {}", root.display()))
        }
        fn remove_images(&mut self, _engine: &Address, root: &Path) -> Result<(), String> {
            self.result(format!("remove images {}", root.display()))
        }
        fn machine(&mut self, name: &str) -> Result<Option<bool>, String> {
            self.result(format!("machine {name}"))?;
            Ok(self.machine)
        }
        fn stop_machine(&mut self, name: &str) -> Result<(), String> {
            self.result(format!("stop machine {name}"))
        }
        fn remove_machine(&mut self, name: &str) -> Result<(), String> {
            self.result(format!("remove machine {name}"))
        }
        fn stop_containers(&mut self, name: &str) -> Result<(), String> {
            self.result(format!("stop containers {name}"))
        }
        fn clear_port_rules(&mut self, name: &str) -> Result<(), String> {
            self.result(format!("clear port rules {name}"))
        }
        fn remove_installation(&mut self, root: &Path, keep_engine: bool) -> Result<(), String> {
            let keeping = if keep_engine { " keeping engine" } else { "" };
            self.result(format!("remove installation {}{keeping}", root.display()))
        }
    }

    const KEEP: Asked = Asked { delete_data: false };
    const DELETE: Asked = Asked { delete_data: true };

    fn run(computer: &mut Recorded, asked: Asked) -> (Vec<String>, Vec<String>) {
        let mut said = Vec::new();
        let failures = stop_with(computer, Path::new("/home/a/OpenBot"), asked, &mut |line| {
            said.push(line.to_string())
        });
        (said, failures)
    }

    /// Uninstalling found OpenBot's machine, its containers and the backend still running with no
    /// app left to stop them. The uninstaller now stops them, and leaves the machine there, stopped,
    /// with the installation folder, for a reinstall to find.
    #[test]
    fn uninstalling_stops_what_openbot_runs_and_leaves_its_machine_stopped() {
        let mut computer = Recorded::with_machine(true);
        let (said, failures) = run(&mut computer, KEEP);
        assert_eq!(
            computer.calls,
            [
                "engine /home/a/OpenBot",
                "compose down /home/a/OpenBot",
                "stop backend /home/a/OpenBot",
                "machine openbot",
                "stop machine openbot",
            ]
        );
        assert!(failures.is_empty(), "{failures:?}");
        assert_eq!(
            said,
            [
                "Stopping OpenBot.",
                "Stopping OpenBot's services.",
                "Stopping the software OpenBot runs on.",
            ]
        );
    }

    /// Box I: "Delete the application data" took the machine and left the installation folder whole,
    /// and the next install opened on a Start that could never work. Deleting the data now removes
    /// the backend OpenBot created while its engine still runs, then OpenBot's machine, then its
    /// files, last.
    #[test]
    fn deleting_the_data_removes_the_backend_the_machine_and_the_installation() {
        let mut computer = Recorded::with_machine(true);
        let (said, failures) = run(&mut computer, DELETE);
        assert_eq!(
            computer.calls,
            [
                "engine /home/a/OpenBot",
                "compose down /home/a/OpenBot",
                "stop backend /home/a/OpenBot",
                "delete backend /home/a/OpenBot",
                "remove volumes /home/a/OpenBot",
                "remove images /home/a/OpenBot",
                "machine openbot",
                "stop containers openbot",
                "stop machine openbot",
                "remove machine openbot",
                "remove installation /home/a/OpenBot",
            ]
        );
        assert!(failures.is_empty(), "{failures:?}");
        assert_eq!(
            said,
            [
                "Stopping OpenBot.",
                "Stopping OpenBot's services.",
                "Removing OpenBot's services.",
                "Removing OpenBot's data.",
                "Removing OpenBot's software.",
                "Stopping the software OpenBot runs on.",
                "Removing the software OpenBot runs on.",
                "Removing OpenBot's files.",
            ]
        );
    }

    /// The machine's disk is in `<install>\engine` on Windows. When `podman machine rm` fails, WSL
    /// still has the machine, so its folder stays: deleting the disk of a machine WSL still has
    /// leaves WSL with a machine that cannot start. OpenBot's other files still go. A machine that
    /// could not be found at all keeps the folder too.
    #[test]
    fn the_engine_folder_stays_when_the_machine_was_not_removed() {
        let mut computer = Recorded {
            failing: vec!["remove machine"],
            ..Recorded::with_machine(false)
        };
        let (_, failures) = run(&mut computer, DELETE);
        assert_eq!(
            computer.calls.last().map(String::as_str),
            Some("remove installation /home/a/OpenBot keeping engine")
        );
        assert_eq!(failures, ["Couldn't remove the software OpenBot runs on."]);

        let mut computer = Recorded {
            failing: vec!["machine openbot"],
            ..Recorded::with_machine(false)
        };
        run(&mut computer, DELETE);
        assert_eq!(
            computer.calls.last().map(String::as_str),
            Some("remove installation /home/a/OpenBot keeping engine")
        );

        // No machine at all: nothing in WSL uses the folder, so it goes.
        let mut computer = Recorded::default();
        run(&mut computer, DELETE);
        assert_eq!(
            computer.calls.last().map(String::as_str),
            Some("remove installation /home/a/OpenBot")
        );
    }

    /// Box I: deleting the data removed `openbot` with the backend's cluster still running (its stop
    /// had failed), the cluster's port rules stayed in WSL's shared network namespace, and the next
    /// install failed at "Opening OpenBot". Before the machine stops and goes, every container in it
    /// stops, and if they won't, OpenBot's port rules are removed. Not when the data stays: the
    /// machine stays too, and its next start clears its own dead rules.
    #[test]
    fn before_openbots_machine_goes_its_containers_stop_or_its_port_rules_go() {
        let mut computer = Recorded::with_machine(true);
        run(&mut computer, DELETE);
        assert_eq!(
            computer.calls[6..],
            [
                "machine openbot",
                "stop containers openbot",
                "stop machine openbot",
                "remove machine openbot",
                "remove installation /home/a/OpenBot",
            ]
        );

        let mut computer = Recorded::with_machine(true);
        computer.failing = vec!["stop containers"];
        let (_, failures) = run(&mut computer, DELETE);
        assert_eq!(
            computer.calls[6..],
            [
                "machine openbot",
                "stop containers openbot",
                "clear port rules openbot",
                "stop machine openbot",
                "remove machine openbot",
                "remove installation /home/a/OpenBot",
            ]
        );
        // Nothing the person can act on: said in the log only.
        assert!(failures.is_empty(), "{failures:?}");

        let mut computer = Recorded::with_machine(true);
        run(&mut computer, KEEP);
        assert!(
            computer
                .calls
                .iter()
                .all(|call| !call.starts_with("stop containers")
                    && !call.starts_with("clear port rules")),
            "{:?}",
            computer.calls
        );
    }

    /// A machine already stopped is not stopped again, and is still removed when asked.
    #[test]
    fn a_stopped_machine_is_left_or_removed_as_asked() {
        let mut computer = Recorded::with_machine(false);
        run(&mut computer, KEEP);
        assert_eq!(computer.calls.last().unwrap(), "machine openbot");

        let mut computer = Recorded::with_machine(false);
        run(&mut computer, DELETE);
        assert_eq!(
            computer.calls[6..],
            [
                "machine openbot",
                "remove machine openbot",
                "remove installation /home/a/OpenBot"
            ]
        );
    }

    /// Docker, or no Podman machine of OpenBot's: the containers stop and no machine is touched.
    /// The installation's files still go when the data is deleted.
    #[test]
    fn without_openbots_machine_no_machine_is_touched() {
        let mut computer = Recorded {
            engine: Some(Address::new(Engine::Docker, None)),
            ..Recorded::default()
        };
        run(&mut computer, DELETE);
        assert!(computer
            .calls
            .iter()
            .all(|call| !call.starts_with("stop machine") && !call.starts_with("remove machine")));
        assert!(computer
            .calls
            .contains(&"compose down /home/a/OpenBot".to_string()));
        // Docker keeps OpenBot's data and software after its containers go, unless they are
        // removed too: a new installation found the old one's database and Bots' files there.
        assert!(computer
            .calls
            .contains(&"remove volumes /home/a/OpenBot".to_string()));
        assert!(computer
            .calls
            .contains(&"remove images /home/a/OpenBot".to_string()));
        assert_eq!(
            computer.calls.last().unwrap(),
            "remove installation /home/a/OpenBot"
        );
    }

    /// The only machine named is OpenBot's own, whatever the engine OpenBot ran on: one of the
    /// person's machines is never stopped or removed.
    #[test]
    fn only_openbots_own_machine_is_ever_named() {
        let mut computer = Recorded::with_machine(true);
        computer.engine = Some(Address::new(
            Engine::Podman,
            Some("podman-machine-default-root".into()),
        ));
        run(&mut computer, DELETE);
        let machines: Vec<&String> = computer
            .calls
            .iter()
            .filter(|call| call.contains("machine"))
            .collect();
        assert!(!machines.is_empty());
        assert!(
            machines.iter().all(|call| call.ends_with(" openbot")),
            "{machines:?}"
        );
    }

    /// No engine answering (OpenBot's machine already stopped, say): nothing to take down, and the
    /// machine and the files are still dealt with.
    #[test]
    fn with_no_engine_answering_only_the_machine_and_the_files_are_dealt_with() {
        let mut computer = Recorded::with_machine(false);
        computer.engine = None;
        let (_, failures) = run(&mut computer, DELETE);
        assert_eq!(
            computer.calls,
            [
                "engine /home/a/OpenBot",
                "machine openbot",
                "remove machine openbot",
                "remove installation /home/a/OpenBot"
            ]
        );
        assert!(failures.is_empty());
    }

    /// One step failing never keeps the rest from running, and each failure is reported.
    #[test]
    fn a_failed_step_does_not_stop_the_rest() {
        let mut computer = Recorded::with_machine(true);
        computer.failing = vec!["compose down", "stop machine"];
        let (_, failures) = run(&mut computer, DELETE);
        assert_eq!(computer.calls.len(), 11, "{:?}", computer.calls);
        // Plain words for the person (box I's details said "computer namespace" and an exit
        // code); the engine's own words go to the log.
        assert_eq!(
            failures,
            [
                "Couldn't stop OpenBot.",
                "Couldn't stop the software OpenBot runs on.",
            ]
        );
    }

    /// Nothing the uninstaller shows names the parts inside OpenBot: none of the copy guard's
    /// words (`tests/plain-setup-words.test.ts`), and never an engine's own message.
    #[test]
    fn the_uninstallers_lines_are_plain_words() {
        let mut computer = Recorded::with_machine(true);
        computer.failing = vec![
            "compose down",
            "stop backend",
            "delete backend",
            "remove volumes",
            "remove images",
            "stop machine",
            "remove machine",
            "remove installation",
        ];
        let (said, failures) = run(&mut computer, DELETE);
        assert_eq!(failures.len(), 8, "{failures:?}");
        let technical = [
            "podman",
            "engine",
            "container",
            "compose",
            "back end",
            "backend",
            "cluster",
            "namespace",
            "machine",
            "exit",
            "failed",
            "intelligence",
        ];
        for line in said.iter().chain(&failures) {
            let lower = line.to_lowercase();
            for word in technical {
                assert!(!lower.contains(word), "{word} in: {line}");
            }
        }
    }

    /// What box I found left in `~\OpenBot` after "Delete the application data", by name.
    const LEFT_ON_BOX_I: [&str; 18] = [
        ".copilotkit/local.json",
        ".langchain/chatgpt-auth.json",
        ".openbot/marker",
        ".secrets/KEY_ENCRYPTION_KEY.dpapi",
        "openbot-engine/bin/docker-compose.exe",
        ".env",
        ".env.openbot-installation-id",
        ".gitignore",
        ".openbot-deployment",
        ".openbot-desktop-telemetry.yml",
        ".openbot-engine.json",
        ".openbot-launched.json",
        ".openbot-local-eval.json",
        ".openbot-prepared.json",
        ".openbot-project.json",
        ".openbot-saved.json",
        "container-images.json",
        "docker-compose.yml",
    ];

    fn installation(name: &str) -> (std::path::PathBuf, std::path::PathBuf) {
        let home = crate::test_support::temp_root(name);
        let root = home.join("OpenBot");
        for entry in LEFT_ON_BOX_I {
            let path = root.join(entry);
            std::fs::create_dir_all(path.parent().unwrap()).unwrap();
            std::fs::write(&path, "x").unwrap();
        }
        (home, root)
    }

    /// The engine folder in `root`, as `podman machine rm` can leave it: the machine's folder,
    /// empty, with the disk already gone. Returns the engine folder.
    fn engine_left_by_podman(root: &Path) -> std::path::PathBuf {
        let engine = root.join("engine");
        std::fs::create_dir_all(engine.join("containers/podman/machine/wsl/wsldist/openbot"))
            .unwrap();
        engine
    }

    /// The machine's disk is in `<install>\engine`. Once the machine is removed, the folder Podman
    /// leaves there goes with OpenBot's other files, and a file of the person's still stays.
    #[test]
    fn deleting_the_data_removes_the_engine_folder() {
        let (home, root) = installation("uninstall-engine-folder");
        let engine = engine_left_by_podman(&root);
        std::fs::write(root.join("notes.txt"), "mine").unwrap();
        remove_installation(&root, Some(&home), false).unwrap();
        assert!(!engine.exists(), "{:?}", std::fs::read_dir(&engine).ok());
        assert!(root.join("notes.txt").exists());

        // Kept when WSL may still have the machine: OpenBot's other files go, the engine folder stays.
        let (home_kept, root_kept) = installation("uninstall-engine-folder-kept");
        let kept = engine_left_by_podman(&root_kept);
        remove_installation(&root_kept, Some(&home_kept), true).unwrap();
        assert!(kept.exists());
        assert!(!root_kept.join(".env").exists());
        let _ = std::fs::remove_dir_all(home_kept);

        // With nothing of the person's in it, the installation folder goes too.
        let (home_alone, root_alone) = installation("uninstall-engine-folder-alone");
        engine_left_by_podman(&root_alone);
        remove_installation(&root_alone, Some(&home_alone), false).unwrap();
        assert!(!root_alone.exists());
        let _ = std::fs::remove_dir_all(home);
        let _ = std::fs::remove_dir_all(home_alone);
    }

    /// What a Windows box had in `%USERPROFILE%\OpenBot\openbot-engine` after "Delete the
    /// application data", about 128 MB: the downloads are always there, whichever folder OpenBot
    /// was installed in. Returns the downloads folder.
    fn downloads_in(home: &Path) -> std::path::PathBuf {
        let downloads = home.join("OpenBot").join("openbot-engine");
        for entry in [
            "bin/docker-compose.exe",
            "podman-installer.exe",
            "machine.tar.zst",
            "podman-default-before.json",
        ] {
            let path = downloads.join(entry);
            std::fs::create_dir_all(path.parent().unwrap()).unwrap();
            std::fs::write(&path, "x").unwrap();
        }
        downloads
    }

    /// A Windows box: "Delete the application data" removed the installation and left
    /// `%USERPROFILE%\OpenBot\openbot-engine`, because only the installation folder was looked in.
    /// Now the downloads go too, and the default folder once it is empty. Nothing else in the
    /// home folder is touched.
    #[test]
    fn deleting_the_data_removes_the_downloads_wherever_openbot_was_installed() {
        let home = crate::test_support::temp_root("uninstall-downloads");
        let root = home.join("Elsewhere").join("OpenBot");
        for entry in LEFT_ON_BOX_I {
            let path = root.join(entry);
            std::fs::create_dir_all(path.parent().unwrap()).unwrap();
            std::fs::write(&path, "x").unwrap();
        }
        let downloads = downloads_in(&home);
        std::fs::write(home.join("notes.txt"), "mine").unwrap();
        std::fs::create_dir_all(home.join("Documents")).unwrap();
        std::fs::create_dir_all(home.join("openbot-engine")).unwrap();

        remove_installation(&root, Some(&home), false).unwrap();
        assert!(!root.exists());
        assert!(!downloads.exists(), "the downloads were left");
        assert!(
            !home.join("OpenBot").exists(),
            "the empty default folder was left"
        );
        assert!(home.join("notes.txt").exists());
        assert!(home.join("Documents").exists());
        assert!(home.join("openbot-engine").exists());
        let _ = std::fs::remove_dir_all(&home);
    }

    /// The downloads stay with the machine: without "Delete the application data", and when the
    /// machine was not removed. A file of the person's in the default folder keeps the folder.
    #[test]
    fn the_downloads_stay_with_the_machine_and_a_persons_file_keeps_its_folder() {
        let home = crate::test_support::temp_root("uninstall-downloads-kept");
        let root = home.join("Elsewhere");
        std::fs::create_dir_all(&root).unwrap();
        std::fs::write(root.join(".openbot-deployment"), "x").unwrap();
        let downloads = downloads_in(&home);
        remove_installation(&root, Some(&home), true).unwrap();
        assert!(downloads.join("podman-default-before.json").exists());

        std::fs::write(home.join("OpenBot").join("notes.txt"), "mine").unwrap();
        remove_installation(&root, Some(&home), false).unwrap();
        assert!(!downloads.exists());
        assert!(home.join("OpenBot").join("notes.txt").exists());
        let _ = std::fs::remove_dir_all(&home);
    }

    /// A link where the downloads would be is removed as a link: what it points to stays.
    #[cfg(unix)]
    #[test]
    fn a_link_in_place_of_the_downloads_is_never_followed() {
        let home = crate::test_support::temp_root("uninstall-downloads-link");
        let elsewhere = home.join("Keep");
        std::fs::create_dir_all(&elsewhere).unwrap();
        std::fs::write(elsewhere.join("mine.txt"), "mine").unwrap();
        std::fs::create_dir_all(home.join("OpenBot")).unwrap();
        std::os::unix::fs::symlink(&elsewhere, home.join("OpenBot").join("openbot-engine"))
            .unwrap();
        remove_installation(&home.join("Elsewhere"), Some(&home), false).unwrap();
        assert!(elsewhere.join("mine.txt").exists());
        assert!(!home.join("OpenBot").exists());
        let _ = std::fs::remove_dir_all(&home);
    }

    #[test]
    fn deleting_the_data_removes_the_whole_installation_folder_openbot_made() {
        let (home, root) = installation("uninstall-whole-folder");
        remove_installation(&root, Some(&home), false).unwrap();
        assert!(!root.exists(), "{:?}", std::fs::read_dir(&root).ok());
        assert!(home.exists());
        let _ = std::fs::remove_dir_all(home);
    }

    /// A folder the person chose that holds files of theirs keeps them, and stays.
    #[test]
    fn a_file_of_the_persons_stays_with_its_folder() {
        let (home, root) = installation("uninstall-persons-file");
        std::fs::write(root.join("notes.txt"), "mine").unwrap();
        std::fs::create_dir_all(root.join("photos")).unwrap();
        remove_installation(&root, Some(&home), false).unwrap();
        let mut left: Vec<String> = std::fs::read_dir(&root)
            .unwrap()
            .map(|entry| entry.unwrap().file_name().to_string_lossy().into_owned())
            .collect();
        left.sort();
        assert_eq!(left, [".gitignore", "notes.txt", "photos"]);
        let _ = std::fs::remove_dir_all(home);
    }

    /// Never the home folder, a folder above it, a drive's root, or a folder OpenBot didn't record.
    #[test]
    fn only_a_folder_openbot_recorded_is_ever_touched() {
        let (home, root) = installation("uninstall-refusals");
        // The home folder itself, holding OpenBot's records, and the folder above it.
        for entry in LEFT_ON_BOX_I {
            let path = home.join(entry);
            std::fs::create_dir_all(path.parent().unwrap()).unwrap();
            std::fs::write(&path, "x").unwrap();
        }
        assert!(remove_installation(&home, Some(&home), false).is_err());
        assert!(remove_installation(home.parent().unwrap(), Some(&home), false).is_err());
        assert!(home.join(".env").exists());
        let drive = Path::new(if cfg!(windows) { "C:\\" } else { "/" });
        assert!(remove_installation(drive, Some(&home), false).is_err());
        assert!(remove_installation(Path::new("OpenBot"), Some(&home), false).is_err());

        // A folder with none of OpenBot's records: nothing in it goes.
        let engine = engine_left_by_podman(&root);
        for record in RECORDS {
            std::fs::remove_file(root.join(record)).unwrap();
        }
        remove_installation(&root, Some(&home), false).unwrap();
        assert!(root.join(".env").exists());
        assert!(root.join(".secrets").exists());
        assert!(engine.exists());
        let _ = std::fs::remove_dir_all(home);
    }

    /// A native Self-Contained installation as Start leaves it: its record, the database, the logs,
    /// the keys and the stored files, in a folder of OpenBot's own. Returns (home, root).
    fn native_installation(label: &str) -> (std::path::PathBuf, std::path::PathBuf) {
        let home = crate::test_support::temp_root(label);
        let root = home.join("Application Support").join("embedded-postgres");
        for entry in [
            NATIVE_RECORD,
            "postgres/PG_VERSION",
            "postgres/base/1/1259",
            "logs/openbot.log",
            "logs/postgres.log.1",
            "intelligence-objects/bucket/object",
            "openbot-objects/files/one",
            "intelligence-receipt-keys.json",
            ".openbot-intelligence-organization",
            ".openbot-local-evaluation-identity.json",
        ] {
            let path = root.join(entry);
            std::fs::create_dir_all(path.parent().unwrap()).unwrap();
            std::fs::write(&path, "x").unwrap();
        }
        (home, root)
    }

    /// Move to Cloud on native: the native installation is OpenBot's, so it is counted and removed
    /// whole: the database, the logs, the keys. Nothing beside it is touched.
    #[test]
    fn a_native_installation_is_counted_and_removed_whole() {
        let (home, root) = native_installation("uninstall-native");
        let beside = root.parent().unwrap().join("notes.txt");
        std::fs::write(&beside, "mine").unwrap();

        let parts = installation_parts(&root, Some(&home));
        for owned in [
            "postgres",
            "logs",
            "intelligence-objects",
            "openbot-objects",
            "intelligence-receipt-keys.json",
            NATIVE_RECORD,
        ] {
            assert!(
                parts.contains(&root.join(owned)),
                "{owned} not counted: {parts:?}"
            );
        }

        remove_installation(&root, Some(&home), false).unwrap();
        assert!(!root.exists(), "{:?}", std::fs::read_dir(&root).ok());
        assert!(beside.exists());
        let _ = std::fs::remove_dir_all(home);
    }

    /// A Computer run folder a crash left (`ob-vm-<32 hex>` in `/private/tmp`, which can hold the
    /// initialization media with the Computer's token) goes with a native installation. A folder
    /// of another name, or a link with that name, stays, and so does what a link points at.
    #[cfg(target_os = "macos")]
    #[test]
    fn a_native_installation_takes_the_computer_run_folders_a_crash_left() {
        use std::os::unix::fs::PermissionsExt as _;
        let (home, root) = native_installation("uninstall-native-run-folders");
        let parent = crate::native_dirs::run_folder_parent().unwrap();
        let private = |path: &Path| {
            std::fs::create_dir(path).unwrap();
            std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o700)).unwrap();
        };
        let name = |suffix: &str| format!("ob-vm-{}{suffix}", uuid::Uuid::new_v4().simple());
        let left = parent.join(name(""));
        private(&left);
        std::fs::write(left.join("seed.iso"), "COMPUTER_TOKEN=x").unwrap();
        let near_miss = parent.join(name("0"));
        private(&near_miss);
        let target = home.join("person");
        std::fs::create_dir_all(&target).unwrap();
        std::fs::write(target.join("keep.txt"), "mine").unwrap();
        let link = parent.join(name(""));
        std::os::unix::fs::symlink(&target, &link).unwrap();

        remove_installation(&root, Some(&home), false).unwrap();
        let left_stayed = left.exists();
        let near_miss_stayed = near_miss.exists();
        let link_stayed = std::fs::symlink_metadata(&link).is_ok();
        let _ = std::fs::remove_dir_all(&left);
        let _ = std::fs::remove_dir_all(&near_miss);
        let _ = std::fs::remove_file(&link);
        println!(
            "left_stayed={left_stayed} near_miss_stayed={near_miss_stayed} link_stayed={link_stayed}"
        );
        assert!(!left_stayed, "the leftover run folder stayed");
        assert!(near_miss_stayed);
        assert!(link_stayed);
        assert!(target.join("keep.txt").exists());
        let _ = std::fs::remove_dir_all(home);
    }

    fn args(list: &[&str]) -> Vec<OsString> {
        std::iter::once("openbot-desktop.exe")
            .chain(list.iter().copied())
            .map(OsString::from)
            .collect()
    }

    #[test]
    fn the_uninstallers_arguments_are_read_and_nothing_else_is() {
        assert_eq!(asked(&args(&[COMMAND])), Some(KEEP));
        assert_eq!(asked(&args(&[COMMAND, DELETE_DATA])), Some(DELETE));
        assert_eq!(asked(&args(&[])), None);
        assert_eq!(asked(&args(&["openbot://open"])), None);
        assert_eq!(asked(&args(&[DELETE_DATA])), None);
    }

    /// The text of `hooks.nsh`'s macro `name`, between `!macro name` and `!macroend`.
    fn nsis_macro(name: &str) -> String {
        include_str!("../windows/hooks.nsh")
            .split(&format!("!macro {name}\n"))
            .nth(1)
            .and_then(|rest| rest.split("!macroend").next())
            .unwrap_or_else(|| panic!("hooks.nsh has no {name}"))
            .to_string()
    }

    /// The arguments of each `--stop-for-uninstall` run in `text`, as the app receives them.
    fn runs_in(text: &str) -> Vec<Vec<OsString>> {
        text.lines()
            .filter(|line| line.contains(COMMAND))
            .map(|line| {
                let command = line
                    .split("'\"$INSTDIR\\${MAINBINARYNAME}.exe\" ")
                    .nth(1)
                    .and_then(|rest| rest.split('\'').next())
                    .unwrap_or_else(|| panic!("no command in {line}"));
                std::iter::once("openbot-desktop.exe")
                    .chain(command.split(' '))
                    .map(OsString::from)
                    .collect()
            })
            .collect()
    }

    /// The uninstaller runs the stop on a real uninstall only, closes a running OpenBot first, and
    /// asks for the data to go only when "Delete the application data" is ticked. What it runs is
    /// what the app reads.
    #[test]
    fn the_uninstaller_stops_openbot_on_uninstall_and_deletes_only_with_the_data() {
        let hook = nsis_macro("NSIS_HOOK_PREUNINSTALL");
        let real = hook
            .split("${If} $UpdateMode <> 1")
            .nth(1)
            .and_then(|rest| rest.split("${EndIf}").next())
            .expect("the stop runs only when $UpdateMode isn't 1");
        assert!(
            real.contains("!insertmacro OPENBOT_STOP_WHAT_OPENBOT_RUNS"),
            "{hook}"
        );
        assert_eq!(hook.matches("OPENBOT_STOP_WHAT_OPENBOT_RUNS").count(), 1);

        let stop = nsis_macro("OPENBOT_STOP_WHAT_OPENBOT_RUNS");
        let close = stop
            .find("!insertmacro CheckIfAppIsRunning")
            .expect("a running OpenBot is closed first");
        assert!(close < stop.find(COMMAND).unwrap());
        let ticked = stop
            .split("${If} $DeleteAppDataCheckboxState = 1")
            .nth(1)
            .and_then(|rest| rest.split("${Else}").next())
            .expect("the box decides whether the data goes");
        let unticked = stop
            .split("${Else}")
            .nth(1)
            .and_then(|rest| rest.split("${EndIf}").next())
            .unwrap();
        assert_eq!(
            runs_in(ticked)
                .iter()
                .map(|run| asked(run))
                .collect::<Vec<_>>(),
            [Some(DELETE)]
        );
        assert_eq!(
            runs_in(unticked)
                .iter()
                .map(|run| asked(run))
                .collect::<Vec<_>>(),
            [Some(KEEP)]
        );
        assert_eq!(runs_in(&stop).len(), 2);
    }
}
