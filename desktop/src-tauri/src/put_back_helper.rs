/*!
The helper the bundled tool starts for a local sign-in (`local-auth-worker.js`), when putting the
earlier OpenBot back started it. Neither the tool nor this OpenBot stops it on its own, so it outlived
Quit. Each one that put-back starts is recorded by its process id (`note_started`), and at Quit and at
the next start that exact id is stopped (`stop_recorded`), only while it is still the bundled runtime
running that script inside the bundled tool. Nothing is stopped by its name alone.
*/

use std::path::Path;

/// The record, in native's folder: the process ids of the helpers a put-back started.
pub const FILE: &str = "put-back-helpers.json";

/// The helper's script, as the bundled tool ships it.
pub const SCRIPT: &str = "local-auth-worker.js";

/// The running processes, as this computer lists and stops them.
pub trait Processes {
    /// Every running process: its id, and its command line as `ps -A -ww -o pid=,args=` gives it.
    fn list(&mut self) -> Result<Vec<(u32, String)>, String>;
    /// The process `pid` asked to stop.
    fn stop(&mut self, pid: u32) -> Result<(), String>;
}

/// Whether `args` is the bundled runtime `runtime` running the helper's script from inside the
/// bundled tool's folder `cli`: the runtime's own path first, its options, then the script.
pub fn is_helper(args: &str, runtime: &Path, cli: &Path) -> bool {
    let runtime = runtime.to_string_lossy();
    let cli = cli.to_string_lossy();
    let Some(mut rest) = args
        .strip_prefix(runtime.as_ref())
        .and_then(|rest| rest.strip_prefix(' '))
    else {
        return false;
    };
    while rest.starts_with('-') {
        match rest.split_once(' ') {
            Some((_, after)) => rest = after,
            None => return false,
        }
    }
    let Some(inside) = rest
        .strip_prefix(cli.as_ref())
        .and_then(|rest| rest.strip_prefix('/'))
    else {
        return false;
    };
    // The script's path ends at the first space: the bundled tool's own folders hold none.
    let script = inside.split(' ').next().unwrap_or_default();
    script == SCRIPT || script.ends_with(&format!("/{SCRIPT}"))
}

fn recorded(folder: &Path) -> Vec<u32> {
    std::fs::read(folder.join(FILE))
        .ok()
        .and_then(|bytes| serde_json::from_slice(&bytes).ok())
        .unwrap_or_default()
}

fn record(folder: &Path, pids: &[u32]) {
    let file = folder.join(FILE);
    let written = if pids.is_empty() {
        match std::fs::remove_file(&file) {
            Err(error) if error.kind() != std::io::ErrorKind::NotFound => Err(error.to_string()),
            _ => Ok(()),
        }
    } else {
        serde_json::to_vec(pids)
            .map_err(|error| error.to_string())
            .and_then(|bytes| std::fs::write(&file, bytes).map_err(|error| error.to_string()))
    };
    if let Err(error) = written {
        log::warn!("[scv1 move] the sign-in helpers' record wasn't written: {error}");
    }
}

/// The helpers in `after` that weren't running in `before`, put on record in `folder`.
pub fn note_started(
    folder: &Path,
    before: &[(u32, String)],
    after: &[(u32, String)],
    runtime: &Path,
    cli: &Path,
) {
    let mut pids = recorded(folder);
    let started: Vec<u32> = after
        .iter()
        .filter(|(pid, args)| {
            is_helper(args, runtime, cli) && !before.iter().any(|(was, _)| was == pid)
        })
        .map(|(pid, _)| *pid)
        .filter(|pid| !pids.contains(pid))
        .collect();
    if started.is_empty() {
        return;
    }
    log::info!("[scv1 move] the put-back started the sign-in helper: {started:?}");
    pids.extend(started);
    record(folder, &pids);
}

