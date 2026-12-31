//! The native Personal server, with local object storage and an owned database transport.

use crate::{
    native_computer_vm::{EngineLaunch, ManagedComputer},
    native_intelligence::{
        clean, credential, free_port, pair, random_hex, recorder::RecorderEndpoint, run,
        set_password_sql, Postgres, BUN, PSQL,
    },
    native_lifecycle::create_private,
    native_vnext::Runtime,
};
use base64::{engine::general_purpose::STANDARD, Engine as _};
use openbot_desktop_lib::{
    ai_connection, deployment,
    env::{model_settings, ModelCredential, CHATGPT_STORE_FILE},
    native_log,
    native_owned_front::NativeOwnedFront,
    native_part_progress::{self, Step},
    native_vnext_process::{Launch, OwnedChild},
    problem::Problem,
    quiet, stack,
};
use std::{
    collections::BTreeMap,
    ffi::OsString,
    fs,
    io::{Read, Write},
    path::{Path, PathBuf},
    sync::{Arc, Mutex},
    time::{Duration, Instant},
};
#[cfg(unix)]
use std::{
    net::{Ipv4Addr, TcpListener},
    os::unix::fs::{FileTypeExt, MetadataExt},
    thread,
};
#[cfg(unix)]
use tokio::{net::UnixStream, sync::oneshot, task::JoinSet};
use zeroize::Zeroizing;

#[cfg(unix)]
mod name {
    pub(super) const OPENBOT: &str = "openbot/bin/openbot";
    pub(super) const RUSTFS: &str = "openbot/bin/rustfs";
    pub(super) const ESBUILD: &str = "openbot/bin/esbuild";
    pub(super) const NO_PASSWORD_FILE: &str = "/dev/null";
}

#[cfg(windows)]
mod name {
    pub(super) const OPENBOT: &str = "openbot/bin/openbot.exe";
    pub(super) const RUSTFS: &str = "openbot/bin/rustfs.exe";
    pub(super) const ESBUILD: &str = "openbot/bin/esbuild.exe";
    pub(super) const NO_PASSWORD_FILE: &str = "NUL";
}

/// The spelling a child is given for a local path: Windows programs take plain paths.
#[cfg(unix)]
fn spelled(path: &Path) -> PathBuf {
    path.to_path_buf()
}

#[cfg(windows)]
use crate::native_computer_vm::plain as spelled;

use crate::native_intelligence::{OPENBOT_DATABASE as DB, OPENBOT_LOGIN as LOGIN};

/// A file of the tenant package the native server runs (`TENANT_PACKAGE_DIR` is its folder):
/// Regular's personal package, whose starter is the Personal Assistant.
const TENANT_PACKAGE: &str = "openbot/examples/personal/channels.yaml";
const BOTS: &str = "/api/v2/organizations/default/bots";
const DEPLOYMENT: &str = "/api/v2/organizations/default/deployment";
/// The server's database pools (its `databasePool` setting): the server's own defaults (5 for
/// requests, 2 for the work across organizations, 2 lock connections). Never a pool of one: a
/// statement sent on the
/// pool from inside a transaction waits for the one connection that transaction holds, and on
/// 21 Dec 2026 Share's "who can open it" held the whole server 60 s that way, until PostgreSQL
/// ended the transaction as idle. What keeps the processes few is the idle close instead: a pooled
/// connection with no statement for 10 s closes, so at rest only the LISTEN and scheduled-work
/// connections the server holds outside its pools stay open.
const DATABASE_POOL: [(&str, &str); 1] = [("OPENBOT_DATABASE_IDLE_SECONDS", "10")];
/// OpenBot's file store, in the installation.
const FILES_FOLDER: &str = "openbot-objects";

/**
The usage-data settings the server is started with, read again at every start: the ones Regular's
server gets from `desktop_telemetry::runtime_env` (`compose_environment`, through
`telemetry.compose.yml`). That is the installation's usage-data identity and `OPENBOT_DISTRIBUTION=desktop`,
which the server reads to catch up a brief or routine missed while the computer slept
(`schedules/missed-times.ts`), or the opt-out (`COPILOTKIT_TELEMETRY_DISABLED=1`) when the person
turned usage data off. Read at each start, so a Restart takes a change made since, as Regular's does.
*/
pub(super) type UsageEnvironment = Arc<dyn Fn() -> BTreeMap<String, String> + Send + Sync>;

pub(super) struct OpenBot {
    server: Arc<Mutex<OwnedChild>>,
    /// The LangGraph (TypeScript) engine Bots run on, beside the server ([`launch_engine`]).
    engine: OwnedChild,
    engine_secrets: EngineSecrets,
    front: Arc<NativeOwnedFront>,
    files: OwnedChild,
    computer: Computer,
    _database: DatabaseBridge,
    install_token: Zeroizing<String>,
    /// The token the server takes from Desktop's folder-access broker, as Regular's
    /// `OPENBOT_DESKTOP_HOST_TOKEN`, new at each start of the server. Kept, so the broker can answer
    /// to it (`host_access`).
    host_token: Zeroizing<String>,
    /// The host token the running start of the server was given, set while the server's lock is
    /// held, so the broker's check (`host_access_peer`) admits only that start.
    started_with: Arc<Mutex<Zeroizing<String>>>,
    /// The last start of the server again did not finish: the server was recorded, but its engine
    /// did not start or the pair did not prove itself (`start_server_again`).
    unfinished: bool,
    /// What starting the server again takes: the program, its folder, every setting but the AI
    /// connection's and the port, the connection it runs on, and the port it answers on.
    program: PathBuf,
    root: PathBuf,
    base: Vec<(OsString, OsString)>,
    usage: UsageEnvironment,
    connection: Connection,
    port: u16,
}

/// The AI connection the server runs on: its credential, and which connection it is, as the
/// server is told ([`ai_connection::CONNECTION_ENV`]). Never logged: the credential is a secret.
#[derive(Clone, PartialEq)]
pub(super) struct Connection {
    credential: ModelCredential,
    named: Option<String>,
}

impl Connection {
    /// The connection a Start was given, named by its credential.
    pub(super) fn chosen(credential: ModelCredential) -> Self {
        Self {
            named: ai_connection::connection_setting(&credential),
            credential,
        }
    }

    /// The credential it runs on: what the Learning agent's model comes from (`learning_model`).
    pub(super) fn credential(&self) -> &ModelCredential {
        &self.credential
    }

    /// A connection changed in the app, named as the page names it.
    pub(super) fn changed(credential: ModelCredential, provider: &str, login: &str) -> Self {
        Self {
            credential,
            named: Some(ai_connection::named(provider, login)),
        }
    }
}

/**
What the server needs for the Learning agent's plan endpoint (`learning_model`): the port it answers
on, which the backend gave the agent before the server started and every restart keeps, and the
installation's Learning secret, when the licence has Learning.
*/
pub(super) struct ServerLearning<'a> {
    pub(super) port: u16,
    pub(super) token: Option<&'a str>,
}

impl OpenBot {
    #[allow(clippy::too_many_arguments)]
    pub(super) fn launch(
        profile: &Runtime,
        root: &Path,
        postgres: &mut Postgres,
        api: &str,
        project: &str,
        connection: Connection,
        front: Arc<NativeOwnedFront>,
        recorder: Option<RecorderEndpoint>,
        learning: ServerLearning<'_>,
        usage: UsageEnvironment,
    ) -> Result<Self, Problem> {
        let program = profile.verified_resource(name::OPENBOT, true)?;
        let rustfs = profile.verified_resource(name::RUSTFS, true)?;
        let bun = profile.verified_resource(BUN, true)?;
        let bucket = profile.verified_resource("openbot/bin/artifacts-bucket.mjs", false)?;
        let psql = profile.verified_resource(PSQL, true)?;
        let app = profile.verified_resource("openbot/app/dist/index.html", false)?;
        let kit = profile.verified_resource("openbot/artifacts-kit/kit.json", false)?;
        let tenant = profile.verified_resource(TENANT_PACKAGE, false)?;
        profile.verified_resource(name::ESBUILD, true)?;
        profile.verified_resource("openbot/bin/openbot-artifacts-compiler.mjs", false)?;
        profile.verified_resource("openbot/server/drizzle/meta/_journal.json", false)?;

        // The Bot's browser opens the app where the person's window does, as in Regular.
        let app_port = reqwest::Url::parse(front.origin())
            .ok()
            .and_then(|origin| origin.port());
        // The engine's tokens, new for this start; the picked engine, when it runs in the guest,
        // gets them in its settings disk before the Computer starts.
        let engine = EngineSecrets::new(free_port()?);
        // A Bot the person runs themselves is checked now, so a bad address stops the start
        // with its name rather than leaving the Bot on the default engine.
        byo_harness(root, &[learning.port, engine.port])?;
        let guest = guest_engine(
            root,
            &engine,
            &model_environment(&connection, root, learning.port),
            learning.port,
        )?;
        let (guest_launch, guest_server) = match guest.map(GuestEngine::split) {
            Some((launch, server)) => (Some(launch), Some(server)),
            None => (None, None),
        };
        let computer = Computer::launch(
            profile,
            root,
            recorder.as_ref(),
            app_port.as_slice(),
            guest_launch,
        )?;
        let picked = match (&guest_server, &computer.engine_origin) {
            (Some(server), Some(origin)) => server.environment(origin),
            (Some(server), None) => {
                return Err(engine_problem(
                    &server.name,
                    "The Computer did not start it.",
                ))
            }
            (None, _) => Vec::new(),
        };
        // The setup window's steps from here: OpenBot's data, its files, its server, the checks.
        native_part_progress::step(Step::OpenbotData);
        let private_socket = postgres.seal_for_openbot(root, &psql)?;
        let database = DatabaseBridge::start(private_socket)?;
        for user in ["desktop_unknown", postgres.owner()] {
            let result = quiet::output_within(
                clean(&psql)
                    .env("PGHOST", "127.0.0.1")
                    .env("PGPORT", database.port.to_string())
                    .env("PGUSER", user)
                    .env("PGPASSFILE", name::NO_PASSWORD_FILE)
                    .env("PGDATABASE", "postgres")
                    .args(["-wXAt", "-c", "SELECT 1"]),
                Duration::from_secs(3),
            )
            .map_err(openbot_problem)?;
            if result.status.success() {
                return Err(openbot_problem(
                    "The native database transport admitted an unauthenticated connection.",
                ));
            }
        }

        let database_url = migrate(root, postgres, &psql, &program, database.port)?;
        native_part_progress::step(Step::Files);
        let files_root = root.join(FILES_FOLDER);
        create_private(&files_root, true)?;
        let info = fs::symlink_metadata(&files_root).map_err(openbot_problem)?;
        if !info.is_dir() || !owned_private(&files_root, &info) {
            return Err(openbot_problem("Unsafe native OpenBot object directory."));
        }
        let access = credential(root, "NATIVE_OPENBOT_OBJECT_USER", random_hex)?;
        let secret = credential(root, "NATIVE_OPENBOT_OBJECT_PASSWORD", random_hex)?;
        let files_port = free_port()?;
        let mut file_env = host();
        file_env.extend([
            pair("RUSTFS_ADDRESS", format!("127.0.0.1:{files_port}")),
            pair("RUSTFS_CONSOLE_ENABLE", "false"),
            pair("RUSTFS_ACCESS_KEY", &**access),
            pair("RUSTFS_SECRET_KEY", &**secret),
        ]);
        let files_log =
            native_log::Log::open(root, native_log::Part::Files).map_err(openbot_problem)?;
        let files = OwnedChild::launch(Launch {
            executable: &spelled(&rustfs),
            directory: &spelled(root),
            // Relative to the installation, which it runs in: RustFS cannot find a store whose
            // path has a space in it ("Volume not found"), and on macOS the installation is under
            // `~/Library/Application Support`.
            args: &[FILES_FOLDER.into()],
            env: &file_env,
            port: files_port,
            health_path: "/health/ready",
            timeout: Duration::from_secs(20),
            log: Some(&files_log),
        })
        .map_err(|error| openbot_problem(format!("Owned RustFS: {error}")))?;
        let mut environment = vec![
            pair("ARTIFACTS_STORE", "s3"),
            pair("ARTIFACTS_BUCKET", "openbot-native-artifacts"),
            pair(
                "ARTIFACTS_ENDPOINT",
                format!("http://127.0.0.1:{files_port}"),
            ),
            pair("ARTIFACTS_REGION", "us-east-1"),
            pair("ARTIFACTS_ACCESS_KEY_ID", &**access),
            pair("ARTIFACTS_SECRET_ACCESS_KEY", &**secret),
        ];
        run(
            clean(&bun)
                .current_dir(spelled(root))
                .envs(environment.iter().cloned())
                .arg("--no-env-file")
                .arg(spelled(&bucket)),
            "Initialize and verify the versioned native object bucket",
        )?;

        native_part_progress::step(Step::Openbot);
        let install_token = credential(root, "NATIVE_OPENBOT_INSTALL_TOKEN", random_hex)?;
        if install_token.len() != 64 || !install_token.bytes().all(|byte| byte.is_ascii_hexdigit())
        {
            return Err(openbot_problem(
                "Invalid saved native OpenBot installation token.",
            ));
        }
        let encryption = credential(root, "NATIVE_OPENBOT_ENCRYPTION_KEY", || {
            let bytes: Vec<u8> = (0..32).map(|_| rand::random::<u8>()).collect();
            STANDARD.encode(bytes)
        })?;
        let host_token = Zeroizing::new(random_hex());
        // The port the backend gave the Learning agent's plan endpoint, kept across restarts.
        let port = learning.port;
        #[cfg(unix)]
        let path = std::env::join_paths([
            bun.parent().unwrap(),
            Path::new("/usr/bin"),
            Path::new("/bin"),
        ])
        .map_err(openbot_problem)?;
        // Windows: the bundled tools first, then System32, and a private TEMP.
        #[cfg(windows)]
        let path = {
            let temp = root.join("openbot-temp");
            create_private(&temp, true)?;
            environment.extend(host());
            environment.extend([pair("TEMP", spelled(&temp)), pair("TMP", spelled(&temp))]);
            crate::native_intelligence::search_path(bun.parent().unwrap())?
        };
        environment.extend([
            pair("PATH", path),
            pair("HOME", spelled(root)),
            pair("DATABASE_URL", &**database_url),
            pair("KEY_ENCRYPTION_KEY", &**encryption),
            pair("OPENBOT_MANAGEMENT_ENABLED", "false"),
            pair("OPENBOT_EDITION", "personal"),
            pair("OPENBOT_SINGLE_USER", "true"),
            pair("OPENBOT_NATIVE_SELF_CONTAINED", "true"),
            pair("OPENBOT_INTELLIGENCE_PLATFORM_V2", "true"),
            pair("OPENBOT_INSTALL_TOKEN", &**install_token),
            pair("OPENBOT_PUBLIC_URL", front.origin()),
            pair("OPENBOT_APP_URL", front.origin()),
            pair("TRUSTED_ORIGINS", front.origin()),
            pair("AGENT_COMPUTER_URL", &computer.origin),
            pair("COMPUTER_TOKEN", &**computer.token),
            pair("APP_DIST_DIR", spelled(app.parent().unwrap())),
            pair("ARTIFACTS_KIT_DIR", spelled(kit.parent().unwrap())),
            pair("TENANT_PACKAGE_DIR", spelled(tenant.parent().unwrap())),
            pair("INTELLIGENCE_API_URL", api),
            pair("CPK_INTELLIGENCE_API_KEY", project),
            pair("OTEL_SDK_DISABLED", "true"),
        ]);
        // The folder the server writes its refusal in (`server_environment`).
        create_private(&root.join(".openbot"), true)?;
        environment.extend(engine.server_environment());
        environment.extend(picked);
        export_tools(profile, &mut environment)?;
        // Regular's pools, closed when idle: PostgreSQL forks a process per connection, and an
        // idle pooled one goes after 10 s (`DATABASE_POOL`).
        environment.extend(DATABASE_POOL.map(|(name, value)| pair(name, value)));
        // THE ARTIFACTS HOST, as Regular names it (`docker-compose.yml`: `ARTIFACTS_PUBLIC_HOST`,
        // `127.0.0.1:<ARTIFACTS_PORT>`): the front's second loopback port, which passes requests to
        // this server under that host. Without it the server mounts no artifacts host, a page's
        // `contentUrl` is null, and the app reads "This page can't be shown here". A single-user
        // OpenBot takes only 127.0.0.1 with a port of its own (`artifacts/sharing/config.ts`), and
        // the page lets only the app's origin (`OPENBOT_APP_URL`) frame it.
        environment.push(pair("ARTIFACTS_PUBLIC_HOST", front.artifacts_host()));
        if let Some(recorder) = &recorder {
            environment.extend(recorder.environment());
        }
        // What the Learning agent proves itself with on the plan endpoint, as Regular's Compose
        // gives its server `LEARNING_MODEL_TOKEN` (`docker-compose.yml`).
        if let Some(token) = learning.token {
            environment.push(pair("OPENBOT_LEARNING_MODEL_TOKEN", token));
        }
        // Last, over anything above: kept after its move to OpenBot Cloud, its routines stay off
        // however it starts (`desktop_move::held_settings_in`).
        for (name, value) in crate::desktop_move::held_settings_now() {
            environment.push(pair(name, value));
        }
        let server = launch_server(
            &program,
            root,
            &environment,
            &usage,
            &connection,
            &host_token,
            port,
        )?;
        let engine_child = launch_engine(&program, root, &engine, port)?;
        let mut openbot = Self {
            server: Arc::new(Mutex::new(server)),
            engine: engine_child,
            engine_secrets: engine,
            front,
            files,
            computer,
            _database: database,
            install_token,
            started_with: Arc::new(Mutex::new(host_token.clone())),
            unfinished: false,
            host_token,
            program,
            root: root.to_path_buf(),
            base: environment,
            usage,
            connection,
            port,
        };
        if let Some(recorder) = recorder {
            recorder.attach(&openbot.server).map_err(openbot_problem)?;
        }
        native_part_progress::step(Step::Checking);
        openbot.prove()?;
        if let (Some(server), Some(origin)) = (&guest_server, &openbot.computer.engine_origin) {
            confirm_engine(
                &server.name,
                origin,
                server.health_path.as_deref(),
                ENGINE_CONFIRM,
                || openbot_desktop_lib::native_engine_image::sweep_engine_images(&server.pin),
            )?;
        }
        Ok(openbot)
    }

