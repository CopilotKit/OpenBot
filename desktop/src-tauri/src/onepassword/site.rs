/*!
Which sign-in a 1Password login belongs to, and how a sign-in's site is shown to the person.

A login matches a sign-in when one of its websites has the same registrable domain (eTLD+1, from
the Public Suffix List, private section included) as the sign-in's origin: `login.github.com` and
`github.com` match; `github.com.evil.com`, `evilgithub.com` and `bob.github.io` (for
`alice.github.io`) do not. A host with no registrable domain (an IP address, `localhost`, an
intranet name) matches only the same host. A public suffix itself (`co.uk`, `github.io`) never
matches. Ports never decide a match, and only `http` and `https`
addresses ever match. Hosts are compared as the URL parser writes them: lower case and punycode.
*/

use std::net::Ipv4Addr;

use reqwest::Url;

/// Whether a 1Password login saved for `website` may be offered for a sign-in at `request_origin`.
/// A website saved without a scheme (`github.com/login`) is read as `https`.
pub fn matches(request_origin: &str, website: &str) -> bool {
    let Some(request) = web_host(Url::parse(request_origin).ok()) else {
        return false;
    };
    let Some(saved) = web_host(saved_website(website)) else {
        return false;
    };
    if is_ip(&request) || is_ip(&saved) {
        return request == saved;
    }
    let (request, saved) = (without_root(&request), without_root(&saved));
    match (registrable(request), registrable(saved)) {
        (Some(request), Some(saved)) => request == saved,
        // Single-label hosts (`localhost`, an intranet name) match only themselves. A dotted public
        // suffix never matches.
        (None, None) => !request.contains('.') && request == saved,
        _ => false,
    }
}

/// The registrable domain (eTLD+1) of a host name, lower case, or `None` for a host that has none:
/// a public suffix itself (`co.uk`, `github.io`), a single label (`localhost`), an IP address, or
/// an empty one. Expects an ASCII (punycode) host, as `Url` writes it.
pub fn registrable(host: &str) -> Option<String> {
    let host = without_root(host).to_ascii_lowercase();
    if host.is_empty() || !host.contains('.') || is_ip(&host) {
        return None;
    }
    psl::domain_str(&host).map(str::to_owned)
}

/// A sign-in's site as the person is shown it: the parsed URL's own origin, never the string the
/// server sent (`https://GitHub.com:443/x` is shown `https://github.com`; a Unicode name is shown
/// in punycode). `None` for anything but an `http` or `https` address.
pub fn shown(origin: &str) -> Option<String> {
    let url = Url::parse(origin).ok()?;
    if !is_web(&url) {
        return None;
    }
    let origin = url.origin();
    origin.is_tuple().then(|| origin.ascii_serialization())
}

/// A website as 1Password keeps it: a full address, or a host and path with no scheme, read as
/// `https`. Only a scheme at the very start makes it a full address, so `github.com/login?next=
/// https://x` is a host and path. Text that only parses once `https://` is put before it, and then
/// has a user name (`mailto:me@github.com`), was never a web address.
pub(super) fn saved_website(website: &str) -> Option<Url> {
    let website = website.trim();
    if starts_with_scheme(website) {
        return Url::parse(website).ok();
    }
    let url = Url::parse(&format!("https://{website}")).ok()?;
    (url.username().is_empty() && url.password().is_none()).then_some(url)
}

/// The host of an `http` or `https` address, as the URL parser writes it: lower case, punycode, an
/// IPv4 address in dotted form and an IPv6 one in brackets.
fn web_host(url: Option<Url>) -> Option<String> {
    let url = url?;
    if !is_web(&url) {
        return None;
    }
    url.host_str().map(str::to_owned)
}

/// Whether `text` starts with a scheme and `://`: a letter, then letters, digits, `+`, `-` or `.`.
fn starts_with_scheme(text: &str) -> bool {
    let Some((scheme, _)) = text.split_once("://") else {
        return false;
    };
    let mut chars = scheme.chars();
    chars.next().is_some_and(|ch| ch.is_ascii_alphabetic())
        && chars.all(|ch| ch.is_ascii_alphanumeric() || matches!(ch, '+' | '-' | '.'))
}

fn is_ip(host: &str) -> bool {
    host.starts_with('[') || host.parse::<Ipv4Addr>().is_ok()
}

fn is_web(url: &Url) -> bool {
    matches!(url.scheme(), "http" | "https")
}

