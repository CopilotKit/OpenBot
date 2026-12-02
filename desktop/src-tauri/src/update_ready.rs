/*!
Getting an announced OpenBot release ready while this version keeps running.

THE PROBLEM. An update did all its work after the Update click, with OpenBot down: the back end's
update, then OpenBot's own image pulls (up to 1.1 GB when every image changed, see `upgrade`), then
the start. Measured on Windows, 0.3.4 to 1.0.0 took 3 min 34 s from the click to OpenBot.

WHAT THIS DOES. As soon as the update feed names a newer release (`app_update`), it downloads that
release's images into the engines they will run on, in the background: OpenBot's own into the
container engine, where the upgrade's pull finds them (`pull_metrics::pull_image` skips an image the
engine has), and the back end's into its k3d node, where `local update` and OpenBot's download
before it find them (`local_images`). The Update click then costs the stop, the backup, the
migrations and the start. Desktop updaters stage an update this way: Sparkle downloads it silently
and installs it when the person says (`SUAutomaticallyUpdate`), and Tauri's updater splits
`download` from `install` for the same reason.

WHICH IMAGES. Each release publishes every image the app may pull for it as `desktop-images.json`
(`release_images`), with the back end release its CLI installs. Of those, only the ones this
installation runs: for each image its last install pulled that it still runs
(`preparation::images_it_runs`, which leaves out the ChatGPT plan's image unless it is on that
plan), the release's image of the same repository; and, when the back end's release changes, for each
repository the bundled CLI pulls into the node (`local_eval::bundled_cli_images`), the release's.
An image the release adds under a new repository is left to the update, as before.

WHAT IT NEVER DOES. It never starts, stops or restarts anything: it pulls into an engine and a node
that are running, and only adds images, so nothing that runs changes. It pulls one image at a time,
and stops before the next whenever something the person started needs the engine (a Start, a Stop,
the Update click, Quit). A build that does not update itself never gets here
(`app_update::Feed::of`). A person who never updates keeps unused images, and the next release's
download takes the back end's pin off them (`local_images::unpin_ready_for_other`).

DISK. Before anything downloads, the engine's disk is measured as the back end's setup measures it
(`local_eval::engine_disk`), and the computer's own drive under the engine's disk (`computer_free`).
An image takes about `ON_DISK` times its download. After it, the engine keeps `KEEP_FREE_PERCENT`
of its disk free, the line where the kubelet starts removing images no container runs, and the
download takes at most half of what the computer's drive has free. Short of either, nothing
downloads, the log says why, and the update downloads the images as it always did.

AN INSTALLATION BEHIND THE APP. The app often updates itself at launch, before OpenBot runs, so
nothing above had a chance: the app is then the release the feed names, and its installation is
still on the one before, which the next Start moves (`upgrade::due`) and whose images that Start
pulled with nobody able to use OpenBot. On 2026-11-10 a Mac moved from v1.0.0 to v1.0.1 that way:
4.5 minutes of the back end's setup, then 4 more of the update's pulls, one after the other. So the
app's own release is got ready the same way for an installation behind it (`behind`), as soon as
its engine answers, whether OpenBot runs or not: during sign-in, the back end's setup, or the wait
for an engine with room. It pulls OpenBot's images only; the back end's setup pulls its own.

Its download never takes the engine below the 40 GiB free the back end's setup checks for
(`local_eval::MIN_ENGINE_FREE_DISK_BYTES`, `Ahead::keep_free`), counted with `ON_DISK` and against
the computer's drive as well, so a setup that would pass its check without the download still does.
While the engine has less than that, nothing downloads, and the update pulls the images as before.

KEPT FOR THE UPDATE. A container engine never removes an image by itself. The back end's kubelet
does, from 85% used, so the node's images are pinned (`local_images::download_ahead`).

HOW OFTEN. Each try looks the release's images up in their registries, and may start a container
to measure the disk, so a try comes only when it can change something (`Pacer`). Once a release is
ready, nothing is tried for it again until the feed names another; one that is short of room or
would not download is tried again after a wait that doubles to an hour; and the disk measured is
kept until what the engine holds changes (`DiskMeasure`). In 1.2.7 an idle OpenBot tried every
five minutes, ready or not, and every minute while behind, about 400 registry lookups an hour.

NOT NOW. A version this person said Not now to is not downloaded in the background either, until
the feed names a newer one or they check for updates and are told of it again
(`app_update::Known::to_get_ready`).
*/

use std::sync::Mutex;
use std::time::{Duration, Instant};

use semver::Version;
use serde::Deserialize;

use crate::engine::Address;
use crate::local_eval::Disk;
use crate::local_images::{self, CliImages, Limits, Node};

/// The release asset that names every image the app may pull for it (`release_images`).
pub const LIST: &str = "desktop-images.json";

/// An image takes about this many times its download on disk: its layers unpacked are two to three
/// times their compressed size, and containerd keeps the compressed download beside them.
pub const ON_DISK: u64 = 4;

/// The share of the engine's disk that stays free after the download: below 15% free the kubelet
/// removes the images no container runs (`imageGCHighThresholdPercent` 85), the line
/// `local_eval` checks a back end's start against too.
pub const KEEP_FREE_PERCENT: u64 = 15;

/// What an image counts as when its registry does not say its size: more than any image OpenBot
/// or the back end pulls (the largest, the computer's, is 451 MB).
pub const UNKNOWN_SIZE: u64 = 1 << 30;

/// A release's `desktop-images.json`.
#[derive(Clone, Debug, Deserialize, PartialEq, Eq)]
pub struct Announced {
    /// The OpenBot release, `v1.0.1`.
    pub openbot: String,
    /// The back end release its CLI installs.
    pub intelligence: String,
    /// Every image the app may pull for the release.
    pub images: Vec<String>,
}

/// Where `repository` publishes the list for `version`. `deployment::get` asks
/// downloads.copilotkit.ai's copy first, and GitHub when that fails.
pub fn list_url(repository: &str, version: &Version) -> String {
    format!("https://github.com/{repository}/releases/download/v{version}/{LIST}")
}

/// The list `body` says, when it is the list for `version`.
pub fn read_list(body: &[u8], version: &Version) -> Result<Announced, String> {
    let list: Announced = serde_json::from_slice(body)
        .map_err(|error| format!("{LIST} for v{version} is not readable: {error}"))?;
    if list.openbot != format!("v{version}") {
        return Err(format!(
            "{LIST} for v{version} is the list for {}",
            list.openbot
        ));
    }
    Ok(list)
}

/// A test feed's list (`app_update::TEST_FEED`): its folder's `desktop-images.json`, for whichever
/// build it was made from. An internal build's names its commit's images, not a release tag.
pub fn read_test_list(folder: &std::path::Path) -> Result<Announced, String> {
    let file = folder.join(LIST);
    let body = std::fs::read(&file)
        .map_err(|error| format!("could not read {}: {error}", file.display()))?;
    serde_json::from_slice(&body)
        .map_err(|error| format!("{} is not readable: {error}", file.display()))
}

