//! Whether a newer OpenBot Desktop is out, read from the feed its updater installs from.
//!
//! The shell reads that feed at launch and about every 15 minutes while it runs (`Schedule`), and
//! keeps the last good answer. OpenBot's own page (the banner) and the setup window (its update
//! offer) both ask the shell what to offer; neither reaches the network itself. A browser showing a
//! self-hosted OpenBot has no shell to ask, so it never asks the feed anything.
//!
//! Offered only where the updater can install it: a stable, unpinned build or a test build (a
//! candidate or beta) whose configuration carries `plugins.updater`. The feed is that block's own
//! `endpoints`, read in the updater's order, so the banner and the install read the same file. A
//! test build also reads its channel's feed beside them (`channel_feeds`), and is offered whichever
//! is newest.
//!
//! The person can close the banner. That is kept per version in the app's config directory, and
//! a newer version than the one they closed brings it back.

use std::io::Read;
use std::path::Path;
use std::sync::Mutex;
use std::time::{Duration, SystemTime};

use semver::Version;
use serde::{Deserialize, Serialize};
use serde_json::Value;

/// How often a running app reads the feed again after the read at launch, before `JITTER`.
///
/// A release reaches the downloads mirror within minutes of becoming Latest (Downloads sync), and
/// its `latest/` files are cached there for five minutes, so a quarter of an hour puts a new
/// release, or a raised security floor, in front of a running app soon after it is out.
pub const EVERY: Duration = Duration::from_secs(15 * 60);

/// How far each wait after the read at launch strays from `EVERY`, either way: a fifth, so every
/// wait is between 12 and 18 minutes, drawn afresh each time. Apps launched together (a fleet's
/// morning logins, everyone restarting onto the same update) drift apart after their first read
/// instead of reading the feed at the same moment every quarter of an hour, and no app goes much
/// longer than `EVERY` without a read.
pub const JITTER: f64 = 0.2;

/// The longest the schedule sleeps before it looks at the wall clock again. A timer does not run
/// while a Mac sleeps, so a sleep that started before the lid was shut would put a laptop's next
/// check off by however long it stayed shut. A short tick against the wall clock makes it up within
/// minutes of waking.
pub const TICK: Duration = Duration::from_secs(5 * 60);

/// One read's time limit. A feed that hangs is a failed check, not a stuck thread.
const TIMEOUT: Duration = Duration::from_secs(30);

/// The largest feed read. The real one is about 20 KB, nearly all of it release notes.
const LARGEST: u64 = 1024 * 1024;

/// The version this person closed the banner on, in the app's config directory.
pub const DISMISSED_FILE: &str = "app-update.json";

/// Whether the images a build compiles in hold it to no updates: the `pinned` that `Feed::of` takes.
///
/// A stock build with compiled images (a candidate or beta) runs its own release and nothing else.
/// A native build compiles in its own release's images too, because its engines run only from them
/// (`native_engine_image`), and still updates: as a whole app from its own feed, each update the
/// next release's app with that release's images. So a compiled pin holds a stock build only.
pub fn held_by_pin(pinned_images: bool, native: bool) -> bool {
    pinned_images && !native
}

/// The version this build is offered newer ones against, or `None` when it is offered none.
///
/// The builds the updater serves: a stable release that is not pinned, and a test build
/// (`test_build`: a candidate or beta), pinned or not, which is offered the newest build of its
/// own channel and every newer release (`Feed::offer`), as every desktop app's beta channel is.
/// Internal builds (`0.3.4-internal.<commits>.g…` after 0.3.3) are made from any branch, so no
/// release is sure to contain what one runs; the next internal build replaces it.
pub fn offered_against(version: &Version, pinned: bool) -> Option<Version> {
    let offered = if version.pre.is_empty() {
        !pinned
    } else {
        test_build(version)
    };
    offered.then(|| version.clone())
}

/**
A test build: a candidate or a beta (`1.2.0-rc.5`, `1.2.0-beta.2`), never a stable release and never
an internal build.

Like Chrome Beta, VS Code Insiders, Slack's beta and electron-updater's `allowPrerelease` (on by
default when the app's own version is a prerelease), a test build follows its own channel and still
gets every release: Sparkle's beta channel cannot leave the default channel either. So a test build
is offered whichever is newest by semver precedence (`1.2.0-rc.5 < 1.2.0-rc.6 < 1.2.0 < 1.2.24`): the
newest build on its channel's feed (`channel_feeds`) or the newest release on its stable feeds.
*/
pub fn test_build(version: &Version) -> bool {
    !version.pre.is_empty() && !internal(version)
}

/**
The test channel's feeds for a test build, from the stable feeds it was configured with: the
downloads mirror's `latest/latest.json` beside it as `test/latest.json`, which names the newest
candidate or beta. GitHub has no address for its newest prerelease, so only the mirror carries one.
None for a distributor's own feeds, and none at all for a stable build.
*/
pub fn channel_feeds(version: &Version, endpoints: &[reqwest::Url]) -> Vec<reqwest::Url> {
    if !test_build(version) {
        return Vec::new();
    }
    endpoints
        .iter()
        .filter_map(|feed| {
            let base = feed.path().strip_suffix(STABLE_FEED)?;
            let mut url = feed.clone();
            url.set_path(&format!("{base}{CHANNEL_FEED}"));
            url.set_query(None);
            Some(url)
        })
        .collect()
}

/// The regular app's own feeds, beside the Latest release's, in the order they are read: what Use
/// the earlier version installs (`desktop_scv1_move::earlier_version`).
const REGULAR_FEEDS: [&str; 2] = [
    "https://downloads.copilotkit.ai/latest/regular.json",
    "https://github.com/CopilotKit/OpenBot/releases/latest/download/regular.json",
];

pub fn regular_feeds() -> Vec<reqwest::Url> {
    REGULAR_FEEDS
        .iter()
        .map(|feed| feed.parse().expect("a written address"))
        .collect()
}

/// Where the downloads mirror keeps the Latest release's feed.
const STABLE_FEED: &str = "/latest/latest.json";

/// Where the downloads mirror keeps the test channel's feed: the newest candidate or beta.
pub const CHANNEL_FEED: &str = "/test/latest.json";

/**
The variable that points an internal build at a test feed, so the background download of an update
(`update_ready`) can be tried on a test machine before any release names one: a folder holding a
`latest.json`, of which only `version` is read, and that version's `desktop-images.json`.

Only an internal build reads it (`internal`). A stable or candidate build never does, whatever its
environment says. It installs nothing: an internal build has no updater, so Update and restart
refuses, and the next build is installed by hand.
*/
pub const TEST_FEED: &str = "OPENBOT_TEST_UPDATE_FEED";

/// An internal build: `X.Y.Z-internal.<commits>.g<commit>`, or `X.Y.Z-rc.N.internal.…` when it was
/// built after a candidate.
pub fn internal(version: &Version) -> bool {
    version
        .pre
        .as_str()
        .split('.')
        .any(|part| part == "internal")
}

/// The test feed folder `TEST_FEED` names, read through `var`, for an internal build only. None for
/// a stable or candidate build, and when it is not set.
pub fn test_feed(
    version: &Version,
    var: impl Fn(&str) -> Option<std::ffi::OsString>,
) -> Option<std::path::PathBuf> {
    if !internal(version) {
        return None;
    }
    let folder = std::path::PathBuf::from(var(TEST_FEED)?);
    (!folder.as_os_str().is_empty()).then_some(folder)
}

/// What a test feed in `folder` offers `current`: the version its `latest.json` names, when it is
/// newer by its whole version, so a later internal build is newer than an earlier one.
pub fn test_newer(current: &Version, folder: &Path) -> Result<Option<Version>, String> {
    let file = folder.join("latest.json");
    let text = std::fs::read(&file)
        .map_err(|error| format!("could not read {}: {error}", file.display()))?;
    let feed: Value = serde_json::from_slice(&text)
        .map_err(|error| format!("{} is not JSON: {error}", file.display()))?;
    let named = feed
        .get("version")
        .and_then(Value::as_str)
        .ok_or_else(|| format!("{} names no version", file.display()))?;
    let version = Version::parse(named.strip_prefix('v').unwrap_or(named))
        .map_err(|error| format!("{named:?} in {} is not a version: {error}", file.display()))?;
    Ok((version > *current).then_some(version))
}

/// The feed's addresses, in the updater's order, from its `plugins.updater` block. `None` when the
/// build has no updater, since nothing could install what a banner offered.
///
/// HTTPS only, as the updater requires, unless the block itself says
/// `dangerousInsecureTransportProtocol`, the updater's own switch for a local test feed.
pub fn endpoints(updater: Option<&Value>) -> Option<Vec<reqwest::Url>> {
    let block = updater.filter(|block| !block.is_null())?;
    let insecure = block["dangerousInsecureTransportProtocol"].as_bool() == Some(true);
    let found: Vec<reqwest::Url> = block["endpoints"]
        .as_array()?
        .iter()
        .filter_map(Value::as_str)
        .filter_map(|address| reqwest::Url::parse(address).ok())
        .filter(|url| url.scheme() == "https" || (insecure && url.scheme() == "http"))
        .collect();
    (!found.is_empty()).then_some(found)
}

/// The feed to download an update from again when the download from `failed` did not finish: the
/// next feed in `endpoints` after the one on `failed`'s host, on another host. The first feed,
/// downloads.copilotkit.ai, names its own copy of the archive, and the updater moves on to the next
/// feed only when reading a feed fails, never when a download does; so a download from the mirror
/// that fails is tried once more from GitHub's feed. A download from GitHub, the last feed, is not.
pub fn feed_after(failed: &reqwest::Url, endpoints: &[reqwest::Url]) -> Option<reqwest::Url> {
    let from = endpoints
        .iter()
        .position(|feed| feed.origin() == failed.origin())?;
    endpoints[from + 1..]
        .iter()
        .find(|feed| feed.origin() != failed.origin())
        .cloned()
}

/// The `platforms` key the updater looks for on this machine, `{os}-{arch}`, spelled its way
/// (`darwin-aarch64`, `windows-x86_64`). A bundle may also be listed as `{os}-{arch}-{installer}`.
pub fn platform() -> Option<String> {
    let os = match std::env::consts::OS {
        "macos" => "darwin",
        "windows" => "windows",
        "linux" => "linux",
        _ => return None,
    };
    let arch = match std::env::consts::ARCH {
        "x86_64" => "x86_64",
        "aarch64" => "aarch64",
        "x86" => "i686",
        "arm" => "armv7",
        "riscv64" => "riscv64",
        _ => return None,
    };
    Some(format!("{os}-{arch}"))
}

/// What one feed names: its release, when that release was published (`pub_date`), and whether it
/// carries a signed archive for this machine.
#[derive(Clone, Debug, PartialEq)]
pub struct Named {
    pub version: Version,
    pub published: Option<time::OffsetDateTime>,
    pub signed: bool,
}

/// Read a feed. `Err` when it is not one at all, which is a failed check.
pub fn named(feed: &[u8], platform: &str) -> Result<Named, String> {
    let feed: Value =
        serde_json::from_slice(feed).map_err(|error| format!("the feed is not JSON: {error}"))?;
    let text = feed
        .get("version")
        .and_then(Value::as_str)
        .ok_or("the feed names no version")?;
    let version = Version::parse(text.strip_prefix('v').unwrap_or(text))
        .map_err(|error| format!("the feed's version {text:?} is not a version: {error}"))?;
    let platforms = feed
        .get("platforms")
        .and_then(Value::as_object)
        .ok_or("the feed lists no platforms")?;
    let prefix = format!("{platform}-");
    let signed = platforms.iter().any(|(key, entry)| {
        (key == platform || key.starts_with(&prefix))
            && entry["url"].as_str().is_some_and(|url| !url.is_empty())
            && entry["signature"]
                .as_str()
                .is_some_and(|signature| !signature.is_empty())
    });
    let published = feed
        .get("pub_date")
        .and_then(Value::as_str)
        .and_then(|date| {
            time::OffsetDateTime::parse(date, &time::format_description::well_known::Rfc3339).ok()
        });
    Ok(Named {
        version,
        published,
        signed,
    })
}

/// A release's number without its pre-release or build: build metadata never makes a release newer.
fn release(version: &Version) -> (u64, u64, u64) {
    (version.major, version.minor, version.patch)
}

/**
What `named` offers this build, when it has a signed archive for this machine.

A stable build: a stable release strictly newer than `current`. A candidate is never offered to it.

A test build (`test_build`): any release or test build newer than `current` by semver precedence,
build metadata aside, so `1.2.0` and `1.2.24` are newer than `1.2.0-rc.5`, and so is `1.2.0-rc.6`.
Never an internal build.
*/
fn offered(current: &Version, named: &Named) -> Option<Version> {
    let newer = if test_build(current) {
        !internal(&named.version) && named.version.cmp_precedence(current).is_gt()
    } else {
        named.version.pre.is_empty() && release(&named.version) > release(current)
    };
    (newer && named.signed).then(|| named.version.clone())
}

/// What a feed offers this build: its version, when that is a stable release strictly newer than
/// `current` with a signed archive for `platform`. `Ok(None)` when there is nothing to install
/// here. `Err` when the feed is not one at all, which is a failed check.
pub fn newer(current: &Version, feed: &[u8], platform: &str) -> Result<Option<Version>, String> {
    Ok(offered(current, &named(feed, platform)?))
}

