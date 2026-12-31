/*!
What the Bots of the OpenBot installed before (scv1, Regular) learned: the skills its own local
Intelligence serves from each of the person's Learning containers, read for the move.

scv1's OpenBot database holds only where the person learns (`learning_*`, read with the rest in
scv1_tables.rs); the skills themselves are in its Intelligence. Each container's published skills
are read the way scv1's own server reads them, `GET /api/v1/learning/containers/:id/skills` with
scv1's project key: a zip of `manifest.json` (its revision, each skill's name, description and
files) and each file at `<skill>/<path>`. Each skill goes in the bundle as one `learned-skill`
record; the import writes it into the container that one became (server learning/skill-imports.ts).

Only scv1's own Intelligence on this computer (127.0.0.1, ::1 or localhost) is asked, only for these
containers, and only to read. The key is `Zeroizing`, and never in an argument, a log or a file.
A container with nothing learned has nothing to carry, and only a 404 whose code says so counts
(`NOTHING_LEARNED`); any other answer stops the move, which then keeps scv1.
*/

use std::collections::BTreeSet;
use std::io::Read;
use std::path::Path;
use std::time::Duration;

use serde::Deserialize;
use serde_json::{json, Value};
use zeroize::Zeroizing;

use crate::move_waiting::SkillsLeftOut;

/// The container OpenBot learns into for everyone when nothing else is set (server
/// learning/ensure-container.ts `OPENBOT_CONTAINER`).
pub const SHARED_CONTAINER: &str = "openbot";

/**
The codes of a 404 that mean nothing was learned in a container: it was never made, or nothing is
published in it yet. Only these count as nothing to carry. Every other answer, and one whose code
can't be read, may stand for skills that exist (delivery switched off for the container, Learning
not in the licence, a withdrawn revision, the route not served), so the move stops and scv1 stays.
*/
const NOTHING_LEARNED: [&str; 2] = ["CONTAINER_NOT_FOUND", "REVISION_NOT_FOUND"];

/// The containers to read: the shared one, and every one the person's Learning rows name.
pub fn containers(rows: &[Value]) -> Vec<String> {
    let mut found = BTreeSet::from([SHARED_CONTAINER.to_owned()]);
    for record in rows {
        let table = record["table"].as_str().unwrap_or("");
        if !matches!(table, "learning_person_spaces" | "learning_thread_bindings") {
            continue;
        }
        if let Some(container) = record["row"]["containerId"].as_str() {
            found.insert(container.to_owned());
        }
    }
    found.into_iter().collect()
}

fn on_this_computer(url: &reqwest::Url) -> bool {
    let Some(host) = url.host_str() else {
        return false;
    };
    host.eq_ignore_ascii_case("localhost")
        || host
            .trim_start_matches('[')
            .trim_end_matches(']')
            .parse::<std::net::IpAddr>()
            .is_ok_and(|address| address.is_loopback())
}

/// A setting of scv1's, from its credential store first where `secret`, then its `.env` (or the
/// copy kept while a move runs).
fn setting(
    scv1_root: &Path,
    names: &[&str],
    secret: bool,
) -> Result<Option<Zeroizing<String>>, String> {
    if secret {
        for name in names {
            let stored = crate::vault::recall(scv1_root, name)
                .map_err(|_| "OpenBot couldn't read your earlier OpenBot's settings.".to_owned())?;
            if let Some(value) = stored {
                return Ok(Some(Zeroizing::new(value)));
            }
        }
    }
    for file in [".env", crate::scv1_export::PAUSED_SETTINGS] {
        let set = crate::env::read_already_set(&scv1_root.join(file), names)
            .map_err(|_| "OpenBot couldn't read your earlier OpenBot's settings.".to_owned())?;
        for name in names {
            if let Some(value) = set.get(*name) {
                return Ok(Some(Zeroizing::new(value.clone())));
            }
        }
    }
    Ok(None)
}

