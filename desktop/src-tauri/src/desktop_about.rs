/*!
What About OpenBot says about where OpenBot runs: OpenBot (Self-Contained) on this computer, or
OpenBot Cloud, and the account the app is signed in to there.

Found in dogfooding: nothing in the app said which of the two it was, or which account it used on
OpenBot Cloud. The About box said only the version and the build.

The mode is the person's choice on record (`connection.json`, `desktop_connected::chosen`). The
account is asked of the OpenBot the app shows once its sign-in is live, the same way the move to
OpenBot Cloud asks which account it went into (`move_to_cloud::Api::account`), so the two say the
same email. The menus are built again once it answers (`desktop_connected::learn_account`).
*/

use openbot_desktop_lib::connected::{choice, cloud, host_of};

/// Where OpenBot runs for this app, as About says it.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Runs {
    /// Not set up yet: the person is still choosing, and About says nothing about it.
    NotSetUp,
    /// OpenBot (Self-Contained): everything on this computer.
    SelfContained,
    /// Connected to OpenBot Cloud, by either of its names (`connected::cloud`).
    Cloud,
    /// Connected to OpenBot Cloud's staging copy, where CopilotKit's own people try every merge.
    CloudStaging,
    /// Connected to an OpenBot somewhere else, such as a company's own, by its host.
    Elsewhere(String),
}

/// Where OpenBot runs, from the choice on record and whether it is installed on this computer.
pub fn runs(chosen: &choice::Choice, installed_here: bool) -> Runs {
    match chosen.connected_to() {
        Some(address) => match cloud::of(address) {
            Some(cloud) if cloud.staging => Runs::CloudStaging,
            Some(_) => Runs::Cloud,
            None => Runs::Elsewhere(host_of(address)),
        },
        None if installed_here => Runs::SelfContained,
        None => Runs::NotSetUp,
    }
}

/// A version as OpenBot's pages show it: `v1.2.10` for a release, a build's own name as it is.
pub fn shown_version(version: &str) -> String {
    let version = version.trim();
    if version.starts_with(|first: char| first.is_ascii_digit()) {
        format!("v{version}")
    } else {
        version.to_owned()
    }
}

/// The lines About adds above the build: where OpenBot runs, with the release it runs there once
/// it has said, and as whom when the app is signed in to an OpenBot elsewhere and it has said.
pub fn lines(runs: &Runs, signed_in_as: Option<&str>, version: Option<&str>) -> Vec<String> {
    let version = version
        .map(str::trim)
        .filter(|version| !version.is_empty())
        .map(shown_version);
    let named = |name: &str| match &version {
        Some(version) => format!("{name} {version}"),
        None => name.to_owned(),
    };
    let mode = match runs {
        Runs::NotSetUp => return Vec::new(),
        Runs::SelfContained => return vec!["OpenBot (Self-Contained)".to_owned()],
        Runs::Cloud => named("OpenBot Cloud"),
        Runs::CloudStaging => named("OpenBot Cloud (staging)"),
        Runs::Elsewhere(host) => match &version {
            Some(version) => format!("Connected to OpenBot {version} at {host}"),
            None => format!("Connected to the OpenBot at {host}"),
        },
    };
    let mut lines = vec![mode];
    if let Some(email) = signed_in_as
        .map(str::trim)
        .filter(|email| !email.is_empty())
    {
        lines.push(format!("Signed in as {email}"));
    }
    lines
}

/**
The line About says this app's own version on, above the build, when the app shows an OpenBot that
runs elsewhere: "OpenBot Desktop v1.2.8". There the OpenBot's release and the app's differ, and
each is named for what it is. On this computer the two are one, and About's version says it.
*/
pub fn this_app(runs: &Runs, version: &str) -> Option<String> {
    match runs {
        Runs::Cloud | Runs::CloudStaging | Runs::Elsewhere(_) => {
            Some(format!("OpenBot Desktop {}", shown_version(version)))
        }
        Runs::NotSetUp | Runs::SelfContained => None,
    }
}

