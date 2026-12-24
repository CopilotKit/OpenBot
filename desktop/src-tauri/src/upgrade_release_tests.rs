/*!
The upgrade a person's Desktop really runs, from a published release to this tree, against a real
container engine.

An installation is laid out from a real release, as Install lays it out: the release's own Compose
file from its source archive and its own image list from its GitHub release, every image pulled, and
started with the settings Start writes (`env::compose`), with its server answering. Something is
written through its API. Then this tree's release is laid over it by `upgrade::run`, the same code
Start runs: stop, `pg_dump`, set the previous version aside, lay out, pull, start. This tree's release
is laid out the way an internal build lays out the commit it was pinned to
(`deployment::fetch_pinned`): the commit's source archive from GitHub and an image list pinned by
digest. The upgrade must move, what the old release wrote must read back the same from the new one,
and the new server's migrations must each have run once.

Intelligence is a stand-in on this machine that answers the entitlement read and refuses the rest,
as an Intelligence refuses a request it cannot act on; the release's server reaches it at
`host.docker.internal`, as it reaches a local Intelligence.

```sh
OPENBOT_UPGRADE_FROM=v1.1.0 \
OPENBOT_UPGRADE_TO_COMMIT=<a commit GitHub serves> \
OPENBOT_UPGRADE_TO_IMAGES=<its container-images.json> \
cargo test --locked --lib upgrade::real_release -- --ignored --test-threads=1
```

It runs on Docker, on the default ports a fresh installation takes (`env::Ports::default`), in its
own Compose project, and removes its containers and volumes when it ends.

BEFORE A CHANGE TO THIS FILE MERGES, run `Desktop upgrade` on its branch by hand, over every release
in the window: `gh workflow run desktop-upgrade.yml --ref <branch>`. A pull request upgrades from
the previous release alone, and each release has its own API and its own Compose file. On 14
December 2026 a change here passed on its pull request's one leg and then went red the next night
on every release from before 1.1.0, which serve preferences at another address.
*/

use std::collections::BTreeMap;
use std::io::{Read as _, Write as _};
use std::net::TcpListener;

use super::*;
use crate::{engine, env as openbot_env, pull_metrics, stack};

const STAND_IN_KEY: &str = "ci-stand-in-key";
const INSTALL_TOKEN_HEADER: &str = "X-OpenBot-Install-Token";

fn required(name: &str) -> String {
    std::env::var(name)
        .unwrap_or_else(|_| panic!("{name} must be set; see the module documentation"))
}

/// Intelligence as far as a server's start-up needs it: the entitlement read answered for the
/// stand-in key, and every other request refused as Intelligence refuses one it cannot act on (401
/// to a key it does not know, 400 to an empty request), never 404, which the server reads as a route
/// Intelligence lacks. Listening on every interface, so a container reaches it through the engine's
/// host gateway.
fn stand_in_intelligence() -> u16 {
    let listener = TcpListener::bind("0.0.0.0:0").expect("a port for the stand-in");
    let port = listener.local_addr().unwrap().port();
    std::thread::spawn(move || {
        for stream in listener.incoming().flatten() {
            std::thread::spawn(move || {
                let mut stream = stream;
                let mut request = Vec::new();
                let mut buffer = [0u8; 4096];
                while !request.windows(4).any(|w| w == b"\r\n\r\n") {
                    match stream.read(&mut buffer) {
                        Ok(0) | Err(_) => return,
                        Ok(read) => request.extend_from_slice(&buffer[..read]),
                    }
                }
                let text = String::from_utf8_lossy(&request).to_ascii_lowercase();
                let path = text.split_whitespace().nth(1).unwrap_or("").to_string();
                let accepted = text.contains(&format!("authorization: bearer {STAND_IN_KEY}"));
                let (status, body) = match (path.split('?').next(), accepted) {
                    (Some("/api/entitlements/runtime"), true) => (
                        "200 OK",
                        r#"{"status":"ready","entitlement":{"active":true}}"#,
                    ),
                    (Some("/api/entitlements/runtime"), false) => {
                        ("401 Unauthorized", "unauthorized")
                    }
                    (_, true) => (
                        "400 Bad Request",
                        r#"{"error":{"code":"VALIDATION_ERROR"}}"#,
                    ),
                    (_, false) => (
                        "401 Unauthorized",
                        r#"{"error":{"code":"AUTH_UNAUTHENTICATED"}}"#,
                    ),
                };
                let _ = write!(
                    stream,
                    "HTTP/1.1 {status}\r\ncontent-type: application/json\r\ncontent-length: {}\r\nconnection: close\r\n\r\n{body}",
                    body.len()
                );
            });
        }
    });
    port
}

/// Where a release keeps what the person set.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Preferences {
    /// The one API, since 1.1.0. This tree's release serves it.
    People,
    /// The address the app used before it, which answers `{ preferences }`.
    Settings,
}

impl Preferences {
    fn path(self) -> &'static str {
        match self {
            Self::People => "/api/v2/organizations/default/people/me/preferences",
            Self::Settings => "/api/settings/preferences",
        }
    }

    fn skin(self, answered: &serde_json::Value) -> serde_json::Value {
        match self {
            Self::People => answered["skin"].clone(),
            Self::Settings => answered["preferences"]["skin"].clone(),
        }
    }
}

