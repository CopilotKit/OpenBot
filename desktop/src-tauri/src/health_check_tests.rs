/*!
The database's health check, as `docker-compose.yml` gives it, on a real engine, while the database
is stalled: it must leave nothing behind that Postgres could take for a crashed server process.

WHY. Postgres is its container's PID 1, so a process the engine's check leaves behind is handed to
the postmaster, and the postmaster takes any child that exits with 2 or more for a crashed server
process: it logs "server process (PID n) exited with exit code 2" and restarts every process
(PostgreSQL hackers, "PG in container w/ pid namespace is init, process exits cause restart", May
2021). A check that runs through a shell (`CMD-SHELL`) is `sh -c "pg_isready ..."`, and Debian's
`sh` (dash) keeps `pg_isready` as its child. When the check runs past its timeout, the engine kills
the process it started, which is the shell (moby #43737), and `pg_isready` is left. It gives up
after its own 3 seconds with exit code 2, "no response", and Postgres restarts. So a database that
stalls for longer than the check's timeout, as one on an engine short of memory does, was then
crash-restarted by its own health check. With the check run directly (`CMD`), the process the
engine starts is `pg_isready` itself, and no shell is left between them to orphan it.

HOW. Postgres is started from the file's own image, environment and check, with a one-second
interval and timeout, and then stopped where it stands (SIGSTOP to PID 1), so every check runs past
its timeout. Each `pg_isready` it started is watched until it is gone or has been handed to PID 1.
Then Postgres is resumed. The same command through a shell is run first and must leave strays and
a crash restart behind, which proves the run can see one; the file's own check must leave neither.

```sh
cargo test --locked --lib stack::real_health_check -- --ignored --nocapture
```

On Docker, as `desktop-upgrade.yml` runs it; `OPENBOT_TEST_ENGINE=podman` runs it on Podman. Its
own Compose project, removed with its volumes when it ends.
*/

use std::path::PathBuf;
use std::process::Output;
use std::time::{Duration, Instant};

use crate::engine;

/// The repository's Compose file, which OpenBot Desktop lays out.
fn compose_file() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../docker-compose.yml")
}

fn engine() -> engine::Address {
    let kind = match std::env::var("OPENBOT_TEST_ENGINE").as_deref() {
        Ok("podman") => engine::Engine::Podman,
        _ => engine::Engine::Docker,
    };
    engine::Address::new(kind, None)
        .pin()
        .expect("the engine answers")
}

fn said(output: &Output) -> String {
    format!(
        "{}{}",
        String::from_utf8_lossy(&output.stdout),
        String::from_utf8_lossy(&output.stderr)
    )
}

/// The file's `postgres` service as Compose reads it: image, environment and check.
fn the_files_database() -> serde_json::Value {
    let output = engine()
        .command()
        .args(["compose", "-p", "openbot-health-check-config", "-f"])
        .arg(compose_file())
        .args(["config", "--format", "json", "postgres"])
        .output()
        .unwrap();
    assert!(output.status.success(), "compose config: {}", said(&output));
    let config: serde_json::Value = serde_json::from_slice(&output.stdout).expect("JSON");
    config["services"]["postgres"].clone()
}

/// One `pg_isready` in the container: its PID, its parent's, and its state.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
struct Check {
    pid: u32,
    parent: u32,
    state: char,
}

struct Database {
    address: engine::Address,
    root: PathBuf,
    project: String,
}

