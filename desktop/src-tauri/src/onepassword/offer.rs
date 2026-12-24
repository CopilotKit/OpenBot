/*!
The logins the picker may offer for one sign-in: only Login items with a website for the sign-in's
site (`site::matches`), each under a random key made for this fill. The picker window sees the key,
the title, the host and whether it is the remembered login, never a 1Password id; the key maps back to its vault and item only here.
*/

use rand::Rng;
use serde::Serialize;

use super::protocol::Item;
use super::site;

/// One login the picker may offer. Serializes as `{ key, title, host, remembered }`.
#[derive(Serialize, Clone, Debug, PartialEq, Eq)]
pub struct Offer {
    pub key: String,
    pub title: String,
    pub host: String,
    /// The login remembered for this site (`remembered.rs`), put first. Only while the Password
    /// manager is on.
    pub remembered: bool,
    #[serde(skip)]
    vault_id: String,
    #[serde(skip)]
    item_id: String,
}

impl Offer {
    pub fn vault_id(&self) -> &str {
        &self.vault_id
    }

    pub fn item_id(&self) -> &str {
        &self.item_id
    }
}

/// The Login items saved for `site` (the sign-in's shown origin), as offers under keys made for
/// this call, ordered by title, then host, then vault and item id. An item offers once, under the host of its first
/// website that matches.
pub fn offers(site: &str, items: Vec<Item>) -> Vec<Offer> {
    let mut offers: Vec<Offer> = items
        .into_iter()
        .filter(|item| item.category == LOGIN)
        .filter_map(|item| {
            let host = item
                .websites
                .iter()
                .filter(|website| site::matches(site, website))
                .find_map(|website| host(website))?;
            Some(Offer {
                key: key(),
                title: cleaned(&item.title),
                host,
                remembered: false,
                vault_id: item.vault_id,
                item_id: item.item_id,
            })
        })
        .collect();
    offers.sort_by(|a, b| {
        (&a.title, &a.host, &a.vault_id, &a.item_id).cmp(&(
            &b.title,
            &b.host,
            &b.vault_id,
            &b.item_id,
        ))
    });
    offers
}

/// Marks the offer for 1Password item `vault_id`/`item_id` remembered and puts it first. False,
/// with the offers unchanged, when none of them is that item: it no longer exists, or no longer
/// has a website for the site.
pub fn remembered_first(offers: &mut Vec<Offer>, vault_id: &str, item_id: &str) -> bool {
    let Some(at) = offers
        .iter()
        .position(|offer| offer.vault_id == vault_id && offer.item_id == item_id)
    else {
        return false;
    };
    let mut remembered = offers.remove(at);
    remembered.remembered = true;
    offers.insert(0, remembered);
    true
}

/// The offer the picker chose by its key, or `None` for a key that is not one of them.
pub fn chosen<'a>(offers: &'a [Offer], key: &str) -> Option<&'a Offer> {
    offers.iter().find(|offer| offer.key == key)
}

/// 1Password's category for a website login.
const LOGIN: &str = "Login";

/// 128 random bits in hex: never derived from an id, so the picker cannot guess another key.
fn key() -> String {
    let bytes: [u8; 16] = rand::rng().random();
    bytes.iter().map(|byte| format!("{byte:02x}")).collect()
}

/// A title as the picker and the confirmation show it: control, format and line-break characters
/// as spaces, at most 120 characters. Format characters include the bidi overrides and isolates
/// and the zero-width ones, which could turn "Fill “{title}” for {site}?" round so that it seems to
/// name another site.
fn cleaned(title: &str) -> String {
    title
        .chars()
        .map(|ch| {
            if ch.is_control() || is_invisible(ch) {
                ' '
            } else {
                ch
            }
        })
        .take(120)
        .collect()
}

/// A format character (Unicode category Cf) or a line or paragraph separator: none is shown as
/// itself, and the bidi ones reorder the text around them.
fn is_invisible(ch: char) -> bool {
    matches!(
        ch,
        '\u{00AD}'
            | '\u{0600}'..='\u{0605}'
            | '\u{061C}'
            | '\u{06DD}'
            | '\u{070F}'
            | '\u{0890}'..='\u{0891}'
            | '\u{08E2}'
            | '\u{180E}'
            | '\u{200B}'..='\u{200F}'
            | '\u{2028}'..='\u{202E}'
            | '\u{2060}'..='\u{206F}'
            | '\u{FEFF}'
            | '\u{FFF9}'..='\u{FFFB}'
            | '\u{110BD}'
            | '\u{110CD}'
            | '\u{13430}'..='\u{1343F}'
            | '\u{1BCA0}'..='\u{1BCA3}'
            | '\u{1D173}'..='\u{1D17A}'
            | '\u{E0001}'
            | '\u{E0020}'..='\u{E007F}'
    )
}

