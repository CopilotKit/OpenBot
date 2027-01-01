/*!
What starts the earlier OpenBot's (scv1, Regular) routines from outside, when a person goes back to
it after a move: each vendor that sends it events must still send them to it.

A vendor reaches an OpenBot at its public address (`OPENBOT_PUBLIC_URL`): a webhook pasted into
GitHub, Linear, Sentry or PagerDuty is that address and the trigger's id, and Composio sends
connected apps' events to the one subscription its project has at that address
(`responsibilities/composio-triggers.ts` in the server, `ensureWebhook`). OpenBot Desktop gives
both installs an address on this computer (scv1: `env.rs`, native: `native_owned_front.rs`), which
no vendor can reach, so nothing outside was ever registered to either, and the move takes nothing
away from scv1 that going back has to put back. The move leaves scv1's database as it was, so its
triggers are all still there when it starts again.

Only an scv1 a person gave a public address of their own (a tunnel, written in its `.env` by hand)
has registrations a vendor uses. The new OpenBot's address is on this computer, so it can't have taken them
over, but which of them still point at scv1 can't be checked from here: they are named, for the
person to look at, rather than said to be fine.

`point_back` changes nothing anywhere, so calling it again is the same.
*/

use std::path::Path;

/// Whether a URL's host is this machine's own: no vendor can send to it.
fn on_this_computer(url: &str) -> bool {
    let rest = url.split_once("://").map(|(_, rest)| rest).unwrap_or(url);
    let authority = rest.split(['/', '?', '#']).next().unwrap_or("");
    let authority = authority
        .rsplit_once('@')
        .map_or(authority, |(_, host)| host);
    let host = if let Some(inner) = authority.strip_prefix('[') {
        inner.split(']').next().unwrap_or("")
    } else {
        authority.split(':').next().unwrap_or("")
    };
    let host = host.to_ascii_lowercase();
    host == "localhost"
        || host == "::1"
        || host.ends_with(".localhost")
        || host
            .parse::<std::net::Ipv4Addr>()
            .is_ok_and(|address| address.is_loopback())
}

/**
After going back to scv1: what a person has to connect again for scv1's routines to be started from
outside as before, in the window's words. Empty where nothing outside could reach either install.
`server_url` is the new OpenBot's address; `install_token` is kept for a later check that asks scv1's
server, and is never logged.
*/
pub fn point_back(
    scv1_root: &Path,
    server_url: &str,
    install_token: Option<&str>,
) -> Result<Vec<String>, String> {
    let _ = install_token;
    let mut set = None;
    for file in [".env", crate::scv1_export::PAUSED_SETTINGS] {
        let found = crate::env::read_already_set(&scv1_root.join(file), &["OPENBOT_PUBLIC_URL"])
            .map_err(|_| "OpenBot couldn't read your earlier OpenBot's settings.".to_owned())?;
        if let Some(value) = found.get("OPENBOT_PUBLIC_URL") {
            set = Some(value.trim().to_owned());
            break;
        }
    }
    let scv1_reachable = set
        .as_deref()
        .is_some_and(|url| !url.is_empty() && !on_this_computer(url));
    let native_reachable = !server_url.trim().is_empty() && !on_this_computer(server_url);
    if !scv1_reachable && !native_reachable {
        return Ok(Vec::new());
    }
    Ok(vec![
        "the webhooks and connected apps that start your routines".to_owned(),
    ])
}

#[cfg(test)]
mod tests {
    use super::*;

    fn root(env: Option<&str>) -> std::path::PathBuf {
        let dir = std::env::temp_dir().join(format!("scv1-triggers-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        if let Some(env) = env {
            std::fs::write(dir.join(".env"), env).unwrap();
        }
        dir
    }

    #[test]
    fn going_back_to_an_install_no_vendor_could_reach_has_nothing_to_connect_again() {
        let scv1 = root(Some(
            "OPENBOT_PUBLIC_URL=http://127.0.0.1:3010\nAPP_PORT=3010\n",
        ));
        assert_eq!(
            point_back(&scv1, "http://127.0.0.1:41234", Some("t")).unwrap(),
            Vec::<String>::new()
        );
        // Called again, the same.
        assert_eq!(
            point_back(&scv1, "http://127.0.0.1:41234", None).unwrap(),
            Vec::<String>::new()
        );
        // Written before Desktop set one: nothing outside could reach it either.
        assert!(point_back(&root(None), "http://localhost:41234", None)
            .unwrap()
            .is_empty());
        for address in [
            "http://[::1]:3010",
            "http://app.localhost:3010/x",
            "http://127.9.0.1",
        ] {
            assert!(on_this_computer(address), "{address}");
        }
    }

    #[test]
    fn an_install_given_a_public_address_names_what_to_check_rather_than_saying_it_is_fine() {
        let scv1 = root(Some("OPENBOT_PUBLIC_URL=https://bot.example.test\n"));
        assert_eq!(
            point_back(&scv1, "http://127.0.0.1:41234", None).unwrap(),
            vec!["the webhooks and connected apps that start your routines".to_owned()]
        );
        for address in [
            "https://bot.example.test",
            "http://10.0.0.5:3010",
            "https://user@127.example.test",
        ] {
            assert!(!on_this_computer(address), "{address}");
        }
    }
}
