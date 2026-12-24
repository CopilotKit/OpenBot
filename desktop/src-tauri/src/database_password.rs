/*!
The database password each installation has of its own.

The Compose file takes it from `POSTGRES_PASSWORD` and falls back to the one earlier releases' files
name (the shared one, below). Postgres reads that setting only when its volume is first made, so an
installation from before is changed in place ([`settle`]), by Start and by Restart, just before the
server is made with it.

THE ORDER. The new password is on the disk first, in the credential store and in `.env`, and the
database changes after that. Stopped in between, the disk has the new one and the database the shared
one, which the next Start sees and finishes. The other way round, a stop would leave a database
nobody has the password of.

A `POSTGRES_PASSWORD` in the environment OpenBot itself was started with is nobody's choice for this
installation, and no command OpenBot runs passes it on (`engine::command_configured`).

APPS AND FILES OF DIFFERENT RELEASES.

- An earlier app with this release's files hands Compose no password. Compose reads `.env` itself, and
  an earlier app keeps the lines there it does not know, so the server still gets the right one. That is
  why this secret is in `.env` as well.
- This app with an earlier release's files, which name the shared password: the database gets the
  shared one back.
- While an update can still be undone (`upgrade::interrupted`) the database is not changed, so whatever
  app puts the previous version back finds the database that version knows. The next Start or
  Restart after the update changes it.

Only a password OpenBot gave the database is ever replaced: the shared one, or the one it minted. One
somebody chose stays. The database is sent what it stores for a password, never the password, on
standard input.

Every case runs on a real engine, with the server, in `upgrade_release_tests.rs`.
*/

use std::collections::BTreeMap;
use std::io::Write as _;
use std::path::Path;
use std::process::Stdio;

use base64::Engine as _;

use super::{
    command_said, compose_command, desktop_project, named_volume_exists, postgres_volume_name,
    project, start_runtime_database, Secrets, OPENBOT_PROFILE,
};
use crate::{engine::Address, problem::Problem, vault};

/// The setting Compose reads the password from, and the credential store's name for the minted one.
pub const SETTING: &str = "POSTGRES_PASSWORD";

/// The password earlier releases' Compose files name. This release's falls back to it.
pub const SHARED: &str = "openbot";

const BASE64: base64::engine::GeneralPurpose = base64::engine::general_purpose::STANDARD;

/// 32 random bytes as hex, which a database address carries as they are.
fn minted() -> String {
    let bytes: [u8; 32] = rand::random();
    bytes.iter().map(|byte| format!("{byte:02x}")).collect()
}

/// The login the server uses for this installation's own database, as Compose resolved it.
#[derive(Clone, PartialEq, Eq)]
struct Login {
    user: String,
    database: String,
    password: String,
}

/// `text` with its `%XX` escapes decoded, as a client reads each part of a database address.
fn unescaped(text: &str) -> Option<String> {
    let mut bytes = Vec::new();
    let mut rest = text.as_bytes();
    while let Some((first, after)) = rest.split_first() {
        rest = after;
        if *first == b'%' {
            let digits = std::str::from_utf8(rest.get(..2)?).ok()?;
            bytes.push(u8::from_str_radix(digits, 16).ok()?);
            rest = &rest[2..];
        } else {
            bytes.push(*first);
        }
    }
    String::from_utf8(bytes).ok()
}

/// The server's login in a resolved Compose configuration, or `None` when its database is not the
/// bundled one, or not as the bundled one's own user: somebody's own arrangement, left alone.
fn login(config: &serde_json::Value) -> Option<Login> {
    let address = config["services"]["server"]["environment"]["DATABASE_URL"].as_str()?;
    // `docker compose config` writes each `$` of a value as `$$`.
    let url = reqwest::Url::parse(&address.replace("$$", "$")).ok()?;
    let login = Login {
        user: unescaped(url.username())?,
        database: unescaped(url.path().strip_prefix('/')?)?,
        password: unescaped(url.password()?)?,
    };
    let owner = config["services"]["postgres"]["environment"]["POSTGRES_USER"].as_str()?;
    (url.host_str() == Some("postgres") && login.user == owner).then_some(login)
}

