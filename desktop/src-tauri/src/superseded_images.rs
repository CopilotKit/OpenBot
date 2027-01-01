/*!
Removing the images of a release that an update replaced.

THE PROBLEM. An update pulls the new release's images and starts it, and the release before it
stays on the engine's disk for good: a container engine never removes an image by itself. After one
update a Mac under Podman and a Windows computer each kept the previous server (1.62 GB) and
computer (1.45 GB) images beside the new 2.29 GB one.

WHICH IMAGES. Only what this app pulled for the release the update replaced: the images that
release's finished install recorded (`preparation::installed_images`) that are its own, either
published in its image list (`container-images.json`) or named by its Compose file by digest
(`pinned`). A digest names one exact image, pulled for that release and named by nobody else by
that name: since OpenBot #3622 the database, the Compose stand-ins and Intelligence's object store
are pinned so, and each release that moves one would otherwise leave the last one behind, 400 MB
and more for the database each time. So never an image the release only named by a tag anybody may
use (an earlier release's `pgvector/pgvector:pg17`, say), never the back end's, which its own tool
pulls and keeps, and never an image of somebody else's. Of those, never one the installed release
runs: whatever its own install pulled or its image list names stays, whichever release pulled it
first. Nothing is found by asking the engine what looks unused, and nothing is pruned.

WHEN. The list is written (`record`) once an update's new release has started and answered, at the
moment the previous version's files are no longer kept (`upgrade::run`). Until then every image a
failed update goes back to is still wanted, and nothing here has run. The images are removed
(`remove`) after that start, and after every later start while any are left.

HOW. `image rm`, one reference at a time, never forced. An engine refuses to remove an image a
container was made from, running or stopped, of this installation or of anything else on the
computer, and such an image stays. So does one the engine could not be asked about. A reference
that removes one name of an image with others leaves the image to them. What stays is tried again
after the next start, from the list in `FILE`, which is beside the installation and so outlives the
app. Nothing is said to the person either way: it is in the log.
*/

use std::collections::BTreeSet;
use std::path::Path;
use std::sync::Mutex;

use serde::{Deserialize, Serialize};

use crate::engine::Address;
use crate::quiet::said as command_said;
use crate::{deployment, preparation};

/// The images earlier releases of this installation pulled that are still to be removed. Not one
/// of `upgrade::KEPT`: it belongs to the installation, not to a release, and stays where it is
/// through every update.
pub const FILE: &str = ".openbot-superseded-images.json";

#[derive(Default, Serialize, Deserialize)]
struct Superseded {
    images: Vec<String>,
}

/// Held while the list is read and written again, so an update that adds to it and a removal that
/// takes from it never write over each other.
static LIST: Mutex<()> = Mutex::new(());

/// One removal at a time: a Start that follows another closely leaves the first to finish.
static REMOVING: Mutex<()> = Mutex::new(());

fn listed(root: &Path) -> BTreeSet<String> {
    std::fs::read(root.join(FILE))
        .ok()
        .and_then(|bytes| serde_json::from_slice::<Superseded>(&bytes).ok())
        .map(|list| list.images.into_iter().collect())
        .unwrap_or_default()
}

/// Write the list, or take the file away once nothing is left on it.
fn write(root: &Path, images: &BTreeSet<String>) -> Result<(), String> {
    if images.is_empty() {
        return match std::fs::remove_file(root.join(FILE)) {
            Ok(()) => Ok(()),
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(()),
            Err(error) => Err(error.to_string()),
        };
    }
    preparation::write_checkpoint(
        root,
        FILE,
        &Superseded {
            images: images.iter().cloned().collect(),
        },
    )
}

/// Every image the release laid out in `release` publishes, by the reference its image list pins.
/// None when the list cannot be read.
fn published(release: &Path) -> Option<BTreeSet<String>> {
    let text = std::fs::read_to_string(deployment::images_path(release)).ok()?;
    let list: deployment::Images = serde_json::from_str(&text).ok()?;
    Some(
        list.images
            .into_values()
            .map(|image| image.reference)
            .collect(),
    )
}

/// Named by digest (`name@sha256:<hex>`, a tag beside it or not): one exact image, which this app
/// pulled by that name and nobody names by it with a tag that could move.
fn pinned(image: &str) -> bool {
    image.split_once("@sha256:").is_some_and(|(name, hex)| {
        !name.is_empty() && hex.len() == 64 && hex.bytes().all(|b| b.is_ascii_hexdigit())
    })
}