/// About's lines for this app now, and its own version's line (`this_app`).
pub fn lines_now<R: tauri::Runtime>(
    app: &tauri::AppHandle<R>,
    version: &str,
) -> (Vec<String>, Option<String>) {
    let chosen = crate::desktop_connected::chosen(app);
    let installed_here = chosen.connected_to().is_none() && {
        use tauri::Manager;
        let root = crate::cleanup_root(
            &app.state::<crate::Shell>(),
            &openbot_desktop_lib::stack::default_root(),
        );
        openbot_desktop_lib::deployment::installed(&root).is_some()
    };
    let runs = runs(&chosen, installed_here);
    (
        lines(
            &runs,
            crate::desktop_connected::signed_in_as(app).as_deref(),
            crate::desktop_connected::connected_version(app).as_deref(),
        ),
        this_app(&runs, version),
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    fn connected(address: &str) -> choice::Choice {
        choice::Choice {
            mode: choice::Mode::Connected,
            address: Some(address.to_owned()),
            organization_id: None,
            window: None,
        }
    }

    #[test]
    fn about_names_where_openbot_runs_and_as_whom() {
        let local = choice::Choice::default();
        assert_eq!(runs(&local, true), Runs::SelfContained);
        assert_eq!(runs(&local, false), Runs::NotSetUp);
        assert_eq!(runs(&connected("https://api.open.bot"), false), Runs::Cloud);
        assert_eq!(runs(&connected("https://my.open.bot"), true), Runs::Cloud);
        assert_eq!(
            runs(&connected("https://openbot.example.com:8443"), false),
            Runs::Elsewhere("openbot.example.com:8443".into())
        );
        // Back on this computer with Cloud's address remembered: Self-Contained.
        let back = choice::Choice {
            mode: choice::Mode::Local,
            ..connected("https://api.open.bot")
        };
        assert_eq!(runs(&back, true), Runs::SelfContained);
        // Only Cloud's own names: a lookalike is somewhere else.
        assert_eq!(
            runs(&connected("https://api.open.bot.example.com"), false),
            Runs::Elsewhere("api.open.bot.example.com".into())
        );
        assert_eq!(
            runs(&connected("https://open.bot"), false),
            Runs::Elsewhere("open.bot".into())
        );
        // OpenBot Cloud's staging copy, by either name, is said to be staging.
        assert_eq!(
            runs(&connected("https://api-staging.open.bot"), false),
            Runs::CloudStaging
        );
        assert_eq!(
            runs(&connected("https://my-staging.open.bot"), true),
            Runs::CloudStaging
        );
        assert_eq!(
            lines(&Runs::CloudStaging, Some("sam@copilotkit.ai"), None),
            ["OpenBot Cloud (staging)", "Signed in as sam@copilotkit.ai"]
        );

        assert_eq!(
            lines(&Runs::SelfContained, None, None),
            ["OpenBot (Self-Contained)"]
        );
        assert_eq!(lines(&Runs::Cloud, None, None), ["OpenBot Cloud"]);
        assert_eq!(
            lines(&Runs::Cloud, Some(" sam@example.com "), None),
            ["OpenBot Cloud", "Signed in as sam@example.com"]
        );
        assert_eq!(
            lines(
                &Runs::Elsewhere("openbot.example.com".into()),
                Some("sam@example.com"),
                None
            ),
            [
                "Connected to the OpenBot at openbot.example.com",
                "Signed in as sam@example.com"
            ]
        );
        assert!(lines(&Runs::NotSetUp, Some("sam@example.com"), None).is_empty());
        assert_eq!(lines(&Runs::Cloud, Some("  "), None), ["OpenBot Cloud"]);
    }

    /*
    Reported from OpenBot Desktop connected to OpenBot Cloud: the page showed Cloud's v1.2.10 and the
    app offered its own update to 1.2.9, and nothing said which version was which. About now names
    both: the release the OpenBot it is connected to runs, and the app's own.
    */
    #[test]
    fn about_names_the_connected_openbots_release_and_the_apps_own() {
        assert_eq!(
            lines(&Runs::Cloud, Some("sam@example.com"), Some("1.2.10")),
            ["OpenBot Cloud v1.2.10", "Signed in as sam@example.com"]
        );
        assert_eq!(
            lines(&Runs::CloudStaging, None, Some("v1.2.10")),
            ["OpenBot Cloud (staging) v1.2.10"]
        );
        assert_eq!(
            lines(
                &Runs::Elsewhere("openbot.example.com".into()),
                None,
                Some("main-20261113-9")
            ),
            ["Connected to OpenBot main-20261113-9 at openbot.example.com"]
        );
        // A server built without a version says nothing about one.
        assert_eq!(lines(&Runs::Cloud, None, Some(" ")), ["OpenBot Cloud"]);
        // On this computer the two are one release: About's own version says it.
        assert_eq!(
            lines(&Runs::SelfContained, None, Some("1.2.10")),
            ["OpenBot (Self-Contained)"]
        );

        assert_eq!(
            this_app(&Runs::Cloud, "1.2.8").as_deref(),
            Some("OpenBot Desktop v1.2.8")
        );
        assert_eq!(
            this_app(&Runs::Elsewhere("openbot.example.com".into()), "1.2.8").as_deref(),
            Some("OpenBot Desktop v1.2.8")
        );
        assert_eq!(this_app(&Runs::SelfContained, "1.2.8"), None);
        assert_eq!(this_app(&Runs::NotSetUp, "1.2.8"), None);
    }
}
