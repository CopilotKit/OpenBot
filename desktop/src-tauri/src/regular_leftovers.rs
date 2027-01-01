/*!
What a removal of the earlier OpenBot (Regular) can leave on this computer, removed, and what stays
said by name.

A move into native Self-Contained removes Regular once the person confirmed it
(`desktop_scv1_move`), with the uninstaller's "Delete the application data" (`uninstall::stop_with`)
and then what that never covered. Every part goes, by exact name only, never by a pattern and never
by a prune:

- OpenBot's own images (`superseded_images::remove_own`), by every name the engine holds them by. An
  image a container of anything else uses stays, and is said. An update Regular downloaded ahead and
  kept no record of stays, and is said with a Remove it button that removes it by its exact names
  once pressed (`superseded_images::unrecorded_from`, `remove_downloaded`).
- The unnamed volumes Regular's containers made (the object store's init makes one at each start):
  their names are noted from Regular's own containers before they go (`note_anonymous`), and each is
  removed only once it is checked empty (`remove_anonymous`). One that holds anything stays, and is
  said; one that can't be checked stays for the next try, and is said.
- Regular's app and the folders macOS keeps for it under its own identifier (`remove_app`), never
  the app that runs this, and only an app whose bundle says it is Regular.
- The installation folder, `~/OpenBot`, with the files OpenBot wrote there unchanged
  (`uninstall::remove_installation`). A file of the person's stays, and with it the folder, which is
  said.

What couldn't go yet is kept on record in this app's own data folder (`RECORDS_FOLDER`), with the
engine it runs on, so the next start tries again (`scv1_move::Journal::leftovers_due`). Each line the
window shows begins with `STILL_HERE` (tried again at the next start) or `KEPT` (stays for a reason
that won't change by itself). The next start's try (`retry`) is never the whole removal again: only
what is on record, by exact name, each checked again against what is really there (`Places`,
`openbots_image`, `Volumes::openbots`), and nothing at all once the earlier OpenBot is set up or ran
again.
*/

use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

/// What a removal left for a later try, by its name in the installation folder, where it is only
/// while no launch set `RECORDS_FOLDER`. Its name begins `.openbot`, so it is OpenBot's own
/// (`uninstall::openbots`).
pub const FILE: &str = ".openbot-leftovers.json";

/**
Where the app keeps what each removal left on record, set once at launch: native's data folder
(`native_dirs`), which no Bot can be given. Never the earlier OpenBot's own folder, which one can: a
record found there is not read. `Some(None)`: this account has no such folder, so nothing is kept on
record and no later try removes anything.
*/
pub static RECORDS_FOLDER: std::sync::OnceLock<Option<PathBuf>> = std::sync::OnceLock::new();

/// The start of a record's name in `RECORDS_FOLDER`.
const RECORD_NAME: &str = "earlier-openbot-left-";

/// Said when what is on record of a removal can't be read: a later try then removes nothing.
pub const RECORD_UNREAD: &str =
    "Kept: what was still here of your earlier OpenBot, because OpenBot \
     couldn't read its list of it. OpenBot removed nothing more of it.";

/// Regular's identifier: its app bundle's, and the name of each folder macOS keeps for it.
pub const REGULAR_IDENTIFIER: &str = "ai.copilotkit.openbot.desktop";

/// The start of each line for what the next start removes.
pub const STILL_HERE: &str = "Still on this computer:";

/// The start of each line for what stays.
pub const KEPT: &str = "Kept:";

/// Said after the lines when something is tried again.
pub const NEXT_START: &str = "OpenBot removes what is still here the next time it starts.";

/// Whether any of `left` is tried again at the next start: every line but a `KEPT` one.
pub fn due(left: &[String]) -> bool {
    left.iter().any(|line| !line.starts_with(KEPT))
}

/// What a removal left, on record (`record_file`).
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Record {
    /// OpenBot's own images the engine refused to remove: tried again.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub images: Vec<String>,
    /// OpenBot's images another container uses: they stay.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub images_in_use: Vec<String>,
    /// OpenBot's images that also hold a name OpenBot didn't give them, by digest, with that name:
    /// they stay.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub images_named: Vec<(String, String)>,
    /// Unnamed volumes Regular's own containers made, by their exact names: removed once checked
    /// empty, and tried again while they can't be checked or removed.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub anonymous: Vec<String>,
    /// Of those, the ones that couldn't be checked at the last try.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub unreadable: Vec<String>,
    /// Of those, the ones that hold something: they stay.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub not_empty: Vec<String>,
    /// An update the earlier OpenBot downloaded that no record names
    /// (`superseded_images::unrecorded_from`): it stays.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub downloaded: Vec<Downloaded>,
    /// When the confirmed removal ran, in seconds since 1970: the earlier OpenBot's files changed
    /// after it mean it is set up again (`retry`).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub removed_at: Option<u64>,
    /// The earlier OpenBot's Compose project, to tell its containers.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub project: Option<String>,
    /// The engine its images and volumes are on.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub engine: Option<crate::engine::Address>,
    /// Its app that couldn't be removed, by path: tried again.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub app_paths: Vec<PathBuf>,
    /// Its settings folders and files that couldn't be removed, by path: tried again.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub settings_paths: Vec<PathBuf>,
    /// Its named volumes the removal didn't remove (`record_named`): shown until they are gone,
    /// and removed by a later try only while unchanged since that look.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub named: Vec<NamedVolume>,
    /// No engine answered at the removal, so its named volumes were never looked at: a later try
    /// names them, and removes none.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub unlooked: bool,
    /// The containers of its project the removal itself left, by id: a later try doesn't take
    /// them for the earlier OpenBot run again.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub containers_left: Vec<String>,
    /// The volumes its local Platform cluster's server mounts, by exact name, noted before the
    /// cluster goes (`note_cluster`): the ones its delete left are named (`record_named`).
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub cluster: Vec<String>,
    /// Its local Platform cluster's server, whose mounts couldn't be read before the cluster went:
    /// a later try asks again (`retry`).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cluster_node: Option<String>,
    /// Every volume its own containers mounted, by exact name, read right before a move to OpenBot
    /// Cloud stopped it (`note_own_at_stop`): what a later Remove may count as its own. None:
    /// no move's stop read them, so nothing says whose the volumes left on its engine are.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub own_at_stop: Option<Vec<String>>,
    /// Where its containers mounted each of its own unnamed volumes, read at the same stop: what
    /// tells one that holds only what its local Platform ran on (`RUNTIME_ONLY`).
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub own_mounts: Vec<OwnMount>,
    /// Its volumes another container also mounts: they stay (`remove_own_at_stop`).
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub shared: Vec<String>,
}

/// One of the earlier OpenBot's own unnamed volumes, where one of its containers mounted it.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OwnMount {
    pub volume: String,
    pub container: String,
    /// Its Compose service: empty for the local Platform cluster's server.
    #[serde(default)]
    pub service: String,
    pub destination: String,
    /// The container is its local Platform cluster's server (`cluster_node`).
    #[serde(default)]
    pub cluster_server: bool,
}

/// A container that mounts a volume, as the engine says it.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Mounter {
    pub container: String,
    /// The Compose project its label names: empty when it has none.
    pub project: String,
    /// The Compose service its label names: empty when it has none.
    pub service: String,
    /// Where it mounts the volume.
    pub destination: String,
}

/**
Where the earlier OpenBot's local Platform cluster's server keeps what the cluster runs on: the
unnamed volumes its image (`rancher/k3s`) declares, which no container of anything else mounts.
`/var/lib/rancher/k3s` holds the cluster runtime, the history database, and derived objects. The
back end's delete takes the cluster with these volumes before any volume is removed
(`uninstall::stop_with`), so a Remove after a move asks first whether the history was compared and
complete and the earlier OpenBot hasn't run since (`desktop_move::history_said`); what is still
here after that goes with what it holds. OpenBot never connects Slack or Teams to the bundled
Platform; a connection someone made by hand isn't part of the move. This repository's
`docker-compose.yml` declares no unnamed volume, so no service of it is on this list: an unnamed
volume of theirs that holds anything stays.
*/
pub const RUNTIME_ONLY: [&str; 4] = [
    "/var/lib/rancher/k3s",
    "/var/lib/kubelet",
    "/var/lib/cni",
    "/var/log",
];

/// Whether every place the earlier OpenBot's containers mounted `volume`, on record from the
/// move's stop, is one that holds only what its local Platform ran on (`RUNTIME_ONLY`).
fn runtime_only(record: &Record, volume: &str) -> bool {
    let mut at = record
        .own_mounts
        .iter()
        .filter(|mount| mount.volume == volume)
        .peekable();
    at.peek().is_some()
        && at
            .all(|mount| mount.cluster_server && RUNTIME_ONLY.contains(&mount.destination.as_str()))
}

/// One named volume a removal left, and what it held when looked at right after the confirmed
/// removal tried it (`Volumes::look`): none when it couldn't be looked at.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct NamedVolume {
    pub name: String,
    pub look: Option<String>,
    /// The last try couldn't look at it again.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub unchecked: bool,
}

/// One image of an update the earlier OpenBot downloaded and kept no record of.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Downloaded {
    pub name: String,
    pub bytes: Option<u64>,
}

/// `bytes` as a person reads a download's size: "about 3 GB", "about 450 MB".
fn about(bytes: u64) -> String {
    const GB: f64 = 1e9;
    const MB: f64 = 1e6;
    if bytes as f64 >= GB {
        format!("about {} GB", (bytes as f64 / GB).round())
    } else {
        format!("about {} MB", (bytes as f64 / MB).round().max(1.0))
    }
}

/// The update `images` in one sentence, without its end: "Kept: an OpenBot update the earlier
/// OpenBot downloaded (about 3 GB)". Its size is what the engine said of each, when it said any.
fn downloaded_said(images: &[Downloaded]) -> String {
    let sizes: Vec<u64> = images.iter().filter_map(|image| image.bytes).collect();
    let size = if sizes.is_empty() {
        String::new()
    } else {
        format!(" ({})", about(sizes.iter().sum()))
    };
    format!("{KEPT} an OpenBot update the earlier OpenBot downloaded{size}")
}

/**
Where the update the earlier OpenBot downloaded and kept no record of is kept until the person
removes it with the window's Remove it (`remove_downloaded`): a file in this app's own folder, set
once at launch. Never the earlier OpenBot's folder, which its removal takes away.
*/
pub static DOWNLOADED_FILE: std::sync::OnceLock<PathBuf> = std::sync::OnceLock::new();

/// The name of `DOWNLOADED_FILE` in this app's own folder.
pub const DOWNLOADED_FILE_NAME: &str = ".openbot-earlier-update.json";

/// What `DOWNLOADED_FILE` holds: the update's images by their exact names, and the engine they are on.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct DownloadedUpdate {
    pub engine: crate::engine::Address,
    pub images: Vec<Downloaded>,
}

fn read_downloaded(path: &Path) -> Option<DownloadedUpdate> {
    let bytes = std::fs::read(path).ok()?;
    serde_json::from_slice(&bytes)
        .map_err(|error| {
            log::warn!("[uninstall] the earlier OpenBot's update can't be read: {error}")
        })
        .ok()
}

fn write_downloaded(path: &Path, update: &DownloadedUpdate) {
    let written = if update.images.is_empty() {
        match std::fs::remove_file(path) {
            Err(error) if error.kind() != std::io::ErrorKind::NotFound => Err(error),
            _ => Ok(()),
        }
    } else {
        let parent = path.parent().map(std::fs::create_dir_all).unwrap_or(Ok(()));
        parent.and_then(|()| {
            serde_json::to_vec_pretty(update)
                .map_err(std::io::Error::other)
                .and_then(|bytes| std::fs::write(path, bytes))
        })
    };
    if let Err(error) = written {
        log::warn!("[uninstall] the earlier OpenBot's update isn't on record: {error}");
    }
}

/// The line the window shows with Remove it beside it, while the update in `path` is still kept.
pub fn downloaded_offer(path: &Path) -> Option<String> {
    let update = read_downloaded(path)?;
    (!update.images.is_empty()).then(|| format!("{}.", downloaded_said(&update.images)))
}

/**
Remove it, pressed: the update on record in `path` removed from its engine (`images`) by its exact
names, one at a time, never forced (`superseded_images::remove_own_from`). The press is the
person's confirmation. An image a container of anything uses stays, as does one the engine
refused, and the record keeps them. None when all of it went; otherwise the line the window shows
in its place, with why in plain words.
*/
pub fn remove_downloaded(
    images: &mut dyn crate::superseded_images::Images,
    path: &Path,
) -> Option<String> {
    let mut update = read_downloaded(path)?;
    let names: std::collections::BTreeSet<String> = update
        .images
        .iter()
        .map(|image| image.name.clone())
        .collect();
    let left = crate::superseded_images::remove_own_from(images, &names);
    update
        .images
        .retain(|image| left.stayed.contains(&image.name) || left.in_use.contains(&image.name));
    write_downloaded(path, &update);
    if update.images.is_empty() {
        return None;
    }
    let said = downloaded_said(&update.images);
    Some(if left.in_use.is_empty() {
        format!("{said}. OpenBot couldn't remove it just now. Try again in a moment.")
    } else {
        format!("{said}, because another app on this computer is using it.")
    })
}

impl Record {
    fn is_empty(&self) -> bool {
        self == &Record::default()
    }

    /// Whether the next start has anything to try again.
    pub fn retry_due(&self) -> bool {
        !self.images.is_empty()
            || !self.anonymous.is_empty()
            || !self.app_paths.is_empty()
            || !self.settings_paths.is_empty()
            || self.named.iter().any(|volume| volume.look.is_some())
            || self.unlooked
            || self.cluster_pending()
    }

    /// Its local Platform cluster's volumes on record, not yet named, or its server's mounts not
    /// yet read (`note_cluster`).
    fn cluster_pending(&self) -> bool {
        !self.cluster.is_empty() || self.cluster_node.is_some()
    }

    /// Whether anything on record is on an engine: images or volumes.
    fn on_an_engine(&self) -> bool {
        !self.images.is_empty()
            || !self.images_in_use.is_empty()
            || !self.anonymous.is_empty()
            || !self.not_empty.is_empty()
            || !self.unreadable.is_empty()
            || !self.shared.is_empty()
            || !self.named.is_empty()
            || self.unlooked
            || self.cluster_pending()
    }

    /// The lines the window shows, one for each thing still here.
    pub fn said(&self) -> Vec<String> {
        let mut lines = Vec::new();
        if !self.images.is_empty() {
            lines.push(format!(
                "{STILL_HERE} OpenBot's software {}.",
                self.images.join(", ")
            ));
        }
        for volume in &self.anonymous {
            if self.unreadable.contains(volume) {
                lines.push(format!(
                    "{STILL_HERE} the storage volume {volume}. OpenBot couldn't check that it's empty, so it checks again first."
                ));
            } else {
                lines.push(format!("{STILL_HERE} the storage volume {volume}."));
            }
        }
        for volume in &self.named {
            let name = &volume.name;
            lines.push(match (&volume.look, volume.unchecked) {
                (None, _) => format!(
                    "{KEPT} the storage volume {name}, because OpenBot couldn't check what it held when you confirmed removing it."
                ),
                (Some(_), true) => format!(
                    "{STILL_HERE} the storage volume {name}. OpenBot couldn't check that it hasn't changed, so it checks again first."
                ),
                (Some(_), false) => format!("{STILL_HERE} the storage volume {name}."),
            });
        }
        if self.unlooked {
            lines.push(format!(
                "{STILL_HERE} the earlier OpenBot's storage volumes. OpenBot couldn't list them, so it names them at the next start."
            ));
        }
        for volume in &self.cluster {
            lines.push(format!("{STILL_HERE} the storage volume {volume}."));
        }
        if self.cluster_node.is_some() {
            lines.push(format!(
                "{STILL_HERE} the storage of the earlier OpenBot's local Platform. OpenBot couldn't list it, so it names it at the next start."
            ));
        }
        for path in &self.app_paths {
            lines.push(format!(
                "{STILL_HERE} the earlier OpenBot's app, {}.",
                path.display()
            ));
        }
        for path in &self.settings_paths {
            lines.push(format!(
                "{STILL_HERE} the earlier OpenBot's settings, {}.",
                path.display()
            ));
        }
        for image in &self.images_in_use {
            lines.push(format!(
                "{KEPT} OpenBot's software {image}, because another container uses it."
            ));
        }
        for (image, theirs) in &self.images_named {
            lines.push(format!(
                "{KEPT} OpenBot's software {image}, because it is also named {theirs} on this computer."
            ));
        }
        for volume in &self.not_empty {
            lines.push(format!(
                "{KEPT} the storage volume {volume}, because it holds files that didn't move here."
            ));
        }
        for volume in &self.shared {
            lines.push(format!(
                "{KEPT} the storage volume {volume}, because another container uses it."
            ));
        }
        if !self.downloaded.is_empty() {
            lines.push(format!("{}.", downloaded_said(&self.downloaded)));
        }
        lines
    }
}

#[cfg(test)]
thread_local! {
    /// `RECORDS_FOLDER` for one test's thread.
    static TEST_RECORDS_FOLDER: std::cell::RefCell<Option<PathBuf>> =
        const { std::cell::RefCell::new(None) };
}

/// The folder and the name of the record for the earlier OpenBot at `root`: one for each `root`, in
/// `RECORDS_FOLDER`. None when there is no such folder.
fn record_file(root: &Path) -> Option<(PathBuf, String)> {
    #[cfg(test)]
    let folder = TEST_RECORDS_FOLDER
        .with(|folder| folder.borrow().clone())
        .map(Some);
    #[cfg(not(test))]
    let folder = RECORDS_FOLDER.get().cloned();
    let Some(folder) = folder else {
        return Some((root.to_path_buf(), FILE.to_owned()));
    };
    use sha2::Digest as _;
    let of = sha2::Sha256::digest(root.as_os_str().as_encoded_bytes());
    let of = crate::move_to_cloud::hex(&of);
    folder.map(|folder| (folder, format!("{RECORD_NAME}{}.json", &of[..16])))
}

/// What is on record for `root`: nothing when there is no record, an error when it can't be read.
fn read_record(root: &Path) -> Result<Record, String> {
    let Some((folder, name)) = record_file(root) else {
        return Ok(Record::default());
    };
    match std::fs::read(folder.join(name)) {
        Ok(bytes) => serde_json::from_slice(&bytes).map_err(|error| error.to_string()),
        Err(error)
            if matches!(
                error.kind(),
                std::io::ErrorKind::NotFound | std::io::ErrorKind::NotADirectory
            ) =>
        {
            Ok(Record::default())
        }
        Err(error) => Err(error.to_string()),
    }
}

/// What is on record for `root`. Nothing when there is no record, or it can't be read.
pub fn recorded(root: &Path) -> Record {
    read_record(root).unwrap_or_else(|error| {
        log::warn!("[uninstall] the record of what is left can't be read: {error}");
        Record::default()
    })
}

/// Whether a removal of the OpenBot at `root` has anything on record, readable or not.
pub fn on_record(root: &Path) -> bool {
    record_file(root)
        .is_some_and(|(folder, name)| std::fs::symlink_metadata(folder.join(name)).is_ok())
}

/// Whether what is on record for `root` is for a later try, or can't be read to tell.
pub fn kept_for_later(root: &Path) -> bool {
    read_record(root).map_or(true, |record| record.retry_due())
}

/// The record for `root` taken away: its removal is done.
pub fn forget_record(root: &Path) {
    let Some((folder, name)) = record_file(root) else {
        return;
    };
    match std::fs::remove_file(folder.join(name)) {
        Err(error)
            if !matches!(
                error.kind(),
                std::io::ErrorKind::NotFound | std::io::ErrorKind::NotADirectory
            ) =>
        {
            log::warn!("[uninstall] the record of what is left wasn't removed: {error}");
        }
        _ => {}
    }
}

/// Every record in `folder` (`RECORDS_FOLDER`) taken away, as native itself is uninstalled with its
/// data: no later start of it tries again.
pub fn forget_records(folder: &Path) {
    for entry in std::fs::read_dir(folder).into_iter().flatten().flatten() {
        if entry.file_name().to_string_lossy().starts_with(RECORD_NAME) {
            if let Err(error) = std::fs::remove_file(entry.path()) {
                log::warn!("[uninstall] {}: {error}", entry.path().display());
            }
        }
    }
}

/// `record` written for `root`, or taken away once it holds nothing. One that can't be read is left
/// as it is, never written over.
fn write(root: &Path, record: &Record) {
    if let Err(error) = read_record(root) {
        log::warn!("[uninstall] the record of what is left can't be read, and stays: {error}");
        return;
    }
    if record.is_empty() {
        forget_record(root);
        return;
    }
    let Some((folder, name)) = record_file(root) else {
        log::warn!("[uninstall] this account has no folder to keep what is left on record in");
        return;
    };
    // The installation folder stays while anything of it is tried again.
    let held = root.is_dir() || (record.retry_due() && std::fs::create_dir_all(root).is_ok());
    if folder == root && !held {
        return;
    }
    let written = private_folder(&folder)
        .and_then(|()| crate::preparation::write_checkpoint(&folder, &name, record));
    if let Err(error) = written {
        log::warn!("[uninstall] the record of what is left wasn't written: {error}");
    }
}

/// `folder` made, for this account alone, when it isn't there.
fn private_folder(folder: &Path) -> Result<(), String> {
    let mut make = std::fs::DirBuilder::new();
    make.recursive(true);
    #[cfg(unix)]
    std::os::unix::fs::DirBuilderExt::mode(&mut make, 0o700);
    make.create(folder)
        .map_err(|error| format!("{}: {error}", folder.display()))
}

/// `change` made to the record in `root`.
fn update(root: &Path, change: impl FnOnce(&mut Record)) {
    let mut record = recorded(root);
    change(&mut record);
    write(root, &record);
}

/// Seconds since 1970, now.
fn now() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|since| since.as_secs())
        .unwrap_or_default()
}

/**
The confirmed removal of the earlier OpenBot at `root` begins: when, and its Compose project
(`project`), on record before anything goes, so a later launch can tell it set up or run again
(`retry`).
*/
pub fn note_removal(root: &Path, project: &str) {
    let at = now();
    update(root, |record| {
        record.removed_at = Some(at);
        record.project = Some(project.to_owned());
    });
}

/// The engine the earlier OpenBot at `root` runs on, on record for a later try.
pub fn note_engine(root: &Path, engine: &crate::engine::Address) {
    update(root, |record| record.engine = Some(engine.clone()));
}

/// The images that stayed after a removal (`superseded_images::remove_own_from`), on record.
pub fn record_images(root: &Path, stayed: &[String], in_use: &[String]) {
    update(root, |record| {
        record.images = stayed.to_vec();
        record.images_in_use = in_use.to_vec();
    });
}

/// The images that stayed after a removal because they also hold a name OpenBot didn't give them
/// (`superseded_images::Removed::named`), on record to be said.
pub fn record_images_named(root: &Path, named: &[(String, String)]) {
    if named.is_empty() {
        return;
    }
    update(root, |record| record.images_named = named.to_vec());
}

/**
An update the earlier OpenBot downloaded and kept no record of (`downloaded`, each with its size when
known) on `engine`: on record in `root` to be said once, and in `file` (`DOWNLOADED_FILE`), when
there is one, for the window's Remove it (`remove_downloaded`).
*/
pub fn record_downloaded(
    root: &Path,
    engine: &crate::engine::Address,
    downloaded: &[(String, Option<u64>)],
    file: Option<&Path>,
) {
    let images: Vec<Downloaded> = downloaded
        .iter()
        .map(|(name, bytes)| Downloaded {
            name: name.clone(),
            bytes: *bytes,
        })
        .collect();
    // Only ever added to: an engine that couldn't list its images this time takes no offer away.
    if let Some(file) = file.filter(|_| !images.is_empty()) {
        write_downloaded(
            file,
            &DownloadedUpdate {
                engine: engine.clone(),
                images: images.clone(),
            },
        );
    }
    update(root, |record| record.downloaded = images);
}