/// A fully qualified name (`github.com.`) is the same host as without its root dot.
fn without_root(host: &str) -> &str {
    host.strip_suffix('.').unwrap_or(host)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn an_item_for_the_registrable_domain_matches_a_subdomain_request() {
        assert!(matches("https://login.github.com", "https://github.com"));
        // A website saved without a scheme.
        assert!(matches("https://github.com", "github.com"));
        assert!(matches("https://github.com", "github.com/login"));
        assert!(matches(
            "https://a.example.co.uk",
            "https://b.example.co.uk/login"
        ));
        assert!(matches("https://GitHub.com", "https://login.GITHUB.com."));
    }

    #[test]
    fn a_lookalike_never_matches() {
        for website in [
            "https://github.com.evil.com",
            "https://evilgithub.com",
            "https://githubusercontent.com",
            "https://co.uk",
            "",
            "not a url",
            "javascript:alert(1)",
            "mailto:me@github.com",
            "https://",
        ] {
            assert!(!matches("https://login.github.com", website), "{website}");
        }
        assert!(!matches("https://example.co.uk", "https://other.co.uk"));
    }

    #[test]
    fn a_private_suffix_is_a_suffix_like_any_other() {
        // github.io is on the list's private section: each name under it is its own site.
        assert!(!matches("https://alice.github.io", "https://bob.github.io"));
        assert!(matches(
            "https://alice.github.io",
            "https://www.alice.github.io"
        ));
        assert!(!matches("https://alice.github.io", "https://github.io"));
        assert_eq!(
            registrable("alice.github.io").as_deref(),
            Some("alice.github.io")
        );
        assert_eq!(registrable("github.io"), None);
    }

    #[test]
    fn ip_addresses_and_single_label_hosts_match_only_exactly() {
        assert!(matches("http://10.0.0.5:8080", "http://10.0.0.5"));
        assert!(!matches("http://10.0.0.5", "http://10.0.0.6"));
        // Not a registrable domain of any kind: 0.5 is not a suffix of 10.0.0.5's site.
        assert!(!matches("http://10.0.0.5", "http://20.0.0.5"));
        assert!(matches("http://[::1]:3000", "http://[0:0:0:0:0:0:0:1]"));
        assert!(!matches("http://[::1]", "http://[::2]"));
        assert!(matches("http://intranet", "http://intranet/login"));
        assert!(!matches("http://intranet", "http://intranet.example.com"));
        assert!(!matches("http://intranet.example.com", "http://intranet"));
        assert_eq!(registrable("10.0.0.5"), None);
        assert_eq!(registrable("intranet"), None);
    }

    #[test]
    fn localhost_matches_only_itself() {
        assert!(matches("http://localhost:3000", "http://localhost:8080"));
        assert!(matches("http://localhost", "localhost:3000"));
        assert!(!matches("http://localhost", "http://127.0.0.1"));
        assert!(!matches("http://app.localhost", "http://other.localhost"));
    }

    #[test]
    fn a_website_saved_without_a_scheme_may_hold_an_address_later_on() {
        // Only a scheme at the very start makes a website a full address.
        assert!(matches(
            "https://github.com",
            "github.com/login?next=https://github.com/x"
        ));
        assert!(matches("https://github.com", "github.com/#://"));
        assert!(!matches(
            "https://github.com",
            "evil.com/?u=https://github.com"
        ));
        // A full address keeps its own scheme.
        assert!(matches("https://github.com", "HTTPS://github.com"));
        assert!(!matches(
            "https://github.com",
            "ftp://github.com/?u=https://x"
        ));
    }

    #[test]
    fn a_port_never_decides_a_match() {
        assert!(matches("https://github.com:8443", "https://github.com"));
        assert!(matches("https://github.com", "github.com:8443/login"));
    }

    #[test]
    fn only_web_addresses_match() {
        assert!(matches("http://github.com", "https://github.com"));
        assert!(matches("https://github.com", "http://github.com"));
        for website in [
            "ftp://github.com",
            "file://github.com/x",
            "ws://github.com",
            "data:text/html,github.com",
        ] {
            assert!(!matches("https://github.com", website), "{website}");
        }
        for request in [
            "ftp://github.com",
            "file:///etc/passwd",
            "javascript:alert(1)",
            "github.com",
            "",
        ] {
            assert!(!matches(request, "https://github.com"), "{request}");
        }
    }

    #[test]
    fn a_host_is_compared_in_its_punycode_form() {
        // The same name typed in Unicode and saved in punycode is the same site.
        assert!(matches("https://xn--gthub-n4a.com", "https://gıthub.com"));
        assert!(matches(
            "https://login.gıthub.com",
            "https://xn--gthub-n4a.com"
        ));
        // A lookalike of github.com is not github.com.
        assert!(!matches("https://github.com", "https://gıthub.com"));
        assert!(!matches("https://xn--gthub-n4a.com", "https://github.com"));
        // An internationalised suffix is a suffix.
        assert_eq!(registrable("xn--fiqs8s"), None);
        assert_eq!(
            registrable("a.example.xn--fiqs8s").as_deref(),
            Some("example.xn--fiqs8s")
        );
    }

    #[test]
    fn the_registrable_domain_of_a_host() {
        assert_eq!(
            registrable("login.github.com").as_deref(),
            Some("github.com")
        );
        assert_eq!(
            registrable("a.b.example.co.uk").as_deref(),
            Some("example.co.uk")
        );
        assert_eq!(
            registrable("LOGIN.GitHub.com.").as_deref(),
            Some("github.com")
        );
        assert_eq!(registrable("co.uk"), None);
        assert_eq!(registrable("com"), None);
        assert_eq!(registrable(""), None);
    }

    #[test]
    fn a_site_is_shown_as_the_parsed_urls_own_origin() {
        // A newline in the origin is not shown.
        assert_eq!(
            shown("https://\ngithub.com").as_deref(),
            Some("https://github.com")
        );
        assert_eq!(
            shown("https://GitHub.com:443/x?y#z").as_deref(),
            Some("https://github.com")
        );
        assert_eq!(
            shown("http://10.0.0.5:8080/login").as_deref(),
            Some("http://10.0.0.5:8080")
        );
        assert_eq!(
            shown("http://localhost:3000").as_deref(),
            Some("http://localhost:3000")
        );
        // Punycode, never decoded.
        assert_eq!(
            shown("https://xn--gthub-n4a.com").as_deref(),
            Some("https://xn--gthub-n4a.com")
        );
        assert_eq!(
            shown("https://gıthub.com").as_deref(),
            Some("https://xn--gthub-n4a.com")
        );
        assert_eq!(shown("not a url"), None);
        // An opaque origin: refused.
        assert_eq!(shown("javascript:alert(1)"), None);
        assert_eq!(shown("file:///etc/passwd"), None);
        // Not a web address a sign-in can be for.
        assert_eq!(shown("ftp://github.com"), None);
        assert_eq!(shown("ws://github.com"), None);
    }
}