/// Which release a `lay_out` puts down: a published one by its tag, or this tree by its pin.
enum Target {
    Release(String),
    Pinned(deployment::Pin),
    /// The release laid out, then this tree's Compose file as it is on disk over the release's, and
    /// this tree's image list where there is one.
    Tree(String),
}

struct Installation {
    root: PathBuf,
    project: String,
    address: engine::Address,
    intelligence: u16,
    target: Target,
    ran: Vec<&'static str>,
    /// Start as an app from before each installation had its own database password does.
    earlier_app: bool,
}

impl Installation {
    fn new(intelligence: u16) -> Self {
        let unique = format!(
            "{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_millis()
        );
        let project = format!("openbot-upgrade-release-{unique}");
        let root = std::env::temp_dir().join(&project);
        std::fs::create_dir_all(&root).unwrap();
        std::fs::write(
            root.join(stack::PROJECT_FILE),
            serde_json::json!({ "project": project }).to_string(),
        )
        .unwrap();
        let address = engine::Address::new(engine::Engine::Docker, None)
            .pin()
            .expect("Docker answers");
        Self {
            root,
            project,
            address,
            intelligence,
            target: Target::Release(String::new()),
            ran: Vec::new(),
            earlier_app: false,
        }
    }

    /// This tree's database alone, running with the password earlier releases shared.
    fn with_the_shared_password() -> Self {
        let installation = Self::new(0);
        installation.write_compose_file(&this_trees_file());
        installation.compose(&["up", "-d", "--wait", "postgres"]);
        assert!(installation.lets_in(stack::database_password::SHARED));
        installation
    }

    /// The database's password settled as Start and Restart settle it, and the one the server is
    /// then given.
    fn settled(&self) -> Result<String, Problem> {
        let mut secrets = stack::Secrets::new();
        stack::database_password::settle(&self.address, &self.root, &mut secrets)?;
        let output = stack::compose_command_for(&self.address, &self.root, &secrets)
            .args(["--profile", "openbot", "config", "--format", "json"])
            .output()
            .unwrap();
        assert!(output.status.success());
        let config: serde_json::Value = serde_json::from_slice(&output.stdout).unwrap();
        let address = config["services"]["server"]["environment"]["DATABASE_URL"]
            .as_str()
            .unwrap();
        let url = reqwest::Url::parse(address).unwrap();
        Ok(url.password().unwrap().to_owned())
    }

    /// Whether the database lets a client in with `password`, asked at the container's own network
    /// address, as the server asks.
    fn lets_in(&self, password: &str) -> bool {
        let mut child = self
            .address
            .command()
            .current_dir(&self.root)
            .args(["compose", "-p", &self.project])
            .args(["exec", "-T", "postgres", "sh", "-c"])
            .arg(
                "IFS= read -r PGPASSWORD; export PGPASSWORD; \
                 exec psql -w -h \"$(hostname)\" -U openbot -d openbot -Atc 'select 1'",
            )
            .stdin(std::process::Stdio::piped())
            .stdout(std::process::Stdio::piped())
            .stderr(std::process::Stdio::piped())
            .spawn()
            .unwrap();
        writeln!(child.stdin.take().unwrap(), "{password}").unwrap();
        let output = child.wait_with_output().unwrap();
        let said = String::from_utf8_lossy(&output.stderr);
        assert!(
            output.status.success() || said.contains("password authentication failed"),
            "{said}"
        );
        output.status.success()
    }