/// Compose's configuration with `secrets`, the server included. Holds credentials: never logged.
fn configuration(engine: &Address, root: &Path, secrets: &Secrets) -> Result<Vec<u8>, String> {
    let output = compose_command(engine, root, secrets)
        .args(["--profile", OPENBOT_PROFILE, "config", "--format", "json"])
        .output()
        .map_err(|error| error.to_string())?;
    if !output.status.success() {
        return Err(format!("Compose config exited with {}", output.status));
    }
    Ok(output.stdout)
}

/// What Postgres stores for `password` (RFC 5802, `SCRAM-SHA-256$<iterations>:<salt>$...`), made
/// here as psql's own `\password` makes it.
fn verifier(password: &str, salt: &[u8], iterations: std::num::NonZeroU32) -> String {
    use ring::{digest, hmac, pbkdf2};
    let mut salted = [0u8; 32];
    pbkdf2::derive(
        pbkdf2::PBKDF2_HMAC_SHA256,
        iterations,
        salt,
        password.as_bytes(),
        &mut salted,
    );
    let key = hmac::Key::new(hmac::HMAC_SHA256, &salted);
    let client = hmac::sign(&key, b"Client Key");
    let stored = digest::digest(&digest::SHA256, client.as_ref());
    let server = hmac::sign(&key, b"Server Key");
    format!(
        "SCRAM-SHA-256${iterations}:{}${}:{}",
        BASE64.encode(salt),
        BASE64.encode(stored),
        BASE64.encode(server)
    )
}

/// Whether `password` is the one behind `stored`. `None` when that cannot be told: stored in another
/// form, or a password outside ASCII, which Postgres normalizes first.
fn opens(stored: &str, password: &str) -> Option<bool> {
    let (iterations, rest) = stored.strip_prefix("SCRAM-SHA-256$")?.split_once(':')?;
    let salt = BASE64.decode(rest.split_once('$')?.0).ok()?;
    if !password.is_ascii() {
        return None;
    }
    Some(verifier(password, &salt, iterations.parse().ok()?) == stored)
}

/// Run `sql` in the database as its own user, through its socket. The SQL goes in on standard input.
fn psql(
    engine: &Address,
    root: &Path,
    secrets: &Secrets,
    login: &Login,
    sql: &str,
) -> Result<String, String> {
    let mut child = compose_command(engine, root, secrets)
        .args(["exec", "-T", "postgres", "psql", "-XqAt"])
        .args(["--set=ON_ERROR_STOP=1", "-U", &login.user])
        .args(["-d", &login.database])
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|error| error.to_string())?;
    let written = child
        .stdin
        .take()
        .map_or(Ok(()), |mut stdin| stdin.write_all(sql.as_bytes()));
    let output = child
        .wait_with_output()
        .map_err(|error| error.to_string())?;
    if !output.status.success() {
        return Err(command_said(&output.stderr));
    }
    written.map_err(|error| error.to_string())?;
    Ok(String::from_utf8_lossy(&output.stdout).trim().to_owned())
}

fn failed(detail: impl Into<String>) -> Problem {
    Problem::with(
        "OpenBot couldn't set up its database's password. Your data is safe. Try Start again.",
        detail,
    )
}

/// Keep `password`, minted here, where every later Start finds it: the credential store, and `.env`,
/// which Compose reads whatever app runs it. Both are on the disk when this returns.
fn keep(root: &Path, password: &str) -> Result<(), Problem> {
    vault::remember(root, SETTING, password)?;
    write_setting(root, SETTING, password)
}