/// An image's registry and repository, as an engine reads its name.
fn repository(image: &str) -> Option<(String, String)> {
    let reference = crate::registry::parse_reference(image)?;
    Some((reference.host, reference.repository))
}

/// OpenBot's images in `list` that this installation runs: for each image it pulled last
/// (`installed`), the list's image of the same repository.
pub fn openbot_images(installed: &[String], list: &Announced) -> Vec<String> {
    let mut found: Vec<String> = Vec::new();
    for image in installed {
        let Some(wanted) = repository(image) else {
            continue;
        };
        for next in &list.images {
            if repository(next).as_ref() == Some(&wanted) && !found.contains(next) {
                found.push(next.clone());
            }
        }
    }
    found
}

/// The back end images in `list` that the update pulls into the node, by the repositories the CLI
/// this app runs pulls (`current`). None when the list's back end release is the one `current`
/// installs, since the update then changes no back end image.
pub fn back_end_images(current: &CliImages, list: &Announced) -> Option<CliImages> {
    if list.intelligence == current.release {
        return None;
    }
    let tagged: Vec<String> = current
        .tagged
        .iter()
        .filter(|named| {
            list.images
                .contains(&format!("{named}:{}", list.intelligence))
        })
        .cloned()
        .collect();
    let repositories: Vec<_> = current.fixed.iter().filter_map(|f| repository(f)).collect();
    let fixed: Vec<String> = list
        .images
        .iter()
        .filter(|image| {
            image.contains('@') && repository(image).is_some_and(|r| repositories.contains(&r))
        })
        .cloned()
        .collect();
    (!tagged.is_empty() || !fixed.is_empty()).then(|| CliImages {
        release: list.intelligence.clone(),
        fixed,
        tagged,
    })
}

/// Bytes as GB to one decimal, for the log.
fn gb(bytes: u64) -> String {
    format!("{:.1} GB", bytes as f64 / 1e9)
}

/**
Whether a download of `download` bytes fits: `ON_DISK` times it leaves `KEEP_FREE_PERCENT` of the
engine's disk free, and takes at most half of what the computer's drive under it has free, when
that is a separate drive (`computer_free`). Why not, for the log.
*/
pub fn room(download: u64, engine: Disk, computer_free: Option<u64>) -> Result<(), String> {
    if download == 0 {
        return Ok(());
    }
    let needed = download.saturating_mul(ON_DISK);
    let left = engine.free.checked_sub(needed);
    let engine_fits = left.is_some_and(|left| {
        u128::from(left) * 100 >= u128::from(engine.size) * u128::from(KEEP_FREE_PERCENT)
    });
    if !engine_fits {
        return Err(format!(
            "it takes about {} on disk, and the engine has {} free of {}, of which it keeps {KEEP_FREE_PERCENT}% free",
            gb(needed),
            gb(engine.free),
            gb(engine.size)
        ));
    }
    if let Some(free) = computer_free.filter(|free| needed > free / 2) {
        return Err(format!(
            "it takes about {} on disk, more than half of the {} this computer's drive has free",
            gb(needed),
            gb(free)
        ));
    }
    Ok(())
}

/**
Whether a download of `download` bytes leaves `keep_free` bytes free: `ON_DISK` times it, taken from
the engine's disk and from the computer's drive under it when that is measured. Nothing to keep
always fits. Why not, for the log.
*/
pub fn keeps_free(
    download: u64,
    engine: Disk,
    computer_free: Option<u64>,
    keep_free: u64,
) -> Result<(), String> {
    if download == 0 || keep_free == 0 {
        return Ok(());
    }
    let needed = download.saturating_mul(ON_DISK);
    let free = computer_free.map_or(engine.free, |drive| drive.min(engine.free));
    if free
        .checked_sub(needed)
        .is_some_and(|left| left >= keep_free)
    {
        return Ok(());
    }
    Err(format!(
        "it takes about {} on disk, and with {} free that leaves less than the {} the backend's setup needs",
        gb(needed),
        gb(free),
        gb(keep_free)
    ))
}

/**
The release an installation in `root` moves to at its next Start because it is behind this app
(`upgrade::due`), when that release's images can be got ready ahead: one with a version number, so
it publishes `desktop-images.json`. None when nothing is due, when the installation is newer than
the app, or for an internal build, named after its commit.
*/
pub fn behind(root: &std::path::Path, own: &crate::upgrade::Own) -> Option<Version> {
    let planned = crate::upgrade::due(root, own)?;
    Version::parse(planned.to.strip_prefix('v').unwrap_or(&planned.to)).ok()
}

/**
Free space on the computer's own drive under the engine's disk, when the engine keeps its disk in a
file there that grows as images arrive: on Windows the drive WSL keeps Podman's machine disk on
(`windows::podman_machine_drive`, as the back end's start checks it), and on a Mac the volume of the
home folder, where Docker Desktop and Podman keep their machine's disk. A machine disk of a terabyte
says nothing of the drive it lives on. None elsewhere, or when it cannot be read.
*/
pub fn computer_free(address: &Address) -> Option<u64> {
    #[cfg(target_os = "windows")]
    {
        if address.engine != crate::engine::Engine::Podman {
            return None;
        }
        let connection = address
            .connection
            .clone()
            .or_else(|| address.pin().ok().and_then(|pinned| pinned.connection))?;
        crate::windows::podman_machine_drive(crate::acquire::machine_of(&connection))
            .map(|drive| drive.free)
    }
    #[cfg(target_os = "macos")]
    {
        let _ = address;
        crate::windows::mac_drive().map(|drive| drive.free)
    }
    #[cfg(not(any(target_os = "windows", target_os = "macos")))]
    {
        let _ = address;
        None
    }
}

/// What getting a release ready needs from the app around it.
pub struct Ahead<'a> {
    /// The release being got ready.
    pub version: &'a Version,
    /// Its `desktop-images.json`.
    pub list: &'a Announced,
    /// The engine OpenBot runs on.
    pub engine: &'a Address,
    /// The images this installation's last install pulled.
    pub installed: &'a [String],
    /// The back end's node, and what the CLI this app runs pulls into it, when the installation
    /// has a local back end.
    pub back_end: Option<(&'a Node<'a>, &'a CliImages)>,
    /// The engine's disk (`local_eval::engine_disk`).
    pub disk: &'a dyn Fn() -> Option<Disk>,
    /// The computer's drive under it (`computer_free`).
    pub computer_free: &'a dyn Fn() -> Option<u64>,
    pub limits: Limits,
    /// Bytes the download must leave free (`keeps_free`): the back end's 40 GiB for an
    /// installation behind the app, whose back end may be setting up meanwhile, and 0 otherwise.
    pub keep_free: u64,
}