#[derive(Deserialize)]
struct Manifest {
    /// Text on native (`native-r<release>-c<registry>`), a number on some others: kept as text.
    revision: Value,
    skills: Vec<ManifestSkill>,
}

#[derive(Deserialize)]
struct ManifestSkill {
    name: String,
    description: String,
    files: Vec<ManifestFile>,
}

#[derive(Deserialize)]
struct ManifestFile {
    path: String,
}

/// One container's zip as `learned-skill` records.
fn records_of(container: &str, bytes: &[u8]) -> Result<Vec<Value>, String> {
    let unreadable = || "what your Bots learned there couldn't be read".to_owned();
    let mut archive =
        zip::ZipArchive::new(std::io::Cursor::new(bytes)).map_err(|_| unreadable())?;
    let mut text = |name: &str| -> Result<String, String> {
        let mut entry = archive.by_name(name).map_err(|_| unreadable())?;
        let mut read = String::new();
        entry.read_to_string(&mut read).map_err(|_| unreadable())?;
        Ok(read)
    };
    let manifest: Manifest =
        serde_json::from_str(&text("manifest.json")?).map_err(|_| unreadable())?;
    let mut records = Vec::new();
    for skill in manifest.skills {
        let mut files = Vec::new();
        for file in &skill.files {
            let content = text(&format!("{}/{}", skill.name, file.path))?;
            files.push(json!({ "path": file.path, "content": content }));
        }
        records.push(json!({
            "t": "learned-skill",
            "containerId": container,
            "revision": match &manifest.revision {
                Value::String(text) => text.clone(),
                other => other.to_string(),
            },
            "name": skill.name,
            "description": skill.description,
            "files": files,
        }));
    }
    Ok(records)
}

/**
Every skill scv1's Intelligence serves from these containers, as `learned-skill` records. An
install whose Intelligence isn't on this computer is refused rather than asked.
*/
pub fn learned_skills(scv1_root: &Path, containers: &[String]) -> Result<Vec<Value>, String> {
    let Some(api) = setting(scv1_root, &["INTELLIGENCE_API_URL"], false)? else {
        return Ok(Vec::new());
    };
    let api = reqwest::Url::parse(api.trim_end_matches('/'))
        .map_err(|_| "your earlier OpenBot's backend address isn't readable".to_owned())?;
    if !on_this_computer(&api) {
        return Err("your earlier OpenBot learns somewhere other than this computer".to_owned());
    }
    let key = setting(
        scv1_root,
        &["CPK_INTELLIGENCE_API_KEY", "INTELLIGENCE_API_KEY"],
        true,
    )?
    .ok_or_else(|| "your earlier OpenBot has no backend key".to_owned())?;
    let client = reqwest::blocking::Client::builder()
        .timeout(Duration::from_secs(60))
        .redirect(reqwest::redirect::Policy::none())
        .build()
        .map_err(|_| "OpenBot couldn't ask your earlier OpenBot's backend".to_owned())?;
    let mut records = Vec::new();
    for container in containers {
        let mut url = api.clone();
        url.path_segments_mut()
            .map_err(|_| "your earlier OpenBot's backend address isn't readable".to_owned())?
            .extend(["api", "v1", "learning", "containers", container, "skills"]);
        let answer = client
            .get(url)
            .bearer_auth(&*key)
            .send()
            .map_err(|_| "your earlier OpenBot's backend didn't answer".to_owned())?;
        match answer.status().as_u16() {
            200 => {
                let bytes = answer
                    .bytes()
                    .map_err(|_| "your earlier OpenBot's backend didn't answer".to_owned())?;
                records.extend(records_of(container, &bytes)?);
            }
            status => {
                let body: Value = answer
                    .bytes()
                    .ok()
                    .and_then(|bytes| serde_json::from_slice(&bytes).ok())
                    .unwrap_or(Value::Null);
                match (status, body["error"]["code"].as_str()) {
                    (404, Some(code)) if NOTHING_LEARNED.contains(&code) => {}
                    (_, Some("REVISION_REVOKED")) => {
                        return Err(
                            "what your Bots learned there was withdrawn, so it can't be read"
                                .to_owned(),
                        )
                    }
                    (_, Some("DELIVERY_DISABLED")) => {
                        return Err(
                            "what your Bots learned there is switched off in your earlier OpenBot, so it can't be read"
                                .to_owned(),
                        )
                    }
                    (_, Some("ENTITLEMENT_REQUIRED")) => {
                        return Err(
                            "your earlier OpenBot's licence doesn't include Learning now, so what your Bots learned can't be read"
                                .to_owned(),
                        )
                    }
                    _ => {
                        return Err(format!(
                            "your earlier OpenBot's backend answered {status} for what your Bots learned"
                        ))
                    }
                }
            }
        }
    }
    Ok(records)
}