    /// The database password `.env` names, which only the person may read.
    fn own_password(&self) -> String {
        use stack::database_password::SETTING;
        let env_file = self.root.join(".env");
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt as _;
            let mode = std::fs::metadata(&env_file).unwrap().permissions().mode();
            assert_eq!(mode & 0o777, 0o600);
        }
        openbot_env::read_already_set(&env_file, &[SETTING])
            .unwrap()
            .remove(SETTING)
            .expect("a database password in .env")
    }

    fn write_compose_file(&self, file: &str) {
        std::fs::write(self.root.join("docker-compose.yml"), file).unwrap();
    }

    /// Give the database `password` behind OpenBot's back.
    fn set_password(&self, password: &str) {
        self.sql(&format!("alter role openbot password '{password}'"));
        assert!(self.lets_in(password));
    }

    fn started(&mut self, case: &str) {
        if let Err(problem) = self.start() {
            panic!("{case}: {}\n{}", problem.said, detail(&problem));
        }
        println!("{case}: OpenBot started and answers");
    }

    /// The database has its own password and refuses the shared one.
    fn has_its_own(&self, case: &str) -> String {
        assert!(!self.lets_in("openbot"), "{case}: the shared one works");
        let own = self.own_password();
        assert!(self.lets_in(&own), "{case}: its own does not work");
        println!("{case}: shared password refused, its own accepted");
        own
    }

    /// The settings Start writes for what is laid out now (`env::compose`), keeping what an earlier
    /// start of this installation minted, as Start does: its encryption key and install token above
    /// all, without which the new release could read nothing the old one wrote.
    fn settings(&self) -> Result<stack::Secrets, Problem> {
        let env_file = self.root.join(".env");
        let kept = openbot_env::read_already_set(&env_file, &openbot_env::MINTED[..])
            .map_err(|error| Problem::from(error.to_string()))?;
        let images = deployment::image_variables(&self.root).map_err(Problem::from)?;
        let mut settings = openbot_env::compose(
            &openbot_env::Intelligence {
                api_url: format!("http://127.0.0.1:{}", self.intelligence),
                gateway_ws_url: format!("ws://127.0.0.1:{}", self.intelligence),
                api_key: STAND_IN_KEY.into(),
            },
            &openbot_env::Model {
                credential: openbot_env::ModelCredential::None,
            },
            &self.address.status(),
            &openbot_env::Ports::default(),
            &images,
            None,
            &kept,
        );
        settings.insert(
            "COMPUTER_NETWORK".into(),
            format!("{}_default", self.project),
        );
        // As Start runs it on Linux with Docker: the server as the folder's owner.
        #[cfg(unix)]
        {
            use std::os::unix::fs::MetadataExt as _;
            let owner = std::fs::metadata(&self.root).unwrap();
            settings.insert(
                "OPENBOT_SERVER_USER".into(),
                format!("{}:{}", owner.uid(), owner.gid()),
            );
        }
        settings.extend(openbot_env::Ports::default().settings());
        /*
         * A release from before the personal edition (its Compose file never names
         * OPENBOT_EDITION) ran the team edition, with its supervisor, under its own app, which wrote
         * none of the personal edition's settings. Started here as its app started it: without
         * them. Every later release reads them, this tree's included.
         */
        let mut purge = BTreeMap::new();
        let compose_file =
            std::fs::read_to_string(self.root.join("docker-compose.yml")).unwrap_or_default();
        if !compose_file.contains("OPENBOT_EDITION") {
            for key in [
                "OPENBOT_EDITION",
                "COMPUTER_SUPERVISOR_URL",
                "COMPUTER_SUPERVISOR_CONTAINER_URL",
                "COMPUTER_PERSON_ID",
            ] {
                if let Some(value) = settings.remove(key) {
                    purge.insert(key.to_string(), value);
                }
            }
        }
        openbot_env::write(&env_file, &settings, &purge)
            .map_err(|error| Problem::from(error.to_string()))?;
        Ok(settings)
    }

    fn down(&self) -> Result<(), Problem> {
        stack::down(&self.address, &self.root).map_err(Problem::from)
    }

    fn compose(&self, args: &[&str]) -> String {
        let output = self
            .address
            .command()
            .current_dir(&self.root)
            .args(["compose", "-p", &self.project])
            .args(args)
            .output()
            .unwrap();
        assert!(
            output.status.success(),
            "{args:?}: {}",
            String::from_utf8_lossy(&output.stderr)
        );
        String::from_utf8_lossy(&output.stdout).trim().to_string()
    }

    fn sql(&self, query: &str) -> String {
        self.compose(&[
            "exec", "-T", "postgres", "psql", "-U", "openbot", "-d", "openbot", "-tAc", query,
        ])
    }

    fn install_token(&self) -> String {
        openbot_env::read_already_set(&self.root.join(".env"), &[crate::install_token::NAME])
            .unwrap()
            .remove(crate::install_token::NAME)
            .expect("Start minted an install token")
    }

    /// A request to the server, as the window's pages send it, and what it answered.
    fn send(
        &self,
        method: reqwest::Method,
        path: &str,
        body: Option<serde_json::Value>,
    ) -> (reqwest::StatusCode, serde_json::Value, String) {
        let client = reqwest::blocking::Client::builder()
            .timeout(std::time::Duration::from_secs(30))
            .build()
            .unwrap();
        let ports = openbot_env::Ports::default();
        let mut request = client
            .request(method, format!("http://127.0.0.1:{}{path}", ports.server))
            .header(INSTALL_TOKEN_HEADER, self.install_token());
        if let Some(body) = body {
            request = request
                .header("Idempotency-Key", format!("upgrade-{}", std::process::id()))
                .json(&body);
        }
        let response = request.send().expect("the server answers");
        let status = response.status();
        let text = response.text().unwrap_or_default();
        let value = serde_json::from_str(&text).unwrap_or(serde_json::Value::Null);
        (status, value, text)
    }

    /// [`Self::send`], which must succeed.
    fn api(
        &self,
        method: reqwest::Method,
        path: &str,
        body: Option<serde_json::Value>,
    ) -> serde_json::Value {
        let (status, value, text) = self.send(method, path, body);
        assert!(status.is_success(), "{path} answered {status}: {text}");
        value
    }

    fn server_log(&self) -> String {
        stack::service_log(&self.address, &self.root, "server", 80)
    }

    /// Something the person set, written by the release through the API it has, and read back from
    /// it. Returns the API it was written through, which is the one to read it back from while that
    /// release runs: a release from before 1.1.0 has only the older one, and the newer one answers
    /// it 404 (the nightly of 15 December 2026, run 49480701601, from every release before 1.1.0;
    /// a pull request upgrades from the previous release alone, which has both).
    fn write_a_preference(&self, from: &str) -> Preferences {
        let skin = serde_json::json!({ "skin": "opendots" });
        let (status, _, said) = self.send(
            reqwest::Method::PATCH,
            Preferences::People.path(),
            Some(skin.clone()),
        );
        let written = if status == reqwest::StatusCode::NOT_FOUND {
            self.api(
                reqwest::Method::PATCH,
                Preferences::Settings.path(),
                Some(skin),
            );
            Preferences::Settings
        } else {
            assert!(
                status.is_success(),
                "{} answered {status}: {said}",
                Preferences::People.path()
            );
            Preferences::People
        };
        assert_eq!(
            self.preference(written),
            "opendots",
            "{from} kept the preference it was given"
        );
        written
    }

    /// The preference [`Self::write_a_preference`] wrote, read through `api`.
    fn preference(&self, api: Preferences) -> serde_json::Value {
        api.skin(&self.api(reqwest::Method::GET, api.path(), None))
    }

    /// Postgres's whole log since its container started, as Compose gives it.
    fn postgres_log(&self) -> String {
        let output = self
            .address
            .command()
            .current_dir(&self.root)
            .args(["compose", "-p", &self.project])
            .args(["logs", "--no-color", "--timestamps", "postgres"])
            .output()
            .unwrap();
        assert!(
            output.status.success(),
            "compose logs postgres: {}",
            String::from_utf8_lossy(&output.stderr)
        );
        // Postgres writes its log to standard error; Compose passes both on.
        let mut log = String::from_utf8_lossy(&output.stdout).into_owned();
        log.push_str(&String::from_utf8_lossy(&output.stderr));
        log
    }

    /**
    Make the installation's Postgres crash, for real, once: a client backend killed with SIGKILL, as
    the kernel's out-of-memory killer kills one in a container engine's VM. Postgres then cuts every
    connection, logs the crash and reinitialises.

    THE CLIENT IS WAITED FOR. Postgres is the container's PID 1, so a process the `exec` leaves behind
    is handed to the postmaster when its shell exits, and the postmaster takes any child that exits
    with 2 or more for a crashed server process: it logs "server process (PID n) exited with exit
    code 2" and restarts every process (PostgreSQL hackers, "PG in container w/ pid namespace is
    init, process exits cause restart", May 2021). The `psql` whose backend is killed exits with 2.
    Left behind, it made a crash of its own, or, reaped before the backend, took the crash's place
    and hid its signal 9: the nightly of 15 December 2026 (runs 49480701601 and 49610997903) read
    `Crashed` with no signal from v1.1.0, v1.1.1 and v1.2.12.

    Then this waits on Postgres's own word, never a pause: its log shows the killed backend's signal 9
    as the cause of exactly one more crash restart, and that it accepts connections again after it.
    */
    fn kill_a_backend(&self) {
        use crate::database_health::crashes_in;
        let before = crashes_in(&self.postgres_log(), 0).len();
        let script = r#"psql -U openbot -d openbot -c 'select pg_sleep(600)' >/dev/null 2>&1 &
client=$!
pid=
for i in $(seq 1 80); do
  pid=$(psql -U openbot -d openbot -tAc "select pid from pg_stat_activity where backend_type = 'client backend' and query = 'select pg_sleep(600)' limit 1")
  [ -n "$pid" ] && break
  sleep 0.25
done
[ -n "$pid" ] || { echo 'no backend to kill' >&2; kill "$client"; wait "$client"; exit 1; }
kill -9 "$pid"
wait "$client" || true
echo "$pid""#;
        let killed = self.compose(&["exec", "-T", "postgres", "sh", "-c", script]);
        let cause = format!("server process (PID {killed}) was terminated by signal 9");
        let deadline = std::time::Instant::now() + std::time::Duration::from_secs(60);
        loop {
            let log = self.postgres_log();
            let crashes = crashes_in(&log, 0);
            let recovered = log
                .rfind("all server processes terminated; reinitializing")
                .is_some_and(|at| {
                    log[at..].contains("database system is ready to accept connections")
                });
            if crashes.len() > before && recovered && self.accepts_connections() {
                assert_eq!(
                    crashes.len(),
                    before + 1,
                    "one kill, one crash restart:\n{log}"
                );
                assert!(log.contains(&cause), "{cause}:\n{log}");
                assert_eq!(
                    crashes.last().and_then(|crash| crash.signal),
                    Some(9),
                    "the crash is the kill's own:\n{log}"
                );
                return;
            }
            assert!(
                std::time::Instant::now() < deadline,
                "Postgres did not crash and come back after backend {killed} was killed:\n{log}"
            );
            std::thread::sleep(std::time::Duration::from_millis(250));
        }
    }

    fn accepts_connections(&self) -> bool {
        self.address
            .command()
            .current_dir(&self.root)
            .args(["compose", "-p", &self.project])
            .args([
                "exec",
                "-T",
                "postgres",
                "pg_isready",
                "-U",
                "openbot",
                "-d",
                "openbot",
            ])
            .output()
            .is_ok_and(|output| output.status.success())
    }

    fn health(&self) -> crate::database_health::Health {
        crate::database_health::check(&self.address, &self.root, std::time::SystemTime::now())
    }
}