/// How a try at getting a release ready ended.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Outcome {
    /// Every image the update pulls is here.
    Ready,
    /// The disk is short, or could not be measured, and nothing was downloaded. Why, for the log.
    Skipped(String),
    /// Something the person started needs the engine: stopped before the next image.
    Stopped,
    /// Something could not be downloaded or read. What arrived is kept; the next try goes on.
    NotYet(String),
}

/**
Download what `ahead`'s release needs that is not here yet, one image at a time, OpenBot's first.
`stop` is asked before each image and while the back end's download runs. `progress` hears the bytes
arrived of the bytes there are to download, after each image and as the back end's arrive.
*/
pub fn get_ready(
    ahead: &Ahead,
    stop: &dyn Fn() -> bool,
    progress: &mut dyn FnMut(u64, u64),
) -> Outcome {
    let present =
        |image: &str| crate::preparation::image_present(ahead.engine, image).unwrap_or(false);
    let openbot: Vec<String> = openbot_images(ahead.installed, ahead.list)
        .into_iter()
        .filter(|image| !present(image))
        .collect();
    let release = ahead.version.to_string();
    let back_end = ahead.back_end.map(|(node, current)| {
        let images = back_end_images(current, ahead.list);
        // Only this release's images keep their pin: one the app has since updated to runs, and
        // one a newer release replaced never will.
        local_images::unpin_ready_for_other(
            node,
            images.as_ref().map(|_| release.as_str()),
            ahead.limits,
        );
        (node, images)
    });
    let back_end = back_end.and_then(|(node, images)| Some((node, images?)));

    let sizes: Vec<u64> = openbot
        .iter()
        .map(|image| {
            crate::registry::image_layers(image, crate::registry::host_architecture())
                .map_or(UNKNOWN_SIZE, |layers| {
                    layers.iter().map(|layer| layer.size).sum()
                })
        })
        .collect();
    let back_end_bytes = match &back_end {
        Some((node, images)) => match local_images::missing_bytes(node, images, ahead.limits) {
            Some(bytes) => bytes,
            None => {
                return Outcome::NotYet(
                    "the backend is not running, or its new images could not be read".into(),
                )
            }
        },
        None => 0,
    };
    let total = sizes.iter().sum::<u64>() + back_end_bytes;
    if total > 0 {
        let Some(disk) = (ahead.disk)() else {
            return Outcome::Skipped("the engine's free disk could not be measured".into());
        };
        let computer = (ahead.computer_free)();
        if let Err(why) = room(total, disk, computer)
            .and_then(|()| keeps_free(total, disk, computer, ahead.keep_free))
        {
            return Outcome::Skipped(why);
        }
        progress(0, total);
    }

    let mut done = 0;
    for (image, size) in openbot.iter().zip(&sizes) {
        if stop() {
            return Outcome::Stopped;
        }
        log::info!("[update ready] downloading {image} for {release}");
        if let Err(problem) = crate::pull_metrics::pull_image(ahead.engine, image, |_| {}, |_| {}) {
            return Outcome::NotYet(format!(
                "{image} did not download: {}",
                problem.detail.unwrap_or(problem.said)
            ));
        }
        done += size;
        progress(done, total);
    }
    if let Some((node, images)) = &back_end {
        if stop() {
            return Outcome::Stopped;
        }
        let before = done;
        let downloaded = local_images::download_ahead(
            node,
            images,
            &release,
            ahead.limits,
            stop,
            &mut |download| {
                // What the node held of these images before this try is not this try's progress.
                let held = download.total.saturating_sub(back_end_bytes);
                let arrived = download.done.saturating_sub(held).min(back_end_bytes);
                progress(before + arrived, total);
            },
        );
        match downloaded {
            Ok(local_images::Done::Downloaded | local_images::Done::NothingToDo) => {}
            Ok(local_images::Done::Unavailable) => {
                return Outcome::NotYet("the backend's node could not be reached".into())
            }
            Err(local_images::Stop::Cancelled) => return Outcome::Stopped,
            Err(local_images::Stop::Stalled) => {
                return Outcome::NotYet("the backend's images stopped arriving".into())
            }
            Err(local_images::Stop::TooLong) => {
                return Outcome::NotYet("the backend's images took too long".into())
            }
        }
    }

    if let Some(missing) = openbot.iter().find(|image| !present(image)) {
        return Outcome::NotYet(format!("{missing} is still missing"));
    }
    if let Some((node, images)) = &back_end {
        if local_images::missing_bytes(node, images, ahead.limits) != Some(0) {
            return Outcome::NotYet("some of the backend's images are still missing".into());
        }
    }
    Outcome::Ready
}

/// The longest wait between tries at getting a release ready that did not get it ready.
pub const RETRY_CAP: Duration = Duration::from_secs(60 * 60);

/// How soon the next try at getting this app's own release ready comes while it is due and its
/// engine does not answer yet, or is busy: it may answer at any moment of sign-in or the back
/// end's setup. Asking whether it answers looks nothing up and starts no container.
pub const BEHIND_TICK: Duration = Duration::from_secs(15);

/// The first wait after a try at getting this app's own release ready that measured the engine
/// short of room, or could not download.
pub const BEHIND_RETRY: Duration = Duration::from_secs(60);

/**
When the thread that gets releases ready tries again, for one release (`target`: a version and the
installation it is for). Every try looks the release's images up in their registries, and may
start a container to measure the engine's disk, so a try comes only when one can change something.

- READY: nothing is tried again for it. What `get_ready` put in the engine and the node stays
  there; the update pulls anything that went missing since, as it always did. The next try is for
  another target: the feed names another version, or OpenBot runs from another folder.
- SKIPPED OR NOT YET (no room, or something would not download): tried again after a wait that
  doubles from `first` up to `RETRY_CAP`, with jitter (`Backoff`), so computers that failed together
  do not ask again together. Another target, a try that gets it ready, or somebody asking about
  updates (`hurry`) starts again from `first`.
- STOPPED (something the person started needed the engine): tried again `stopped` later, the wait
  unchanged, since the try itself changed nothing.

The time is given (`now`), so a test runs hours of it in no time.
*/
pub struct Pacer<T> {
    target: Option<T>,
    ready: bool,
    due: Option<Instant>,
    backoff: crate::backoff::Backoff,
    stopped: Duration,
}

impl<T: PartialEq + Clone> Pacer<T> {
    pub fn new(first: Duration, stopped: Duration) -> Self {
        Self {
            target: None,
            ready: false,
            due: None,
            backoff: crate::backoff::Backoff::new(first, RETRY_CAP),
            stopped,
        }
    }

    /// Whether a try at `target` is due at `now`. A target other than the last one starts over.
    pub fn due(&mut self, target: &T, now: Instant) -> bool {
        if self.target.as_ref() != Some(target) {
            self.target = Some(target.clone());
            self.ready = false;
            self.due = None;
            self.backoff.reset();
        }
        !self.ready && self.due.is_none_or(|due| now >= due)
    }