    pub(super) fn prove(&mut self) -> Result<(), Problem> {
        self.computer.prove()?;
        let mut server = self.server.lock().unwrap();
        let denied = status(&mut server, BOTS, None)?;
        let authorized = status(&mut server, BOTS, Some(&self.install_token))?;
        let deployment = status(&mut server, DEPLOYMENT, Some(&self.install_token))?;
        if denied != 403 || authorized != 200 || deployment != 200 {
            return Err(openbot_problem(format!(
                "Owned OpenBot access checks returned {denied}/{authorized}/{deployment} instead of 403/200/200."
            )));
        }
        drop(server);
        if !self.front.is_attached() {
            self.front
                .attach(self.server.clone(), &self.install_token)
                .map_err(openbot_problem)?;
        }
        Ok(())
    }

    /// The value of `name` in the settings this server runs with, None when it is absent or empty.
    pub(super) fn setting(&self, name: &str) -> Option<String> {
        self.base
            .iter()
            .find(|(each, _)| each == name)
            .map(|(_, value)| value.to_string_lossy().into_owned())
            .filter(|value| !value.trim().is_empty())
    }

    /// The installation this server runs from.
    pub(super) fn root(&self) -> &Path {
        &self.root
    }

    /// Where this server answers the app's own requests now (its port changes when it starts
    /// again on another connection), and the install's token it checks, the one the front adds.
    pub(super) fn api(&self) -> (String, String) {
        (
            format!("http://127.0.0.1:{}", self.port),
            self.install_token.as_str().to_owned(),
        )
    }

    /// Where Desktop's folder-access broker asks this server for work, and the token it answers
    /// with: the server's own loopback port (the front takes only a signed-in page), as Regular's
    /// broker asks its server's published port. `run_on` can move the port, so it is asked again
    /// after a connection change.
    pub(super) fn host_access(&self) -> (String, &str) {
        (format!("http://127.0.0.1:{}", self.port), &self.host_token)
    }

    /// The broker's check before it sends the host token (`host_access::PeerCheck`): the port is
    /// the one this server answers on, the child Desktop started still runs and holds it, and that
    /// start was given the token sent. While the server starts again its lock is held, so the check
    /// waits; after it, a broker with the earlier token is admitted nowhere and holds its folders
    /// until they move to the new token (`HostAccess::moved_to`).
    pub(super) fn host_access_peer(&self) -> openbot_desktop_lib::host_access::PeerCheck {
        host_access_peer_of_start(&self.server, &self.started_with)
    }

    /// The managed Computer guest's ports, where folder operations run
    /// (`native_host_access::ComputerGuest`). `None` for a test transport with no guest.
    pub(super) fn guest_ports(&self) -> Option<Arc<dyn crate::native_host_access::GuestPorts>> {
        match &self.computer.service {
            ComputerService::Managed(managed) => Some(managed.ports()),
            #[cfg(test)]
            ComputerService::Transport(_) => None,
        }
    }

    /**
    Run on `connection` from now on, and answer whether that took starting the server again.

    The native server holds a plan's sign-in in its own environment (see [`model_environment`]),
    which a running process cannot be given, so a connection that changes that environment starts
    the server again: on its own port, inside the same handle the front and the Recorder hold, so the
    page, its session, the database and the Computer carry on. One that changes nothing restarts
    nothing. A server that will not start on the new connection is started on the old one again,
    and the refusal is answered.
    */
    pub(super) fn run_on(&mut self, connection: Connection) -> Result<bool, Problem> {
        if model_environment(&connection, &self.root, self.port)
            == model_environment(&self.connection, &self.root, self.port)
        {
            self.connection = connection;
            return Ok(false);
        }
        self.start_server_again(connection).map(|()| true)
    }

    /**
    Restart OpenBot itself, as Restart in the Status window and Settings asks: the server started
    again on the connection it runs on, with its settings read again, while its database, its files
    and the Computer keep running, so nothing is lost.
    */
    pub(super) fn restart(&mut self) -> Result<(), Problem> {
        self.start_server_again(self.connection.clone())
    }

    /**
    The server started again with its clock off (`off`: no routine, goal or check-in starts on its
    own) or on again. Kept only in this handle, never written anywhere: any later start of native,
    after a quit or a crash, has its clock on. Nothing is started again when it already is so.
    */
    pub(super) fn run_with_clock(&mut self, off: bool) -> Result<(), Problem> {
        let (name, value) = openbot_desktop_lib::move_look::CLOCK_SWITCH;
        let was_off = self.base.iter().any(|(n, _)| n == name);
        if was_off == off {
            return Ok(());
        }
        self.base.retain(|(n, _)| n != name);
        if off {
            self.base.push(pair(name, value));
        }
        self.restart()
    }

    /**
    Start the server again, as Restart does, when the process Desktop started for it has ended
    without being asked to (it crashed, or was killed), and answer whether it did. A server that
    still runs is left as it is.

    Nothing else starts it again: until this runs, every request to its port is refused
    (`host_access::NOT_OUR_SERVER`), because the process Desktop started is gone. The new start
    takes a new host token, and the process and that token are recorded together
    (`replace_start`).
    */
    pub(super) fn start_again_if_ended(&mut self) -> Result<bool, Problem> {
        if !needs_start_again(self.unfinished, &self.server, self.port) {
            return Ok(false);
        }
        log::warn!(
            "[native openbot] the server Desktop started has ended on its own, or its last start \
             did not finish; starting it again"
        );
        self.start_server_again(self.connection.clone())
            .map(|()| true)
    }

    /// The AI connection the server runs on now: what a Restart that applies an update starts
    /// it on again.
    pub(super) fn connection(&self) -> &Connection {
        &self.connection
    }

    /// Stop the server and start it on `connection`: on its own port, which the Learning agent's
    /// plan endpoint names (`ServerLearning`), inside the same handle the front and the Recorder
    /// hold. One that will not start on `connection` is started on the connection it ran on again,
    /// on its own port or else a new one, and the refusal is answered.
    fn start_server_again(&mut self, connection: Connection) -> Result<(), Problem> {
        let port = self.port;
        let (host_token, (port, connection, outcome)) =
            replace_start(&self.server, &self.started_with, |host_token| {
                Ok(
                    match launch_server(
                        &self.program,
                        &self.root,
                        &self.base,
                        &self.usage,
                        &connection,
                        host_token,
                        port,
                    ) {
                        Ok(started) => (started, (port, connection, Ok(()))),
                        Err(refused) => {
                            let (started, port) = start_on_port_or_free(port, |port| {
                                launch_server(
                                    &self.program,
                                    &self.root,
                                    &self.base,
                                    &self.usage,
                                    &self.connection,
                                    host_token,
                                    port,
                                )
                            })?;
                            (started, (port, self.connection.clone(), Err(refused)))
                        }
                    },
                )
            })?;
        self.host_token = host_token;
        self.port = port;
        self.connection = connection;
        // Until the engine runs and the pair proves itself, this start is unfinished: the next
        // `start_again_if_ended` starts it again, with a new host token.
        self.unfinished = true;
        // The engine reaches its model and OpenBot's tools at the server's port, which moved.
        self.engine.stop().map_err(openbot_problem)?;
        self.engine = launch_engine(&self.program, &self.root, &self.engine_secrets, port)?;
        self.prove()?;
        self.unfinished = false;
        outcome
    }

    pub(super) fn stop(&mut self) -> Result<(), Problem> {
        self.front.detach();
        self.server
            .lock()
            .unwrap()
            .stop()
            .map_err(openbot_problem)?;
        self.engine.stop().map_err(openbot_problem)?;
        self.computer.stop()?;
        self.files.stop().map_err(openbot_problem)?;
        Ok(())
    }

    /// The process id of the QEMU that runs the Computer (`ManagedComputer::qemu_pid`); Ok(None)
    /// when no QEMU runs it.
    pub(super) fn computer_pid(&self) -> Result<Option<u32>, String> {
        match &self.computer.service {
            ComputerService::Managed(computer) => computer.qemu_pid().map(Some),
            #[cfg(test)]
            ComputerService::Transport(_) => Ok(None),
        }
    }