/// Of the images a release's install pulled, the ones that are this installation's own to remove
/// once a later release runs without them: published in its image list, or pinned by digest.
fn own_of(pulled: Vec<String>, published: &BTreeSet<String>) -> impl Iterator<Item = String> + '_ {
    pulled
        .into_iter()
        .filter(move |image| published.contains(image) || pinned(image))
}

/**
Note the images the release set aside in `previous` leaves behind, now that the update of `root`
from it has started and answered: its own images (`own_of`) that its install pulled. Added to whatever
earlier updates left on the list, so an installation several releases on still removes them all.

Called before `previous` is cleared. A release whose records cannot be read adds nothing, and a
list that cannot be written is said in the log: neither fails an update that has already worked.
*/
pub fn record(root: &Path, previous: &Path) {
    let (Some(pulled), Some(published)) =
        (preparation::installed_images(previous), published(previous))
    else {
        log::info!(
            "[update] the previous release left no record of the images it pulled; none will be removed"
        );
        return;
    };
    let superseded: Vec<String> = own_of(pulled, &published).collect();
    if superseded.is_empty() {
        return;
    }
    let _held = LIST.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
    let mut images = listed(root);
    images.extend(superseded);
    if let Err(error) = write(root, &images) {
        log::warn!("[update] could not note the previous release's images for removal: {error}");
    }
}

/// What the release installed in `root` runs: the images its install pulled, and every image its
/// list publishes, which a Bot picked later is pulled from. None when either cannot be read.
fn needed(root: &Path) -> Option<BTreeSet<String>> {
    let mut needed = published(root)?;
    needed.extend(preparation::installed_images(root)?);
    Some(needed)
}

/**
Every image OpenBot pulled for the installation at `root` that is its own: what its finished install
recorded that its image list publishes or its Compose file pins by digest (`own_of`, the rule
`record` keeps for an earlier release), and what earlier releases left on the list. Never an image
the release only named by a tag anybody may use, never the back end's, never somebody else's.
*/
pub fn own(root: &Path) -> BTreeSet<String> {
    let mut images = listed(root);
    images.extend(ready_ahead(root));
    if let (Some(pulled), Some(published)) = (preparation::installed_images(root), published(root))
    {
        images.extend(own_of(pulled, &published));
    }
    images
}

/**
Remove every one of OpenBot's own images of the installation at `root` (`own`) from `engine`, when
the installation itself is going: the move to OpenBot Cloud and the uninstaller's "Delete the
application data". `image rm`, one reference at a time, never forced, after the containers are gone:
an image a container still uses, of anything on the computer, is refused and stays. An image the
engine no longer has counts as removed. The error names what stayed.
*/
pub fn remove_own(engine: &Address, root: &Path) -> Result<(), String> {
    let mut images = own(root);
    images.extend(crate::regular_leftovers::recorded(root).images);
    // Named by files in the installation folder: only the ones OpenBot downloads go.
    images.retain(|image| crate::regular_leftovers::openbots_image(image));
    let mut on_engine = OnEngine { engine, root };
    let left = remove_own_from(&mut on_engine, &images);
    crate::regular_leftovers::record_images(root, &left.stayed, &left.in_use);
    crate::regular_leftovers::record_images_named(root, &left.named);
    let downloaded = unrecorded_from(&mut on_engine, &images);
    crate::regular_leftovers::record_downloaded(
        root,
        engine,
        &downloaded,
        crate::regular_leftovers::DOWNLOADED_FILE
            .get()
            .map(std::path::PathBuf::as_path),
    );
    if left.stayed.is_empty() {
        Ok(())
    } else {
        Err(left.stayed.join(", "))
    }
}

/// What the engine does with images, so the removal can be tested against an engine that behaves
/// as Podman's does.
pub trait Images {
    /// `image rm`, never forced.
    fn remove(&mut self, reference: &str) -> Result<(), String>;
    /// Whether the engine has an image by `reference`, a name or a digest.
    fn present(&mut self, reference: &str) -> Result<bool, String>;
    /// Whether a container, running or stopped, of anything on the computer was made from it.
    fn in_use(&mut self, reference: &str) -> Result<bool, String>;
    /// Every `repository:tag` name the engine lists.
    fn names(&mut self) -> Result<Vec<String>, String>;
    /// The size in bytes of the image by `reference`.
    fn size(&mut self, reference: &str) -> Result<u64, String>;
    /// Every `repository:tag` name the image by `reference` holds.
    fn names_for(&mut self, reference: &str) -> Result<Vec<String>, String>;
}