/// What the engine does with volumes, so the removal can be tested against one that behaves as
/// Podman and Docker do.
pub trait Volumes {
    /// Every volume mounted by a container, running or stopped, of the Compose project `project`.
    fn mounted_by(&mut self, project: &str) -> Result<Vec<String>, String>;
    /// Whether the engine has the volume `name`.
    fn exists(&mut self, name: &str) -> Result<bool, String>;
    /// How many entries the volume `name` holds, read without changing it.
    fn entries(&mut self, name: &str) -> Result<usize, String>;
    /// `volume rm`, never forced.
    fn remove(&mut self, name: &str) -> Result<(), String>;
    /// The containers, running or stopped, of the Compose project `project`, by id.
    fn containers_of(&mut self, project: &str) -> Result<Vec<String>, String>;
    /// When the container `id` last started, in seconds since 1970 (`State.StartedAt`).
    fn started_at(&mut self, id: &str) -> Result<u64, String>;
    /// The volumes Compose made for the project `project`, by the label it gives them.
    fn labelled(&mut self, project: &str) -> Result<Vec<String>, String>;
    /// What the volume `name` holds, read without changing it: the same answer while nothing in it
    /// changed.
    fn look(&mut self, name: &str) -> Result<String, String>;
    /// Whether an image is left on the engine to read a volume with (`entries`, `look`).
    fn can_read(&mut self) -> bool;
    /// Every volume the container named exactly `name` mounts, running or stopped: none when
    /// there is no such container.
    fn mounted_by_container(&mut self, name: &str) -> Result<Vec<String>, String>;
    /// Whether any container, running or stopped, mounts the volume `name`.
    fn mounted(&mut self, name: &str) -> Result<bool, String>;
    /// Every container, running or stopped, that mounts the volume `name`.
    fn mounters(&mut self, name: &str) -> Result<Vec<Mounter>, String>;
    /// Whether the volume `name` is the earlier OpenBot's by the labels it was made with
    /// (`openbots_volume`), its Compose project being `project`.
    fn openbots(&mut self, name: &str, project: Option<&str>) -> Result<bool, String>;
}

/**
Whether a volume named `name` with the labels `labels` is the earlier OpenBot's: made by Compose for
its project `project`, by its supervisor for a Bot of its, or by its local Platform cluster, each by
the name and the label its maker gives it.
*/
fn openbots_volume(name: &str, labels: &serde_json::Value, project: Option<&str>) -> bool {
    let label = |key: &str| labels[key].as_str().filter(|value| !value.is_empty());
    let compose = project.is_some_and(|project| {
        label("com.docker.compose.project") == Some(project)
            && name.starts_with(&format!("{project}_"))
    });
    let supervisor = label("openbot.supervisor") == Some("true")
        && label("openbot.namespace")
            .zip(label("openbot.bot-id"))
            .is_some_and(|(namespace, bot)| {
                crate::stack::SUPERVISOR_VOLUME_KINDS
                    .iter()
                    .any(|kind| name == format!("{namespace}-{kind}-{bot}"))
            });
    let cluster = label("k3d.cluster").is_some_and(|cluster| {
        crate::local_eval::StackId::parse(cluster).is_ok()
            && name == format!("k3d-{cluster}-images")
    });
    compose || supervisor || cluster
}

/// The engine the earlier OpenBot ran on, as a later launch's retry works on it: its images and its
/// volumes.
pub trait Engine: crate::superseded_images::Images + Volumes {}

impl<T: crate::superseded_images::Images + Volumes> Engine for T {}

/// `Volumes` on the engine the installation at `root` runs on.
pub struct OnEngine<'a> {
    pub engine: &'a crate::engine::Address,
    pub root: &'a Path,
}

impl OnEngine<'_> {
    fn run(&self, args: &[&str]) -> Result<String, String> {
        let output = self
            .engine
            .command()
            .current_dir(self.root)
            .args(args)
            .stdin(std::process::Stdio::null())
            .output()
            .map_err(|error| error.to_string())?;
        if output.status.success() {
            Ok(String::from_utf8_lossy(&output.stdout).into_owned())
        } else {
            Err(crate::quiet::said(&output.stderr))
        }
    }

    /// An image of OpenBot's own the engine still has, none pulled, that has every command reading
    /// a volume needs (`pick_reader`): checked in a throwaway container with no volume mounted.
    fn reader(&self) -> Option<String> {
        let mut images: Vec<String> = crate::superseded_images::own(self.root)
            .into_iter()
            .map(|image| crate::image_mirror::local_name(&image))
            .collect();
        images.extend(recorded(self.root).images);
        images.dedup();
        let present: Vec<String> = images
            .into_iter()
            .filter(|image| crate::preparation::image_present(self.engine, image).unwrap_or(false))
            .collect();
        pick_reader(present, |image| {
            self.run_in(image, None, READER_TOOLS).is_ok()
        })
    }
}

impl Volumes for OnEngine<'_> {
    fn mounted_by(&mut self, project: &str) -> Result<Vec<String>, String> {
        let label = format!("label=com.docker.compose.project={project}");
        let ids = self.run(&["ps", "--all", "--quiet", "--filter", &label])?;
        let ids: Vec<&str> = ids.split_whitespace().collect();
        if ids.is_empty() {
            return Ok(Vec::new());
        }
        let mut args = vec![
            "container",
            "inspect",
            "--format",
            "{{range .Mounts}}{{if eq .Type \"volume\"}}{{.Name}} {{end}}{{end}}",
        ];
        args.extend(ids);
        Ok(self
            .run(&args)?
            .split_whitespace()
            .map(str::to_owned)
            .collect())
    }

    fn exists(&mut self, name: &str) -> Result<bool, String> {
        let listed = self.run(&["volume", "ls", "--quiet"])?;
        Ok(listed.lines().any(|line| line.trim() == name))
    }

    fn entries(&mut self, name: &str) -> Result<usize, String> {
        self.read_in(name, "ls -A /volume | wc -l")?
            .trim()
            .parse()
            .map_err(|_| format!("the listing of {name} can't be read"))
    }

    fn remove(&mut self, name: &str) -> Result<(), String> {
        self.run(&["volume", "rm", name]).map(|_| ())
    }

    fn containers_of(&mut self, project: &str) -> Result<Vec<String>, String> {
        let label = format!("label=com.docker.compose.project={project}");
        self.run(&["ps", "--all", "--quiet", "--no-trunc", "--filter", &label])
            .map(|ids| ids.split_whitespace().map(str::to_owned).collect())
    }

    /// As JSON, the same on both engines: Docker keeps it as an RFC 3339 string, Podman as a Go
    /// time, which its JSON writes as RFC 3339 too.
    fn started_at(&mut self, id: &str) -> Result<u64, String> {
        let said = self.run(&[
            "container",
            "inspect",
            "--format",
            "{{json .State.StartedAt}}",
            id,
        ])?;
        started_from(&said)
    }

    fn labelled(&mut self, project: &str) -> Result<Vec<String>, String> {
        let label = format!("label=com.docker.compose.project={project}");
        self.run(&["volume", "ls", "--quiet", "--filter", &label])
            .map(|listed| listed.split_whitespace().map(str::to_owned).collect())
    }

    /// When the engine made it, and each entry's path, size and change times, summed: any file
    /// added, removed or written to changes it.
    fn look(&mut self, name: &str) -> Result<String, String> {
        let made = self.run(&["volume", "inspect", "--format", "{{.CreatedAt}}", name])?;
        let summed = self.read_in(name, &look_script("/volume"))?;
        Ok(format!("{} {}", made.trim(), summed.trim()))
    }

    fn can_read(&mut self) -> bool {
        self.reader().is_some()
    }

    fn openbots(&mut self, name: &str, project: Option<&str>) -> Result<bool, String> {
        let said = self.run(&["volume", "inspect", "--format", "{{json .Labels}}", name])?;
        let labels = serde_json::from_str(said.trim())
            .map_err(|error| format!("the labels of {name} can't be read: {error}"))?;
        Ok(openbots_volume(name, &labels, project))
    }

    fn mounted_by_container(&mut self, name: &str) -> Result<Vec<String>, String> {
        let names = self.run(&["ps", "--all", "--format", "{{.Names}}"])?;
        if !names.lines().any(|line| line.trim() == name) {
            return Ok(Vec::new());
        }
        Ok(self
            .run(&[
                "container",
                "inspect",
                "--format",
                "{{range .Mounts}}{{if eq .Type \"volume\"}}{{.Name}} {{end}}{{end}}",
                name,
            ])?
            .split_whitespace()
            .map(str::to_owned)
            .collect())
    }

    fn mounted(&mut self, name: &str) -> Result<bool, String> {
        let filter = format!("volume={name}");
        self.run(&["ps", "--all", "--quiet", "--filter", &filter])
            .map(|ids| !ids.trim().is_empty())
    }

    /// By `container inspect`, the same on both engines, one container a line, its fields apart by
    /// `|`, which no name, label or path of these has: Docker writes a name with a leading `/`. A
    /// volume's name has only letters, digits, `_`, `.` and `-`, so it reads as itself in the
    /// template.
    fn mounters(&mut self, name: &str) -> Result<Vec<Mounter>, String> {
        let filter = format!("volume={name}");
        let ids = self.run(&["ps", "--all", "--quiet", "--filter", &filter])?;
        let ids: Vec<&str> = ids.split_whitespace().collect();
        if ids.is_empty() {
            return Ok(Vec::new());
        }
        let format = format!(
            "{{{{.Name}}}}|{{{{index .Config.Labels \"com.docker.compose.project\"}}}}|\
             {{{{index .Config.Labels \"com.docker.compose.service\"}}}}|\
             {{{{range .Mounts}}}}{{{{if eq .Name \"{name}\"}}}}{{{{.Destination}}}}{{{{end}}}}{{{{end}}}}"
        );
        let mut args = vec!["container", "inspect", "--format", &format];
        args.extend(ids);
        Ok(self
            .run(&args)?
            .lines()
            .filter(|line| !line.trim().is_empty())
            .map(|line| {
                let mut parts = line.trim().splitn(4, '|');
                let mut next = || parts.next().unwrap_or_default().to_owned();
                Mounter {
                    container: next().trim_start_matches('/').to_owned(),
                    project: next(),
                    service: next(),
                    destination: next(),
                }
            })
            .collect())
    }
}

/// A container's `State.StartedAt` as the engine's JSON gives it, in seconds since 1970. One never
/// started gives Go's zero time, which reads as long ago.
fn started_from(said: &str) -> Result<u64, String> {
    let text: String =
        serde_json::from_str(said.trim()).map_err(|error| format!("{}: {error}", said.trim()))?;
    let at = time::OffsetDateTime::parse(&text, &time::format_description::well_known::Rfc3339)
        .map_err(|error| format!("{text}: {error}"))?;
    Ok(u64::try_from(at.unix_timestamp()).unwrap_or(0))
}

/**
The shell script `Volumes::look` runs in `folder`: each entry's path, size and change times, sorted
and summed. Every step must succeed, or the script fails: a folder that can't be read, or a `stat`
that is missing or fails, would otherwise sum a list that is partial or empty, the same each time,
so a volume that changed would read as unchanged. No `pipefail`, which not every `sh` has: each
step's own exit status is checked. `sort` in the C locale: a later look can run in another image
(`pick_reader`), whose locale would order the same list differently and sum it differently.
*/
fn look_script(folder: &str) -> String {
    format!(
        "set -e\n\
         cd '{folder}'\n\
         list=$(find . -exec stat -c '%n %s %Y %Z' {{}} +)\n\
         sorted=$(printf '%s\\n' \"$list\" | LC_ALL=C sort)\n\
         printf '%s\\n' \"$sorted\" | sha256sum\n"
    )
}

impl OnEngine<'_> {
    /// `script` run on the volume `name` in a throwaway container of an image OpenBot already has,
    /// with the volume read-only and `nocopy`, so nothing is written to it, and nothing else
    /// mounted or reachable.
    fn read_in(&self, name: &str, script: &str) -> Result<String, String> {
        let image = self
            .reader()
            .ok_or("no image of OpenBot's is left that can read it")?;
        self.run_in(&image, Some(name), script)
    }

    /// `script` run by `sh` in a throwaway container of `image`, never pulled, with no network, no
    /// capability but reading past file modes, and `volume`, when given, mounted read-only and
    /// `nocopy` at `/volume`.
    fn run_in(&self, image: &str, volume: Option<&str>, script: &str) -> Result<String, String> {
        let name = format!("openbot-look-{}", uuid::Uuid::new_v4().simple());
        let mut said = None;
        for args in run_in_commands(image, volume, script, &name) {
            let args: Vec<&str> = args.iter().map(String::as_str).collect();
            let ran = self.run(&args);
            said.get_or_insert(ran);
        }
        said.unwrap_or_else(|| Err("nothing was run".to_owned()))
    }
}

/**
The engine's commands for `OnEngine::run_in`, in order: what the first says is the answer. A
container run with `--rm` takes the unnamed volumes it mounted with it when it ends, on Podman, so
one that reads a volume is named `name`, run without it, then removed alone, never with `-v`.
*/
fn run_in_commands(
    image: &str,
    volume: Option<&str>,
    script: &str,
    name: &str,
) -> Vec<Vec<String>> {
    let Some(volume) = volume else {
        let mut run = vec!["run".to_owned(), "--rm".to_owned()];
        run.extend(run_in_args(image, None, script));
        return vec![run];
    };
    let mut run = ["run", "--name", name].map(str::to_owned).to_vec();
    run.extend(run_in_args(image, Some(volume), script));
    vec![run, vec!["rm".to_owned(), name.to_owned()]]
}

/// The engine's arguments for `OnEngine::run_in`, after `run` and how its container ends.
fn run_in_args(image: &str, volume: Option<&str>, script: &str) -> Vec<String> {
    let mut args: Vec<String> = [
        "--pull",
        "never",
        "--network",
        "none",
        "--security-opt",
        "no-new-privileges:true",
        "--cap-drop",
        "ALL",
        "--cap-add",
        "DAC_READ_SEARCH",
        "--user",
        "0:0",
    ]
    .map(str::to_owned)
    .to_vec();
    if let Some(name) = volume {
        args.extend(["--volume".to_owned(), format!("{name}:/volume:ro,nocopy")]);
    }
    args.extend(["--entrypoint", "sh", image, "-c", script].map(str::to_owned));
    args
}

/// Every command `look_script` and `Volumes::entries` run, checked in an image before it reads a
/// volume: a minimal image can lack one (`find` is missing from the object store's).
const READER_TOOLS: &str =
    "for tool in sh find stat sort sha256sum ls wc; do command -v \"$tool\" >/dev/null || exit 1; done";

/**
The image to read a volume with: the first of `candidates` (OpenBot's own, in the order it prefers
them) that `can_run` says has every command reading needs (`READER_TOOLS`). None when none has:
nothing is read, and a volume stays and is named, as when a read fails.
*/
fn pick_reader(candidates: Vec<String>, mut can_run: impl FnMut(&str) -> bool) -> Option<String> {
    candidates.into_iter().find(|image| {
        let fit = can_run(image);
        if !fit {
            log::info!(
                "[uninstall] {image} lacks a command reading a volume needs; trying the next"
            );
        }
        fit
    })
}

/// The images on the same engine, as `superseded_images` removes them.
impl crate::superseded_images::Images for OnEngine<'_> {
    fn remove(&mut self, reference: &str) -> Result<(), String> {
        self.images().remove(reference)
    }
    fn present(&mut self, reference: &str) -> Result<bool, String> {
        self.images().present(reference)
    }
    fn in_use(&mut self, reference: &str) -> Result<bool, String> {
        self.images().in_use(reference)
    }
    fn names(&mut self) -> Result<Vec<String>, String> {
        self.images().names()
    }
    fn size(&mut self, reference: &str) -> Result<u64, String> {
        self.images().size(reference)
    }
    fn names_for(&mut self, reference: &str) -> Result<Vec<String>, String> {
        self.images().names_for(reference)
    }
}

impl<'a> OnEngine<'a> {
    fn images(&self) -> crate::superseded_images::OnEngine<'a> {
        crate::superseded_images::OnEngine {
            engine: self.engine,
            root: self.root,
        }
    }
}

/// A volume the engine named itself: 64 lowercase hex digits. Compose names every volume it is
/// given a name for after its project.
pub fn unnamed(name: &str) -> bool {
    name.len() == 64
        && name
            .bytes()
            .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
}

/**
The unnamed volumes the containers of Regular's Compose project `project` hold, by their exact
names, added to the record in `root` before the containers go: once they are gone, nothing on the
engine says whose these volumes were. Asked before every `compose down` of Regular.
*/
pub fn note_anonymous(volumes: &mut dyn Volumes, root: &Path, project: &str) {
    let mounted = match volumes.mounted_by(project) {
        Ok(mounted) => mounted,
        Err(error) => {
            log::warn!("[uninstall] the volumes of {project}'s containers can't be read: {error}");
            return;
        }
    };
    let found: Vec<String> = mounted.into_iter().filter(|name| unnamed(name)).collect();
    if found.is_empty() {
        return;
    }
    log::info!(
        "[uninstall] noted {} unnamed volume(s) of {project}'s containers",
        found.len()
    );
    update(root, |record| {
        for name in found {
            if !record.anonymous.contains(&name) {
                record.anonymous.push(name);
            }
        }
    });
}

/**
The unnamed volumes on record in `root` (`note_anonymous`) removed, each only once it is checked
empty right before: one that holds anything stays, and is said; one that can't be checked, or that
the engine won't remove, stays on record for the next try. One the engine no longer has is done.
*/
pub fn remove_anonymous(volumes: &mut dyn Volumes, root: &Path) {
    let mut record = recorded(root);
    let mut still = Vec::new();
    record.unreadable.clear();
    for name in std::mem::take(&mut record.anonymous) {
        if !unnamed(&name) {
            log::warn!("[uninstall] {name} isn't an unnamed volume; it stays");
            continue;
        }
        match volumes.exists(&name) {
            Ok(false) => {
                log::info!("[uninstall] the volume {name} is already gone");
                continue;
            }
            Ok(true) => {}
            Err(error) => {
                log::warn!("[uninstall] whether {name} is there can't be told: {error}");
                record.unreadable.push(name.clone());
                still.push(name);
                continue;
            }
        }
        match volumes.entries(&name) {
            Ok(0) => match volumes.remove(&name) {
                Ok(()) => log::info!("[uninstall] removed the empty volume {name}"),
                // Gone between the check and the delete ("no such volume"): what the removal wanted.
                Err(error) if volumes.exists(&name) == Ok(false) => {
                    log::info!("[uninstall] the empty volume {name} was already gone ({error})");
                }
                Err(error) => {
                    log::warn!("[uninstall] removing the volume {name} failed: {error}");
                    still.push(name);
                }
            },
            Ok(count) => {
                log::warn!("[uninstall] the volume {name} holds {count} entries; it stays");
                if !record.not_empty.contains(&name) {
                    record.not_empty.push(name);
                }
            }
            Err(error) => {
                log::warn!("[uninstall] the volume {name} can't be read: {error}");
                record.unreadable.push(name.clone());
                still.push(name);
            }
        }
    }
    record.anonymous = still;
    write(root, &record);
}

/**
The volumes the earlier OpenBot at `root` owns, by exact name, added to its record right before a
move to OpenBot Cloud stops it, while its containers are still there (`Record::own_at_stop`): every
volume the containers of its Compose project `project`, or its local Platform cluster's server
`node` (`cluster_node`), mount, named or not. A volume another container mounts too is never
counted as its own, and one on the list from an earlier stop that another container mounts by now
comes off it. When the containers or their volumes can't be read, nothing changes: with no list on
record, a later Remove keeps every volume and says so.
*/
pub fn note_own_at_stop(
    volumes: &mut dyn Volumes,
    root: &Path,
    project: &str,
    node: Result<Option<String>, String>,
) {
    let node = node.unwrap_or_else(|error| {
        log::warn!("[move] which local Platform is the earlier OpenBot's can't be told: {error}");
        None
    });
    let mut mounted = match volumes.mounted_by(project) {
        Ok(mounted) => mounted,
        Err(error) => {
            log::warn!("[move] the volumes of {project}'s containers can't be read: {error}");
            return;
        }
    };
    if let Some(node) = &node {
        match volumes.mounted_by_container(node) {
            Ok(found) => mounted.extend(found),
            Err(error) => {
                log::warn!("[move] the volumes {node} mounts can't be read: {error}");
                return;
            }
        }
    }
    // The ones already on the list are asked again too: another container may mount one by now.
    mounted.extend(recorded(root).own_at_stop.unwrap_or_default());
    mounted.sort();
    mounted.dedup();
    let mut own = Vec::new();
    let mut mounts = Vec::new();
    let mut theirs_too = Vec::new();
    for name in mounted {
        match volumes.mounters(&name) {
            Ok(by)
                if by.iter().all(|by| {
                    by.project == project || node.as_deref() == Some(by.container.as_str())
                }) =>
            {
                if unnamed(&name) {
                    mounts.extend(by.into_iter().map(|by| OwnMount {
                        volume: name.clone(),
                        cluster_server: node.as_deref() == Some(by.container.as_str()),
                        container: by.container,
                        service: by.service,
                        destination: by.destination,
                    }));
                }
                own.push(name)
            }
            Ok(_) => {
                log::warn!(
                    "[move] another container mounts the volume {name} too; it isn't counted as the earlier OpenBot's"
                );
                theirs_too.push(name);
            }
            Err(error) => {
                log::warn!("[move] what mounts the volume {name} can't be read: {error}");
                return;
            }
        }
    }
    log::info!(
        "[move] noted {} volume(s) of the earlier OpenBot's own before its stop",
        own.len()
    );
    update(root, |record| {
        let list = record.own_at_stop.get_or_insert_with(Vec::new);
        list.retain(|name| !theirs_too.contains(name));
        for name in own {
            if !list.contains(&name) {
                list.push(name);
            }
        }
        record
            .own_mounts
            .retain(|mount| !theirs_too.contains(&mount.volume));
        for mount in mounts {
            if !record.own_mounts.contains(&mount) {
                record.own_mounts.push(mount);
            }
        }
    });
}

/**
The volumes on record in `root` as the earlier OpenBot's own (`note_own_at_stop`) removed, at
Remove earlier OpenBot once its containers went: each one no container mounts any more. A named one
goes only where its labels say it is the earlier OpenBot's (`Volumes::openbots`); any other stays, is
said, and comes off the list. An unnamed one goes only where it holds nothing, or only what its
local Platform ran on (`RUNTIME_ONLY`); one holding files anywhere else stays, and is said
(`Record::not_empty`), as is one that can't be read (`Record::unreadable`). One a container still
mounts stays, and is said (`Record::shared`); one that can't be checked or removed stays on the
list. One the engine no longer has is done, and off every list of what is still here. With no list
on record, nothing is removed. What stays, in the window's lines.
*/
pub fn remove_own_at_stop(volumes: &mut dyn Volumes, root: &Path) -> Vec<String> {
    let mut record = recorded(root);
    let Some(own) = record.own_at_stop.take() else {
        log::warn!("[move] no record says which volumes are the earlier OpenBot's; they stay");
        return Vec::new();
    };
    let project = record
        .project
        .clone()
        .unwrap_or_else(|| crate::stack::recorded_project(root));
    let mut left = Vec::new();
    let mut said = Vec::new();
    for name in own {
        match volumes.exists(&name) {
            Ok(false) => continue,
            Ok(true) => {}
            Err(error) => {
                log::warn!("[move] whether {name} is there can't be told: {error}");
                left.push(name);
                continue;
            }
        }
        if !unnamed(&name) {
            match volumes.openbots(&name, Some(&project)) {
                Ok(true) => {}
                Ok(false) => {
                    log::warn!("[move] the volume {name} isn't the earlier OpenBot's; it stays");
                    said.push(format!(
                        "{KEPT} the storage volume {name}, because nothing on it says it is the earlier OpenBot's."
                    ));
                    continue;
                }
                Err(error) => {
                    log::warn!("[move] whose the volume {name} is can't be told: {error}");
                    left.push(name);
                    continue;
                }
            }
        }
        match volumes.mounters(&name) {
            Ok(by) if by.is_empty() => {
                // An unnamed one goes only once checked empty, or where it holds only what its
                // local Platform ran on; one with files anywhere else stays, and is said.
                if unnamed(&name) && !runtime_only(&record, &name) {
                    match volumes.entries(&name) {
                        Ok(0) => {}
                        Ok(count) => {
                            log::warn!("[move] the volume {name} holds {count} entries; it stays");
                            forget(&mut record, &name);
                            record.not_empty.push(name.clone());
                            said.push(format!(
                                "{KEPT} the storage volume {name}, because it holds files that didn't move here."
                            ));
                            left.push(name);
                            continue;
                        }
                        Err(error) => {
                            log::warn!("[move] the volume {name} can't be read: {error}; it stays");
                            forget(&mut record, &name);
                            record.unreadable.push(name.clone());
                            said.push(format!(
                                "{KEPT} the storage volume {name}, because OpenBot couldn't check what it holds."
                            ));
                            left.push(name);
                            continue;
                        }
                    }
                }
                match volumes.remove(&name) {
                    Ok(()) => {
                        log::info!("[move] removed the earlier OpenBot's volume {name}");
                        forget(&mut record, &name);
                    }
                    Err(error) if volumes.exists(&name) == Ok(false) => {
                        log::info!("[move] the volume {name} was already gone ({error})");
                        forget(&mut record, &name);
                    }
                    Err(error) => {
                        log::warn!("[move] removing the volume {name} failed: {error}");
                        left.push(name);
                    }
                }
            }
            Ok(_) => {
                log::warn!("[move] another container mounts the volume {name}; it stays");
                if !record.shared.contains(&name) {
                    record.shared.push(name.clone());
                }
                said.push(format!(
                    "{KEPT} the storage volume {name}, because another container uses it."
                ));
                left.push(name);
            }
            Err(error) => {
                log::warn!("[move] what mounts the volume {name} can't be read: {error}");
                left.push(name);
            }
        }
    }
    record.own_at_stop = Some(left);
    write(root, &record);
    said
}