    /// The Computer counts what is written to its data disk from now on
    /// (`ManagedComputer::count_data_writes`).
    pub(super) fn count_computer_writes(&self) -> Result<(), String> {
        match &self.computer.service {
            ComputerService::Managed(computer) => computer.count_data_writes(),
            #[cfg(test)]
            ComputerService::Transport(_) => Err("this Computer's disk can't be counted".into()),
        }
    }

    /**
    Stopped as `stop` stops it, with the Computer's writes since `count_computer_writes` read just
    before it ends (`ManagedComputer::end_counting_data_writes`). The outer Err is a part that
    didn't stop; the inner one a count that couldn't be read.
    */
    pub(super) fn stop_counting_writes(&mut self) -> Result<Result<u64, String>, Problem> {
        self.front.detach();
        self.server
            .lock()
            .unwrap()
            .stop()
            .map_err(openbot_problem)?;
        self.engine.stop().map_err(openbot_problem)?;
        self.files.stop().map_err(openbot_problem)?;
        let counted = match &mut self.computer.service {
            ComputerService::Managed(computer) => computer.end_counting_data_writes(),
            #[cfg(test)]
            ComputerService::Transport(child) => {
                child.stop().map_err(openbot_problem)?;
                Err("this Computer's disk can't be counted".into())
            }
        };
        Ok(counted)
    }
}

impl Drop for OpenBot {
    fn drop(&mut self) {
        self.front.detach();
    }
}

/// The runtime part's export tools: Playwright, through the runtime's launcher for its headless
/// shell (export-playwright.mjs), and the Python the server makes and checks Office files with.
const EXPORT_PLAYWRIGHT: &str = "export/openbot-export-playwright.mjs";
const EXPORT_PLAYWRIGHT_CORE: &str = "export/playwright-core/index.js";
const EXPORT_BROWSERS: &str = "ms-playwright";
#[cfg(unix)]
const EXPORT_PYTHON: &str = "export/python/bin/python3";
#[cfg(windows)]
const EXPORT_PYTHON: &str = "export/python/python.exe";

/**
The tools the server's artifact export runs (PDF, PNG and page pictures, and Office files), from the
runtime part, under the names Regular's image gives them: where Playwright loads from
(`OPENBOT_EXPORT_PLAYWRIGHT`), where its browser is (`PLAYWRIGHT_BROWSERS_PATH`), and the Python
the Office files are made and checked with, named (`OPENBOT_EXPORT_PYTHON`) and first on the
server's PATH, where Regular's `python3` is.
*/
fn export_tools(
    profile: &Runtime,
    environment: &mut Vec<(OsString, OsString)>,
) -> Result<(), Problem> {
    let playwright = profile.verified_resource(EXPORT_PLAYWRIGHT, false)?;
    profile.verified_resource(EXPORT_PLAYWRIGHT_CORE, false)?;
    let python = profile.verified_resource(EXPORT_PYTHON, true)?;
    let folder = playwright.parent().unwrap();
    let python_folder = python.parent().unwrap();
    for (name, value) in environment.iter_mut() {
        if name == "PATH" {
            let rest = std::env::split_paths(value).collect::<Vec<_>>();
            *value = std::env::join_paths(std::iter::once(spelled(python_folder)).chain(rest))
                .map_err(openbot_problem)?;
        }
    }
    environment.extend([
        pair("OPENBOT_EXPORT_PLAYWRIGHT", spelled(&playwright)),
        pair(
            "PLAYWRIGHT_BROWSERS_PATH",
            spelled(&folder.join(EXPORT_BROWSERS)),
        ),
        pair("OPENBOT_EXPORT_PYTHON", spelled(&python)),
    ]);
    Ok(())
}

fn status(server: &mut OwnedChild, path: &str, token: Option<&str>) -> Result<u16, Problem> {
    let mut stream = server
        .open_owned_connection(Instant::now() + Duration::from_secs(8))
        .map_err(openbot_problem)?;
    stream
        .set_read_timeout(Some(Duration::from_secs(5)))
        .map_err(openbot_problem)?;
    stream
        .set_write_timeout(Some(Duration::from_secs(5)))
        .map_err(openbot_problem)?;
    let host = stream.peer_addr().map_err(openbot_problem)?;
    write!(stream, "GET {path} HTTP/1.0\r\nHost: {host}\r\n").map_err(openbot_problem)?;
    if let Some(token) = token {
        write!(stream, "X-OpenBot-Install-Token: {token}\r\n").map_err(openbot_problem)?;
    }
    write!(stream, "Connection: close\r\n\r\n").map_err(openbot_problem)?;
    let mut prefix = [0; 13];
    stream.read_exact(&mut prefix).map_err(openbot_problem)?;
    let code = std::str::from_utf8(&prefix[9..12]).map_err(openbot_problem)?;
    code.parse().map_err(openbot_problem)
}

/// What each start of the server is given: `base`, its port, the AI connection and the app broker.
fn server_environment(
    base: &[(OsString, OsString)],
    connection: &Connection,
    root: &Path,
    port: u16,
) -> Vec<(OsString, OsString)> {
    let mut environment = base.to_vec();
    environment.extend([
        pair("PORT", port.to_string()),
        pair("SERVER_PORT", port.to_string()),
        // A Bot's browser may open the person's own local and LAN services, and reaches this
        // computer as `host.docker.internal` (the egress carrier's `hostAliasV4`). The
        // navigation-only switch: the server itself dials only the addresses it needs. Refused
        // only under NODE_ENV=production, which this environment never sets.
        pair("AGENT_COMPUTER_ALLOW_PRIVATE_NAVIGATION", "true"),
        // Where the server writes the sentence it refuses to start with (OPENBOT_REFUSAL_FILE,
        // `.openbot/refusal` under the installation), so a refused start says why (`launch_server`).
        pair(stack::REFUSAL_VARIABLE, spelled(&stack::refusal_path(root))),
    ]);
    // The release it runs as and the commit it is from, from the image list this build was pinned
    // to (`deployment::release_variables`). An unpinned build says nothing.
    environment.extend(
        deployment::pinned_release(deployment::pinned().as_ref())
            .into_iter()
            .map(|(name, value)| pair(name, value)),
    );
    environment.extend(model_environment(connection, root, port));
    environment.extend(broker_environment(root));
    environment.extend(picked_harness_environment(root));
    environment
}

/**
The Bot engine picked, as Regular's server is given it (`PICKED_HARNESS_*`), from native's own
folder (`ai_connection::native_picked_harness`; the move from Regular carries it there before this
start and before the Bots are imported): its name and source only. Nothing when none was picked,
or the file names no engine this release installs.
*/
fn picked_harness_environment(root: &Path) -> Vec<(OsString, OsString)> {
    if let Ok(Some(byo)) = byo_harness(root, &[]) {
        return byo.environment();
    }
    ai_connection::native_picked_harness(root)
        .map(|pick| pick.settings())
        .unwrap_or_default()
        .into_iter()
        .map(|(name, value)| pair(name, value))
        .collect()
}

/**
A Bot the person runs themselves ("byo"), picked in Regular or here: its address, carried to the
server as Regular's `env::harness_settings` carries it (name, source, address, AG-UI). The address
is accepted as a pick accepts it (`harness::byo_remote_ag_ui_url`: http or https, with a host), and
never when it names one of this start's services on this computer (`own_ports`: the server's, its
engine's).

Nothing else goes with it: no guest engine, no settings disk, none of this start's engine tokens.
The server alone dials it, with the person's own credential for it where they gave one (in its
address), and the server sends it no deployment token (its `picked-harness-auth` tests).
*/
#[derive(Debug, PartialEq, Eq)]
struct ByoHarness {
    name: String,
    url: String,
}

impl ByoHarness {
    fn environment(&self) -> Vec<(OsString, OsString)> {
        vec![
            pair("PICKED_HARNESS_NAME", &self.name),
            pair("PICKED_HARNESS_SOURCE", "byo"),
            pair("PICKED_HARNESS_URL", &self.url),
            pair("PICKED_HARNESS_KIND", "remote-ag-ui"),
        ]
    }
}

fn byo_harness(root: &Path, own_ports: &[u16]) -> Result<Option<ByoHarness>, Problem> {
    // No file: nothing is picked. A file that is there but can't be read or isn't a pick, or an
    // installed pick naming no engine this release installs, stops the start: never the default.
    let path = root.join(ai_connection::PICKED_HARNESS_FILE);
    let unreadable = |detail: String| {
        Problem::with(
            "The Bot you picked could not start.",
            format!(
                "OpenBot could not read which Bot engine it runs on ({}): {detail}",
                path.display()
            ),
        )
    };
    let bytes = match fs::read(&path) {
        Ok(bytes) => bytes,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(error) => return Err(unreadable(error.to_string())),
    };
    let file = serde_json::from_slice::<ai_connection::PickedHarnessFile>(&bytes)
        .map_err(|error| unreadable(error.to_string()))?;
    if file.source == "installed" && ai_connection::NativePickedHarness::known(&file).is_none() {
        return Err(engine_problem(
            &file.name,
            "This release does not install it.",
        ));
    }
    if file.source != "byo" {
        return Ok(None);
    }
    let name = if file.name.trim().is_empty() {
        "the Bot you run yourself".to_string()
    } else {
        file.name.clone()
    };
    let url = openbot_desktop_lib::harness::byo_remote_ag_ui_url(&file.url)
        .map_err(|detail| engine_problem(&name, detail))?;
    let parsed = reqwest::Url::parse(&url).map_err(|error| engine_problem(&name, error))?;
    let loopback = match parsed.host_str() {
        Some(host) if host.eq_ignore_ascii_case("localhost") => true,
        Some(host) => host
            .trim_start_matches('[')
            .trim_end_matches(']')
            .parse::<std::net::IpAddr>()
            .is_ok_and(|address| address.is_loopback() || address.is_unspecified()),
        None => false,
    };
    if loopback
        && parsed
            .port_or_known_default()
            .is_some_and(|port| own_ports.contains(&port))
    {
        return Err(engine_problem(
            &name,
            "Its address is one of OpenBot's own services on this computer.",
        ));
    }
    Ok(Some(ByoHarness { name, url }))
}

/// The server process, started on `base`, the usage-data settings as they stand now (`usage`) and
/// `connection`, answering on `port`.
/**
What each launch of the server runs with (`launch_server`): `server_environment`, then what the
person set for delivery in the OpenBot installed before, carried by the move
(`scv1_delivery::carry`), so text messages, Slack and Teams, and phone push go on as before. Read at
every launch, so a restart after the move starts the server with them.
*/
fn launch_environment(
    base: &[(OsString, OsString)],
    connection: &Connection,
    root: &Path,
    port: u16,
) -> Result<Vec<(OsString, OsString)>, Problem> {
    let mut environment = server_environment(base, connection, root, port);
    environment.extend(openbot_desktop_lib::scv1_delivery::environment(root)?);
    Ok(environment)
}

/// Tests: the check that the port is the child `server` holds, for any token (the part of
/// [`OpenBot::host_access_peer`] that does not depend on which start was given it).
#[cfg(all(test, target_os = "macos", target_arch = "aarch64"))]
pub(super) fn host_access_peer_of(
    server: &Arc<Mutex<OwnedChild>>,
) -> openbot_desktop_lib::host_access::PeerCheck {
    let server = Arc::downgrade(server);
    openbot_desktop_lib::host_access::PeerCheck::new(move |port| {
        server
            .upgrade()
            .is_some_and(|server| server.lock().is_ok_and(|mut child| child.serves(port)))
    })
}

/// The broker's check for the child `server` holds, admitting a host token only where the running
/// start was given it (`started_with`): see [`OpenBot::host_access_peer`]. A check with no host
/// token, as for the install token, admits any start.
pub(super) fn host_access_peer_of_start(
    server: &Arc<Mutex<OwnedChild>>,
    started_with: &Arc<Mutex<Zeroizing<String>>>,
) -> openbot_desktop_lib::host_access::PeerCheck {
    let server = Arc::downgrade(server);
    let started_with = Arc::downgrade(started_with);
    openbot_desktop_lib::host_access::PeerCheck::per_start(move |port, host_token| {
        server.upgrade().is_some_and(|server| {
            server.lock().is_ok_and(|mut child| {
                child.serves(port)
                    && host_token.is_none_or(|host_token| {
                        started_with.upgrade().is_some_and(|started_with| {
                            started_with
                                .lock()
                                .is_ok_and(|given| given.as_str() == host_token)
                        })
                    })
            })
        })
    })
}

/// Start the server on `port` with `start`, or, when that start fails (another process holds the
/// port), on a free port of its own. Answers the start and the port it answers on.
pub(super) fn start_on_port_or_free(
    port: u16,
    start: impl Fn(u16) -> Result<OwnedChild, Problem>,
) -> Result<(OwnedChild, u16), Problem> {
    match start(port) {
        Ok(started) => Ok((started, port)),
        Err(_) => {
            let port = free_port()?;
            Ok((start(port)?, port))
        }
    }
}

/**
Whether the server held in `server` must be started again before it is asked anything: its process
ended, or its last start did not finish (`unfinished`: the server was recorded, but its engine did
not start or the pair did not prove itself, `OpenBot::start_server_again`).
*/
pub(super) fn needs_start_again(unfinished: bool, server: &Mutex<OwnedChild>, port: u16) -> bool {
    unfinished || server_ended(server, port)
}