impl Drop for Installation {
    fn drop(&mut self) {
        let _ = self
            .address
            .command()
            .current_dir(&self.root)
            .args([
                "compose",
                "-p",
                &self.project,
                "--profile",
                "openbot",
                "down",
                "--volumes",
                "--remove-orphans",
            ])
            .output();
        let label = format!("label=com.docker.compose.project={}", self.project);
        for (list, remove) in [
            (
                ["ps", "--all", "--quiet"].as_slice(),
                ["rm", "--force"].as_slice(),
            ),
            (
                ["volume", "ls", "--quiet"].as_slice(),
                ["volume", "rm", "--force"].as_slice(),
            ),
            (
                ["network", "ls", "--quiet"].as_slice(),
                ["network", "rm"].as_slice(),
            ),
        ] {
            let mut listing = list.to_vec();
            listing.extend(["--filter", label.as_str()]);
            let listed = self.address.command().args(&listing).output();
            if let Ok(listed) = listed {
                for id in String::from_utf8_lossy(&listed.stdout).split_whitespace() {
                    let mut removing = remove.to_vec();
                    removing.push(id);
                    let _ = self.address.command().args(&removing).output();
                }
            }
        }
        let _ = std::fs::remove_dir_all(&self.root);
    }
}

fn this_trees_file() -> String {
    let path = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../docker-compose.yml");
    std::fs::read_to_string(path).unwrap()
}

