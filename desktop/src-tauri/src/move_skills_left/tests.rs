use super::*;
use crate::move_to_cloud::THIS_COMPUTERS_ORGANIZATION;
use std::net::TcpListener;
use std::path::PathBuf;
use std::process::Command;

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