/**
Each helper on record in `folder` stopped by its id, while that id is still the helper
(`is_helper`). An id gone, or held by anything else now, comes off the record unstopped; one that
didn't stop stays on it for the next time. A list that can't be read stops nothing.
*/
pub fn stop_recorded(folder: &Path, runtime: &Path, cli: &Path, here: &mut dyn Processes) {
    let pids = recorded(folder);
    if pids.is_empty() {
        return;
    }
    let running = match here.list() {
        Ok(running) => running,
        Err(error) => {
            log::warn!("[scv1 move] the sign-in helpers can't be looked for: {error}");
            return;
        }
    };
    let mut kept = Vec::new();
    for pid in pids {
        let helper = running
            .iter()
            .any(|(running, args)| *running == pid && is_helper(args, runtime, cli));
        if !helper {
            log::info!("[scv1 move] the sign-in helper {pid} isn't running");
            continue;
        }
        match here.stop(pid) {
            Ok(()) => log::info!("[scv1 move] stopped the sign-in helper {pid}"),
            Err(error) => {
                log::warn!("[scv1 move] the sign-in helper {pid} didn't stop: {error}");
                kept.push(pid);
            }
        }
    }
    record(folder, &kept);
}

/// At Quit, the helpers on record in `folder` stopped (`stop_recorded`), unless this Quit put the
/// earlier OpenBot back (`put_back`): it needs its helper once this app is closed, and the next
/// start stops it.
pub fn at_quit(
    folder: &Path,
    put_back: bool,
    runtime: &Path,
    cli: &Path,
    here: &mut dyn Processes,
) {
    if put_back {
        log::info!(
            "[scv1 move] the earlier OpenBot was put back at Quit: its sign-in helper stays"
        );
        return;
    }
    stop_recorded(folder, runtime, cli, here);
}

/// `at_quit`, for the bundled tool this build carries.
pub fn at_quit_here(folder: &Path, put_back: bool) {
    if let Some((runtime, cli)) = crate::local_eval::bundled_runtime_and_tool() {
        at_quit(folder, put_back, &runtime, &cli, &mut ThisComputer);
    }
}

/// This computer's processes: `ps` to list them, a signal to one id to stop it.
pub struct ThisComputer;

impl Processes for ThisComputer {
    #[cfg(unix)]
    fn list(&mut self) -> Result<Vec<(u32, String)>, String> {
        let output = crate::quiet::command("ps")
            .args(["-A", "-ww", "-o", "pid=,args="])
            .stdin(std::process::Stdio::null())
            .output()
            .map_err(|error| format!("could not run ps: {error}"))?;
        if !output.status.success() {
            return Err(crate::quiet::said(&output.stderr));
        }
        Ok(String::from_utf8_lossy(&output.stdout)
            .lines()
            .filter_map(|line| {
                let (pid, args) = line.trim_start().split_once(' ')?;
                Some((pid.parse().ok()?, args.trim_start().to_owned()))
            })
            .collect())
    }

    #[cfg(not(unix))]
    fn list(&mut self) -> Result<Vec<(u32, String)>, String> {
        Err("not looked for on this system".to_owned())
    }

    #[cfg(unix)]
    fn stop(&mut self, pid: u32) -> Result<(), String> {
        let pid = libc::pid_t::try_from(pid).map_err(|error| error.to_string())?;
        // SAFETY: a signal to one process id, checked just before as the helper; no memory shared.
        if unsafe { libc::kill(pid, libc::SIGTERM) } == 0 {
            Ok(())
        } else {
            Err(std::io::Error::last_os_error().to_string())
        }
    }

    #[cfg(not(unix))]
    fn stop(&mut self, _pid: u32) -> Result<(), String> {
        Err("not stopped on this system".to_owned())
    }
}

/// The helpers on record in `folder` stopped, for the bundled tool this build carries.
pub fn stop_here(folder: &Path) {
    if let Some((runtime, cli)) = crate::local_eval::bundled_runtime_and_tool() {
        stop_recorded(folder, &runtime, &cli, &mut ThisComputer);
    }
}