fn write_setting(root: &Path, key: &str, value: &str) -> Result<(), Problem> {
    let path = root.join(".env");
    let kept = crate::env::read_already_set(&path, &[key])
        .map_err(|error| failed(format!("could not read .env: {error}")))?;
    if kept.get(key).map(String::as_str) == Some(value) {
        return Ok(());
    }
    let owned = BTreeMap::from([(key.to_owned(), value.to_owned())]);
    crate::env::write(&path, &owned, &BTreeMap::new())
        .map_err(|error| failed(format!("could not write .env: {error}")))
}

/// `DATABASE_URL` in `.env`, which Start writes for a tool of the person's own, with the password the
/// database has. An address somebody changed is not the one Start writes, and stays.
fn correct_address(root: &Path, password: &str) -> Result<(), Problem> {
    const KEY: &str = "DATABASE_URL";
    let kept = crate::env::read_already_set(&root.join(".env"), &[KEY])
        .map_err(|error| failed(format!("could not read .env: {error}")))?;
    let from = format!("postgres://openbot:{SHARED}@127.0.0.1:");
    match kept
        .get(KEY)
        .and_then(|address| address.strip_prefix(&from))
    {
        Some(rest) if password != SHARED => write_setting(
            root,
            KEY,
            &format!("postgres://openbot:{password}@127.0.0.1:{rest}"),
        ),
        _ => Ok(()),
    }
}

/// What to do about a database whose password nothing here names. The command asks this
/// installation's own container, by name and on the engine it is on: a Compose command run in the
/// folder looks in the project of the folder's name, which is not the one OpenBot runs as.
fn how_to_match(engine: &Address, root: &Path, login: &Login) -> String {
    let project = project(engine, root).unwrap_or_else(|_| desktop_project());
    let mut command = vec![engine.engine.binary().to_owned()];
    command.extend(engine.parts().1);
    command.push(format!(
        "exec -it {project}-postgres-1 psql -U {user} -d {database} -c \"\\password {user}\"",
        user = login.user,
        database = login.database,
    ));
    let settings = root.join(".env");
    format!(
        "POSTGRES_PASSWORD in {settings} is not the database's password. If you know the \
         database's password, put it there and start OpenBot again. If you don't, give the \
         database a new one: run `{command}` in a terminal, type the new password twice, with only \
         letters, digits and - . _ ~ in it, put the same one in that file as POSTGRES_PASSWORD, \
         and start OpenBot again.",
        settings = settings.display(),
        command = command.join(" "),
    )
}