/**
What stays of an update an earlier OpenBot got ready that no record names, with each one's size when
the engine says it: images in the very form OpenBot's pull names them (`repository:sha256-<hex>`,
`image_mirror::local_name`) of a repository one of `own` comes from, under no name `own` gives.
Regular 1.4.2 and before pulled the next release's images as soon as the update feed named it
(`update_ready::get_ready`) and wrote no record of which, so none of them can be told from an image
of the same kind somebody keeps on purpose. They are never removed on their own: the window names
each (`regular_leftovers::record_downloaded`) with a Remove it button, and only the person's press
removes one, by that exact name, never forced (`regular_leftovers::remove_downloaded`). Nothing when
the engine can't list its images: the log says so.
*/
pub fn unrecorded_from(
    images: &mut dyn Images,
    own: &BTreeSet<String>,
) -> Vec<(String, Option<u64>)> {
    let repositories: BTreeSet<&str> = own
        .iter()
        .filter(|image| pinned(image))
        .filter_map(|image| image.split_once('@').map(|(name, _)| name))
        .filter(|name| !name.rsplit('/').next().unwrap_or_default().contains(':'))
        .collect();
    let known = names_of(own);
    let listed = match images.names() {
        Ok(listed) => listed,
        Err(error) => {
            log::warn!("[uninstall] the engine's images can't be listed: {error}");
            return Vec::new();
        }
    };
    let mut found: Vec<(String, Option<u64>)> = Vec::new();
    for name in listed {
        let Some((repository, hex)) = name.rsplit_once(":sha256-") else {
            continue;
        };
        let digest_form = hex.len() == 64 && hex.bytes().all(|b| b.is_ascii_hexdigit());
        if !digest_form
            || !repositories.contains(repository)
            || known.contains(&name)
            || found.iter().any(|(seen, _)| seen == &name)
        {
            continue;
        }
        let size = images.size(&name).ok();
        log::info!("[uninstall] {name} stays: no record names it as OpenBot's own");
        found.push((name, size));
    }
    found
}

/// What a removal of OpenBot's own images came to: what stayed for a later try, and what stayed
/// because another container uses it.
#[derive(Debug, Default, PartialEq, Eq)]
pub struct Removed {
    pub stayed: Vec<String>,
    pub in_use: Vec<String>,
    /// Kept because it still holds a name OpenBot didn't give it, which removing it by its digest
    /// would take too: the digest, and that name.
    pub named: Vec<(String, String)>,
}

/// The images getting a newer release ready ahead of its update (`update_ready::get_ready`) pulls
/// for this installation, noted before they are pulled. Read by `own`, so removing the installation
/// removes them too, though no install of it ever ran them.
pub const READY_AHEAD: &str = ".openbot-ready-ahead-images.json";

/**
Note, before `update_ready::get_ready` pulls them for the installation at `root`, the images of the
newer release (`images`, the exact pinned references of its list) that `engine` hasn't got yet:
only what this installation is about to pull is ever on record, never an image someone already
keeps there. A list that can't be written is said in the log.
*/
pub fn note_ready_ahead(root: &Path, engine: &Address, images: &[String]) {
    let pulling: Vec<String> = images
        .iter()
        .filter(|image| pinned(image))
        .filter(|image| matches!(preparation::image_present(engine, image), Ok(false)))
        .cloned()
        .collect();
    if let Err(error) = add_ready_ahead(root, &pulling) {
        log::warn!("[update ready] could not note the images it downloads: {error}");
    }
}

fn ready_ahead(root: &Path) -> BTreeSet<String> {
    std::fs::read(root.join(READY_AHEAD))
        .ok()
        .and_then(|bytes| serde_json::from_slice::<Superseded>(&bytes).ok())
        .map(|list| list.images.into_iter().collect())
        .unwrap_or_default()
}

fn add_ready_ahead(root: &Path, images: &[String]) -> Result<(), String> {
    if images.is_empty() {
        return Ok(());
    }
    let _held = LIST.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
    let mut noted = ready_ahead(root);
    noted.extend(images.iter().cloned());
    preparation::write_checkpoint(
        root,
        READY_AHEAD,
        &Superseded {
            images: noted.into_iter().collect(),
        },
    )
}