/// The host of a website that `site::matches` accepted, read as `site::matches` reads it, and
/// written as the URL parser writes it, without a root dot.
fn host(website: &str) -> Option<String> {
    let url = site::saved_website(website)?;
    let host = url.host_str()?;
    Some(host.strip_suffix('.').unwrap_or(host).to_owned())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn item(vault: &str, id: &str, title: &str, category: &str, websites: &[&str]) -> Item {
        Item {
            vault_id: vault.into(),
            item_id: id.into(),
            title: title.into(),
            category: category.into(),
            websites: websites.iter().map(|w| (*w).to_owned()).collect(),
        }
    }

    fn items() -> Vec<Item> {
        vec![
            item(
                "v1",
                "i-work",
                "Work GitHub",
                "Login",
                &["https://github.com"],
            ),
            item(
                "v1",
                "i-evil",
                "Evil",
                "Login",
                &["https://github.com.evil.com"],
            ),
            item(
                "v1",
                "i-pass",
                "Recovery",
                "Password",
                &["https://github.com"],
            ),
            item("v2", "i-none", "No website", "Login", &[]),
            item(
                "v2",
                "i-home",
                "Home GitHub",
                "Login",
                &["https://example.com", "github.com/login"],
            ),
        ]
    }

    fn shown(offers: &[Offer]) -> Vec<(&str, &str)> {
        offers
            .iter()
            .map(|offer| (offer.title.as_str(), offer.host.as_str()))
            .collect()
    }

    #[test]
    fn only_the_login_items_saved_for_the_site_are_offered_in_a_stable_order() {
        let offers = offers("https://login.github.com", items());
        assert_eq!(
            shown(&offers),
            [("Home GitHub", "github.com"), ("Work GitHub", "github.com")]
        );
        let ids: Vec<(&str, &str)> = offers
            .iter()
            .map(|offer| (offer.vault_id.as_str(), offer.item_id.as_str()))
            .collect();
        assert_eq!(ids, [("v2", "i-home"), ("v1", "i-work")]);

        let mut reversed = items();
        reversed.reverse();
        assert_eq!(
            shown(&offers),
            shown(&super::offers("https://login.github.com", reversed))
        );
    }

    #[test]
    fn same_titles_are_ordered_by_host() {
        let offers = offers(
            "https://github.com",
            vec![
                item("v", "b", "GitHub", "Login", &["https://www.github.com"]),
                item("v", "a", "GitHub", "Login", &["https://github.com"]),
            ],
        );
        assert_eq!(
            shown(&offers),
            [("GitHub", "github.com"), ("GitHub", "www.github.com")]
        );
    }

    #[test]
    fn nothing_is_offered_for_a_site_with_no_matching_login() {
        assert!(offers("https://gitlab.com", items()).is_empty());
        assert!(offers("not a url", items()).is_empty());
    }

    #[test]
    fn a_title_is_cleaned_for_display() {
        let long = "x".repeat(300);
        let offers = offers(
            "https://github.com",
            vec![
                item(
                    "v",
                    "a",
                    "Git\nHub\u{7}\t",
                    "Login",
                    &["https://github.com"],
                ),
                item("v", "b", &long, "Login", &["https://github.com"]),
            ],
        );
        assert_eq!(offers[0].title, "Git Hub  ");
        assert_eq!(offers[1].title.chars().count(), 120);
    }

    #[test]
    fn a_title_loses_bidi_controls_and_invisible_characters() {
        // U+202E would turn the confirmation round so it seems to name another site.
        let offers = offers(
            "https://github.com",
            vec![item(
                "v",
                "a",
                "Git\u{202E}moc.live\u{202C}\u{200B}Hub\u{2066}x\u{2069}\u{FEFF}\u{200F}\u{2060}",
                "Login",
                &["https://github.com"],
            )],
        );
        assert_eq!(offers[0].title, "Git moc.live  Hub x    ");
        // Other letters, from any script, are kept.
        let kept = super::offers(
            "https://github.com",
            vec![item(
                "v",
                "b",
                "Gıthub – 工作",
                "Login",
                &["https://github.com"],
            )],
        );
        assert_eq!(kept[0].title, "Gıthub – 工作");
    }

    #[test]
    fn a_website_with_an_address_in_its_query_is_offered_under_its_own_host() {
        let offers = offers(
            "https://github.com",
            vec![item(
                "v",
                "a",
                "GitHub",
                "Login",
                &["github.com/login?next=https://evil.com/x"],
            )],
        );
        assert_eq!(shown(&offers), [("GitHub", "github.com")]);
    }

    #[test]
    fn the_same_title_and_host_are_ordered_by_item() {
        let both = || {
            vec![
                item("v2", "a", "GitHub", "Login", &["https://github.com"]),
                item("v1", "b", "GitHub", "Login", &["https://github.com"]),
                item("v1", "a", "GitHub", "Login", &["https://github.com"]),
            ]
        };
        let ids = |offers: &[Offer]| -> Vec<(String, String)> {
            offers
                .iter()
                .map(|offer| (offer.vault_id.clone(), offer.item_id.clone()))
                .collect()
        };
        let mut reversed = both();
        reversed.reverse();
        let first = offers("https://github.com", both());
        assert_eq!(ids(&first), ids(&offers("https://github.com", reversed)));
        assert_eq!(
            ids(&first),
            [
                ("v1".to_owned(), "a".to_owned()),
                ("v1".to_owned(), "b".to_owned()),
                ("v2".to_owned(), "a".to_owned()),
            ]
        );
    }

    #[test]
    fn a_key_is_random_per_call_and_never_a_1password_id() {
        let first = offers("https://github.com", items());
        let second = offers("https://github.com", items());
        assert_eq!(first.len(), 2);
        let mut keys = std::collections::BTreeSet::new();
        for offer in first.iter().chain(&second) {
            assert!(offer.key.len() >= 32, "{:?} is guessable", offer.key);
            for id in ["v1", "v2", "i-work", "i-home"] {
                assert!(!offer.key.contains(id), "{:?} holds {id}", offer.key);
            }
            assert!(keys.insert(offer.key.clone()), "{:?} repeats", offer.key);
        }
    }

    #[test]
    fn the_picker_gets_only_key_title_host_and_remembered() {
        let offers = offers("https://github.com", items());
        let value = serde_json::to_value(&offers[0]).unwrap();
        let fields: Vec<&str> = value
            .as_object()
            .unwrap()
            .keys()
            .map(String::as_str)
            .collect();
        assert_eq!(fields, ["host", "key", "remembered", "title"]);
        assert_eq!(value["remembered"], false);
        let page = serde_json::to_string(&offers).unwrap();
        for id in ["v1", "v2", "i-work", "i-home"] {
            assert!(!page.contains(id), "{page} holds {id}");
        }
    }

    #[test]
    fn the_remembered_offer_is_marked_and_put_first() {
        let mut offers = offers("https://github.com", items());
        assert!(remembered_first(&mut offers, "v1", "i-work"));
        assert_eq!(
            shown(&offers),
            [("Work GitHub", "github.com"), ("Home GitHub", "github.com")]
        );
        let marked: Vec<bool> = offers.iter().map(|offer| offer.remembered).collect();
        assert_eq!(marked, [true, false]);
    }

    #[test]
    fn a_remembered_item_that_is_gone_or_for_another_site_is_not_marked_and_the_offers_are_unchanged(
    ) {
        let mut offers = offers("https://github.com", items());
        let before = offers.clone();
        assert!(!remembered_first(&mut offers, "v1", "i-deleted"));
        assert!(!remembered_first(&mut offers, "v1", "i-evil"));
        assert!(!remembered_first(&mut offers, "v2", "i-work"));
        assert_eq!(offers, before);
        assert!(offers.iter().all(|offer| !offer.remembered));
    }

    #[test]
    fn a_key_maps_back_to_its_item_only_here() {
        let offers = offers("https://github.com", items());
        let second = &offers[1];
        let picked = chosen(&offers, &second.key).unwrap();
        assert_eq!((picked.vault_id(), picked.item_id()), ("v1", "i-work"));
        assert!(chosen(&offers, "i-work").is_none());
        assert!(chosen(&offers, "").is_none());
    }
}