/// This tree's Compose file as releases had it before each installation had its own password.
fn earlier_file() -> String {
    let file = this_trees_file();
    let earlier = file.replace("${POSTGRES_PASSWORD:-openbot}", "openbot");
    assert_ne!(file, earlier);
    earlier
}

/// Each step as the window's (`DesktopSteps` in main.rs) runs it, through the same functions.
impl Steps for Installation {
    fn stop(&mut self) -> Result<(), Problem> {
        self.ran.push("stop");
        self.down()
    }

    fn has_database(&mut self) -> Result<bool, Problem> {
        let settings = self.settings()?;
        stack::postgres_volume_exists(&self.address, &self.root, &settings)
    }

    fn back_up(&mut self, to: &Path) -> Result<(), Problem> {
        self.ran.push("back_up");
        let settings = self.settings()?;
        let backed_up = stack::backup_runtime_database(&self.address, &self.root, &settings, to);
        self.down()?;
        backed_up.map_err(Problem::from)
    }

    fn lay_out(&mut self) -> Result<(), Problem> {
        self.ran.push("lay_out");
        match &self.target {
            Target::Release(version) => deployment::fetch(&self.root, version),
            Target::Pinned(pin) => deployment::fetch_pinned(&self.root, pin),
            Target::Tree(release) => deployment::fetch(&self.root, release).and_then(|()| {
                self.write_compose_file(&this_trees_file());
                match std::env::var("OPENBOT_UPGRADE_TO_IMAGES") {
                    Ok(images) => std::fs::copy(images, deployment::images_path(&self.root))
                        .map(|_| ())
                        .map_err(|error| error.to_string()),
                    Err(_) => Ok(()),
                }
            }),
        }
        .map_err(Problem::from)
    }

    fn install(&mut self) -> Result<(), Problem> {
        self.ran.push("install");
        let settings = self.settings()?;
        let mut images = stack::installation_images(&self.address, &self.root, false, &settings)?;
        images.sort();
        images.dedup();
        for image in images {
            pull_metrics::pull_image(&self.address, &image, |_| {}, |_| {})?;
        }
        Ok(())
    }

    fn start(&mut self) -> Result<(), Problem> {
        self.ran.push("start");
        let mut settings = self.settings()?;
        stack::make_sign_in_folder(&self.root)?;
        if !self.earlier_app {
            stack::database_password::settle(&self.address, &self.root, &mut settings)?;
        }
        stack::up(&self.address, &self.root, false, &settings)?;
        let ports = openbot_env::Ports::default();
        stack::wait_until_healthy(
            &stack::Ready {
                api: ports.server,
                app: ports.app,
            },
            std::time::Duration::from_secs(300),
            || true,
            // As Start does: a server that refused to start says why at once.
            || stack::server_refusal(&self.address, &self.root),
        )
        .map_err(|error| Problem::with(error.to_string(), self.server_log()))
    }

    fn restore(&mut self, from: &Path) -> Result<(), Problem> {
        self.ran.push("restore");
        let settings = self.settings()?;
        let restored = stack::start_runtime_database(&self.address, &self.root, &settings)
            .and_then(|()| {
                stack::restore_runtime_database(&self.address, &self.root, &settings, from)
            });
        self.down()?;
        restored.map_err(Problem::from)
    }

    fn database_health(&mut self) -> Option<crate::database_health::Health> {
        Some(self.health())
    }
}