/// The volume `name` off every list of the record that names it as still here: it is gone, or
/// said again by the caller.
fn forget(record: &mut Record, name: &str) {
    for list in [
        &mut record.anonymous,
        &mut record.not_empty,
        &mut record.unreadable,
    ] {
        list.retain(|volume| volume != name);
    }
}

/**
Why the engine `machine` (the words for it) stays, once the earlier OpenBot's own volumes went
(`remove_own_at_stop`) and `listed` were still in it: storage that isn't on the record as the
earlier OpenBot's, by name; its own that stayed; or, with no record of which were its own, every
volume in it, kept and said. None when nothing is listed.
*/
pub fn storage_kept_said(root: &Path, listed: &[String], machine: &str) -> Option<String> {
    if listed.is_empty() {
        return None;
    }
    let Some(own) = recorded(root).own_at_stop else {
        return Some(format!(
            "{KEPT} {machine}, because OpenBot has no record of which storage in it is the earlier OpenBot's: {}.",
            listed.join(", ")
        ));
    };
    let (theirs, ours): (Vec<&String>, Vec<&String>) =
        listed.iter().partition(|name| !own.contains(name));
    let names = |list: Vec<&String>| {
        list.iter()
            .map(|name| name.as_str())
            .collect::<Vec<_>>()
            .join(", ")
    };
    Some(match (theirs.is_empty(), ours.is_empty()) {
        (false, true) => format!(
            "{KEPT} {machine}, because it holds storage that isn't the earlier OpenBot's: {}.",
            names(theirs)
        ),
        (true, _) => format!(
            "{KEPT} {machine}, because storage of the earlier OpenBot's in it stays: {}.",
            names(ours)
        ),
        (false, false) => format!(
            "{KEPT} {machine}, because it holds storage that isn't the earlier OpenBot's: {}, and storage of the earlier OpenBot's that stays: {}.",
            names(theirs),
            names(ours)
        ),
    })
}

/// The server container of the local Platform cluster OpenBot created for the installation at
/// `root` (`k3d-<stack>-server-0`), by the stack on its own record: none when there is no record,
/// or the stack isn't OpenBot's alone; an error when the record is there but can't be read.
pub fn cluster_node(root: &Path) -> Result<Option<String>, String> {
    crate::local_eval_state::created_stack(root)
        .map(|stack| stack.map(|stack| format!("k3d-{}-server-0", stack.as_str())))
}

/**
The volumes of the earlier OpenBot's local Platform cluster at `root`, by exact name, on record
before the cluster goes: every volume its server container, `node` (`k3d-<stack>-server-0`, of the
stack on the earlier OpenBot's own record), mounts, its unnamed ones included. Only those: an
unnamed volume no container of its mounts looks the same as any other. After the cluster's delete,
the ones still there are named and removed only while unchanged (`record_named`). Names already on
record stay: a server gone since an earlier try reads as mounting none. Mounts that can't be read
keep `node` on record for the next start to ask again (`Record::cluster_node`); a record of the
stack that can't be read leaves its volumes never looked at (`Record::unlooked`). Only for a
confirmed removal (`note_removal`).
*/
pub fn note_cluster(volumes: &mut dyn Volumes, root: &Path, node: Result<Option<String>, String>) {
    if recorded(root).removed_at.is_none() {
        return;
    }
    let node = match node {
        Ok(Some(node)) => node,
        Ok(None) => return,
        Err(error) => {
            log::warn!(
                "[uninstall] which local Platform is the earlier OpenBot's can't be told: {error}"
            );
            update(root, |record| record.unlooked = true);
            return;
        }
    };
    match volumes.mounted_by_container(&node) {
        Ok(found) => {
            log::info!(
                "[uninstall] noted {} volume(s) {node} mounts: {}",
                found.len(),
                found.join(", ")
            );
            update(root, |record| {
                // Its mounts read now: none waits for a later start to read them.
                if !found.is_empty() {
                    record.cluster_node = None;
                }
                for name in found {
                    if !record.cluster.contains(&name) {
                        record.cluster.push(name);
                    }
                }
            });
        }
        Err(error) => {
            log::warn!("[uninstall] the volumes {node} mounts can't be read: {error}");
            update(root, |record| record.cluster_node = Some(node));
        }
    }
}

/**
The local Platform cluster volumes on record in `root` that its removal never named (`note_cluster`),
named now without a look, so never removed: the removal stopped before it named them, or its
server's mounts were read only now. One the engine no longer has is done.
*/
fn name_cluster_unlooked(volumes: &mut dyn Volumes, root: &Path) {
    let mut record = recorded(root);
    for name in std::mem::take(&mut record.cluster) {
        if matches!(volumes.exists(&name), Ok(false)) {
            continue;
        }
        if record.named.iter().any(|volume| volume.name == name) {
            continue;
        }
        log::warn!(
            "[scv1 move] the volume {name} of the earlier local Platform is named, unlooked"
        );
        record.named.push(NamedVolume {
            name,
            look: None,
            unchecked: false,
        });
    }
    write(root, &record);
}

/**
The local Platform cluster's server on record in `root`, whose mounts couldn't be read at the
removal (`Record::cluster_node`), asked again: what it mounts is named without a look and never
removed (`name_cluster_unlooked`). With the server gone, which volumes were its can't be told, and
that is said once. Mounts that still can't be read are asked again at the next start.
*/
fn ask_cluster_node_again(volumes: &mut dyn Volumes, root: &Path) -> Vec<String> {
    let Some(node) = recorded(root).cluster_node else {
        return Vec::new();
    };
    match volumes.mounted_by_container(&node) {
        Ok(found) if found.is_empty() => {
            log::warn!("[scv1 move] {node} is gone; which volumes were its can't be told");
            update(root, |record| record.cluster_node = None);
            vec![PLATFORM_STORAGE_MAY_REMAIN.to_owned()]
        }
        Ok(found) => {
            update(root, |record| {
                record.cluster_node = None;
                for name in found {
                    if !record.cluster.contains(&name) {
                        record.cluster.push(name);
                    }
                }
            });
            Vec::new()
        }
        Err(error) => {
            log::warn!("[scv1 move] the volumes {node} mounts can't be read: {error}");
            Vec::new()
        }
    }
}

/**
The named volumes of the earlier OpenBot at `root` its confirmed removal didn't remove, on record by
exact name with a look at what each holds now (`Volumes::look`): `candidates`, the ones the removal
was to remove (`None` when they couldn't be listed), the ones Compose labelled for its project, and
its local Platform cluster's (`note_cluster`). Ones an earlier try named keep that try's look.
Shown until they are gone; a later try removes one only while that look is unchanged (`retry`).
When either list couldn't be had, the volumes are on record as never looked at (`Record::unlooked`):
OpenBot's machine stays for them (`holds_machine`), and a later try names them.
*/
pub fn record_named(volumes: &mut dyn Volumes, root: &Path, candidates: Option<&[String]>) {
    let record = recorded(root);
    // Only a move's confirmed removal (`note_removal`) keeps a record for a later try.
    if record.removed_at.is_none() {
        return;
    }
    let mut listed = candidates.is_some();
    let mut names: Vec<String> = candidates.unwrap_or_default().to_vec();
    // Its local Platform cluster's, noted before the cluster's delete (`note_cluster`).
    names.extend(record.cluster.iter().cloned());
    match record.project.as_deref() {
        Some(project) => match volumes.labelled(project) {
            Ok(labelled) => names.extend(labelled),
            Err(error) => {
                log::warn!("[uninstall] {project}'s volumes can't be listed: {error}");
                listed = false;
            }
        },
        None => listed = false,
    }
    if !listed {
        log::warn!("[uninstall] the earlier OpenBot's volumes couldn't all be listed");
        update(root, |record| record.unlooked = true);
    }
    names.sort();
    names.dedup();
    // Named by an earlier try: each stays, with that try's look, until the engine no longer has it.
    let mut named: Vec<NamedVolume> = record
        .named
        .iter()
        .filter(|volume| !matches!(volumes.exists(&volume.name), Ok(false)))
        .cloned()
        .collect();
    for name in names {
        if named.iter().any(|volume| volume.name == name) {
            continue;
        }
        match volumes.exists(&name) {
            Ok(false) => continue,
            Ok(true) => {}
            Err(error) => log::warn!("[uninstall] whether {name} is there can't be told: {error}"),
        }
        let look = volumes
            .look(&name)
            .map_err(|error| log::warn!("[uninstall] {name} can't be looked at: {error}"))
            .ok();
        log::warn!("[uninstall] the volume {name} is still here");
        named.push(NamedVolume {
            name,
            look,
            unchecked: false,
        });
    }
    update(root, |record| {
        record.named = named;
        record.cluster.clear();
    });
}

/// Whether the engine on record for the earlier OpenBot at `root` is OpenBot's own Podman machine.
fn on_own_machine(record: &Record) -> bool {
    record
        .engine
        .as_ref()
        .and_then(|engine| engine.connection.as_deref())
        .is_some_and(|connection| crate::acquire::machine_of(connection) == crate::acquire::MACHINE)
}

/// Whether the engine on record for the earlier OpenBot may be OpenBot's own Podman machine: it is
/// (`on_own_machine`), or it is Podman with no connection name, which can't say whose it is.
fn may_be_own_machine(record: &Record) -> bool {
    on_own_machine(record)
        || record.engine.as_ref().is_some_and(|engine| {
            engine.engine == crate::engine::Engine::Podman && engine.connection.is_none()
        })
}

/// The line the window shows while OpenBot's own Podman machine stays, because a volume in it of
/// the earlier OpenBot's holds files that didn't move, or couldn't be checked.
pub const MACHINE_KEPT: &str =
    "Kept: the software the earlier OpenBot ran on, because storage in it \
     still holds files of yours, or couldn't be checked.";

/**
Whether OpenBot's own Podman machine must stay for the earlier OpenBot at `root`: its engine on
record is that machine, or may be (`may_be_own_machine`), and an unnamed volume there holds files
that didn't move or couldn't be checked, or a named volume of its stayed. Removing the machine
would take them with it.
*/
pub fn holds_machine(root: &Path) -> bool {
    let record = recorded(root);
    may_be_own_machine(&record)
        && (!record.not_empty.is_empty()
            || !record.unreadable.is_empty()
            || !record.named.is_empty()
            || record.unlooked
            || record.cluster_pending())
}

/**
OpenBot's own Podman machine is gone: what the earlier OpenBot at `root` had on it went with it.
When its engine on record was that machine, its images and volumes come off the record, so no later
try waits for an engine that is no longer there.
*/
pub fn machine_removed(root: &Path) {
    if !on_own_machine(&recorded(root)) {
        return;
    }
    log::info!("[uninstall] OpenBot's machine is gone, and the earlier OpenBot's images, volumes and containers with it");
    update(root, |record| {
        record.containers_left.clear();
        record.images.clear();
        record.images_in_use.clear();
        record.anonymous.clear();
        record.not_empty.clear();
        record.unreadable.clear();
        record.named.clear();
        record.unlooked = false;
        record.cluster.clear();
        record.cluster_node = None;
        record.own_at_stop = None;
        record.own_mounts.clear();
        record.shared.clear();
    });
}

/**
No image of OpenBot's is left on the engine to read a volume with, so the volumes of the earlier
OpenBot at `root` that couldn't be read never will be by a later try: each stays, is said once by
name, and comes off the record, instead of "checks again" at every start.
*/
fn unreadable_for_good(root: &Path) -> Vec<String> {
    let mut record = recorded(root);
    let mut said = Vec::new();
    for volume in std::mem::take(&mut record.unreadable) {
        said.push(format!(
            "{KEPT} the storage volume {volume}, because OpenBot has nothing left to check it with."
        ));
    }
    record.named.retain(|volume| {
        if volume.unchecked {
            said.push(format!(
                "{KEPT} the storage volume {}, because OpenBot has nothing left to check it with.",
                volume.name
            ));
        }
        !volume.unchecked
    });
    if !said.is_empty() {
        log::warn!("[scv1 move] no image is left to read the earlier OpenBot's volumes with");
        write(root, &record);
    }
    said
}

/**
The containers of the earlier OpenBot's project that its removal at `root` itself left, noted once
the removal is done with the engine: a later try counts only another container as the earlier
OpenBot run again (`retry`). Not knowing which, none is noted, and any would count.
*/
pub fn note_containers_left(volumes: &mut dyn Volumes, root: &Path) {
    let record = recorded(root);
    let (Some(project), Some(_)) = (record.project.as_deref(), record.removed_at) else {
        return;
    };
    match volumes.containers_of(project) {
        Ok(left) => update(root, |record| record.containers_left = left),
        Err(error) => log::warn!("[uninstall] {project}'s containers can't be listed: {error}"),
    }
}

/// No engine answered at the removal of the earlier OpenBot at `root`, so its named volumes weren't
/// looked at (`unlooked`): a later try names them.
pub fn record_unlooked(root: &Path, unlooked: bool) {
    update(root, |record| record.unlooked = unlooked);
}

/**
The named volumes on record in `root`, tried again: one gone is done; one unchanged since the look
the confirmed removal took is removed by its name, never forced; one that changed is the person's
now, stays, and is said once; one that can't be looked at stays for the next try. When no engine
answered at the removal (`Record::unlooked`), the volumes Compose labelled for its project are
named, and none is removed: nothing shows they are unchanged. Returns the lines said once.
*/
fn retry_named(volumes: &mut dyn Volumes, root: &Path) -> Vec<String> {
    let mut record = recorded(root);
    let mut said = Vec::new();
    let mut still = Vec::new();
    for mut volume in std::mem::take(&mut record.named) {
        let name = volume.name.clone();
        if matches!(volumes.exists(&name), Ok(false)) {
            continue;
        }
        let Some(then) = volume.look.clone() else {
            continue;
        };
        // One with a name says whose it is by its labels. An unnamed one has none: the record, that
        // nothing mounts it, and that it is unchanged are all there is to go by.
        let theirs = !unnamed(&name) && {
            match volumes.openbots(&name, record.project.as_deref()) {
                Ok(openbots) => !openbots,
                Err(error) => {
                    log::warn!("[scv1 move] whose the volume {name} is can't be told: {error}");
                    volume.unchecked = true;
                    still.push(volume);
                    continue;
                }
            }
        };
        if theirs {
            log::warn!("[scv1 move] the volume {name} isn't the earlier OpenBot's; it stays");
            said.push(format!(
                "{KEPT} the storage volume {name}, because nothing on it says it is the earlier OpenBot's."
            ));
            continue;
        }
        match volumes.look(&name) {
            // Unchanged, but a container mounts it: it stays, and is tried again.
            Ok(now) if now == then && !matches!(volumes.mounted(&name), Ok(false)) => {
                log::warn!("[scv1 move] the volume {name} is mounted, or that can't be told; it stays for now");
                volume.unchecked = false;
                still.push(volume);
            }
            Ok(now) if now == then => match volumes.remove(&name) {
                Ok(()) => log::info!("[scv1 move] removed the volume {name}"),
                Err(error) => {
                    log::warn!("[scv1 move] removing the volume {name} failed: {error}");
                    volume.unchecked = false;
                    still.push(volume);
                }
            },
            Ok(_) => {
                log::warn!("[scv1 move] the volume {name} changed since; it stays");
                said.push(format!(
                    "{KEPT} the storage volume {name}, because it changed after you confirmed removing it."
                ));
            }
            Err(error) => {
                log::warn!("[scv1 move] {name} can't be looked at: {error}");
                volume.unchecked = true;
                still.push(volume);
            }
        }
    }
    if record.unlooked {
        if let Some(project) = record.project.clone() {
            match volumes.labelled(&project) {
                Ok(labelled) => {
                    for name in labelled {
                        said.push(format!(
                            "{KEPT} the storage volume {name}, because OpenBot couldn't check what it held when you confirmed removing it."
                        ));
                    }
                    record.unlooked = false;
                }
                Err(error) => {
                    log::warn!("[scv1 move] {project}'s volumes can't be listed: {error}")
                }
            }
        } else {
            record.unlooked = false;
        }
    }
    record.named = still;
    write(root, &record);
    said
}

/**
What a removal of the installation at `root` left, said for the window, after
`uninstall::stop_with` (`left`): its general lines for the images give way to the names on record,
what is on record for a later try stays there, and once nothing is, the folder goes too, with the
files OpenBot wrote there (`uninstall::remove_installation_folder`). A folder still there then holds
files of the person's, and is said.
*/
pub fn settle(root: &Path, home: Option<&Path>, left: Vec<String>) -> Vec<String> {
    let record = recorded(root);
    let mut lines: Vec<String> = left
        .into_iter()
        .filter(|line| record.images.is_empty() || line != crate::uninstall::SOFTWARE_LEFT)
        .filter(|line| record.named.is_empty() || line != crate::uninstall::DATA_LEFT)
        // Gone with OpenBot's machine (`machine_removed`): nothing waits for an engine.
        .filter(|line| record.on_an_engine() || line != crate::uninstall::ENGINE_DIDNT_ANSWER)
        .collect();
    lines.extend(record.said());
    // What a removal left can't be told: it is said, and the folder isn't taken for done.
    if read_record(root).is_err() {
        lines.push(RECORD_UNREAD.to_owned());
        return lines;
    }
    // What stays for good is said once: only what is tried again stays on record.
    write(
        root,
        &Record {
            images: record.images.clone(),
            anonymous: record.anonymous.clone(),
            unreadable: record.unreadable.clone(),
            app_paths: record.app_paths.clone(),
            settings_paths: record.settings_paths.clone(),
            // A volume never looked at is said once, and stays the person's to decide.
            named: record
                .named
                .iter()
                .filter(|volume| volume.look.is_some())
                .cloned()
                .collect(),
            unlooked: record.unlooked,
            removed_at: record.removed_at,
            project: record.project.clone(),
            engine: record.engine.clone(),
            containers_left: record.containers_left.clone(),
            cluster: record.cluster.clone(),
            cluster_node: record.cluster_node.clone(),
            // What the next Remove counts as the earlier OpenBot's own, while its files stay.
            own_at_stop: record.own_at_stop.clone(),
            own_mounts: record.own_mounts.clone(),
            ..Record::default()
        },
    );
    if !record.retry_due() && std::fs::symlink_metadata(root).is_ok() {
        if let Err(error) = crate::uninstall::remove_installation_folder(root, home) {
            log::warn!("[uninstall] {error}");
        }
        // Fails, and changes nothing, when anything is left in it.
        let _ = std::fs::remove_dir(root);
        if std::fs::symlink_metadata(root).is_ok() {
            lines.push(format!(
                "{KEPT} the folder {}, because it holds files OpenBot didn't make.",
                root.display()
            ));
        }
    }
    if !record.retry_due() && std::fs::symlink_metadata(root).is_err() {
        forget_record(root);
    }
    lines
}

/// One place on this computer the earlier OpenBot keeps something: `rest` under `base`, a folder
/// every account has.
struct Place {
    base: PathBuf,
    rest: PathBuf,
}

impl Place {
    fn new(base: &Path, rest: impl Into<PathBuf>) -> Self {
        Self {
            base: base.to_path_buf(),
            rest: rest.into(),
        }
    }

    fn path(&self) -> PathBuf {
        self.base.join(&self.rest)
    }

    /// Whether its folder really is under `base`: no link on the way leads anywhere else.
    fn direct(&self) -> bool {
        let folder = |path: &Path| path.parent().map(Path::to_path_buf).unwrap_or_default();
        match (
            self.base.canonicalize(),
            folder(&self.path()).canonicalize(),
        ) {
            (Ok(base), Ok(real)) => real == base.join(folder(&self.rest)),
            _ => false,
        }
    }
}

/**
Every place a later try may remove the earlier OpenBot's app and settings from, worked out afresh
from this computer's folders, as the removal itself does (`MacPlaces::places`,
`WindowsPlaces::places`). A path on record counts only when it is one of these (`checked_path`).
*/
#[derive(Default)]
pub struct Places {
    apps: Vec<Place>,
    settings: Vec<Place>,
    /// This app runs under an identifier that is known, and not the earlier OpenBot's: its settings
    /// folders aren't this app's own.
    settings_go: bool,
    /// The bundle of the app that runs this: never removed.
    running: Option<PathBuf>,
}

/// What a later try does with one path on record (`checked_path`).
#[derive(Debug, PartialEq, Eq)]
enum Checked {
    /// Not the earlier OpenBot's, or no longer there: off the record.
    Ignored,
    /// It stays, with the line the window shows once.
    Stays(String),
    /// This path goes, one of `Places`.
    Goes(PathBuf),
}

/// What is to be done with `path`, on record as the earlier OpenBot's app (`app`) or as one of its
/// settings folders, by what is really there now.
fn checked_path(places: &Places, path: &Path, app: bool) -> Checked {
    let known = if app { &places.apps } else { &places.settings };
    let Some(place) = known
        .iter()
        .find(|place| place.path().as_os_str() == path.as_os_str())
    else {
        log::warn!(
            "[scv1 move] {} isn't a place of the earlier OpenBot's; it stays",
            path.display()
        );
        return Checked::Ignored;
    };
    let path = place.path();
    if matches!(std::fs::symlink_metadata(&path), Err(error) if error.kind() == std::io::ErrorKind::NotFound)
    {
        return Checked::Ignored;
    }
    let what = if app { "app" } else { "settings" };
    if !place.direct() {
        log::warn!(
            "[scv1 move] a link leads to {}, or that can't be told; it stays",
            path.display()
        );
        return Checked::Stays(format!(
            "{KEPT} the earlier OpenBot's {what}, {}, because OpenBot couldn't tell where it really is.",
            path.display()
        ));
    }
    if !app {
        return if places.settings_go {
            Checked::Goes(path)
        } else {
            Checked::Stays(settings_unknown(&path))
        };
    }
    let real = path.canonicalize().unwrap_or_else(|_| path.clone());
    if running_bundle(places.running.as_deref()).as_ref() == Some(&real) {
        log::warn!("[scv1 move] {} is this app; it stays", path.display());
        return Checked::Ignored;
    }
    match bundle_identifier(&path).as_deref() {
        Some(REGULAR_IDENTIFIER) if places.running.is_some() || places.settings_go => {
            Checked::Goes(path)
        }
        Some(REGULAR_IDENTIFIER) => Checked::Stays(app_unknown(&path)),
        Some(_) => {
            log::warn!(
                "[scv1 move] {} isn't the earlier OpenBot; it stays",
                path.display()
            );
            Checked::Ignored
        }
        None => Checked::Stays(app_unknown(&path)),
    }
}

/// Said when the app at `path` stays because it may not be the earlier OpenBot, but this one.
fn app_unknown(path: &Path) -> String {
    format!(
        "{KEPT} the app {}, because OpenBot couldn't tell it is the earlier OpenBot.",
        path.display()
    )
}

/// The app and settings paths on record in `record`, tried again, each checked right before
/// (`checked_path`). What couldn't go stays on record for `root`; what stays is returned, said once.
fn retry_paths(root: &Path, record: &Record, places: &Places) -> Vec<String> {
    let mut said = Vec::new();
    let mut again = |paths: &[PathBuf], app: bool| -> Vec<PathBuf> {
        let mut still = Vec::new();
        for path in paths {
            match checked_path(places, path, app) {
                Checked::Ignored => {}
                Checked::Stays(line) => said.push(line),
                Checked::Goes(path) => match remove_path(&path) {
                    Ok(()) => log::info!("[scv1 move] removed {}", path.display()),
                    Err(error) => {
                        log::warn!("[scv1 move] {error}");
                        still.push(path);
                    }
                },
            }
        }
        still
    };
    let apps = again(&record.app_paths, true);
    let settings = again(&record.settings_paths, false);
    record_paths(root, apps, settings);
    said
}

/// The bundle of the app that runs this, as it really is.
fn running_bundle(running: Option<&Path>) -> Option<PathBuf> {
    running.map(|bundle| {
        bundle
            .canonicalize()
            .unwrap_or_else(|_| bundle.to_path_buf())
    })
}

/// Whether the identifier this app runs under is known, and not the earlier OpenBot's.
fn not_regular(running_identifier: Option<&str>) -> bool {
    running_identifier.is_some_and(|id| id != REGULAR_IDENTIFIER)
}

/// Whether the image name `image`, on record, is one OpenBot downloads (`acquire`): anything else
/// on record isn't removed.
pub fn openbots_image(image: &str) -> bool {
    let openbots = crate::acquire::openbot_repository(&crate::acquire::repository_of(image));
    if !openbots {
        log::warn!("[uninstall] {image} isn't an image OpenBot downloads; it stays");
    }
    openbots
}