    /// What the try at `now` came to.
    pub fn tried(&mut self, outcome: &Outcome, now: Instant) {
        match outcome {
            Outcome::Ready => {
                self.ready = true;
                self.due = None;
                self.backoff.reset();
            }
            Outcome::Stopped => self.due = Some(now + self.stopped),
            Outcome::Skipped(_) | Outcome::NotYet(_) => {
                self.due = Some(now + self.backoff.next_wait());
            }
        }
    }

    /// Somebody asked about updates: the next try comes at once, from the first step again.
    pub fn hurry(&mut self) {
        self.due = None;
        self.backoff.reset();
    }

    /// How long until the next try is due. None when nothing is due.
    pub fn wait(&self, now: Instant) -> Option<Duration> {
        if self.ready {
            return None;
        }
        self.due.map(|due| due.saturating_duration_since(now))
    }
}

/**
One wake of the thread for one release: a try at `target` (`try_`), when there is one and `pacer`
says it is due. `try_` gives the try's outcome, or how soon to wake again when it could not try now.
How soon the thread should wake again for it; None when nothing is due.
*/
pub fn wake<T: PartialEq + Clone>(
    pacer: &mut Pacer<T>,
    target: Option<T>,
    now: Instant,
    try_: impl FnOnce(&T) -> Result<Outcome, Duration>,
) -> Option<Duration> {
    let target = target?;
    if !pacer.due(&target, now) {
        return pacer.wait(now);
    }
    match try_(&target) {
        Ok(outcome) => {
            pacer.tried(&outcome, now);
            pacer.wait(now)
        }
        Err(wait) => Some(wait),
    }
}

/**
The engine's disk as last measured, kept while what the engine holds stays the same. Measuring
starts a container (`local_eval::engine_disk`), and a try that finds the disk short of room
measured it again every time, though nothing on it had changed. What fills or frees an engine's disk
is an image pulled or removed, or a container started or stopped (OpenBot's Start, Stop and update,
the back end's setup), and each of those changes what it holds (`engine_contents`). An engine that
does not say what it holds is measured every time, as before.
*/
#[derive(Default)]
pub struct DiskMeasure {
    kept: Mutex<Option<(String, Disk)>>,
}

impl DiskMeasure {
    /// The disk of an engine that holds `contents` now: the one measured last, when it held the
    /// same then, or one `measure` measures now.
    pub fn of(
        &self,
        contents: impl FnOnce() -> Option<String>,
        measure: impl FnOnce() -> Option<Disk>,
    ) -> Option<Disk> {
        let contents = contents();
        let mut kept = self.kept.lock().unwrap_or_else(|p| p.into_inner());
        if let (Some(now), Some((then, disk))) = (&contents, kept.as_ref()) {
            if now == then {
                return Some(*disk);
            }
        }
        let disk = measure();
        *kept = contents.zip(disk);
        disk
    }
}

/// What an engine holds, as far as its disk goes: its images and its running containers, by id.
/// Two listings, neither of which starts a container. None when the engine does not say.
pub fn engine_contents(address: &Address) -> Option<String> {
    let list = |args: &[&str]| -> Option<String> {
        let mut command = address.command();
        command.args(args);
        let (ok, out) = crate::local_images::run_within(command, Duration::from_secs(15), 4 << 20)?;
        let mut ids: Vec<String> = String::from_utf8_lossy(&out)
            .lines()
            .map(str::trim)
            .filter(|id| !id.is_empty())
            .map(str::to_owned)
            .collect();
        ids.sort();
        ok.then(|| ids.join("\n"))
    };
    let images = list(&["image", "ls", "--quiet", "--no-trunc"])?;
    let running = list(&["ps", "--quiet", "--no-trunc"])?;
    Some(format!("{images}\n--\n{running}"))
}

/// A wake-up for the thread that gets releases ready: the feed named one just now.
#[derive(Default)]
pub struct Nudge {
    nudged: std::sync::Mutex<bool>,
    woken: std::sync::Condvar,
}

impl Nudge {
    pub fn nudge(&self) {
        *self.nudged.lock().unwrap_or_else(|p| p.into_inner()) = true;
        self.woken.notify_all();
    }

