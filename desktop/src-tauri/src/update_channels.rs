//! Native update preferences. The page can choose a channel, never its endpoint or trust key.
use serde::{Deserialize, Serialize};
use std::path::Path;

pub const FILE: &str = "update-channel.json";

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Channel {
    #[default]
    Stable,
    Nightly,
    Dev,
}

#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Settings {
    pub channel: Channel,
    pub available_channels: Vec<Channel>,
    pub preview_eligible: bool,
    pub updates_itself: bool,
}

#[derive(Default)]
pub struct Feeds {
    pub nightly: Option<reqwest::Url>,
    pub dev: Option<reqwest::Url>,
}

impl Feeds {
    /// No downloaded metadata or page argument can supply these addresses.
    pub fn compiled() -> Self {
        Self {
            nightly: endpoint(option_env!("OPENBOT_NIGHTLY_UPDATE_ENDPOINT")),
            dev: endpoint(option_env!("OPENBOT_DEV_UPDATE_ENDPOINT")),
        }
    }
    pub fn get(&self, channel: Channel) -> Option<&reqwest::Url> {
        match channel {
            Channel::Stable => None,
            Channel::Nightly => self.nightly.as_ref(),
            Channel::Dev => self.dev.as_ref(),
        }
    }
}

/// Only a deliberately designated preview build can update an internal prerelease.
pub fn preview_build() -> bool {
    let channel = match option_env!("OPENBOT_UPDATE_BUILD_CHANNEL") {
        Some("nightly") => Channel::Nightly,
        Some("dev") => Channel::Dev,
        _ => return false,
    };
    Feeds::compiled().get(channel).is_some()
}

pub fn endpoint(value: Option<&str>) -> Option<reqwest::Url> {
    let url = reqwest::Url::parse(value?).ok()?;
    (url.scheme() == "https"
        && url.has_host()
        && url.username().is_empty()
        && url.password().is_none()
        && url.fragment().is_none())
    .then_some(url)
}

pub fn read(config: &Path) -> Channel {
    std::fs::read(config.join(FILE))
        .ok()
        .and_then(|bytes| serde_json::from_slice(&bytes).ok())
        .unwrap_or_default()
}

pub fn settings(config: &Path, eligible: bool, updates_itself: bool, feeds: &Feeds) -> Settings {
    let mut available_channels = vec![Channel::Stable];
    if eligible && updates_itself {
        available_channels.extend(
            [Channel::Nightly, Channel::Dev]
                .into_iter()
                .filter(|channel| feeds.get(*channel).is_some()),
        );
    }
    // A saved preference is not an entitlement. Losing eligibility returns discovery to Stable.
    let saved = read(config);
    let channel = if available_channels.contains(&saved) {
        saved
    } else {
        Channel::Stable
    };
    Settings {
        channel,
        available_channels,
        preview_eligible: eligible,
        updates_itself,
    }
}

pub fn select(
    config: &Path,
    channel: Channel,
    acknowledged: bool,
    eligible: bool,
    updates_itself: bool,
    feeds: &Feeds,
) -> Result<Settings, String> {
    let allowed = settings(config, eligible, updates_itself, feeds);
    if !allowed.available_channels.contains(&channel) {
        return Err("This account or build cannot use that update channel.".into());
    }
    if channel != Channel::Stable && !acknowledged {
        return Err(
            "Confirm that you understand the risks before enabling preview updates.".into(),
        );
    }
    std::fs::create_dir_all(config).map_err(|e| e.to_string())?;
    let partial = config.join(format!("{FILE}.partial"));
    std::fs::write(
        &partial,
        serde_json::to_vec(&channel).map_err(|e| e.to_string())?,
    )
    .map_err(|e| e.to_string())?;
    std::fs::rename(partial, config.join(FILE)).map_err(|e| e.to_string())?;
    Ok(settings(config, eligible, updates_itself, feeds))
}

#[cfg(test)]
mod tests {
    use super::*;
    fn config() -> std::path::PathBuf {
        let path = crate::test_support::temp_root("update-channel");
        std::fs::create_dir_all(&path).unwrap();
        path
    }
    fn feeds() -> Feeds {
        Feeds {
            nightly: endpoint(Some("https://updates.example/nightly.json")),
            dev: endpoint(Some("https://updates.example/dev.json")),
        }
    }
    #[test]
    fn previews_require_native_entitlement_feed_and_acknowledgement() {
        let dir = config();
        let path = dir.as_path();
        let feeds = feeds();
        assert!(select(path, Channel::Dev, true, false, true, &feeds).is_err());
        assert!(select(path, Channel::Dev, false, true, true, &feeds).is_err());
        assert!(select(path, Channel::Dev, true, true, false, &feeds).is_err());
        assert!(select(path, Channel::Dev, true, true, true, &Feeds::default()).is_err());
        assert_eq!(read(path), Channel::Stable);
        assert_eq!(
            select(path, Channel::Nightly, true, true, true, &feeds)
                .unwrap()
                .channel,
            Channel::Nightly
        );
        assert_eq!(settings(path, false, true, &feeds).channel, Channel::Stable);
        assert_eq!(read(path), Channel::Nightly);
    }
    #[test]
    fn refuses_unsafe_endpoints_and_corrupt_preferences() {
        for value in [
            "http://updates.example/dev.json",
            "https://user:pass@updates.example/dev.json",
            "https://updates.example/dev.json#fragment",
            "file:///tmp/latest.json",
        ] {
            assert!(endpoint(Some(value)).is_none());
        }
        let dir = config();
        std::fs::write(dir.as_path().join(FILE), "arbitrary-endpoint").unwrap();
        assert_eq!(read(dir.as_path()), Channel::Stable);
    }
    #[test]
    fn stable_remains_available_without_an_entitlement() {
        let dir = config();
        let feeds = feeds();
        select(dir.as_path(), Channel::Dev, true, true, true, &feeds).unwrap();
        assert!(select(dir.as_path(), Channel::Nightly, true, false, true, &feeds).is_err());
        assert_eq!(read(dir.as_path()), Channel::Dev);
        assert_eq!(
            select(dir.as_path(), Channel::Stable, false, false, true, &feeds)
                .unwrap()
                .channel,
            Channel::Stable
        );
    }
}