/// Whether the process Desktop started for the server held in `server` no longer runs and answers
/// on `port`: it ended, or was never on that port.
pub(super) fn server_ended(server: &Mutex<OwnedChild>, port: u16) -> bool {
    !server.lock().unwrap().serves(port)
}

/**
Stop the process `server` holds, if it still runs, and put a new start in its place: `launch` is
given a new host token and starts the process with it. The process and the token it was given are
recorded together while the server's lock is held, so the check before each request
(`host_access_peer_of_start`) waits meanwhile, and then admits only the new process, and the new
token only. A token sent to whatever held the port in between is never taken again. Answers the new
token and what `launch` gave besides; a launch that fails leaves the record as it was.
*/
pub(super) fn replace_start<T>(
    server: &Mutex<OwnedChild>,
    started_with: &Mutex<Zeroizing<String>>,
    launch: impl FnOnce(&Zeroizing<String>) -> Result<(OwnedChild, T), Problem>,
) -> Result<(Zeroizing<String>, T), Problem> {
    let mut held = server.lock().unwrap();
    held.stop().map_err(openbot_problem)?;
    let host_token = Zeroizing::new(random_hex());
    let (started, rest) = launch(&host_token)?;
    *held = started;
    *started_with.lock().unwrap() = host_token.clone();
    Ok((host_token, rest))
}

fn launch_server(
    program: &Path,
    root: &Path,
    base: &[(OsString, OsString)],
    usage: &UsageEnvironment,
    connection: &Connection,
    host_token: &str,
    port: u16,
) -> Result<OwnedChild, Problem> {
    let mut with_usage = base.to_vec();
    with_usage.extend(usage().into_iter().map(|(name, value)| pair(name, value)));
    with_usage.push(pair("OPENBOT_DESKTOP_HOST_TOKEN", host_token));
    let environment = launch_environment(&with_usage, connection, root, port)?;
    let log = native_log::Log::open(root, native_log::Part::OpenBot).map_err(openbot_problem)?;
    // Only a refusal from this start is read: an earlier one's sentence is taken away first.
    if let Err(error) = fs::remove_file(stack::refusal_path(root)) {
        if error.kind() != std::io::ErrorKind::NotFound {
            return Err(openbot_problem(format!(
                "Could not clear the server's last refusal: {error}"
            )));
        }
    }
    OwnedChild::launch(Launch {
        executable: &spelled(program),
        directory: &spelled(root),
        args: &["server".into()],
        env: &environment,
        port,
        health_path: "/health",
        timeout: Duration::from_secs(60),
        log: Some(&log),
    })
    // A server that refused to start wrote why: that sentence is what the person reads.
    .map_err(|error| stack::refused_or(root, openbot_problem(format!("Owned OpenBot: {error}"))))
}

/**
The LangGraph (TypeScript) engine's address and the three tokens the server and the engine share,
as the one-container image's `engine-tokens.sh` makes them: new for every start of this app, never
written down. The server dials the engine with `MANAGED_AGENT_TOKEN`; the engine reaches the model
through the server's gateway with `MODEL_GATEWAY_TOKEN`, and OpenBot's tools with
`AGENT_TOOL_TOKEN`.
*/
struct EngineSecrets {
    port: u16,
    managed: Zeroizing<String>,
    gateway: Zeroizing<String>,
    tools: Zeroizing<String>,
}

impl EngineSecrets {
    fn new(port: u16) -> Self {
        Self {
            port,
            managed: Zeroizing::new(random_hex()),
            gateway: Zeroizing::new(random_hex()),
            tools: Zeroizing::new(random_hex()),
        }
    }

    /// What the server is given: where the engine listens, and the tokens.
    fn server_environment(&self) -> Vec<(OsString, OsString)> {
        vec![
            pair(
                "LANGGRAPH_TS_AG_UI_URL",
                format!("http://127.0.0.1:{}/", self.port),
            ),
            pair("MANAGED_AGENT_TOKEN", &**self.managed),
            pair("MODEL_GATEWAY_TOKEN", &**self.gateway),
            pair("AGENT_TOOL_TOKEN", &**self.tools),
        ]
    }

    /// The engine's own environment, as the image's s6 service gives it (`engine/run`): no provider
    /// key, the model through the server's gateway on `server_port`, and nothing of the server's.
    fn engine_environment(&self, root: &Path, server_port: u16) -> Vec<(OsString, OsString)> {
        let server = format!("http://127.0.0.1:{server_port}");
        let gateway = format!("{server}/api/model-provider");
        let mut environment = host();
        environment.extend([
            pair("HOME", spelled(root)),
            pair("NODE_ENV", "production"),
            pair("PORT", self.port.to_string()),
            pair("MANAGED_AGENT_TOKEN", &**self.managed),
            pair("OPENBOT_MODEL_GATEWAY_URL", &gateway),
            pair("OPENAI_BASE_URL", format!("{gateway}/v1")),
            pair("ANTHROPIC_BASE_URL", format!("{gateway}/anthropic")),
            pair("OPENAI_API_KEY", &**self.gateway),
            pair("ANTHROPIC_API_KEY", &**self.gateway),
            pair("OPENBOT_TOOL_URL", format!("{server}/api/agent-tools/call")),
            pair("AGENT_TOOL_TOKEN", &**self.tools),
            pair("OTEL_SDK_DISABLED", "true"),
        ]);
        environment
    }
}

/**
The LangGraph (TypeScript) engine Bots run on, beside the server: `openbot engine`, from the same
executable, on loopback. Regular Desktop runs it as a container (`agent-harness`) and the
one-container image as an s6 service; without it here, every Bot made on the engine ran on the
built-in agent instead. It reaches the server at `server_port`, so it starts again with the server.
*/
fn launch_engine(
    program: &Path,
    root: &Path,
    secrets: &EngineSecrets,
    server_port: u16,
) -> Result<OwnedChild, Problem> {
    let environment = secrets.engine_environment(root, server_port);
    let log = native_log::Log::open(root, native_log::Part::Engine).map_err(openbot_problem)?;
    OwnedChild::launch(Launch {
        executable: &spelled(program),
        directory: &spelled(root),
        args: &["engine".into()],
        env: &environment,
        port: secrets.port,
        health_path: "/health",
        timeout: Duration::from_secs(60),
        log: Some(&log),
    })
    .map_err(|error| openbot_problem(format!("Owned OpenBot engine: {error}")))
}

/**
The AI connection, handed to the native server as Regular hands it to its own.

THE SAME SETTINGS AS REGULAR: the connection's own (`env::model_settings`, which Regular writes to
`.env`), which connection it is (`OPENBOT_AI_CONNECTION`), and the ones every server Desktop starts
is given (`ai_connection::connection_settings`: when the setup window last chose, and where an xAI
or Cloudflare sign-in is kept). Two differences come from where this server runs:

- There is no `.env` with stale lines to empty. This is the server process's own environment, made
  fresh at every start, so a setting is given or left out, never given empty.
- A plan's sign-in reaches the server through its environment, not through Regular's handed-over
  files. The server reads those files (`OPENBOT_CLAUDE_SIGN_IN_FILE`, `OPENBOT_CHATGPT_SIGN_IN_FILE`)
  only when Desktop started it in a container (`OPENBOT_IN_CONTAINER`), which the native profile
  refuses. Outside a container it holds the same plans from where OpenBot runs: the Claude plan's
  token in `CLAUDE_CODE_OAUTH_TOKEN`, and the ChatGPT plan's sign-in file at `CHATGPT_AUTH_FILE`,
  which it renews in place ([`plan_environment`]). Changing either takes a restart
  ([`OpenBot::run_on`]).
*/
fn model_environment(
    connection: &Connection,
    root: &Path,
    server_port: u16,
) -> Vec<(OsString, OsString)> {
    let mut settings = ai_connection::connection_settings(root);
    settings.extend(model_settings(&connection.credential, server_port));
    if let Some(named) = &connection.named {
        settings.insert(ai_connection::CONNECTION_ENV.into(), named.clone());
    }
    settings.extend(plan_environment(&connection.credential, root));
    settings
        .into_iter()
        .filter(|(_, value)| !value.trim().is_empty())
        .map(|(name, value)| pair(name, value))
        .collect()
}

/**
The app broker's settings (Composio, Arcade), as Regular's Start and every restart hand them to its
server (`broker_runtime`): the person's own key first, else the one provisioned at CopilotKit
sign-in. Read again at each start, so a key kept since the last one is taken up. Blank values are
left out, as in [`model_environment`].
*/
fn broker_environment(root: &Path) -> Vec<(OsString, OsString)> {
    crate::broker_runtime(root)
        .into_iter()
        .filter(|(_, value)| !value.trim().is_empty())
        .map(|(name, value)| pair(name, value))
        .collect()
}

/// Where the native server holds a plan's sign-in: in its environment. See [`model_environment`].
fn plan_environment(credential: &ModelCredential, root: &Path) -> BTreeMap<String, String> {
    match credential {
        ModelCredential::ClaudePlan { token } => {
            BTreeMap::from([("CLAUDE_CODE_OAUTH_TOKEN".into(), token.trim().to_string())])
        }
        ModelCredential::ChatGptPlan { .. } => BTreeMap::from([(
            "CHATGPT_AUTH_FILE".into(),
            spelled(&root.join(CHATGPT_STORE_FILE))
                .to_string_lossy()
                .into_owned(),
        )]),
        _ => BTreeMap::new(),
    }
}

/// The SQL that lets the OpenBot login in, with `password`, while its migrations run.
pub(crate) fn elevation_sql(password: &str) -> Result<Zeroizing<String>, Problem> {
    set_password_sql(&format!("{LOGIN} LOGIN SUPERUSER"), password)
}

fn migrate(
    root: &Path,
    postgres: &mut Postgres,
    psql: &Path,
    binary: &Path,
    port: u16,
) -> Result<Zeroizing<String>, Problem> {
    let password = credential(root, "NATIVE_OPENBOT_DATABASE_PASSWORD", random_hex)?;
    if password.len() != 64 || !password.bytes().all(|byte| byte.is_ascii_hexdigit()) {
        return Err(openbot_problem(
            "Invalid saved native OpenBot database credential.",
        ));
    }
    postgres.admin_query(psql, "postgres", &format!(
        "DO $$ BEGIN IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = '{LOGIN}') THEN CREATE ROLE {LOGIN} NOLOGIN; END IF; END $$; ALTER ROLE {LOGIN} NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS;"
    ))?;
    if postgres
        .admin_query(
            psql,
            "postgres",
            &format!("SELECT 1 FROM pg_database WHERE datname = '{DB}';"),
        )?
        .stdout
        .is_empty()
    {
        postgres.admin_query(
            psql,
            "postgres",
            &format!("CREATE DATABASE {DB} OWNER {LOGIN};"),
        )?;
    }
    postgres.admin_query(
        psql,
        "postgres",
        &format!("REVOKE CONNECT ON DATABASE {DB} FROM PUBLIC;"),
    )?;
    let elevation = elevation_sql(&password)?;
    let url = Zeroizing::new(format!(
        "postgres://{LOGIN}:{}@127.0.0.1:{port}/{DB}",
        *password
    ));
    postgres.admin_query(psql, "postgres", &elevation)?;
    let migrated = run(
        clean(binary)
            .current_dir(spelled(root))
            .env("DATABASE_URL", &**url)
            .arg("migrate"),
        "Apply the packaged OpenBot database migrations",
    );
    let roles = if migrated.is_ok() {
        postgres
            .admin_query(
                psql,
                "postgres",
                // The server answers as openbot_app or openbot_system, and CONNECT is revoked
                // from PUBLIC above: without their own, a request reading the database's size
                // (the move's estimate) is refused with "permission denied for database".
                &format!(
                    "GRANT openbot_app, openbot_system TO {LOGIN}; GRANT CONNECT ON DATABASE {DB} TO openbot_app, openbot_system;"
                ),
            )
            .map(|_| ())
    } else {
        Ok(())
    };
    if let Err(problem) = postgres.admin_query(
        psql,
        "postgres",
        &format!("ALTER ROLE {LOGIN} NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS;"),
    ) {
        postgres.stop()?;
        return Err(problem);
    }
    migrated?;
    roles?;
    let hardened = postgres.admin_query(psql, "postgres", &format!(
        "SELECT count(*) = 3 AND bool_and(NOT rolsuper AND NOT rolcreatedb AND NOT rolcreaterole AND NOT rolbypassrls) FROM pg_roles WHERE rolname IN ('{LOGIN}', 'openbot_app', 'openbot_system');"))?;
    if hardened.stdout != b"t\n" {
        return Err(openbot_problem(
            "Native OpenBot database roles were not demoted.",
        ));
    }
    Ok(url)
}

#[cfg(unix)]
struct DatabaseBridge {
    port: u16,
    stop: Option<oneshot::Sender<()>>,
    worker: Option<thread::JoinHandle<()>>,
}

/// Windows: OpenBot reaches the owned cluster's own loopback listener, whose rules ask every
/// login for its SCRAM password. There is no socket to bridge.
#[cfg(windows)]
struct DatabaseBridge {
    port: u16,
}

#[cfg(windows)]
impl DatabaseBridge {
    fn start(port: u16) -> Result<Self, Problem> {
        Ok(Self { port })
    }
}