#[test]
#[ignore = "lays out a published release and this tree's commit from GitHub, pulls their images and runs them on Docker"]
fn an_installation_on_a_release_upgrades_to_this_tree_with_its_data_and_each_migration_once() {
    let from = required("OPENBOT_UPGRADE_FROM");
    let commit = required("OPENBOT_UPGRADE_TO_COMMIT");
    let images = std::fs::read_to_string(required("OPENBOT_UPGRADE_TO_IMAGES"))
        .expect("the image list for this tree");

    let mut installation = Installation::new(stand_in_intelligence());

    // The release, laid out, installed and started as a first Install and Start leave it.
    installation.target = Target::Release(from.clone());
    installation.lay_out().expect("the release lays out");

    let images: &'static str = Box::leak(images.into_boxed_str());
    let pin = deployment::pin_from(images, &commit).expect("a readable image list");
    installation.install().expect("the release's images pull");
    if let Err(problem) = installation.start() {
        panic!(
            "{from} did not start: {}\n{}",
            problem.said,
            detail(&problem)
        );
    }
    assert_eq!(
        deployment::installed(&installation.root).unwrap().version,
        from
    );

    // Something the person set, written by the old release through the API it has.
    installation.write_a_preference(&from);
    let applied_before: u64 = installation
        .sql("select count(*) from drizzle.__drizzle_migrations")
        .parse()
        .unwrap();

    // This tree's release over it, by Start's own upgrade.
    installation.target = Target::Pinned(pin.clone());
    installation.ran.clear();
    let ran = run(&installation.root.clone(), &mut installation);
    match ran {
        Ran::Moved => {}
        other => panic!(
            "the upgrade from {from} to {} did not move: {other:?}\n--- server log ---\n{}",
            pin.version,
            installation.server_log()
        ),
    }
    assert_eq!(
        installation.ran,
        ["stop", "back_up", "lay_out", "install", "start"]
    );
    assert_eq!(
        deployment::installed(&installation.root).unwrap().version,
        pin.version
    );
    assert!(!interrupted(&installation.root));

    // What the old release wrote, read back from the new one, through the one API it serves.
    assert_eq!(
        installation.preference(Preferences::People),
        "opendots",
        "the preference {from} wrote survived the upgrade"
    );

    // Each migration once: none twice, and none of the old release's lost.
    let counted = installation
        .sql("select count(*) || ' ' || count(distinct hash) from drizzle.__drizzle_migrations");
    let (applied, distinct) = counted.split_once(' ').unwrap();
    let applied: u64 = applied.parse().unwrap();
    assert_eq!(applied.to_string(), distinct, "a migration ran twice");
    assert!(
        applied >= applied_before,
        "{applied} migrations recorded after the upgrade, {applied_before} before"
    );
    println!(
        "{from} -> {} ({commit}): moved; {applied_before} migrations before, {applied} after, each once",
        pin.version,
    );
}

/**
Every installation ends with a database password of its own (`stack::database_password`): a new one from
its first Start, one from a release with the Start after its update. What it holds stays, a Start
stopped half way is finished by the next, a chosen password stays, and an app and files of different
releases still open the database.
*/
#[test]
#[ignore = "lays out a published release from GitHub, pulls its images and runs them on Docker"]
fn every_installation_gets_a_database_password_of_its_own() {
    const SHARED: &str = stack::database_password::SHARED;
    let from = required("OPENBOT_UPGRADE_FROM");
    let intelligence = stand_in_intelligence();

    {
        let mut new = Installation::new(intelligence);
        new.target = Target::Tree(from.clone());
        new.lay_out().expect("this tree lays out");
        new.install().expect("the images pull");
        new.started("new installation");
        new.has_its_own("new installation");
        new.write_a_preference("this tree");
    }

    let mut installation = Installation::new(intelligence);
    installation.target = Target::Release(from.clone());
    installation.lay_out().expect("the release lays out");
    installation.install().expect("the release's images pull");
    installation.earlier_app = true;
    installation.started("the release, with its own app");
    assert!(installation.lets_in(SHARED));
    println!("{from}: shared password accepted");
    installation.write_a_preference(&from);
    let kept = |installation: &Installation, case: &str| {
        assert_eq!(
            installation.preference(Preferences::People),
            "opendots",
            "{case}: what {from} wrote"
        );
    };

    // The update itself can still be undone, so it leaves the password alone.
    installation.earlier_app = false;
    installation.target = Target::Tree(from.clone());
    let ran = run(&installation.root.clone(), &mut installation);
    assert!(matches!(ran, Ran::Moved), "{ran:?}");
    assert!(installation.lets_in(SHARED));
    kept(&installation, "updated");

    installation.started("the Start after the update");
    let own = installation.has_its_own("the Start after the update");
    kept(&installation, "the Start after the update");
    for (log, name) in [
        (installation.server_log(), "server"),
        (installation.postgres_log(), "database"),
    ] {
        assert!(!log.contains(&own), "the password is in the {name}'s log");
    }

    // Stopped after `.env` was written and before the database changed.
    installation.set_password(SHARED);
    installation.started("stopped half way");
    assert_eq!(installation.has_its_own("stopped half way"), own);
    kept(&installation, "stopped half way");

    installation.earlier_app = true;
    installation.started("an earlier app, these files");
    assert_eq!(installation.has_its_own("an earlier app, these files"), own);
    installation.earlier_app = false;

    installation.write_compose_file(&earlier_file());
    installation.started("this app, an earlier release's files");
    assert!(installation.lets_in(SHARED));
    kept(&installation, "this app, an earlier release's files");
    installation.write_compose_file(&this_trees_file());
    installation.started("these files again");
    assert_eq!(installation.has_its_own("these files again"), own);

    // Neither the settings' password nor one OpenBot gave it: refused, and left as it is.
    installation.set_password("somebody-elses");
    let refused = installation.start().expect_err("another password");
    assert!(!detail(&refused).contains(&own));
    assert!(installation.lets_in("somebody-elses"));
    println!("a password OpenBot did not give: {}", refused.said);

    // The same password named in `.env` is one somebody chose.
    openbot_env::write(
        &installation.root.join(".env"),
        &BTreeMap::from([(
            stack::database_password::SETTING.to_owned(),
            "somebody-elses".to_owned(),
        )]),
        &BTreeMap::new(),
    )
    .unwrap();
    installation.started("a chosen password");
    assert_eq!(
        installation.has_its_own("a chosen password"),
        "somebody-elses"
    );
    kept(&installation, "a chosen password");
}

