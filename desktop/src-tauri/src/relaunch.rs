/*!
Opening OpenBot again on a Mac once this OpenBot has exited, the way Sparkle and Squirrel.Mac
relaunch an app they updated: a helper outside the app waits for the app's process to end, then
asks LaunchServices to open the installed bundle, as a click in the Dock or Finder would.

Before, every restart (the update's, Restart from the stuck window's alert, and opening again for a
launch made while OpenBot quit) went through Tauri's `process::restart`, which runs `open -n` on the
bundle while the old process is still running, then exits. `-n` asks for a second instance, so the
Dock gave the new OpenBot a tile of its own beside the one kept in the Dock, and the two stayed
apart until the person quit the new one and opened OpenBot from the Dock again. Opening the bundle
only after the old process is gone, without `-n`, is an ordinary launch: the Dock puts it on the
tile it already has.
*/

use std::ffi::OsString;
use std::path::Path;

/**
The script that opens the bundle once the process `$1` has exited: it waits for the process to end,
then (at most five seconds) for LaunchServices to stop listing it as running, since `open` on a
bundle LaunchServices still sees running brings that one forward instead of starting it. Then it
ejects the disk image `$2` when there is one (the one a moved OpenBot came on), and runs `$3` (the
opener) with the rest of its arguments. The paths are arguments, never part of the script, so no
name can change what it runs.

The one helper every relaunch goes through: an update's restart, Restart, and the moved app after
Move to Applications. LetsMove relaunches a moved app the same way, a shell that waits on the old
process with `kill -0`, then `open`s the new path.
*/
const OPEN_ONCE_EXITED: &str = r#"pid=$1; eject=$2; opener=$3; shift 3
while kill -0 "$pid" 2>/dev/null; do sleep 0.1; done
tries=0
while [ "$tries" -lt 50 ] && [ -x /usr/bin/lsappinfo ] && [ -n "$(/usr/bin/lsappinfo find pid="$pid" 2>/dev/null)" ]; do
  sleep 0.1; tries=$((tries + 1))
done
if [ -n "$eject" ]; then /usr/bin/hdiutil detach -quiet "$eject" || /usr/bin/hdiutil detach -quiet -force "$eject"; fi
exec "$opener" "$@""#;

/**
What the opener is given: the bundle, and after `--args` the arguments the new OpenBot starts with.
Never `-n`: that asks LaunchServices for another instance, which the Dock shows on a tile of its own.
*/
pub fn open_arguments(bundle: &Path, args: &[OsString]) -> Vec<OsString> {
    let mut opened = vec![bundle.as_os_str().to_owned()];
    if !args.is_empty() {
        opened.push("--args".into());
        opened.extend(args.iter().cloned());
    }
    opened
}

/**
Start what opens `bundle` with `opener` (`/usr/bin/open` for the app) once the process `pid` has
exited (`OPEN_ONCE_EXITED`). The caller then exits. The helper is in a process group of its own,
with nothing of this process's input or output, so nothing this process's exit does reaches it.
*/
pub fn open_once_exited(
    pid: u32,
    bundle: &Path,
    args: &[OsString],
    opener: &Path,
) -> std::io::Result<std::process::Child> {
    open_once_exited_ejecting(pid, bundle, args, None, opener)
}