#[cfg(unix)]
fn host() -> Vec<(OsString, OsString)> {
    Vec::new()
}

#[cfg(windows)]
use crate::native_intelligence::host_environment as host;

#[cfg(unix)]
fn owned_private(_: &Path, info: &fs::Metadata) -> bool {
    info.uid() == unsafe { libc::geteuid() } && info.mode() & 0o077 == 0
}

#[cfg(windows)]
fn owned_private(path: &Path, _: &fs::Metadata) -> bool {
    openbot_desktop_lib::native_vnext_process::is_owner_only(path)
}

#[cfg(unix)]
impl DatabaseBridge {
    fn start(socket: PathBuf) -> Result<Self, Problem> {
        let info = fs::symlink_metadata(&socket).map_err(openbot_problem)?;
        if !info.file_type().is_socket() || info.uid() != unsafe { libc::geteuid() } {
            return Err(openbot_problem(
                "The owned PostgreSQL socket is unavailable.",
            ));
        }
        let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).map_err(openbot_problem)?;
        let port = listener.local_addr().map_err(openbot_problem)?.port();
        listener.set_nonblocking(true).map_err(openbot_problem)?;
        let runtime = tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .map_err(openbot_problem)?;
        let (stop, mut stopped) = oneshot::channel();
        let worker = thread::Builder::new().name("native-openbot-database".into()).spawn(move || {
            runtime.block_on(async move {
                let Ok(listener) = tokio::net::TcpListener::from_std(listener) else { return; };
                let mut connections = JoinSet::new();
                loop {
                    tokio::select! {
                        _ = &mut stopped => break,
                        _ = connections.join_next(), if !connections.is_empty() => (),
                        incoming = listener.accept(), if connections.len() < 64 => {
                            let Ok((mut incoming, peer)) = incoming else { break; };
                            if !peer.ip().is_loopback() { continue; }
                            let socket = socket.clone();
                            connections.spawn(async move {
                                if let Ok(mut outgoing) = UnixStream::connect(socket).await {
                                    let _ = tokio::io::copy_bidirectional(&mut incoming, &mut outgoing).await;
                                }
                            });
                        }
                    }
                }
                connections.shutdown().await;
            });
        }).map_err(openbot_problem)?;
        Ok(Self {
            port,
            stop: Some(stop),
            worker: Some(worker),
        })
    }
}

#[cfg(unix)]
impl Drop for DatabaseBridge {
    fn drop(&mut self) {
        if let Some(stop) = self.stop.take() {
            let _ = stop.send(());
        }
        if let Some(worker) = self.worker.take() {
            let _ = worker.join();
        }
    }
}

fn openbot_problem(detail: impl std::fmt::Display) -> Problem {
    Problem::with(
        "OpenBot cannot start its native services.",
        detail.to_string(),
    )
}

#[cfg(test)]
fn owned_directory(root: &Path, name: &str) -> Result<PathBuf, Problem> {
    let path = root.join(name);
    create_private(&path, true)?;
    let info = fs::symlink_metadata(&path).map_err(openbot_problem)?;
    if !info.is_dir() || !owned_private(&path, &info) {
        return Err(openbot_problem("Unsafe native OpenBot service directory."));
    }
    Ok(path)
}

struct Computer {
    origin: String,
    /// Where the host reaches the picked engine in the guest, when one runs there.
    engine_origin: Option<String>,
    token: Zeroizing<String>,
    service: ComputerService,
}

/**
The picked engine, when it runs in the Computer's guest from its own image: every engine this
release installs but LangGraph (TypeScript)'s, which runs beside the server (`launch_engine`), as
Regular runs each in its own container. What the server is given for it, as Regular's
(`PICKED_HARNESS_IMAGE` and `PICKED_HARNESS_URL`; the name and source come from
`picked_harness_environment`).
*/
struct GuestEngine {
    id: String,
    name: String,
    launch: EngineLaunch,
    image: String,
    run_path: String,
    health_path: Option<String>,
    pin: openbot_desktop_lib::deployment::Pin,
}

/// What the server is told about the engine besides where it is, kept out of the launch so the
/// launch's tokens move into the Computer alone.
struct GuestServer {
    id: String,
    name: String,
    image: String,
    run_path: String,
    health_path: Option<String>,
    pin: openbot_desktop_lib::deployment::Pin,
}

/// How long the engine gets to answer its health check once the Computer is up: the guest loads
/// the image's tar into its own store first (a CrewAI tar is over 1 GB).
const ENGINE_CONFIRM: Duration = Duration::from_secs(300);

/**
The engine counts as running only once it answers on its host forward: its health path with a 2xx,
or, for an image with no health path, any HTTP answer at all. Only then are other engines' tars
swept (`sweep`), so a failed start never costs the person the image it needs; a sweep that fails is
logged and changes nothing about the start. An engine that never answers stops the start with its
name.
*/
fn confirm_engine(
    name: &str,
    origin: &str,
    health_path: Option<&str>,
    within: Duration,
    sweep: impl FnOnce() -> Result<(), Problem>,
) -> Result<(), Problem> {
    let address = origin
        .strip_prefix("http://")
        .ok_or_else(|| engine_problem(name, "Its address is not a local one."))?
        .to_string();
    let path = health_path.unwrap_or("/");
    let deadline = Instant::now() + within;
    let mut last;
    loop {
        match engine_status(&address, path) {
            Ok(code) if health_path.is_none() || (200..300).contains(&code) => break,
            Ok(code) => last = format!("Its health check answered {code}."),
            Err(error) => last = format!("It did not answer: {error}."),
        }
        if Instant::now() >= deadline {
            return Err(engine_problem(name, last));
        }
        std::thread::sleep(openbot_desktop_lib::backoff::jittered(
            Duration::from_millis(500),
        ));
    }
    if let Err(error) = sweep() {
        log::warn!(
            "native engine images: sweep after start failed: {}",
            error.detail.as_deref().unwrap_or(&error.said)
        );
    }
    Ok(())
}

/// One plain GET to `address` (`127.0.0.1:port`), and the status code that came back.
fn engine_status(address: &str, path: &str) -> std::io::Result<u16> {
    use std::io::{Error, ErrorKind};
    let socket: std::net::SocketAddr = address
        .parse()
        .map_err(|_| Error::new(ErrorKind::InvalidInput, "not an address"))?;
    let mut stream = std::net::TcpStream::connect_timeout(&socket, Duration::from_secs(2))?;
    stream.set_read_timeout(Some(Duration::from_secs(5)))?;
    stream.write_all(
        format!("GET {path} HTTP/1.1\r\nhost: {address}\r\nconnection: close\r\n\r\n").as_bytes(),
    )?;
    let mut head = [0u8; 12];
    stream.read_exact(&mut head)?;
    std::str::from_utf8(&head)
        .ok()
        .and_then(|line| {
            line.strip_prefix("HTTP/1.1 ")
                .or(line.strip_prefix("HTTP/1.0 "))
        })
        .and_then(|code| code.get(..3)?.parse().ok())
        .ok_or_else(|| Error::new(ErrorKind::InvalidData, "not an HTTP answer"))
}

/// The person is told which engine could not start, and why; the Bot is never moved to another.
fn engine_problem(name: &str, detail: impl std::fmt::Display) -> Problem {
    Problem::with(
        format!("The Bot you picked, {name}, could not start."),
        detail.to_string(),
    )
}

/// The picked engine for this start, from native's own folder; `None` when none is picked or it
/// is LangGraph (TypeScript)'s. An engine that can't be made ready is an error, never a switch to
/// the default engine.
fn guest_engine(
    root: &Path,
    secrets: &EngineSecrets,
    model: &[(OsString, OsString)],
    server_port: u16,
) -> Result<Option<GuestEngine>, Problem> {
    let Some(pick) = ai_connection::native_picked_harness(root) else {
        return Ok(None);
    };
    guest_engine_from(
        &pick.name,
        openbot_desktop_lib::deployment::pinned().as_ref(),
        openbot_desktop_lib::native_engine_image::ensure_engine_tar,
        secrets,
        model,
        server_port,
    )
}

type EnsureTar = fn(
    &openbot_desktop_lib::deployment::Pin,
    &str,
) -> Result<openbot_desktop_lib::native_engine_image::EngineTar, Problem>;

fn guest_engine_from(
    name: &str,
    pin: Option<&openbot_desktop_lib::deployment::Pin>,
    ensure: EnsureTar,
    secrets: &EngineSecrets,
    model: &[(OsString, OsString)],
    server_port: u16,
) -> Result<Option<GuestEngine>, Problem> {
    let row = openbot_desktop_lib::harness::catalogue()
        .into_iter()
        .find(|row| row.name == name)
        .ok_or_else(|| engine_problem(name, "This release does not list it."))?;
    if row.id == "langgraph-ts" {
        return Ok(None);
    }
    let (Some(key), Some(port)) = (row.image.clone(), row.port) else {
        return Err(engine_problem(
            name,
            "This release publishes no image for it.",
        ));
    };
    let pin = pin
        .ok_or_else(|| engine_problem(name, "This build names no engine images to run it from."))?;
    let images: openbot_desktop_lib::deployment::Images =
        serde_json::from_str(pin.images).map_err(|error| engine_problem(name, error))?;
    let image = images
        .images
        .get(&key)
        .map(|image| image.reference.clone())
        .ok_or_else(|| engine_problem(name, format!("This build's image list has no {key}.")))?;
    let tar = ensure(pin, &key).map_err(|error| {
        engine_problem(name, error.detail.clone().unwrap_or(error.said.clone()))
    })?;
    let model: Vec<(String, String)> = model
        .iter()
        .map(|(name, value)| {
            (
                name.to_string_lossy().into_owned(),
                value.to_string_lossy().into_owned(),
            )
        })
        .collect();
    let document = crate::native_engine_config::document(
        &tar,
        port,
        &crate::native_engine_config::RunTokens {
            managed: &secrets.managed,
            gateway: &secrets.gateway,
            tools: &secrets.tools,
        },
        model
            .iter()
            .map(|(name, value)| (name.as_str(), value.as_str())),
    )
    .map_err(|error| engine_problem(name, error.detail.clone().unwrap_or(error.said.clone())))?;
    Ok(Some(GuestEngine {
        id: row.id,
        name: row.name,
        launch: EngineLaunch {
            tar: tar.path,
            guest_port: port,
            document,
            server_port,
        },
        image,
        run_path: row.run_path,
        health_path: row.health_path,
        pin: pin.clone(),
    }))
}

impl GuestEngine {
    fn split(self) -> (EngineLaunch, GuestServer) {
        (
            self.launch,
            GuestServer {
                id: self.id,
                name: self.name,
                image: self.image,
                run_path: self.run_path,
                health_path: self.health_path,
                pin: self.pin,
            },
        )
    }
}

impl GuestServer {
    /// What the server is given for the engine at `origin` (its host forward), as Regular's
    /// `env::harness_settings` gives it for an installed engine: its address with its run path, its
    /// image, its kind (Mastra's own transport), and for Mastra the one agent our image serves. No
    /// container address: the server runs on the host here and dials the forward.
    fn environment(&self, origin: &str) -> Vec<(OsString, OsString)> {
        let run_path = self.run_path.trim();
        let run_path = if run_path.is_empty() || run_path.starts_with('/') {
            run_path.to_string()
        } else {
            format!("/{run_path}")
        };
        let mastra = self.id == "mastra";
        let mut environment = vec![
            pair("PICKED_HARNESS_URL", format!("{origin}{run_path}")),
            pair("PICKED_HARNESS_IMAGE", &self.image),
            pair(
                "PICKED_HARNESS_KIND",
                if mastra {
                    "remote-mastra"
                } else {
                    "remote-ag-ui"
                },
            ),
        ];
        if mastra {
            environment.push(pair("PICKED_HARNESS_AGENT_ID", "openbot"));
        }
        environment
    }
}

enum ComputerService {
    Managed(Box<ManagedComputer>),
    #[cfg(test)]
    Transport(OwnedChild),
}

impl Computer {
    fn launch(
        profile: &Runtime,
        root: &Path,
        recorder: Option<&RecorderEndpoint>,
        app_ports: &[u16],
        engine: Option<EngineLaunch>,
    ) -> Result<Self, Problem> {
        #[cfg(test)]
        if std::env::var_os("OPENBOT_TEST_NATIVE_REQUIRE_MANAGED").is_none()
            && !profile.declares_resource("computer-vm/base.qcow2")?
        {
            if engine.is_some() {
                return Err(engine_problem(
                    "the picked engine",
                    "This test runtime has no Computer to run it in.",
                ));
            }
            return Self::launch_transport(profile, root);
        }
        let token = credential(root, "NATIVE_OPENBOT_COMPUTER_TOKEN", random_hex)?;
        let managed =
            ManagedComputer::launch_relaying(profile, root, &token, recorder, app_ports, engine)?;
        Ok(Self {
            origin: managed.origin(),
            engine_origin: managed.engine_origin(),
            token,
            service: ComputerService::Managed(Box::new(managed)),
        })
    }