/**
The skills scv1's Intelligence learned in the containers the person's Learning `rows` name (and the
shared one), added to `rows` as `learned-skill` records, for the move's bundle. Their count goes in
the manifest (`scv1_tables::extend`), and the check holds the import to it (`scv1_tables::not_arrived`,
`LEARNED_SKILLS`). Skills that can't be read stop the move.
*/
pub fn add_learned_skills(scv1_root: &Path, rows: &mut Vec<Value>) -> Result<usize, String> {
    let learned = learned_skills(scv1_root, &containers(rows))?;
    let count = learned.len();
    rows.extend(learned);
    Ok(count)
}

/// Learned skills the move read, each by its container and name: never logged.
pub type SkillsRead = Vec<(String, String)>;

/// The learned skills among `rows`.
pub fn skills_read(rows: &[Value]) -> SkillsRead {
    rows.iter()
        .filter(|record| record["t"] == "learned-skill")
        .filter_map(|record| {
            Some((
                record["containerId"].as_str()?.to_owned(),
                record["name"].as_str()?.to_owned(),
            ))
        })
        .collect()
}

/// The question of scv1's database for each person's own Learning container, and whose it is.
pub const SPACES_QUERY: &str =
    "select json_build_array(r.container_id, r.user_id)::text from learning_person_spaces r";

/// The `SPACES_QUERY` answer: each container, and whose it is.
pub fn spaces_of(answer: &str) -> Result<Vec<(String, String)>, String> {
    answer
        .lines()
        .map(str::trim)
        .filter(|line| !line.is_empty())
        .map(|line| {
            serde_json::from_str(line).map_err(|_| "whose a Learning space is can't be read".into())
        })
        .collect()
}