/**
The exact names the engine may hold OpenBot's own images `own` by: for each image named by digest,
the name OpenBot's pull gives it (`image_mirror::local_name`, `name:sha256-<hex>`), which is what
Podman lists and the only name it untags (an image with two names, as the object store and its init
share one digest, refuses removal by digest with "tag not known"), then the reference itself. Only
names made from what this installation recorded: never an image of the same repository found on the
engine, which someone may keep there on purpose. Names first, digests after, so the last name
removes the image itself.
*/
fn names_of(own: &BTreeSet<String>) -> Vec<String> {
    let mut names: Vec<String> = Vec::new();
    for image in own {
        if pinned(image) {
            names.push(crate::image_mirror::local_name(image));
        }
    }
    for image in own {
        if !names.contains(image) {
            names.push(image.clone());
        }
    }
    names
}

/**
OpenBot's own images `own` removed from the engine by every exact name it holds them by
(`names_of`), one name at a time and never forced. One a container of anything on the computer was
made from stays, and is no failure (`Removed::in_use`). One the engine refused stays for a later try
(`Removed::stayed`) only while the engine still has it once every name was tried. A digest goes
only while the image holds no name OpenBot didn't give it: otherwise removing it by its digest takes
that name too, someone's own tag, and it stays, named (`Removed::named`). The engine's own words go
to the log only.
*/
pub fn remove_own_from(images: &mut dyn Images, own: &BTreeSet<String>) -> Removed {
    let mut removed = Removed::default();
    let mut refused = Vec::new();
    let ours = names_of(own);
    for name in ours.clone() {
        match images.present(&name) {
            Ok(false) => continue,
            Ok(true) => {}
            Err(error) => {
                log::warn!("[uninstall] whether the engine has {name} can't be told: {error}");
                refused.push(name);
                continue;
            }
        }
        let used = match images.in_use(&name) {
            Ok(used) => used,
            Err(error) => {
                log::warn!("[uninstall] whether a container uses {name} can't be told: {error}");
                refused.push(name);
                continue;
            }
        };
        if used {
            log::info!("[uninstall] {name} stays: a container uses it");
            // Said once, by the name the engine lists it by.
            if !removed
                .in_use
                .contains(&crate::image_mirror::local_name(&name))
            {
                removed.in_use.push(name);
            }
            continue;
        }
        if name.contains('@') {
            match images.names_for(&name) {
                Ok(names) => {
                    if let Some(theirs) = names.into_iter().find(|held| !ours.contains(held)) {
                        log::info!("[uninstall] {name} stays: it is also named {theirs}");
                        removed.named.push((name, theirs));
                        continue;
                    }
                }
                Err(error) => {
                    log::warn!("[uninstall] the names {name} holds can't be told: {error}");
                    refused.push(name);
                    continue;
                }
            }
        }
        match images.remove(&name) {
            Ok(()) => log::info!("[uninstall] removed {name}"),
            Err(error) => {
                log::info!("[uninstall] {name} not removed by that name: {error}");
                refused.push(name);
            }
        }
    }
    for name in refused {
        if !matches!(images.present(&name), Ok(false)) {
            log::warn!("[uninstall] {name} is still on the engine");
            removed.stayed.push(name);
        }
    }
    removed
}

/// `Images` on the engine OpenBot runs on, each command run in `root`.
pub struct OnEngine<'a> {
    pub engine: &'a Address,
    pub root: &'a Path,
}

impl OnEngine<'_> {
    fn run(&self, args: &[&str]) -> Result<String, String> {
        let output = self
            .engine
            .command()
            .current_dir(self.root)
            .args(args)
            .output()
            .map_err(|error| error.to_string())?;
        if output.status.success() {
            Ok(String::from_utf8_lossy(&output.stdout).into_owned())
        } else {
            Err(command_said(&output.stderr))
        }
    }
}

impl Images for OnEngine<'_> {
    fn remove(&mut self, reference: &str) -> Result<(), String> {
        self.run(&["image", "rm", reference]).map(|_| ())
    }

    fn present(&mut self, reference: &str) -> Result<bool, String> {
        preparation::image_present(self.engine, reference).map_err(|problem| problem.said)
    }

    fn in_use(&mut self, reference: &str) -> Result<bool, String> {
        let filter = format!("ancestor={reference}");
        self.run(&["ps", "--all", "--quiet", "--filter", &filter])
            .map(|listed| !listed.trim().is_empty())
    }

    fn names(&mut self) -> Result<Vec<String>, String> {
        self.run(&["image", "ls", "--format", "{{.Repository}}:{{.Tag}}"])
            .map(|listed| listed.lines().map(|line| line.trim().to_owned()).collect())
    }

    fn size(&mut self, reference: &str) -> Result<u64, String> {
        let said = self.run(&["image", "inspect", "--format", "{{.Size}}", reference])?;
        said.trim().parse().map_err(|error| format!("{error}"))
    }

    fn names_for(&mut self, reference: &str) -> Result<Vec<String>, String> {
        let said = self.run(&[
            "image",
            "inspect",
            "--format",
            "{{json .RepoTags}}",
            reference,
        ])?;
        let names: Option<Vec<String>> =
            serde_json::from_str(said.trim()).map_err(|error| format!("{error}"))?;
        Ok(names.unwrap_or_default())
    }
}

