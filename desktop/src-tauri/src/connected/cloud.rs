//! OpenBot Cloud's names, as this app knows them.
//!
//! OpenBot Cloud answers on two names under one parent domain: one for programs, never challenged
//! (`api.open.bot`), which this app connects to, signs in to and calls; and one for people's
//! browsers, behind an edge that challenges bots (`my.open.bot`). Its staging copy, where every
//! merge to main runs for CopilotKit's own people to try, has the same pair
//! (`api-staging.open.bot` and `my-staging.open.bot`).
//!
//! Signing in to either is the same as connecting to any OpenBot that runs elsewhere: the address
//! is checked, and the browser signs in where that OpenBot's own metadata sends it
//! (`address::probe`). Knowing the names adds two things only. A person may type the name they
//! know from the browser, and the app connects to the name for programs instead, since the edge on
//! the other one turns the app's check away. And About says OpenBot Cloud, or its staging copy,
//! rather than the host.

/// One OpenBot Cloud: its name for programs and its name for people's browsers.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Cloud {
    /// The name this app connects to: `api.open.bot`.
    pub api: &'static str,
    /// The name people open in a browser: `my.open.bot`.
    pub web: &'static str,
    /// The staging copy, not the OpenBot Cloud people use.
    pub staging: bool,
}

/// OpenBot Cloud, then its staging copy.
pub const CLOUDS: [Cloud; 2] = [
    Cloud {
        api: "api.open.bot",
        web: "my.open.bot",
        staging: false,
    },
    Cloud {
        api: "api-staging.open.bot",
        web: "my-staging.open.bot",
        staging: true,
    },
];

/// The OpenBot Cloud `address` is on, by either of its names, over https on the usual port.
pub fn of(address: &str) -> Option<Cloud> {
    let url = reqwest::Url::parse(address).ok()?;
    if url.scheme() != "https" || url.port().is_some() {
        return None;
    }
    let host = url.host_str()?.to_ascii_lowercase();
    CLOUDS
        .into_iter()
        .find(|cloud| host == cloud.api || host == cloud.web)
}

/// The name this app connects to for `host`: an OpenBot Cloud's name for programs when `host` is
/// its name for browsers, and `host` itself otherwise.
pub fn for_programs(host: &str) -> &str {
    CLOUDS
        .iter()
        .find(|cloud| host.eq_ignore_ascii_case(cloud.web))
        .map_or(host, |cloud| cloud.api)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn both_names_of_openbot_cloud_and_its_staging_copy_are_known_and_nothing_else() {
        for (address, staging) in [
            ("https://api.open.bot", false),
            ("https://my.open.bot", false),
            ("https://API.open.bot", false),
            ("https://api-staging.open.bot", true),
            ("https://my-staging.open.bot", true),
        ] {
            assert_eq!(
                of(address).map(|cloud| cloud.staging),
                Some(staging),
                "{address}"
            );
        }
        for address in [
            "https://open.bot",
            "https://api.open.bot.example.com",
            "https://staging.open.bot",
            "https://api-staging.open.bot:8443",
            "http://api.open.bot",
            "https://openbot.example.com",
            "not an address",
        ] {
            assert_eq!(of(address), None, "{address}");
        }
    }

    #[test]
    fn a_browser_name_becomes_the_name_for_programs_and_any_other_stays() {
        assert_eq!(for_programs("my.open.bot"), "api.open.bot");
        assert_eq!(for_programs("my-staging.open.bot"), "api-staging.open.bot");
        assert_eq!(for_programs("api-staging.open.bot"), "api-staging.open.bot");
        assert_eq!(for_programs("openbot.example.com"), "openbot.example.com");
        assert_eq!(
            for_programs("my.openbot.example.com"),
            "my.openbot.example.com"
        );
    }
}