    // The BASIC transport-only fixture predates the managed guest.
    #[cfg(test)]
    fn launch_transport(profile: &Runtime, root: &Path) -> Result<Self, Problem> {
        let computer_program = profile.verified_resource("openbot/bin/openbot-computer", true)?;
        let computer_token = credential(root, "NATIVE_OPENBOT_COMPUTER_TOKEN", random_hex)?;
        let computer_port = free_port()?;
        let computer_workspace = owned_directory(root, "openbot-computer-workspace")?;
        let computer_profiles = owned_directory(root, "openbot-computer-profiles")?;
        let computer_home = owned_directory(root, "openbot-computer-home")?;
        // The stock host-native mode disables shell execution and does not open Chrome until a
        // browser action explicitly asks for it. Managed/headless mode assumes container isolation.
        let computer_env = [
            pair("PATH", "/usr/bin:/bin"),
            pair("HOME", computer_home),
            pair("PORT", computer_port.to_string()),
            pair("COMPUTER_TOKEN", &**computer_token),
            pair("COMPUTER_BIND", "127.0.0.1"),
            pair("COMPUTER_BROWSER_BACKEND", "local-chrome"),
            pair("COMPUTER_BROWSER_MODE", "headed"),
            pair("COMPUTER_PERSON_ID", "personal"),
            pair("COMPUTER_SEPARATE_WORKSPACES", "on"),
            pair("OPENBOT_EDITION", "personal"),
            pair("WORKSPACE_DIR", computer_workspace),
            pair("PROFILES_DIR", computer_profiles),
        ];
        let computer = OwnedChild::launch(Launch {
            executable: &computer_program,
            directory: root,
            args: &[],
            env: &computer_env,
            port: computer_port,
            health_path: "/health/working",
            timeout: Duration::from_secs(25),
            log: None,
        })
        .map_err(|error| openbot_problem(format!("Owned Computer: {error}")))?;
        Ok(Self {
            origin: format!("http://127.0.0.1:{computer_port}"),
            engine_origin: None,
            token: computer_token,
            service: ComputerService::Transport(computer),
        })
    }

    fn prove(&self) -> Result<(), Problem> {
        match &self.service {
            ComputerService::Managed(computer) => computer.prove(&self.token),
            #[cfg(test)]
            ComputerService::Transport(_) => Ok(()),
        }
    }

    fn stop(&mut self) -> Result<(), Problem> {
        match &mut self.service {
            ComputerService::Managed(computer) => computer.stop(),
            #[cfg(test)]
            ComputerService::Transport(child) => child.stop().map_err(openbot_problem),
        }
    }
}

#[cfg(test)]
mod model_parity_tests {
    use super::*;
    use openbot_desktop_lib::env::write_plan_store;

    const PORT: u16 = 47_001;
    /// When the server's kept connection was imported: before any choice these tests make.
    const KEPT_SINCE: &str = "2026-01-01T00:00:00Z";
    const RECORD: &str = r#"{"client_id":"stub","scopes":["chatgpt.tokens.use.direct"],"access_token":"a","refresh_token":"r"}"#;

    fn started(connection: &Connection, root: &Path) -> BTreeMap<String, String> {
        model_environment(connection, root, PORT)
            .into_iter()
            .map(|(name, value)| {
                (
                    name.to_string_lossy().into_owned(),
                    value.to_string_lossy().into_owned(),
                )
            })
            .collect()
    }

    /**
    What OpenBot's server does with the environment it starts with, as its own code decides it
    (its import of the connection from the environment, and its readiness check): the connection
    the environment names is taken over the one the server keeps only when the setup window chose
    it later (`OPENBOT_AI_CONNECTION_CHOSEN_AT`), and only when the environment holds all of it.
    Then it is ready, and the app's onboarding (`steps.ts`, `aiStepFor`) does not ask to connect AI
    again.
    */
    fn server_takes(env: &BTreeMap<String, String>, named: &str) -> Result<(), String> {
        let value = |key: &str| env.get(key).map(String::as_str).unwrap_or_default();
        if value(ai_connection::CONNECTION_ENV) != named {
            return Err(format!(
                "names {:?}, not {named}",
                value(ai_connection::CONNECTION_ENV)
            ));
        }
        let chosen = value(ai_connection::CHOSEN_AT_ENV);
        if chosen.is_empty() || chosen <= KEPT_SINCE {
            return Err("kept: no setup choice newer than the server's connection".into());
        }
        let parsed: serde_json::Value = serde_json::from_str(named).unwrap();
        let held = match (
            parsed["provider"].as_str().unwrap(),
            parsed["login"].as_str().unwrap(),
        ) {
            ("anthropic", "plan") => !value("CLAUDE_CODE_OAUTH_TOKEN").is_empty(),
            ("openai", "plan") => Path::new(value("CHATGPT_AUTH_FILE")).is_file(),
            ("openai", "api-key") => !value("OPENAI_API_KEY").is_empty(),
            ("anthropic", "api-key") => !value("ANTHROPIC_API_KEY").is_empty(),
            (_, "oauth") => {
                !value("OPENBOT_MODEL_OAUTH_FILE").is_empty()
                    && value("OPENAI_BASE_URL").ends_with("/api/model-provider/v1")
            }
            (_, "endpoint") => !value("OPENAI_BASE_URL").is_empty(),
            other => return Err(format!("no such connection {other:?}")),
        };
        if held {
            Ok(())
        } else {
            Err("incomplete: the server would keep its own connection".into())
        }
    }

    fn oauth_sign_in(root: &Path, provider: &str) {
        let path = root.join(openbot_desktop_lib::provider_oauth::FILE);
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        let record = serde_json::json!({
            "version": 1, "sessionId": "s", "provider": provider, "clientId": "c",
            "accessToken": "a", "refreshToken": "r", "expiresAt": 1u64, "scope": "s",
            "proxyToken": "proxy-stub",
        });
        fs::write(path, record.to_string()).unwrap();
    }

    /// Every connection the setup window's AI step offers, as a Start is given it.
    fn setup_choices(root: &Path) -> Vec<(&'static str, ModelCredential, &'static str)> {
        let oauth = root
            .join(openbot_desktop_lib::provider_oauth::FILE)
            .to_string_lossy()
            .into_owned();
        vec![
            (
                "Claude plan",
                ModelCredential::ClaudePlan {
                    token: "sk-ant-oat01-stub".into(),
                },
                r#"{"login":"plan","provider":"anthropic"}"#,
            ),
            (
                "ChatGPT plan",
                ModelCredential::ChatGptPlan {
                    store: RECORD.into(),
                },
                r#"{"login":"plan","provider":"openai"}"#,
            ),
            (
                "xAI sign-in",
                ModelCredential::ProviderOAuth {
                    provider: "xai".into(),
                    path: oauth.clone(),
                    proxy_token: "proxy-stub".into(),
                    model: "grok-4".into(),
                },
                r#"{"login":"oauth","provider":"xai"}"#,
            ),
            (
                "Cloudflare sign-in",
                ModelCredential::ProviderOAuth {
                    provider: "cloudflare".into(),
                    path: oauth,
                    proxy_token: "proxy-stub".into(),
                    model: "@cf/meta/llama".into(),
                },
                r#"{"login":"oauth","provider":"cloudflare"}"#,
            ),
            (
                "OpenAI key",
                ModelCredential::OpenAi {
                    api_key: "sk-stub".into(),
                },
                r#"{"login":"api-key","provider":"openai"}"#,
            ),
            (
                "Anthropic key",
                ModelCredential::Anthropic {
                    api_key: "sk-ant-stub".into(),
                },
                r#"{"login":"api-key","provider":"anthropic"}"#,
            ),
            (
                "named endpoint (Gemini) with a key",
                ModelCredential::Compatible {
                    base_url: "https://generativelanguage.googleapis.com/v1beta/openai".into(),
                    container_base_url: None,
                    api_key: "gemini-stub".into(),
                    model: "gemini-3.8-flash".into(),
                },
                r#"{"login":"endpoint","provider":"google"}"#,
            ),
            (
                "compatible endpoint",
                ModelCredential::Compatible {
                    base_url: "https://models.example.test/v1".into(),
                    container_base_url: None,
                    api_key: "endpoint-stub".into(),
                    model: "house-model".into(),
                },
                r#"{"login":"endpoint","provider":"openai-compatible"}"#,
            ),
            (
                "local model, no key",
                ModelCredential::Compatible {
                    base_url: "http://127.0.0.1:11434/v1".into(),
                    container_base_url: Some("http://host.docker.internal:11434/v1".into()),
                    api_key: String::new(),
                    model: "llama3".into(),
                },
                r#"{"login":"endpoint","provider":"openai-compatible"}"#,
            ),
        ]
    }

    /**
    A sign-in Learning can't think with (a provider's OAuth, an OpenAI-compatible address) is named
    to the server as unavailable (`env.rs`, `learning_model::UNAVAILABLE`), so Learn now says to sign in with a key or a plan
    instead of "The backend has no Learning model yet". A sign-in it can use names nothing.
    */
    #[test]
    fn a_sign_in_learning_cannot_use_is_named_to_the_server_as_regular_names_it() {
        let root = crate::test_support::temp_root("native-learning-unavailable");
        fs::create_dir_all(&root).unwrap();
        let compatible = ModelCredential::Compatible {
            base_url: "http://127.0.0.1:11434/v1".into(),
            container_base_url: None,
            api_key: String::new(),
            model: "llama3".into(),
        };
        let env = started(&Connection::chosen(compatible), &root);
        assert_eq!(
            env.get(openbot_desktop_lib::learning_model::UNAVAILABLE)
                .map(String::as_str),
            Some("unsupported")
        );
        let key = ModelCredential::OpenAi {
            api_key: "sk-test".into(),
        };
        let env = started(&Connection::chosen(key), &root);
        assert_eq!(
            env.get(openbot_desktop_lib::learning_model::UNAVAILABLE),
            None
        );
        fs::remove_dir_all(&root).unwrap();
    }

    /**
    THE SETUP HAND-OFF, every connection: the person chooses it in the setup window's AI step
    (which records when: `record_ai_connection_chosen`), Start persists it as Regular's Start does
    and starts the native server with it, and the server takes it over the connection it already
    keeps, ready, so the app does not ask to connect AI again.
    */
    #[test]
    fn every_setup_choice_reaches_the_native_server_ready() {
        let mut wrong = Vec::new();
        let count = setup_choices(Path::new("/")).len();
        for index in 0..count {
            let root = crate::test_support::temp_root("native-setup-handoff");
            fs::create_dir_all(&root).unwrap();
            let (row, credential, named) = setup_choices(&root).into_iter().nth(index).unwrap();
            ai_connection::record_chosen_at(&root).unwrap();
            crate::persist_native_model_choice(&root, &credential).unwrap();
            let env = started(&Connection::chosen(credential), &root);
            if let Err(why) = server_takes(&env, named) {
                wrong.push(format!("{row}: {why}"));
            }
            fs::remove_dir_all(&root).unwrap();
        }
        assert!(wrong.is_empty(), "{}", wrong.join("\n"));
    }

    /**
    THE IN-APP CONNECT, every connection Settings' AI model dialog offers: what this computer keeps
    for it (`ai_connection::kept_credential`) starts the native server on it, named as the page
    names it, holding the plan or sign-in before the server is asked to take it. A key or an address
    is the server's own: it is named, and nothing of it comes from here.
    */
    #[test]
    fn every_in_app_connection_runs_the_native_server_on_it() {
        let rows: [(&str, &str, Option<&str>, &str); 9] = [
            ("anthropic", "plan", None, "CLAUDE_CODE_OAUTH_TOKEN"),
            ("openai", "plan", None, "CHATGPT_AUTH_FILE"),
            ("xai", "oauth", Some("grok-4"), "OPENBOT_MODEL_OAUTH_FILE"),
            (
                "cloudflare",
                "oauth",
                Some("@cf/meta/llama"),
                "OPENBOT_MODEL_OAUTH_FILE",
            ),
            ("openai", "api-key", None, ""),
            ("anthropic", "api-key", None, ""),
            ("google", "endpoint", Some("gemini-3.8-flash"), ""),
            ("openai-compatible", "endpoint", Some("llama3"), ""),
            ("xai", "endpoint", Some("grok-4"), ""),
        ];
        let mut wrong = Vec::new();
        for (provider, login, model, holds) in rows {
            let root = crate::test_support::temp_root("native-in-app-connect");
            fs::create_dir_all(&root).unwrap();
            openbot_desktop_lib::vault::remember(
                &root,
                "CLAUDE_CODE_OAUTH_TOKEN",
                "sk-ant-oat01-stub",
            )
            .unwrap();
            write_plan_store(
                &root,
                &ModelCredential::ChatGptPlan {
                    store: RECORD.into(),
                },
            )
            .unwrap();
            oauth_sign_in(&root, provider);
            let before = started(
                &Connection::chosen(ModelCredential::OpenAi {
                    api_key: "sk-before".into(),
                }),
                &root,
            );
            let row = format!("{provider} by {login}");
            match ai_connection::kept_credential(&root, provider, login, model) {
                Err(problem) => wrong.push(format!("{row}: refused: {}", problem.said)),
                Ok(credential) => {
                    let connection = Connection::changed(credential, provider, login);
                    let env = started(&connection, &root);
                    let named = ai_connection::named(provider, login);
                    if env.get(ai_connection::CONNECTION_ENV) != Some(&named) {
                        wrong.push(format!("{row}: not named {named}"));
                    }
                    if !holds.is_empty() && env.get(holds).is_none_or(|held| held.is_empty()) {
                        wrong.push(format!("{row}: the server does not hold {holds}"));
                    }
                    if env == before {
                        wrong.push(format!("{row}: the server would not start again on it"));
                    }
                    for key in ["OPENAI_API_KEY", "ANTHROPIC_API_KEY"] {
                        if env.get(key).is_some_and(|value| value == "sk-before") {
                            wrong.push(format!("{row}: keeps the earlier {key}"));
                        }
                    }
                }
            }
            fs::remove_dir_all(&root).unwrap();
        }
        assert!(wrong.is_empty(), "{}", wrong.join("\n"));
    }