/**
The learned skills in use that didn't come along: `not_read`, those the move never read
(`platform_contents::Found::skills_not_read`), and those the check says weren't brought (`said`,
`Verification::learned_skills`). None: not known, as when `said` lacks a part, or is missing while
`sent` skills left.
*/
pub fn left_out(
    not_read: Option<SkillsLeftOut>,
    sent: u64,
    said: Option<&Value>,
) -> Option<SkillsLeftOut> {
    let mut left = not_read?;
    match said {
        None if sent == 0 => {}
        None => return None,
        Some(said) => {
            said.get("renamed")?.as_array()?;
            for name in said.get("leftOutNames")?.as_array()? {
                left.own.push(name.as_str()?.to_owned());
            }
            left.others += said.get("leftOutOthers")?.as_u64()?;
        }
    }
    left.own.sort();
    Some(left)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;

    /**
    The skills the check says weren't brought are left out beside those the move never read. An
    answer that says nothing of them, or not all of it, is not known, unless none left.
    */
    #[test]
    fn skills_the_check_says_werent_brought_are_left_out() {
        let not_read = SkillsLeftOut {
            own: vec!["Trip plans".to_owned()],
            others: 1,
        };
        let said = json!({
            "renamed": [{ "from": "Notes", "to": "Notes 2" }],
            "leftOutNames": ["Budget"],
            "leftOutOthers": 2,
        });
        let left = left_out(Some(not_read.clone()), 5, Some(&said));
        println!("{left:?}");
        assert!(
            left == Some(SkillsLeftOut {
                own: vec!["Budget".to_owned(), "Trip plans".to_owned()],
                others: 3
            })
        );
        assert!(left_out(None, 5, Some(&said)).is_none());
        assert!(left_out(Some(not_read.clone()), 1, None).is_none());
        assert!(left_out(Some(not_read.clone()), 0, None) == Some(not_read.clone()));
        for part in ["renamed", "leftOutNames", "leftOutOthers"] {
            let mut less = said.clone();
            less.as_object_mut().unwrap().remove(part);
            assert!(
                left_out(Some(not_read.clone()), 5, Some(&less)).is_none(),
                "{part}"
            );
        }
        assert_eq!(
            spaces_of("[\"space-ada\", \"ada\"]\n").unwrap(),
            [("space-ada".to_owned(), "ada".to_owned())]
        );
        assert!(spaces_of("[\"space-ada\", null]\n").is_err());
    }

    use std::net::TcpListener;

    fn root(env: &str) -> std::path::PathBuf {
        let dir = std::env::temp_dir().join(format!("scv1-learning-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join(".env"), env).unwrap();
        dir
    }

    /// The settings of an earlier OpenBot whose Platform answers at `port`.
    fn settings_at(port: u16) -> String {
        format!(
            "INTELLIGENCE_API_URL=http://127.0.0.1:{port}\nCPK_INTELLIGENCE_API_KEY=made-up-key\n"
        )
    }

    fn zip_of(files: &[(&str, &str)]) -> Vec<u8> {
        let mut writer = zip::ZipWriter::new(std::io::Cursor::new(Vec::new()));
        let options = zip::write::SimpleFileOptions::default()
            .compression_method(zip::CompressionMethod::Stored);
        for (name, text) in files {
            writer.start_file(*name, options).unwrap();
            writer.write_all(text.as_bytes()).unwrap();
        }
        writer.finish().unwrap().into_inner()
    }

    /// scv1's Intelligence as it serves skills: the person's space has one, the shared one none.
    fn serve(zip: Vec<u8>, key: &'static str) -> (u16, std::thread::JoinHandle<Vec<String>>) {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        let handle = std::thread::spawn(move || {
            let mut asked = Vec::new();
            for _ in 0..2 {
                let (mut stream, _) = listener.accept().unwrap();
                let mut buffer = [0u8; 8192];
                let read = stream.read(&mut buffer).unwrap();
                let request = String::from_utf8_lossy(&buffer[..read]).to_string();
                let path = request.split_whitespace().nth(1).unwrap_or("").to_owned();
                let authorized = request
                    .to_ascii_lowercase()
                    .contains(&format!("authorization: bearer {key}"));
                asked.push(path.clone());
                if authorized && path.contains("/user-") {
                    write!(
                        stream,
                        "HTTP/1.1 200 OK\r\ncontent-type: application/zip\r\ncontent-length: {}\r\nconnection: close\r\n\r\n",
                        zip.len()
                    )
                    .unwrap();
                    stream.write_all(&zip).unwrap();
                } else {
                    let body = problem("CONTAINER_NOT_FOUND", "not_found");
                    write!(
                        stream,
                        "HTTP/1.1 404 Not Found\r\ncontent-type: application/json\r\ncontent-length: {}\r\nconnection: close\r\n\r\n{body}",
                        body.len()
                    )
                    .unwrap();
                }
            }
            asked
        });
        (port, handle)
    }

    #[test]
    fn the_skills_scv1_learned_in_the_persons_space_are_read_for_the_move_with_their_files() {
        let zip = zip_of(&[
            (
                "manifest.json",
                r#"{"schemaVersion":1,"revision":"native-r3-c7","skills":[{"name":"weekly-report","description":"How the report is written.","files":[{"path":"SKILL.md","size":1,"sha256":"x"}]}]}"#,
            ),
            (
                "weekly-report/SKILL.md",
                "# Weekly report\nShort, with numbers.\n",
            ),
        ]);
        let (port, server) = serve(zip, "made-up-key");
        let root = root(&format!(
            "INTELLIGENCE_API_URL=http://127.0.0.1:{port}\nCPK_INTELLIGENCE_API_KEY=made-up-key\n"
        ));
        let rows = vec![json!({
            "t": "row",
            "table": "learning_person_spaces",
            "row": { "userId": "person", "containerId": "user-abc" },
        })];
        let wanted = containers(&rows);
        assert_eq!(wanted, vec!["openbot".to_owned(), "user-abc".to_owned()]);
        let records = learned_skills(&root, &wanted).unwrap();
        assert_eq!(
            records,
            vec![json!({
                "t": "learned-skill",
                "containerId": "user-abc",
                "revision": "native-r3-c7",
                "name": "weekly-report",
                "description": "How the report is written.",
                "files": [{ "path": "SKILL.md", "content": "# Weekly report\nShort, with numbers.\n" }],
            })]
        );
        let asked = server.join().unwrap();
        assert_eq!(
            asked,
            vec![
                "/api/v1/learning/containers/openbot/skills".to_owned(),
                "/api/v1/learning/containers/user-abc/skills".to_owned(),
            ]
        );
        // The key is in no record.
        assert!(!serde_json::to_string(&records)
            .unwrap()
            .contains("made-up-key"));
    }

    /// An export as scv1 serves it once the move added its rows: part 1 the manifest, the rest data.
    struct Served(std::collections::HashMap<u32, Vec<u8>>);

    impl crate::move_to_cloud::Local for Served {
        fn estimate(&mut self) -> Result<crate::move_to_cloud::Estimate, String> {
            unreachable!()
        }
        fn create_export(
            &mut self,
            _: Option<&Value>,
            _: bool,
        ) -> Result<crate::move_to_cloud::Export, String> {
            unreachable!()
        }
        fn export(&mut self, _: &str) -> Result<crate::move_to_cloud::Export, String> {
            unreachable!()
        }
        fn download(&mut self, _: &str, part: u32, from: u64) -> Result<Vec<u8>, String> {
            Ok(self.0[&part][from as usize..].to_vec())
        }
    }

    fn verified(kinds: &[(&str, u64)]) -> crate::move_to_cloud::Verification {
        crate::move_to_cloud::Verification {
            matches: true,
            kinds: kinds
                .iter()
                .map(|(kind, found)| crate::move_to_cloud::VerifiedKind {
                    kind: (*kind).to_owned(),
                    expected: *found,
                    found: *found,
                    left_out: 0,
                    no_longer_here: 0,
                })
                .collect(),
            notes: Vec::new(),
            reconnect: Vec::new(),
            carried: Vec::new(),
            learned_skills: None,
            accounted: Some(vec![Default::default()]),
            not_matching: Vec::new(),
            holds_routines: false,
        }
    }

    #[test]
    fn learned_skills_go_with_the_move_and_are_held_to_what_arrived() {
        use crate::move_to_cloud::Local;
        let zip = zip_of(&[
            (
                "manifest.json",
                r#"{"schemaVersion":1,"revision":"native-r3-c7","skills":[{"name":"weekly-report","description":"How the report is written.","files":[{"path":"SKILL.md","size":1,"sha256":"x"}]}]}"#,
            ),
            ("weekly-report/SKILL.md", "# Weekly report\n"),
        ]);
        let (port, server) = serve(zip, "made-up-key");
        let root = root(&format!(
            "INTELLIGENCE_API_URL=http://127.0.0.1:{port}\nCPK_INTELLIGENCE_API_KEY=made-up-key\n"
        ));
        let mut rows = vec![json!({
            "t": "row",
            "table": "learning_person_spaces",
            "row": { "userId": "person", "containerId": "user-abc" },
        })];
        assert_eq!(add_learned_skills(&root, &mut rows).unwrap(), 1);
        server.join().unwrap();

        // The bundle as the move sends it, read as it goes.
        let manifest = br#"{"sourcePersonId":"person","counts":[],"dataParts":[{"number":2,"bytes":0,"sha256":"00"}]}"#;
        let extended = crate::scv1_tables::extend(manifest, &rows).unwrap();
        let sent: Value = serde_json::from_slice(&extended.manifest).unwrap();
        assert_eq!(sent["learned"], 1);
        let mut parts = std::collections::HashMap::from([(1, extended.manifest.clone())]);
        for (part, bytes) in &extended.parts {
            parts.insert(part.number, bytes.clone());
        }
        let numbers: Vec<u32> = parts.keys().copied().collect();
        let mut tap = crate::scv1_computer_files::Tap::new(Served(parts));
        for number in numbers {
            tap.download("e", number, 0).unwrap();
        }
        let carried = tap.reading().lock().unwrap().carried().unwrap().rows;
        assert_eq!(carried.get(crate::scv1_tables::LEARNED_SKILLS), Some(&1));

        // Not arrived: named, and the earlier OpenBot stays. Arrived: nothing is said.
        assert_eq!(
            crate::scv1_tables::not_arrived(
                &carried,
                &verified(&[("rows:learning_person_spaces", 1)])
            ),
            vec![crate::scv1_tables::LEARNED_SAID.to_owned()]
        );
        assert!(crate::scv1_tables::not_arrived(
            &carried,
            &verified(&[
                ("rows:learning_person_spaces", 1),
                ("rows:learned_skills", 1)
            ])
        )
        .is_empty());
    }

    /// The record of a move whose check matched, from an earlier OpenBot with `settings` whose
    /// Platform's database has `published` in use (project, container and name), with how many
    /// Skills left.
    fn moved(
        settings: &str,
        published: &[(&str, &str, &str)],
    ) -> (crate::move_waiting::Waiting, usize) {
        use crate::platform_contents::{found, TABLES_QUERY};
        let mut rows = vec![json!({
            "t": "row",
            "table": "learning_person_spaces",
            "row": { "userId": "person", "containerId": "user-abc" },
        })];
        let sent = add_learned_skills(&root(settings), &mut rows).unwrap();
        let there = found(&mut |_, query| {
            Ok(if query == crate::scv1_tables::DATABASES_QUERY {
                "platform_app\n".to_owned()
            } else if query == TABLES_QUERY {
                "cpki.learning_skills=true\n".to_owned()
            } else if query.contains("json_build_array") {
                published
                    .iter()
                    .map(|skill| json!(skill).to_string() + "\n")
                    .collect()
            } else {
                String::new()
            })
        })
        .unwrap();
        let spaces = [("user-abc".to_owned(), "person".to_owned())];
        let mut record = crate::move_waiting::Waiting {
            alone: true,
            released: true,
            complete: true,
            left_out: Some(Vec::new()),
            skills_not_read: there.skills_not_read(&skills_read(&rows), Some(&spaces), "person"),
            skills_sent: sent > 0,
            ..Default::default()
        };
        record.answered_with(&crate::move_to_cloud::Verification {
            learned_skills: Some(json!({
                "renamed": [], "leftOutNames": [], "leftOutOthers": 0
            })),
            ..verified(&[])
        });
        (record, sent)
    }

    /**
    Every learned Skill in use in the earlier OpenBot came along, or the person's screen names it and
    the earlier OpenBot stays: one in another project under the same container, and all of them when
    none could be read. When every one came, or there is none, it goes.
    */
    #[test]
    fn every_learned_skill_came_along_or_is_named_and_keeps_the_earlier_openbot() {
        let weekly = ("o1:7", "user-abc", "weekly-report");
        let elsewhere = ("o1:8", "openbot", "trip-plans");
        let serving = || {
            let (port, server) = serve(
                zip_of(&[
                    (
                        "manifest.json",
                        r#"{"schemaVersion":1,"revision":"native-r3-c7","skills":[{"name":"weekly-report","description":"How the report is written.","files":[{"path":"SKILL.md","size":1,"sha256":"x"}]}]}"#,
                    ),
                    ("weekly-report/SKILL.md", "# Weekly report\n"),
                ]),
                "made-up-key",
            );
            (settings_at(port), server)
        };
        let nothing_learned = || {
            let (port, server) = answer_in_turn(vec![
                (404, problem("CONTAINER_NOT_FOUND", "not_found")),
                (404, problem("CONTAINER_NOT_FOUND", "not_found")),
            ]);
            (settings_at(port), server)
        };
        let reads_nothing = "CPK_INTELLIGENCE_API_KEY=made-up-key\n";
        let mut wrong = Vec::new();
        let mut look = |case: &str, settings: &str, in_use: &[_], sends: usize, named: &[&str]| {
            let (mut record, sent) = moved(settings, in_use);
            let logged = format!("{record:?} {:?}", record.skills_left_out);
            let shown = record.to_confirm().skills_left_out.unwrap_or_default();
            let mut goes = vec![crate::move_waiting::removal_allowed(&record)];
            // The box starts unticked. Confirmed like that, then with it ticked.
            assert!(!record.skills_let_go, "{case}");
            record.confirmed = Some(record.key());
            goes.push(crate::move_waiting::removal_allowed(&record));
            record.skills_let_go = true;
            goes.push(crate::move_waiting::removal_allowed(&record));
            println!(
                "{case}: {} in use, {sent} came along, named {:?}; the earlier OpenBot goes: \
                 unasked {}, confirmed without the box {}, with it {}",
                in_use.len(),
                shown.own,
                goes[0],
                goes[1],
                goes[2]
            );
            if sent != sends
                || shown.own != named
                || shown.others != 0
                || goes != [named.is_empty(), named.is_empty(), true]
                || in_use.iter().any(|(_, _, name)| logged.contains(name))
            {
                wrong.push(case.to_owned());
            }
        };

        let (settings, server) = serving();
        look("every one came", &settings, &[weekly], 1, &[]);
        server.join().unwrap();
        let (settings, server) = nothing_learned();
        look(
            "only in another project",
            &settings,
            &[elsewhere],
            0,
            &["trip-plans"],
        );
        server.join().unwrap();
        let (settings, server) = serving();
        look(
            "the same name in another project too",
            &settings,
            &[weekly, ("o1:8", "user-abc", "weekly-report")],
            1,
            &["weekly-report"],
        );
        server.join().unwrap();
        let (settings, server) = serving();
        look(
            "the same name in another container too",
            &settings,
            &[weekly, ("o1:7", "openbot", "weekly-report")],
            1,
            &["weekly-report"],
        );
        server.join().unwrap();
        look(
            "none came along",
            reads_nothing,
            &[weekly, ("o1:7", "openbot", "budget")],
            0,
            &["budget", "weekly-report"],
        );
        look("none came along, none learned", reads_nothing, &[], 0, &[]);
        assert!(wrong.is_empty(), "{wrong:?}");
    }

    /// Skills that left and that the check says weren't brought are answered for; one it says nothing
    /// of is still missing.
    #[test]
    fn a_skill_the_check_says_nothing_of_is_missing_beside_those_left_out() {
        let carried =
            std::collections::HashMap::from([(crate::scv1_tables::LEARNED_SKILLS.to_owned(), 5)]);
        let missing = |others: u64| {
            let mut answer = verified(&[("rows:learned_skills", 3)]);
            answer.learned_skills = Some(json!({
                "renamed": [], "leftOutNames": ["Budget"], "leftOutOthers": others
            }));
            crate::scv1_tables::not_arrived(&carried, &answer)
        };
        assert_eq!(missing(1), Vec::<String>::new());
        assert_eq!(missing(0), [crate::scv1_tables::LEARNED_SAID]);
    }

    #[test]
    fn a_revoked_revision_there_is_an_error_never_nothing_learned() {
        // The shared space: nothing learned. The person's: its revision withdrawn.
        let error = asked_with(vec![
            (404, problem("CONTAINER_NOT_FOUND", "not_found")),
            (410, problem("REVISION_REVOKED", "permission")),
        ])
        .unwrap_err();
        assert!(error.contains("withdrawn"), "{error}");
    }

    /// An error as scv1's Intelligence answers it on this route: `{"error":{"code",...}}`.
    fn problem(code: &str, category: &str) -> String {
        format!(
            r#"{{"error":{{"code":"{code}","message":"From the backend.","category":"{category}","retryable":false}},"requestId":"req","traceId":"trace"}}"#
        )
    }

    /// scv1's Intelligence answering each request in turn with `(status, body)`.
    fn answer_in_turn(answers: Vec<(u16, String)>) -> (u16, std::thread::JoinHandle<()>) {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        let handle = std::thread::spawn(move || {
            for (status, body) in answers {
                let (mut stream, _) = listener.accept().unwrap();
                let mut buffer = [0u8; 8192];
                let _ = stream.read(&mut buffer).unwrap();
                let reason = match status {
                    403 => "Forbidden",
                    404 => "Not Found",
                    410 => "Gone",
                    _ => "Other",
                };
                write!(
                    stream,
                    "HTTP/1.1 {status} {reason}\r\ncontent-type: application/json\r\ncontent-length: {}\r\nconnection: close\r\n\r\n{body}",
                    body.len()
                )
                .unwrap();
            }
        });
        (port, handle)
    }

    fn asked_with(answers: Vec<(u16, String)>) -> Result<Vec<Value>, String> {
        let count = answers.len();
        let (port, server) = answer_in_turn(answers);
        let root = root(&format!(
            "INTELLIGENCE_API_URL=http://127.0.0.1:{port}\nCPK_INTELLIGENCE_API_KEY=made-up-key\n"
        ));
        let wanted: Vec<String> = ["openbot", "user-abc"][..count]
            .iter()
            .map(|name| (*name).to_owned())
            .collect();
        let read = learned_skills(&root, &wanted);
        // A stop on the first answer leaves the second unasked: let the server go.
        if read.is_err() && count == 2 {
            let _ = std::net::TcpStream::connect(("127.0.0.1", port));
        }
        server.join().unwrap();
        read
    }

    #[test]
    fn skills_kept_with_delivery_off_or_without_learning_in_the_licence_keep_the_earlier_openbot() {
        for code in ["DELIVERY_DISABLED", "ENTITLEMENT_REQUIRED"] {
            let read = asked_with(vec![(403, problem(code, "permission"))]);
            assert!(
                read.is_err(),
                "{code} was read as nothing learned: {read:?}"
            );
        }
    }

    #[test]
    fn an_answer_that_cant_be_read_keeps_the_earlier_openbot() {
        for (status, body) in [
            (404, String::new()),
            (404, "<html>Not Found</html>".to_owned()),
            (403, String::new()),
            (404, r#"{"error":{}}"#.to_owned()),
            // Every Intelligence an earlier OpenBot installed serves this route, so a 404 saying
            // it isn't there is not a sign that nothing was learned.
            (404, problem("ROUTE_NOT_FOUND", "not_found")),
        ] {
            let read = asked_with(vec![(status, body.clone())]);
            assert!(
                read.is_err(),
                "{status} {body:?} was read as nothing learned: {read:?}"
            );
        }
    }

    #[test]
    fn an_install_that_never_learned_has_nothing_to_carry() {
        // The shared space never made, the person's made with nothing published yet.
        assert_eq!(
            asked_with(vec![
                (404, problem("CONTAINER_NOT_FOUND", "not_found")),
                (404, problem("REVISION_NOT_FOUND", "not_found")),
            ])
            .unwrap(),
            Vec::<Value>::new()
        );
    }

    #[test]
    fn an_intelligence_somewhere_other_than_this_computer_is_never_asked() {
        let root = root(
            "INTELLIGENCE_API_URL=https://intelligence.example.test\nCPK_INTELLIGENCE_API_KEY=made-up-key\n",
        );
        assert!(learned_skills(&root, &["openbot".to_owned()]).is_err());
    }
}