/**
Remove the images on `root`'s list from `engine`, now that the installed release has started and
answered, and say which went. See the module documentation for which images those are and how each
is removed.

An image the installed release runs comes off the list and stays on the engine. One the engine
removed, or no longer has, comes off the list. One it refused to remove, or could not be asked
about, stays on both for the next start. Never an error: this is tidying up after an update that
already worked.
*/
pub fn remove(engine: &Address, root: &Path) -> Vec<String> {
    let _removing = match REMOVING.try_lock() {
        Ok(removing) => removing,
        Err(std::sync::TryLockError::Poisoned(poisoned)) => poisoned.into_inner(),
        Err(std::sync::TryLockError::WouldBlock) => return Vec::new(),
    };
    let waiting = {
        let _held = LIST.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
        listed(root)
    };
    if waiting.is_empty() {
        return Vec::new();
    }
    let Some(needed) = needed(root) else {
        log::info!(
            "[update] this installation's own images could not be read, so no earlier release's image is removed yet"
        );
        return Vec::new();
    };
    let mut removed = Vec::new();
    let mut settled = Vec::new();
    for image in waiting {
        if needed.contains(&image) {
            settled.push(image);
            continue;
        }
        let output = engine
            .command()
            .current_dir(root)
            .args(["image", "rm", &image])
            .output();
        match output {
            Ok(output) if output.status.success() => {
                log::info!("[update] removed {image}, which an earlier release ran");
                removed.push(image.clone());
                settled.push(image);
            }
            // Refused, or never asked. An engine that answers and does not have the image has
            // nothing left to remove; anything else is tried again after the next start.
            failed => {
                let said = match &failed {
                    Ok(output) => command_said(&output.stderr),
                    Err(error) => error.to_string(),
                };
                if engine.responds()
                    && matches!(preparation::image_present(engine, &image), Ok(false))
                {
                    log::info!("[update] {image}, which an earlier release ran, is already gone");
                    settled.push(image);
                } else {
                    log::info!(
                        "[update] left {image}, which an earlier release ran, for the next start: {said}"
                    );
                }
            }
        }
    }
    let _held = LIST.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
    let mut images = listed(root);
    for image in &settled {
        images.remove(image);
    }
    if let Err(error) = write(root, &images) {
        log::warn!("[update] could not update the list of earlier releases' images: {error}");
    }
    removed
}

#[cfg(test)]
mod tests {
    use super::*;

    /// One image on the engine: its names (`repository:tag`), and the digests it was pulled by.
    struct Image {
        names: Vec<String>,
        digests: Vec<String>,
        /// Containers, of anything, made from it.
        containers: usize,
    }

    /**
    An engine that removes images as Podman's does (`libimage`): a reference is a name the image
    holds or a digest it was pulled by. Removing by a name takes that name off, and the image with
    it when it was the last. Removing by a digest an image that holds more than one name tries to
    take the digest off as a name, which no image holds: "tag not known". An image a container was
    made from is refused.
    */
    struct Podman(Vec<Image>);

    impl Podman {
        fn find(&self, reference: &str) -> Option<usize> {
            self.0.iter().position(|image| {
                image.names.iter().any(|name| name == reference)
                    || image.digests.iter().any(|digest| digest == reference)
            })
        }
    }

    impl Images for Podman {
        fn remove(&mut self, reference: &str) -> Result<(), String> {
            let at = self
                .find(reference)
                .ok_or_else(|| format!("{reference}: image not known"))?;
            let image = &mut self.0[at];
            if image.containers > 0 {
                return Err(format!("image used by {} container(s)", image.containers));
            }
            if image.names.iter().any(|name| name == reference) {
                image.names.retain(|name| name != reference);
            } else if image.names.len() > 1 {
                return Err(format!("{reference}: tag not known"));
            } else {
                image.names.clear();
            }
            if image.names.is_empty() {
                self.0.remove(at);
            }
            Ok(())
        }
        fn present(&mut self, reference: &str) -> Result<bool, String> {
            Ok(self.find(reference).is_some())
        }
        fn in_use(&mut self, reference: &str) -> Result<bool, String> {
            Ok(self
                .find(reference)
                .is_some_and(|at| self.0[at].containers > 0))
        }
        fn names(&mut self) -> Result<Vec<String>, String> {
            Ok(self
                .0
                .iter()
                .flat_map(|image| image.names.iter().cloned())
                .collect())
        }
        /// Every image the size of the one seen on the test Mac.
        fn size(&mut self, reference: &str) -> Result<u64, String> {
            self.find(reference)
                .map(|_| 3_051_234_567)
                .ok_or_else(|| format!("{reference}: image not known"))
        }
        fn names_for(&mut self, reference: &str) -> Result<Vec<String>, String> {
            self.find(reference)
                .map(|at| self.0[at].names.clone())
                .ok_or_else(|| format!("{reference}: image not known"))
        }
    }

