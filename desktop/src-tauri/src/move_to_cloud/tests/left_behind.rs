/*!
A move from native Self-Contained to OpenBot Cloud, end to end, with what OpenBot Cloud doesn't take
counted from a real PostgreSQL: the export declares it (`Manifest.leftBehind`), the person reads it
named before anything is removed, and nothing is removed until they confirm.
*/

use super::*;
use crate::move_left_behind::{self, LeftBehind, WithLeftBehind};
use crate::move_waiting::{self, Finish, Finished};

/// A PostgreSQL of its own, in a folder of its own, stopped and removed when dropped.
struct Scratch {
    dir: PathBuf,
    port: u16,
}

impl Scratch {
    /// None when this computer has no PostgreSQL to start (`initdb`, `pg_ctl`, `psql`).
    fn start() -> Option<Scratch> {
        let found = |program: &str| {
            std::process::Command::new(program)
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
        let nanos = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .subsec_nanos();
        let dir = std::env::temp_dir().join(format!("ob-lb-{}-{nanos}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let data = dir.join("data");
        let made = std::process::Command::new("initdb")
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
        let started = std::process::Command::new("pg_ctl")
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

    /// `sql` asked as the move asks native's database (`psql` on a script), its answer as text.
    fn ask(&self, sql: &str) -> Result<String, String> {
        let out = std::process::Command::new("psql")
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
            .args(["-v", "ON_ERROR_STOP=1", "-qtA", "-c", sql])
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
        let _ = std::process::Command::new("pg_ctl")
            .arg("-D")
            .arg(self.dir.join("data"))
            .args(["-m", "immediate", "stop"])
            .output();
        let _ = std::fs::remove_dir_all(&self.dir);
    }
}

/// The tables of native's database these settings live in, as its schema has them, with Ada (an
/// admin) and Bob (a member) in one organization: one approval rule, one network limit, Chief of
/// Staff instructions and one connected account of Ada's, and rows of Bob's and of OpenBot's own
/// that are not hers to count.
const NATIVE: &str = "
    create table users (id text primary key);
    create table members (id text primary key, organization_id text not null,
        user_id text not null, role text not null default 'member');
    create table approval_rules (id text primary key, organization_id text not null,
        owner_user_id text, created_by text, revoked_at timestamptz);
    create table network_policies (organization_id text primary key, updated_by text,
        policy jsonb);
    create table chief_of_staff_instructions (id text primary key,
        organization_id text not null, owner_user_id text not null, source text not null,
        version integer not null, body text);
    create table delivery_bindings (id text primary key, organization_id text not null,
        owner_user_id text not null, kind text not null);
    insert into users values ('ada'), ('bob');
    insert into members values ('m1', 'org_1', 'ada', 'admin'), ('m2', 'org_1', 'bob', 'member');
    insert into approval_rules values ('r1', 'org_1', 'ada', 'ada', null),
        ('r2', 'org_1', 'bob', 'bob', null), ('r3', 'org_1', 'ada', 'ada', now());
    insert into network_policies values ('org_1', 'ada', '{}');
    insert into chief_of_staff_instructions values
        ('i1', 'org_1', 'ada', 'default', 1, 'as set up'),
        ('i2', 'org_1', 'ada', 'edited', 2, 'Keep my mornings free.');
    insert into delivery_bindings values ('d1', 'org_1', 'ada', 'sms');
";

/// The four that stay, as the person reads them, in the order an export declares them.
const NAMED: [&str; 4] = [
    "Your approval rules: 1",
    "Your Chief of Staff: 1",
    "Where your Bots' computers may connect: 1",
    "The phone numbers and chat accounts you connected: 1",
];

/// An export from native: its manifest (part 1) names Ada, and one data part.
fn native_export() -> MemoryLocal {
    let manifest = serde_json::to_vec(&serde_json::json!({
        "formatVersion": 1,
        "sourcePersonId": "ada",
        "counts": [{"kind": "bots", "count": 2}, {"kind": "conversations", "count": 5}],
        "dataParts": [{"number": 2, "bytes": 4, "sha256": hex(&Sha256::digest(b"data"))}],
    }))
    .unwrap();
    let parts = [manifest, b"data".to_vec()]
        .into_iter()
        .enumerate()
        .map(|(at, bytes)| {
            (
                Part {
                    number: at as u32 + 1,
                    bytes: bytes.len() as u64,
                    sha256: hex(&Sha256::digest(&bytes)),
                },
                bytes,
            )
        })
        .collect();
    MemoryLocal::new(parts)
}

/// A server that doesn't read `leftBehind`: it names none of it, and lets the routines go when told
/// the person confirmed. `echoes`: it sends `OpenBot-Move-Notes` back.
struct ServerWithoutLeftBehind {
    inner: MemoryCloud,
    echoes: bool,
}

impl ServerWithoutLeftBehind {
    fn checked(&self) -> Verification {
        Verification {
            holds_routines: self.echoes,
            ..verification(true, &[("bots", 2, 2, 0), ("conversations", 5, 5, 0)])
        }
    }
    fn echoing(&self, mut import: Import) -> Import {
        import.holds_routines = self.echoes;
        import
    }
}

impl Cloud for ServerWithoutLeftBehind {
    fn create_import(&mut self, source_name: &str) -> Result<Import, Failure> {
        let import = self.inner.create_import(source_name)?;
        Ok(self.echoing(import))
    }
    fn upload(&mut self, id: &str, part: u32, bytes: &[u8]) -> Result<Import, NotSent> {
        let import = self.inner.upload(id, part, bytes)?;
        Ok(self.echoing(import))
    }
    fn apply(&mut self, id: &str) -> Result<Import, String> {
        let import = self.inner.apply(id)?;
        Ok(self.echoing(import))
    }
    fn import(&mut self, id: &str) -> Result<Import, String> {
        let import = self.inner.import(id)?;
        Ok(self.echoing(import))
    }
    fn verification(&mut self, _id: &str) -> Result<Verification, NotChecked> {
        Ok(self.checked())
    }
    fn confirmed(&mut self, _id: &str) -> Result<Verification, NotChecked> {
        Ok(Verification {
            holds_routines: false,
            ..self.checked()
        })
    }
}

/// This computer, its move on record in `dir`, alone, and whether it was removed.
struct NativeHere {
    dir: PathBuf,
    removed: bool,
    /// What `Here::left_out_counts` answers.
    left_out: Option<Vec<move_waiting::LeftOut>>,
    /// Where it moves.
    into: crate::move_waiting::MovedInto,
}

impl Here for NativeHere {
    fn left_out_counts(&mut self) -> Option<Vec<crate::move_waiting::LeftOut>> {
        self.left_out.clone()
    }
    fn skills_left_out(&mut self, _: &Verification) -> Option<crate::move_waiting::SkillsLeftOut> {
        Some(Default::default())
    }
    fn alone(&mut self) -> Result<bool, String> {
        Ok(true)
    }
    fn footprint(&mut self) -> Option<u64> {
        Some(if self.removed { 0 } else { 7 })
    }
    fn moved(&mut self) -> Result<(), String> {
        Ok(())
    }
    fn remove(&mut self) -> Vec<String> {
        self.removed = true;
        Vec::new()
    }
    fn record(&mut self, import: &Import) -> Result<Option<(PathBuf, Waiting)>, String> {
        Ok(Some((
            self.dir.clone(),
            Waiting {
                into: self.into,
                source: self.dir.join("earlier"),
                import_id: import.id.clone(),
                ..Waiting::default()
            },
        )))
    }
}

/// The removal once the person comes back to it (`move_waiting::finish`): Cloud answers as it did.
struct FinishOn<'a> {
    cloud: &'a mut ServerWithoutLeftBehind,
    removed: bool,
}

impl Finish for FinishOn<'_> {
    fn stop(&mut self, _waiting: &Waiting) -> Result<(), String> {
        Ok(())
    }
    fn ran_since_pause(&mut self, _waiting: &Waiting) -> Result<bool, String> {
        Ok(false)
    }
    fn check(&mut self, _waiting: &Waiting) -> Result<Verification, String> {
        Ok(self.cloud.checked())
    }
    fn confirmed(&mut self, waiting: &Waiting) -> Result<Verification, String> {
        self.cloud
            .confirmed(&waiting.import_id)
            .map_err(String::from)
    }
    fn remove(&mut self, _waiting: &Waiting) -> Result<Vec<String>, String> {
        self.removed = true;
        Ok(Vec::new())
    }
}

fn record_dir(name: &str) -> PathBuf {
    let dir = std::env::temp_dir().join(format!("ob-lb-{name}-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    dir
}

/**
One approval rule, one network limit, Chief of Staff instructions and one connected account, in
native's database: OpenBot Cloud takes none of them. The export says each with how many
(`leftBehind`, every table in order), the person reads all four named with their counts before
anything is removed, and nothing is removed until they confirm. The same with a server that doesn't
read `leftBehind`, whether or not it sends `OpenBot-Move-Notes` back.
*/
#[test]
fn what_cloud_doesnt_take_is_named_and_nothing_goes_until_the_person_confirms() {
    let Some(db) = Scratch::start() else { return };
    db.ask(NATIVE).unwrap();

    // Counted as an export counts them: Ada's own rows, and her organization's as its admin.
    let ada = move_left_behind::count("ada", &mut |sql| db.ask(sql)).unwrap();
    let rows = |entries: &[LeftBehind], table: &str| {
        entries
            .iter()
            .find(|entry| entry.table == table)
            .unwrap_or_else(|| panic!("{table} isn't declared: {entries:?}"))
            .rows
    };
    println!("counted for Ada: {:?}", move_left_behind::items(&ada));

    for echoes in [true, false] {
        let dir = record_dir(if echoes { "echoes" } else { "silent" });
        let mut local = WithLeftBehind::new(native_export(), |person: &str| {
            move_left_behind::count(person, &mut |sql| db.ask(sql))
        });
        let mut cloud = ServerWithoutLeftBehind {
            inner: MemoryCloud::default(),
            echoes,
        };
        // The fact a removal needs, which no real move to OpenBot Cloud has yet, set by the test.
        let mut here = NativeHere {
            dir: dir.clone(),
            removed: false,
            left_out: Some(Vec::new()),
            into: crate::move_waiting::MovedInto::Cloud,
        };
        let moved = run(
            &mut local,
            &mut cloud,
            &mut here,
            &asked(),
            &mut Steps::default(),
        )
        .unwrap();

        // The export declares every table, in order, with Ada's counts.
        let manifest: serde_json::Value =
            serde_json::from_slice(&cloud.inner.received[&1]).unwrap();
        println!("declared: {}", manifest["leftBehind"]);
        let declared: Vec<LeftBehind> =
            serde_json::from_value(manifest["leftBehind"].clone()).unwrap_or_default();
        assert_eq!(declared, ada, "the manifest Cloud got declares what stays");

        // Named, with counts, before anything is removed; nothing removed.
        let to_confirm = moved.to_confirm.as_ref();
        let named: Vec<String> = to_confirm
            .map(|confirm| {
                confirm
                    .notes
                    .iter()
                    .flat_map(|note| note.items.clone())
                    .collect()
            })
            .unwrap_or_default();
        println!("echoes {echoes}: removed {}, named {named:?}", here.removed);
        assert!(!here.removed, "removed without the person's confirmation");
        assert!(to_confirm.is_some_and(|confirm| confirm.confirm_needed));
        for line in NAMED {
            assert!(named.iter().any(|item| item == line), "{line} isn't named");
        }

        // Coming back to it without confirming removes nothing.
        let mut finish = FinishOn {
            cloud: &mut cloud,
            removed: false,
        };
        let asked_again = move_waiting::finish(&dir, &mut finish);
        assert!(matches!(asked_again, Finished::Ask(_)), "{asked_again:?}");
        assert!(!finish.removed);
        // Confirmed, after reading them: removed.
        let key = moved.to_confirm.unwrap().key;
        move_waiting::confirm(&dir, &key).unwrap();
        let finished = move_waiting::finish(&dir, &mut finish);
        assert!(matches!(finished, Finished::Removed { .. }), "{finished:?}");
        assert!(finish.removed);
        let _ = std::fs::remove_dir_all(&dir);
    }

    // Each of the four with its count, and nothing of a table native doesn't have.
    assert_eq!(rows(&ada, "approval_rules"), Some(1));
    assert_eq!(rows(&ada, "network_policies"), Some(1));
    assert_eq!(rows(&ada, "chief_of_staff_instructions"), Some(1));
    assert_eq!(rows(&ada, "delivery_bindings"), Some(1));
    assert_eq!(rows(&ada, "saved_logins"), Some(0));
    assert_eq!(move_left_behind::items(&ada), NAMED);
    // A member's count leaves the organization's rows and rules for everybody uncounted.
    let bob = move_left_behind::count("bob", &mut |sql| db.ask(sql)).unwrap();
    assert_eq!(rows(&bob, "approval_rules"), None);
    assert_eq!(rows(&bob, "network_policies"), None);
    assert_eq!(rows(&bob, "chief_of_staff_instructions"), Some(0));
    assert_eq!(rows(&bob, "delivery_bindings"), Some(0));
}

/**
Every count arrived and nobody has to confirm, but whether the export left out something personal
that the person wasn't told of isn't known: the routines go, and the earlier OpenBot stays, stopped,
held by its record, on a move into this computer and to OpenBot Cloud, in the move itself and in a
later try, whose record says `confirmed` was sent and answered. The same where a number is there
that the person wasn't shown, or was shown differently. Nothing left out, or shown as it is: removed.
*/
#[test]
fn what_was_left_out_untold_keeps_the_earlier_openbot() {
    use crate::move_waiting::{Compared, MovedInto};
    let mut seen = Vec::new();
    for (into, target) in [
        (MovedInto::Cloud, Target::Cloud),
        (MovedInto::Native, Target::ThisComputer),
    ] {
        let skills = |count, shown| {
            Some(vec![move_waiting::LeftOut {
                kind: move_waiting::LeftOutKind::SkillsWaiting,
                count,
                shown,
            }])
        };
        for (told, left_out) in [
            (true, Some(Vec::new())),
            (true, skills(3, Some(3))),
            (false, None),
            (false, skills(3, None)),
            (false, skills(3, Some(2))),
        ] {
            let dir = record_dir(&format!("left-out-{into:?}-{told}"));
            std::fs::create_dir_all(dir.join("earlier")).unwrap();
            let mut local = WithLeftBehind::new(native_export(), |_: &str| {
                Ok(move_left_behind::SPECS
                    .iter()
                    .map(|spec| LeftBehind {
                        table: spec.table.to_owned(),
                        rows: Some(0),
                    })
                    .collect())
            });
            let mut cloud = ServerWithoutLeftBehind {
                inner: MemoryCloud::default(),
                echoes: true,
            };
            let mut here = NativeHere {
                dir: dir.clone(),
                removed: false,
                left_out: left_out.clone(),
                into,
            };
            let asked = Asked { target, ..asked() };
            let moved = run(
                &mut local,
                &mut cloud,
                &mut here,
                &asked,
                &mut Steps::default(),
            )
            .unwrap();
            let held = move_waiting::read(&dir)
                .unwrap()
                .is_some_and(|waiting| waiting.kept && waiting.released);
            let said = moved
                .notes
                .first()
                .is_some_and(|note| note == move_waiting::KEPT_NOT_COMPLETE);

            // A later try over a record that says all of it but that.
            let waiting = Waiting {
                into,
                source: dir.join("earlier"),
                import_id: "imp_1".to_owned(),
                alone: true,
                confirmed_sent: true,
                released: true,
                complete: true,
                left_out: left_out.clone(),
                echoed: true,
                skills_not_read: Some(Default::default()),
                compared: Some(Compared::default()),
                ..Waiting::default()
            };
            move_waiting::keep(&dir, &waiting).unwrap();
            let mut finish = FinishOn {
                cloud: &mut cloud,
                removed: false,
            };
            let finished = move_waiting::finish(&dir, &mut finish);
            let kept = matches!(&finished, Finished::Kept { why, .. }
                if why == move_waiting::KEPT_NOT_COMPLETE);
            println!(
                "{into:?}, {left_out:?}: move removed {}, held {held}, said {said}; later try {finished:?}, removed {}",
                here.removed, finish.removed
            );
            seen.push((told, here.removed, held, said, finish.removed, kept));
            let _ = std::fs::remove_dir_all(&dir);
        }
    }
    let told = (true, true, false, false, true, false);
    let untold = (false, false, true, true, false, true);
    let each = [told, told, untold, untold, untold];
    assert_eq!(seen, [each, each].concat());
}

/**
OpenBot Cloud whose `createImport` answer doesn't say it holds what the move brings (`hold`):
the move stops there. Nothing is packed up or sent, and nothing here is stopped or removed.
*/
#[test]
fn a_cloud_that_doesnt_hold_the_move_stops_it_before_anything_is_packed() {
    // One approval rule stays on this computer.
    let mut local = WithLeftBehind::new(native_export(), |_: &str| {
        Ok(move_left_behind::SPECS
            .iter()
            .map(|spec| LeftBehind {
                table: spec.table.to_owned(),
                rows: Some(u64::from(spec.table == "approval_rules")),
            })
            .collect())
    });
    let mut cloud = MemoryCloud {
        no_hold: true,
        ..MemoryCloud::default()
    };
    let dir = record_dir("no-hold");
    let mut here = NativeHere {
        dir: dir.clone(),
        removed: false,
        left_out: Some(Vec::new()),
        into: crate::move_waiting::MovedInto::Cloud,
    };
    let ran = run(
        &mut local,
        &mut cloud,
        &mut here,
        &asked(),
        &mut Steps::default(),
    );
    println!(
        "no hold: {:?}; packed {}, sent {:?}",
        ran.as_ref().map(|_| "moved").map_err(Failure::kind),
        local.inner.asked_model_keys.is_some(),
        cloud.received.keys().collect::<Vec<_>>()
    );
    // The window says, in plain words, that OpenBot Cloud isn't ready, that nothing moved or was
    // removed, and to try again later: never to update OpenBot, which is already the newest.
    let failure = ran.as_ref().map(|_| ()).unwrap_err();
    assert_eq!(failure.kind(), "move-not-held");
    assert_eq!(
        failure.said(),
        "OpenBot Cloud isn't ready for this move yet. Nothing was moved, and nothing was removed \
         from this computer. Try again later."
    );
    assert!(
        !failure.said().to_lowercase().contains("update"),
        "{}",
        failure.said()
    );
    assert_eq!(
        local.inner.asked_model_keys, None,
        "the export was asked for"
    );
    assert!(cloud.received.is_empty());
    assert!(!here.removed);
    assert!(!dir.exists(), "a record was kept");

    // Once OpenBot Cloud holds the move, Try again in the same session packs up and goes on:
    // nothing from the try that stopped is in its way.
    cloud.no_hold = false;
    let again = run(
        &mut local,
        &mut cloud,
        &mut here,
        &asked(),
        &mut Steps::default(),
    );
    println!(
        "held on Try again: {:?}; packed {}, sent {:?}",
        again.as_ref().map(|_| "moved").map_err(Failure::kind),
        local.inner.asked_model_keys.is_some(),
        cloud.received.keys().collect::<Vec<_>>()
    );
    let moved = again.unwrap();
    assert!(
        local.inner.asked_model_keys.is_some(),
        "nothing was packed up"
    );
    assert!(!cloud.received.is_empty(), "nothing was sent");
    // What stays is named, and the removal waits for the person, as on a first try.
    let to_confirm = moved.to_confirm.expect("the removal didn't wait");
    assert!(to_confirm.confirm_needed);
    assert!(!here.removed);
    let _ = std::fs::remove_dir_all(&dir);
}