    /**
    The server is given the personal package (`env::compose`:
    `TENANT_PACKAGE_DIR=../examples/personal`, relative to the server's folder), which the backend
    part ships at the same place beside the server, so a fresh install gets the Personal
    Assistant. The server seeds its starter only on the start that creates the package's row, so
    a moved database keeps its own Bots.
    */
    #[test]
    fn the_native_server_runs_regulars_personal_package() {
        let regular = Path::new("../examples/personal");
        let native = Path::new(TENANT_PACKAGE).parent().unwrap();
        assert_eq!(
            native,
            Path::new("openbot").join(regular.strip_prefix("..").unwrap())
        );
    }

    /// The ChatGPT plan's sign-in is the file the server reads and renews, where Start keeps it.
    #[test]
    fn the_chatgpt_plan_hands_the_server_its_sign_in_file() {
        let root = crate::test_support::temp_root("native-chatgpt-plan-file");
        fs::create_dir_all(&root).unwrap();
        let credential = ModelCredential::ChatGptPlan {
            store: RECORD.into(),
        };
        crate::persist_native_model_choice(&root, &credential).unwrap();
        let env = started(&Connection::chosen(credential), &root);
        let path = PathBuf::from(&env["CHATGPT_AUTH_FILE"]);
        assert_eq!(path, root.join(CHATGPT_STORE_FILE));
        assert_eq!(fs::read_to_string(&path).unwrap().trim(), RECORD);
        #[cfg(unix)]
        assert_eq!(fs::metadata(&path).unwrap().mode() & 0o777, 0o600);
        fs::remove_dir_all(&root).unwrap();
    }

    /// Apps: each start of the native server is given the app broker's settings Regular's server
    /// is given (`broker_runtime`), so a Composio or Arcade key turns apps on, as in Regular.
    #[test]
    fn the_native_server_gets_regulars_app_broker_settings() {
        for name in [
            "COMPOSIO_API_KEY",
            "ARCADE_API_KEY",
            "OPENBOT_BROKER_PROVIDER",
        ] {
            assert!(
                std::env::var(name).is_err(),
                "{name} is set in the test's own environment"
            );
        }
        let root = crate::test_support::temp_root("native-app-broker");
        fs::create_dir_all(&root).unwrap();
        fs::write(
            root.join(".env"),
            "COMPOSIO_API_KEY=synthetic-composio\nARCADE_API_KEY=\"synthetic-arcade\"\nOPENBOT_BROKER_PROVIDER=arcade\n",
        )
        .unwrap();
        let env: BTreeMap<String, String> =
            server_environment(&[], &Connection::chosen(ModelCredential::None), &root, PORT)
                .into_iter()
                .map(|(name, value)| {
                    (
                        name.to_string_lossy().into_owned(),
                        value.to_string_lossy().into_owned(),
                    )
                })
                .collect();
        let regular = crate::broker_runtime(&root);
        assert_eq!(regular["COMPOSIO_API_KEY"], "synthetic-composio");
        for (name, value) in &regular {
            assert_eq!(env.get(name), Some(value), "{name}");
        }
        assert_eq!(env["ARCADE_API_KEY"], "synthetic-arcade");
        assert_eq!(env["OPENBOT_BROKER_PROVIDER"], "arcade");
        fs::remove_dir_all(&root).unwrap();
    }

    /**
    The move carries the delivery settings while this server already runs, then restarts it
    (`desktop_scv1_move::restart_for_delivery`). The restart launches it again on the same
    `base` (`start_server_again`), and each launch reads them again (`launch_environment`), so
    the restarted server has them.
    */
    #[test]
    fn a_server_restarted_after_the_move_carried_delivery_starts_with_it() {
        let base = crate::test_support::temp_root("native-delivery-restart");
        let scv1 = base.join("scv1");
        let root = base.join("native");
        fs::create_dir_all(&scv1).unwrap();
        fs::create_dir_all(&root).unwrap();
        let env = |root: &Path| -> BTreeMap<String, String> {
            launch_environment(&[], &Connection::chosen(ModelCredential::None), root, PORT)
                .unwrap()
                .into_iter()
                .map(|(name, value)| {
                    (
                        name.to_string_lossy().into_owned(),
                        value.to_string_lossy().into_owned(),
                    )
                })
                .collect()
        };
        // Started before the move: no delivery.
        assert!(!env(&root).contains_key("TWILIO_ACCOUNT_SID"));
        fs::write(
            scv1.join(".env"),
            "TWILIO_ACCOUNT_SID=ACmade-up\nTWILIO_AUTH_TOKEN=made-up-token\n",
        )
        .unwrap();
        let carried = openbot_desktop_lib::scv1_delivery::carry(&scv1, &root).unwrap();
        assert_eq!(
            carried.carried,
            vec!["TWILIO_ACCOUNT_SID", "TWILIO_AUTH_TOKEN"]
        );
        // Started again: with what came.
        let again = env(&root);
        assert_eq!(again["TWILIO_ACCOUNT_SID"], "ACmade-up");
        assert_eq!(again["TWILIO_AUTH_TOKEN"], "made-up-token");
        fs::remove_dir_all(&base).unwrap();
    }

    /// A person moved from Regular on CrewAI: each start of the native server is given the pick
    /// from native's folder, the engine's name and source only; with no pick, nothing.
    #[test]
    fn the_native_server_gets_the_picked_engine_by_name_and_source() {
        let root = crate::test_support::temp_root("native-picked-engine");
        fs::create_dir_all(root.join(".openbot")).unwrap();
        let env = |root: &Path| -> BTreeMap<String, String> {
            server_environment(&[], &Connection::chosen(ModelCredential::None), root, PORT)
                .into_iter()
                .map(|(name, value)| {
                    (
                        name.to_string_lossy().into_owned(),
                        value.to_string_lossy().into_owned(),
                    )
                })
                .filter(|(name, _)| name.starts_with("PICKED_HARNESS_"))
                .collect()
        };
        assert!(env(&root).is_empty());
        fs::write(
            root.join(ai_connection::PICKED_HARNESS_FILE),
            r#"{"image":"","url":"","containerUrl":"","kind":"","name":"CrewAI","source":"installed"}"#,
        )
        .unwrap();
        assert_eq!(
            env(&root),
            BTreeMap::from([
                ("PICKED_HARNESS_NAME".to_owned(), "CrewAI".to_owned()),
                ("PICKED_HARNESS_SOURCE".to_owned(), "installed".to_owned()),
            ])
        );
        fs::remove_dir_all(&root).unwrap();
    }

    /// A Bot's browser opens the person's own local services: the native server gets the
    /// navigation-only switch, and the server itself dials only the addresses it needs. The server
    /// refuses either switch under NODE_ENV=production.
    #[test]
    fn the_native_server_lets_a_bot_open_this_computers_services() {
        let root = crate::test_support::temp_root("native-private-hosts");
        fs::create_dir_all(&root).unwrap();
        let env: BTreeMap<String, String> =
            server_environment(&[], &Connection::chosen(ModelCredential::None), &root, PORT)
                .into_iter()
                .map(|(name, value)| {
                    (
                        name.to_string_lossy().into_owned(),
                        value.to_string_lossy().into_owned(),
                    )
                })
                .collect();
        assert_eq!(
            env.get("AGENT_COMPUTER_ALLOW_PRIVATE_NAVIGATION")
                .map(String::as_str),
            Some("true")
        );
        assert_eq!(env.get("AGENT_COMPUTER_ALLOW_PRIVATE_HOSTS"), None);
        assert_eq!(env.get("NODE_ENV"), None);
        // The refusal file is named where `launch_server` reads it, so a refused start says why.
        assert_eq!(
            env.get(stack::REFUSAL_VARIABLE).map(PathBuf::from),
            Some(spelled(&stack::refusal_path(&root)))
        );
        // The release, from this build's pin; nothing unpinned.
        let release = deployment::pinned_release(deployment::pinned().as_ref());
        for name in ["OPENBOT_BUILD_VERSION", "OPENBOT_BUILD_COMMIT"] {
            assert_eq!(
                env.get(name),
                release
                    .iter()
                    .find(|(said, _)| said == name)
                    .map(|(_, value)| value)
            );
        }
        fs::remove_dir_all(&root).unwrap();
    }

    /**
    The server is told where the picked engine listens, with the tokens the engine is started
    with, and the engine reaches the model and OpenBot's tools at the server's own port. So a Bot
    made on the LangGraph (TypeScript) engine runs on that engine.
    */
    #[test]
    fn the_server_and_its_engine_share_one_address_and_one_set_of_tokens() {
        let secrets = EngineSecrets::new(45215);
        let map = |pairs: Vec<(OsString, OsString)>| -> BTreeMap<String, String> {
            pairs
                .into_iter()
                .map(|(k, v)| (k.into_string().unwrap(), v.into_string().unwrap()))
                .collect()
        };
        let server = map(secrets.server_environment());
        let engine = map(secrets.engine_environment(Path::new("/tmp/openbot-native"), 54401));
        assert_eq!(server["LANGGRAPH_TS_AG_UI_URL"], "http://127.0.0.1:45215/");
        assert_eq!(engine["PORT"], "45215");
        assert_eq!(server["MANAGED_AGENT_TOKEN"], engine["MANAGED_AGENT_TOKEN"]);
        assert_eq!(server["AGENT_TOOL_TOKEN"], engine["AGENT_TOOL_TOKEN"]);
        assert_eq!(server["MODEL_GATEWAY_TOKEN"], engine["OPENAI_API_KEY"]);
        assert_eq!(server["MODEL_GATEWAY_TOKEN"], engine["ANTHROPIC_API_KEY"]);
        assert_eq!(
            engine["OPENAI_BASE_URL"],
            "http://127.0.0.1:54401/api/model-provider/v1"
        );
        assert_eq!(
            engine["OPENBOT_TOOL_URL"],
            "http://127.0.0.1:54401/api/agent-tools/call"
        );
        assert_ne!(server["MANAGED_AGENT_TOKEN"], server["MODEL_GATEWAY_TOKEN"]);
    }
}

/// The picked engine in the guest: what its settings carry, what the server is told, and that an
/// engine which can't be made ready stops the start with its name, never a quiet default.
#[cfg(test)]
mod guest_engine_tests {
    use super::*;
    use openbot_desktop_lib::{deployment, native_engine_image::EngineTar};

    const IMAGES: &str = r#"{"version":"1.3.2","images":{"agent-crewai":{"reference":"ghcr.io/copilotkit/openbot-agent-crewai@sha256:b643"}}}"#;

    fn pin() -> deployment::Pin {
        deployment::pin_from(IMAGES, "abc").unwrap()
    }

    fn pulled(_: &deployment::Pin, image: &str) -> Result<EngineTar, Problem> {
        assert_eq!(image, "agent-crewai");
        Ok(EngineTar {
            path: PathBuf::from("/data/engine-images/b643.tar"),
            sha256: "b6".repeat(32),
            size: 1024,
            command: vec!["uvicorn".into(), "server:app".into()],
            workdir: Some("/app".into()),
            env: vec![
                ("PATH".into(), "/usr/local/bin:/usr/bin".into()),
                ("GPG_KEY".into(), "A035".into()),
                ("PYTHON_VERSION".into(), "3.12".into()),
            ],
        })
    }

    fn unreachable(_: &deployment::Pin, _: &str) -> Result<EngineTar, Problem> {
        Err(Problem::with(
            "OpenBot cannot get the Bot you picked ready.",
            "ghcr.io answered 503",
        ))
    }

    fn settings(engine: &GuestEngine) -> serde_json::Value {
        serde_json::from_slice(&engine.launch.document).unwrap()
    }

    /// The person's own credentials offered with the connection's model: only the model's name
    /// and provider reach the engine.
    fn model() -> Vec<(OsString, OsString)> {
        vec![
            pair("BOT_PROVIDER", "anthropic"),
            pair("BOT_MODEL", "claude-sonnet-5-5"),
            pair("ANTHROPIC_API_KEY", "sk-ant-the-persons-own"),
            pair("OPENAI_API_KEY", "sk-proj-the-persons-own"),
            pair("CLAUDE_CODE_OAUTH_TOKEN", "plan-sign-in"),
        ]
    }