/// `start` run, and any helper it started put on record in `folder`.
pub fn noting<T>(folder: &Path, start: impl FnOnce() -> T) -> T {
    let places = crate::local_eval::bundled_runtime_and_tool();
    let before = places.as_ref().and_then(|_| ThisComputer.list().ok());
    let answer = start();
    if let (Some((runtime, cli)), Some(before)) = (places, before) {
        match ThisComputer.list() {
            Ok(after) => note_started(folder, &before, &after, &runtime, &cli),
            Err(error) => {
                log::warn!("[scv1 move] the sign-in helpers can't be looked for: {error}")
            }
        }
    }
    answer
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::PathBuf;

    struct Listed {
        running: Vec<(u32, String)>,
        stopped: Vec<u32>,
    }

    impl Processes for Listed {
        fn list(&mut self) -> Result<Vec<(u32, String)>, String> {
            Ok(self.running.clone())
        }
        fn stop(&mut self, pid: u32) -> Result<(), String> {
            self.stopped.push(pid);
            self.running.retain(|(running, _)| *running != pid);
            Ok(())
        }
    }

    /**
    FOUND ON A MAC: after a failed move put the earlier OpenBot back through the bundled tool, the
    sign-in helper it started kept running after Quit. The one put-back started is on record by its
    id, and stopped by exactly that id later; the tool itself, a helper running before, another
    runtime's script of the same name, and an id now held by something else are never stopped.
    */
    #[test]
    fn the_helper_the_put_back_started_is_stopped_by_its_id() {
        let folder = std::env::temp_dir().join(format!("put-back-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&folder).unwrap();
        let bundle = PathBuf::from("/Applications/Open Bot.app/Contents/Resources/cli-bundle");
        let runtime = bundle.join("runtime").join("node");
        let cli = bundle.join("cli");
        let helper = |pid: u32| {
            (
                pid,
                format!(
                    "{} {}/dist/{SCRIPT} --port 0",
                    runtime.display(),
                    cli.display()
                ),
            )
        };
        let before = vec![helper(11)];
        let tool = (
            12,
            format!(
                "{} {}/index.js local start",
                runtime.display(),
                cli.display()
            ),
        );
        let other = (13, format!("/usr/local/bin/node /tmp/{SCRIPT}"));
        let after = vec![helper(11), helper(4242), tool.clone(), other.clone()];
        note_started(&folder, &before, &after, &runtime, &cli);

        let mut here = Listed {
            running: after.clone(),
            stopped: Vec::new(),
        };
        stop_recorded(&folder, &runtime, &cli, &mut here);
        // Its id since taken by something else: never stopped.
        note_started(&folder, &[], &[helper(5151)], &runtime, &cli);
        let mut reused = Listed {
            running: vec![(5151, "/usr/bin/sleep 100".to_owned())],
            stopped: Vec::new(),
        };
        stop_recorded(&folder, &runtime, &cli, &mut reused);
        println!(
            "stopped {:?}; reused id stopped {:?}",
            here.stopped, reused.stopped
        );
        assert_eq!(
            here.stopped,
            [4242],
            "the helper put-back started kept running"
        );
        assert!(reused.stopped.is_empty(), "{:?}", reused.stopped);
        assert!(!folder.join(FILE).exists(), "the record stayed once done");
        std::fs::remove_dir_all(&folder).unwrap();
    }

    /**
    A Quit that put the earlier OpenBot back leaves its helper running, so the earlier OpenBot works
    once this app is closed: the next start stops it. A Quit with no put-back in it stops it.
    */
    #[test]
    fn a_quit_that_put_the_earlier_openbot_back_leaves_its_helper() {
        let folder = std::env::temp_dir().join(format!("put-back-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&folder).unwrap();
        let runtime =
            PathBuf::from("/Applications/OpenBot.app/Contents/Resources/cli-bundle/runtime/node");
        let cli = PathBuf::from("/Applications/OpenBot.app/Contents/Resources/cli-bundle/cli");
        let helper = (
            4242,
            format!("{} {}/{SCRIPT}", runtime.display(), cli.display()),
        );
        note_started(&folder, &[], std::slice::from_ref(&helper), &runtime, &cli);
        let mut put_back = Listed {
            running: vec![helper.clone()],
            stopped: Vec::new(),
        };
        at_quit(&folder, true, &runtime, &cli, &mut put_back);
        let mut next = Listed {
            running: vec![helper],
            stopped: Vec::new(),
        };
        at_quit(&folder, false, &runtime, &cli, &mut next);
        println!(
            "quit with a put-back stopped {:?}; without one {:?}",
            put_back.stopped, next.stopped
        );
        assert!(
            put_back.stopped.is_empty(),
            "stopped at the Quit that put it back"
        );
        assert_eq!(next.stopped, [4242]);
        std::fs::remove_dir_all(&folder).unwrap();
    }
}