    /**
    Podman: once OpenBot's own name for an image (`repository:sha256-…`) is off, a tag the person
    gave the same image can be the last name it holds, and removing it by its digest then takes
    that tag too. It stays, the person's tag with it, and the window names it.
    */
    #[test]
    fn an_image_the_person_also_tagged_stays_with_their_tag() {
        let root = std::env::temp_dir().join(format!(
            "openbot-superseded-their-tag-{}",
            std::process::id()
        ));
        let _ = std::fs::remove_dir_all(&root);
        std::fs::create_dir_all(&root).unwrap();
        let server = "ghcr.io/copilotkit/openbot";
        let (name, digest) = pulled(server, &"6".repeat(64));
        let theirs = format!("{server}:mine");
        let mut engine = Podman(vec![Image {
            names: vec![name.clone(), theirs.clone()],
            digests: vec![digest.clone()],
            containers: 0,
        }]);
        let own: BTreeSet<String> = [digest.clone()].into();

        let removed = remove_own_from(&mut engine, &own);

        let left: Vec<Vec<String>> = engine.0.iter().map(|image| image.names.clone()).collect();
        assert_eq!(left, vec![vec![theirs.clone()]], "the person's tag went");
        assert_eq!(removed.named, vec![(digest.clone(), theirs.clone())]);
        assert!(removed.stayed.is_empty());
        crate::regular_leftovers::record_images(&root, &removed.stayed, &removed.in_use);
        crate::regular_leftovers::record_images_named(&root, &removed.named);
        let said = crate::regular_leftovers::settle(&root, None, Vec::new());
        assert_eq!(
            said,
            vec![format!(
                "{} OpenBot's software {digest}, because it is also named {theirs} on this computer.",
                crate::regular_leftovers::KEPT
            )]
        );
        let _ = std::fs::remove_dir_all(&root);
    }

    fn pulled(repository: &str, hex: &str) -> (String, String) {
        (
            format!("{repository}:sha256-{hex}"),
            format!("{repository}@sha256:{hex}"),
        )
    }