/// A feed that could not be read: why, and whether every address answered that it has no such
/// file (404), as GitHub answers for a release that does not exist.
#[derive(Debug)]
struct Unread {
    said: String,
    missing: bool,
}

/// Read the feed from the first address that answers with one, as the updater does: an address
/// that fails, answers with an error status, or serves something that is not a feed gives way to
/// the next.
fn fetch(endpoints: &[reqwest::Url], platform: &str) -> Result<Named, Unread> {
    let client = reqwest::blocking::Client::builder()
        .timeout(TIMEOUT)
        .build()
        .map_err(|error| Unread {
            said: error.to_string(),
            missing: false,
        })?;
    let mut last = String::from("no feed address");
    let mut missing = !endpoints.is_empty();
    for url in endpoints {
        let answer = client
            .get(url.clone())
            .header(reqwest::header::ACCEPT, "application/json")
            .send()
            .map_err(|error| error.to_string())
            .and_then(|response| {
                if !response.status().is_success() {
                    return Err(format!("answered {}", response.status()));
                }
                let mut body = Vec::new();
                response
                    .take(LARGEST + 1)
                    .read_to_end(&mut body)
                    .map_err(|error| error.to_string())?;
                if body.len() as u64 > LARGEST {
                    return Err("the feed is larger than any feed".into());
                }
                Ok(body)
            })
            .and_then(|body| named(&body, platform));
        match answer {
            Ok(found) => return Ok(found),
            Err(error) => {
                // Only GitHub's own answer for a file it does not have: a page that is not a feed,
                // or no answer at all, is a check that failed.
                missing &= error.starts_with("answered 404");
                last = format!("{url}: {error}");
            }
        }
    }
    Err(Unread {
        said: last,
        missing,
    })
}

/// Read the feed and say what it offers, from the first address that answers with a feed, as the
/// updater does: an address that fails, answers with an error status, or serves something that is
/// not a feed gives way to the next.
pub fn check(
    current: &Version,
    endpoints: &[reqwest::Url],
    platform: &str,
) -> Result<Option<Version>, String> {
    fetch(endpoints, platform)
        .map(|named| offered(current, &named))
        .map_err(|unread| unread.said)
}

/**
How long OpenBot's support window is, in whole UTC days, as `scripts/support-window-days.ts` counts
it (docs/api-and-migrations.md): an app works against any server released in the 12 months before
it, and a server serves every app released in the 12 months after it. The window is time, not a
count of releases.
*/
pub const WINDOW_DAYS: i64 = 365;

/// Whether an app published at `app` works against a server published at `server`: the server's
/// UTC day is no more than `WINDOW_DAYS` before the app's.
pub fn within_window(app: time::OffsetDateTime, server: time::OffsetDateTime) -> bool {
    let day = |at: time::OffsetDateTime| at.unix_timestamp().div_euclid(24 * 60 * 60);
    day(server) >= day(app) - WINDOW_DAYS
}

/**
The release a company's OpenBot runs, as its `getPerson` names it (`openbotVersion`, `v1.2.10`), when
that is a stable release: the one thing that bounds what this app is offered (`Feed::offer`). None
for anything else, a candidate, an internal build, or a server built without one, which bounds
nothing: the app is offered its own feed's latest, as Desktop apps from every vendor are.
*/
pub fn server_release(said: &str) -> Option<Version> {
    let said = said.trim();
    let version = Version::parse(said.strip_prefix('v').unwrap_or(said)).ok()?;
    (version.pre.is_empty() && version.build.is_empty()).then_some(version)
}

/**
The signed feed of one release, `release`: the updater's GitHub feed for the latest release
(`https://github.com/<repo>/releases/latest/download/latest.json`) with that release's tag in its
place (`.../releases/download/v<release>/latest.json`), which every release publishes beside its
archives. None when the build's feeds include none of that shape (a distributor's own feed), and
then no release but the latest can be offered.
*/
pub fn release_feed(endpoints: &[reqwest::Url], release: &Version) -> Option<reqwest::Url> {
    endpoints.iter().find_map(|feed| {
        let base = feed
            .path()
            .strip_suffix("/releases/latest/download/latest.json")?;
        let mut url = feed.clone();
        url.set_path(&format!("{base}/releases/download/v{release}/latest.json"));
        url.set_query(None);
        Some(url)
    })
}

/// What a read found to offer: the version, and the feed the updater installs it from when that
/// is not this build's own (`endpoints`), the connected OpenBot's own release's feed.
#[derive(Clone, Debug, PartialEq)]
pub struct Offer {
    pub version: Version,
    pub from: Option<reqwest::Url>,
}

/// Where a build that is offered updates reads its feed, and the version it asks about.
#[derive(Clone, Debug, PartialEq)]
pub struct Feed {
    pub current: Version,
    pub endpoints: Vec<reqwest::Url>,
    /// A test build's own channel's feeds (`channel_feeds`); none for a stable build.
    pub channel: Vec<reqwest::Url>,
    pub platform: String,
}

impl Feed {
    /// This build's feed, or `None` for a build offered no updates: an internal or pinned stable
    /// build (`offered_against`), one without the updater (`endpoints`), or a machine the updater
    /// has no name for (`platform`). A test build is offered updates whenever it carries the
    /// updater. The schedule and a check somebody asks for both start here, so they agree on which
    /// builds are offered anything.
    pub fn of(version: &Version, pinned: bool, updater: Option<&Value>) -> Option<Self> {
        let current = offered_against(version, pinned)?;
        let endpoints = endpoints(updater)?;
        Some(Self {
            channel: channel_feeds(&current, &endpoints),
            current,
            endpoints,
            platform: platform()?,
        })
    }

    pub fn read(&self) -> Result<Option<Version>, String> {
        check(&self.current, &self.endpoints, &self.platform)
    }

    /**
    What to offer this build, connected to a company's OpenBot on `server` (`server_release`), or
    to none that bounds it (`None`: OpenBot Cloud, this computer's own OpenBot, or a release not
    known yet).

    As Desktop apps from every vendor are, the app is offered its feed's latest release, never held
    to its server's exact release: a newer app works against an older server inside OpenBot's
    support window (`within_window`). Only a latest release outside that window is not offered.
    Then the server's own release is, from that release's own signed feed (`release_feed`), when it
    is newer than this build; when this build is already at or past it, nothing is. A server's
    release whose feed can't be named or doesn't exist bounds the app to nothing past it, since
    whether the latest is inside its window can't be told.

    A test build is also offered the newest build of its own channel (`channel_offer`), when that
    is newer than the release offered, and it installs from that channel's feed. The person asked to
    test, so the company's OpenBot doesn't hold the channel back.
    */
    pub fn offer(&self, server: Option<&Version>) -> Result<Option<Offer>, String> {
        let release = self.release_offer(server)?;
        Ok(match self.channel_offer() {
            Some(test)
                if release.as_ref().is_none_or(|release| {
                    test.version.cmp_precedence(&release.version).is_gt()
                }) =>
            {
                Some(test)
            }
            _ => release,
        })
    }

    /**
    The newest build on a test build's own channel (`channel`), when it is newer than this build,
    with the feed it was read from, which the updater then installs from alone. A channel feed
    that can't be read offers nothing: the releases are still offered from the stable feeds.
    */
    fn channel_offer(&self) -> Option<Offer> {
        for feed in &self.channel {
            match fetch(std::slice::from_ref(feed), &self.platform) {
                Ok(named) => {
                    return offered(&self.current, &named).map(|version| Offer {
                        version,
                        from: Some(feed.clone()),
                    })
                }
                Err(unread) => {
                    log::info!("[app update] the test channel's feed: {}", unread.said);
                }
            }
        }
        None
    }

    /// The newest release this build is offered from its stable feeds, bounded by the company's
    /// OpenBot on `server` (`offer`).
    fn release_offer(&self, server: Option<&Version>) -> Result<Option<Offer>, String> {
        let latest = fetch(&self.endpoints, &self.platform).map_err(|unread| unread.said)?;
        let Some(newer) = offered(&self.current, &latest) else {
            return Ok(None);
        };
        let public = Offer {
            version: newer.clone(),
            from: None,
        };
        let Some(server) = server else {
            return Ok(Some(public));
        };
        if release(&newer) <= release(server) {
            return Ok(Some(public));
        }
        let Some(own_feed) = release_feed(&self.endpoints, server) else {
            log::info!(
                "[app update] {newer} is newer than the connected OpenBot's {server}, whose own \
                 feed this build can't name; nothing is offered past it"
            );
            return Ok(None);
        };
        let own = match fetch(std::slice::from_ref(&own_feed), &self.platform) {
            Ok(own) => own,
            Err(unread) if unread.missing => {
                log::info!(
                    "[app update] the connected OpenBot's {server} has no release feed at \
                     {own_feed}; nothing is offered past it"
                );
                return Ok(None);
            }
            Err(unread) => return Err(unread.said),
        };
        if release(&own.version) != release(server) {
            return Err(format!("{own_feed} names {}, not {server}", own.version));
        }
        if let (Some(app), Some(at)) = (latest.published, own.published) {
            if within_window(app, at) {
                return Ok(Some(public));
            }
        }
        log::info!(
            "[app update] {newer} is outside the support window of the connected OpenBot's \
             {server}; offering {server} at most"
        );
        Ok(offered(&self.current, &own).map(|version| Offer {
            version,
            from: Some(own_feed),
        }))
    }
}

/// What a check somebody asked for found: Check for Updates… in a menu, or Check for updates in a
/// window. Tagged `found` for the page.
#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(tag = "found", rename_all = "camelCase")]
pub enum Asked {
    /// A newer version. Named even when this person closed the banner on it, because they asked.
    Available {
        version: String,
        current: String,
        /// How far it is from installing quickly (`Readiness`), when OpenBot has started on it.
        ready: Option<Readiness>,
    },
    UpToDate {
        current: String,
    },
    /// An update is already on its way in.
    Installing {
        version: String,
        current: String,
    },
    /// This build never updates itself: an internal build, or one without the updater.
    NotOffered {
        current: String,
    },
}

/// Read the feed now, for somebody who asked, and keep the answer as a scheduled read's is, so the
/// banner says the same. A feed that can't be read is `Err`: unlike the schedule's, this check has
/// somebody waiting for its answer.
pub fn ask(feed: Option<&Feed>, current: &Version, known: &Known) -> Result<Asked, String> {
    let current_text = current.to_string();
    if known.installing.lock().unwrap().is_some() {
        if let Some(version) = known.newer() {
            return Ok(Asked::Installing {
                version: version.to_string(),
                current: current_text,
            });
        }
    }
    let Some(feed) = feed else {
        return Ok(Asked::NotOffered {
            current: current_text,
        });
    };
    let answer = known.read(feed);
    if let Ok(Some(offer)) = &answer {
        known.asked_about(&offer.version);
    }
    Ok(match answer?.map(|offer| offer.version) {
        Some(version) => Asked::Available {
            ready: known.readiness(&version),
            version: version.to_string(),
            current: current_text,
        },
        None => Asked::UpToDate {
            current: current_text,
        },
    })
}

/// The menu item that asks, in the tray and in the OpenBot menu.
pub const MENU_ID: &str = "check-updates";
pub const MENU_LABEL: &str = "Check for Updates…";
pub const UPDATE: &str = "Update and restart";
pub const NOT_NOW: &str = "Not now";

/// A native dialog: its title, its text, and its two buttons when it asks something.
#[derive(Debug, PartialEq)]
pub struct Prompt {
    pub title: String,
    pub message: String,
    pub buttons: Option<(&'static str, &'static str)>,
}

/// What Check for Updates… says, whatever it found. The words are the setup window's.
pub fn prompt(asked: &Result<Asked, String>) -> Prompt {
    let say = |title: String, message: String| Prompt {
        title,
        message,
        buttons: None,
    };
    match asked {
        Ok(Asked::Available {
            version, current, ..
        }) => Prompt {
            title: format!("OpenBot {version} is available"),
            message: format!(
                "You are running {current}. Updating downloads the new version and restarts OpenBot."
            ),
            buttons: Some((UPDATE, NOT_NOW)),
        },
        Ok(Asked::UpToDate { current }) => say(
            "OpenBot is up to date".into(),
            format!("OpenBot {current} is up to date."),
        ),
        Ok(Asked::Installing { version, .. }) => say(
            "OpenBot is updating".into(),
            format!("OpenBot is downloading {version} and restarts when it's done."),
        ),
        Ok(Asked::NotOffered { .. }) => say(
            "This version of OpenBot doesn't update itself".into(),
            "Install a released version of OpenBot to get updates.".into(),
        ),
        Err(_) => say(
            "OpenBot couldn't check for updates".into(),
            "Check your internet connection and try again.".into(),
        ),
    }
}

/// An install somebody asked for that did not happen. By then they are waiting, so it is said.
pub fn install_failed(said: &str) -> Prompt {
    Prompt {
        title: "OpenBot couldn't install the update".into(),
        message: format!("{said}\n\nTry again with {MENU_LABEL}"),
        buttons: None,
    }
}