    /// Until nudged, or `at_most` has passed.
    pub fn wait(&self, at_most: std::time::Duration) {
        let nudged = self.nudged.lock().unwrap_or_else(|p| p.into_inner());
        let (mut nudged, _) = self
            .woken
            .wait_timeout_while(nudged, at_most, |nudged| !*nudged)
            .unwrap_or_else(|p| p.into_inner());
        *nudged = false;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const V0_3_4: &str = include_str!("../test-fixtures/update-ready/desktop-images-v0.3.4.json");
    const V1_0_0: &str = include_str!("../test-fixtures/update-ready/desktop-images-v1.0.0.json");
    /// The CLI 0.3.4 bundled, installing back end 0.16.0-rc.9.
    const CLI_0_3_4: &str = include_str!("../test-fixtures/local-images/cli-48a3863-excerpt.txt");

    fn v(text: &str) -> Version {
        Version::parse(text).unwrap()
    }

    /// What a 0.3.4 install of the default Bot recorded it pulled: the services, the database and
    /// the two sign-in images, as `installation_pull_set` names them.
    fn installed_on_0_3_4() -> Vec<String> {
        let list = read_list(V0_3_4.as_bytes(), &v("0.3.4")).unwrap();
        list.images
            .into_iter()
            .filter(|image| {
                [
                    "/openbot-server@",
                    "/openbot-agent-computer@",
                    "/openbot-agent-claude-sdk@",
                    "/openbot-agent-langgraph-agui@",
                    "pgvector/pgvector:",
                ]
                .iter()
                .any(|part| image.contains(part))
            })
            .collect()
    }

    #[test]
    fn the_releases_list_is_read_and_one_for_another_release_is_refused() {
        let list = read_list(V1_0_0.as_bytes(), &v("1.0.0")).unwrap();
        assert_eq!(list.intelligence, "0.16.0-rc.10");
        assert_eq!(list.images.len(), 35);
        assert!(read_list(V1_0_0.as_bytes(), &v("1.0.1"))
            .unwrap_err()
            .contains("is the list for v1.0.0"));
        assert!(read_list(b"<html>403</html>", &v("1.0.0")).is_err());
        assert_eq!(
            list_url("CopilotKit/OpenBot", &v("1.0.1")),
            "https://github.com/CopilotKit/OpenBot/releases/download/v1.0.1/desktop-images.json"
        );
        // downloads.copilotkit.ai's copy is asked first.
        assert_eq!(
            crate::deployment::mirrored(&list_url("CopilotKit/OpenBot", &v("1.0.1"))).as_deref(),
            Some("https://downloads.copilotkit.ai/releases/v1.0.1/desktop-images.json")
        );
    }

    /// 0.3.4 to 1.0.0 as it shipped: the default Bot's five images, each the 1.0.0 one of the same
    /// repository, and none of the other 30 any Bot could need.
    #[test]
    fn of_the_releases_images_only_those_this_installation_runs_are_downloaded() {
        let installed = installed_on_0_3_4();
        assert_eq!(installed.len(), 5);
        let next = read_list(V1_0_0.as_bytes(), &v("1.0.0")).unwrap();
        let mut found = openbot_images(&installed, &next);
        found.sort();
        assert_eq!(
            found,
            [
                "ghcr.io/copilotkit/openbot-agent-claude-sdk@sha256:a43f203f3c303c7d3e024ef87a0740ff84136e4ccc59e9e8d7fd0b845d284c6c",
                "ghcr.io/copilotkit/openbot-agent-computer@sha256:820858d55fe9d40c4736a4c6305a5857aec95eb3179cb38898b4017b7ac98de5",
                "ghcr.io/copilotkit/openbot-agent-langgraph-agui@sha256:e009e9813c97a3a818f231e7dbe9dedb6e5a7daa32f2286c687b04ed9078732b",
                "ghcr.io/copilotkit/openbot-server@sha256:06ac2bbb9e061bab61be14c4ee46aaa8ca52396337210dd509a31ec8f9472b95",
                "pgvector/pgvector:pg17",
            ]
        );
    }

    /// The back end 0.3.4's CLI runs, moved to 1.0.0's release: its runtime images at the new tag,
    /// and its pinned images by the new list's digests, but never the cluster's own images, which
    /// k3d pulls only when it creates a cluster, nor OpenBot's.
    #[test]
    fn the_back_ends_images_are_the_new_releases_by_the_repositories_the_cli_pulls() {
        let current = crate::local_images::cli_images(CLI_0_3_4).unwrap();
        assert_eq!(current.release, "0.16.0-rc.9");
        let next = read_list(V1_0_0.as_bytes(), &v("1.0.0")).unwrap();
        let images = back_end_images(&current, &next).unwrap();
        assert_eq!(images.release, "0.16.0-rc.10");
        assert_eq!(images.tagged, current.tagged);
        assert!(images
            .tagged
            .contains(&"ghcr.io/copilotkit/intelligence/app-api".to_string()));
        assert!(images.fixed.contains(
            &"docker.io/bitnamilegacy/redis@sha256:a25b5d07a14ec13730022c7cd9bab6308d55ccd86b74af7315553c17be884889"
                .to_string()
        ));
        for image in &images.fixed {
            assert!(
                !image.contains("rancher/k3s@")
                    && !image.contains("k3d-io/")
                    && !image.contains("/openbot-"),
                "{image}"
            );
        }
        // The same back end release changes no back end image.
        let mut same = next.clone();
        same.intelligence = current.release.clone();
        assert_eq!(back_end_images(&current, &same), None);
    }

    #[test]
    fn a_download_fits_when_the_engine_keeps_its_line_and_the_computer_its_half() {
        const GB: u64 = 1_000_000_000;
        let engine = |free: u64| Disk {
            size: 100 * GB,
            free: free * GB,
        };
        // 1.7 GB, the most an update downloads, is about 6.8 GB on disk.
        assert_eq!(room(17 * GB / 10, engine(60), None), Ok(()));
        assert_eq!(room(17 * GB / 10, engine(60), Some(14 * GB)), Ok(()));
        // The engine would fall under 15% free, where the kubelet removes unused images.
        let short = room(17 * GB / 10, engine(20), None).unwrap_err();
        assert!(
            short.contains("6.8 GB") && short.contains("20.0 GB free of 100.0 GB"),
            "{short}"
        );
        assert!(room(GB, engine(3), None).is_err());
        // A Mac whose drive has 10 GB free: the machine's disk says nothing of it.
        let drive = room(17 * GB / 10, engine(900), Some(10 * GB)).unwrap_err();
        assert!(drive.contains("this computer's drive has free"), "{drive}");
        // Nothing to download always fits.
        assert_eq!(room(0, engine(0), Some(0)), Ok(()));
    }

    /// The engines of the 2026-11-10 Mac that moved from v1.0.0 to v1.0.1, as `[local check]`
    /// measured them, and v1.0.1's 755 MB of new layers for the images it runs.
    #[test]
    fn the_download_for_an_installation_behind_never_takes_the_back_ends_disk() {
        const GIB: u64 = 1 << 30;
        let download = 755_000_000;
        // Before Docker's disk was raised: 26.3 GiB free of 58.3, under the back end's 40 already.
        let small = Disk {
            size: 583 * GIB / 10,
            free: 263 * GIB / 10,
        };
        let short = keeps_free(download, small, None, 40 * GIB).unwrap_err();
        assert!(short.contains("the backend's setup needs"), "{short}");
        // After: 441.2 GiB free of 496.1.
        let raised = Disk {
            size: 4961 * GIB / 10,
            free: 4412 * GIB / 10,
        };
        assert_eq!(keeps_free(download, raised, None, 40 * GIB), Ok(()));
        // Just enough for the setup's check, not for the download beside it: nothing downloads.
        let at_the_line = Disk {
            size: 100 * GIB,
            free: 41 * GIB,
        };
        assert!(keeps_free(download, at_the_line, None, 40 * GIB).is_err());
        // The computer's drive counts as well, when it is the smaller.
        assert!(keeps_free(download, raised, Some(41 * GIB), 40 * GIB).is_err());
        // A release got ready while OpenBot runs keeps nothing back, as before.
        assert_eq!(keeps_free(download, at_the_line, None, 0), Ok(()));
    }

    /// An installation laid out at `version`, as Install leaves one.
    fn laid_out(label: &str, version: &str) -> std::path::PathBuf {
        let root = crate::test_support::temp_root(label);
        std::fs::create_dir_all(&root).unwrap();
        std::fs::write(root.join("docker-compose.yml"), "services:\n  server: {}\n").unwrap();
        std::fs::write(crate::deployment::images_path(&root), "{}").unwrap();
        crate::deployment::record(&root, version, false).unwrap();
        root
    }

    #[test]
    fn an_installation_behind_the_app_gets_the_apps_release_ready() {
        let released = |version: &str| crate::upgrade::Own {
            version: version.into(),
            pinned: false,
        };
        // The 1.0.0 installation the app updated itself away from, at launch.
        let root = laid_out("ready-behind", "v1.0.0");
        assert_eq!(behind(&root, &released("v1.0.1")), Some(v("1.0.1")));
        // A candidate's own release has a list too.
        let candidate = crate::upgrade::Own {
            version: "v1.0.2-rc.1".into(),
            pinned: true,
        };
        assert_eq!(behind(&root, &candidate), Some(v("1.0.2-rc.1")));
        // An internal build is named after its commit, and publishes no list.
        let internal = crate::upgrade::Own {
            version: "internal-abc".into(),
            pinned: true,
        };
        assert_eq!(behind(&root, &internal), None);
        std::fs::remove_dir_all(root).unwrap();

        // On the app's release, or newer than the app: nothing to move, nothing to get ready.
        let current = laid_out("ready-current", "v1.0.1");
        assert_eq!(behind(&current, &released("v1.0.1")), None);
        std::fs::remove_dir_all(current).unwrap();
        let newer = laid_out("ready-newer", "v1.0.2");
        assert_eq!(behind(&newer, &released("v1.0.1")), None);
        std::fs::remove_dir_all(newer).unwrap();
        // No installation yet: Install lays the app's release out itself.
        let fresh = crate::test_support::temp_root("ready-fresh");
        assert_eq!(behind(&fresh, &released("v1.0.1")), None);
    }

    #[test]
    fn a_nudge_wakes_the_wait_and_is_used_up() {
        let nudge = std::sync::Arc::new(Nudge::default());
        let started = std::time::Instant::now();
        let waking = nudge.clone();
        let woken = std::thread::spawn(move || waking.wait(std::time::Duration::from_secs(30)));
        std::thread::sleep(std::time::Duration::from_millis(50));
        nudge.nudge();
        woken.join().unwrap();
        assert!(started.elapsed() < std::time::Duration::from_secs(10));
        let started = std::time::Instant::now();
        nudge.wait(std::time::Duration::from_millis(100));
        assert!(started.elapsed() >= std::time::Duration::from_millis(100));
    }

    const HOUR: Duration = Duration::from_secs(60 * 60);
    const GB: u64 = 1_000_000_000;

    /// A release and the installation it is got ready for, as the thread tells them apart.
    type Target = (Version, std::path::PathBuf);

    /**
    The thread's loop (`get_updates_ready` in main.rs) for one release, over `span` of a fake
    clock: woken when the release's next try is due, and at least every `app_update::TICK`, as the
    thread is. Each wake, `target` says what to get ready then, and `try_` is the try. The times,
    from the start, at which it tried.
    */
    fn run_for(
        start: &mut Instant,
        span: Duration,
        pacer: &mut Pacer<Target>,
        target: &dyn Fn() -> Option<Target>,
        try_: &mut dyn FnMut() -> Outcome,
    ) -> Vec<Duration> {
        let from = *start;
        let mut tried = Vec::new();
        while *start < from + span {
            let now = *start;
            let wait = wake(pacer, target(), now, |_| {
                tried.push(now - from);
                Ok(try_())
            });
            let wait = wait
                .unwrap_or(crate::app_update::TICK)
                .min(crate::app_update::TICK)
                .max(Duration::from_secs(1));
            *start += wait;
        }
        tried
    }

    /**
    An engine standing in for the one the back end's k3d node runs on, for `local_images::Node`:
    the node is running and is the stack's, its containerd already lists every image whose name is
    in `names`, and every manifest lookup through it (`ctr content fetch-object`, a round trip to
    the registry) answers with `index` and leaves a `lookup-<n>` file beside it, to be counted.
    */
    const FAKE_NODE_ENGINE: &str = r#"
fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let dir = std::env::current_exe().unwrap().parent().unwrap().to_path_buf();
    let read = |name: &str| std::fs::read(dir.join(name)).unwrap();
    let stack = String::from_utf8(read("stack")).unwrap().trim().to_owned();
    let out = |bytes: &[u8]| { use std::io::Write; std::io::stdout().write_all(bytes).unwrap(); };
    let a: Vec<&str> = args.iter().map(String::as_str).collect();
    match a.as_slice() {
        ["inspect", ..] => out(format!("true {stack}\n").as_bytes()),
        ["exec", _, rest @ ..] => match rest {
            ["ctr", "images", "ls", "-q"] => out(&read("names")),
            ["ctr", "images", "ls", "-q", _] => {}
            ["ctr", "images", "label", ..] => {}
            ["uname", "-m"] => out(b"aarch64\n"),
            ["ctr", "content", "fetch-object", "--hosts-dir", _, _] => {
                let claim = |n: usize| std::fs::OpenOptions::new().write(true).create_new(true).open(dir.join(format!("lookup-{n}"))).is_ok();
                let _ = (1..).find(|n| claim(*n));
                out(&read("index"));
            }
            ["sh", ..] => out(b"-----\n"),
            _ => std::process::exit(2),
        },
        _ => std::process::exit(2),
    }
}
"#;