    /**
    Seen on a test Mac (runtime 5, Dec 28): the move's removal of Regular left five images, and its
    record said "Couldn't remove all of OpenBot's software". The object store and its init are one
    image under two names, and Podman refused both by digest: "tag not known". The release Regular
    had got ready for an update not taken stayed too: it was on no list. Each goes now, by its
    exact names, the one got ready ahead because getting it ready noted it (`READY_AHEAD`). An image
    another container uses stays, is no failure, and the window names it. An image of the same
    repository this installation never noted stays, even under the very kind of name OpenBot's pull
    gives, with its digest to match: someone may keep that version there on purpose.
    */
    #[test]
    fn every_name_of_openbots_own_images_goes_and_an_image_in_use_stays() {
        let root = std::env::temp_dir().join(format!(
            "openbot-superseded-own-names-{}",
            std::process::id()
        ));
        let _ = std::fs::remove_dir_all(&root);
        std::fs::create_dir_all(&root).unwrap();
        let store = "ghcr.io/copilotkit/intelligence/local-object-storage";
        let init = "ghcr.io/copilotkit/intelligence/local-object-storage-init";
        let server = "ghcr.io/copilotkit/openbot";
        let shared = "1c2a56bcd21e6ef33b77ddefec998ba09b026c339af1c2827d312ee3df7b7280";
        let installed = "96db559bd737090d757967f02c9aace96aa7baab179103c42bb6d7e7985366df";
        let ahead = "3f4c180f1647eb96c06cbaec2231443c1d89a3bd488248bd5cc8994980092d64";
        let busy = "0000000000000000000000000000000000000000000000000000000000000001";
        let (store_name, store_digest) = pulled(store, shared);
        let (init_name, init_digest) = pulled(init, shared);
        let (server_name, server_digest) = pulled(server, installed);
        let (ahead_name, ahead_digest) = pulled(server, ahead);
        let (busy_name, busy_digest) = pulled(server, busy);
        let (kept_name, kept_digest) = pulled(server, &"4".repeat(64));
        let mut engine = Podman(vec![
            Image {
                names: vec![store_name.clone(), init_name.clone()],
                digests: vec![store_digest.clone(), init_digest.clone()],
                containers: 0,
            },
            Image {
                names: vec![server_name.clone()],
                digests: vec![server_digest.clone()],
                containers: 0,
            },
            Image {
                names: vec![ahead_name.clone()],
                digests: vec![ahead_digest.clone()],
                containers: 0,
            },
            Image {
                names: vec![busy_name.clone()],
                digests: vec![busy_digest.clone()],
                containers: 1,
            },
            Image {
                names: vec![format!("{server}:theirs")],
                digests: vec![format!("{server}@sha256:{}", "2".repeat(64))],
                containers: 0,
            },
            Image {
                names: vec![kept_name.clone()],
                digests: vec![kept_digest],
                containers: 0,
            },
        ]);
        add_ready_ahead(&root, &[ahead_digest]).unwrap();
        let mut own = own(&root);
        own.extend([store_digest, init_digest, server_digest, busy_digest]);

        let removed = remove_own_from(&mut engine, &own);

        assert_eq!(removed.stayed, Vec::<String>::new());
        assert_eq!(removed.in_use, vec![busy_name.clone()]);
        let left: Vec<Vec<String>> = engine.0.iter().map(|image| image.names.clone()).collect();
        assert_eq!(
            left,
            vec![
                vec![busy_name.clone()],
                vec![format!("{server}:theirs")],
                vec![kept_name]
            ]
        );
        crate::regular_leftovers::record_images(&root, &removed.stayed, &removed.in_use);
        let said = crate::regular_leftovers::settle(&root, None, Vec::new());
        assert!(
            said.iter().any(|line| line
                == &format!(
                    "{} OpenBot's software {busy_name}, because another container uses it.",
                    crate::regular_leftovers::KEPT
                )),
            "{said:?}"
        );
        let _ = std::fs::remove_dir_all(&root);
    }