/// The places macOS keeps an app and its folders, for `remove_app`.
pub struct MacPlaces {
    /// `/Applications`.
    pub applications: PathBuf,
    /// The home folder: `~/Applications` and `~/Library` are in it.
    pub home: PathBuf,
    /// The bundle of the app that runs this: never removed.
    pub running: Option<PathBuf>,
    /// The identifier this app runs under (`RUNNING_IDENTIFIER`): `None` when it isn't known.
    pub running_identifier: Option<String>,
}

impl MacPlaces {
    fn apps(&self) -> Vec<Place> {
        vec![
            Place::new(&self.applications, "OpenBot.app"),
            Place::new(&self.home, Path::new("Applications").join("OpenBot.app")),
        ]
    }

    /// The folders and the file macOS keeps for the earlier OpenBot under its identifier.
    fn settings(&self) -> Vec<Place> {
        let id = REGULAR_IDENTIFIER;
        [
            Path::new("Application Support").join(id),
            Path::new("Caches").join(id),
            Path::new("WebKit").join(id),
            Path::new("HTTPStorages").join(id),
            Path::new("Logs").join(id),
            Path::new("Saved Application State").join(format!("{id}.savedState")),
            Path::new("Preferences").join(format!("{id}.plist")),
        ]
        .into_iter()
        .map(|rest| Place::new(&self.home, Path::new("Library").join(rest)))
        .collect()
    }

    /// `Places` on a Mac.
    pub fn places(&self) -> Places {
        Places {
            apps: self.apps(),
            settings: self.settings(),
            settings_go: not_regular(self.running_identifier.as_deref()),
            running: self.running.clone(),
        }
    }
}

/// Said when the identifier this app runs under isn't known, so the earlier OpenBot's settings at
/// `path` stay: they may be this app's own.
fn settings_unknown(path: &Path) -> String {
    format!(
        "{KEPT} the earlier OpenBot's settings, {}, because OpenBot couldn't tell they aren't its own.",
        path.display()
    )
}

/// The bundle identifier an app's `Info.plist` says, read from its XML form, as Tauri writes it.
fn bundle_identifier(bundle: &Path) -> Option<String> {
    let plist = std::fs::read_to_string(bundle.join("Contents").join("Info.plist")).ok()?;
    let after = plist.split_once("<key>CFBundleIdentifier</key>")?.1;
    let value = after.trim_start().strip_prefix("<string>")?;
    Some(value.split_once("</string>")?.0.trim().to_owned())
}

/// `path` removed: a folder with everything in it, a file, or a link as a link. Nothing there is
/// no failure.
fn remove_path(path: &Path) -> Result<(), String> {
    let removed = match std::fs::symlink_metadata(path) {
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(()),
        Err(error) => Err(error),
        Ok(found) if found.is_dir() && !found.file_type().is_symlink() => {
            std::fs::remove_dir_all(path)
        }
        Ok(_) => std::fs::remove_file(path),
    };
    removed.map_err(|error| format!("{}: {error}", path.display()))
}

/**
Regular's app, and the folders macOS keeps for it under its identifier (`REGULAR_IDENTIFIER`), removed
from `places`. Only an app named `OpenBot.app` in Applications or `~/Applications` whose bundle says
it is Regular, and never the app that runs this, or one that says another identifier. When this app
runs under Regular's identifier (`MacPlaces::running_identifier`), as one that updated Regular in
place does, its folders are its own, and stay, and with its bundle not known an app there may be this
one, and stays; when the identifier isn't known, both stay too. What stays so is said. What couldn't
go goes on record in `root`, by path, to be said and tried again (`retry`).
*/
pub fn remove_app(places: &MacPlaces, root: &Path) -> Vec<String> {
    let mut left = Vec::new();
    let mut app_paths = Vec::new();
    let mut settings_paths = Vec::new();
    let running = running_bundle(places.running.as_deref());
    for bundle in places.apps().iter().map(Place::path) {
        if std::fs::symlink_metadata(&bundle).is_err() {
            continue;
        }
        let real = bundle.canonicalize().unwrap_or_else(|_| bundle.clone());
        if running.as_ref() == Some(&real) {
            continue;
        }
        if bundle_identifier(&bundle).as_deref() != Some(REGULAR_IDENTIFIER) {
            log::info!(
                "[uninstall] {} isn't the earlier OpenBot; it stays",
                bundle.display()
            );
            continue;
        }
        if running.is_none() && !not_regular(places.running_identifier.as_deref()) {
            log::warn!("[uninstall] {} may be this app; it stays", bundle.display());
            left.push(app_unknown(&bundle));
            continue;
        }
        match remove_path(&bundle) {
            Ok(()) => log::info!("[uninstall] removed {}", bundle.display()),
            Err(error) => {
                log::warn!("[uninstall] removing the earlier OpenBot's app failed: {error}");
                app_paths.push(bundle);
            }
        }
    }
    let library = places.home.join("Library");
    match places.running_identifier.as_deref() {
        Some(REGULAR_IDENTIFIER) => {
            record_paths(root, app_paths, settings_paths);
            return left;
        }
        None => {
            log::warn!("[uninstall] this app's identifier isn't known; the earlier OpenBot's settings stay");
            let support = library.join("Application Support").join(REGULAR_IDENTIFIER);
            if std::fs::symlink_metadata(&support).is_ok() {
                left.push(settings_unknown(&support));
            }
            record_paths(root, app_paths, settings_paths);
            return left;
        }
        Some(_) => {}
    }
    for folder in places.settings().iter().map(Place::path) {
        match remove_path(&folder) {
            Ok(()) => {}
            Err(error) => {
                log::warn!("[uninstall] removing the earlier OpenBot's settings failed: {error}");
                settings_paths.push(folder);
            }
        }
    }
    record_paths(root, app_paths, settings_paths);
    left
}

/// The earlier OpenBot's app and settings paths that couldn't be removed, on record in `root`.
fn record_paths(root: &Path, app_paths: Vec<PathBuf>, settings_paths: Vec<PathBuf>) {
    update(root, |record| {
        record.app_paths = app_paths;
        record.settings_paths = settings_paths;
    });
}

/// When `path` last changed, in seconds since 1970.
fn changed_at(path: &Path) -> Option<u64> {
    let found = std::fs::symlink_metadata(path).ok()?;
    // Never the modification time alone: a copy from a disk image, and some installers, carry the old
    // one over. The inode's change time is set by the copy itself, and by any write after; on
    // Windows, the later of creation time (a copy) and modification time (a write in place).
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        u64::try_from(found.ctime()).ok()
    }
    #[cfg(not(unix))]
    {
        let secs = |at: std::io::Result<std::time::SystemTime>| {
            at.ok()
                .and_then(|at| at.duration_since(std::time::UNIX_EPOCH).ok())
                .map(|since| since.as_secs())
        };
        secs(found.created()).max(secs(found.modified()))
    }
}

/// Whether `path` is there and changed after `since`, or is there at all when `since` isn't known.
fn there_since(path: &Path, since: Option<u64>) -> bool {
    match (changed_at(path), since) {
        (None, _) => false,
        (Some(_), None) => true,
        (Some(at), Some(since)) => at > since,
    }
}

/**
Whether the earlier OpenBot's app was installed again on this Mac after its removal (`since`): an
`OpenBot.app` in Applications or `~/Applications`, not the app that runs this, whose bundle says it
is Regular, and whose `Info.plist` changed since. One the removal couldn't take, unchanged, is not.
*/
pub fn mac_app_since(places: &MacPlaces, since: Option<u64>) -> bool {
    let running = running_bundle(places.running.as_deref());
    places
        .apps()
        .iter()
        .map(Place::path)
        .filter(|bundle| {
            running.as_ref() != Some(&bundle.canonicalize().unwrap_or_else(|_| bundle.clone()))
        })
        .any(|bundle| {
            bundle_identifier(&bundle).as_deref() == Some(REGULAR_IDENTIFIER)
                && there_since(&bundle.join("Contents").join("Info.plist"), since)
        })
}

/// Said when a later try can't tell whether the earlier OpenBot runs again, so it removes nothing.
pub const NOT_KNOWN_IF_RUNNING: &str = "Still on this computer: what was left of your earlier \
     OpenBot. OpenBot couldn't tell whether it is running again, so it removed nothing this time.";

/// Said once when the earlier OpenBot's local Platform cluster's server was gone before its
/// volumes could be told: which of the engine's volumes were its can't be known.
pub const PLATFORM_STORAGE_MAY_REMAIN: &str = "Kept: storage of the earlier OpenBot's local \
     Platform may still be on this computer. OpenBot couldn't tell which it is, so it removed none \
     of it.";

/// Said when the earlier OpenBot is set up or ran again since its removal: nothing more of it goes.
pub const SET_UP_AGAIN: &str = "Kept: what was still here of your earlier OpenBot, because it is set up on this computer again. OpenBot removed nothing more of it.";

/**
A later launch's try at what a confirmed removal of the earlier OpenBot at `root` left, and nothing
else: what is on record by exact name, its images (never forced, `superseded_images::remove_own_from`),
its unnamed volumes once checked empty (`remove_anonymous`), and its app and settings paths. Never
its named volumes through Compose, its backend, a Podman machine, Podman or its `.env`. Each is
checked again first: a path must be one of `places`, an image one OpenBot downloads
(`openbots_image`), a volume the earlier OpenBot's by its labels (`Volumes::openbots`). A record that
can't be read removes nothing, and is said (`RECORD_UNREAD`).

First a look: when the earlier OpenBot is set up or ran again since the removal (its Compose file or
`.env` changed after it, a container of its project is there, or `app_again`, its app installed
again), nothing is removed, the window says so (`SET_UP_AGAIN`), and the record is closed: no later
launch tries again. With no `engine` answering, what is on it stays on record for the next try.

Returns the lines the window shows, with `NEXT_START` when anything is tried again.
*/
pub fn retry(
    root: &Path,
    home: Option<&Path>,
    places: &Places,
    app_again: bool,
    engine: Option<&mut dyn Engine>,
) -> Vec<String> {
    let record = match read_record(root) {
        Ok(record) => record,
        Err(error) => {
            log::warn!("[scv1 move] the record of what is left can't be read: {error}");
            return vec![RECORD_UNREAD.to_owned()];
        }
    };
    let files_again = ["docker-compose.yml", ".env"]
        .iter()
        .any(|file| there_since(&root.join(file), record.removed_at));
    let mut engine = engine;
    let mut ran_again = false;
    let mut unknown = false;
    if let (Some(engine), Some(project)) = (engine.as_mut(), record.project.as_deref()) {
        match engine.containers_of(project) {
            // Not one the removal itself left behind (`note_containers_left`).
            // One the removal itself left counts only once started since: Compose starts the
            // same container again, by the same id. A start that can't be read isn't known.
            Ok(found) => {
                for container in found {
                    if !record.containers_left.contains(&container) {
                        ran_again = true;
                        continue;
                    }
                    match engine.started_at(&container) {
                        Ok(at) => {
                            let since = at > record.removed_at.unwrap_or(0);
                            log::info!(
                                "[scv1 move] left container {container} last started at {at} (removal at {}): ran again {since}",
                                record.removed_at.unwrap_or(0)
                            );
                            ran_again |= since;
                        }
                        Err(error) => {
                            log::warn!(
                                "[scv1 move] when {container} last started can't be told: {error}"
                            );
                            unknown = true;
                        }
                    }
                }
            }
            Err(error) => {
                log::warn!("[scv1 move] the earlier OpenBot's containers can't be listed: {error}");
                unknown = true;
            }
        }
    }
    // Containers the removal left, and no engine to ask whether one started again (Docker off,
    // say): not known either.
    if engine.is_none() && !record.containers_left.is_empty() {
        log::warn!("[scv1 move] no engine answers to tell whether the containers the removal left started again");
        unknown = true;
    }
    if app_again || files_again || ran_again {
        log::warn!(
            "[scv1 move] the earlier OpenBot is set up again (app {app_again}, files {files_again}, containers {ran_again}); nothing of it is removed"
        );
        write(root, &Record::default());
        return vec![SET_UP_AGAIN.to_owned()];
    }
    // Not knowing whether it runs again, nothing of it is touched: not on the engine, and not its
    // app or settings, which a running one uses. They stay on record for the next try.
    if unknown {
        log::warn!("[scv1 move] whether the earlier OpenBot runs again can't be told; nothing of it is removed");
        let mut lines = settle(root, home, vec![NOT_KNOWN_IF_RUNNING.to_owned()]);
        if due(&lines) {
            lines.push(NEXT_START.to_owned());
        }
        return lines;
    }

    let mut left = retry_paths(root, &record, places);
    match engine {
        Some(engine) => {
            // The volumes first: reading one takes an image of OpenBot's, which the images'
            // removal after may take.
            remove_anonymous(&mut *engine, root);
            left.extend(retry_named(&mut *engine, root));
            // Its local Platform's volumes the removal noted and never named: named now, unlooked,
            // so never removed.
            left.extend(ask_cluster_node_again(&mut *engine, root));
            name_cluster_unlooked(&mut *engine, root);
            if !engine.can_read() {
                left.extend(unreadable_for_good(root));
            }
            let images: std::collections::BTreeSet<String> = record
                .images
                .iter()
                .filter(|image| openbots_image(image))
                .cloned()
                .collect();
            let removed = crate::superseded_images::remove_own_from(&mut *engine, &images);
            record_images(root, &removed.stayed, &removed.in_use);
            record_images_named(root, &removed.named);
        }
        None if !record.images.is_empty()
            || !record.anonymous.is_empty()
            || !record.named.is_empty()
            || record.unlooked
            || record.cluster_pending() =>
        {
            left.push(crate::uninstall::ENGINE_DIDNT_ANSWER.to_owned());
        }
        None => {}
    }
    let mut lines = settle(root, home, left);
    if due(&lines) {
        lines.push(NEXT_START.to_owned());
    }
    lines
}

/// The identifier the app that runs this was built and started under (`main`'s context): its own
/// folders are under it, and are never the earlier OpenBot's to remove.
pub static RUNNING_IDENTIFIER: std::sync::OnceLock<String> = std::sync::OnceLock::new();

/// The Installed apps key Regular's installer writes (`windows/installer.nsi`, `UNINSTKEY`), under
/// the current user's and the computer's registry.
pub const WINDOWS_UNINSTALL_KEY: &str =
    r"Software\Microsoft\Windows\CurrentVersion\Uninstall\OpenBot";

/// One `WINDOWS_UNINSTALL_KEY` as its installer wrote it: `InstallLocation` and `UninstallString`
/// quoted, `MainBinaryName` the app's file name.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct WindowsEntry {
    pub install_location: String,
    pub uninstall_string: String,
    pub main_binary: String,
}

/// The places Windows keeps an app's folders, for `remove_app_windows`.
pub struct WindowsPlaces {
    /// `%APPDATA%`.
    pub roaming: PathBuf,
    /// `%LOCALAPPDATA%`.
    pub local: PathBuf,
    /// The program that runs this: its folder is never the earlier OpenBot's.
    pub running_exe: Option<PathBuf>,
    /// `RUNNING_IDENTIFIER`: none when it isn't known.
    pub running_identifier: Option<String>,
}

impl WindowsPlaces {
    /// The two folders Windows keeps for the earlier OpenBot under its identifier.
    fn settings(&self) -> Vec<Place> {
        vec![
            Place::new(&self.roaming, REGULAR_IDENTIFIER),
            Place::new(&self.local, REGULAR_IDENTIFIER),
        ]
    }

    /// `Places` on Windows: no app, which its own uninstaller removes (`remove_app_windows`).
    pub fn places(&self) -> Places {
        Places {
            apps: Vec::new(),
            settings: self.settings(),
            settings_go: not_regular(self.running_identifier.as_deref()),
            running: None,
        }
    }
}

/// Where Windows says an OpenBot is installed (`WINDOWS_UNINSTALL_KEY`).
pub trait WindowsInstalled {
    fn entries(&mut self) -> Vec<WindowsEntry>;
}

/// `WindowsInstalled` from the registry.
#[cfg(target_os = "windows")]
pub struct ThisWindows;

#[cfg(target_os = "windows")]
impl WindowsInstalled for ThisWindows {
    fn entries(&mut self) -> Vec<WindowsEntry> {
        use windows_registry::{CURRENT_USER, LOCAL_MACHINE};
        [CURRENT_USER, LOCAL_MACHINE]
            .iter()
            .filter_map(|hive| hive.open(WINDOWS_UNINSTALL_KEY).ok())
            .map(|key| WindowsEntry {
                install_location: key.get_string("InstallLocation").unwrap_or_default(),
                uninstall_string: key.get_string("UninstallString").unwrap_or_default(),
                main_binary: key.get_string("MainBinaryName").unwrap_or_default(),
            })
            .collect()
    }
}

/// A path as Windows compares them: separators alike, letters in one case, no trailing separator.
fn windows_same(a: &Path, b: &Path) -> bool {
    let norm = |path: &Path| {
        path.to_string_lossy()
            .replace('/', "\\")
            .trim_end_matches('\\')
            .to_lowercase()
    };
    norm(a) == norm(b)
}

/**
Regular's app on Windows, and its folders, removed under the limits `remove_app` keeps on a Mac.

THE APP. Native installs as the same product, under the same Installed apps key, into the same
folder: the app's own update writes over Regular's files there, and an installer the person runs
runs the uninstaller that key names first (`OPENBOT_UNINSTALL_OLD_VERSION`, `/UPDATE /S`). So
Regular's app is gone by the time this runs, and the key is native's own. A key whose folder isn't
this app's, with the uninstaller its installer writes there and its app beside it, is an earlier
OpenBot still installed. It is not run from here: it closes every running `OpenBot.exe` first, this
app among them. It stays, and is named, with where to remove it.

THE FOLDERS. Exactly the two its own uninstaller removes with "Delete the application data"
(`installer.nsi`): `%APPDATA%` and `%LOCALAPPDATA%` under its identifier. Never when this app runs
under that identifier, or when which one it runs under isn't known: they would be its own.
*/
pub fn remove_app_windows(
    places: &WindowsPlaces,
    installed: &mut dyn WindowsInstalled,
    root: &Path,
) -> Vec<String> {
    let mut left = Vec::new();
    for (folder, _) in earlier_windows_apps(places, installed) {
        log::warn!(
            "[uninstall] the earlier OpenBot is still installed in {}",
            folder.display()
        );
        left.push(format!(
            "{KEPT} the earlier OpenBot's app in {}, because removing it from here would close this OpenBot. Remove it in Settings, Apps, Installed apps.",
            folder.display()
        ));
    }
    let mut settings_paths = Vec::new();
    match places.running_identifier.as_deref() {
        Some(REGULAR_IDENTIFIER) => {}
        None => left.push(settings_unknown(&places.roaming.join(REGULAR_IDENTIFIER))),
        Some(_) => {
            for folder in places.settings().iter().map(Place::path) {
                if let Err(error) = remove_path(&folder) {
                    log::warn!(
                        "[uninstall] removing the earlier OpenBot's settings failed: {error}"
                    );
                    settings_paths.push(folder);
                }
            }
        }
    }
    record_paths(root, Vec::new(), settings_paths);
    left
}

/**
Whether the earlier OpenBot's app was installed again on Windows after its removal (`since`): one
`earlier_windows_apps` finds whose program changed since. One that was there at the removal, and
stayed, unchanged, is not.
*/
pub fn windows_app_since(
    places: &WindowsPlaces,
    installed: &mut dyn WindowsInstalled,
    since: Option<u64>,
) -> bool {
    earlier_windows_apps(places, installed)
        .iter()
        .any(|(_, program)| there_since(program, since))
}