    #[test]
    fn a_crewai_pick_runs_its_image_with_the_gateway_token_and_the_server_is_told_where() {
        let secrets = EngineSecrets::new(45215);
        let pin = pin();
        let engine = guest_engine_from("CrewAI", Some(&pin), pulled, &secrets, &model(), 47_001)
            .unwrap()
            .unwrap();
        assert_eq!(engine.launch.guest_port, 4202);
        assert_eq!(engine.launch.server_port, 47_001);
        let settings = settings(&engine);
        let env = settings["env"].as_object().unwrap();
        assert_eq!(env["OPENAI_API_KEY"], &**secrets.gateway);
        assert_eq!(env["ANTHROPIC_API_KEY"], &**secrets.gateway);
        assert_eq!(env["MANAGED_AGENT_TOKEN"], &**secrets.managed);
        assert_eq!(env["AGENT_TOOL_TOKEN"], &**secrets.tools);
        assert_eq!(
            env["OPENAI_BASE_URL"],
            "http://10.0.2.100:3001/api/model-provider/v1"
        );
        assert_eq!(
            env["OPENBOT_TOOL_URL"],
            "http://10.0.2.100:3001/api/agent-tools/call"
        );
        assert_eq!(env["BOT_MODEL"], "claude-sonnet-5-5");
        assert_eq!(env["PORT"], "4202");
        assert_eq!(env["PATH"], "/usr/local/bin:/usr/bin");
        for absent in ["GPG_KEY", "PYTHON_VERSION", "CLAUDE_CODE_OAUTH_TOKEN"] {
            assert!(
                !env.contains_key(absent),
                "{absent} reached the engine's settings"
            );
        }
        let text = String::from_utf8(engine.launch.document.to_vec()).unwrap();
        assert!(
            !text.contains("the-persons-own"),
            "a provider key reached the guest: {text}"
        );
        assert_eq!(settings["tar"]["sha256"], "b6".repeat(32));
        assert_eq!(
            settings["command"],
            serde_json::json!(["uvicorn", "server:app"])
        );
        let (_, server) = engine.split();
        assert_eq!(
            server.environment("http://127.0.0.1:52011"),
            vec![
                pair("PICKED_HARNESS_URL", "http://127.0.0.1:52011"),
                pair(
                    "PICKED_HARNESS_IMAGE",
                    "ghcr.io/copilotkit/openbot-agent-crewai@sha256:b643"
                ),
                pair("PICKED_HARNESS_KIND", "remote-ag-ui"),
            ]
        );
    }

    /// Mastra is dialled over its own transport, at the one agent our image serves, as in Regular.
    #[test]
    fn a_mastra_pick_is_dialled_as_mastra() {
        let server = GuestServer {
            id: "mastra".into(),
            name: "Mastra".into(),
            image: "ghcr.io/x/agent-mastra@sha256:1".into(),
            run_path: String::new(),
            health_path: Some("/health".into()),
            pin: pin(),
        };
        let environment = server.environment("http://127.0.0.1:52011");
        assert!(environment.contains(&pair("PICKED_HARNESS_KIND", "remote-mastra")));
        assert!(environment.contains(&pair("PICKED_HARNESS_AGENT_ID", "openbot")));
    }

    /// A stand-in engine on loopback that answers every request with `code`.
    fn engine_answering(code: u16) -> String {
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let origin = format!("http://{}", listener.local_addr().unwrap());
        std::thread::spawn(move || {
            for stream in listener.incoming() {
                let Ok(mut stream) = stream else { return };
                let mut request = [0u8; 1024];
                let _ = stream.read(&mut request);
                let _ = stream.write_all(
                    format!("HTTP/1.1 {code} X\r\ncontent-length: 0\r\nconnection: close\r\n\r\n")
                        .as_bytes(),
                );
            }
        });
        origin
    }

    /// An engine that fails its health check stops the start with its name, and no image is swept.
    #[test]
    fn an_engine_that_fails_its_health_check_stops_the_start_and_nothing_is_swept() {
        let origin = engine_answering(503);
        let swept = std::cell::Cell::new(false);
        let refused = confirm_engine(
            "CrewAI",
            &origin,
            Some("/health"),
            Duration::from_secs(2),
            || {
                swept.set(true);
                Ok(())
            },
        )
        .err()
        .unwrap();
        assert_eq!(refused.said, "The Bot you picked, CrewAI, could not start.");
        assert_eq!(
            refused.detail.as_deref(),
            Some("Its health check answered 503.")
        );
        assert!(
            !swept.get(),
            "images were swept for an engine that never answered"
        );
    }

    /// Once the engine answers its health check, the other engines' images are swept.
    #[test]
    fn an_engine_that_answers_its_health_check_is_confirmed_and_then_swept() {
        let origin = engine_answering(200);
        let swept = std::cell::Cell::new(false);
        confirm_engine(
            "CrewAI",
            &origin,
            Some("/health"),
            Duration::from_secs(2),
            || {
                swept.set(true);
                Ok(())
            },
        )
        .unwrap();
        assert!(swept.get());
    }

    fn byo_root(url: &str) -> PathBuf {
        let root = std::env::temp_dir().join(format!("ob-byo-{}", uuid::Uuid::new_v4().simple()));
        fs::create_dir_all(root.join(".openbot")).unwrap();
        fs::write(
            root.join(ai_connection::PICKED_HARNESS_FILE),
            serde_json::json!({
                "image": "", "url": url, "containerUrl": "", "kind": "remote-ag-ui",
                "name": "An agent you already run", "source": "byo"
            })
            .to_string(),
        )
        .unwrap();
        root
    }

    /// Which byo addresses a Start takes: http or https with a host, as a pick takes them, and
    /// never one of this start's services on this computer.
    #[test]
    fn a_byo_bot_moves_with_its_address_and_a_bad_one_stops_the_start() {
        for accepted in [
            "https://agent.example/agui",
            "http://192.168.1.20:8000",
            "http://127.0.0.1:9000/agent",
        ] {
            let root = byo_root(accepted);
            assert_eq!(
                byo_harness(&root, &[47_001, 45_215]).unwrap(),
                Some(ByoHarness {
                    name: "An agent you already run".into(),
                    url: accepted.into(),
                }),
                "{accepted}"
            );
            let environment = picked_harness_environment(&root);
            assert!(environment.contains(&pair("PICKED_HARNESS_SOURCE", "byo")));
            assert!(environment.contains(&pair("PICKED_HARNESS_URL", accepted)));
            assert!(environment.contains(&pair("PICKED_HARNESS_KIND", "remote-ag-ui")));
        }
        for refused in [
            "ftp://agent.example",
            "file:///etc/passwd",
            "agent.example",
            "http://",
            "http://127.0.0.1:47001/api",
            "http://localhost:45215",
            "http://[::1]:47001",
            "http://0.0.0.0:47001",
        ] {
            let root = byo_root(refused);
            let problem = byo_harness(&root, &[47_001, 45_215])
                .err()
                .unwrap_or_else(|| {
                    panic!("{refused} was taken");
                });
            assert_eq!(
                problem.said,
                "The Bot you picked, An agent you already run, could not start."
            );
        }
    }

    /**
    A Bot the person runs themselves, picked on Regular (written as Regular's Start writes it) and
    carried by the move from Regular's folder (`scv1_move::carry_credentials`): once that folder
    is gone, native Start gives the server that Bot's name and address, not the default engine.
    */
    #[test]
    fn a_byo_pick_carried_from_regular_reaches_the_server() {
        let base =
            std::env::temp_dir().join(format!("ob-byo-move-{}", uuid::Uuid::new_v4().simple()));
        let regular = base.join("regular");
        let native = base.join("native");
        fs::create_dir_all(&regular).unwrap();
        fs::create_dir_all(&native).unwrap();
        let picked = openbot_desktop_lib::env::PickedHarness::RemoteAgUi {
            url: "https://agents.example/run".into(),
            name: "My research agent".into(),
            remote_agent_id: String::new(),
        };
        let settings = openbot_desktop_lib::env::harness_settings(
            Some(&picked),
            &openbot_desktop_lib::env::Ports::default(),
        );
        ai_connection::write_picked_harness_file(&regular, &settings).unwrap();
        openbot_desktop_lib::scv1_move::carry_credentials(&regular, &native).unwrap();
        fs::remove_dir_all(&regular).unwrap();
        let environment = picked_harness_environment(&native);
        let _ = fs::remove_dir_all(&base);
        for expected in [
            pair("PICKED_HARNESS_NAME", "My research agent"),
            pair("PICKED_HARNESS_SOURCE", "byo"),
            pair("PICKED_HARNESS_URL", "https://agents.example/run"),
            pair("PICKED_HARNESS_KIND", "remote-ag-ui"),
        ] {
            assert!(environment.contains(&expected), "{environment:?}");
        }
    }

    /// No pick file is no pick. A pick file that is there but can't be read, isn't a pick, or names
    /// no engine this release installs stops the Start: the Bot never quietly runs on the default.
    #[test]
    fn a_pick_that_is_there_but_cannot_be_read_stops_the_start() {
        let missing =
            std::env::temp_dir().join(format!("ob-pick-{}", uuid::Uuid::new_v4().simple()));
        fs::create_dir_all(&missing).unwrap();
        assert_eq!(
            byo_harness(&missing, &[]).unwrap(),
            None,
            "no file is no pick"
        );
        for broken in [
            "",
            "{",
            "[]",
            r#"{"source":"installed","name":"No Such Engine"}"#,
        ] {
            let root = byo_root("https://agent.example");
            fs::write(root.join(ai_connection::PICKED_HARNESS_FILE), broken).unwrap();
            let refused = byo_harness(&root, &[]).err().unwrap_or_else(|| {
                panic!("a pick file reading {broken:?} was taken as no pick");
            });
            assert!(
                refused.said.starts_with("The Bot you picked"),
                "{}",
                refused.said
            );
        }
        let unreadable = byo_root("https://agent.example");
        let file = unreadable.join(ai_connection::PICKED_HARNESS_FILE);
        fs::remove_file(&file).unwrap();
        fs::create_dir(&file).unwrap();
        assert!(
            byo_harness(&unreadable, &[]).is_err(),
            "an unreadable pick was taken as no pick"
        );
    }

    /// The gateway token, and every token of this start, stays away from a byo Bot: no guest engine
    /// is made for it, and nothing Desktop gives the server for it carries a token.
    #[test]
    fn no_token_of_this_start_goes_to_a_byo_address() {
        let root = byo_root("https://agent.example/agui");
        let secrets = EngineSecrets::new(45215);
        assert!(guest_engine(&root, &secrets, &model(), 47_001)
            .unwrap()
            .is_none());
        for (_, value) in picked_harness_environment(&root) {
            let value = value.to_string_lossy().into_owned();
            for token in [&secrets.gateway, &secrets.managed, &secrets.tools] {
                assert!(
                    !value.contains(token.as_str()),
                    "a token went with the byo Bot"
                );
            }
        }
    }

    /// The person's own credential for their Bot (in its address) goes to the server as that
    /// address and nowhere else: not to a guest engine, not into the model settings.
    #[test]
    fn a_byo_credential_reaches_the_server_alone() {
        let address = "https://person:their-own-secret@agent.example/agui";
        let root = byo_root(address);
        let environment = picked_harness_environment(&root);
        let carrying: Vec<_> = environment
            .iter()
            .filter(|(_, value)| value.to_string_lossy().contains("their-own-secret"))
            .map(|(name, _)| name.to_string_lossy().into_owned())
            .collect();
        assert_eq!(carrying, vec!["PICKED_HARNESS_URL".to_string()]);
        let secrets = EngineSecrets::new(45215);
        assert!(guest_engine(&root, &secrets, &model(), 47_001)
            .unwrap()
            .is_none());
        let connection_settings = ai_connection::connection_settings(&root);
        assert!(connection_settings
            .values()
            .all(|value| !value.contains("their-own-secret")));
    }

    /// Case (2): the engine's image can't be had. The start stops with the engine's name and the
    /// reason, for the person to see; nothing runs the Bot on the default engine instead.
    #[test]
    fn an_engine_that_cannot_be_had_stops_the_start_with_its_name() {
        let secrets = EngineSecrets::new(45215);
        let pin = pin();
        let refused = guest_engine_from(
            "CrewAI",
            Some(&pin),
            unreachable,
            &secrets,
            &model(),
            47_001,
        )
        .err()
        .unwrap();
        assert_eq!(refused.said, "The Bot you picked, CrewAI, could not start.");
        assert_eq!(refused.detail.as_deref(), Some("ghcr.io answered 503"));
        let unpinned = guest_engine_from("CrewAI", None, pulled, &secrets, &model(), 47_001)
            .err()
            .unwrap();
        assert_eq!(
            unpinned.said,
            "The Bot you picked, CrewAI, could not start."
        );
    }

    /// Without its tokens the engine is not started: no settings fall back to anything else.
    #[test]
    fn without_a_gateway_token_the_engine_does_not_start() {
        let mut secrets = EngineSecrets::new(45215);
        secrets.gateway = Zeroizing::new(String::new());
        let pin = pin();
        assert!(
            guest_engine_from("CrewAI", Some(&pin), pulled, &secrets, &model(), 47_001).is_err()
        );
    }

    /// LangGraph (TypeScript) runs beside the server, as before: nothing goes in the guest.
    #[test]
    fn a_langgraph_typescript_pick_runs_beside_the_server() {
        let secrets = EngineSecrets::new(45215);
        let pin = pin();
        let name = openbot_desktop_lib::harness::catalogue()
            .into_iter()
            .find(|row| row.id == "langgraph-ts")
            .unwrap()
            .name;
        assert!(
            guest_engine_from(&name, Some(&pin), unreachable, &secrets, &model(), 47_001)
                .unwrap()
                .is_none()
        );
    }
}