/// `open_once_exited`, ejecting the disk image `eject` (when there is one) once the process has
/// exited and before the bundle opens: for the app Move to Applications moved off it.
pub fn open_once_exited_ejecting(
    pid: u32,
    bundle: &Path,
    args: &[OsString],
    eject: Option<&Path>,
    opener: &Path,
) -> std::io::Result<std::process::Child> {
    let mut command = std::process::Command::new("/bin/sh");
    command
        // Not inside the bundle the update just replaced, nor on the disk image to eject.
        .current_dir("/")
        .arg("-c")
        .arg(OPEN_ONCE_EXITED)
        .arg("openbot-relaunch")
        .arg(pid.to_string())
        .arg(eject.unwrap_or(Path::new("")))
        .arg(opener)
        .args(open_arguments(bundle, args))
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null());
    #[cfg(unix)]
    std::os::unix::process::CommandExt::process_group(&mut command, 0);
    command.spawn()
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;
    use std::path::PathBuf;
    use std::time::{Duration, Instant};

    /// A folder of its own for one test, removed when it ends.
    struct Scratch(PathBuf);

    impl Scratch {
        fn new(name: &str) -> Self {
            let folder = std::env::temp_dir()
                .join(format!("openbot-relaunch-{name}-{}", std::process::id()));
            let _ = std::fs::remove_dir_all(&folder);
            std::fs::create_dir_all(&folder).unwrap();
            Self(folder.canonicalize().unwrap())
        }

        fn path(&self) -> &Path {
            &self.0
        }
    }

    impl Drop for Scratch {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    fn wait_for(what: &str, mut done: impl FnMut() -> bool) {
        let until = Instant::now() + Duration::from_secs(20);
        while !done() {
            assert!(Instant::now() < until, "timed out waiting for {what}");
            // exact-wait: a test polls its own scratch folder files.
            std::thread::sleep(Duration::from_millis(50));
        }
    }

    /// A stand-in for `open` that writes the arguments it was given, one to a line.
    fn recording_opener(dir: &Path, record: &Path) -> PathBuf {
        let opener = dir.join("opener");
        std::fs::write(
            &opener,
            format!(
                "#!/bin/sh\nfor arg in \"$@\"; do printf '%s\\n' \"$arg\"; done > '{}.part'\nmv '{0}.part' '{0}'\n",
                record.display()
            ),
        )
        .unwrap();
        use std::os::unix::fs::PermissionsExt as _;
        std::fs::set_permissions(&opener, std::fs::Permissions::from_mode(0o755)).unwrap();
        opener
    }

    /**
    The installed bundle is opened only once the OpenBot that asked has exited, with the bundle's own
    path and never `-n`; the arguments the new OpenBot starts with follow `--args`. Before, the
    restart ran `open -n` on the bundle while the old OpenBot was still running.
    */
    #[test]
    fn the_installed_bundle_opens_only_after_this_openbot_exits_and_never_as_a_new_instance() {
        let dir = Scratch::new("waits");
        let bundle = dir.path().join("Applications").join("OpenBot.app");
        let cases: [(Vec<OsString>, Vec<String>); 2] = [
            (vec![], vec![bundle.display().to_string()]),
            (
                vec![OsString::from("--opened-after-quit")],
                vec![
                    bundle.display().to_string(),
                    "--args".into(),
                    "--opened-after-quit".into(),
                ],
            ),
        ];
        for (args, expected) in cases {
            let record = dir.path().join("opened");
            let _ = std::fs::remove_file(&record);
            let opener = recording_opener(dir.path(), &record);
            // The OpenBot that is restarting.
            let mut running = std::process::Command::new("/bin/sleep")
                .arg("30")
                .spawn()
                .unwrap();
            let mut helper = open_once_exited(running.id(), &bundle, &args, &opener).unwrap();
            // exact-wait: a test gives its own helper process time.
            std::thread::sleep(Duration::from_millis(600));
            assert!(!record.exists(), "nothing opens while the old OpenBot runs");
            running.kill().unwrap();
            running.wait().unwrap();
            assert!(helper.wait().unwrap().success());
            wait_for("the opener", || record.exists());
            let opened: Vec<String> = std::fs::read_to_string(&record)
                .unwrap()
                .lines()
                .map(str::to_owned)
                .collect();
            assert_eq!(opened, expected);
            assert!(!opened.iter().any(|arg| arg == "-n"));
        }
    }

    /**
    On a real Mac, through the real `/usr/bin/open` and LaunchServices: a test app's first instance
    runs, the helper is started for it, and the first instance then exits. The second instance starts
    only after the first has gone, and LaunchServices never lists two instances of the bundle at once,
    which is what put a second OpenBot tile in the Dock. The test app is a background-only bundle in
    a temporary folder, so it shows nothing in the Dock while it runs.
    */
    #[cfg(target_os = "macos")]
    #[test]
    fn launchservices_opens_one_instance_after_the_old_one_exits() {
        use std::os::unix::fs::PermissionsExt as _;
        let dir = Scratch::new("launchservices");
        let id = format!("ai.copilotkit.openbot.relaunch-test.{}", std::process::id());
        let bundle = dir.path().join("Relaunch Test.app");
        let macos = bundle.join("Contents").join("MacOS");
        std::fs::create_dir_all(&macos).unwrap();
        std::fs::write(
            bundle.join("Contents").join("Info.plist"),
            format!(
                r#"<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>CFBundleIdentifier</key><string>{id}</string>
<key>CFBundleExecutable</key><string>run</string>
<key>CFBundleName</key><string>Relaunch Test</string>
<key>CFBundlePackageType</key><string>APPL</string>
<key>LSBackgroundOnly</key><true/>
</dict></plist>"#
            ),
        )
        .unwrap();
        // Each instance notes when it starts and its process id, then runs until told to stop, or
        // until the test's folder is gone, so a failed test leaves nothing running.
        let log = dir.path().join("log");
        let stop = dir.path().join("stop");
        std::fs::write(
            macos.join("run"),
            format!(
                "#!/bin/sh\necho \"start $$\" >> '{log}'\nwhile [ ! -e '{stop}' ] && [ -d '{dir}' ]; do sleep 0.1; done\necho \"exit $$\" >> '{log}'\n",
                log = log.display(),
                stop = stop.display(),
                dir = dir.path().display()
            ),
        )
        .unwrap();
        std::fs::set_permissions(macos.join("run"), std::fs::Permissions::from_mode(0o755))
            .unwrap();
        let lines = || {
            std::fs::read_to_string(&log)
                .unwrap_or_default()
                .lines()
                .map(str::to_owned)
                .collect::<Vec<_>>()
        };
        let instances = || {
            let listed = std::process::Command::new("/usr/bin/lsappinfo")
                .args(["list"])
                .output()
                .unwrap();
            String::from_utf8_lossy(&listed.stdout)
                .matches(&format!("bundleID=\"{id}\""))
                .count()
        };

        assert!(std::process::Command::new("/usr/bin/open")
            .arg(&bundle)
            .status()
            .unwrap()
            .success());
        wait_for("the first instance", || lines().len() == 1);
        let first: u32 = lines()[0].split(' ').nth(1).unwrap().parse().unwrap();

        let mut helper = open_once_exited(first, &bundle, &[], Path::new("/usr/bin/open")).unwrap();
        std::thread::sleep(Duration::from_millis(600));
        assert_eq!(
            lines().len(),
            1,
            "nothing opens while the first instance runs"
        );

        // The first instance exits; the second must start only after it, and stay the only one.
        std::fs::write(&stop, "").unwrap();
        wait_for("the first instance to exit", || {
            lines().iter().any(|l| l == &format!("exit {first}"))
        });
        std::fs::remove_file(&stop).unwrap();
        let started_again = |l: &String| l.starts_with("start ") && *l != format!("start {first}");
        let mut most = 0;
        let until = Instant::now() + Duration::from_secs(20);
        while !lines().iter().any(started_again) {
            most = most.max(instances());
            assert!(
                Instant::now() < until,
                "the second instance never started: {:?}",
                lines()
            );
            // exact-wait: a test polls its own test app's log.
            std::thread::sleep(Duration::from_millis(50));
        }
        assert!(helper.wait().unwrap().success());
        most = most.max(instances());
        let order = lines();
        let exited = order
            .iter()
            .position(|l| l == &format!("exit {first}"))
            .unwrap();
        let second = order.iter().position(started_again).unwrap();
        assert!(
            exited < second,
            "the second started before the first exited: {order:?}"
        );
        assert!(most <= 1, "LaunchServices listed {most} instances at once");

        // Stop the second instance, and leave nothing running.
        std::fs::write(&stop, "").unwrap();
        wait_for("the second instance to exit", || {
            lines().iter().filter(|l| l.starts_with("exit ")).count() == 2
        });
        wait_for("LaunchServices to forget the test app", || instances() == 0);
    }
}
