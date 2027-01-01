use super::*;
use crate::move_to_cloud::{Estimate, Export, Local, THIS_COMPUTERS_ORGANIZATION};
use crate::scv1_computer_files::Tap;
use crate::scv1_tables::WithRegularRows;
use std::collections::HashMap;
use std::io::{Read, Write};
use std::net::TcpListener;
use std::path::PathBuf;
use std::process::Command;
use std::sync::{Arc, Mutex};

/// A PostgreSQL of its own, in a folder of its own, stopped and removed when dropped.
pub(crate) struct Scratch {
    dir: PathBuf,
    port: u16,
}

impl Scratch {
    /// None when this computer has no PostgreSQL to start (`initdb`, `pg_ctl`, `psql`).
    pub(crate) fn start() -> Option<Scratch> {
        let found = |program: &str| {
            Command::new(program)
                .arg("--version")
                .output()
                .is_ok_and(|out| out.status.success())
        };
        if !["initdb", "pg_ctl", "psql"]
            .iter()
            .all(|program| found(program))
        {
            println!("no PostgreSQL on this computer: skipped");
            return None;
        }
        static STARTED: std::sync::atomic::AtomicU32 = std::sync::atomic::AtomicU32::new(0);
        let nth = STARTED.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
        let dir = std::env::temp_dir().join(format!("ob-sl-{}-{nth}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let data = dir.join("data");
        let made = Command::new("initdb")
            .args(["-U", "openbot", "-A", "trust", "--no-sync", "-D"])
            .arg(&data)
            .output()
            .unwrap();
        assert!(
            made.status.success(),
            "{}",
            String::from_utf8_lossy(&made.stderr)
        );
        let port = TcpListener::bind("127.0.0.1:0")
            .unwrap()
            .local_addr()
            .unwrap()
            .port();
        let scratch = Scratch { dir, port };
        let started = Command::new("pg_ctl")
            .arg("-D")
            .arg(&data)
            .arg("-o")
            .arg(format!(
                "-p {port} -k {} -c listen_addresses=",
                scratch.dir.display()
            ))
            .args(["-w", "-l"])
            .arg(scratch.dir.join("log"))
            .arg("start")
            .output()
            .unwrap();
        assert!(
            started.status.success(),
            "{}",
            String::from_utf8_lossy(&started.stderr)
        );
        Some(scratch)
    }

    /// Where this server listens: its socket's folder and its port.
    pub(crate) fn address(&self) -> (PathBuf, u16) {
        (self.dir.clone(), self.port)
    }

    /// `sql` asked as the move asks native's database (`psql -qtA`), its answer as text.
    pub(crate) fn ask(&self, sql: &str) -> Result<String, String> {
        let out = Command::new("psql")
            .arg("-h")
            .arg(&self.dir)
            .args([
                "-p",
                &self.port.to_string(),
                "-U",
                "openbot",
                "-d",
                "postgres",
            ])
            .args(["-X", "-v", "ON_ERROR_STOP=1", "-qtA", "-c", sql])
            .output()
            .map_err(|error| error.to_string())?;
        if !out.status.success() {
            return Err(String::from_utf8_lossy(&out.stderr).into_owned());
        }
        Ok(String::from_utf8_lossy(&out.stdout).into_owned())
    }
}

impl Drop for Scratch {
    fn drop(&mut self) {
        let _ = Command::new("pg_ctl")
            .arg("-D")
            .arg(self.dir.join("data"))
            .args(["-m", "immediate", "stop"])
            .output();
        let _ = std::fs::remove_dir_all(&self.dir);
    }
}

/// The two tables of native's database skill files live in, as its schema has them: a Bot's own
/// skill with a script, one OpenBot ships with one, and the person's own skill with only its SKILL.md.
const NATIVE: &str = "
    create table skills (id text primary key, bot_id text, origin text not null);
    create table skill_files (skill_id text not null references skills(id), path text not null,
        bytes bytea not null, primary key (skill_id, path));
    insert into skills values ('bots', 'bot_1', 'custom'), ('shipped', null, 'catalogue'),
        ('mine', null, 'custom');
    insert into skill_files values ('bots', 'SKILL.md', ''), ('bots', 'run.sh', ''),
        ('shipped', 'SKILL.md', ''), ('shipped', 'tool.py', ''), ('mine', 'SKILL.md', '');
";

/// A file kept beside the person's own skill: one that stays where Bot Admin is off.
const BESIDE_MINE: &str = "insert into skill_files values ('mine', 'notes/plan.md', '')";

#[test]
fn a_native_move_says_files_of_skills_outside_bots_stay_only_where_its_server_has_bot_admin_off() {
    let Some(native) = Scratch::start() else {
        return;
    };
    native.ask(NATIVE).unwrap();
    let left = |setting: Option<&str>| {
        skills_left(
            true,
            Ok(setting.map(str::to_owned)),
            THIS_COMPUTERS_ORGANIZATION,
            &mut |sql| native.ask(sql),
        )
        .unwrap()
    };
    let stay = SkillsLeft {
        source_removed: true,
        files_stay: true,
    };
    let none_stay = SkillsLeft {
        source_removed: true,
        files_stay: false,
    };

    // Only files of a Bot's own skill and of shipped skills, and the person's SKILL.md: none stay.
    assert_eq!(left(None), none_stay);

    native.ask(BESIDE_MINE).unwrap();
    // Native's server is started with no test organizations: Bot Admin is off, the file stays.
    assert_eq!(left(None), stay);
    // Named elsewhere, or as `system`: still off here.
    assert_eq!(left(Some("org_other, system")), stay);
    // Named, as the server reads the list: Bot Admin is on, every moved skill's files go.
    assert_eq!(left(Some(" org_other , default ,")), none_stay);
    assert!(!bot_admin_on(Some("system"), "system"));
}

/// Regular's two tables, as a move into native reads them: the person's own skill with a script and a
/// picture, one with no owner, a Bot's own, one OpenBot ships, and somebody else's.
const REGULAR: &str = "
    create table skills (id text primary key, owner_user_id text, bot_id text, origin text not null);
    create table skill_files (skill_id text not null references skills(id), path text not null,
        bytes bytea not null, size_bytes integer not null,
        created_at timestamptz not null default now(), primary key (skill_id, path));
    create table agent_profiles (agent_id text primary key, deleted_at timestamptz);
    insert into agent_profiles values ('bot_1', null), ('bot_2', now());
    insert into skills values ('mine', 'ada', null, 'yours'), ('nobodys', null, null, 'yours'),
        ('bots', 'ada', 'bot_1', 'yours'), ('shipped', null, null, 'catalogue'),
        ('bobs', 'bob', null, 'yours');
    insert into skill_files (skill_id, path, bytes, size_bytes) values
        ('mine', 'SKILL.md', convert_to('# Report', 'UTF8'), 8),
        ('mine', 'scripts/run.sh', convert_to(E'echo \"hi\"\\necho ''\u{fc}''\\n', 'UTF8'), 20),
        ('mine', 'assets/chart.png', decode(repeat('00ff0a0d', 300), 'hex'), 1200),
        ('nobodys', 'SKILL.md', convert_to('# Note', 'UTF8'), 6),
        ('bots', 'SKILL.md', '', 0), ('shipped', 'tool.py', '', 0), ('bobs', 'SKILL.md', '', 0);
";

/**
The files of the person's own skills are read whole for a move into native, whatever their bytes: a
Bot's own come with the export, OpenBot's are there already, and somebody else's aren't theirs. A
database from before skill files or before a Bot's own skills has the rest; one that can't be asked is
the error, never none.
*/
#[test]
fn the_files_of_a_persons_own_skills_are_read_whole() {
    use base64::Engine as _;
    let Some(regular) = Scratch::start() else {
        return;
    };
    assert_eq!(
        own_skill_files("ada", &mut |sql| regular.ask(sql)),
        Ok(vec![])
    );
    regular.ask(REGULAR).unwrap();
    let read = || {
        let mut files: Vec<(String, String, Vec<u8>)> =
            own_skill_files("ada", &mut |sql| regular.ask(sql))
                .unwrap()
                .iter()
                .map(|record| {
                    assert_eq!(
                        (&record["t"], &record["table"]),
                        (&"row".into(), &SKILL_FILES.into())
                    );
                    let row = &record["row"];
                    assert!(row["createdAt"]["$date"].is_string(), "{row}");
                    let bytes = base64::engine::general_purpose::STANDARD
                        .decode(row["bytes"]["$bytes"].as_str().unwrap())
                        .unwrap();
                    let text = |name: &str| row[name].as_str().unwrap().to_owned();
                    (text("skillId"), text("path"), bytes)
                })
                .collect();
        files.sort();
        files
    };
    let whole = vec![
        ("mine".into(), "SKILL.md".into(), b"# Report".to_vec()),
        (
            "mine".into(),
            "assets/chart.png".into(),
            [0, 255, 10, 13].repeat(300),
        ),
        (
            "mine".into(),
            "scripts/run.sh".into(),
            "echo \"hi\"\necho '\u{fc}'\n".into(),
        ),
        ("nobodys".into(), "SKILL.md".into(), b"# Note".to_vec()),
    ];
    assert_eq!(read(), whole);
    // From before a Bot had skills of its own.
    regular
        .ask("delete from skill_files where skill_id = 'bots'; alter table skills drop column bot_id")
        .unwrap();
    assert_eq!(read(), whole);

    let unread = own_skill_files("ada", &mut |_| Err("psql: connection refused".into()));
    assert!(unread.is_err(), "a failed query read as no files");
    let odd = own_skill_files("ada", &mut |sql| {
        Ok(if sql.contains("to_regclass") {
            "t"
        } else {
            "{\"skill_id\":"
        }
        .into())
    });
    assert!(odd.is_err(), "a row that can't be read went missing");
    assert!(own_skill_files("ada'; drop table skills; --", &mut |sql| regular.ask(sql)).is_err());
}

/// Regular's export as its server serves it: the manifest, then one data part, a few bytes at a time.
struct Regular(HashMap<u32, Vec<u8>>);

impl Regular {
    fn exporting(records: &[Value]) -> Self {
        Self::of_lines(
            &records
                .iter()
                .map(|it| format!("{it}\n"))
                .collect::<String>(),
        )
    }

    fn of_lines(lines: &str) -> Self {
        let mut gzip = flate2::write::GzEncoder::new(Vec::new(), flate2::Compression::default());
        gzip.write_all(lines.as_bytes()).unwrap();
        let data = gzip.finish().unwrap();
        let manifest = json!({"sourcePersonId": "ada", "counts": [], "dataParts": [
            {"number": 2, "bytes": data.len(), "sha256": sha256(&data)}]});
        Self(HashMap::from([(1, manifest.to_string().into()), (2, data)]))
    }
}

fn sha256(bytes: &[u8]) -> String {
    use sha2::{Digest, Sha256};
    let digest = Sha256::digest(bytes);
    digest.iter().map(|byte| format!("{byte:02x}")).collect()
}

impl Local for Regular {
    fn estimate(&mut self) -> Result<Estimate, String> {
        unreachable!()
    }
    fn create_export(&mut self, _: Option<&Value>, _: bool) -> Result<Export, String> {
        unreachable!()
    }
    fn export(&mut self, id: &str) -> Result<Export, String> {
        let parts: Vec<Value> = [1, 2]
            .iter()
            .map(|number| (number, &self.0[number]))
            .map(|(number, it)| json!({"number": number, "bytes": it.len(), "sha256": sha256(it)}))
            .collect();
        Ok(serde_json::from_value(json!({"id": id, "status": "ready", "parts": parts})).unwrap())
    }
    fn download(&mut self, _: &str, part: u32, from: u64) -> Result<Vec<u8>, String> {
        let left = &self.0[&part][from as usize..];
        Ok(left[..left.len().min(100)].to_vec())
    }
}

/**
A move into native from Regular, whose export carries the person's skills and none of their files but
a Bot's own: the bundle has each file once, with its bytes, and none of OpenBot's own skills. Any that
the check doesn't show arrived keeps the earlier OpenBot. A database that can't be asked ends the
move. Files whose skill the export doesn't have, a deleted Bot's too, stay and never end it: each
skill is named for the person to confirm.
*/
#[test]
fn a_move_into_native_brings_the_files_of_the_persons_own_skills() {
    let Some(regular) = Scratch::start() else {
        return;
    };
    regular.ask(REGULAR).unwrap();
    let skill = |id: &str| json!({"t": "row", "table": "skills", "row": {"id": id}});
    let of_bot = json!({"t": "row", "table": "skill_files",
        "row": {"skillId": "bots", "path": "SKILL.md", "bytes": {"$bytes": ""}}});
    let end = json!({"t": "end", "counts": []});
    let export = [
        skill("mine"),
        skill("nobodys"),
        skill("bots"),
        of_bot.clone(),
        end.clone(),
    ];
    let mut local = Tap::new(WithRegularRows::new(
        Regular::exporting(&export),
        |person: &str| own_skill_files(person, &mut |sql| regular.ask(sql)),
    ));
    let mut stream = Vec::new();
    for part in local.export("e").unwrap().parts {
        let mut bytes = Vec::new();
        while (bytes.len() as u64) < part.bytes {
            bytes.extend(
                local
                    .download("e", part.number, bytes.len() as u64)
                    .unwrap(),
            );
        }
        if part.number > 1 {
            stream.extend(bytes);
        }
    }
    let mut text = String::new();
    flate2::read::MultiGzDecoder::new(&stream[..])
        .read_to_string(&mut text)
        .unwrap();
    let files: Vec<Value> = text
        .lines()
        .map(|line| serde_json::from_str::<Value>(line).unwrap())
        .filter(|record| record["table"] == "skill_files")
        .collect();
    let named: Vec<String> = files
        .iter()
        .map(|file| [&file["row"]["skillId"], &file["row"]["path"]].map(|it| it.as_str().unwrap()))
        .map(|file| file.join("/"))
        .collect();
    let left = local.reading().lock().unwrap().carried().unwrap().rows;
    let keeps = |arrived: usize| {
        let check = json!({"matches": true, "kinds": [
            {"kind": "rows:skills", "expected": 3, "found": 3},
            {"kind": "rows:skill_files", "expected": arrived, "found": arrived}]});
        let check = serde_json::from_value(check).unwrap();
        crate::scv1_tables::keeps(&Default::default(), Some(&left), &check)
    };
    println!(
        "in the bundle: {named:?}; one arrived, what keeps the old one: {:?}",
        keeps(1)
    );
    assert_eq!(
        named,
        [
            "bots/SKILL.md",
            "mine/SKILL.md",
            "mine/assets/chart.png",
            "mine/scripts/run.sh",
            "nobodys/SKILL.md"
        ]
    );
    // Their bytes are held by the test above.
    assert_eq!(files[1]["row"]["bytes"], json!({"$bytes": "IyBSZXBvcnQ="}));
    assert!(files.iter().all(|file| file.get(SKILL_NAMED).is_none()));
    assert_eq!(keeps(5), Vec::<String>::new());
    assert_eq!(keeps(4), ["your skills' files"]);
    let named = |rows: Arc<Mutex<Vec<String>>>| rows.lock().unwrap().clone();
    assert_eq!(named(local.inner.left()), Vec::<String>::new());

    let mut unread = WithRegularRows::new(Regular::exporting(&export), |person: &str| {
        own_skill_files(person, &mut |_| Err("psql: connection refused".into()))
    });
    assert!(
        unread.export("e").is_err(),
        "files that can't be read went missing"
    );
    regular
        .ask(
            "insert into skills values ('deleted', 'ada', 'bot_2', 'yours'); insert into skill_files \
             (skill_id, path, bytes, size_bytes) values ('deleted', 'SKILL.md', '', 0)",
        )
        .unwrap();
    let mut without = WithRegularRows::new(
        Regular::exporting(&[skill("nobodys"), of_bot, end]),
        |person: &str| own_skill_files(person, &mut |sql| regular.ask(sql)),
    );
    assert_eq!(without.export("e").unwrap().status, "ready");
    assert_eq!(
        named(without.left()),
        [files_stay_of("deleted"), files_stay_of("mine")]
    );
}

/// Regular's tables a Bot's skills are in: the person's Bot with one of OpenBot's skills switched off, one
/// it no longer ships, and a skill of the person's own; one with every skill switched off; one never
/// given its skills; a deleted one; somebody else's; and the one OpenBot sets up itself, with no owner.
const BOTS_SKILLS: &str = "
    create table agents (id text primary key, name text not null);
    create table agent_profiles (agent_id text primary key, owner_user_id text, deleted_at timestamptz);
    create table enterprise_settings (key text primary key);
    create table skills (slug text primary key, title text not null, origin text not null);
    create table plugin_grants (kind text not null, ref text not null, agent_id text not null,
        granted_by text, granted_as text);
    insert into agents values ('bot_1', 'Errands'), ('bot_2', 'Quiet'), ('bot_3', 'New one'),
        ('bot_4', 'Deleted'), ('bot_5', 'Bob''s'), ('bot_6', 'OpenBot');
    insert into agent_profiles values ('bot_1', 'ada', null), ('bot_2', null, null),
        ('bot_3', 'ada', null), ('bot_4', 'ada', now()), ('bot_5', 'bob', null), ('bot_6', null, null);
    insert into enterprise_settings values ('personal_skills_given:bot_1'),
        ('personal_skills_given:bot_2'), ('personal_skills_given:bot_4'),
        ('personal_skills_given:bot_5'), ('personal_skills_given:bot_6');
    insert into skills values ('skill-creator', 'Write a skill', 'catalogue'),
        ('bot-creator', 'Make a Bot', 'catalogue'), ('tidy-up', 'Tidy \"up\"', 'catalogue'),
        ('mine', 'Mine', 'yours');
    insert into plugin_grants values ('skill', 'skill-creator', 'bot_1', 'ada', 'admin'),
        ('skill', 'tidy-up', 'bot_1', null, null), ('skill', 'mine', 'bot_1', 'ada', null),
        ('mcp', 'skill-creator', 'bot_1', 'ada', null),
        ('skill', 'skill-creator', 'bot_3', 'ada', null),
        ('skill', 'bot-creator', 'bot_4', 'ada', null),
        ('skill', 'bot-creator', 'bot_5', 'bob', null),
        ('skill', 'bot-creator', 'bot_6', null, null), ('skill', 'skill-creator', 'bot_6', null, null);
";

/// The rows of the skills Bots have, in the package `local` gives.
fn grants_in(local: &mut impl Local) -> Vec<Value> {
    let mut stream = Vec::new();
    for part in local.export("e").unwrap().parts {
        let mut bytes = Vec::new();
        while (bytes.len() as u64) < part.bytes {
            bytes.extend(
                local
                    .download("e", part.number, bytes.len() as u64)
                    .unwrap(),
            );
        }
        if part.number > 1 {
            stream.extend(bytes);
        }
    }
    let mut text = String::new();
    flate2::read::MultiGzDecoder::new(&stream[..])
        .read_to_string(&mut text)
        .unwrap();
    text.lines()
        .filter(|line| line.contains("plugin_grants"))
        .map(|line| serde_json::from_str::<Value>(line).unwrap())
        .filter(|record| record["table"] == "plugin_grants")
        .collect()
}

/**
A move into native from Regular with Bot Admin off, whose export says nothing of OpenBot's own skills:
each Bot the export carries comes with exactly those it had, and with a row for each one switched off.
One OpenBot no longer ships, a Bot nobody decided on, and a Bot of theirs not found in the export are
named for the person to confirm and never end the move; Bots with no owner not found in it are counted.
With nothing of that, there is no line, so nothing to confirm. With Bot Admin on the export has them, and they
go once. The same export on its way to OpenBot Cloud says nothing of those switched off. A database that
can't be asked ends the move, with its own sentence.
*/
#[test]
fn a_move_into_native_brings_exactly_the_shipped_skills_each_bot_had() {
    let Some(regular) = Scratch::start() else {
        return;
    };
    regular.ask(BOTS_SKILLS).unwrap();
    let bot = |id: &str| json!({"t": "row", "table": "agents", "row": {"id": id}});
    let bots = [bot("bot_1"), bot("bot_2"), bot("bot_3"), bot("bot_6")];
    let has = |bot: &str| {
        json!({"t": "row", "table": "plugin_grants",
        "row": {"kind": "skill", "ref": "skill-creator", "agentId": bot}})
    };
    let moved_from = |export: Regular| {
        let mut local = WithRegularRows::new(export, |person: &str| {
            shipped_skills(person, &mut |sql| regular.ask(sql))
        });
        let grants = grants_in(&mut local);
        let left = local.left().lock().unwrap().clone();
        (grants, left)
    };
    let moved = |export: &[Value]| moved_from(Regular::exporting(export));
    let off = |bot: &str, skill: &str| {
        json!({"t": "row", "table": "plugin_grants",
        "row": {"kind": "skill-off", "ref": skill, "agentId": bot}})
    };
    let switched_off = [
        off("bot_1", "bot-creator"),
        off("bot_2", "bot-creator"),
        off("bot_2", "skill-creator"),
    ];
    let (grants, left) = moved(&bots);
    println!("in the bundle: {grants:?}; named: {left:?}");
    assert_eq!(
        grants,
        [
            json!({"t": "row", "table": "plugin_grants", "row": {"kind": "skill",
                "ref": "skill-creator", "agentId": "bot_1", "grantedBy": "ada", "grantedAs": "admin"}}),
            switched_off[0].clone(),
            switched_off[1].clone(),
            switched_off[2].clone(),
            json!({"t": "row", "table": "plugin_grants", "row": {"kind": "skill",
                "ref": "skill-creator", "agentId": "bot_3", "grantedBy": "ada", "grantedAs": null}}),
            json!({"t": "row", "table": "plugin_grants", "row": {"kind": "skill",
                "ref": "bot-creator", "agentId": "bot_6", "grantedBy": null, "grantedAs": null}}),
            json!({"t": "row", "table": "plugin_grants", "row": {"kind": "skill",
                "ref": "skill-creator", "agentId": "bot_6", "grantedBy": null, "grantedAs": null}}),
        ]
    );
    let named = [
        not_shipped_here("Tidy \"up\"", "Errands"),
        skills_unknown_of("New one"),
    ];
    assert_eq!(left, named);

    // Bots the export doesn't have: the person's own by name, those with no owner by their number.
    let (_, unowned) = moved(&[bot("bot_1"), bot("bot_3")]);
    println!("without the Bots with no owner, said: {unowned:?}");
    let counted = |count| [vec![unowned_bots_stay(count)], named.to_vec()].concat();
    assert_eq!(unowned, counted(2));
    let (_, left) = moved(&[bot("bot_2"), bot("bot_3"), bot("bot_6")]);
    println!("without the person's own Bot, named: {left:?}");
    let unknown = ["Errands", "New one"].map(skills_unknown_of);
    // One on a line that can't be read isn't found either.
    let whole: String = bots.iter().map(|it| format!("{it}\n")).collect();
    let broken = whole.replace("\"bot_2\"}", "\"bot_2\"");
    assert_ne!(broken, whole);
    let (_, unread) = moved_from(Regular::of_lines(&broken));
    println!("with a Bot's line that can't be read, said: {unread:?}");
    assert_eq!((left, unread), (unknown.to_vec(), counted(1)));

    let has_bot_creator = json!({"t": "row", "table": "plugin_grants",
        "row": {"kind": "skill", "ref": "bot-creator", "agentId": "bot_6"}});
    let had = [has("bot_1"), has("bot_3"), has_bot_creator, has("bot_6")];
    let with_admin = [&bots[..], &had].concat();
    assert_eq!(
        moved(&with_admin).0,
        [&had[..], &switched_off].concat(),
        "a skill went twice, or one switched off isn't said"
    );
    // As `desktop_move` puts a move to OpenBot Cloud together.
    let mut to_cloud = crate::move_earlier::Keep::new(
        crate::move_left_behind::WithLeftBehind::new(Regular::exporting(&with_admin), |_: &str| {
            Ok(Vec::new())
        }),
    );
    assert_eq!(grants_in(&mut to_cloud), had);

    // Every skill still shipped and every Bot decided on, as a normal OpenBot has it: no line at all.
    regular
        .ask(
            "delete from plugin_grants where ref = 'tidy-up'; delete from skills where slug = 'tidy-up'; \
             insert into enterprise_settings values ('personal_skills_given:bot_3')",
        )
        .unwrap();
    assert_eq!(moved(&bots).1, Vec::<String>::new());

    let unread = shipped_skills("ada", &mut |_| Err("psql: connection refused".into()));
    assert!(unread.is_err(), "a failed query read as no skills");
    assert!(shipped_skills("ada", &mut |_| Ok("{\"bot\":".into())).is_err());
    for said in [FILES_NOT_READ, GRANTS_NOT_READ] {
        assert_eq!(skills_refusal(&format!("x: {said} psql")), Some(said));
    }
    assert_eq!(skills_refusal("psql: connection refused"), None);
}

/**
A Bot Admin setting that can't be read, or a database that can't be asked about skill files, is
never read as "Bot Admin on" or "no files stay": what of skills the move leaves is the error, and
the move ends there, before anything is held or sent.
*/
#[test]
fn a_bot_admin_setting_or_skill_files_that_cant_be_read_end_the_move() {
    let Some(native) = Scratch::start() else {
        return;
    };
    native.ask(NATIVE).unwrap();
    native.ask(BESIDE_MINE).unwrap();
    let unread_setting = skills_left(
        true,
        Err("the server's settings couldn't be read".into()),
        THIS_COMPUTERS_ORGANIZATION,
        &mut |sql| native.ask(sql),
    );
    println!("Bot Admin setting unreadable: {unread_setting:?}");
    let unread_files = skills_left(true, Ok(None), THIS_COMPUTERS_ORGANIZATION, &mut |_| {
        Err("psql: connection refused".into())
    });
    println!("skill-file query fails: {unread_files:?}");
    assert!(unread_setting.is_err(), "a failed setting read as off");
    assert!(unread_files.is_err(), "a failed query read as empty");
}

/// Regular's tables the default apps are in: all three switched on once, and one not there any more,
/// beside an app the person added.
const DEFAULT_APPS_THERE: &str = "
    create table agents (id text primary key, name text not null);
    create table agent_profiles (agent_id text primary key, owner_user_id text, deleted_at timestamptz);
    create table enterprise_settings (key text primary key, value jsonb not null);
    create table mcp_servers (id text primary key);
    insert into agents values ('bot_1', 'Errands'), ('a_starter', 'Starter'),
        ('personal-assistant', 'Personal Assistant');
    insert into agent_profiles values ('bot_1', 'ada', null), ('a_starter', null, null),
        ('personal-assistant', null, null);
    insert into enterprise_settings values ('personal_default_apps',
        '{\"value\": [\"exa\", \"firecrawl\", \"parallel\"]}');
    insert into mcp_servers values ('exa'), ('firecrawl'), ('notion');
";

/**
A move into native from Regular: a default app the server there switched on once and that isn't there
any more goes as one row that says it is off, on the person's Assistant, or on another Bot of theirs
where the export doesn't carry it. One that is there, or was never switched on, says nothing. An
export with no Bot to say it on, and a list that can't be read, end the move with its own sentence.
*/
#[test]
fn a_default_app_switched_off_goes_as_off_into_native() {
    let Some(regular) = Scratch::start() else {
        return;
    };
    regular.ask(DEFAULT_APPS_THERE).unwrap();
    let bot = |id: &str| json!({"t": "row", "table": "agents", "row": {"id": id}});
    let moved = |bots: &[&str]| {
        let export: Vec<Value> = bots.iter().map(|id| bot(id)).collect();
        let mut local = WithRegularRows::new(Regular::exporting(&export), |person: &str| {
            apps_off(person, &mut |sql| regular.ask(sql))
        });
        let rows = grants_in(&mut local);
        let left = local.left().lock().unwrap().clone();
        println!("in the bundle: {rows:?}; named: {left:?}");
        (rows, left)
    };
    let off = |app: &str, bot: &str| {
        json!({"t": "row", "table": "plugin_grants",
            "row": {"kind": "app-off", "ref": app, "agentId": bot}})
    };
    let set = |sql: &str| regular.ask(sql).unwrap();
    let all = ["a_starter", "bot_1", "personal-assistant"];
    let nothing = (Vec::<Value>::new(), Vec::<String>::new());

    // All three switched on once, two there: exactly the third.
    assert_eq!(
        moved(&all),
        (vec![off("parallel", "personal-assistant")], vec![])
    );
    // The Assistant, which has no owner, not in the export: on a Bot of the person's own, then on
    // another with no owner. None of them there: the move ends.
    assert_eq!(
        moved(&["a_starter", "bot_1"]),
        (vec![off("parallel", "bot_1")], vec![])
    );
    assert_eq!(
        moved(&["a_starter"]),
        (vec![off("parallel", "a_starter")], vec![])
    );
    let mut nobody = WithRegularRows::new(Regular::exporting(&[bot("bobs")]), |person: &str| {
        apps_off(person, &mut |sql| regular.ask(sql))
    });
    let ended = nobody.export("e").map(|_| ()).unwrap_err();
    assert_eq!(skills_refusal(&ended), Some(APPS_NOT_READ), "{ended}");

    // All there.
    set("insert into mcp_servers values ('parallel')");
    assert_eq!(moved(&all), nothing);
    // Not there, and never switched on: not in the list, or no list at all.
    set(
        "delete from mcp_servers where id = 'parallel'; update enterprise_settings \
         set value = '{\"value\": [\"exa\", \"firecrawl\"]}'",
    );
    assert_eq!(moved(&all), nothing);
    set("delete from enterprise_settings");
    assert_eq!(moved(&all), nothing);

    // Never read as "none is off".
    for odd in ["{}", "{\"value\": \"parallel\"}", "{\"value\": [1]}", "[]"] {
        set(&format!(
            "delete from enterprise_settings; insert into enterprise_settings values \
             ('personal_default_apps', '{odd}')"
        ));
        let read = apps_off("ada", &mut |sql| regular.ask(sql));
        assert!(read.is_err(), "{odd}: {read:?}");
    }
    let mut unread = WithRegularRows::new(Regular::exporting(&[bot("bot_1")]), |person: &str| {
        apps_off(person, &mut |_| Err("psql: connection refused".into()))
    });
    assert!(
        unread.export("e").is_err(),
        "a failed query read as none off"
    );
}