    /**
    Seen on a test Mac (Dec 28): Regular 1.4.2 had got release 1.4.3's server ready for an update
    the person put off (Not now), 3.05 GB under `ghcr.io/copilotkit/openbot:sha256-3f4c…`, and
    kept no record of it: its updater keeps on disk only the version the offer was closed on
    (`app-update.json`), and how ready that version is only in memory. With nothing to prove it is
    OpenBot's own, it stays, and the window says so in a plain line with its size, once, never
    promised to a later start, with Remove it beside it. Pressing Remove it is the person's
    confirmation: exactly that image goes, by its name, never forced. While a container uses it, it
    stays and the line says why. Somebody's own tag of the same repository, and an image of a
    repository OpenBot never pulled, are neither removed nor named.
    */
    #[test]
    fn an_update_the_earlier_openbot_downloaded_without_a_record_goes_only_with_remove_it() {
        let root = std::env::temp_dir().join(format!(
            "openbot-superseded-unrecorded-{}",
            std::process::id()
        ));
        let _ = std::fs::remove_dir_all(&root);
        std::fs::create_dir_all(&root).unwrap();
        let server = "ghcr.io/copilotkit/openbot";
        let installed = "96db559bd737090d757967f02c9aace96aa7baab179103c42bb6d7e7985366df";
        let ahead = "3f4c180f1647eb96c06cbaec2231443c1d89a3bd488248bd5cc8994980092d64";
        let (server_name, server_digest) = pulled(server, installed);
        let (ahead_name, ahead_digest) = pulled(server, ahead);
        let (other_name, other_digest) = pulled("docker.io/library/busybox", &"5".repeat(64));
        let mut engine = Podman(vec![
            Image {
                names: vec![server_name],
                digests: vec![server_digest.clone()],
                containers: 0,
            },
            Image {
                names: vec![ahead_name.clone()],
                digests: vec![ahead_digest],
                containers: 0,
            },
            Image {
                names: vec![format!("{server}:theirs")],
                digests: vec![format!("{server}@sha256:{}", "2".repeat(64))],
                containers: 0,
            },
            Image {
                names: vec![other_name.clone()],
                digests: vec![other_digest],
                containers: 0,
            },
        ]);
        let own: BTreeSet<String> = [server_digest].into();

        let removed = remove_own_from(&mut engine, &own);
        let downloaded = unrecorded_from(&mut engine, &own);

        assert_eq!(removed, Removed::default());
        let before: Vec<Vec<String>> = engine.0.iter().map(|image| image.names.clone()).collect();
        assert_eq!(
            before,
            vec![
                vec![ahead_name.clone()],
                vec![format!("{server}:theirs")],
                vec![other_name.clone()]
            ]
        );
        let app = root.with_extension("app");
        let _ = std::fs::remove_dir_all(&app);
        let offer_file = app.join(crate::regular_leftovers::DOWNLOADED_FILE_NAME);
        let address = Address::new(crate::engine::Engine::Podman, Some("theirs".to_owned()));
        crate::regular_leftovers::record_downloaded(
            &root,
            &address,
            &downloaded,
            Some(&offer_file),
        );
        let said = crate::regular_leftovers::settle(&root, None, Vec::new());
        let line = format!(
            "{} an OpenBot update the earlier OpenBot downloaded (about 3 GB).",
            crate::regular_leftovers::KEPT
        );
        assert_eq!(said, vec![line.clone()]);
        assert!(!crate::regular_leftovers::due(&said), "{said:?}");
        assert_eq!(
            crate::regular_leftovers::recorded(&root),
            crate::regular_leftovers::Record::default()
        );
        // The line the window puts Remove it beside, after the earlier OpenBot's folder is gone.
        assert_eq!(
            crate::regular_leftovers::downloaded_offer(&offer_file),
            Some(line)
        );

        // Remove it, pressed while a container uses the update: it stays, and why is said.
        let at = engine.find(&ahead_name).unwrap();
        engine.0[at].containers = 1;
        let busy = crate::regular_leftovers::remove_downloaded(&mut engine, &offer_file);
        assert_eq!(
            busy,
            Some(format!(
                "{} an OpenBot update the earlier OpenBot downloaded (about 3 GB), because another app on this computer is using it.",
                crate::regular_leftovers::KEPT
            ))
        );
        assert!(engine.present(&ahead_name).unwrap());
        assert!(crate::regular_leftovers::downloaded_offer(&offer_file).is_some());

        // Pressed again once nothing uses it: exactly that image goes, by its name.
        engine.0[at].containers = 0;
        assert_eq!(
            crate::regular_leftovers::remove_downloaded(&mut engine, &offer_file),
            None
        );
        let left: Vec<Vec<String>> = engine.0.iter().map(|image| image.names.clone()).collect();
        assert_eq!(
            left,
            vec![vec![format!("{server}:theirs")], vec![other_name]]
        );
        assert_eq!(
            crate::regular_leftovers::downloaded_offer(&offer_file),
            None
        );
        let _ = std::fs::remove_dir_all(&root);
        let _ = std::fs::remove_dir_all(&app);
    }

    /// A digest names one exact image; a tag, even a version-looking one, names whatever its
    /// publisher points it at, and may be anybody's.
    #[test]
    fn only_a_reference_by_digest_is_pinned() {
        let hex = "5b07d56d9dff59b4dcfa6bb385f1870c9c4a2f30389bab4444e8d361e0739061";
        for reference in [
            format!("pgvector/pgvector:1.0.0-pg17-trixie@sha256:{hex}"),
            format!("busybox:1.37@sha256:{hex}"),
            format!("ghcr.io/copilotkit/intelligence/local-object-storage@sha256:{hex}"),
        ] {
            assert!(pinned(&reference), "{reference}");
        }
        for reference in [
            "pgvector/pgvector:pg17".to_string(),
            "pgvector/pgvector:1.0.0-pg17-trixie".to_string(),
            "redis:7-alpine".to_string(),
            format!("@sha256:{hex}"),
            "busybox@sha256:abc".to_string(),
        ] {
            assert!(!pinned(&reference), "{reference}");
        }
        let published: BTreeSet<String> = [format!("ghcr.io/copilotkit/openbot@sha256:{hex}")]
            .into_iter()
            .collect();
        let pulled = vec![
            format!("ghcr.io/copilotkit/openbot@sha256:{hex}"),
            format!("pgvector/pgvector:1.0.0-pg17-trixie@sha256:{hex}"),
            "pgvector/pgvector:pg16".to_string(),
        ];
        assert_eq!(
            own_of(pulled, &published).collect::<Vec<_>>(),
            [
                format!("ghcr.io/copilotkit/openbot@sha256:{hex}"),
                format!("pgvector/pgvector:1.0.0-pg17-trixie@sha256:{hex}"),
            ]
        );
    }
}