/// Each earlier OpenBot Windows says is installed, by its folder and its program: a key whose folder
/// isn't this app's, with the uninstaller its installer writes there and its app beside it.
fn earlier_windows_apps(
    places: &WindowsPlaces,
    installed: &mut dyn WindowsInstalled,
) -> Vec<(PathBuf, PathBuf)> {
    let mut found = Vec::new();
    let running_folder = places.running_exe.as_deref().and_then(Path::parent);
    for entry in installed.entries() {
        let folder = PathBuf::from(entry.install_location.trim_matches('"'));
        if folder.as_os_str().is_empty() || entry.main_binary.is_empty() {
            continue;
        }
        if running_folder.is_some_and(|running| windows_same(running, &folder)) {
            continue;
        }
        let uninstaller = folder.join("uninstall.exe");
        let written = format!("\"{}\"", uninstaller.display());
        if !windows_same(Path::new(&entry.uninstall_string), Path::new(&written))
            || !uninstaller.is_file()
            || !folder.join(&entry.main_binary).is_file()
        {
            log::info!(
                "[uninstall] {} isn't an OpenBot its installer left; it stays",
                folder.display()
            );
            continue;
        }
        let program = folder.join(&entry.main_binary);
        found.push((folder, program));
    }
    found
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A folder of its own for each test, removed after it.
    struct Scratch(PathBuf);

    impl Scratch {
        fn new(name: &str) -> Self {
            let path = std::env::temp_dir().join(format!(
                "openbot-regular-leftovers-{name}-{}",
                std::process::id()
            ));
            let _ = std::fs::remove_dir_all(&path);
            std::fs::create_dir_all(&path).unwrap();
            Self(path)
        }
    }

    impl Drop for Scratch {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    /// An engine's volumes as Podman and Docker keep them: a container holds its volumes until it
    /// is removed, `compose down` removes the containers and keeps every volume, an unnamed one
    /// included, and `volume rm` refuses one a container holds.
    #[derive(Default)]
    struct Engine {
        /// Volume name, and the entries in it.
        volumes: Vec<(String, usize)>,
        /// Container, its project, and the volumes it holds.
        containers: Vec<(String, String, Vec<String>)>,
        unreadable: Vec<String>,
        /// Listing volumes by label fails.
        unlistable: bool,
        /// A volume is read in a container of one of `images`, as OpenBot reads it: with none
        /// left, nothing can be read.
        reads_with_images: bool,
        /// A container's `State.StartedAt`, as the engine's JSON says it.
        started: Vec<(String, String)>,
        /// Image names, each one image.
        images: Vec<String>,
        /// Volumes the engine takes away once they are read, as Podman can take an unnamed volume
        /// with the throwaway container that read it: gone before the delete that follows.
        taken_by_reading: Vec<String>,
        /// A container's mounts can't be read.
        mounts_unreadable: bool,
        /// Container, volume, and where the container mounts it: none on record, `/data`.
        at: Vec<(String, String, String)>,
    }

    impl crate::superseded_images::Images for Engine {
        fn remove(&mut self, reference: &str) -> Result<(), String> {
            let before = self.images.len();
            self.images.retain(|image| image != reference);
            if self.images.len() == before {
                return Err(format!("{reference}: image not known"));
            }
            Ok(())
        }
        fn present(&mut self, reference: &str) -> Result<bool, String> {
            Ok(self.images.iter().any(|image| image == reference))
        }
        fn in_use(&mut self, _reference: &str) -> Result<bool, String> {
            Ok(false)
        }
        fn names(&mut self) -> Result<Vec<String>, String> {
            Ok(self.images.clone())
        }
        fn size(&mut self, _reference: &str) -> Result<u64, String> {
            Ok(0)
        }
        fn names_for(&mut self, reference: &str) -> Result<Vec<String>, String> {
            Ok(self
                .images
                .iter()
                .filter(|image| *image == reference)
                .cloned()
                .collect())
        }
    }

    impl Engine {
        fn compose_down(&mut self, project: &str) {
            self.containers.retain(|(_, of, _)| of != project);
        }

        fn has(&self, name: &str) -> bool {
            self.volumes.iter().any(|(volume, _)| volume == name)
        }
    }

    impl Volumes for Engine {
        fn mounted_by(&mut self, project: &str) -> Result<Vec<String>, String> {
            Ok(self
                .containers
                .iter()
                .filter(|(_, of, _)| of == project)
                .flat_map(|(_, _, held)| held.clone())
                .collect())
        }
        fn exists(&mut self, name: &str) -> Result<bool, String> {
            Ok(self.has(name))
        }
        fn entries(&mut self, name: &str) -> Result<usize, String> {
            if !self.can_read() || self.unreadable.iter().any(|volume| volume == name) {
                return Err("no image to read it with".into());
            }
            let entries = self
                .volumes
                .iter()
                .find(|(volume, _)| volume == name)
                .map(|(_, entries)| *entries)
                .ok_or_else(|| format!("no such volume: {name}"));
            if self.taken_by_reading.iter().any(|volume| volume == name) {
                self.volumes.retain(|(volume, _)| volume != name);
            }
            entries
        }
        fn remove(&mut self, name: &str) -> Result<(), String> {
            if self
                .containers
                .iter()
                .any(|(_, _, held)| held.iter().any(|volume| volume == name))
            {
                return Err(format!("volume {name} is being used"));
            }
            let before = self.volumes.len();
            self.volumes.retain(|(volume, _)| volume != name);
            if self.volumes.len() == before {
                return Err(format!("no such volume: {name}"));
            }
            Ok(())
        }
        fn containers_of(&mut self, project: &str) -> Result<Vec<String>, String> {
            Ok(self
                .containers
                .iter()
                .filter(|(_, of, _)| of == project)
                .map(|(id, _, _)| id.clone())
                .collect())
        }
        /// As the engine's JSON gives it (`started_from`); none on record: never started.
        fn started_at(&mut self, id: &str) -> Result<u64, String> {
            let said = self
                .started
                .iter()
                .find(|(container, _)| container == id)
                .map(|(_, said)| said.clone())
                .unwrap_or_else(|| "\"0001-01-01T00:00:00Z\"".into());
            started_from(&said)
        }
        /// Compose labels each volume it makes for a project, and names it after the project.
        fn labelled(&mut self, project: &str) -> Result<Vec<String>, String> {
            if self.unlistable {
                return Err("Cannot connect to Podman".into());
            }
            let prefix = format!("{project}_");
            Ok(self
                .volumes
                .iter()
                .filter(|(volume, _)| volume.starts_with(&prefix))
                .map(|(volume, _)| volume.clone())
                .collect())
        }
        /// What it holds, as many entries as it has: any file added or removed changes it.
        fn look(&mut self, name: &str) -> Result<String, String> {
            self.entries(name).map(|count| format!("{count} entries"))
        }
        fn can_read(&mut self) -> bool {
            !self.reads_with_images || !self.images.is_empty()
        }
        /// Each maker names its volumes its own way here, and labels every one it makes.
        fn openbots(&mut self, name: &str, project: Option<&str>) -> Result<bool, String> {
            Ok(name.starts_with("k3d-local-")
                || project.is_some_and(|project| name.starts_with(&format!("{project}_"))))
        }
        fn mounted_by_container(&mut self, name: &str) -> Result<Vec<String>, String> {
            if self.mounts_unreadable {
                return Err("Cannot connect to Podman".into());
            }
            Ok(self
                .containers
                .iter()
                .filter(|(id, _, _)| id == name)
                .flat_map(|(_, _, held)| held.clone())
                .collect())
        }
        fn mounted(&mut self, name: &str) -> Result<bool, String> {
            Ok(self
                .containers
                .iter()
                .any(|(_, _, held)| held.iter().any(|volume| volume == name)))
        }
        /// A container's name here is its id; one of no Compose project has an empty project and
        /// service. A Compose container's service is its name without the project and number.
        fn mounters(&mut self, name: &str) -> Result<Vec<Mounter>, String> {
            if self.mounts_unreadable {
                return Err("Cannot connect to Podman".into());
            }
            Ok(self
                .containers
                .iter()
                .filter(|(_, _, held)| held.iter().any(|volume| volume == name))
                .map(|(id, of, _)| Mounter {
                    container: id.clone(),
                    project: of.clone(),
                    service: id
                        .strip_prefix(&format!("{of}-"))
                        .and_then(|rest| rest.rsplit_once('-'))
                        .map(|(service, _)| service.to_owned())
                        .unwrap_or_default(),
                    destination: self
                        .at
                        .iter()
                        .find(|(container, volume, _)| container == id && volume == name)
                        .map(|(_, _, at)| at.clone())
                        .unwrap_or_else(|| "/data".to_owned()),
                })
                .collect())
        }
    }

    /// The removal on OpenBot's own Podman machine, the engine inside it: removing the machine
    /// takes every volume and image in it. What stays or goes is asked of this module, as the app
    /// does (`keeps_machine`, `machine_removed`).
    struct OwnMachine<'a> {
        engine: &'a mut Engine,
        answers: bool,
        machine: Option<bool>,
    }

    fn own_machine() -> crate::engine::Address {
        crate::engine::Address::new(
            crate::engine::Engine::Podman,
            Some(format!("{}-root", crate::acquire::MACHINE)),
        )
    }

    impl crate::uninstall::Computer for OwnMachine<'_> {
        fn engine(&mut self, _root: &Path) -> Option<crate::engine::Address> {
            self.answers.then(own_machine)
        }
        fn note_anonymous_volumes(&mut self, engine: &crate::engine::Address, root: &Path) {
            note_engine(root, engine);
            note_anonymous(&mut *self.engine, root, "openbot-desktop");
        }
        fn compose_down(&mut self, _: &crate::engine::Address, _: &Path) -> Result<(), String> {
            self.engine.compose_down("openbot-desktop");
            Ok(())
        }
        fn stop_backend(&mut self, _: &crate::engine::Address, _: &Path) -> Result<(), String> {
            Ok(())
        }
        fn delete_backend(&mut self, _: &crate::engine::Address, _: &Path) -> Result<(), String> {
            Ok(())
        }
        fn remove_volumes(
            &mut self,
            _: &crate::engine::Address,
            root: &Path,
        ) -> Result<(), String> {
            remove_anonymous(&mut *self.engine, root);
            Ok(())
        }
        fn remove_images(&mut self, _: &crate::engine::Address, _: &Path) -> Result<(), String> {
            Ok(())
        }
        fn engine_unreachable(&mut self, root: &Path) -> Vec<String> {
            note_engine(root, &own_machine());
            record_images(root, &self.engine.images, &[]);
            vec![crate::uninstall::ENGINE_DIDNT_ANSWER.to_owned()]
        }
        fn machine(&mut self, _: &str) -> Result<Option<bool>, String> {
            Ok(self.machine)
        }
        fn stop_machine(&mut self, _: &str) -> Result<(), String> {
            self.machine = Some(false);
            Ok(())
        }
        fn remove_machine(&mut self, _: &str) -> Result<(), String> {
            self.machine = None;
            self.engine.volumes.clear();
            self.engine.images.clear();
            Ok(())
        }
        fn stop_containers(&mut self, _: &str) -> Result<(), String> {
            Ok(())
        }
        fn clear_port_rules(&mut self, _: &str) -> Result<(), String> {
            Ok(())
        }
        fn remove_installation(&mut self, _: &Path, _: bool) -> Result<(), String> {
            Ok(())
        }
        fn keeps_machine(&mut self, root: &Path) -> Option<String> {
            holds_machine(root).then(|| MACHINE_KEPT.to_owned())
        }
        fn machine_removed(&mut self, root: &Path) {
            machine_removed(root);
        }
        // OpenBot made it, and nothing but OpenBot's is in it.
        fn made_machine(&mut self) -> bool {
            true
        }
        fn start_machine(&mut self, _: &str) -> Result<(), String> {
            self.machine = Some(true);
            Ok(())
        }
        fn containers_on(&mut self, _: &str, _: bool) -> Result<Vec<String>, String> {
            Ok(Vec::new())
        }
        fn volumes_on(&mut self, _: &str, _: bool) -> Result<Vec<String>, String> {
            Ok(Vec::new())
        }
        fn images_on(
            &mut self,
            _: &str,
            _: bool,
        ) -> Result<Vec<crate::acquire::MachineImage>, String> {
            Ok(Vec::new())
        }
    }

    /**
    On OpenBot's own Podman machine, an unnamed volume of the earlier OpenBot holds files that
    didn't move. Before, the machine was removed whatever that volume held, and the volume with it,
    while the window said "Kept". Now the machine stays, with the volume in it, and the window
    says so.
    */
    #[test]
    fn openbots_machine_stays_while_a_volume_in_it_is_kept() {
        let scratch = Scratch::new("machine-stays");
        let root = scratch.0.join("OpenBot");
        std::fs::create_dir_all(&root).unwrap();
        let full = hex(7);
        let mut engine = Engine {
            volumes: vec![(full.clone(), 3)],
            containers: vec![(
                "openbot-desktop-object-storage-init-1".into(),
                "openbot-desktop".into(),
                vec![full.clone()],
            )],
            ..Engine::default()
        };
        let mut computer = OwnMachine {
            engine: &mut engine,
            answers: true,
            machine: Some(true),
        };

        let left = crate::uninstall::stop_with(
            &mut computer,
            &root,
            crate::uninstall::Asked { delete_data: true },
            &mut |_| {},
        );
        let machine = computer.machine;
        let said = settle(&root, None, left);

        assert!(machine.is_some(), "OpenBot's machine was removed");
        assert!(engine.has(&full), "the volume holding files went");
        assert!(
            said.iter()
                .any(|line| line.starts_with(KEPT) && line.contains(&full)),
            "{said:?}"
        );
        assert!(said.iter().any(|line| line == MACHINE_KEPT), "{said:?}");
    }

    /**
    No engine answered at the removal, so its images went on record for a later try. Once
    OpenBot's own machine, the engine they were on, is really gone, they went with it: they come
    off the record, and neither this window nor a later launch says Podman couldn't be reached.
    */
    #[test]
    fn what_was_on_openbots_machine_comes_off_the_record_once_the_machine_is_gone() {
        let scratch = Scratch::new("machine-gone");
        let root = scratch.0.join("OpenBot");
        std::fs::create_dir_all(&root).unwrap();
        let image = "ghcr.io/copilotkit/openbot:sha256-".to_owned() + &"b".repeat(64);
        let mut engine = Engine {
            images: vec![image],
            ..Engine::default()
        };
        let mut computer = OwnMachine {
            engine: &mut engine,
            answers: false,
            machine: Some(false),
        };

        let left = crate::uninstall::stop_with(
            &mut computer,
            &root,
            crate::uninstall::Asked { delete_data: true },
            &mut |_| {},
        );
        assert_eq!(computer.machine, None);
        let said = settle(&root, None, left);

        assert!(
            !said
                .iter()
                .any(|line| line == crate::uninstall::ENGINE_DIDNT_ANSWER),
            "{said:?}"
        );
        assert!(!due(&said), "{said:?}");
        assert!(recorded(&root).images.is_empty());
    }

    /**
    The removal itself left a container of the earlier OpenBot's project (one it couldn't remove).
    Before, a later try took any container of the project for the earlier OpenBot run again, said
    it was set up again, and removed nothing more. Now the containers the removal left are noted,
    and only another one counts.
    */
    #[test]
    fn a_container_the_removal_left_isnt_taken_for_a_new_setup() {
        let scratch = Scratch::new("left-container");
        let root = scratch.0.join("OpenBot");
        std::fs::create_dir_all(&root).unwrap();
        let project = "openbot-desktop";
        let image = "ghcr.io/copilotkit/openbot:sha256-".to_owned() + &"d".repeat(64);
        write(
            &root,
            &Record {
                removed_at: Some(now() - 600),
                project: Some(project.into()),
                ..Record::default()
            },
        );
        let mut engine = Engine {
            containers: vec![("0a1b".into(), project.into(), Vec::new())],
            ..Engine::default()
        };
        note_containers_left(&mut engine, &root);
        record_images(&root, std::slice::from_ref(&image), &[]);
        engine.images = vec![image.clone()];

        let said = retry(
            &root,
            None,
            &Places::default(),
            false,
            Some(&mut engine as &mut dyn super::Engine),
        );
        assert!(!said.iter().any(|line| line == SET_UP_AGAIN), "{said:?}");
        assert!(engine.images.is_empty(), "{said:?}");

        // A container made since does count.
        std::fs::create_dir_all(&root).unwrap();
        write(
            &root,
            &Record {
                images: vec![image.clone()],
                removed_at: Some(now() - 600),
                project: Some(project.into()),
                containers_left: vec!["0a1b".into()],
                ..Record::default()
            },
        );
        engine.images = vec![image];
        engine
            .containers
            .push(("9f8e".into(), project.into(), Vec::new()));
        let said = retry(
            &root,
            None,
            &Places::default(),
            false,
            Some(&mut engine as &mut dyn super::Engine),
        );
        assert_eq!(said, vec![SET_UP_AGAIN.to_owned()]);
    }

    /**
    The earlier OpenBot started again from a container its removal left: Compose starts that same
    container again, by the same id, so the id alone read as nothing new, and the app and settings
    on record went from under an earlier OpenBot in use. Now a noted container started since the
    removal counts as run again, and nothing is removed. When its start can't be read, whether it
    runs isn't known: nothing is removed either, the app and settings included, and the window
    says so.
    */
    #[test]
    fn a_left_container_started_again_or_unknown_keeps_the_app_and_settings() {
        let fmt = |at: u64| {
            let at = time::OffsetDateTime::from_unix_timestamp(at as i64)
                .unwrap()
                .format(&time::format_description::well_known::Rfc3339)
                .unwrap();
            format!("\"{at}\"")
        };
        let removed_at = now() - 600;
        for (start, set_up_again) in [
            (fmt(removed_at + 300), true),
            ("\"not a time\"".to_owned(), false),
        ] {
            let scratch = Scratch::new("left-started");
            let root = scratch.0.join("OpenBot");
            let app = scratch.0.join("Applications/OpenBot.app");
            let settings = scratch
                .0
                .join("Library/Application Support")
                .join(REGULAR_IDENTIFIER);
            std::fs::create_dir_all(&root).unwrap();
            std::fs::create_dir_all(&app).unwrap();
            std::fs::create_dir_all(&settings).unwrap();
            let image = "ghcr.io/copilotkit/openbot:sha256-".to_owned() + &"e".repeat(64);
            write(
                &root,
                &Record {
                    images: vec![image.clone()],
                    app_paths: vec![app.clone()],
                    settings_paths: vec![settings.clone()],
                    removed_at: Some(removed_at),
                    project: Some("openbot-desktop".into()),
                    containers_left: vec!["0a1b".into()],
                    ..Record::default()
                },
            );
            let mut engine = Engine {
                containers: vec![("0a1b".into(), "openbot-desktop".into(), Vec::new())],
                started: vec![("0a1b".into(), start)],
                images: vec![image.clone()],
                ..Engine::default()
            };

            let said = retry(
                &root,
                None,
                &Places::default(),
                false,
                Some(&mut engine as &mut dyn super::Engine),
            );

            assert!(app.exists(), "the app went: {said:?}");
            assert!(settings.exists(), "the settings went: {said:?}");
            assert_eq!(engine.images, vec![image]);
            if set_up_again {
                assert_eq!(said, vec![SET_UP_AGAIN.to_owned()]);
            } else {
                assert!(
                    said.iter().any(|line| line == NOT_KNOWN_IF_RUNNING),
                    "{said:?}"
                );
                assert_eq!(recorded(&root).app_paths, vec![app]);
                assert!(due(&said));
            }
        }
    }

    /**
    Containers the removal left are on record and no engine answers (Docker off, say): whether
    one started again can't be told. Before, the app and settings on record went anyway. Now
    nothing is removed and the window says so. Once OpenBot's own machine, where those containers
    were, is gone, they are off the record, so the next start isn't held up by them for good.
    */
    #[test]
    fn left_containers_with_no_engine_keep_the_app_until_their_machine_is_gone() {
        let scratch = Scratch::new("left-no-engine");
        let root = scratch.0.join("OpenBot");
        let app = app(&scratch.0.join("Applications"), REGULAR_IDENTIFIER);
        let places = on_a_mac(&scratch.0).places();
        // Joined folder by folder, as `MacPlaces` joins them: a path on record is compared as text.
        let library = scratch.0.join("Library");
        let settings = library.join("Caches").join(REGULAR_IDENTIFIER);
        std::fs::create_dir_all(&root).unwrap();
        std::fs::create_dir_all(&settings).unwrap();
        write(
            &root,
            &Record {
                app_paths: vec![app.clone()],
                settings_paths: vec![settings.clone()],
                removed_at: Some(now() - 600),
                project: Some("openbot-desktop".into()),
                engine: Some(own_machine()),
                containers_left: vec!["0a1b".into()],
                ..Record::default()
            },
        );

        let said = retry(&root, None, &places, false, None);
        assert!(app.exists(), "the app went: {said:?}");
        assert!(settings.exists(), "the settings went: {said:?}");
        assert!(
            said.iter().any(|line| line == NOT_KNOWN_IF_RUNNING),
            "{said:?}"
        );

        // OpenBot's machine is gone since, and the containers with it.
        machine_removed(&root);
        assert!(recorded(&root).containers_left.is_empty());
        let said = retry(&root, None, &places, false, None);
        assert!(!app.exists(), "{said:?}");
        assert!(!settings.exists(), "{said:?}");
        assert!(!due(&said), "{said:?}");
    }

    /**
    A later try with a named volume and the image left on record, the image the only one to read
    a volume with. Before, the image went first, the volume then couldn't be read, and every start
    said it checks again. Now the volume is read first, goes while unchanged, then the image goes.
    With no image left at all, a volume that can't be read is said once, by name, as kept.
    */
    #[test]
    fn a_retry_reads_the_volumes_before_the_images_go() {
        let scratch = Scratch::new("volumes-first");
        let root = scratch.0.join("OpenBot");
        std::fs::create_dir_all(&root).unwrap();
        let image = "ghcr.io/copilotkit/openbot:sha256-".to_owned() + &"c".repeat(64);
        let volume = "openbot-desktop_agent-workspace".to_owned();
        let record = Record {
            images: vec![image.clone()],
            named: vec![NamedVolume {
                name: volume.clone(),
                look: Some("2 entries".into()),
                unchecked: false,
            }],
            removed_at: Some(now() - 600),
            project: Some("openbot-desktop".into()),
            ..Record::default()
        };
        write(&root, &record);
        let mut engine = Engine {
            volumes: vec![(volume.clone(), 2)],
            images: vec![image.clone()],
            reads_with_images: true,
            ..Engine::default()
        };
        let said = retry(
            &root,
            None,
            &Places::default(),
            false,
            Some(&mut engine as &mut dyn super::Engine),
        );
        assert!(!engine.has(&volume), "the volume stayed: {said:?}");
        assert!(engine.images.is_empty());
        assert!(!due(&said), "{said:?}");

        // Nothing left to read with from the start.
        write(&root, &record);
        let mut engine = Engine {
            volumes: vec![(volume.clone(), 2)],
            reads_with_images: true,
            ..Engine::default()
        };
        let said = retry(
            &root,
            None,
            &Places::default(),
            false,
            Some(&mut engine as &mut dyn super::Engine),
        );
        assert!(engine.has(&volume));
        assert!(
            said.iter()
                .any(|line| line.starts_with(KEPT) && line.contains(&volume)),
            "{said:?}"
        );
        assert!(!due(&said), "{said:?}");
        assert!(recorded(&root).named.is_empty());
    }

    /// With `openbot` as Podman's default connection, the engine went on record with no name. The
    /// machine then went with a named volume the window had just called kept.
    #[test]
    fn a_default_connection_with_no_name_keeps_the_machine_a_volume_stays_in() {
        let scratch = Scratch::new("unnamed");
        let root = scratch.0.join("OpenBot");
        std::fs::create_dir_all(&root).unwrap();
        note_removal(&root, "openbot-desktop");
        note_engine(
            &root,
            &crate::engine::Address::new(crate::engine::Engine::Podman, None),
        );
        let volume = "openbot-desktop_postgres-data".to_owned();
        let mut engine = Engine {
            volumes: vec![(volume.clone(), 5)],
            ..Engine::default()
        };

        record_named(&mut engine, &root, Some(std::slice::from_ref(&volume)));

        println!("record {:?}", recorded(&root));
        assert!(!recorded(&root).named.is_empty(), "the volume isn't kept");
        assert!(
            holds_machine(&root),
            "the machine would go with the kept volume"
        );
    }

    /**
    On OpenBot's own machine, the removal couldn't list the earlier OpenBot's named volumes: the
    list of the ones it was to remove, or the ones Compose labelled. Before, that was only logged:
    nothing went on record, the machine went, and the volumes nobody listed with it. Now either
    failure puts the volumes on record as never looked at, so the machine stays and the window says
    so.
    */
    #[test]
    fn volumes_that_couldnt_be_listed_keep_openbots_machine() {
        for (candidates, unlistable) in [
            (None, true),
            (Some(Vec::<String>::new()), true),
            (None, false),
        ] {
            let scratch = Scratch::new("unlisted");
            let root = scratch.0.join("OpenBot");
            std::fs::create_dir_all(&root).unwrap();
            write(
                &root,
                &Record {
                    removed_at: Some(now() - 600),
                    project: Some("openbot-desktop".into()),
                    engine: Some(own_machine()),
                    ..Record::default()
                },
            );
            let mut engine = Engine {
                volumes: vec![("openbot-desktop_postgres-data".into(), 5)],
                unlistable,
                ..Engine::default()
            };

            record_named(&mut engine, &root, candidates.as_deref());

            assert!(holds_machine(&root), "the machine would go ({unlistable})");
            assert!(recorded(&root).unlooked, "({unlistable})");
            let said = settle(&root, None, Vec::new());
            assert!(
                said.iter()
                    .any(|line| line.starts_with(STILL_HERE) && line.contains("storage volumes")),
                "{said:?}"
            );
        }
    }

    /**
    The earlier OpenBot set up again by a copy that keeps the old modification times, as a copy
    from a disk image does: its app, and a Compose file and `.env` written back with old times.
    Before, "set up again" went by modification time, and these read as older than the removal.
    Now the time the copy itself sets decides, and each counts as set up again.
    */
    #[test]
    fn a_copy_that_keeps_old_times_counts_as_set_up_again() {
        let scratch = Scratch::new("copied");
        let home = scratch.0.join("home");
        let removed_at = now() - 600;
        let old = std::time::UNIX_EPOCH + std::time::Duration::from_secs(removed_at - 86_400);
        let set_old = |path: &Path| {
            std::fs::File::options()
                .write(true)
                .open(path)
                .unwrap()
                .set_modified(old)
                .unwrap();
        };
        let regular = app(&home.join("Applications"), REGULAR_IDENTIFIER);
        set_old(&regular.join("Contents/Info.plist"));
        let places = MacPlaces {
            applications: scratch.0.join("Applications"),
            home: home.clone(),
            running: None,
            running_identifier: Some("ai.copilotkit.openbot.desktop.native".into()),
        };
        assert!(mac_app_since(&places, Some(removed_at)), "a copied app");

        let root = home.join("OpenBot");
        std::fs::create_dir_all(&root).unwrap();
        for file in ["docker-compose.yml", ".env"] {
            std::fs::write(root.join(file), "copied\n").unwrap();
            set_old(&root.join(file));
            assert!(there_since(&root.join(file), Some(removed_at)), "{file}");
        }
    }

    /// `look_script` in `folder`, run by `sh` with the commands in `tools` ahead of the system's.
    #[cfg(unix)]
    fn look_in(folder: &Path, tools: &Path) -> Result<String, String> {
        let path = format!("{}:/usr/bin:/bin:/usr/sbin:/sbin", tools.display());
        let output = std::process::Command::new("/bin/sh")
            .arg("-c")
            .arg(look_script(&folder.display().to_string()))
            .env("PATH", path)
            .output()
            .map_err(|error| error.to_string())?;
        if output.status.success() {
            Ok(String::from_utf8_lossy(&output.stdout).into_owned())
        } else {
            Err(String::from_utf8_lossy(&output.stderr).into_owned())
        }
    }

    /// A stand-in image: a folder holding exactly `tools`, each the system's own, but `stat`,
    /// which stands in as `ls -ld` (the same on every system). Run with it as the whole `PATH`.
    #[cfg(unix)]
    fn image_of(scratch: &Scratch, name: &str, tools: &[&str]) -> PathBuf {
        use std::os::unix::fs::PermissionsExt;
        let dir = scratch.0.join("images").join(name);
        std::fs::create_dir_all(&dir).unwrap();
        for tool in tools {
            if *tool == "stat" {
                let stat = dir.join("stat");
                std::fs::write(
                    &stat,
                    "#!/bin/sh\nshift 2\nfor f in \"$@\"; do ls -ld -- \"$f\" || exit 1; done\n",
                )
                .unwrap();
                std::fs::set_permissions(&stat, std::fs::Permissions::from_mode(0o755)).unwrap();
                continue;
            }
            let real = ["/bin", "/usr/bin", "/sbin", "/usr/sbin"]
                .iter()
                .map(|folder| Path::new(folder).join(tool))
                .find(|path| path.exists())
                .unwrap_or_else(|| panic!("no {tool} on this system"));
            std::os::unix::fs::symlink(real, dir.join(tool)).unwrap();
        }
        dir
    }

    /// `script` run by `sh` in the stand-in image `image`, with `locale` as its `LC_ALL`.
    #[cfg(unix)]
    fn run_in_image(image: &Path, script: &str, locale: &str) -> Result<String, String> {
        let output = std::process::Command::new("/bin/sh")
            .arg("-c")
            .arg(script)
            .env_clear()
            .env("PATH", image)
            .env("LC_ALL", locale)
            .output()
            .map_err(|error| error.to_string())?;
        if output.status.success() {
            Ok(String::from_utf8_lossy(&output.stdout).into_owned())
        } else {
            Err(format!(
                "exit {:?}: {}",
                output.status.code(),
                String::from_utf8_lossy(&output.stderr)
            ))
        }
    }

    const FULL: &[&str] = &["sh", "find", "stat", "sort", "sha256sum", "ls", "wc"];

    /**
    Seen on the test Mac: the first image OpenBot had to read a volume with was the object store's
    init (RHEL 9), which has no `find`, so every look exited 127: nothing was ever removed. Now each
    image is checked first, in a container with nothing mounted, for every command reading needs,
    and the first that has them all reads. With none, nothing is read, and the volume stays named.
    */
    #[cfg(unix)]
    #[test]
    fn the_reader_is_the_first_image_with_every_command_reading_needs() {
        let scratch = Scratch::new("reader");
        let volume = scratch.0.join("volume");
        std::fs::create_dir_all(&volume).unwrap();
        std::fs::write(volume.join("row"), "1").unwrap();
        let init = image_of(
            &scratch,
            "local-object-storage-init",
            &["sh", "stat", "sort", "sha256sum", "ls", "wc"],
        );
        let openbot = image_of(&scratch, "openbot", FULL);
        let by_name = |name: &str| if name == "openbot" { &openbot } else { &init };
        let fits = |name: &str| run_in_image(by_name(name), READER_TOOLS, "C").is_ok();

        let picked = pick_reader(
            vec!["local-object-storage-init".into(), "openbot".into()],
            fits,
        )
        .expect("no reader");
        let script = look_script(&volume.display().to_string());
        let first = run_in_image(by_name(&picked), &script, "C");
        assert_eq!(picked, "openbot", "{first:?}");
        let first = first.unwrap();
        assert_eq!(run_in_image(by_name(&picked), &script, "C").unwrap(), first);

        assert_eq!(
            pick_reader(vec!["local-object-storage-init".into()], fits),
            None,
            "an image without find reads"
        );
    }

    /**
    Two looks at an unchanged volume, the second in another image whose locale differs: the same
    sum, since the list is sorted in the C locale whatever the image's.
    */
    #[cfg(unix)]
    #[test]
    fn an_unchanged_volume_looks_the_same_in_another_locale() {
        let scratch = Scratch::new("locale");
        let volume = scratch.0.join("volume");
        std::fs::create_dir_all(&volume).unwrap();
        for name in ["a", "B", "_c", "D-e", "d.e", "Zeta", "éclair"] {
            std::fs::write(volume.join(name), name).unwrap();
        }
        let one = image_of(&scratch, "openbot", FULL);
        let two = image_of(&scratch, "pgvector", FULL);
        let script = look_script(&volume.display().to_string());
        let c = run_in_image(&one, &script, "C").unwrap();
        let other = run_in_image(&two, &script, "en_US.UTF-8").unwrap();
        assert_eq!(c, other);
    }

    /**
    The look a named volume's removal hangs on, run by a real `sh`: before, only the last command
    of `find … | sort | sha256sum` counted, so a folder that couldn't be read, or a `stat` that is
    missing, summed a partial or empty list, the same both times, and a volume that changed read
    as unchanged. Now any failing step fails the look. `stat` stands in as `ls -ld`, the same on
    every system; a missing one answers as a shell does.
    */
    #[cfg(unix)]
    #[test]
    fn a_look_that_cant_read_everything_fails() {
        use std::os::unix::fs::PermissionsExt;
        let scratch = Scratch::new("look");
        let volume = scratch.0.join("volume");
        std::fs::create_dir_all(volume.join("data")).unwrap();
        std::fs::write(volume.join("data/row"), "1").unwrap();
        let tools = scratch.0.join("tools");
        let missing = scratch.0.join("missing");
        std::fs::create_dir_all(&tools).unwrap();
        std::fs::create_dir_all(&missing).unwrap();
        let shim = |dir: &Path, body: &str| {
            let stat = dir.join("stat");
            std::fs::write(&stat, format!("#!/bin/sh\n{body}\n")).unwrap();
            std::fs::set_permissions(&stat, std::fs::Permissions::from_mode(0o755)).unwrap();
        };
        shim(
            &tools,
            "shift 2\nfor f in \"$@\"; do ls -ld -- \"$f\" || exit 1; done",
        );
        shim(&missing, "echo 'sh: stat: not found' >&2\nexit 127");

        // All of it read: the same look twice, a different one once a file changes.
        let first = look_in(&volume, &tools).unwrap();
        assert_eq!(look_in(&volume, &tools).unwrap(), first);
        std::fs::write(volume.join("data/row"), "12").unwrap();
        assert_ne!(look_in(&volume, &tools).unwrap(), first);

        // No `stat`.
        assert!(look_in(&volume, &missing).is_err(), "a look without stat");

        // A folder that can't be read (a root user reads it anyway: nothing to show then).
        let data = volume.join("data");
        std::fs::set_permissions(&data, std::fs::Permissions::from_mode(0o000)).unwrap();
        let unreadable = std::fs::read_dir(&data).is_err();
        let looked = look_in(&volume, &tools);
        std::fs::set_permissions(&data, std::fs::Permissions::from_mode(0o755)).unwrap();
        if unreadable {
            assert!(
                looked.is_err(),
                "a look past an unreadable folder: {looked:?}"
            );
        }
    }

    /**
    The confirmed removal's named volumes were refused (a container still held them, or Compose
    couldn't read the project), and the installation's files went after: before, the next launch's
    removal found no Compose file, took that for nothing left, and the window said nothing. Now
    each is on record by its name and said. At the next launch, one unchanged since that look goes
    by its name; one that changed since is the person's, stays, and is said once. Another project's
    volume is never touched.
    */
    #[test]
    fn named_volumes_a_removal_left_are_named_and_go_only_while_unchanged() {
        let scratch = Scratch::new("named");
        let root = scratch.0.join("OpenBot");
        std::fs::create_dir_all(&root).unwrap();
        let project = "openbot-desktop";
        let workspace = format!("{project}_agent-workspace");
        let data = format!("{project}_postgres-data");
        write(
            &root,
            &Record {
                removed_at: Some(now() - 600),
                project: Some(project.into()),
                ..Record::default()
            },
        );
        let mut engine = Engine {
            volumes: vec![
                (workspace.clone(), 2),
                (data.clone(), 5),
                ("theirs_data".into(), 1),
            ],
            ..Engine::default()
        };

        // The removal tried them and the engine refused: they are still here.
        record_named(&mut engine, &root, Some(std::slice::from_ref(&workspace)));
        let said = settle(&root, None, vec![crate::uninstall::DATA_LEFT.to_owned()]);
        for volume in [&workspace, &data] {
            assert!(
                said.iter()
                    .any(|line| line == &format!("{STILL_HERE} the storage volume {volume}.")),
                "{said:?}"
            );
        }
        assert!(due(&said));

        // Before the next launch, the database volume is written to.
        engine.volumes[1].1 = 6;
        let said = retry(
            &root,
            None,
            &Places::default(),
            false,
            Some(&mut engine as &mut dyn super::Engine),
        );

        assert!(!engine.has(&workspace), "an unchanged volume stayed");
        assert!(engine.has(&data), "a volume that changed since was removed");
        assert!(engine.has("theirs_data"));
        assert_eq!(
            said,
            vec![format!(
                "{KEPT} the storage volume {data}, because it changed after you confirmed removing it."
            )]
        );
        assert!(!due(&said));
    }

    /**
    A later launch's retry, after the confirmed removal left one image, finds the earlier OpenBot
    set up again in the same folder: a new Compose file and `.env`, and its containers with a file
    in a named volume. Before, the retry ran the whole uninstall (`uninstall::stop_with`) and took
    all of it, never asked. Now nothing of it goes: not the new data, not the image left from
    before; the window says so, and the record is closed, so no later launch tries again.
    */
    #[test]
    fn a_retry_removes_nothing_once_the_earlier_openbot_is_set_up_again() {
        let scratch = Scratch::new("set-up-again");
        let root = scratch.0.join("OpenBot");
        std::fs::create_dir_all(&root).unwrap();
        let image = "ghcr.io/copilotkit/openbot:sha256-".to_owned() + &"a".repeat(64);
        let project = "openbot-desktop";
        let data = format!("{project}_postgres-data");
        // The confirmed removal, a while ago, left the image.
        write(
            &root,
            &Record {
                images: vec![image.clone()],
                removed_at: Some(now() - 600),
                project: Some(project.into()),
                ..Record::default()
            },
        );
        // Set up again since: its files, and its containers with the person's new data.
        std::fs::write(root.join("docker-compose.yml"), "services: {}\n").unwrap();
        std::fs::write(root.join(".env"), "OPENBOT=1\n").unwrap();
        let mut engine = Engine {
            volumes: vec![(data.clone(), 1)],
            containers: vec![(
                format!("{project}-db-1"),
                project.into(),
                vec![data.clone()],
            )],
            images: vec![image.clone()],
            ..Engine::default()
        };

        let said = retry(
            &root,
            None,
            &Places::default(),
            false,
            Some(&mut engine as &mut dyn super::Engine),
        );

        assert!(engine.has(&data), "the new data went");
        assert_eq!(engine.images, vec![image]);
        assert!(root.join("docker-compose.yml").exists());
        assert!(root.join(".env").exists());
        assert_eq!(said, vec![SET_UP_AGAIN.to_owned()]);
        assert!(!due(&said));
        assert_eq!(recorded(&root), Record::default());
    }

    fn hex(n: u8) -> String {
        format!("{:064x}", n)
    }

    /// The earlier OpenBot's local Platform cluster, `k3d-local-abc`, its server's container.
    const NODE: &str = "k3d-local-abc-server-0";

    /// The removal on Docker Desktop, with the earlier OpenBot's local Platform cluster: its
    /// delete (`k3d cluster delete`) removes the cluster's containers with the unnamed volumes
    /// they made, and the volumes k3d labelled for it, or, when it fails, nothing.
    struct WithCluster<'a> {
        engine: &'a mut Engine,
        delete_fails: bool,
    }

    impl crate::uninstall::Computer for WithCluster<'_> {
        fn engine(&mut self, _root: &Path) -> Option<crate::engine::Address> {
            Some(crate::engine::Address::new(
                crate::engine::Engine::Docker,
                None,
            ))
        }
        fn note_anonymous_volumes(&mut self, engine: &crate::engine::Address, root: &Path) {
            note_engine(root, engine);
            note_anonymous(&mut *self.engine, root, "openbot-desktop");
            note_cluster(&mut *self.engine, root, cluster_node(root));
        }
        fn compose_down(&mut self, _: &crate::engine::Address, _: &Path) -> Result<(), String> {
            self.engine.compose_down("openbot-desktop");
            Ok(())
        }
        fn stop_backend(&mut self, _: &crate::engine::Address, _: &Path) -> Result<(), String> {
            Ok(())
        }
        /// As the app's: the stack on the earlier OpenBot's own record, deleted by the CLI.
        fn delete_backend(
            &mut self,
            _: &crate::engine::Address,
            root: &Path,
        ) -> Result<(), String> {
            if cluster_node(root)?.is_none() {
                return Ok(());
            }
            if self.delete_fails {
                return Err("k3d cluster delete failed".into());
            }
            let held: Vec<String> = self
                .engine
                .containers
                .iter()
                .filter(|(id, _, _)| id.starts_with("k3d-local-abc-"))
                .flat_map(|(_, _, held)| held.clone())
                .collect();
            self.engine
                .containers
                .retain(|(id, _, _)| !id.starts_with("k3d-local-abc-"));
            self.engine
                .volumes
                .retain(|(volume, _)| !held.contains(volume) && volume != "k3d-local-abc-images");
            Ok(())
        }
        fn remove_volumes(
            &mut self,
            _: &crate::engine::Address,
            root: &Path,
        ) -> Result<(), String> {
            record_named(&mut *self.engine, root, Some(&[]));
            remove_anonymous(&mut *self.engine, root);
            Ok(())
        }
        fn remove_images(&mut self, _: &crate::engine::Address, _: &Path) -> Result<(), String> {
            Ok(())
        }
        fn machine(&mut self, _: &str) -> Result<Option<bool>, String> {
            Ok(None)
        }
        fn stop_machine(&mut self, _: &str) -> Result<(), String> {
            Ok(())
        }
        fn remove_machine(&mut self, _: &str) -> Result<(), String> {
            Ok(())
        }
        fn stop_containers(&mut self, _: &str) -> Result<(), String> {
            Ok(())
        }
        fn clear_port_rules(&mut self, _: &str) -> Result<(), String> {
            Ok(())
        }
        fn remove_installation(&mut self, _: &Path, _: bool) -> Result<(), String> {
            Ok(())
        }
    }

    /// The cluster as on the test Mac: its image volume and the server's four unnamed volumes, all
    /// mounted by its server, and an unnamed volume of something else that nothing mounts.
    fn cluster_engine() -> (Engine, Vec<String>, String) {
        let cluster = vec![
            "k3d-local-abc-images".to_owned(),
            hex(1),
            hex(2),
            hex(3),
            hex(4),
        ];
        let other = hex(9);
        let mut volumes: Vec<(String, usize)> =
            cluster.iter().map(|volume| (volume.clone(), 3)).collect();
        volumes.push((other.clone(), 0));
        let engine = Engine {
            volumes,
            containers: vec![(NODE.to_owned(), String::new(), cluster.clone())],
            ..Engine::default()
        };
        (engine, cluster, other)
    }

    /// An installation folder whose own record has the stack OpenBot created, `local-abc`.
    fn platform_root(name: &str) -> (Scratch, PathBuf) {
        let scratch = Scratch::new(name);
        let root = scratch.0.join("OpenBot");
        std::fs::create_dir_all(&root).unwrap();
        crate::local_eval_state::begin(
            &root,
            &crate::local_eval::StackId::parse("local-abc").unwrap(),
            crate::local_eval_state::Ownership::Created,
            &hex(5),
        )
        .unwrap();
        (scratch, root)
    }

    /// What the window says of a cluster volume a later start names and leaves.
    fn kept_unchecked(volume: &str) -> String {
        format!(
            "{KEPT} the storage volume {volume}, because OpenBot couldn't check what it held when you confirmed removing it."
        )
    }

    /// The move's confirmed removal, through `uninstall::stop_with`, and what the window says.
    fn remove_with_cluster(root: &Path, engine: &mut Engine, delete_fails: bool) -> Vec<String> {
        note_removal(root, "openbot-desktop");
        let left = crate::uninstall::stop_with(
            &mut WithCluster {
                engine,
                delete_fails,
            },
            root,
            crate::uninstall::Asked { delete_data: true },
            &mut |_| {},
        );
        settle(root, None, left)
    }

    /**
    Seen on a test Mac (Dec 28): after the move removed Regular, the engine kept its local Platform
    cluster's image volume, `k3d-local-<id>-images`, and four unnamed volumes its server mounted,
    none on record and none named. The cluster's delete removes them when it completes; one that
    fails left them unnamed. Now the server's volumes are on record by exact name before the
    cluster goes: a failed delete names each, a later start removes each only once nothing mounts
    it and it is unchanged, and an unnamed volume the server never mounted is never touched.
    */
    #[test]
    fn the_local_platforms_volumes_are_named_when_its_delete_leaves_them() {
        // A delete that completes: the cluster's volumes went with it, and nothing is said.
        let (_scratch, root) = platform_root("cluster-deleted");
        let (mut engine, cluster, other) = cluster_engine();
        let said = remove_with_cluster(&root, &mut engine, false);
        assert!(cluster.iter().all(|volume| !engine.has(volume)));
        assert!(engine.has(&other));
        assert!(
            said.iter().all(|line| !line.contains("storage volume")),
            "said: {said:?}"
        );

        // A delete that fails: each of the cluster's volumes is named, and only those.
        let (_scratch, root) = platform_root("cluster-delete-failed");
        let (mut engine, cluster, other) = cluster_engine();
        let said = remove_with_cluster(&root, &mut engine, true);
        for volume in &cluster {
            assert!(
                said.contains(&format!("{STILL_HERE} the storage volume {volume}.")),
                "{volume} isn't named: {said:?}"
            );
        }
        assert!(said.iter().all(|line| !line.contains(&other)));
        assert!(due(&said));

        // The next start: the server still mounts them, so each stays on record.
        let again = retry(
            &root,
            None,
            &Places::default(),
            false,
            Some(&mut engine as &mut dyn super::Engine),
        );
        assert!(cluster.iter().all(|volume| engine.has(volume)));
        assert_eq!(recorded(&root).named.len(), cluster.len(), "{again:?}");

        // Once nothing mounts them, unchanged, they go; the other volume stays.
        engine.containers.clear();
        retry(
            &root,
            None,
            &Places::default(),
            false,
            Some(&mut engine as &mut dyn super::Engine),
        );
        assert!(cluster.iter().all(|volume| !engine.has(volume)));
        assert!(engine.has(&other));
        assert!(recorded(&root).named.is_empty());
    }

    /// The removal stopped (a quit, a crash) after the cluster's volumes went on record and before
    /// they were named: the next start names each, never looked at, and removes none.
    #[test]
    fn a_removal_stopped_after_the_cluster_note_names_its_volumes_at_the_next_start() {
        let (_scratch, root) = platform_root("cluster-interrupted");
        let (mut engine, cluster, other) = cluster_engine();
        note_removal(&root, "openbot-desktop");
        note_cluster(&mut engine, &root, cluster_node(&root));
        // The cluster's server went, so nothing mounts its volumes any more.
        engine.containers.clear();

        let said = retry(
            &root,
            None,
            &Places::default(),
            false,
            Some(&mut engine as &mut dyn super::Engine),
        );

        for volume in &cluster {
            assert!(engine.has(volume), "{volume} was removed");
            assert!(
                said.contains(&kept_unchecked(volume)),
                "{volume} isn't named: {said:?}"
            );
        }
        assert!(said.iter().all(|line| !line.contains(&other)));
    }

    /// A second try at the removal after the first's delete took the cluster's server but left its
    /// volumes: the server's mounts now read as none, and every volume named before stays named,
    /// with the look the first try took.
    #[test]
    fn a_second_removal_keeps_the_cluster_volumes_named_by_the_first() {
        let (_scratch, root) = platform_root("cluster-second-try");
        let (mut engine, cluster, _) = cluster_engine();
        remove_with_cluster(&root, &mut engine, true);
        let first = recorded(&root).named;
        assert_eq!(first.len(), cluster.len());

        engine.containers.clear();
        // What a volume holds changed since; the look stays the first try's.
        engine.volumes[1].1 = 4;
        let said = remove_with_cluster(&root, &mut engine, true);

        for volume in &cluster {
            assert!(
                said.contains(&format!("{STILL_HERE} the storage volume {volume}.")),
                "{volume} isn't named: {said:?}"
            );
        }
        assert_eq!(recorded(&root).named, first);
    }

    /// The cluster server's mounts can't be read at the removal: nothing is named by guess, and the
    /// next start asks again and names what it finds, removing none. With the server gone by then,
    /// one line says its storage may still be here.
    #[test]
    fn cluster_mounts_that_cant_be_read_are_asked_again_and_named() {
        let (_scratch, root) = platform_root("cluster-unreadable");
        let (mut engine, cluster, other) = cluster_engine();
        engine.mounts_unreadable = true;
        let said = remove_with_cluster(&root, &mut engine, true);
        assert_eq!(recorded(&root).cluster_node.as_deref(), Some(NODE));
        assert!(recorded(&root).named.is_empty());
        assert!(due(&said), "{said:?}");

        engine.mounts_unreadable = false;
        let said = retry(
            &root,
            None,
            &Places::default(),
            false,
            Some(&mut engine as &mut dyn super::Engine),
        );
        for volume in &cluster {
            assert!(engine.has(volume), "{volume} was removed");
            assert!(
                said.contains(&kept_unchecked(volume)),
                "{volume} isn't named: {said:?}"
            );
        }
        assert!(engine.has(&other));
        assert_eq!(recorded(&root).cluster_node, None);

        // The server gone before its mounts could be read.
        let (_scratch, root) = platform_root("cluster-unreadable-gone");
        let (mut engine, cluster, _) = cluster_engine();
        engine.mounts_unreadable = true;
        remove_with_cluster(&root, &mut engine, true);
        engine.mounts_unreadable = false;
        engine.containers.clear();
        let said = retry(
            &root,
            None,
            &Places::default(),
            false,
            Some(&mut engine as &mut dyn super::Engine),
        );
        assert!(
            said.contains(&PLATFORM_STORAGE_MAY_REMAIN.to_owned()),
            "{said:?}"
        );
        assert!(cluster.iter().all(|volume| engine.has(volume)));
    }

    /// A first removal couldn't read the cluster server's mounts; a second one could, and named
    /// them all. The next start doesn't then say the local Platform's storage may still be here.
    #[test]
    fn mounts_read_at_a_second_removal_clear_the_unread_server() {
        let (_scratch, root) = platform_root("cluster-unread-then-read");
        let (mut engine, cluster, _) = cluster_engine();
        engine.mounts_unreadable = true;
        remove_with_cluster(&root, &mut engine, true);
        assert_eq!(recorded(&root).cluster_node.as_deref(), Some(NODE));

        engine.mounts_unreadable = false;
        remove_with_cluster(&root, &mut engine, true);
        assert_eq!(recorded(&root).cluster_node, None);

        engine.containers.clear();
        let said = retry(
            &root,
            None,
            &Places::default(),
            false,
            Some(&mut engine as &mut dyn super::Engine),
        );
        assert!(
            !said.contains(&PLATFORM_STORAGE_MAY_REMAIN.to_owned()),
            "{said:?}"
        );
        // Named with the second removal's look, unchanged since and mounted by nothing: gone.
        assert!(cluster.iter().all(|volume| !engine.has(volume)));
    }

    /// The earlier OpenBot's own record of its local Platform is there but broken: which stack is
    /// OpenBot's can't be told, so the removal says its services weren't removed and its volumes
    /// weren't looked at, rather than taking nothing as done. No record at all is nothing to do.
    #[test]
    fn a_broken_local_platform_record_is_said_never_taken_as_none() {
        let (_scratch, root) = platform_root("cluster-record-broken");
        std::fs::write(root.join(crate::local_eval_state::FILE), "{broken").unwrap();
        let (mut engine, _, _) = cluster_engine();
        let said = remove_with_cluster(&root, &mut engine, false);
        assert!(
            said.contains(&"Couldn't remove OpenBot's services.".to_owned()),
            "{said:?}"
        );
        assert!(recorded(&root).unlooked);

        let scratch = Scratch::new("cluster-record-none");
        assert_eq!(cluster_node(&scratch.0), Ok(None));
    }

    /**
    A look inside an unnamed volume never removes it. Podman removes the unnamed volumes of a
    container run with `--rm` when it ends, and a volume Compose made carries that mark. So the
    look runs in a container of its own, with the volume read-only, then removes that container
    only, never with its volumes. A look with no volume may still be `--rm`.
    */
    #[test]
    fn looking_inside_a_volume_never_removes_it() {
        let volume = hex(6);
        let commands = run_in_commands("openbot/reader", Some(&volume), "ls -A /volume", "look-1");
        println!("{commands:?}");
        let removes_volumes = |args: &Vec<String>| {
            args.iter()
                .any(|arg| arg == "--rm" || arg == "-v" || arg == "--volumes")
        };
        assert!(
            !commands.iter().any(removes_volumes),
            "a command removes the volume it read: {commands:?}"
        );
        let run = &commands[0];
        assert_eq!(run[0], "run");
        assert!(run.contains(&format!("{volume}:/volume:ro,nocopy")));
        assert!(run.windows(2).any(|pair| pair == ["--name", "look-1"]));
        assert_eq!(
            commands.last().map(Vec::as_slice),
            Some(["rm", "look-1"].map(str::to_owned).as_slice()),
            "the look's own container stays"
        );
        let unmounted = run_in_commands("openbot/reader", None, READER_TOOLS, "look-2");
        assert_eq!(unmounted.len(), 1);
    }

    /**
    Seen on a Mac: the unnamed volume noted before `compose down` was already gone when its delete
    ran, and the engine answered "no such volume". Gone is what the removal wanted: no line says
    it is still on this computer, and nothing is tried again at the next start.
    */
    #[test]
    fn an_unnamed_volume_already_gone_at_its_delete_counts_as_removed() {
        let scratch = Scratch::new("anonymous-gone");
        let root = scratch.0.join("OpenBot");
        std::fs::create_dir_all(&root).unwrap();
        let gone = hex(5);
        let mut engine = Engine {
            volumes: vec![(gone.clone(), 0)],
            containers: vec![(
                "openbot-desktop-server-1".into(),
                "openbot-desktop".into(),
                vec![gone.clone()],
            )],
            taken_by_reading: vec![gone.clone()],
            ..Engine::default()
        };
        note_anonymous(&mut engine, &root, "openbot-desktop");
        engine.compose_down("openbot-desktop");
        remove_anonymous(&mut engine, &root);
        let said = settle(&root, None, Vec::new());
        let record = recorded(&root);
        println!(
            "said {said:?}; on record: anonymous {:?}, unreadable {:?}",
            record.anonymous, record.unreadable
        );
        assert!(!engine.has(&gone));
        assert!(
            !said.iter().any(|line| line.contains(&gone)),
            "a volume that is gone is said to be here: {said:?}"
        );
        assert!(!due(&said), "tried again at the next start: {said:?}");
    }

    /**
    Seen on a test Mac (runtime 5, Dec 28): after the move removed Regular, its engine kept seven
    empty unnamed volumes, one from each start of the object store's init, which `compose down`
    leaves behind. Through the removal's own steps, against an engine that keeps volumes as Podman
    does: the move's stop (`compose down`), then the removal. The empty one goes; one that holds
    files that didn't move, and one that can't be checked, stay, and the window names each. The
    project's named volume and a volume of something else are never touched here.
    */
    #[test]
    fn regulars_unnamed_volumes_go_once_checked_empty_and_the_rest_are_named() {
        let scratch = Scratch::new("anonymous");
        let root = scratch.0.join("OpenBot");
        std::fs::create_dir_all(&root).unwrap();
        let (empty, full, unchecked, theirs) = (hex(1), hex(2), hex(3), hex(4));
        let mut engine = Engine {
            volumes: vec![
                (empty.clone(), 0),
                (full.clone(), 3),
                (unchecked.clone(), 0),
                (theirs.clone(), 0),
                ("openbot-desktop_postgres-data".into(), 9),
            ],
            containers: vec![
                (
                    "openbot-desktop-object-storage-init-1".into(),
                    "openbot-desktop".into(),
                    vec![empty.clone(), full.clone()],
                ),
                (
                    "openbot-desktop-server-1".into(),
                    "openbot-desktop".into(),
                    vec![unchecked.clone(), "openbot-desktop_postgres-data".into()],
                ),
                ("their-db".into(), "theirs".into(), vec![theirs.clone()]),
            ],
            unreadable: vec![unchecked.clone()],
            unlistable: false,
            reads_with_images: false,
            started: Vec::new(),
            images: Vec::new(),
            mounts_unreadable: false,
            taken_by_reading: Vec::new(),
            at: Vec::new(),
        };

        // The move's stop, then the removal once the person confirmed.
        note_anonymous(&mut engine, &root, "openbot-desktop");
        engine.compose_down("openbot-desktop");
        remove_anonymous(&mut engine, &root);
        let said = settle(&root, None, Vec::new());

        assert!(!engine.has(&empty), "the empty volume Regular made stays");
        assert!(engine.has(&full), "a volume holding files was removed");
        assert!(
            engine.has(&unchecked),
            "a volume that wasn't checked was removed"
        );
        assert!(engine.has(&theirs), "another project's volume was removed");
        assert!(engine.has("openbot-desktop_postgres-data"));
        assert!(
            said.iter()
                .any(|line| line.starts_with(KEPT) && line.contains(&full)),
            "{said:?}"
        );
        assert!(
            said.iter()
                .any(|line| line.starts_with(STILL_HERE) && line.contains(&unchecked)),
            "{said:?}"
        );
        assert!(due(&said), "what can't be checked isn't tried again");
        // The next start checks again and finishes it.
        engine.unreadable.clear();
        remove_anonymous(&mut engine, &root);
        let said = settle(&root, None, Vec::new());
        assert!(!engine.has(&unchecked));
        assert!(engine.has(&full));
        assert!(!due(&said), "{said:?}");
    }

    /**
    The installation folder once its removal is done: OpenBot's own files go, with the folder; a
    file of the person's stays, with the folder, and the window names the folder.
    */
    #[test]
    fn a_persons_file_keeps_the_folder_and_the_window_names_it() {
        let scratch = Scratch::new("folder");
        let home = scratch.0.join("home");
        let root = home.join("OpenBot");
        std::fs::create_dir_all(&root).unwrap();
        let write = |name: &str, text: &str| std::fs::write(root.join(name), text).unwrap();
        write(crate::preparation::ENGINE, "{\"engine\":\"podman\"}");
        write(".gitignore", ".env\n.env.*\n!.env.example\n");
        write(crate::install_token::MARK, crate::install_token::MARK_TEXT);
        write("notes.txt", "mine");

        let said = settle(&root, Some(&home), Vec::new());

        assert!(root.join("notes.txt").exists(), "the person's file went");
        assert!(!root.join(crate::install_token::MARK).exists());
        assert!(
            said.iter()
                .any(|line| line.starts_with(KEPT) && line.contains(&root.display().to_string())),
            "{said:?}"
        );
        assert!(!due(&said));

        std::fs::remove_file(root.join("notes.txt")).unwrap();
        write(crate::preparation::ENGINE, "{\"engine\":\"podman\"}");
        let said = settle(&root, Some(&home), Vec::new());
        assert!(said.is_empty(), "{said:?}");
        assert!(!root.exists());
    }

    struct Installed(Vec<WindowsEntry>);

    impl WindowsInstalled for Installed {
        fn entries(&mut self) -> Vec<WindowsEntry> {
            self.0.clone()
        }
    }

    /// An app folder as Regular's installer leaves it, and its Installed apps entry.
    fn installed_app(folder: &Path) -> WindowsEntry {
        std::fs::create_dir_all(folder).unwrap();
        std::fs::write(folder.join("OpenBot.exe"), "app").unwrap();
        std::fs::write(folder.join("uninstall.exe"), "uninstaller").unwrap();
        WindowsEntry {
            install_location: format!("\"{}\"", folder.display()),
            uninstall_string: format!("\"{}\"", folder.join("uninstall.exe").display()),
            main_binary: "OpenBot.exe".into(),
        }
    }

    /**
    On Windows, Regular's two folders go, exactly the ones its own uninstaller removes with "Delete
    the application data", and nothing beside them: native's own folders stay. Its app went when
    native's installer ran its uninstaller; the entry left is native's own, and is untouched. An
    earlier OpenBot still installed elsewhere stays and is named with where to remove it, never
    run from here; an entry its installer didn't write is left alone.
    */
    #[test]
    fn regulars_folders_go_on_windows_and_nothing_else() {
        let scratch = Scratch::new("windows");
        let roaming = scratch.0.join("Roaming");
        let local = scratch.0.join("Local");
        let native_id = "ai.copilotkit.openbot.desktop.native.embedded-postgres";
        for base in [&roaming, &local] {
            for id in [REGULAR_IDENTIFIER, native_id] {
                std::fs::create_dir_all(base.join(id).join("EBWebView")).unwrap();
                std::fs::write(base.join(id).join("settings.json"), "{}").unwrap();
            }
        }
        let native_folder = local.join("OpenBot");
        let native = installed_app(&native_folder);
        let earlier_folder = scratch.0.join("Program Files").join("OpenBot");
        let earlier = installed_app(&earlier_folder);
        let mut foreign = installed_app(&scratch.0.join("Elsewhere"));
        foreign.uninstall_string = "\"C:\\Tools\\remove.exe\"".into();
        let places = WindowsPlaces {
            roaming: roaming.clone(),
            local: local.clone(),
            running_exe: Some(native_folder.join("OpenBot.exe")),
            running_identifier: Some(native_id.into()),
        };

        let left = remove_app_windows(
            &places,
            &mut Installed(vec![native, earlier, foreign]),
            &scratch.0.join("OpenBot"),
        );

        assert!(
            !roaming.join(REGULAR_IDENTIFIER).exists(),
            "Regular's settings stay"
        );
        assert!(
            !local.join(REGULAR_IDENTIFIER).exists(),
            "Regular's local data stays"
        );
        assert!(roaming.join(native_id).join("settings.json").exists());
        assert!(local.join(native_id).join("EBWebView").exists());
        assert!(
            native_folder.join("OpenBot.exe").exists(),
            "this app was touched"
        );
        assert!(earlier_folder.join("OpenBot.exe").exists());
        assert!(scratch.0.join("Elsewhere").join("OpenBot.exe").exists());
        assert_eq!(left.len(), 1, "{left:?}");
        assert!(
            left[0].starts_with(KEPT) && left[0].contains(&earlier_folder.display().to_string()),
            "{left:?}"
        );
        assert!(!due(&left));

        // Run under Regular's own identifier, the folders are this app's: they stay. Unknown: they
        // stay, and are named.
        std::fs::create_dir_all(roaming.join(REGULAR_IDENTIFIER)).unwrap();
        let ours = WindowsPlaces {
            running_identifier: Some(REGULAR_IDENTIFIER.into()),
            ..places
        };
        assert!(remove_app_windows(
            &ours,
            &mut Installed(Vec::new()),
            &scratch.0.join("OpenBot")
        )
        .is_empty());
        assert!(roaming.join(REGULAR_IDENTIFIER).exists());
        let unknown = WindowsPlaces {
            running_identifier: None,
            ..ours
        };
        let left = remove_app_windows(
            &unknown,
            &mut Installed(Vec::new()),
            &scratch.0.join("OpenBot"),
        );
        assert!(roaming.join(REGULAR_IDENTIFIER).exists());
        assert_eq!(
            left,
            vec![settings_unknown(&roaming.join(REGULAR_IDENTIFIER))]
        );
    }

    fn app(folder: &Path, id: &str) -> PathBuf {
        let bundle = folder.join("OpenBot.app");
        std::fs::create_dir_all(bundle.join("Contents").join("MacOS")).unwrap();
        std::fs::write(
            bundle.join("Contents").join("Info.plist"),
            format!(
                "<?xml version=\"1.0\" encoding=\"UTF-8\"?>\n<plist version=\"1.0\"><dict>\n<key>CFBundleIdentifier</key>\n<string>{id}</string>\n</dict></plist>\n"
            ),
        )
        .unwrap();
        bundle
    }

    /**
    Seen on a test Mac (runtime 5, Dec 28): after the move removed Regular, its app
    (`~/Applications/OpenBot.app`, 1.4.2) and the folders macOS keeps for it (Application Support,
    Caches, WebKit) were still there. Regular's app and its folders go; native's own app, an app of
    another identifier, and a folder of another app stay.
    */
    #[test]
    fn regulars_app_and_its_folders_go_and_nothing_else() {
        let scratch = Scratch::new("app");
        let home = scratch.0.join("home");
        let applications = scratch.0.join("Applications");
        std::fs::create_dir_all(&applications).unwrap();
        let regular = app(&home.join("Applications"), REGULAR_IDENTIFIER);
        let other = app(&applications, "com.example.openbot");
        let native = app(
            &scratch.0.join("build"),
            "ai.copilotkit.openbot.desktop.native.embedded-postgres",
        );
        let library = home.join("Library");
        let folders = [
            library.join("Application Support").join(REGULAR_IDENTIFIER),
            library.join("Caches").join(REGULAR_IDENTIFIER),
            library.join("WebKit").join(REGULAR_IDENTIFIER),
        ];
        for folder in &folders {
            std::fs::create_dir_all(folder.join("inside")).unwrap();
        }
        let native_folder = library
            .join("Application Support")
            .join("ai.copilotkit.openbot.desktop.native.embedded-postgres");
        std::fs::create_dir_all(&native_folder).unwrap();

        let left = remove_app(
            &MacPlaces {
                applications: applications.clone(),
                home: home.clone(),
                running: Some(native.clone()),
                running_identifier: Some(
                    "ai.copilotkit.openbot.desktop.native.embedded-postgres".into(),
                ),
            },
            &scratch.0.join("OpenBot"),
        );

        assert_eq!(left, Vec::<String>::new());
        assert!(!regular.exists(), "Regular's app stays");
        for folder in &folders {
            assert!(!folder.exists(), "{} stays", folder.display());
        }
        assert!(other.exists());
        assert!(native.exists());
        assert!(native_folder.exists());
    }

    /**
    OpenBot Self-Contained updated Regular in place, so it runs under Regular's identifier from where
    Regular was. Removing Regular leaves this app, and every folder the system keeps for it, and still
    removes another Regular's app. When which bundle runs this isn't known, no app of that identifier
    is removed: it may be this one.
    */
    #[test]
    fn an_app_updated_in_place_keeps_itself_and_its_settings() {
        let scratch = Scratch::new("in-place");
        let home = scratch.0.join("home");
        let root = scratch.0.join("OpenBot");
        let this = app(&scratch.0.join("Applications"), REGULAR_IDENTIFIER);
        let other = app(&home.join("Applications"), REGULAR_IDENTIFIER);
        let mut places = MacPlaces {
            applications: scratch.0.join("Applications"),
            home: home.clone(),
            running: Some(this.clone()),
            running_identifier: Some(REGULAR_IDENTIFIER.into()),
        };
        let settings: Vec<PathBuf> = places.settings().iter().map(Place::path).collect();
        for place in &settings {
            filled(place.clone());
        }
        let left = remove_app(&places, &root);
        let stayed = settings.iter().all(|place| place.join("mine.txt").exists());
        let (this_stays, other_stays) = (this.exists(), other.exists());

        places.running = None;
        let unknown = remove_app(&places, &root);
        let unknown_stays = this.exists();
        println!(
            "settings stay {stayed}, this app {this_stays}, the other {other_stays}, left {left:?}; \
             bundle not known: {unknown_stays}, left {unknown:?}"
        );
        assert!(stayed && this_stays && !other_stays);
        assert_eq!(left, Vec::<String>::new());

        // Windows: the same folder and the same Installed apps key as Regular's.
        let (roaming, local) = (scratch.0.join("Roaming"), scratch.0.join("Local"));
        let installed = local.join("OpenBot");
        let entry = installed_app(&installed);
        let windows = WindowsPlaces {
            roaming,
            local,
            running_exe: Some(installed.join("OpenBot.exe")),
            running_identifier: Some(REGULAR_IDENTIFIER.into()),
        };
        let settings: Vec<PathBuf> = windows.settings().iter().map(Place::path).collect();
        for place in &settings {
            filled(place.join("EBWebView"));
        }
        let left = remove_app_windows(&windows, &mut Installed(vec![entry]), &root);
        assert_eq!(left, Vec::<String>::new());
        assert!(installed.join("OpenBot.exe").exists());
        assert!(settings
            .iter()
            .all(|place| place.join("EBWebView/mine.txt").exists()));
        assert!(unknown_stays, "an app that may be this one was removed");
    }

    /// Regular's own app, running this, is never removed, nor are its folders.
    #[test]
    fn the_running_app_and_its_folders_stay() {
        let scratch = Scratch::new("running");
        let home = scratch.0.join("home");
        let regular = app(&home.join("Applications"), REGULAR_IDENTIFIER);
        let support = home
            .join("Library/Application Support")
            .join(REGULAR_IDENTIFIER);
        std::fs::create_dir_all(&support).unwrap();
        let left = remove_app(
            &MacPlaces {
                applications: scratch.0.join("Applications"),
                home,
                running: Some(regular.clone()),
                running_identifier: Some(REGULAR_IDENTIFIER.into()),
            },
            &scratch.0.join("OpenBot"),
        );
        assert!(left.is_empty());
        assert!(regular.exists());
        assert!(support.exists());
    }

    /**
    The bundle of the app that runs this can't be found or read. Before, that counted as "not
    Regular", and the earlier OpenBot's settings folders went, though they may be this app's own.
    Now the identifier this app runs under decides, as on Windows: when it isn't known, nothing of
    the settings is removed, and the window says so.
    */
    #[test]
    fn settings_stay_and_are_said_when_this_apps_identifier_isnt_known() {
        let scratch = Scratch::new("unknown");
        let home = scratch.0.join("home");
        let library = home.join("Library");
        let support = library.join("Application Support").join(REGULAR_IDENTIFIER);
        let caches = library.join("Caches").join(REGULAR_IDENTIFIER);
        std::fs::create_dir_all(&support).unwrap();
        std::fs::create_dir_all(&caches).unwrap();
        let left = remove_app(
            &MacPlaces {
                applications: scratch.0.join("Applications"),
                home,
                // Not found: no bundle to read.
                running: Some(scratch.0.join("gone/OpenBot.app")),
                running_identifier: None,
            },
            &scratch.0.join("OpenBot"),
        );
        assert!(support.exists(), "the settings went");
        assert!(caches.exists(), "the caches went");
        assert_eq!(left, vec![settings_unknown(&support)]);
        assert!(!due(&left));
    }

    const NATIVE_IDENTIFIER: &str = "ai.copilotkit.openbot.desktop.native.embedded-postgres";

    /// A Mac whose home folder is `home`, running native from somewhere else.
    fn on_a_mac(home: &Path) -> MacPlaces {
        MacPlaces {
            applications: home.join("Applications"),
            home: home.to_path_buf(),
            running: Some(home.join("build/OpenBot.app")),
            running_identifier: Some(NATIVE_IDENTIFIER.into()),
        }
    }

    /// A folder with a file in it.
    fn filled(folder: PathBuf) -> PathBuf {
        std::fs::create_dir_all(&folder).unwrap();
        std::fs::write(folder.join("mine.txt"), "mine").unwrap();
        folder
    }

    /**
    A later try removes the earlier OpenBot's app and settings only where they really are: a path on
    record that is another folder, one spelled with `..`, one a link leads away from, another app in
    the earlier one's place, and an app that can't be told, all stay. What the removal itself left
    still goes.
    */
    #[cfg(unix)]
    #[test]
    fn a_later_try_removes_only_the_earlier_openbots_own_app_and_settings() {
        let on_record = |root: &Path, apps: Vec<PathBuf>, settings: Vec<PathBuf>| {
            std::fs::create_dir_all(root).unwrap();
            write(
                root,
                &Record {
                    app_paths: apps,
                    settings_paths: settings,
                    removed_at: Some(now() + 600),
                    ..Record::default()
                },
            );
        };
        let mut stays = Vec::new();

        let scratch = Scratch::new("paths-elsewhere");
        let home = scratch.0.join("home");
        let root = home.join("OpenBot");
        let theirs = filled(home.join("Documents"));
        let theirs_too = filled(home.join("Library/Application Support/Theirs"));
        let around = home
            .join("Library/Caches")
            .join(REGULAR_IDENTIFIER)
            .join("../../Application Support/Theirs");
        std::fs::create_dir_all(home.join("Library/Caches").join(REGULAR_IDENTIFIER)).unwrap();
        on_record(
            &root,
            vec![theirs.clone()],
            vec![theirs_too.clone(), around],
        );
        retry(&root, None, &on_a_mac(&home).places(), false, None);
        stays.push(("a folder as the app", theirs.join("mine.txt").exists()));
        stays.push(("a folder as settings", theirs_too.join("mine.txt").exists()));

        // Its caches folder is a link to somewhere else.
        let scratch = Scratch::new("paths-link");
        let home = scratch.0.join("home");
        let root = home.join("OpenBot");
        let theirs = filled(scratch.0.join("elsewhere").join(REGULAR_IDENTIFIER));
        std::fs::create_dir_all(home.join("Library")).unwrap();
        std::os::unix::fs::symlink(scratch.0.join("elsewhere"), home.join("Library/Caches"))
            .unwrap();
        let through = home.join("Library/Caches").join(REGULAR_IDENTIFIER);
        on_record(&root, Vec::new(), vec![through.clone()]);
        let said = retry(&root, None, &on_a_mac(&home).places(), false, None);
        stays.push(("through a link", theirs.join("mine.txt").exists()));
        let link_said = said
            .iter()
            .any(|line| line.starts_with(KEPT) && line.contains(&through.display().to_string()));

        // Another app, this one, and one that can't be told, in the earlier one's place.
        for (case, id, running) in [
            ("native in its place", NATIVE_IDENTIFIER, false),
            ("this app", REGULAR_IDENTIFIER, true),
            ("an app that can't be told", "", false),
        ] {
            let scratch = Scratch::new("paths-app");
            let home = scratch.0.join("home");
            let root = home.join("OpenBot");
            let there = app(&home.join("Applications"), id);
            if id.is_empty() {
                std::fs::remove_file(there.join("Contents/Info.plist")).unwrap();
            }
            on_record(&root, vec![there.clone()], Vec::new());
            let mac = on_a_mac(&home);
            let mac = MacPlaces {
                running: if running {
                    Some(there.clone())
                } else {
                    mac.running
                },
                ..mac
            };
            retry(&root, None, &mac.places(), false, None);
            stays.push((case, there.exists()));
        }

        // What the removal left goes.
        let scratch = Scratch::new("paths-genuine");
        let home = scratch.0.join("home");
        let root = home.join("OpenBot");
        let left_app = app(&home.join("Applications"), REGULAR_IDENTIFIER);
        let left = filled(
            home.join("Library/Application Support")
                .join(REGULAR_IDENTIFIER),
        );
        on_record(&root, vec![left_app.clone()], vec![left.clone()]);
        let said = retry(&root, None, &on_a_mac(&home).places(), false, None);
        println!("{stays:?}, the link said {link_said}, what was left: {said:?}");
        assert!(!left_app.exists() && !left.exists(), "{said:?}");
        assert!(stays.iter().all(|(_, stayed)| *stayed), "{stays:?}");
        assert!(link_said);
    }

    /**
    A later try removes only what is the earlier OpenBot's on the engine too: an image OpenBot
    doesn't download, a volume with no label of the earlier OpenBot's, though it is unchanged, and an
    empty one with a name, on record as unnamed, all stay. Its own image and volume go.
    */
    #[test]
    fn a_later_try_removes_only_openbots_images_and_volumes() {
        let scratch = Scratch::new("engine-entries");
        let root = scratch.0.join("OpenBot");
        std::fs::create_dir_all(&root).unwrap();
        let image = "ghcr.io/copilotkit/openbot:sha256-".to_owned() + &"f".repeat(64);
        let own = "openbot-desktop_postgres-data";
        let named = |name: &str| NamedVolume {
            name: name.to_owned(),
            look: Some("2 entries".into()),
            unchecked: false,
        };
        write(
            &root,
            &Record {
                images: vec!["theirs/app:1".into(), image.clone()],
                anonymous: vec!["theirs_empty".into(), hex(1)],
                named: vec![named("theirs_data"), named(own)],
                removed_at: Some(now() - 600),
                project: Some("openbot-desktop".into()),
                ..Record::default()
            },
        );
        let mut engine = Engine {
            volumes: vec![
                ("theirs_empty".into(), 0),
                (hex(1), 0),
                ("theirs_data".into(), 2),
                (own.into(), 2),
            ],
            images: vec!["theirs/app:1".into(), image],
            ..Engine::default()
        };

        let said = retry(
            &root,
            None,
            &Places::default(),
            false,
            Some(&mut engine as &mut dyn super::Engine),
        );

        assert_eq!(engine.images, ["theirs/app:1"], "{said:?}");
        assert_eq!(
            engine.volumes,
            [
                ("theirs_empty".to_owned(), 0),
                ("theirs_data".to_owned(), 2)
            ],
            "{said:?}"
        );
        assert!(
            said.iter()
                .any(|line| line.starts_with(KEPT) && line.contains("theirs_data")),
            "{said:?}"
        );
        assert!(!due(&said), "{said:?}");
    }

    /// Whose a volume is, by the name and the labels each maker gives it: both have to fit.
    #[test]
    fn a_volume_is_the_earlier_openbots_by_its_name_and_labels() {
        let project = Some("openbot-desktop");
        let is = |name: &str, labels: serde_json::Value| openbots_volume(name, &labels, project);
        let compose = serde_json::json!({"com.docker.compose.project": "openbot-desktop"});
        let bot = serde_json::json!({
            "openbot.supervisor": "true", "openbot.namespace": "openbot", "openbot.bot-id": "b1"
        });
        let cluster = serde_json::json!({"app": "k3d", "k3d.cluster": "local-abc"});
        assert!(is("openbot-desktop_postgres-data", compose.clone()));
        assert!(is("openbot-workspace-b1", bot.clone()));
        assert!(is("k3d-local-abc-images", cluster.clone()));
        for (name, labels) in [
            ("theirs_data", compose),
            ("openbot-workspace-b2", bot),
            ("theirs_data", cluster),
            ("openbot-desktop_postgres-data", serde_json::json!({})),
            ("openbot-desktop_postgres-data", serde_json::Value::Null),
            (
                "openbot-desktop_postgres-data",
                serde_json::json!({"com.docker.compose.project": "theirs"}),
            ),
        ] {
            assert!(!is(name, labels.clone()), "{name} {labels}");
        }
    }

    /**
    What a removal left is on record in this app's own folder: a later try there removes what is
    left, and never reads a record in the earlier OpenBot's folder. One that can't be read removes
    nothing, is said, and stays as it is.
    */
    #[test]
    fn the_record_is_in_this_apps_own_folder_and_one_that_cant_be_read_is_said() {
        let scratch = Scratch::new("own-folder");
        let own = scratch.0.join("native").join("data");
        TEST_RECORDS_FOLDER.with(|folder| *folder.borrow_mut() = Some(own.clone()));
        let home = scratch.0.join("home");
        let root = home.join("OpenBot");
        std::fs::create_dir_all(&root).unwrap();
        // Joined folder by folder, as `MacPlaces` joins them: a path on record is compared as text.
        let caches = home.join("Library").join("Caches");
        let settings = || filled(caches.join(REGULAR_IDENTIFIER));
        let left = settings();
        let record = Record {
            settings_paths: vec![left.clone()],
            removed_at: Some(now() + 600),
            ..Record::default()
        };
        let places = on_a_mac(&home).places();

        // One written in the earlier OpenBot's folder counts for nothing.
        std::fs::write(root.join(FILE), serde_json::to_vec(&record).unwrap()).unwrap();
        retry(&root, None, &places, false, None);
        let from_its_folder = left.exists();
        let _ = std::fs::remove_file(root.join(FILE));
        settings();

        // This app's own, which can't be read.
        std::fs::create_dir_all(&root).unwrap();
        write(&root, &record);
        let (folder, name) = record_file(&root).unwrap();
        let file = folder.join(name);
        let written = std::fs::read(&file).unwrap();
        std::fs::write(&file, "{broken").unwrap();
        let said = retry(&root, None, &places, false, None);
        note_removal(&root, "openbot-desktop");
        let broken = (left.exists(), said, std::fs::read(&file).unwrap());
        assert!(kept_for_later(&root));

        // This app's own, as it was written.
        std::fs::write(&file, written).unwrap();
        settings();
        let said = retry(&root, None, &places, false, None);
        println!("its folder's: stayed {from_its_folder}; broken: {broken:?}; own: {said:?}");
        assert!(
            from_its_folder,
            "a record in the earlier OpenBot's folder was used"
        );
        assert_eq!(
            broken,
            (true, vec![RECORD_UNREAD.to_owned()], b"{broken".to_vec())
        );
        assert!(!due(&broken.1));
        assert!(!left.exists(), "{said:?}");
        assert!(folder.starts_with(&own), "{}", folder.display());
        assert!(!file.exists(), "the record stays once nothing is left");
        assert!(!root.exists());
        TEST_RECORDS_FOLDER.with(|folder| *folder.borrow_mut() = None);
    }

    /// The words for OpenBot's own machine in the window's line, as Remove earlier OpenBot says it.
    const MACHINE_SAID: &str = "the software the earlier OpenBot ran on";

    /// The earlier OpenBot's database container, of its Compose project.
    const DB: &str = "openbot-desktop-db-1";

    /// A move to OpenBot Cloud's stop, then Remove earlier OpenBot, on `engine`, as the app runs
    /// them: what its containers mount is noted before `compose down` takes them, its local
    /// Platform cluster goes with the back end's delete, and then its own volumes are removed.
    /// What the engine still has after, and why the machine stays.
    fn stop_then_remove(engine: &mut Engine, root: &Path) -> (Vec<String>, Option<String>) {
        note_own_at_stop(engine, root, "openbot-desktop", Ok(Some(NODE.to_owned())));
        engine.compose_down("openbot-desktop");
        engine.containers.retain(|(id, _, _)| id != NODE);
        remove_own_at_stop(engine, root);
        let listed: Vec<String> = engine
            .volumes
            .iter()
            .map(|(name, _)| name.clone())
            .collect();
        let said = storage_kept_said(root, &listed, MACHINE_SAID);
        (listed, said)
    }

    /// The earlier OpenBot's database, with an empty unnamed volume, and its cluster's server,
    /// with an unnamed volume holding what the cluster ran on, where its image keeps it.
    fn earlier_openbot(root: &Path) -> Engine {
        std::fs::create_dir_all(root).unwrap();
        Engine {
            volumes: vec![(hex(1), 0), (hex(2), 40)],
            containers: vec![
                (DB.into(), "openbot-desktop".into(), vec![hex(1)]),
                (NODE.into(), String::new(), vec![hex(2)]),
            ],
            at: vec![(NODE.into(), hex(2), "/var/lib/rancher/k3s".into())],
            ..Engine::default()
        }
    }

    /**
    After a move to OpenBot Cloud, Remove earlier OpenBot on OpenBot's own machine: the unnamed
    volumes of its containers, its database's and its cluster server's, were never on record, so they
    stayed and kept the machine, named as storage that isn't the earlier OpenBot's. Now they are on
    record from the move's stop, and go: the empty one, and the one holding only what the cluster ran
    on. The machine goes with nothing kept.
    */
    #[test]
    fn the_earlier_openbots_own_unnamed_volumes_go_at_remove() {
        let scratch = Scratch::new("own-at-stop");
        let root = scratch.0.join("OpenBot");
        let mut engine = earlier_openbot(&root);
        let (left, said) = stop_then_remove(&mut engine, &root);
        println!("left {left:?}; said {said:?}");
        assert_eq!(left, Vec::<String>::new());
        assert_eq!(said, None);
    }

    /**
    A named volume of the person's own that only the earlier OpenBot's database container mounts:
    nothing on it says it is OpenBot's, so Remove keeps it and names it, and the machine stays for
    it. The database's own named volume goes.
    */
    #[test]
    fn a_named_volume_that_isnt_openbots_stays_at_remove_and_is_named() {
        let scratch = Scratch::new("own-and-a-persons");
        let root = scratch.0.join("OpenBot");
        std::fs::create_dir_all(&root).unwrap();
        let mut engine = Engine {
            volumes: vec![("openbot-desktop_db".into(), 3), ("photos".into(), 12)],
            containers: vec![(
                DB.into(),
                "openbot-desktop".into(),
                vec!["openbot-desktop_db".into(), "photos".into()],
            )],
            ..Engine::default()
        };
        note_own_at_stop(&mut engine, &root, "openbot-desktop", Ok(None));
        note_removal(&root, "openbot-desktop");
        engine.compose_down("openbot-desktop");
        let said = remove_own_at_stop(&mut engine, &root);
        println!("left {:?}; said {said:?}", engine.volumes);
        assert_eq!(engine.volumes, vec![("photos".to_owned(), 12)]);
        assert!(said.iter().any(|line| line.contains("photos")), "{said:?}");
        let machine = storage_kept_said(&root, &["photos".to_owned()], MACHINE_SAID).unwrap();
        assert!(
            machine.contains("isn't the earlier OpenBot's: photos"),
            "{machine}"
        );
    }

    /// Beside the earlier OpenBot's, another app's volumes: one its container mounts, one no
    /// container mounts any more, and one named. Only the earlier OpenBot's go, and the machine
    /// stays for the others, each named.
    #[test]
    fn another_apps_volumes_beside_it_stay_and_keep_the_machine() {
        let scratch = Scratch::new("own-and-theirs");
        let root = scratch.0.join("OpenBot");
        let mut engine = earlier_openbot(&root);
        engine
            .volumes
            .extend([(hex(3), 2), (hex(4), 0), ("theirs_data".to_owned(), 1)]);
        engine.containers.push((
            "theirs-app-1".into(),
            "theirs".into(),
            vec![hex(3), "theirs_data".into()],
        ));
        let (left, said) = stop_then_remove(&mut engine, &root);
        println!("left {left:?}; said {said:?}");
        assert_eq!(left, vec![hex(3), hex(4), "theirs_data".to_owned()]);
        let said = said.expect("the machine went with another app's storage in it");
        assert!(said.contains("isn't the earlier OpenBot's"), "{said}");
        for name in &left {
            assert!(said.contains(name.as_str()), "{name} isn't named: {said}");
        }
    }

    /// A volume the earlier OpenBot's database and another app's container both mount at the move's
    /// stop is never counted as the earlier OpenBot's: it stays, even once that container is gone
    /// too, and keeps the machine.
    #[test]
    fn a_volume_another_container_mounts_too_is_never_the_earlier_openbots() {
        let scratch = Scratch::new("own-shared");
        let root = scratch.0.join("OpenBot");
        let mut engine = earlier_openbot(&root);
        engine.volumes.push(("shared_data".to_owned(), 3));
        engine.containers[0].2.push("shared_data".into());
        engine.containers.push((
            "theirs-app-1".into(),
            "theirs".into(),
            vec!["shared_data".into()],
        ));
        note_own_at_stop(
            &mut engine,
            &root,
            "openbot-desktop",
            Ok(Some(NODE.to_owned())),
        );
        engine.compose_down("openbot-desktop");
        engine.compose_down("theirs");
        engine.containers.retain(|(id, _, _)| id != NODE);
        remove_own_at_stop(&mut engine, &root);
        let left: Vec<String> = engine
            .volumes
            .iter()
            .map(|(name, _)| name.clone())
            .collect();
        let said = storage_kept_said(&root, &left, MACHINE_SAID);
        println!("left {left:?}; said {said:?}");
        assert_eq!(left, vec!["shared_data".to_owned()]);
        assert!(said.is_some_and(|said| said.contains("isn't the earlier OpenBot's: shared_data.")));
    }

    /// At the move's stop, what its containers mount can't be read: nothing goes on record, so
    /// Remove removes none of the volumes, and the machine stays with every one of them named.
    #[test]
    fn an_unreadable_look_at_the_stop_keeps_every_volume_and_says_so() {
        let scratch = Scratch::new("own-unreadable");
        let root = scratch.0.join("OpenBot");
        let mut engine = earlier_openbot(&root);
        engine.mounts_unreadable = true;
        note_own_at_stop(
            &mut engine,
            &root,
            "openbot-desktop",
            Ok(Some(NODE.to_owned())),
        );
        engine.mounts_unreadable = false;
        engine.compose_down("openbot-desktop");
        engine.containers.retain(|(id, _, _)| id != NODE);
        remove_own_at_stop(&mut engine, &root);
        let left: Vec<String> = engine
            .volumes
            .iter()
            .map(|(name, _)| name.clone())
            .collect();
        let said = storage_kept_said(&root, &left, MACHINE_SAID);
        println!("left {left:?}; said {said:?}");
        assert_eq!(left, vec![hex(1), hex(2)]);
        assert!(said.is_some_and(|said| said.contains("no record")));
    }

    /// A move whose stop put nothing on record, as one before this version: Remove removes none of
    /// the volumes, and the machine stays with every one of them named.
    #[test]
    fn a_move_with_no_record_keeps_every_volume_and_says_so() {
        let scratch = Scratch::new("own-no-record");
        let root = scratch.0.join("OpenBot");
        let mut engine = earlier_openbot(&root);
        engine.compose_down("openbot-desktop");
        engine.containers.retain(|(id, _, _)| id != NODE);
        remove_own_at_stop(&mut engine, &root);
        let left: Vec<String> = engine
            .volumes
            .iter()
            .map(|(name, _)| name.clone())
            .collect();
        let said = storage_kept_said(&root, &left, MACHINE_SAID);
        println!("left {left:?}; said {said:?}");
        assert_eq!(left, vec![hex(1), hex(2)]);
        let said = said.expect("the machine went with no record of whose storage is in it");
        assert!(said.contains("no record") && said.contains(&hex(1)) && said.contains(&hex(2)));
    }

    /// The earlier OpenBot's own unnamed volumes at the move's stop: `held` by its database, and
    /// by its cluster's server, each with what it holds and where it is mounted. Stopped and
    /// removed as the app does, with `note_anonymous` and `remove_anonymous` before its own volumes
    /// go, as Remove runs them. What is still there, Remove's lines, and the record's lines.
    fn remove_held(
        held: &[(&str, String, usize, &str)],
    ) -> (Vec<String>, Vec<String>, Vec<String>) {
        let scratch = Scratch::new(&format!("own-held-{}", &held[0].1[56..]));
        let root = scratch.0.join("OpenBot");
        std::fs::create_dir_all(&root).unwrap();
        let mut engine = Engine::default();
        for (container, volume, entries, at) in held {
            engine.volumes.push((volume.clone(), *entries));
            let project = if *container == NODE {
                String::new()
            } else {
                "openbot-desktop".to_owned()
            };
            match engine
                .containers
                .iter_mut()
                .find(|(id, _, _)| id == container)
            {
                Some((_, _, mounts)) => mounts.push(volume.clone()),
                None => {
                    engine
                        .containers
                        .push((container.to_string(), project, vec![volume.clone()]))
                }
            }
            engine
                .at
                .push((container.to_string(), volume.clone(), at.to_string()));
        }
        note_own_at_stop(
            &mut engine,
            &root,
            "openbot-desktop",
            Ok(Some(NODE.to_owned())),
        );
        note_anonymous(&mut engine, &root, "openbot-desktop");
        engine.compose_down("openbot-desktop");
        engine.containers.retain(|(id, _, _)| id != NODE);
        remove_anonymous(&mut engine, &root);
        let said = remove_own_at_stop(&mut engine, &root);
        let left: Vec<String> = engine
            .volumes
            .iter()
            .map(|(name, _)| name.clone())
            .collect();
        let mut lines = recorded(&root).said();
        // Why OpenBot's own machine stays, last.
        lines.extend(storage_kept_said(&root, &left, MACHINE_SAID));
        println!("left {left:?}; said {said:?}; on record, then the machine {lines:?}");
        (left, said, lines)
    }

    /// The cluster server's unnamed volumes where its image keeps what the cluster runs on go at
    /// Remove, whatever they hold, and nothing is said of them. Whether they may go at all is
    /// asked before the removal starts (`desktop_move::history_said`).
    #[test]
    fn an_own_volume_at_a_place_holding_only_what_the_cluster_ran_on_goes_with_its_files() {
        let held: Vec<_> = RUNTIME_ONLY
            .iter()
            .enumerate()
            .map(|(n, at)| (NODE, hex(10 + n as u8), 30, *at))
            .collect();
        let (left, said, lines) = remove_held(&held);
        assert_eq!(left, Vec::<String>::new());
        assert_eq!(said, Vec::<String>::new());
        assert_eq!(lines, Vec::<String>::new());
    }

    /**
    An unnamed volume of the earlier OpenBot's own that holds files anywhere else stays at Remove,
    and is named, and so is one of its cluster server's at a place its image doesn't keep. Before,
    `remove_anonymous` kept the database's as holding files, and then it was removed anyway, while
    its line still named it.
    */
    #[test]
    fn an_own_volume_with_files_anywhere_else_stays_and_is_named() {
        let (left, said, lines) = remove_held(&[
            (DB, hex(20), 12, "/data"),
            (NODE, hex(21), 5, "/var/lib/rancher"),
        ]);
        assert_eq!(left, vec![hex(20), hex(21)]);
        for name in [hex(20), hex(21)] {
            assert!(
                said.iter().any(|line| line.contains(&name)),
                "{name} isn't named: {said:?}"
            );
        }
        // What the record names, and why the machine stays, is what is still there.
        assert!(
            lines.last().is_some_and(|line| line.contains(&hex(20))
                && line.contains(&hex(21))
                && line.starts_with(KEPT)),
            "{lines:?}"
        );
        for line in &lines {
            assert!(
                left.iter().any(|name| line.contains(name.as_str())),
                "{line} names what is gone"
            );
        }
    }

    /// An empty unnamed volume of the earlier OpenBot's own goes at Remove, wherever it is
    /// mounted, and nothing is said of it.
    #[test]
    fn an_empty_own_volume_goes_wherever_it_is_mounted() {
        let (left, said, lines) = remove_held(&[
            (DB, hex(30), 0, "/data"),
            (NODE, hex(31), 0, "/var/lib/rancher"),
        ]);
        assert_eq!(left, Vec::<String>::new());
        assert_eq!(said, Vec::<String>::new());
        assert_eq!(lines, Vec::<String>::new());
    }

    /**
    A volume on the list from an earlier stop that another app's container mounts by a later stop
    comes off the list, with where it was mounted: once that container is gone too, Remove leaves
    it. The earlier OpenBot's other volume stays on the list, and goes.
    */
    #[test]
    fn a_volume_another_container_mounts_by_a_later_stop_comes_off_the_list() {
        let scratch = Scratch::new("own-later-shared");
        let root = scratch.0.join("OpenBot");
        let mut engine = earlier_openbot(&root);
        note_own_at_stop(
            &mut engine,
            &root,
            "openbot-desktop",
            Ok(Some(NODE.to_owned())),
        );
        let first = recorded(&root).own_at_stop;
        engine
            .containers
            .push(("theirs-app-1".into(), "theirs".into(), vec![hex(1)]));
        note_own_at_stop(
            &mut engine,
            &root,
            "openbot-desktop",
            Ok(Some(NODE.to_owned())),
        );
        let record = recorded(&root);
        engine.compose_down("openbot-desktop");
        engine.compose_down("theirs");
        engine.containers.retain(|(id, _, _)| id != NODE);
        remove_own_at_stop(&mut engine, &root);
        let left: Vec<String> = engine
            .volumes
            .iter()
            .map(|(name, _)| name.clone())
            .collect();
        println!(
            "first {first:?}; after the later stop {:?}, mounts {:?}; left {left:?}",
            record.own_at_stop, record.own_mounts
        );
        assert_eq!(first, Some(vec![hex(1), hex(2)]));
        assert_eq!(record.own_at_stop, Some(vec![hex(2)]));
        assert!(record.own_mounts.iter().all(|mount| mount.volume != hex(1)));
        assert_eq!(left, vec![hex(1)]);
    }

    /// The Docker context the real engine's test runs on. Without it, that test refuses to run.
    const REAL_DOCKER_CONTEXT: &str = "OPENBOT_TEST_STORAGE_DOCKER_CONTEXT";

    /// The image the real engine's test makes its containers of, pulled when the engine lacks it.
    const REAL_IMAGE: &str = "OPENBOT_TEST_STORAGE_IMAGE";

    /// What the real engine's test made, by exact name, removed when it ends, whatever happened.
    struct Made {
        engine: crate::engine::Address,
        containers: Vec<String>,
        volumes: Vec<String>,
        image: Option<String>,
    }

    impl Made {
        fn run(&self, args: &[&str]) -> Result<String, String> {
            let output = self
                .engine
                .command()
                .args(args)
                .stdin(std::process::Stdio::null())
                .output()
                .map_err(|error| error.to_string())?;
            if output.status.success() {
                Ok(String::from_utf8_lossy(&output.stdout).trim().to_owned())
            } else {
                Err(String::from_utf8_lossy(&output.stderr).trim().to_owned())
            }
        }

        /// The unnamed volume the container `name` mounts at `at`.
        fn volume_at(&self, name: &str, at: &str) -> String {
            let format = format!(
                "{{{{range .Mounts}}}}{{{{if eq .Destination \"{at}\"}}}}{{{{.Name}}}}{{{{end}}}}{{{{end}}}}"
            );
            self.run(&["container", "inspect", "--format", &format, name])
                .unwrap()
        }

        fn has_volume(&self, name: &str) -> bool {
            self.run(&["volume", "inspect", name]).is_ok()
        }
    }

    impl Drop for Made {
        fn drop(&mut self) {
            for name in &self.containers {
                let _ = self.run(&["rm", "--force", name]);
            }
            for name in &self.volumes {
                let _ = self.run(&["volume", "rm", name]);
            }
            if let Some(image) = &self.image {
                let _ = self.run(&["image", "rm", image]);
            }
        }
    }

    /**
    On a real Docker engine, named by its context in `OPENBOT_TEST_STORAGE_DOCKER_CONTEXT`: never in
    the normal suite or CI. It makes, under a prefix of its own: the earlier OpenBot's database
    container, of its Compose project, with an unnamed volume holding a file, an empty one, and a
    volume another app mounts too; its local Platform cluster's server, with an unnamed volume
    holding a file where k3s keeps its state; and another app's container, of its own project, with
    a named and an unnamed volume and that shared one. The move's stop notes what is the earlier
    OpenBot's, the stop removes its containers, and Remove removes its own volumes: the empty one
    and the server's go; the one holding a file stays and is named; everything of the other app's
    stays, the shared one with it, and the engine is kept and says why. Only what it made is
    removed after, by exact name.
    */
    #[test]
    #[ignore = "runs on a real Docker engine: set OPENBOT_TEST_STORAGE_DOCKER_CONTEXT and run it by name"]
    fn on_a_real_docker_engine_only_the_earlier_openbots_own_storage_goes() {
        let context = std::env::var(REAL_DOCKER_CONTEXT)
            .ok()
            .filter(|context| !context.is_empty())
            .unwrap_or_else(|| {
                panic!("set {REAL_DOCKER_CONTEXT} to the Docker context this test may make and remove containers and volumes in")
            });
        std::env::set_var("DOCKER_CONTEXT", &context);
        let engine = crate::engine::Address::new(crate::engine::Engine::Docker, None)
            .pin()
            .expect("the Docker context doesn't answer");
        let image = std::env::var(REAL_IMAGE).unwrap_or_else(|_| "busybox:1.36".to_owned());
        let prefix = format!(
            "obstorage{}",
            &uuid::Uuid::new_v4().simple().to_string()[..8]
        );
        let project = format!("{prefix}-openbot");
        let theirs = format!("{prefix}-theirs");
        let db = format!("{project}-db-1");
        let node = format!("k3d-{prefix}-server-0");
        let app = format!("{theirs}-app-1");
        let shared = format!("{prefix}-shared");
        let their_data = format!("{prefix}-theirs-data");
        let mut made = Made {
            engine,
            containers: Vec::new(),
            volumes: Vec::new(),
            image: None,
        };
        if made.run(&["image", "inspect", &image]).is_err() {
            made.run(&["pull", &image]).unwrap();
            made.image = Some(image.clone());
        }
        for volume in [&shared, &their_data] {
            made.run(&["volume", "create", volume]).unwrap();
            made.volumes.push(volume.clone());
        }
        let project_label = |of: &str| format!("com.docker.compose.project={of}");
        let shared_mount = format!("{shared}:/shared");
        let their_mount = format!("{their_data}:/named");
        let ours_label = project_label(&project);
        let theirs_label = project_label(&theirs);
        // Each runs once, with no network, and leaves its files in its volumes: the database a file
        // in `/data` and nothing in `/scratch`, the cluster's server a file where k3s keeps its
        // state.
        let runs: [(&String, Vec<&str>, &str); 3] = [
            (
                &db,
                vec![
                    "--label",
                    &ours_label,
                    "-v",
                    "/data",
                    "-v",
                    "/scratch",
                    "-v",
                    &shared_mount,
                ],
                "echo kept > /data/file",
            ),
            (
                &node,
                vec!["-v", "/var/lib/rancher/k3s"],
                "echo state > /var/lib/rancher/k3s/file",
            ),
            (
                &app,
                vec![
                    "--label",
                    &theirs_label,
                    "-v",
                    &their_mount,
                    "-v",
                    "/anon",
                    "-v",
                    &shared_mount,
                ],
                "true",
            ),
        ];
        for (name, options, script) in runs {
            let mut args = vec!["run", "--name", name.as_str(), "--network", "none"];
            args.extend(options);
            args.extend([image.as_str(), "sh", "-c", script]);
            made.containers.push(name.clone());
            made.run(&args).unwrap();
        }
        let with_files = made.volume_at(&db, "/data");
        let gone = [
            made.volume_at(&db, "/scratch"),
            made.volume_at(&node, "/var/lib/rancher/k3s"),
        ];
        let their_anonymous = made.volume_at(&app, "/anon");
        made.volumes.push(with_files.clone());
        made.volumes.extend(gone.iter().cloned());
        made.volumes.push(their_anonymous.clone());

        let scratch = Scratch::new(&prefix);
        let root = scratch.0.join("OpenBot");
        std::fs::create_dir_all(&root).unwrap();
        // The image the app reads a volume with, as OpenBot reads one with an image of its own.
        record_images(&root, std::slice::from_ref(&image), &[]);
        let mut volumes = OnEngine {
            engine: &made.engine,
            root: &root,
        };
        note_own_at_stop(&mut volumes, &root, &project, Ok(Some(node.clone())));
        let noted = recorded(&root).own_at_stop;
        // The stop removes the earlier OpenBot's containers, and keeps every volume.
        made.run(&["rm", &db, &node]).unwrap();
        let mut volumes = OnEngine {
            engine: &made.engine,
            root: &root,
        };
        let lines = remove_own_at_stop(&mut volumes, &root);
        let listed: Vec<String> = made
            .volumes
            .iter()
            .filter(|name| made.has_volume(name))
            .cloned()
            .collect();
        let said = storage_kept_said(&root, &listed, "the engine");
        println!("noted {noted:?}; still there {listed:?}; Remove said {lines:?}; said {said:?}");

        let mut noted = noted.expect("nothing was noted at the stop");
        noted.sort();
        let mut expected = gone.to_vec();
        expected.push(with_files.clone());
        expected.sort();
        assert_eq!(noted, expected, "noted as the earlier OpenBot's");
        for name in &gone {
            assert!(
                !made.has_volume(name),
                "the earlier OpenBot's {name} stayed"
            );
        }
        assert!(
            made.has_volume(&with_files),
            "{with_files} went with its file"
        );
        assert!(
            lines.iter().any(|line| line.contains(&with_files)),
            "{with_files} isn't named: {lines:?}"
        );
        for name in [&shared, &their_data, &their_anonymous] {
            assert!(made.has_volume(name), "{name} went");
        }
        let said = said.expect("the engine went with the other app's storage in it");
        assert!(said.contains("isn't the earlier OpenBot's"), "{said}");
        for name in [&shared, &their_data, &their_anonymous, &with_files] {
            assert!(said.contains(name.as_str()), "{name} isn't named: {said}");
        }
    }
}