impl Database {
    fn start(service: &serde_json::Value, test: &serde_json::Value) -> Self {
        let unique = format!(
            "{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        );
        let project = format!("openbot-health-check-{unique}");
        let root = std::env::temp_dir().join(&project);
        std::fs::create_dir_all(&root).unwrap();
        let file = serde_json::json!({
            "services": {
                "postgres": {
                    "image": service["image"],
                    "environment": service["environment"],
                    "healthcheck": {
                        "test": test,
                        "interval": "1s",
                        "timeout": "1s",
                        "retries": 1000,
                    },
                },
            },
        });
        std::fs::write(root.join("compose.json"), file.to_string()).unwrap();
        let database = Self {
            address: engine(),
            root,
            project,
        };
        database.compose(&["up", "-d", "--wait", "--wait-timeout", "120", "postgres"]);
        database
    }

    fn compose(&self, args: &[&str]) -> String {
        let output = self
            .address
            .command()
            .current_dir(&self.root)
            .args(["compose", "-p", &self.project, "-f", "compose.json"])
            .args(args)
            .output()
            .unwrap();
        assert!(output.status.success(), "{args:?}: {}", said(&output));
        String::from_utf8_lossy(&output.stdout).trim().to_string()
    }

    fn failing_streak(&self) -> u64 {
        let container = self.compose(&["ps", "-q", "postgres"]);
        let output = self
            .address
            .command()
            .args([
                "inspect",
                "--format",
                "{{.State.Health.FailingStreak}}",
                &container,
            ])
            .output()
            .unwrap();
        String::from_utf8_lossy(&output.stdout)
            .trim()
            .parse()
            .unwrap_or(0)
    }

    /// Every `pg_isready` in the container now, read from `/proc`.
    fn checks(&self) -> Vec<Check> {
        let script = r#"for f in /proc/[0-9]*/status; do
  [ "$(sed -n 's/^Name:\t//p' "$f" 2>/dev/null)" = pg_isready ] || continue
  pid=${f#/proc/}
  echo "${pid%/status} $(sed -n 's/^PPid:\t//p' "$f") $(sed -n 's/^State:\t\(.\).*/\1/p' "$f")"
done"#;
        self.compose(&["exec", "-T", "postgres", "sh", "-c", script])
            .lines()
            .filter_map(|line| {
                let mut words = line.split_whitespace();
                Some(Check {
                    pid: words.next()?.parse().ok()?,
                    parent: words.next()?.parse().ok()?,
                    state: words.next()?.chars().next()?,
                })
            })
            .collect()
    }

    fn log(&self) -> String {
        let output = self
            .address
            .command()
            .current_dir(&self.root)
            .args(["compose", "-p", &self.project, "-f", "compose.json"])
            .args(["logs", "--no-color", "postgres"])
            .output()
            .unwrap();
        said(&output)
    }

    fn accepts_connections(&self) -> bool {
        self.address
            .command()
            .current_dir(&self.root)
            .args(["compose", "-p", &self.project, "-f", "compose.json"])
            .args(["exec", "-T", "postgres", "pg_isready", "-U", "openbot"])
            .output()
            .is_ok_and(|output| output.status.success())
    }
}

impl Drop for Database {
    fn drop(&mut self) {
        let _ = self
            .address
            .command()
            .current_dir(&self.root)
            .args(["compose", "-p", &self.project, "-f", "compose.json"])
            .args(["kill", "-s", "SIGCONT", "postgres"])
            .output();
        let _ = self
            .address
            .command()
            .current_dir(&self.root)
            .args(["compose", "-p", &self.project, "-f", "compose.json"])
            .args(["down", "--volumes", "--remove-orphans"])
            .output();
        let _ = std::fs::remove_dir_all(&self.root);
    }
}

/// What a stall left behind.
#[derive(Debug)]
struct Stalled {
    /// Checks handed to PID 1, the postmaster.
    strays: Vec<Check>,
    /// Crash restarts Postgres logged once it was resumed.
    restarts: usize,
    log: String,
}

fn poll<T>(what: &str, within: Duration, mut found: impl FnMut() -> Option<T>) -> T {
    let deadline = Instant::now() + within;
    loop {
        if let Some(value) = found() {
            return value;
        }
        assert!(Instant::now() < deadline, "{what}, within {within:?}");
        std::thread::sleep(Duration::from_millis(250));
    }
}

/// Postgres with `test` as its check, stalled past the check's timeout and then resumed.
fn stall(service: &serde_json::Value, test: &serde_json::Value) -> Stalled {
    let database = Database::start(service, test);
    database.compose(&["kill", "-s", "SIGSTOP", "postgres"]);
    // Three checks in a row ran past their timeout while the postmaster stood still.
    poll("three checks timed out", Duration::from_secs(60), || {
        (database.failing_streak() >= 3).then_some(())
    });
    // Each check running now, followed until it is gone or has been handed to PID 1. pg_isready
    // gives up by itself after 3 seconds, so each is one or the other well within the limit.
    let watched: Vec<u32> = database.checks().iter().map(|check| check.pid).collect();
    let mut strays = Vec::new();
    poll(
        "every check gone or handed to PID 1",
        Duration::from_secs(30),
        || {
            let now = database.checks();
            for check in &now {
                if check.parent == 1 && !strays.contains(check) {
                    strays.push(*check);
                }
            }
            watched
                .iter()
                .all(|pid| {
                    now.iter()
                        .find(|check| check.pid == *pid)
                        .is_none_or(|check| check.parent == 1)
                })
                .then_some(())
        },
    );
    database.compose(&["kill", "-s", "SIGCONT", "postgres"]);
    let restarted = "all server processes terminated; reinitializing";
    let log = if strays.is_empty() {
        poll(
            "Postgres accepts connections",
            Duration::from_secs(60),
            || database.accepts_connections().then_some(()),
        );
        database.log()
    } else {
        // The postmaster reaps them as soon as it runs again.
        poll(
            "a crash restart over the strays",
            Duration::from_secs(60),
            || {
                let log = database.log();
                log.contains(restarted).then_some(log)
            },
        )
    };
    Stalled {
        strays,
        restarts: log.matches(restarted).count(),
        log,
    }
}

#[test]
#[ignore = "runs Postgres on a container engine"]
fn the_database_health_check_leaves_nothing_behind_for_postgres_to_take_for_a_crash() {
    let service = the_files_database();
    let test = service["healthcheck"]["test"].clone();
    let words: Vec<&str> = test
        .as_array()
        .expect("a check")
        .iter()
        .filter_map(|word| word.as_str())
        .collect();
    // The same command through a shell, the form it had until December 2026.
    let line = match words.first() {
        Some(&"CMD") => words[1..].join(" "),
        _ => words.get(1).copied().unwrap_or_default().to_string(),
    };
    let through_a_shell = serde_json::json!(["CMD-SHELL", line]);

    let shell = stall(&service, &through_a_shell);
    println!(
        "{through_a_shell}: {} strays, {} crash restarts",
        shell.strays.len(),
        shell.restarts
    );
    assert!(
        !shell.strays.is_empty() && shell.restarts > 0,
        "the run must see a stray and its crash restart through a shell, or it proves nothing: {shell:?}"
    );

    let own = stall(&service, &test);
    println!(
        "{test}: {} strays, {} crash restarts",
        own.strays.len(),
        own.restarts
    );
    assert_eq!(
        (own.strays.as_slice(), own.restarts),
        (&[][..], 0),
        "docker-compose.yml's check {test} left a pg_isready for the postmaster to reap, and \
         Postgres restarted over it:\n{}",
        own.log
    );
    assert_eq!(words.first(), Some(&"CMD"), "run directly, never a shell");
}