/// When the feed is next read: at launch, then once a wait has passed since the last read. Each wait
/// is drawn when a read happens, from `every` give or take `jitter` of it.
pub struct Schedule {
    every: Duration,
    jitter: f64,
    roll: Box<dyn FnMut() -> f64 + Send>,
    wait: Duration,
    last: Option<SystemTime>,
}

impl Schedule {
    /// At launch, then every `every` give or take `JITTER` of it (12 to 18 minutes for `EVERY`).
    pub fn new(every: Duration) -> Self {
        Self::rolled(every, JITTER, rand::random::<f64>)
    }

    /// At launch, then exactly every `every`: the test feed, which only a test machine reads.
    pub fn fixed(every: Duration) -> Self {
        Self::rolled(every, 0.0, || 0.5)
    }

    /// Every `every` give or take `jitter` of it, with each wait's random draw taken from `roll`:
    /// 0 is the shortest wait, 1 the longest.
    pub fn rolled(
        every: Duration,
        jitter: f64,
        roll: impl FnMut() -> f64 + Send + 'static,
    ) -> Self {
        Self {
            every,
            jitter: jitter.clamp(0.0, 1.0),
            roll: Box::new(roll),
            wait: every,
            last: None,
        }
    }

    /// The wait after a read: `every` scaled by somewhere from `1 - jitter` to `1 + jitter`.
    fn draw(&mut self) -> Duration {
        let roll = (self.roll)();
        let roll = if roll.is_finite() {
            roll.clamp(0.0, 1.0)
        } else {
            0.5
        };
        let scale = 1.0 - self.jitter + 2.0 * self.jitter * roll;
        // To the millisecond, so the ends of the range are its round numbers and not a float's
        // hair either side of them.
        Duration::from_millis((self.every.as_millis() as f64 * scale).round() as u64)
    }

    /// Whether to read the feed at `now`, by the wall clock. Asked the first time, yes. A clock set
    /// back since the last read also says yes, so a clock change never puts a read off for longer
    /// than one wait.
    pub fn due(&mut self, now: SystemTime) -> bool {
        let due = self.until_due(now).is_zero();
        if due {
            self.last = Some(now);
            self.wait = self.draw();
        }
        due
    }

    /// How long from `now` until the next read is due: nothing when it is due already.
    pub fn until_due(&self, now: SystemTime) -> Duration {
        match self.last {
            None => Duration::ZERO,
            Some(last) => now
                .duration_since(last)
                .map_or(Duration::ZERO, |since| self.wait.saturating_sub(since)),
        }
    }
}

/// Read the feed on `schedule` for as long as `sleep` says to keep going: at once, then each time a
/// read is due, asking the clock again at least every `TICK`. `now` and `sleep` are the clock, so a
/// test can run a day of it in no time.
pub fn watch(
    mut schedule: Schedule,
    now: impl Fn() -> SystemTime,
    mut sleep: impl FnMut(Duration) -> bool,
    mut read: impl FnMut(),
) {
    loop {
        if schedule.due(now()) {
            read();
        }
        // jittered: Schedule::draw spreads each wait by JITTER at random.
        if !sleep(schedule.until_due(now()).min(TICK)) {
            return;
        }
    }
}

/**
How far the newer version is from installing in a few minutes: its images downloading in the
background while this version runs, or all of them here (`update_ready`). Tagged `state` for the
page.
*/
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(tag = "state", rename_all = "camelCase")]
pub enum Readiness {
    /// `done` of `total` bytes have arrived.
    Preparing { done: u64, total: u64 },
    /// Everything it downloads before it starts is here.
    Ready,
}

/// An update on its way in: how much of the archive has arrived, and whether it is restarting.
#[derive(Clone, Debug, Default, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Installing {
    pub downloaded: u64,
    pub total: Option<u64>,
    pub restarting: bool,
}

/// What the shell knows: the last good answer from the feed, an install under way, and how ready
/// the newer version is.
#[derive(Default)]
pub struct Known {
    newer: Mutex<Option<Version>>,
    /// The feed `newer` installs from when it is not this build's own (`Offer::from`).
    from: Mutex<Option<reqwest::Url>>,
    /// The company's OpenBot this app is connected to (`follow`).
    server: Mutex<Option<Server>>,
    /// The release the last good read was bounded by (`read`), once one was.
    read_with: Mutex<Option<Option<Version>>>,
    installing: Mutex<Option<Installing>>,
    ready: Mutex<Option<(Version, Readiness)>>,
    asked: Mutex<Option<Version>>,
    asks: std::sync::atomic::AtomicU64,
}

/// The release of the company's OpenBot this app is connected to, and whether this app is older.
#[derive(Clone, Debug, PartialEq)]
struct Server {
    release: Version,
    ahead_of_app: bool,
}

impl Known {
    /**
    The company's OpenBot this app (at `current`) is connected to now runs `server`
    (`server_release`), or none bounds what is offered (OpenBot Cloud, this computer's own OpenBot,
    or a release not known yet). Reads from now on are bounded by it (`Feed::offer`), and an offer
    closed before comes back once it moves past this app (`to_offer`). Whether it changed.
    */
    pub fn follow(&self, current: &Version, server: Option<Version>) -> bool {
        let server = server.map(|runs| Server {
            // By precedence, so a test build's own release (1.2.0 against 1.2.0-rc.5) is ahead.
            ahead_of_app: runs.cmp_precedence(current).is_gt(),
            release: runs,
        });
        let mut kept = self.server.lock().unwrap();
        let changed = *kept != server;
        *kept = server;
        changed
    }

    /// The release of the company's OpenBot this app follows, when it follows one.
    pub fn server(&self) -> Option<Version> {
        self.server
            .lock()
            .unwrap()
            .as_ref()
            .map(|server| server.release.clone())
    }

    /// The release of the company's OpenBot this app follows, when that is newer than this app.
    fn server_ahead(&self) -> Option<Version> {
        self.server
            .lock()
            .unwrap()
            .as_ref()
            .filter(|server| server.ahead_of_app)
            .map(|server| server.release.clone())
    }

    /// The feed the offered version installs from, when it is not this build's own: the
    /// connected OpenBot's own release's (`Feed::offer`). The updater reads that one alone then.
    pub fn install_from(&self) -> Option<reqwest::Url> {
        self.from.lock().unwrap().clone()
    }

    /// Read `feed` bounded by the company's OpenBot this app follows now (`Feed::offer`), and keep
    /// the answer. Blocking.
    pub fn read(&self, feed: &Feed) -> Result<Option<Offer>, String> {
        let server = self.server();
        let answer = feed.offer(server.as_ref());
        if answer.is_ok() {
            *self.read_with.lock().unwrap() = Some(server);
        }
        self.record_offer(&answer);
        answer
    }

    /// Whether the last good read was bounded by another release than the one this app follows
    /// now, or there has been none: what is offered may be wrong until the feed is read again.
    pub fn read_is_stale(&self) -> bool {
        *self.read_with.lock().unwrap() != Some(self.server())
    }

    /// Keep a bounded read's answer (`Feed::offer`), as `record` keeps a plain one's.
    pub fn record_offer(&self, answer: &Result<Option<Offer>, String>) {
        if let Ok(found) = answer {
            *self.newer.lock().unwrap() = found.as_ref().map(|offer| offer.version.clone());
            *self.from.lock().unwrap() = found.as_ref().and_then(|offer| offer.from.clone());
        }
    }

    /// Somebody asked about updates and was told of `version`: it is got ready whether or not they
    /// closed the offer on it before (`to_get_ready`), and the next try comes at once (`asks`).
    fn asked_about(&self, version: &Version) {
        *self.asked.lock().unwrap() = Some(version.clone());
        self.asks.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
    }

    /// How many times somebody has asked about updates and been told of a newer version.
    pub fn asks(&self) -> u64 {
        self.asks.load(std::sync::atomic::Ordering::SeqCst)
    }

    /// Close the offer on `version` (Not now), on disk in `config` (`dismiss`), beside the release
    /// of the company's OpenBot this app follows now. Having asked about it before no longer counts:
    /// it is not got ready either.
    pub fn close(&self, config: &Path, version: &Version) -> std::io::Result<()> {
        dismiss(config, version, self.server().as_ref())?;
        let mut asked = self.asked.lock().unwrap();
        if asked.as_ref().is_some_and(|asked| asked <= version) {
            *asked = None;
        }
        Ok(())
    }

    /**
    The newer version to get ready in the background (`update_ready`): the one the feed names,
    unless this person closed the offer on it (Not now) and has not asked about updates since. Not
    now means not this version: nothing downloads for it, gigabytes of it on a slow or metered line,
    until the feed names a newer one or they check for updates and are told of it again.
    */
    pub fn to_get_ready(&self, config: Option<&Path>) -> Option<Version> {
        let newer = self.newer()?;
        if self.asked.lock().unwrap().as_ref() == Some(&newer) {
            return Some(newer);
        }
        to_offer(
            Some(&newer),
            config.and_then(dismissed).as_ref(),
            self.server_ahead().as_ref(),
        )
    }

    /// Keep a check's answer. A failed check changes nothing: the last good answer stands, so a
    /// laptop that goes offline keeps offering what it last saw rather than forgetting it.
    pub fn record(&self, answer: &Result<Option<Version>, String>) {
        if let Ok(found) = answer {
            *self.newer.lock().unwrap() = found.clone();
            *self.from.lock().unwrap() = None;
        }
    }

    pub fn newer(&self) -> Option<Version> {
        self.newer.lock().unwrap().clone()
    }

    pub fn begin_install(&self) {
        *self.installing.lock().unwrap() = Some(Installing::default());
    }

    pub fn downloaded(&self, chunk: usize, total: Option<u64>) {
        if let Some(installing) = self.installing.lock().unwrap().as_mut() {
            installing.downloaded += chunk as u64;
            installing.total = total.or(installing.total);
        }
    }

    pub fn restarting(&self) {
        if let Some(installing) = self.installing.lock().unwrap().as_mut() {
            installing.restarting = true;
        }
    }

    pub fn end_install(&self) {
        *self.installing.lock().unwrap() = None;
    }

    /// Whether an install is under way, from the click on Update and restart.
    pub fn installing(&self) -> bool {
        self.installing.lock().unwrap().is_some()
    }

    /// How ready `version` is now. Replaces what was said of any other version.
    pub fn readying(&self, version: &Version, readiness: Readiness) {
        *self.ready.lock().unwrap() = Some((version.clone(), readiness));
    }

    /// Nothing is being got ready, or what was is no longer there.
    pub fn not_ready(&self) {
        *self.ready.lock().unwrap() = None;
    }

    /// How ready `version` is, when it is the version being got ready.
    pub fn readiness(&self, version: &Version) -> Option<Readiness> {
        self.ready
            .lock()
            .unwrap()
            .as_ref()
            .filter(|(ready, _)| ready == version)
            .map(|(_, readiness)| readiness.clone())
    }
}

/// What a page shows.
#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Status {
    /// The version to offer; `None` when there is none, or this person closed the offer on it.
    pub version: Option<String>,
    /// This app's own version.
    pub current: String,
    pub installing: Option<Installing>,
    /// Whether this build updates itself (`Feed::of` finds it a feed). An internal build, or one
    /// without the updater (every candidate and beta signed before they carried it), never does,
    /// and a window says so up front. OpenBot's page also offers a test build that doesn't a
    /// download, once it is behind the OpenBot's release (`current`).
    pub updates_itself: bool,
    /// How ready the offered version is to install (`Readiness`), when OpenBot has started on it.
    pub ready: Option<Readiness>,
    /// Whether Update and restart asks to move to Applications first, in a native dialog
    /// (`app_location`): OpenBot is open from its disk image or a translocated copy. Until the
    /// person moves it nothing downloads, so a page keeps Update and restart as it was, and the
    /// dialog says how it went.
    pub moves_first: bool,
    /// Whether the OpenBot running here has an update downloaded and ready, which its Restart
    /// applies (native: a runtime or Computer image an update check got ready, `update_waiting`).
    /// Regular, and a native one with nothing ready, never has one.
    pub restart_to_update: bool,
}

/**
What to offer, given what the feed said, what this person closed, and the release of the company's
OpenBot this app is connected to when that is newer than this app (`server_ahead`).

Closing holds until a newer version than the one closed is out. Connected to a company's OpenBot
that has moved past this app, it also comes back once that OpenBot moves to a newer release than it
ran when the offer was closed: the admin upgraded it, and this app is now behind its own server.
*/
pub fn to_offer(
    newer: Option<&Version>,
    closed: Option<&Closed>,
    server_ahead: Option<&Version>,
) -> Option<Version> {
    let newer = newer?;
    let Some(closed) = closed.filter(|closed| closed.version >= *newer) else {
        return Some(newer.clone());
    };
    let server_moved = server_ahead.is_some_and(|server| {
        closed
            .server
            .as_ref()
            .is_none_or(|then| release(then) < release(server))
    });
    server_moved.then(|| newer.clone())
}

pub fn status(
    known: &Known,
    current: &Version,
    config: Option<&Path>,
    updates_itself: bool,
    moves_first: bool,
) -> Status {
    let installing = known.installing.lock().unwrap().clone();
    let newer = known.newer();
    // An install under way keeps its version on screen whatever was closed before.
    let version = if installing.is_some() {
        newer
    } else {
        to_offer(
            newer.as_ref(),
            config.and_then(dismissed).as_ref(),
            known.server_ahead().as_ref(),
        )
    };
    Status {
        ready: version.as_ref().and_then(|v| known.readiness(v)),
        version: version.map(|v| v.to_string()),
        current: current.to_string(),
        installing,
        updates_itself,
        moves_first,
        restart_to_update: false,
    }
}