/// A `POSTGRES_PASSWORD` in the environment OpenBot was started with is not the installation's: a
/// Start with it and a later one without it open the same database with the same password.
#[test]
#[ignore = "runs this tree's database on Docker"]
fn a_database_password_in_the_apps_own_environment_is_not_the_installations() {
    use stack::database_password::SETTING;
    struct Inherited;
    impl Drop for Inherited {
        fn drop(&mut self) {
            std::env::remove_var(SETTING);
        }
    }
    let installation = Installation::with_the_shared_password();
    let first = {
        std::env::set_var(SETTING, "from-the-environment");
        let _inherited = Inherited;
        installation.settled()
    }
    .unwrap_or_else(|problem| panic!("with the variable: {}", detail(&problem)));
    let later = installation
        .settled()
        .unwrap_or_else(|problem| panic!("without the variable: {}", detail(&problem)));
    assert!(first == later, "the two Starts used different passwords");
    assert!(installation.has_its_own("after both") == later);
}

/// A password stored in a form OpenBot does not read stays, and the server is given the one the
/// settings name, not a new one the database never got.
#[test]
#[ignore = "runs this tree's database on Docker"]
fn a_database_password_stored_as_md5_still_opens_the_database() {
    let installation = Installation::with_the_shared_password();
    installation.compose(&[
        "exec",
        "-T",
        "postgres",
        "sh",
        "-c",
        "sed -i 's/scram-sha-256/md5/' \"$PGDATA/pg_hba.conf\"",
    ]);
    installation.sql("select pg_reload_conf()");
    installation.sql("set password_encryption = 'md5'; alter role openbot password 'openbot'");
    let stored =
        installation.sql("select left(rolpassword, 3) from pg_authid where rolname = 'openbot'");
    assert_eq!(stored, "md5");
    let given = installation
        .settled()
        .unwrap_or_else(|problem| panic!("{}", detail(&problem)));
    assert!(
        installation.lets_in(&given),
        "the server is given a password the database does not have"
    );
}

/// What a refused Start says to do works as it is written: the command reaches this installation's
/// own database, whatever its Compose project, and the next Start opens it.
#[cfg(unix)]
#[test]
#[ignore = "runs this tree's database on Docker"]
fn a_refused_database_password_says_a_command_that_reaches_this_database() {
    let installation = Installation::with_the_shared_password();
    installation.set_password("somebody-elses");
    let refused = installation.settled().expect_err("another password");
    let said = detail(&refused);
    let command = said
        .split('`')
        .nth(1)
        .unwrap_or_else(|| panic!("no command in: {said}"));
    // No terminal here: psql reads both answers from standard input instead.
    let mut child = std::process::Command::new("/bin/sh")
        .args(["-c", &command.replace(" -it ", " -i ")])
        .stdin(std::process::Stdio::piped())
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::piped())
        .spawn()
        .unwrap();
    let mut answers = child.stdin.take().unwrap();
    answers.write_all(b"a-new-one\na-new-one\n").unwrap();
    drop(answers);
    let ran = child.wait_with_output().unwrap();
    assert!(
        ran.status.success(),
        "{command}: {}",
        String::from_utf8_lossy(&ran.stderr)
    );
    openbot_env::write(
        &installation.root.join(".env"),
        &BTreeMap::from([(
            stack::database_password::SETTING.to_owned(),
            "a-new-one".to_owned(),
        )]),
        &BTreeMap::new(),
    )
    .unwrap();
    assert_eq!(installation.settled().unwrap(), "a-new-one");
    assert!(installation.lets_in("a-new-one"));
}