    /// The back end's node behind `FAKE_NODE_ENGINE`, holding every image of `release` already.
    struct FakeNode {
        root: std::path::PathBuf,
        binary: std::path::PathBuf,
        stack: String,
        current: CliImages,
        list: Announced,
    }

    impl FakeNode {
        fn new(label: &str) -> Self {
            let root = crate::test_support::temp_root(label);
            std::fs::create_dir_all(&root).unwrap();
            let source = root.join("engine.rs");
            std::fs::write(&source, FAKE_NODE_ENGINE).unwrap();
            let binary = root.join(format!("engine{}", std::env::consts::EXE_SUFFIX));
            crate::test_support::compile_fixture(&source, &binary);
            let index =
                include_bytes!("../test-fixtures/local-images/app-api-0.16.0-rc.9-index.raw");
            std::fs::write(root.join("index"), index).unwrap();
            let stack = "local-ready".to_owned();
            std::fs::write(root.join("stack"), &stack).unwrap();
            // The back end the running app installs, and the five runtime images of the next
            // release's back end, already in the node: got ready before.
            let tagged: Vec<String> = (0..5)
                .map(|n| format!("ghcr.io/copilotkit/intelligence/service-{n}"))
                .collect();
            let digest = {
                use sha2::Digest as _;
                format!("sha256:{:x}", sha2::Sha256::digest(index))
            };
            let names: String = tagged
                .iter()
                .map(|repository| format!("{repository}@{digest}\n"))
                .collect();
            std::fs::write(root.join("names"), names).unwrap();
            let current = CliImages {
                release: "1.0.0".into(),
                fixed: Vec::new(),
                tagged: tagged.clone(),
            };
            let list = Announced {
                openbot: "v9.9.2".into(),
                intelligence: "1.1.0".into(),
                images: tagged
                    .iter()
                    .map(|repository| format!("{repository}:1.1.0"))
                    .collect(),
            };
            Self {
                root,
                binary,
                stack,
                current,
                list,
            }
        }

        /// Lookups through the node so far.
        fn lookups(&self) -> usize {
            std::fs::read_dir(&self.root)
                .unwrap()
                .filter(|entry| {
                    entry.as_ref().is_ok_and(|entry| {
                        entry.file_name().to_string_lossy().starts_with("lookup-")
                    })
                })
                .count()
        }
    }