/**
Make the database's password and the one the server is about to be given the same, and one of this
installation's own wherever its files take one. See the module documentation for the order and for
apps and files of different releases.

Before the server is made, by Start and by Restart. Whatever Compose has to be handed is put in
`secrets`. A configuration that cannot be read changes nothing here: the `up` that follows says why.
*/
pub fn settle(engine: &Address, root: &Path, secrets: &mut Secrets) -> Result<(), Problem> {
    let read = |secrets: &Secrets| -> Option<(Vec<u8>, Login)> {
        let raw = configuration(engine, root, secrets)
            .inspect_err(|error| log::warn!("[database] password not checked: {error}"))
            .ok()?;
        let found = login(&serde_json::from_slice(&raw).ok()?)?;
        Some((raw, found))
    };
    let Some((raw, mut wanted)) = read(secrets) else {
        return Ok(());
    };
    // Data kept anywhere but in a volume is somebody's own arrangement, left alone.
    let Ok(volume) = postgres_volume_name(&raw) else {
        return Ok(());
    };
    let updating = crate::upgrade::interrupted(root);
    let ours = vault::recall(root, SETTING)?;
    let given = secrets.clone();
    let mut mint = None;
    if wanted.password == SHARED && !updating {
        let password = ours.clone().unwrap_or_else(minted);
        let mut with = secrets.clone();
        with.insert(SETTING.into(), password.clone());
        // An earlier release's file names the shared password itself, and the server gets that.
        if let Some((_, login)) = read(&with).filter(|(_, login)| login.password == password) {
            wanted = login;
            *secrets = with;
            mint = Some(password);
        }
    }

    if !named_volume_exists(engine, root, &volume)? {
        // Postgres makes the database with the password Compose hands it.
        if let Some(password) = &mint {
            keep(root, password)?;
        }
        return correct_address(root, &wanted.password);
    }

    start_runtime_database(engine, root, secrets)
        .map_err(|said| Problem::with(crate::problem::said_about(&said), said))?;
    let stored = psql(
        engine,
        root,
        secrets,
        &wanted,
        "select rolpassword from pg_authid where rolname = current_user;\n",
    )
    .map_err(failed)?;
    match opens(&stored, &wanted.password) {
        None => {
            // The database keeps the password it has, so the server is not given a new one.
            *secrets = given;
            log::warn!(
                "[database] the password is stored in a form OpenBot does not read; left as it is"
            );
            return Ok(());
        }
        Some(true) => {
            if let Some(password) = &mint {
                keep(root, password)?;
            }
            return correct_address(root, &wanted.password);
        }
        Some(false) => {}
    }
    let has = |password: &str| opens(&stored, password) == Some(true);
    if updating && has(SHARED) {
        // The update can still be undone: the server of this run gets the password the database has.
        secrets.insert(SETTING.into(), SHARED.into());
        return Ok(());
    }
    if !has(SHARED) && !ours.as_deref().is_some_and(has) {
        return Err(Problem::with(
            "OpenBot's database has another password than its settings name, so OpenBot left it as \
             it is. Your data is safe.",
            how_to_match(engine, root, &wanted),
        ));
    }
    if let Some(password) = &mint {
        keep(root, password)?;
    }
    let salt: [u8; 16] = rand::random();
    let iterations = std::num::NonZeroU32::new(4096).expect("not zero");
    psql(
        engine,
        root,
        secrets,
        &wanted,
        &format!(
            "alter role current_user password '{}';\n",
            verifier(&wanted.password, &salt, iterations)
        ),
    )
    .map_err(failed)?;
    log::info!("[database] the database now has the password this installation's settings name");
    correct_address(root, &wanted.password)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// RFC 7677's example exchange, whose salt, iterations and password are published with the
    /// server's signature; these are the keys PostgreSQL stores for them.
    #[test]
    fn a_password_is_told_from_what_postgres_stores_for_it() {
        let salt = BASE64.decode("W22ZaJ0SNY7soEsUEjb6gQ==").unwrap();
        let stored = verifier("pencil", &salt, 4096.try_into().unwrap());
        assert_eq!(
            stored,
            "SCRAM-SHA-256$4096:W22ZaJ0SNY7soEsUEjb6gQ==$WG5d8oPm3OtcPnkdi4Uo7BkeZkBFzpcXkuLmtbsT4qY=:wfPLwcE6nTWhTAmQ7tl2KeoiWGPlZqQxSrmfPwDl2dU="
        );
        assert_eq!(opens(&stored, "pencil"), Some(true));
        assert_eq!(opens(&stored, "openbot"), Some(false));
        assert_eq!(opens("md5abc", "pencil"), None);
    }

    #[test]
    fn only_the_bundled_databases_own_login_is_read() {
        let config = |address: &str| {
            serde_json::json!({ "services": {
                "postgres": { "environment": { "POSTGRES_USER": "openbot" } },
                "server": { "environment": { "DATABASE_URL": address } },
            } })
        };
        let password = |address: &str| login(&config(address)).map(|login| login.password);
        assert_eq!(
            password("postgres://openbot:a%40b@postgres:5432/openbot").as_deref(),
            Some("a@b")
        );
        assert_eq!(
            password("postgres://openbot:x@db.example:5432/openbot"),
            None
        );
        assert_eq!(password("postgres://me:x@postgres:5432/openbot"), None);
        assert_eq!(password("not an address"), None);
    }
}