/**
An installation on the previous release whose own Postgres keeps crashing, as 63 Desktop
installations' did in the 30 days to 14 December 2026: a client backend killed with SIGKILL three
times, for real, so Postgres really logs each crash and reinitialises. The health check must see it
from the engine and Postgres's own log; Start's own upgrade must refuse to move over it and change
nothing; Repair must keep its backup on disk and bring back what the release wrote; the database
must then be healthy, and the upgrade must move.
*/
#[test]
#[ignore = "lays out a published release and this tree's commit from GitHub, pulls their images and runs them on Docker"]
fn a_database_that_keeps_crashing_holds_the_update_back_until_repair_rebuilds_it() {
    use crate::database_health::{Cause, RepairOutcome};
    let from = required("OPENBOT_UPGRADE_FROM");
    let commit = required("OPENBOT_UPGRADE_TO_COMMIT");
    let images = std::fs::read_to_string(required("OPENBOT_UPGRADE_TO_IMAGES"))
        .expect("the image list for this tree");
    let images: &'static str = Box::leak(images.into_boxed_str());
    let pin = deployment::pin_from(images, &commit).expect("a readable image list");

    let mut installation = Installation::new(stand_in_intelligence());
    installation.target = Target::Release(from.clone());
    installation.lay_out().expect("the release lays out");
    installation.install().expect("the release's images pull");
    if let Err(problem) = installation.start() {
        panic!(
            "{from} did not start: {}\n{}",
            problem.said,
            detail(&problem)
        );
    }
    // Read back through the API the release has, while it runs (`write_a_preference`).
    let written = installation.write_a_preference(&from);
    let healthy = installation.health();
    assert_eq!(healthy.cause, Cause::Healthy, "a fresh start: {healthy:?}");

    // The database crashes, three times: what a container engine short of memory does to it.
    for _ in 0..crate::database_health::CRASH_LOOP {
        installation.kill_a_backend();
    }
    // Its server lost every connection each time; it answers again once it reconnected.
    let ports = openbot_env::Ports::default();
    if let Err(error) = stack::wait_until_healthy(
        &stack::Ready {
            api: ports.server,
            app: ports.app,
        },
        std::time::Duration::from_secs(120),
        || true,
        || None,
    ) {
        panic!(
            "{from} did not answer again after its database crashed: {error}\n{}",
            installation.server_log()
        );
    }
    let crashing = installation.health();
    // Each crash restart and its cause, from the whole log, not its last lines.
    let restarts: Vec<_> = installation
        .postgres_log()
        .lines()
        .filter(|line| {
            line.contains("server process (PID")
                || line.contains("all server processes terminated; reinitializing")
        })
        .map(str::to_owned)
        .collect();
    println!("--- postgres crash restarts ---\n{}", restarts.join("\n"));
    assert!(crashing.crash_looping(), "{crashing:?}");
    assert_eq!(crashing.cause, Cause::Killed, "{crashing:?}");
    assert_eq!(crashing.signal, Some(9));
    assert!(crashing.crashes >= crate::database_health::CRASH_LOOP);

    // Start's own upgrade to this tree refuses, and nothing moves.
    installation.target = Target::Pinned(pin.clone());
    installation.ran.clear();
    let ran = run(&installation.root.clone(), &mut installation);
    let Ran::Unhealthy { problem, health } = ran else {
        panic!("the upgrade went ahead over a crashing database: {ran:?}");
    };
    assert_eq!(health.cause, Cause::Killed);
    assert!(problem.repair_database, "Repair is offered");
    assert!(
        installation.ran.is_empty(),
        "nothing stopped, was backed up or laid out: {:?}",
        installation.ran
    );
    assert!(!interrupted(&installation.root), "nothing was set aside");
    assert_eq!(
        deployment::installed(&installation.root).unwrap().version,
        from
    );
    assert_eq!(
        installation.preference(written),
        "opendots",
        "the release still runs, untouched"
    );

    // Repair: backed up to a file that stays, rebuilt from it, started.
    installation.ran.clear();
    let repaired = repair(&installation.root.clone(), &mut installation);
    assert_eq!(repaired.outcome, RepairOutcome::Repaired, "{repaired:?}");
    if let Err(problem) = &repaired.start {
        panic!(
            "{from} did not start after Repair: {}\n{}",
            problem.said,
            detail(problem)
        );
    }
    assert_eq!(installation.ran, ["stop", "back_up", "restore", "start"]);
    let dump = repaired.dump.expect("Repair's backup");
    assert!(dump.starts_with(installation.root.join(crate::database_health::REPAIRS)));
    assert!(
        std::fs::metadata(&dump).map(|file| file.len()).unwrap_or(0) > 0,
        "the backup is kept on disk"
    );
    assert_eq!(
        installation.preference(written),
        "opendots",
        "what {from} wrote reads back after Repair"
    );
    let after = installation.health();
    assert_eq!(after.cause, Cause::Healthy, "{after:?}");
    assert!(!after.crash_looping());

    // And now the upgrade moves.
    installation.ran.clear();
    let ran = run(&installation.root.clone(), &mut installation);
    match ran {
        Ran::Moved => {}
        other => panic!(
            "the upgrade from {from} to {} did not move after Repair: {other:?}\n--- server log ---\n{}",
            pin.version,
            installation.server_log()
        ),
    }
    assert_eq!(
        deployment::installed(&installation.root).unwrap().version,
        pin.version
    );
    assert_eq!(
        installation.preference(Preferences::People),
        "opendots",
        "what {from} wrote survived Repair and the upgrade"
    );
    assert!(
        dump.is_file(),
        "the upgrade leaves Repair's backup where it is"
    );
    println!(
        "{from}: crashing ({:?}) held the upgrade back; Repair kept {}; {} after; moved to {}",
        crashing,
        dump.display(),
        after.cause.as_str(),
        pin.version
    );
}