#[derive(Serialize, Deserialize)]
struct Dismissed {
    dismissed: String,
    /// The release of the company's OpenBot the app was connected to then. Absent when it was
    /// connected to none, and in a file an app from before wrote.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    server: Option<String>,
}

/// The offer this person closed: on which version, and the release of the company's OpenBot the
/// app was connected to then, if any.
#[derive(Clone, Debug, PartialEq)]
pub struct Closed {
    pub version: Version,
    pub server: Option<Version>,
}

/// The offer this person closed, if they did.
pub fn dismissed(config: &Path) -> Option<Closed> {
    let text = std::fs::read_to_string(config.join(DISMISSED_FILE)).ok()?;
    let record: Dismissed = serde_json::from_str(&text).ok()?;
    Some(Closed {
        version: Version::parse(&record.dismissed).ok()?,
        server: record.server.as_deref().and_then(server_release),
    })
}

/// Close the offer on `version`, connected to a company's OpenBot on `server` or to none. The
/// newest version closed is kept, so closing a page that had not caught up yet never brings back a
/// newer offer this person already closed.
pub fn dismiss(config: &Path, version: &Version, server: Option<&Version>) -> std::io::Result<()> {
    let keep = match dismissed(config) {
        Some(earlier) if earlier.version > *version => earlier,
        _ => Closed {
            version: version.clone(),
            server: server.cloned(),
        },
    };
    std::fs::create_dir_all(config)?;
    let target = config.join(DISMISSED_FILE);
    let partial = config.join(format!("{DISMISSED_FILE}.partial"));
    std::fs::write(
        &partial,
        serde_json::to_vec(&Dismissed {
            dismissed: keep.version.to_string(),
            server: keep.server.map(|server| server.to_string()),
        })
        .map_err(std::io::Error::other)?,
    )?;
    std::fs::rename(partial, target)
}

/// The release the company's OpenBot this app was last connected to said it runs, in the app's
/// config directory, so the first read after a launch is bounded by it before that OpenBot has
/// been asked again (`remembered_server`).
pub const SERVER_FILE: &str = "app-update-server.json";

#[derive(Serialize, Deserialize)]
struct ServerSaid {
    address: String,
    release: Option<String>,
}

/// What the OpenBot at `address` last said it runs, kept by `remember_server`. None for another
/// address, or when it named no release.
pub fn remembered_server(config: &Path, address: &str) -> Option<String> {
    let text = std::fs::read_to_string(config.join(SERVER_FILE)).ok()?;
    let said: ServerSaid = serde_json::from_str(&text).ok()?;
    (said.address == address).then_some(said.release).flatten()
}