    impl Drop for FakeNode {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.root);
        }
    }

    /**
    Once the feed's release is ready, nothing is looked up for it again, however long OpenBot runs:
    the thread woke every five minutes and looked the back end's images up in the registry each time
    to see that they were still there, about 400 lookups an hour. A release the feed names next is
    got ready, once.
    */
    #[test]
    fn once_ready_a_release_is_not_looked_up_again_until_the_feed_names_another() {
        let fake = FakeNode::new("ready-once");
        let binary = fake.binary.clone();
        let engine = move || crate::quiet::command(&binary);
        let node = Node::for_stack(&engine, &fake.stack);
        // OpenBot's own images are here already; the back end's are in the node.
        let address = Address::new(
            crate::engine::Engine::Podman,
            Some("openbot-test-none".into()),
        );
        let limits = Limits {
            stall: Duration::from_secs(60),
            image: Duration::from_secs(60),
            poll: Duration::from_millis(100),
            call: Duration::from_secs(60),
        };
        let get_ready_at = |version: &Version, list: &Announced| {
            let ahead = Ahead {
                version,
                list,
                engine: &address,
                installed: &[],
                back_end: Some((&node, &fake.current)),
                disk: &|| None,
                computer_free: &|| None,
                limits,
                keep_free: 0,
            };
            get_ready(&ahead, &|| false, &mut |_, _| {})
        };
        let root = std::path::PathBuf::from("/openbot");
        let mut pacer = Pacer::new(crate::app_update::TICK, crate::app_update::TICK);
        let mut now = Instant::now();

        let named = std::cell::RefCell::new(v("9.9.2"));
        let target = || Some((named.borrow().clone(), root.clone()));
        let mut list = fake.list.clone();
        let tried = run_for(
            &mut now,
            Duration::from_secs(1),
            &mut pacer,
            &target,
            &mut || get_ready_at(&named.borrow(), &list),
        );
        assert_eq!(tried.len(), 1);
        let one_try = fake.lookups();
        assert!(one_try >= fake.current.tagged.len(), "{one_try}");

        // Six hours of OpenBot running with the release ready.
        let tried = run_for(&mut now, 6 * HOUR, &mut pacer, &target, &mut || {
            get_ready_at(&named.borrow(), &list)
        });
        assert_eq!(tried, Vec::<Duration>::new(), "tried again while ready");
        assert_eq!(fake.lookups(), one_try, "looked up again while ready");

        // The feed names the next release: it is got ready, once.
        *named.borrow_mut() = v("9.9.3");
        list.openbot = "v9.9.3".into();
        let tried = run_for(&mut now, 6 * HOUR, &mut pacer, &target, &mut || {
            get_ready_at(&named.borrow(), &list)
        });
        assert_eq!(tried, vec![Duration::ZERO]);
        assert_eq!(fake.lookups(), 2 * one_try);
    }

    /// A registry on 127.0.0.1 that answers every manifest asked for with one image of a 400 MB
    /// layer, and counts the requests.
    struct FakeRegistry {
        port: u16,
        asked: std::sync::Arc<std::sync::atomic::AtomicUsize>,
        done: std::sync::Arc<std::sync::atomic::AtomicBool>,
    }

    impl FakeRegistry {
        fn start() -> Self {
            use std::io::{Read as _, Write as _};
            let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
            let port = listener.local_addr().unwrap().port();
            let asked = std::sync::Arc::new(std::sync::atomic::AtomicUsize::new(0));
            let done = std::sync::Arc::new(std::sync::atomic::AtomicBool::new(false));
            let (counting, ending) = (asked.clone(), done.clone());
            std::thread::spawn(move || {
                for stream in listener.incoming() {
                    if ending.load(std::sync::atomic::Ordering::SeqCst) {
                        return;
                    }
                    let Ok(mut stream) = stream else { continue };
                    let mut request = Vec::new();
                    let mut buffer = [0u8; 4096];
                    while !request.windows(4).any(|w| w == b"\r\n\r\n") {
                        match stream.read(&mut buffer) {
                            Ok(0) | Err(_) => break,
                            Ok(n) => request.extend_from_slice(&buffer[..n]),
                        }
                    }
                    counting.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
                    let body = serde_json::json!({
                        "schemaVersion": 2,
                        "mediaType": "application/vnd.oci.image.manifest.v1+json",
                        "config": {"digest": format!("sha256:{}", "c".repeat(64)), "size": 1000},
                        "layers": [{"digest": format!("sha256:{}", "d".repeat(64)), "size": 400_000_000}],
                    })
                    .to_string();
                    let _ = write!(
                        stream,
                        "HTTP/1.1 200 OK\r\ncontent-type: application/vnd.oci.image.manifest.v1+json\r\ncontent-length: {}\r\nconnection: close\r\n\r\n{body}",
                        body.len()
                    );
                }
            });
            Self { port, asked, done }
        }

        fn image(&self, digit: char) -> String {
            format!(
                "127.0.0.1:{}/copilotkit/openbot-server@sha256:{}",
                self.port,
                digit.to_string().repeat(64)
            )
        }

        fn asked(&self) -> usize {
            self.asked.load(std::sync::atomic::Ordering::SeqCst)
        }
    }

    impl Drop for FakeRegistry {
        fn drop(&mut self) {
            self.done.store(true, std::sync::atomic::Ordering::SeqCst);
            let _ = std::net::TcpStream::connect(("127.0.0.1", self.port));
        }
    }

    /// What six hours of an installation behind the app came to, on an engine too full for its
    /// release's download: the times it tried, registry lookups, and disk measures (each a
    /// container started).
    struct ShortOfRoom {
        tried: Vec<Duration>,
        lookups: usize,
        measured: usize,
        /// After the engine's images changed, as when the person removes some to make room.
        measured_after_a_change: usize,
        /// The times it tried in the hour after the feed named a newer release.
        tried_after_another_release: Vec<Duration>,
    }

    fn six_hours_short_of_room() -> ShortOfRoom {
        let registry = FakeRegistry::start();
        // The engine does not have the release's server image: it never answers.
        let address = Address::new(
            crate::engine::Engine::Podman,
            Some("openbot-test-none".into()),
        );
        let installed = vec![registry.image('a')];
        let list = Announced {
            openbot: "v9.9.2".into(),
            intelligence: "1.0.0".into(),
            images: vec![registry.image('b')],
        };
        // 15 GB free of 100: a 1.6 GB download on disk takes it under the kubelet's line.
        let full = Disk {
            size: 100 * GB,
            free: 15 * GB,
        };
        let measures = std::cell::Cell::new(0);
        let contents = std::cell::RefCell::new("image-1\nimage-2".to_owned());
        let disk = DiskMeasure::default();
        let measure = || {
            disk.of(
                || Some(contents.borrow().clone()),
                || {
                    measures.set(measures.get() + 1);
                    Some(full)
                },
            )
        };
        let try_once = || {
            let ahead = Ahead {
                version: &v("9.9.2"),
                list: &list,
                engine: &address,
                installed: &installed,
                back_end: None,
                disk: &measure,
                computer_free: &|| None,
                limits: Limits::standard(),
                keep_free: 0,
            };
            let outcome = get_ready(&ahead, &|| false, &mut |_, _| {});
            assert!(matches!(outcome, Outcome::Skipped(_)), "{outcome:?}");
            outcome
        };
        let root = std::path::PathBuf::from("/openbot");
        let named = std::cell::RefCell::new(v("9.9.2"));
        let target = || Some((named.borrow().clone(), root.clone()));
        let mut pacer = Pacer::new(BEHIND_RETRY, BEHIND_TICK);
        let mut now = Instant::now();
        let tried = run_for(&mut now, 6 * HOUR, &mut pacer, &target, &mut || try_once());
        let lookups = registry.asked();
        let measured = measures.get();
        // The person removes an image to make room.
        *contents.borrow_mut() = "image-1".into();
        run_for(&mut now, 2 * HOUR, &mut pacer, &target, &mut || try_once());
        let measured_after_a_change = measures.get();
        *named.borrow_mut() = v("9.9.3");
        let tried_after_another_release =
            run_for(&mut now, HOUR, &mut pacer, &target, &mut || try_once());
        ShortOfRoom {
            tried,
            lookups,
            measured,
            measured_after_a_change,
            tried_after_another_release,
        }
    }

    /**
    A release that cannot be got ready (no room, or something would not download) is tried again
    later each time, up to an hour apart, not every minute: 360 tries in six hours, each looking the
    release's images up in their registry and starting a container to measure the disk. With
    jitter, each wait is between half and all of its step, the steps doubling from a minute to the
    hour. A newer release starts again from the first step.
    */
    #[test]
    fn a_release_that_cannot_be_got_ready_is_tried_less_and_less_up_to_an_hour_apart() {
        let six = six_hours_short_of_room();
        // Steps of 1, 2, 4, 8, 16, 32 minutes, then the hour: 11 tries if every wait is the whole
        // step, 17 if every one is half of it.
        assert!(
            (11..=17).contains(&six.tried.len()),
            "{} tries: {:?}",
            six.tried.len(),
            six.tried
        );
        // One lookup of the release's server image per try.
        assert_eq!(six.lookups, six.tried.len());
        let gaps: Vec<Duration> = six.tried.windows(2).map(|t| t[1] - t[0]).collect();
        assert!(gaps.iter().all(|gap| *gap <= RETRY_CAP), "{gaps:?}");
        assert!(
            gaps.last().is_some_and(|gap| *gap >= RETRY_CAP / 2),
            "{gaps:?}"
        );
        assert!(gaps.windows(2).take(5).all(|g| g[1] > g[0]), "{gaps:?}");
        // The next release is tried at once, then a minute or less later.
        let after = &six.tried_after_another_release;
        assert_eq!(after.first(), Some(&Duration::ZERO), "{after:?}");
        assert!(
            after.get(1).is_some_and(|t| *t <= BEHIND_RETRY),
            "{after:?}"
        );
    }

    /**
    The engine's disk is measured with a container (`local_eval::engine_disk`). Measured once, it is
    kept until what the engine holds changes, instead of a container every try.
    */
    #[test]
    fn the_engines_disk_is_measured_again_only_when_what_it_holds_changes() {
        let six = six_hours_short_of_room();
        assert!(six.tried.len() > 1, "{:?}", six.tried);
        assert_eq!(six.measured, 1, "a container per try");
        assert_eq!(six.measured_after_a_change, 2);
    }

    /// The person said Not now to the release the feed names: six hours of OpenBot running look
    /// nothing up for it. A newer release is got ready.
    #[test]
    fn a_release_closed_with_not_now_is_not_looked_up_in_the_background() {
        let registry = FakeRegistry::start();
        let config = crate::test_support::temp_root("ready-not-now");
        let known = crate::app_update::Known::default();
        known.record(&Ok(Some(v("9.9.2"))));
        known.close(&config, &v("9.9.2")).unwrap();
        let address = Address::new(
            crate::engine::Engine::Podman,
            Some("openbot-test-none".into()),
        );
        let installed = vec![registry.image('a')];
        let try_once = || {
            let version = known.newer().unwrap();
            let list = Announced {
                openbot: format!("v{version}"),
                intelligence: "1.0.0".into(),
                images: vec![registry.image('b')],
            };
            let ahead = Ahead {
                version: &version,
                list: &list,
                engine: &address,
                installed: &installed,
                back_end: None,
                disk: &|| None,
                computer_free: &|| None,
                limits: Limits::standard(),
                keep_free: 0,
            };
            get_ready(&ahead, &|| false, &mut |_, _| {})
        };
        let root = std::path::PathBuf::from("/openbot");
        let target = || {
            known
                .to_get_ready(Some(&config))
                .map(|version| (version, root.clone()))
        };
        let mut pacer = Pacer::new(crate::app_update::TICK, crate::app_update::TICK);
        let mut now = Instant::now();
        let tried = run_for(&mut now, 6 * HOUR, &mut pacer, &target, &mut || try_once());
        assert_eq!(tried, Vec::<Duration>::new());
        assert_eq!(registry.asked(), 0);

        known.record(&Ok(Some(v("9.9.3"))));
        let tried = run_for(&mut now, HOUR, &mut pacer, &target, &mut || try_once());
        assert_eq!(tried.first(), Some(&Duration::ZERO));
        assert!(registry.asked() > 0);
        let _ = std::fs::remove_dir_all(&config);
    }

    /// Somebody checking for updates gets a try at once, whatever the wait had grown to; something
    /// the person started that stopped a try brings the next one back soon, without growing it.
    #[test]
    fn a_check_somebody_asks_for_tries_at_once_and_a_stopped_try_soon() {
        let target = (v("9.9.2"), std::path::PathBuf::from("/openbot"));
        let mut pacer = Pacer::new(BEHIND_RETRY, BEHIND_TICK);
        let start = Instant::now();
        let mut now = start;
        for _ in 0..10 {
            assert!(pacer.due(&target, now));
            pacer.tried(&Outcome::NotYet("down".into()), now);
            now += pacer.wait(now).unwrap();
        }
        pacer.tried(&Outcome::NotYet("down".into()), now);
        assert!(pacer.wait(now).unwrap() >= RETRY_CAP / 2);
        pacer.hurry();
        assert!(pacer.due(&target, now));
        pacer.tried(&Outcome::NotYet("down".into()), now);
        assert!(pacer.wait(now).unwrap() <= BEHIND_RETRY);
        pacer.tried(&Outcome::Stopped, now);
        assert_eq!(pacer.wait(now), Some(BEHIND_TICK));
        now += BEHIND_TICK;
        assert!(pacer.due(&target, now));
        pacer.tried(&Outcome::NotYet("down".into()), now);
        // The stop did not count as a try that changed nothing: the next step is still the second.
        assert!(pacer.wait(now).unwrap() <= 2 * BEHIND_RETRY);
    }
}

#[cfg(test)]
#[path = "update_ready_live_tests.rs"]
mod live;