/// Keep what the OpenBot at `address` said it runs (`getPerson`'s `openbotVersion`).
pub fn remember_server(config: &Path, address: &str, release: Option<&str>) -> std::io::Result<()> {
    std::fs::create_dir_all(config)?;
    let partial = config.join(format!("{SERVER_FILE}.partial"));
    std::fs::write(
        &partial,
        serde_json::to_vec(&ServerSaid {
            address: address.to_owned(),
            release: release.map(str::to_owned),
        })
        .map_err(std::io::Error::other)?,
    )?;
    std::fs::rename(partial, config.join(SERVER_FILE))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;
    use std::net::TcpListener;
    use std::sync::{Arc, Mutex};

    /// The real `latest.json` downloads.copilotkit.ai served for 0.3.1 on 2026-11-06, byte for
    /// byte the same file as the GitHub release's.
    const REAL_0_3_1: &str = include_str!("../test-fixtures/app-update/latest-0.3.1.json");

    fn v(text: &str) -> Version {
        Version::parse(text).unwrap()
    }

    /// The real feed with only its version changed, as the next release will publish it.
    fn real_feed_at(version: &str) -> String {
        let mut feed: Value = serde_json::from_str(REAL_0_3_1).unwrap();
        feed["version"] = Value::String(version.into());
        feed.to_string()
    }

    #[test]
    fn the_real_feed_offers_nothing_to_the_release_it_describes() {
        for platform in ["darwin-aarch64", "darwin-x86_64"] {
            assert_eq!(
                newer(&v("0.3.1"), REAL_0_3_1.as_bytes(), platform),
                Ok(None)
            );
        }
    }

    #[test]
    fn the_real_feed_offers_its_release_to_every_older_one() {
        for current in ["0.3.0", "0.2.9", "0.0.8"] {
            for platform in ["darwin-aarch64", "darwin-x86_64"] {
                assert_eq!(
                    newer(&v(current), REAL_0_3_1.as_bytes(), platform),
                    Ok(Some(v("0.3.1"))),
                    "{current} on {platform}"
                );
            }
        }
    }

    #[test]
    fn a_newer_release_of_the_real_feed_is_offered_and_an_older_one_is_not() {
        let next = real_feed_at("0.3.2");
        assert_eq!(
            newer(&v("0.3.1"), next.as_bytes(), "darwin-aarch64"),
            Ok(Some(v("0.3.2")))
        );
        // Real semver, not string order: 0.10.0 is newer than 0.9.0, 0.3.10 than 0.3.9.
        assert_eq!(
            newer(
                &v("0.9.0"),
                real_feed_at("0.10.0").as_bytes(),
                "darwin-aarch64"
            ),
            Ok(Some(v("0.10.0")))
        );
        assert_eq!(
            newer(
                &v("0.3.10"),
                real_feed_at("0.3.9").as_bytes(),
                "darwin-aarch64"
            ),
            Ok(None)
        );
        // A feed rolled back to an older release offers nothing; the updater would refuse it too.
        assert_eq!(
            newer(&v("0.3.2"), REAL_0_3_1.as_bytes(), "darwin-aarch64"),
            Ok(None)
        );
        // Tauri accepts a leading `v`, and so does this.
        assert_eq!(
            newer(
                &v("0.3.1"),
                real_feed_at("v0.3.2").as_bytes(),
                "darwin-x86_64"
            ),
            Ok(Some(v("0.3.2")))
        );
    }

    #[test]
    fn only_a_stable_release_counts() {
        for candidate in ["0.3.2-rc.1", "0.3.2-beta.2", "0.3.2-internal.731.gabc1234"] {
            assert_eq!(
                newer(
                    &v("0.3.1"),
                    real_feed_at(candidate).as_bytes(),
                    "darwin-aarch64"
                ),
                Ok(None),
                "{candidate}"
            );
        }
        // Build metadata is not a newer release.
        assert_eq!(
            newer(
                &v("0.3.1"),
                real_feed_at("0.3.1+mac").as_bytes(),
                "darwin-aarch64"
            ),
            Ok(None)
        );
    }

    /// The feed as the signing runs now write it (scripts/release-update-feed.sh): the real Mac
    /// entries Desktop macOS signing wrote, with the signed Windows installer that Desktop Windows
    /// signing added beside them, signed by `tauri signer sign` with a test key and installed from a
    /// test feed on Windows Server 2022.
    const NEXT_WITH_WINDOWS: &str =
        include_str!("../test-fixtures/app-update/latest-0.3.2-with-windows.json");

    #[test]
    fn a_release_that_lists_the_windows_installer_is_offered_on_windows_and_on_both_macs() {
        for platform in ["windows-x86_64", "darwin-aarch64", "darwin-x86_64"] {
            assert_eq!(
                newer(&v("0.3.1"), NEXT_WITH_WINDOWS.as_bytes(), platform),
                Ok(Some(v("0.3.2"))),
                "{platform}"
            );
        }
        // The key this machine's updater looks for is `{os}-{arch}`, spelled its way.
        if cfg!(all(windows, target_arch = "x86_64")) {
            assert_eq!(platform().as_deref(), Some("windows-x86_64"));
        }
        assert_eq!(
            newer(&v("0.3.2"), NEXT_WITH_WINDOWS.as_bytes(), "windows-x86_64"),
            Ok(None)
        );
    }

    #[test]
    fn a_release_with_no_signed_archive_for_this_machine_is_not_offered() {
        let next = real_feed_at("0.3.2");
        // The real feed is Mac only: Windows and Linux have nothing the updater could install.
        for platform in ["windows-x86_64", "linux-x86_64"] {
            assert_eq!(newer(&v("0.3.1"), next.as_bytes(), platform), Ok(None));
        }
        let mut unsigned: Value = serde_json::from_str(&next).unwrap();
        unsigned["platforms"]["darwin-aarch64"]["signature"] = Value::String(String::new());
        assert_eq!(
            newer(
                &v("0.3.1"),
                unsigned.to_string().as_bytes(),
                "darwin-aarch64"
            ),
            Ok(None)
        );
        // An installer-specific key, as the updater also looks for, is enough.
        let mut by_installer: Value = serde_json::from_str(&next).unwrap();
        let entry = by_installer["platforms"]["darwin-aarch64"].take();
        by_installer["platforms"] = serde_json::json!({ "darwin-aarch64-app": entry });
        assert_eq!(
            newer(
                &v("0.3.1"),
                by_installer.to_string().as_bytes(),
                "darwin-aarch64"
            ),
            Ok(Some(v("0.3.2")))
        );
    }

    #[test]
    fn something_that_is_not_a_feed_is_a_failed_check() {
        for broken in [
            "",
            "<html>Service Unavailable</html>",
            "{}",
            r#"{"version": 3}"#,
            r#"{"version": "latest", "platforms": {}}"#,
            r#"{"version": "0.3.2"}"#,
        ] {
            assert!(
                newer(&v("0.3.1"), broken.as_bytes(), "darwin-aarch64").is_err(),
                "{broken:?}"
            );
        }
    }

    #[test]
    fn a_failed_check_keeps_the_last_good_answer() {
        let known = Known::default();
        known.record(&Ok(Some(v("0.3.2"))));
        known.record(&Err("offline".into()));
        assert_eq!(known.newer(), Some(v("0.3.2")));
        // A good answer of "nothing newer" does replace it: the release was pulled.
        known.record(&Ok(None));
        assert_eq!(known.newer(), None);
    }

    /// Internal builds and pinned stable builds are offered nothing. A test build (a candidate or
    /// beta), which is pinned to its release's images, is offered updates like any release.
    #[test]
    fn internal_and_pinned_stable_builds_are_never_offered_anything_and_test_builds_are() {
        assert_eq!(offered_against(&v("0.3.1"), false), Some(v("0.3.1")));
        assert_eq!(offered_against(&v("0.3.1"), true), None);
        for build in [
            "0.3.1-internal.729.g14212047",
            "0.3.4-internal.860.g3b400d2c1abc",
            "1.2.0-rc.5.internal.731.gabc123456789",
        ] {
            assert_eq!(offered_against(&v(build), false), None, "{build}");
            assert!(!test_build(&v(build)), "{build}");
        }
        for build in ["0.3.2-rc.1", "0.3.2-beta.1", "1.2.0-rc.5"] {
            for pinned in [false, true] {
                assert_eq!(
                    offered_against(&v(build), pinned),
                    Some(v(build)),
                    "{build}"
                );
            }
            assert!(test_build(&v(build)), "{build}");
        }
    }

    /// A test build reads the mirror's test channel beside the stable feeds; a stable build never
    /// does, and a distributor's own feed has no channel to read.
    #[test]
    fn a_test_build_reads_its_channel_from_the_downloads_mirror() {
        let signed: Value = serde_json::from_str(include_str!("../tauri.macos-signing.conf.json"))
            .expect("the signing overlay is JSON");
        let feeds = endpoints(Some(&signed["plugins"]["updater"])).unwrap();
        assert_eq!(
            channel_feeds(&v("1.2.0-rc.5"), &feeds)
                .iter()
                .map(reqwest::Url::as_str)
                .collect::<Vec<_>>(),
            ["https://downloads.copilotkit.ai/test/latest.json"]
        );
        for build in ["1.2.24", "1.2.25-internal.3.gabc123456789"] {
            assert!(channel_feeds(&v(build), &feeds).is_empty(), "{build}");
        }
        let theirs =
            [reqwest::Url::parse("https://updates.example.com/openbot/latest.json").unwrap()];
        assert!(channel_feeds(&v("1.2.0-rc.5"), &theirs).is_empty());
        let feed = Feed::of(&v("1.2.0-rc.5"), true, Some(&signed["plugins"]["updater"]))
            .expect("a signed test build is offered updates");
        assert_eq!(feed.endpoints, feeds, "the releases from the same feeds");
        assert_eq!(feed.channel.len(), 1);
    }

    /// The real feed, read by a test build: every newer release and test build is newer by
    /// semver precedence, the matching release included; an older one, the build itself, an
    /// internal build and build metadata are not.
    #[test]
    fn a_test_build_is_offered_any_newer_release_or_test_build_of_the_real_feed() {
        let current = v("1.2.0-rc.5");
        for newer in [
            "1.2.0-rc.6",
            "1.2.1-beta.1",
            "1.2.0",
            "1.2.24",
            "1.3.0-rc.1",
        ] {
            assert_eq!(
                super::newer(&current, real_feed_at(newer).as_bytes(), "darwin-aarch64"),
                Ok(Some(v(newer))),
                "{newer}"
            );
        }
        for not in [
            "1.2.0-rc.4",
            "1.2.0-rc.5",
            // semver orders identifiers as text: a beta comes before a candidate.
            "1.2.0-beta.9",
            "1.2.0-rc.5+mac",
            "1.1.9",
            "1.2.0-rc.6.internal.3.gabc123456789",
            "1.2.1-internal.3.gabc123456789",
        ] {
            assert_eq!(
                super::newer(&current, real_feed_at(not).as_bytes(), "darwin-aarch64"),
                Ok(None),
                "{not}"
            );
        }
        // Real semver, not string order: rc.10 is after rc.9.
        assert_eq!(
            super::newer(
                &v("1.2.0-rc.9"),
                real_feed_at("1.2.0-rc.10").as_bytes(),
                "darwin-aarch64"
            ),
            Ok(Some(v("1.2.0-rc.10")))
        );
    }

    /// The Windows installer's SemverCompare and this app order versions with this same `semver`
    /// crate. Two internal builds named only after their commits ordered by hash, so the later
    /// 4400ba02 read as older than d298debe and the installer warned against installing it. With
    /// the commit count `desktop-version.ts` puts first, the later commit is the newer build.
    #[test]
    fn internal_builds_order_by_their_commit_count_not_their_hash() {
        let earlier = v("0.3.2-internal.729.gd298debe26f2");
        let later = v("0.3.2-internal.730.g4400ba023e0c");
        assert!(later > earlier);
        assert!(v("0.3.2-internal.1000.g0123456789ab") > later);
        assert!(
            v("0.3.0-rc.1.internal.730.g4400ba023e0c") > v("0.3.0-rc.1.internal.729.gd298debe26f2")
        );
    }

    /// Built from main after 0.3.3 was released, `0.3.3-internal.860.g3b400d2c…` was a prerelease of
    /// 0.3.3 and ordered before it, so the Windows installer took the released 0.3.3 for the newer
    /// one. `desktop-version.ts` now makes it a prerelease of the next patch, which orders after the
    /// release it was built from and before every later one, here and in the installer alike.
    #[test]
    fn an_internal_build_orders_after_the_release_it_was_built_from() {
        assert!(v("0.3.3-internal.860.g3b400d2c1abc") < v("0.3.3"));
        let internal = v("0.3.4-internal.860.g3b400d2c1abc");
        assert!(internal > v("0.3.3"));
        assert!(internal > v("0.3.3-internal.860.g3b400d2c1abc"));
        for next in ["0.3.4", "0.4.0", "1.0.0"] {
            assert!(internal < v(next), "{next}");
        }
        // A candidate's internal build orders after it and before the next candidate.
        let candidate = v("0.3.0-rc.1.internal.731.gabc123456789");
        assert!(candidate > v("0.3.0-rc.1"));
        for next in ["0.3.0-rc.2", "0.3.0-rc.10", "0.3.0"] {
            assert!(candidate < v(next), "{next}");
        }
    }

    #[test]
    fn a_download_from_the_mirror_that_fails_is_tried_from_githubs_feed_and_githubs_is_not() {
        let signed: Value = serde_json::from_str(include_str!("../tauri.macos-signing.conf.json"))
            .expect("the signing overlay is JSON");
        let feeds = endpoints(Some(&signed["plugins"]["updater"])).unwrap();
        let url = |address: &str| reqwest::Url::parse(address).unwrap();
        assert_eq!(
            feed_after(
                &url("https://downloads.copilotkit.ai/releases/v1.0.0/OpenBot.app.tar.gz"),
                &feeds
            ),
            Some(url(
                "https://github.com/CopilotKit/OpenBot/releases/latest/download/latest.json"
            ))
        );
        for failed in [
            "https://github.com/CopilotKit/OpenBot/releases/download/v1.0.0/OpenBot.app.tar.gz",
            "https://example.com/OpenBot.app.tar.gz",
        ] {
            assert_eq!(feed_after(&url(failed), &feeds), None, "{failed}");
        }
    }

    #[test]
    fn the_feed_is_the_updaters_own_and_absent_without_one() {
        assert_eq!(endpoints(None), None);
        assert_eq!(endpoints(Some(&Value::Null)), None);
        let signed: Value = serde_json::from_str(include_str!("../tauri.macos-signing.conf.json"))
            .expect("the signing overlay is JSON");
        let found = endpoints(Some(&signed["plugins"]["updater"])).unwrap();
        assert_eq!(
            found.first().map(reqwest::Url::as_str),
            Some("https://downloads.copilotkit.ai/latest/latest.json")
        );
        // Plain HTTP only where the updater would also take it.
        let local = serde_json::json!({ "endpoints": ["http://127.0.0.1:9/latest.json"] });
        assert_eq!(endpoints(Some(&local)), None);
        let test_feed = serde_json::json!({
            "endpoints": ["http://127.0.0.1:9/latest.json"],
            "dangerousInsecureTransportProtocol": true
        });
        assert_eq!(endpoints(Some(&test_feed)).map(|f| f.len()), Some(1));
    }

    /// When each read of `schedule` happens over a day on a pretend clock, from launch.
    fn reads_over_a_day(schedule: Schedule) -> Vec<Duration> {
        let start = SystemTime::UNIX_EPOCH + Duration::from_secs(1_793_900_000);
        let clock = Arc::new(Mutex::new(start));
        let reads = Arc::new(Mutex::new(Vec::new()));
        let day = Duration::from_secs(24 * 60 * 60);
        watch(
            schedule,
            {
                let clock = clock.clone();
                move || *clock.lock().unwrap()
            },
            {
                let clock = clock.clone();
                move |sleep| {
                    assert!(
                        sleep <= TICK,
                        "slept {sleep:?} without looking at the clock"
                    );
                    let mut now = clock.lock().unwrap();
                    *now += sleep;
                    now.duration_since(start).unwrap() <= day
                }
            },
            {
                let clock = clock.clone();
                let reads = reads.clone();
                move || {
                    let at = clock.lock().unwrap().duration_since(start).unwrap();
                    reads.lock().unwrap().push(at);
                }
            },
        );
        let reads = reads.lock().unwrap().clone();
        reads
    }

    /**
    A day of the schedule a release runs, with its real random draws: a read at launch, then one
    every 12 to 18 minutes, each wait drawn afresh, so apps launched together drift apart. Each read
    comes when its wait is up, not at the next five-minute look at the clock.
    */
    #[test]
    fn the_feed_is_read_at_launch_and_every_15_minutes_give_or_take_a_fifth() {
        let minutes = |m: f64| Duration::from_secs_f64(m * 60.0);
        let reads = reads_over_a_day(Schedule::new(EVERY));
        assert_eq!(reads.first(), Some(&Duration::ZERO), "a read at launch");
        let waits: Vec<Duration> = reads.windows(2).map(|pair| pair[1] - pair[0]).collect();
        assert!(
            (79..=120).contains(&waits.len()),
            "{} waits between reads in a day, where 12 to 18 minutes each makes 79 to 120",
            waits.len()
        );
        for wait in &waits {
            assert!(
                (minutes(12.0)..=minutes(18.0)).contains(wait),
                "a wait of {wait:?}, outside 12 to 18 minutes"
            );
        }
        let shortest = waits.iter().min().unwrap();
        let longest = waits.iter().max().unwrap();
        assert!(
            *longest - *shortest > minutes(3.0),
            "the waits barely vary ({shortest:?} to {longest:?}), so apps launched together stay together"
        );
        let mean = waits.iter().sum::<Duration>() / waits.len() as u32;
        assert!(
            (minutes(14.0)..=minutes(16.0)).contains(&mean),
            "the waits average {mean:?}, not about 15 minutes"
        );
    }

    /// The draw sets the wait: the shortest and longest draws are 12 and 18 minutes exactly, and the
    /// test feed's fixed schedule never strays from its interval.
    #[test]
    fn each_wait_is_the_interval_scaled_by_its_draw() {
        let start = SystemTime::UNIX_EPOCH + Duration::from_secs(1_793_900_000);
        let minutes = |m: u64| start + Duration::from_secs(m * 60);
        let draws = Arc::new(Mutex::new(vec![0.0, 1.0, f64::NAN].into_iter()));
        let mut schedule = Schedule::rolled(EVERY, JITTER, {
            let draws = draws.clone();
            move || draws.lock().unwrap().next().unwrap()
        });
        assert!(schedule.due(minutes(0)));
        assert!(!schedule.due(minutes(11)));
        assert!(schedule.due(minutes(12)));
        assert!(!schedule.due(minutes(29)));
        assert!(schedule.due(minutes(30)));
        // A draw that is no number waits the interval itself.
        assert_eq!(schedule.until_due(minutes(30)), EVERY);

        let mut fixed = Schedule::fixed(TICK);
        assert!(fixed.due(minutes(0)));
        assert!(!fixed.due(minutes(4)));
        assert!(fixed.due(minutes(5)));
    }

    /// The lid shut for a day and a half: one read on waking, not a hundred to catch up, and the next
    /// within a wait after that.
    #[test]
    fn a_mac_that_slept_through_a_read_makes_it_up_once_on_waking() {
        let start = SystemTime::UNIX_EPOCH + Duration::from_secs(1_793_900_000);
        let minutes = |m: u64| start + Duration::from_secs(m * 60);
        let mut schedule = Schedule::new(EVERY);
        assert!(schedule.due(minutes(0)));
        assert!(!schedule.due(minutes(11)));
        let woke = 36 * 60;
        assert!(schedule.due(minutes(woke)));
        assert!(!schedule.due(minutes(woke) + TICK));
        assert!(!schedule.due(minutes(woke + 11)));
        assert!(schedule.due(minutes(woke + 18)));
        // A clock set back reads at once rather than waiting for the old time to come round again.
        assert!(schedule.due(minutes(20 * 60)));
        assert!(!schedule.due(minutes(20 * 60 + 11)));
    }

    #[test]
    fn closing_the_offer_lasts_until_a_newer_version_comes_out() {
        let config = crate::test_support::temp_root("app-update-dismissed");
        let known = Known::default();
        known.record(&Ok(Some(v("0.3.2"))));
        let shown = |known: &Known| status(known, &v("0.3.1"), Some(&config), true, false).version;
        assert_eq!(shown(&known).as_deref(), Some("0.3.2"));

        dismiss(&config, &v("0.3.2"), None).unwrap();
        assert_eq!(shown(&known), None);
        // Kept on disk, so a reload or a restart reads the same answer.
        assert_eq!(
            dismissed(&config).map(|closed| closed.version),
            Some(v("0.3.2"))
        );
        let restarted = Known::default();
        restarted.record(&Ok(Some(v("0.3.2"))));
        assert_eq!(shown(&restarted), None);

        known.record(&Ok(Some(v("0.3.3"))));
        assert_eq!(shown(&known).as_deref(), Some("0.3.3"));

        // A page that had not caught up closing 0.3.2 again does not undo closing 0.3.3.
        dismiss(&config, &v("0.3.3"), None).unwrap();
        dismiss(&config, &v("0.3.2"), None).unwrap();
        assert_eq!(
            dismissed(&config).map(|closed| closed.version),
            Some(v("0.3.3"))
        );
        assert_eq!(shown(&known), None);
        let _ = std::fs::remove_dir_all(&config);
    }

    /**
    Not now on a version means nothing downloads for it in the background either: not after a
    restart, and not when the next scheduled read names it again. It is got ready again when the
    feed names a newer version, or when this person checks for updates and is told of it, until
    they say Not now to it again.
    */
    #[test]
    fn a_version_closed_with_not_now_is_not_got_ready_in_the_background() {
        let config = crate::test_support::temp_root("app-update-not-now");
        let known = Known::default();
        known.record(&Ok(Some(v("0.3.2"))));
        assert_eq!(known.to_get_ready(Some(&config)), Some(v("0.3.2")));

        known.close(&config, &v("0.3.2")).unwrap();
        assert_eq!(known.to_get_ready(Some(&config)), None);
        // The scheduled read names it again: still closed.
        known.record(&Ok(Some(v("0.3.2"))));
        assert_eq!(known.to_get_ready(Some(&config)), None);
        let restarted = Known::default();
        restarted.record(&Ok(Some(v("0.3.2"))));
        assert_eq!(restarted.to_get_ready(Some(&config)), None);

        // Check for updates, which names it even though it was closed: it is got ready.
        let (url, server) = serve(vec![(200, feed_for_this_machine("0.3.2"))]);
        let feed = Feed::of(&v("0.3.1"), false, Some(&release_updater(&url)));
        let asks = known.asks();
        assert!(matches!(
            ask(feed.as_ref(), &v("0.3.1"), &known),
            Ok(Asked::Available { .. })
        ));
        server.join().unwrap();
        assert_eq!(known.asks(), asks + 1);
        assert_eq!(known.to_get_ready(Some(&config)), Some(v("0.3.2")));
        // Not now in that answer's prompt closes it again.
        known.close(&config, &v("0.3.2")).unwrap();
        assert_eq!(known.to_get_ready(Some(&config)), None);

        // A newer version than the one closed is got ready.
        known.record(&Ok(Some(v("0.3.3"))));
        assert_eq!(known.to_get_ready(Some(&config)), Some(v("0.3.3")));
        let _ = std::fs::remove_dir_all(&config);
    }

    #[test]
    fn an_install_under_way_stays_on_screen_and_reports_progress() {
        let config = crate::test_support::temp_root("app-update-installing");
        let known = Known::default();
        known.record(&Ok(Some(v("0.3.2"))));
        dismiss(&config, &v("0.3.2"), None).unwrap();
        known.begin_install();
        known.downloaded(50, Some(200));
        known.downloaded(50, None);
        let shown = status(&known, &v("0.3.1"), Some(&config), true, false);
        assert_eq!(shown.version.as_deref(), Some("0.3.2"));
        assert_eq!(
            shown.installing,
            Some(Installing {
                downloaded: 100,
                total: Some(200),
                restarting: false
            })
        );
        known.restarting();
        assert!(status(&known, &v("0.3.1"), Some(&config), true, false)
            .installing
            .is_some_and(|i| i.restarting));
        known.end_install();
        assert_eq!(
            status(&known, &v("0.3.1"), Some(&config), true, false).version,
            None
        );
        let _ = std::fs::remove_dir_all(&config);
    }

    /// The page says how ready the offered version is, and only of that version: a newer one the
    /// feed names since starts again from nothing.
    #[test]
    fn the_offer_says_how_ready_the_offered_version_is() {
        let known = Known::default();
        known.record(&Ok(Some(v("0.3.2"))));
        assert_eq!(status(&known, &v("0.3.1"), None, true, false).ready, None);
        known.readying(
            &v("0.3.2"),
            Readiness::Preparing {
                done: 40,
                total: 100,
            },
        );
        let shown = status(&known, &v("0.3.1"), None, true, false);
        assert_eq!(
            shown.ready,
            Some(Readiness::Preparing {
                done: 40,
                total: 100
            })
        );
        assert_eq!(
            serde_json::to_value(&shown).unwrap()["ready"],
            serde_json::json!({"state": "preparing", "done": 40, "total": 100})
        );
        known.readying(&v("0.3.2"), Readiness::Ready);
        assert_eq!(
            serde_json::to_value(status(&known, &v("0.3.1"), None, true, false)).unwrap()["ready"],
            serde_json::json!({"state": "ready"})
        );
        known.record(&Ok(Some(v("0.3.3"))));
        assert_eq!(status(&known, &v("0.3.1"), None, true, false).ready, None);
        known.not_ready();
        assert_eq!(known.readiness(&v("0.3.2")), None);
    }

    /// The test feed is for internal builds only: a stable or candidate build never reads it,
    /// whatever its environment says, and an internal build reads it only when it is set.
    #[test]
    fn only_an_internal_build_reads_the_test_feed() {
        let set = |name: &str| (name == TEST_FEED).then(|| "C:\\OpenBotTestFeed".into());
        for build in ["1.0.1", "1.0.0", "1.0.1-rc.2", "1.0.1-beta.1"] {
            assert_eq!(test_feed(&v(build), set), None, "{build}");
        }
        for build in [
            "1.0.1-internal.731.gabc123456789",
            "1.0.1-rc.2.internal.731.gabc123456789",
        ] {
            assert_eq!(
                test_feed(&v(build), set),
                Some(std::path::PathBuf::from("C:\\OpenBotTestFeed")),
                "{build}"
            );
        }
        let internal = v("1.0.1-internal.731.gabc123456789");
        assert_eq!(test_feed(&internal, |_| None), None);
        assert_eq!(test_feed(&internal, |_| Some("".into())), None);
    }

    /// A test feed offers the build its `latest.json` names when it is a later build, by the
    /// commit count an internal version carries, and says what is wrong with one it cannot read.
    #[test]
    fn a_test_feed_offers_a_later_internal_build() {
        let folder = crate::test_support::temp_root("app-update-test-feed");
        std::fs::create_dir_all(&folder).unwrap();
        let running = v("1.0.1-internal.731.gabc123456789");
        assert!(test_newer(&running, &folder)
            .unwrap_err()
            .contains("could not read"));
        std::fs::write(
            folder.join("latest.json"),
            r#"{"version": "1.0.1-internal.735.gdef123456789"}"#,
        )
        .unwrap();
        assert_eq!(
            test_newer(&running, &folder),
            Ok(Some(v("1.0.1-internal.735.gdef123456789")))
        );
        assert_eq!(
            test_newer(&v("1.0.1-internal.735.gdef123456789"), &folder),
            Ok(None)
        );
        assert_eq!(
            test_newer(&v("1.0.1-internal.740.g0123456789ab"), &folder),
            Ok(None)
        );
        std::fs::write(folder.join("latest.json"), "{}").unwrap();
        assert!(test_newer(&running, &folder)
            .unwrap_err()
            .contains("names no version"));
        std::fs::remove_dir_all(folder).unwrap();
    }

    /// A one-shot HTTP server on 127.0.0.1 answering each request with the next of `answers`.
    fn serve(answers: Vec<(u16, String)>) -> (reqwest::Url, std::thread::JoinHandle<usize>) {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let url = reqwest::Url::parse(&format!(
            "http://127.0.0.1:{}/latest/latest.json",
            listener.local_addr().unwrap().port()
        ))
        .unwrap();
        let server = std::thread::spawn(move || {
            let mut served = 0;
            for (status, body) in answers {
                let (mut stream, _) = listener.accept().unwrap();
                let mut request = [0u8; 4096];
                let _ = std::io::Read::read(&mut stream, &mut request);
                write!(
                    stream,
                    "HTTP/1.1 {status} X\r\ncontent-type: application/json\r\ncontent-length: {}\r\nconnection: close\r\n\r\n{body}",
                    body.len()
                )
                .unwrap();
                served += 1;
            }
            served
        });
        (url, server)
    }

    /// The real read, over real HTTP, of the real feed with a newer version.
    #[test]
    fn reading_a_feed_over_http_finds_the_newer_release() {
        let (url, server) = serve(vec![(200, real_feed_at("0.3.2"))]);
        assert_eq!(
            check(&v("0.3.1"), &[url], "darwin-aarch64"),
            Ok(Some(v("0.3.2")))
        );
        assert_eq!(server.join().unwrap(), 1);
    }

    /// As the updater does: an address that answers with an error, or with something that is not a
    /// feed, gives way to the next; with none left the check fails and changes nothing.
    #[test]
    fn a_failing_address_gives_way_to_the_next() {
        let (down, down_server) = serve(vec![(503, "<html>down</html>".into())]);
        let (broken, broken_server) = serve(vec![(200, "<html>captive portal</html>".into())]);
        let (good, good_server) = serve(vec![(200, real_feed_at("0.3.2"))]);
        assert_eq!(
            check(&v("0.3.1"), &[down, broken, good], "darwin-aarch64"),
            Ok(Some(v("0.3.2")))
        );
        for server in [down_server, broken_server, good_server] {
            assert_eq!(server.join().unwrap(), 1);
        }
        let (only, only_server) = serve(vec![(404, "not found".into())]);
        assert!(check(&v("0.3.1"), &[only], "darwin-aarch64").is_err());
        only_server.join().unwrap();
    }

    /// The updater block a signed Windows release ships (`tauri.windows-signing.conf.json`), read
    /// from `url` instead, as the updater's own local test feed switch allows.
    fn release_updater(url: &reqwest::Url) -> Value {
        let mut overlay: Value =
            serde_json::from_str(include_str!("../tauri.windows-signing.conf.json")).unwrap();
        let mut block = overlay["plugins"]["updater"].take();
        block["endpoints"] = serde_json::json!([url.as_str()]);
        block["dangerousInsecureTransportProtocol"] = Value::Bool(true);
        block
    }

    /// A release's feed at `version` with a signed archive for the machine running the test.
    fn feed_for_this_machine(version: &str) -> String {
        let mut feed: Value = serde_json::from_str(NEXT_WITH_WINDOWS).unwrap();
        feed["version"] = Value::String(version.into());
        let entry = feed["platforms"]["windows-x86_64"].clone();
        feed["platforms"][platform().unwrap()] = entry;
        feed.to_string()
    }

    /// The signed releases carry the updater, so a check asked for on one reads the real feed, the
    /// downloads mirror first. The setup window's check used to ask a separate mechanism that
    /// release builds do not carry, and said updates were not configured.
    #[test]
    fn a_signed_release_is_offered_updates_from_the_downloads_mirror() {
        for overlay in [
            include_str!("../tauri.windows-signing.conf.json"),
            include_str!("../tauri.macos-signing.conf.json"),
        ] {
            let overlay: Value = serde_json::from_str(overlay).unwrap();
            let feed = Feed::of(&v("0.3.2"), false, Some(&overlay["plugins"]["updater"]))
                .expect("a signed release is offered updates");
            assert_eq!(feed.current, v("0.3.2"));
            assert_eq!(
                feed.endpoints.first().map(reqwest::Url::as_str),
                Some("https://downloads.copilotkit.ai/latest/latest.json")
            );
            assert_eq!(Some(feed.platform), platform());
        }
    }

    #[test]
    fn asked_on_the_newest_release_it_says_it_is_up_to_date() {
        let (url, server) = serve(vec![(200, feed_for_this_machine("0.3.2"))]);
        let known = Known::default();
        let feed = Feed::of(&v("0.3.2"), false, Some(&release_updater(&url)));
        assert_eq!(
            ask(feed.as_ref(), &v("0.3.2"), &known),
            Ok(Asked::UpToDate {
                current: "0.3.2".into()
            })
        );
        assert_eq!(server.join().unwrap(), 1);
        assert_eq!(known.newer(), None);
    }

    /// Asked for, a newer version is named even after this person closed the banner on it. The
    /// answer is kept, so the banner agrees from then on.
    #[test]
    fn asked_on_an_older_release_it_offers_the_newer_one_even_if_closed_before() {
        let config = crate::test_support::temp_root("app-update-asked");
        dismiss(&config, &v("0.3.3"), None).unwrap();
        let (url, server) = serve(vec![(200, feed_for_this_machine("0.3.3"))]);
        let known = Known::default();
        let feed = Feed::of(&v("0.3.2"), false, Some(&release_updater(&url)));
        assert_eq!(
            ask(feed.as_ref(), &v("0.3.2"), &known),
            Ok(Asked::Available {
                version: "0.3.3".into(),
                current: "0.3.2".into(),
                ready: None,
            })
        );
        server.join().unwrap();
        assert_eq!(known.newer(), Some(v("0.3.3")));
        // The banner still keeps the person's close.
        assert_eq!(
            status(&known, &v("0.3.2"), Some(&config), true, false).version,
            None
        );
        let _ = std::fs::remove_dir_all(&config);
    }

    /// A native stable release compiles in its own release's images (its engines run only from
    /// them) and keeps its updater: each update is the next release's app with that release's
    /// images. Only a stock build is held to no updates by a compiled pin.
    #[test]
    fn a_native_stable_build_with_compiled_images_is_still_offered_updates() {
        let url = reqwest::Url::parse("http://127.0.0.1:9/latest.json").unwrap();
        let release = release_updater(&url);
        let native = Feed::of(&v("0.3.2"), held_by_pin(true, true), Some(&release));
        assert_eq!(native.map(|feed| feed.current), Some(v("0.3.2")));
        assert_eq!(
            Feed::of(&v("0.3.2"), held_by_pin(true, false), Some(&release)),
            None
        );
        assert!(!held_by_pin(false, true));
        assert!(!held_by_pin(false, false));
    }

    /// Internal builds, and builds without the updater (every test build signed before they
    /// carried it, rc.5 among them), say so, and never read a feed.
    #[test]
    fn a_build_offered_no_updates_says_so_without_reading_anything() {
        let url = reqwest::Url::parse("http://127.0.0.1:9/latest.json").unwrap();
        let release = release_updater(&url);
        assert_eq!(Feed::of(&v("0.3.2"), false, None), None);
        assert_eq!(Feed::of(&v("0.3.2"), true, Some(&release)), None);
        assert_eq!(Feed::of(&v("1.2.0-rc.5"), true, None), None);
        for build in [
            "0.3.2-internal.731.gabc1234",
            "0.3.3-rc.1.internal.2.gabc123456789",
        ] {
            assert_eq!(Feed::of(&v(build), false, Some(&release)), None, "{build}");
        }
        assert_eq!(
            ask(None, &v("0.3.2-internal.731.gabc1234"), &Known::default()),
            Ok(Asked::NotOffered {
                current: "0.3.2-internal.731.gabc1234".into()
            })
        );
    }

    /// The setup window reads `updatesItself` before anybody checks, so a build that never updates
    /// itself says so up front and never promises updates.
    #[test]
    fn the_status_says_whether_this_build_updates_itself() {
        let internal = v("0.3.2-internal.731.gabc1234");
        let fixed = status(&Known::default(), &internal, None, false, false);
        assert_eq!(
            serde_json::to_value(&fixed).unwrap(),
            serde_json::json!({
                "version": null,
                "current": "0.3.2-internal.731.gabc1234",
                "installing": null,
                "updatesItself": false,
                "ready": null,
                "movesFirst": false,
                "restartToUpdate": false,
            })
        );
        let release = status(&Known::default(), &v("0.3.2"), None, true, false);
        assert_eq!(
            serde_json::to_value(&release).unwrap()["updatesItself"],
            serde_json::json!(true)
        );
        // Open from its disk image, Update and restart asks to move to Applications first.
        let on_image = status(&Known::default(), &v("0.3.2"), None, true, true);
        assert_eq!(
            serde_json::to_value(&on_image).unwrap()["movesFirst"],
            serde_json::json!(true)
        );
    }

    /// A feed that can't be read is said to whoever asked, and the last good answer stands.
    #[test]
    fn a_check_that_fails_says_so_and_keeps_the_last_answer() {
        let (url, server) = serve(vec![(503, "<html>down</html>".into())]);
        let known = Known::default();
        known.record(&Ok(Some(v("0.3.3"))));
        let feed = Feed::of(&v("0.3.2"), false, Some(&release_updater(&url)));
        let asked = ask(feed.as_ref(), &v("0.3.2"), &known);
        assert!(asked.is_err());
        server.join().unwrap();
        assert_eq!(known.newer(), Some(v("0.3.3")));
        assert_eq!(prompt(&asked).title, "OpenBot couldn't check for updates");
    }

    #[test]
    fn asked_while_an_update_downloads_it_says_so() {
        let known = Known::default();
        known.record(&Ok(Some(v("0.3.3"))));
        known.begin_install();
        // No feed is read: the address answers nothing.
        let url = reqwest::Url::parse("http://127.0.0.1:9/latest.json").unwrap();
        let feed = Feed::of(&v("0.3.2"), false, Some(&release_updater(&url)));
        assert_eq!(
            ask(feed.as_ref(), &v("0.3.2"), &known),
            Ok(Asked::Installing {
                version: "0.3.3".into(),
                current: "0.3.2".into()
            })
        );
    }

    /// The page reads `found`, in the words the setup window's TypeScript names.
    #[test]
    fn a_check_reads_as_the_page_expects() {
        let as_json = |asked: Asked| serde_json::to_value(asked).unwrap();
        assert_eq!(
            as_json(Asked::Available {
                version: "0.3.3".into(),
                current: "0.3.2".into(),
                ready: None,
            }),
            serde_json::json!({"found": "available", "version": "0.3.3", "current": "0.3.2", "ready": null})
        );
        assert_eq!(
            as_json(Asked::UpToDate {
                current: "0.3.2".into()
            }),
            serde_json::json!({"found": "upToDate", "current": "0.3.2"})
        );
        assert_eq!(
            as_json(Asked::NotOffered {
                current: "0.3.2".into()
            }),
            serde_json::json!({"found": "notOffered", "current": "0.3.2"})
        );
    }

    /// The release feed GitHub serves for `version`, as the real ones are (the 1.2.10 feed on
    /// 2026-12-11 named its version, `pub_date` and a signed archive per platform): the real feed
    /// with its version and date changed, and a signed archive for the machine running the test.
    fn release_feed_at(version: &str, published: &str) -> String {
        let mut feed: Value = serde_json::from_str(&feed_for_this_machine(version)).unwrap();
        feed["pub_date"] = Value::String(published.into());
        feed.to_string()
    }

    /// The feeds on 127.0.0.1, answering as the real ones do: the mirror's `latest/latest.json`
    /// and GitHub's `releases/latest/download/latest.json` with the Latest release, GitHub's
    /// `releases/download/v<release>/latest.json` with each release's own, and 404 for anything
    /// else, as GitHub answers for a release it does not have. Every path asked, in order.
    struct Feeds {
        base: String,
        releases: Arc<Mutex<Vec<(String, String)>>>,
        /// The test channel's newest build, at the mirror's `test/latest.json`; 404 until one is cut.
        channel: Arc<Mutex<Option<String>>>,
        asked: Arc<Mutex<Vec<String>>>,
    }

    impl Feeds {
        fn start() -> Self {
            let listener = TcpListener::bind("127.0.0.1:0").unwrap();
            let base = format!("http://127.0.0.1:{}", listener.local_addr().unwrap().port());
            let releases: Arc<Mutex<Vec<(String, String)>>> = Arc::default();
            let channel: Arc<Mutex<Option<String>>> = Arc::default();
            let asked: Arc<Mutex<Vec<String>>> = Arc::default();
            let (serving, testing, seen) = (releases.clone(), channel.clone(), asked.clone());
            std::thread::spawn(move || {
                for stream in listener.incoming() {
                    let Ok(mut stream) = stream else { return };
                    let mut request = [0u8; 4096];
                    let read = std::io::Read::read(&mut stream, &mut request).unwrap_or(0);
                    let head = String::from_utf8_lossy(&request[..read]).into_owned();
                    let path = head
                        .split_whitespace()
                        .nth(1)
                        .unwrap_or_default()
                        .to_owned();
                    seen.lock().unwrap().push(path.clone());
                    let releases = serving.lock().unwrap().clone();
                    // A prerelease is never the Latest release.
                    let latest = releases
                        .iter()
                        .rev()
                        .find(|(tag, _)| !tag.contains('-'))
                        .map(|(_, feed)| feed.clone());
                    let body = match path.as_str() {
                        "/latest/latest.json" | "/releases/latest/download/latest.json" => latest,
                        "/test/latest.json" => testing.lock().unwrap().clone(),
                        _ => releases
                            .iter()
                            .find(|(tag, _)| {
                                path == format!("/releases/download/{tag}/latest.json")
                            })
                            .map(|(_, feed)| feed.clone()),
                    };
                    let (status, body) = match body {
                        Some(body) => ("200 OK", body),
                        None => ("404 Not Found", "Not Found".to_owned()),
                    };
                    let _ = write!(
                        stream,
                        "HTTP/1.1 {status}\r\ncontent-type: application/json\r\ncontent-length: {}\r\nconnection: close\r\n\r\n{body}",
                        body.len()
                    );
                }
            });
            Self {
                base,
                releases,
                channel,
                asked,
            }
        }

        /// The test build `version` is cut on `published`: a GitHub prerelease with its own
        /// `releases/download/v<version>/latest.json`, never Latest, and the newest build on the
        /// mirror's test channel.
        fn cut(&self, version: &str, published: &str) {
            let feed = release_feed_at(version, published);
            self.releases
                .lock()
                .unwrap()
                .insert(0, (format!("v{version}"), feed.clone()));
            *self.channel.lock().unwrap() = Some(feed);
        }

        /// `version` is published on `published`, and is the Latest release from now on.
        fn publish(&self, version: &str, published: &str) {
            self.releases
                .lock()
                .unwrap()
                .push((format!("v{version}"), release_feed_at(version, published)));
        }

        /// `version` is built and signed, its own `releases/download/v<version>/latest.json` up,
        /// and not the Latest release: a release before it is proven and made Latest.
        fn stage(&self, version: &str, published: &str) {
            self.releases.lock().unwrap().insert(
                0,
                (format!("v{version}"), release_feed_at(version, published)),
            );
        }

        /// The feed of a build at `current`, configured as a signed release is: the mirror first,
        /// then GitHub, both here.
        fn feed(&self, current: &str) -> Feed {
            let mut block: Value =
                serde_json::from_str(include_str!("../tauri.windows-signing.conf.json")).unwrap();
            let mut updater = block["plugins"]["updater"].take();
            updater["endpoints"] = serde_json::json!([
                format!("{}/latest/latest.json", self.base),
                format!("{}/releases/latest/download/latest.json", self.base),
            ]);
            updater["dangerousInsecureTransportProtocol"] = Value::Bool(true);
            Feed::of(&v(current), false, Some(&updater)).unwrap()
        }

        fn asked(&self) -> Vec<String> {
            std::mem::take(&mut *self.asked.lock().unwrap())
        }
    }

    /// What the company's OpenBot at `openbot` says it runs, asked as the shell asks it
    /// (`desktop_connected::refresh_company_release`): getPerson in the person's own organization,
    /// with the app's own sign-in there.
    fn ask_release(
        openbot: &crate::connected::fake_openbot::FakeOpenBot,
        session: &Arc<crate::connected::sign_in::Session>,
    ) -> Option<Version> {
        let api = crate::move_to_cloud::Api::open(
            &openbot.address(),
            Box::new(crate::move_to_cloud::SignedIn(session.clone())),
            crate::move_to_cloud::their_own_organization,
        )
        .unwrap();
        let (_, said) = api.account_and_version().unwrap();
        said.as_deref().and_then(server_release)
    }

    /**
    The admin upgrades the company's OpenBot past this app: the update the person closed while the
    server was on the release before is offered again, through the real getPerson and the real
    feeds. Closing it again holds, until the server moves again. Before, Not now held until a newer
    app came out, whatever the server did.
    */
    #[test]
    fn an_app_older_than_its_upgraded_server_is_offered_the_update_again_after_closing_it() {
        use crate::connected::fake_openbot::{FakeOpenBot, Shape};
        let config = crate::test_support::temp_root("app-update-follows-server");
        let feeds = Feeds::start();
        feeds.publish("1.2.10", "2026-12-03T23:58:32Z");
        feeds.publish("1.2.12", "2026-12-05T18:02:11Z");
        feeds.publish("1.2.18", "2026-12-11T16:33:24Z");
        let openbot = FakeOpenBot::start(Shape::Current);
        openbot.runs(Some("v1.2.10"));
        let session = Arc::new(openbot.sign_in(crate::connected::credentials::in_memory()));

        let current = v("1.2.8");
        let feed = feeds.feed("1.2.8");
        let known = Known::default();
        let read = |known: &Known| {
            known.follow(&current, ask_release(&openbot, &session));
            known.read(&feed).unwrap();
            assert!(!known.read_is_stale());
        };
        let shown = |known: &Known| status(known, &current, Some(&config), true, false).version;

        read(&known);
        assert_eq!(known.server(), Some(v("1.2.10")));
        // The Latest release, inside the server's window: offered as it is to everyone.
        assert_eq!(shown(&known).as_deref(), Some("1.2.18"));
        assert_eq!(known.install_from(), None);
        known.close(&config, &v("1.2.18")).unwrap();
        assert_eq!(shown(&known), None);
        assert_eq!(known.to_get_ready(Some(&config)), None);

        // The admin upgrades the server. Once the app has heard, what it offered was read against
        // the release before, until it reads again.
        openbot.runs(Some("v1.2.12"));
        known.follow(&current, ask_release(&openbot, &session));
        assert!(known.read_is_stale());
        read(&known);
        assert_eq!(shown(&known).as_deref(), Some("1.2.18"), "offered again");
        assert_eq!(known.to_get_ready(Some(&config)), Some(v("1.2.18")));
        // A restart reads the same: the close is on disk beside the server's release then.
        let restarted = Known::default();
        read(&restarted);
        assert_eq!(shown(&restarted).as_deref(), Some("1.2.18"));

        // Closed again on the new release: it holds while the server stays there.
        known.close(&config, &v("1.2.18")).unwrap();
        read(&known);
        assert_eq!(shown(&known), None);
        // An app at or past its server is not brought back by the server moving.
        let elsewhere = crate::test_support::temp_root("app-update-caught-up");
        dismiss(&elsewhere, &v("1.2.18"), Some(&v("1.2.10"))).unwrap();
        let caught_up = Known::default();
        let at_server = v("1.2.12");
        caught_up.follow(&at_server, ask_release(&openbot, &session));
        caught_up.record_offer(&feeds.feed("1.2.12").offer(caught_up.server().as_ref()));
        assert_eq!(caught_up.newer(), Some(v("1.2.18")));
        assert_eq!(
            status(&caught_up, &at_server, Some(&elsewhere), true, false).version,
            None
        );
        let _ = std::fs::remove_dir_all(&config);
        let _ = std::fs::remove_dir_all(&elsewhere);
    }

    /**
    A company's OpenBot more than 12 months behind the Latest release: an app older than it is
    offered the server's own release, read from that release's own signed feed, and the updater is
    pointed there; an app at or past it is offered nothing. Inside the window the Latest is offered,
    newer than the server, as the leaders do. Before, the Latest was offered whatever the server ran.
    */
    #[test]
    fn a_latest_release_outside_the_servers_window_gives_way_to_the_servers_own() {
        use crate::connected::fake_openbot::{FakeOpenBot, Shape};
        let feeds = Feeds::start();
        feeds.publish("1.2.8", "2025-11-20T09:00:00Z");
        feeds.publish("1.2.10", "2025-12-01T10:00:00Z");
        feeds.publish("1.2.14", "2026-06-01T10:00:00Z");
        feeds.publish("1.2.18", "2026-12-11T16:33:24Z");
        let openbot = FakeOpenBot::start(Shape::Current);
        openbot.runs(Some("v1.2.10"));
        let session = Arc::new(openbot.sign_in(crate::connected::credentials::in_memory()));
        let server = ask_release(&openbot, &session);
        assert_eq!(server, Some(v("1.2.10")));

        // 1.2.18 came out 375 days after 1.2.10: outside its window.
        let older = feeds.feed("1.2.8");
        let offer = older.offer(server.as_ref()).unwrap().unwrap();
        assert_eq!(offer.version, v("1.2.10"));
        let from = format!("{}/releases/download/v1.2.10/latest.json", feeds.base);
        assert_eq!(
            offer.from.as_ref().map(reqwest::Url::as_str),
            Some(from.as_str())
        );
        assert_eq!(
            feeds.asked(),
            [
                "/latest/latest.json",
                "/releases/download/v1.2.10/latest.json"
            ]
        );
        let known = Known::default();
        known.record_offer(&Ok(Some(offer)));
        assert_eq!(known.install_from().map(String::from), Some(from));

        // At or past the server: nothing past it.
        for current in ["1.2.10", "1.2.14"] {
            assert_eq!(
                feeds.feed(current).offer(server.as_ref()),
                Ok(None),
                "{current}"
            );
        }

        // A server inside the window of the Latest: the Latest, though newer than the server.
        openbot.runs(Some("v1.2.14"));
        let server = ask_release(&openbot, &session);
        let offer = feeds
            .feed("1.2.10")
            .offer(server.as_ref())
            .unwrap()
            .unwrap();
        assert_eq!((offer.version, offer.from), (v("1.2.18"), None));
        let offer = feeds
            .feed("1.2.14")
            .offer(server.as_ref())
            .unwrap()
            .unwrap();
        assert_eq!(offer.version, v("1.2.18"), "an app newer than its server");

        // A release the feeds have no feed for bounds the app to nothing past it.
        openbot.runs(Some("v1.2.9"));
        let server = ask_release(&openbot, &session);
        assert_eq!(feeds.feed("1.2.8").offer(server.as_ref()), Ok(None));

        // No server that bounds it (OpenBot Cloud, this computer's own OpenBot, a candidate or a
        // server that names no release): the Latest, from this build's own feeds, as before.
        for said in [None, Some("v1.3.0-rc.2"), Some("internal")] {
            openbot.runs(said);
            let server = ask_release(&openbot, &session);
            assert_eq!(server, None, "{said:?}");
            let offer = feeds.feed("1.2.8").offer(None).unwrap().unwrap();
            assert_eq!((offer.version, offer.from), (v("1.2.18"), None));
        }
    }

    /**
    The company's OpenBot updated to a release that is signed but not yet the Latest (as OpenBot
    Cloud was on 1.2.23 for a while on 15 December 2026, before 1.2.23 was proven and made Latest):
    the app is never offered, and never gets ready, a version past the published Latest. The
    server's release only ever holds an offer back; it never names one. Its release's own feed is
    not even read.
    */
    #[test]
    fn a_server_ahead_of_the_latest_release_never_brings_the_app_past_the_latest() {
        use crate::connected::fake_openbot::{FakeOpenBot, Shape};
        let feeds = Feeds::start();
        feeds.publish("1.2.21", "2026-12-12T10:00:00Z");
        feeds.publish("1.2.22", "2026-12-14T10:00:00Z");
        feeds.stage("1.2.23", "2026-12-15T21:00:00Z");
        let openbot = FakeOpenBot::start(Shape::Current);
        openbot.runs(Some("v1.2.23"));
        let session = Arc::new(openbot.sign_in(crate::connected::credentials::in_memory()));
        let server = ask_release(&openbot, &session);
        assert_eq!(server, Some(v("1.2.23")));

        let offer = feeds
            .feed("1.2.21")
            .offer(server.as_ref())
            .unwrap()
            .unwrap();
        assert_eq!((offer.version, offer.from), (v("1.2.22"), None));
        assert_eq!(feeds.feed("1.2.22").offer(server.as_ref()), Ok(None));
        let known = Known::default();
        known.follow(&v("1.2.22"), server.clone());
        known.read(&feeds.feed("1.2.22")).unwrap();
        assert_eq!(known.newer(), None);
        assert_eq!(known.to_get_ready(None), None);
        assert!(
            !feeds
                .asked()
                .iter()
                .any(|path| path.contains("/releases/download/v1.2.23/")),
            "the staged release's own feed was read"
        );
    }

    /**
    OpenBot Desktop 1.2.0-rc.5 never updated: a test build was offered nothing, so it ran on while
    1.2.0 through 1.2.24 shipped. A test build is now offered the newest of its own channel and the
    releases, as Chrome Beta, VS Code Insiders, Slack's beta and electron-updater's prerelease apps
    are, through the real feeds on 127.0.0.1; and a stable build still never sees the channel.
    */
    #[test]
    fn a_test_build_is_offered_the_newest_of_its_channel_and_the_releases() {
        let feeds = Feeds::start();
        feeds.publish("1.1.9", "2026-11-20T06:00:00Z");
        feeds.cut("1.2.0-rc.5", "2026-11-25T06:00:00Z");
        let rc5 = feeds.feed("1.2.0-rc.5");

        // The test channel names rc.5 itself, and the Latest release is older: nothing.
        assert_eq!(rc5.offer(None), Ok(None));
        feeds.asked();

        // The next candidate: offered, and installed from the channel's feed alone.
        feeds.cut("1.2.0-rc.6", "2026-11-26T06:00:00Z");
        let channel = format!("{}/test/latest.json", feeds.base);
        let offer = rc5.offer(None).unwrap().unwrap();
        assert_eq!(offer.version, v("1.2.0-rc.6"));
        assert_eq!(
            offer.from.as_ref().map(reqwest::Url::as_str),
            Some(channel.as_str())
        );

        // The release it was a candidate for: newer than every candidate of it.
        feeds.publish("1.2.0", "2026-11-28T06:00:00Z");
        let offer = rc5.offer(None).unwrap().unwrap();
        assert_eq!((offer.version, offer.from), (v("1.2.0"), None));

        // Weeks of releases later, as on 16 December 2026: the newest release, from the stable
        // feeds, which the updater reads as it does for every release.
        feeds.publish("1.2.16", "2026-12-11T04:50:40Z");
        feeds.publish("1.2.24", "2026-12-16T20:05:56Z");
        feeds.asked();
        let offer = rc5.offer(None).unwrap().unwrap();
        assert_eq!((offer.version, offer.from), (v("1.2.24"), None));
        assert_eq!(feeds.asked(), ["/latest/latest.json", "/test/latest.json"]);

        // Kept, so the banner offers it and the background download starts on it.
        let known = Known::default();
        known.read(&rc5).unwrap();
        assert_eq!(known.newer(), Some(v("1.2.24")));
        assert_eq!(known.install_from(), None);
        assert_eq!(
            status(&known, &v("1.2.0-rc.5"), None, true, false)
                .version
                .as_deref(),
            Some("1.2.24")
        );

        // The next line's candidate, newer than every release: the channel's, from its feed.
        feeds.cut("1.3.0-rc.1", "2026-12-17T06:00:00Z");
        let offer = rc5.offer(None).unwrap().unwrap();
        assert_eq!(offer.version, v("1.3.0-rc.1"));
        assert_eq!(
            offer.from.as_ref().map(reqwest::Url::as_str),
            Some(channel.as_str())
        );

        // A stable build never reads the channel, nor is offered what it names.
        feeds.asked();
        assert_eq!(feeds.feed("1.2.24").offer(None), Ok(None));
        let offer = feeds.feed("1.2.16").offer(None).unwrap().unwrap();
        assert_eq!((offer.version, offer.from), (v("1.2.24"), None));
        assert!(!feeds.asked().iter().any(|path| path.starts_with("/test/")));
    }

    /// The test channel's feed is the mirror's alone. Before one exists, or while it can't be read,
    /// a test build is still offered the releases; and a stable feed that can't be read is still a
    /// failed check, as for every build.
    #[test]
    fn a_test_build_without_a_channel_feed_is_still_offered_the_releases() {
        let feeds = Feeds::start();
        feeds.publish("1.2.24", "2026-12-16T20:05:56Z");
        let rc5 = feeds.feed("1.2.0-rc.5");
        let offer = rc5.offer(None).unwrap().unwrap();
        assert_eq!((offer.version, offer.from), (v("1.2.24"), None));
        assert_eq!(feeds.asked(), ["/latest/latest.json", "/test/latest.json"]);

        let (down, server) = serve(vec![(503, "<html>down</html>".into())]);
        let mut unread = rc5.clone();
        unread.endpoints = vec![down];
        assert!(unread.offer(None).is_err());
        server.join().unwrap();
    }

    /// Connected to a company's OpenBot on its release, a test build is behind it and is offered
    /// the release (by precedence, 1.2.0 is ahead of 1.2.0-rc.5), bounded by the server's window
    /// as every build is.
    #[test]
    fn a_company_openbot_on_the_release_of_a_test_build_is_ahead_of_it() {
        let known = Known::default();
        assert!(known.follow(&v("1.2.0-rc.5"), Some(v("1.2.0"))));
        assert_eq!(known.server_ahead(), Some(v("1.2.0")));
        assert!(known.follow(&v("1.2.0"), Some(v("1.2.0"))));
        assert_eq!(known.server_ahead(), None);

        let feeds = Feeds::start();
        feeds.publish("1.2.0", "2026-11-28T06:00:00Z");
        feeds.publish("1.2.24", "2026-12-16T20:05:56Z");
        let offer = feeds
            .feed("1.2.0-rc.5")
            .offer(Some(&v("1.2.0")))
            .unwrap()
            .unwrap();
        assert_eq!((offer.version, offer.from), (v("1.2.24"), None));
    }

    /// The window is `scripts/support-window-days.ts`'s: whole UTC days, a release published on
    /// day D serving through the whole of day D + 365.
    #[test]
    fn the_window_counts_365_whole_utc_days() {
        let at = |text: &str| {
            time::OffsetDateTime::parse(text, &time::format_description::well_known::Rfc3339)
                .unwrap()
        };
        let server = at("2025-12-11T23:59:00Z");
        assert!(within_window(at("2026-12-11T00:00:01Z"), server));
        assert!(within_window(at("2026-12-11T23:59:59Z"), server));
        assert!(!within_window(at("2026-12-12T00:00:00Z"), server));
        assert!(
            within_window(at("2025-06-01T00:00:00Z"), server),
            "an app older than its server"
        );
    }

    /// The release a server names, and the feed of that release, from the real updater blocks and
    /// the real answers getPerson gives.
    #[test]
    fn a_servers_stable_release_names_its_own_feed() {
        assert_eq!(server_release("v1.0.3"), Some(v("1.0.3")));
        assert_eq!(server_release("1.2.18"), Some(v("1.2.18")));
        for said in ["v1.2.0-rc.4", "internal", "unknown", "", "v1.2"] {
            assert_eq!(server_release(said), None, "{said:?}");
        }
        for overlay in [
            include_str!("../tauri.windows-signing.conf.json"),
            include_str!("../tauri.macos-signing.conf.json"),
        ] {
            let overlay: Value = serde_json::from_str(overlay).unwrap();
            let feeds = endpoints(Some(&overlay["plugins"]["updater"])).unwrap();
            assert_eq!(
                release_feed(&feeds, &v("1.2.10"))
                    .map(String::from)
                    .as_deref(),
                Some("https://github.com/CopilotKit/OpenBot/releases/download/v1.2.10/latest.json")
            );
        }
        let theirs =
            [reqwest::Url::parse("https://updates.example.com/openbot/latest.json").unwrap()];
        assert_eq!(release_feed(&theirs, &v("1.2.10")), None);
    }

    /// The real feed of the current Latest release on GitHub, read as this app reads it: it names
    /// its version and when it was published, has a signed archive for each Mac and Windows, and the
    /// mirror names the same release. Reaches the network.
    #[test]
    #[ignore = "reads the real release feeds on GitHub and downloads.copilotkit.ai"]
    fn live_the_latest_releases_own_feed_names_it() {
        let overlay: Value =
            serde_json::from_str(include_str!("../tauri.macos-signing.conf.json")).unwrap();
        let feeds = endpoints(Some(&overlay["plugins"]["updater"])).unwrap();
        let latest = fetch(&feeds, "darwin-aarch64").expect("the Latest release's feed reads");
        let own = release_feed(&feeds, &latest.version).unwrap();
        for platform in ["darwin-aarch64", "darwin-x86_64", "windows-x86_64"] {
            let named = fetch(std::slice::from_ref(&own), platform)
                .unwrap_or_else(|unread| panic!("{own}: {}", unread.said));
            assert_eq!(named.version, latest.version, "{own}");
            assert!(named.signed, "{own} has a signed archive for {platform}");
            assert!(named.published.is_some(), "{own} names its pub_date");
        }
        let missing = release_feed(&feeds, &v("0.0.1")).unwrap();
        assert!(fetch(&[missing], "darwin-aarch64").unwrap_err().missing);
    }

    #[test]
    fn check_for_updates_says_what_it_found() {
        assert_eq!(
            prompt(&Ok(Asked::Available {
                version: "0.3.3".into(),
                current: "0.3.2".into(),
                ready: None,
            })),
            Prompt {
                title: "OpenBot 0.3.3 is available".into(),
                message:
                    "You are running 0.3.2. Updating downloads the new version and restarts OpenBot."
                        .into(),
                buttons: Some(("Update and restart", "Not now")),
            }
        );
        let up_to_date = prompt(&Ok(Asked::UpToDate {
            current: "0.3.2".into(),
        }));
        assert_eq!(up_to_date.title, "OpenBot is up to date");
        assert_eq!(up_to_date.message, "OpenBot 0.3.2 is up to date.");
        assert_eq!(up_to_date.buttons, None);
        let not_offered = prompt(&Ok(Asked::NotOffered {
            current: "0.3.2-internal.1.gabc".into(),
        }));
        assert!(!not_offered.message.contains("configured"));
        assert!(install_failed("The download didn't finish.")
            .message
            .ends_with("Try again with Check for Updates…"));
    }
}
