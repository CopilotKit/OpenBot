//! The native Personal server, with local object storage and an owned database transport.

use crate::{
    native_computer_vm::ManagedComputer,
    native_intelligence::{
        clean, credential, free_port, pair, random_hex, recorder::RecorderEndpoint, run, Postgres,
        BUN, PSQL,
    },
    native_lifecycle::create_private,
    native_vnext::Runtime,
};
use base64::{engine::general_purpose::STANDARD, Engine as _};
use openbot_desktop_lib::{
    ai_connection,
    env::{write_plan_store, ModelCredential, CHATGPT_STORE_FILE, NO_KEY_NEEDED},
    native_owned_front::NativeOwnedFront,
    native_vnext_process::{Launch, OwnedChild},
    problem::Problem,
    quiet,
};
#[cfg(any(unix, test))]
use std::path::PathBuf;
use std::{
    ffi::OsString,
    fs,
    io::{Read, Write},
    path::Path,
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

const LOGIN: &str = "desktop_openbot_login";
const DB: &str = "openbot";
const BOTS: &str = "/api/v2/organizations/default/bots";
const DEPLOYMENT: &str = "/api/v2/organizations/default/deployment";

pub(super) struct OpenBot {
    server: Arc<Mutex<OwnedChild>>,
    front: Arc<NativeOwnedFront>,
    files: OwnedChild,
    computer: Computer,
    _database: DatabaseBridge,
    install_token: Zeroizing<String>,
}

impl OpenBot {
    #[allow(clippy::too_many_arguments)]
    pub(super) fn launch(
        profile: &Runtime,
        root: &Path,
        postgres: &mut Postgres,
        api: &str,
        project: &str,
        model: ModelCredential,
        front: Arc<NativeOwnedFront>,
        recorder: Option<RecorderEndpoint>,
    ) -> Result<Self, Problem> {
        let program = profile.verified_resource(name::OPENBOT, true)?;
        let rustfs = profile.verified_resource(name::RUSTFS, true)?;
        let bun = profile.verified_resource(BUN, true)?;
        let bucket = profile.verified_resource("openbot/bin/artifacts-bucket.mjs", false)?;
        let psql = profile.verified_resource(PSQL, true)?;
        let app = profile.verified_resource("openbot/app/dist/index.html", false)?;
        let kit = profile.verified_resource("openbot/artifacts-kit/kit.json", false)?;
        let tenant = profile.verified_resource("openbot/examples/fintech/channels.yaml", false)?;
        profile.verified_resource(name::ESBUILD, true)?;
        profile.verified_resource("openbot/bin/openbot-artifacts-compiler.mjs", false)?;
        profile.verified_resource("openbot/server/drizzle/meta/_journal.json", false)?;

        let computer = Computer::launch(profile, root, recorder.as_ref())?;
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
        let files_root = root.join("openbot-objects");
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
        let files = OwnedChild::launch(Launch {
            executable: &spelled(&rustfs),
            directory: &spelled(root),
            args: &[spelled(&files_root).into_os_string()],
            env: &file_env,
            port: files_port,
            health_path: "/health/ready",
            timeout: Duration::from_secs(20),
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
        let port = free_port()?;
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
            pair("PORT", port.to_string()),
            pair("SERVER_PORT", port.to_string()),
            pair("DATABASE_URL", &**database_url),
            pair("KEY_ENCRYPTION_KEY", &**encryption),
            pair("OPENBOT_MANAGEMENT_ENABLED", "false"),
            pair("OPENBOT_EDITION", "personal"),
            pair("OPENBOT_SINGLE_USER", "true"),
            pair("OPENBOT_NATIVE_SELF_CONTAINED", "true"),
            pair("OPENBOT_INTELLIGENCE_PLATFORM_V2", "true"),
            pair("OPENBOT_INSTALL_TOKEN", &**install_token),
            pair("OPENBOT_DESKTOP_HOST_TOKEN", random_hex()),
            pair("OPENBOT_PUBLIC_URL", front.origin()),
            pair("OPENBOT_APP_URL", front.origin()),
            pair("TRUSTED_ORIGINS", front.origin()),
            pair("OPENBOT_DEFAULT_BOT_ENGINE", "built-in"),
            pair("AGENT_COMPUTER_URL", &computer.origin),
            pair("COMPUTER_TOKEN", &**computer.token),
            pair("OPENBOT_MODEL_CAPABILITIES_URL", "off"),
            pair("APP_DIST_DIR", spelled(app.parent().unwrap())),
            pair("ARTIFACTS_KIT_DIR", spelled(kit.parent().unwrap())),
            pair("TENANT_PACKAGE_DIR", spelled(tenant.parent().unwrap())),
            pair("INTELLIGENCE_API_URL", api),
            pair("CPK_INTELLIGENCE_API_KEY", project),
            pair("OTEL_SDK_DISABLED", "true"),
        ]);
        if let Some(recorder) = &recorder {
            environment.extend(recorder.environment());
        }
        model_environment(&mut environment, model, root, port)?;
        let server = OwnedChild::launch(Launch {
            executable: &spelled(&program),
            directory: &spelled(root),
            args: &["server".into()],
            env: &environment,
            port,
            health_path: "/health",
            timeout: Duration::from_secs(60),
        })
        .map_err(|error| openbot_problem(format!("Owned OpenBot: {error}")))?;
        let mut openbot = Self {
            server: Arc::new(Mutex::new(server)),
            front,
            files,
            computer,
            _database: database,
            install_token,
        };
        if let Some(recorder) = recorder {
            recorder.attach(&openbot.server).map_err(openbot_problem)?;
        }
        openbot.prove()?;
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

    pub(super) fn stop(&mut self) -> Result<(), Problem> {
        self.front.detach();
        self.server
            .lock()
            .unwrap()
            .stop()
            .map_err(openbot_problem)?;
        self.computer.stop()?;
        self.files.stop().map_err(openbot_problem)?;
        Ok(())
    }
}

impl Drop for OpenBot {
    fn drop(&mut self) {
        self.front.detach();
    }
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

/**
The AI connection, handed to the native server as Regular hands it to its own.

THE SAME MAPPING AS REGULAR (`env::compose` and `ai_connection::start_settings`), with two
differences that come from where this server runs:

- There is no `.env` with stale lines to empty. This is the server process's own environment, made
  fresh at every Start, so a value is set or left out, never written empty.
- A plan's sign-in reaches the server through its environment, not through Regular's handed-over
  files. The server reads those files (`OPENBOT_CLAUDE_SIGN_IN_FILE`, `OPENBOT_CHATGPT_SIGN_IN_FILE`)
  only when Desktop started it in a container (`OPENBOT_IN_CONTAINER`), which the native profile
  refuses. Outside a container it holds the same plans from where OpenBot runs: the Claude plan's
  token in `CLAUDE_CODE_OAUTH_TOKEN`, and the ChatGPT plan's sign-in file at `CHATGPT_AUTH_FILE`,
  which it renews in place. Each is the credential Regular hands over, read and renewed the same way.
*/
fn model_environment(
    env: &mut Vec<(OsString, OsString)>,
    model: ModelCredential,
    root: &Path,
    server_port: u16,
) -> Result<(), Problem> {
    let given = |value: &str| {
        Some(value.trim())
            .filter(|value| !value.is_empty())
            .map(str::to_owned)
    };
    // Which connection the setup window chose, so the server takes it as the connection.
    if let Some(connection) = ai_connection::connection_setting(&model) {
        env.push(pair(ai_connection::CONNECTION_ENV, connection));
    }
    // The ChatGPT plan's file: its sign-in on the plan, and `{}` on any other answer, so a plan
    // signed out of leaves no sign-in behind, as Regular's Start does.
    if model != ModelCredential::None {
        write_plan_store(root, &model).map_err(|error| {
            Problem::with(
                "OpenBot couldn't save your ChatGPT plan sign-in. Try again.",
                error.to_string(),
            )
        })?;
    }
    match model {
        ModelCredential::None => {}
        // No key given: a key OpenBot already keeps, which the server goes on using.
        ModelCredential::OpenAi { api_key } => {
            if let Some(key) = given(&api_key) {
                env.push(pair("OPENAI_API_KEY", key));
            }
        }
        ModelCredential::Anthropic { api_key } => {
            if let Some(key) = given(&api_key) {
                env.push(pair("ANTHROPIC_API_KEY", key));
            }
            env.push(pair("BOT_PROVIDER", "anthropic"));
        }
        ModelCredential::ClaudePlan { token } => {
            env.push(pair("CLAUDE_CODE_OAUTH_TOKEN", token.trim()));
        }
        ModelCredential::ChatGptPlan { .. } => {
            env.push(pair(
                "CHATGPT_AUTH_FILE",
                spelled(&root.join(CHATGPT_STORE_FILE)),
            ));
        }
        // The server's own sign-in proxy, which renews the provider's token.
        ModelCredential::ProviderOAuth {
            path,
            proxy_token,
            model,
            ..
        } => {
            env.extend([
                pair("OPENBOT_MODEL_OAUTH_FILE", path),
                pair("OPENAI_API_KEY", proxy_token),
                pair(
                    "OPENAI_BASE_URL",
                    format!("http://127.0.0.1:{server_port}/api/model-provider/v1"),
                ),
                pair("BOT_PROVIDER", "openai"),
                pair("BOT_MODEL", model),
            ]);
        }
        ModelCredential::Compatible {
            base_url,
            api_key,
            model,
            ..
        } => {
            // A placeholder when the endpoint takes no key: see `NO_KEY_NEEDED`.
            env.push(pair(
                "OPENAI_API_KEY",
                given(&api_key).unwrap_or_else(|| NO_KEY_NEEDED.to_owned()),
            ));
            // No address given: one OpenBot already keeps, as above.
            if let Some(base_url) = given(&base_url) {
                env.push(pair("OPENAI_BASE_URL", base_url));
            }
            if let Some(model) = given(&model) {
                env.push(pair("BOT_MODEL", model));
            }
        }
    }
    Ok(())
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
            "SELECT 1 FROM pg_database WHERE datname = 'openbot';",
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
        "REVOKE CONNECT ON DATABASE openbot FROM PUBLIC;",
    )?;
    let elevation = Zeroizing::new(format!(
        "ALTER ROLE {LOGIN} LOGIN SUPERUSER PASSWORD '{}';",
        *password
    ));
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
                &format!("GRANT openbot_app, openbot_system TO {LOGIN};"),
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
    let hardened = postgres.admin_query(psql, "postgres",
        "SELECT count(*) = 3 AND bool_and(NOT rolsuper AND NOT rolcreatedb AND NOT rolcreaterole AND NOT rolbypassrls) FROM pg_roles WHERE rolname IN ('desktop_openbot_login', 'openbot_app', 'openbot_system');")?;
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
    token: Zeroizing<String>,
    service: ComputerService,
}

enum ComputerService {
    Managed(ManagedComputer),
    #[cfg(test)]
    Transport(OwnedChild),
}

impl Computer {
    fn launch(
        profile: &Runtime,
        root: &Path,
        recorder: Option<&RecorderEndpoint>,
    ) -> Result<Self, Problem> {
        #[cfg(test)]
        if std::env::var_os("OPENBOT_TEST_NATIVE_REQUIRE_MANAGED").is_none()
            && !profile.declares_resource("computer-vm/base.qcow2")?
        {
            return Self::launch_transport(profile, root);
        }
        let token = credential(root, "NATIVE_OPENBOT_COMPUTER_TOKEN", random_hex)?;
        let managed = ManagedComputer::launch(profile, root, &token, recorder)?;
        Ok(Self {
            origin: managed.origin(),
            token,
            service: ComputerService::Managed(managed),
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
        })
        .map_err(|error| openbot_problem(format!("Owned Computer: {error}")))?;
        Ok(Self {
            origin: format!("http://127.0.0.1:{computer_port}"),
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
    use std::collections::BTreeMap;

    const PORT: u16 = 47_001;

    fn started(root: &Path, credential: ModelCredential) -> BTreeMap<String, String> {
        let mut env = Vec::new();
        model_environment(&mut env, credential, root, PORT)
            .unwrap_or_else(|problem| panic!("native Start refused: {}", problem.said));
        env.into_iter()
            .map(|(name, value)| {
                (
                    name.to_string_lossy().into_owned(),
                    value.to_string_lossy().into_owned(),
                )
            })
            .collect()
    }

    fn expected(pairs: &[(&str, &str)]) -> BTreeMap<String, String> {
        pairs
            .iter()
            .map(|(name, value)| (name.to_string(), value.to_string()))
            .collect()
    }

    /// Every connection Regular's AI step offers starts the native server, with the settings
    /// Regular gives its own server for it (`env::compose`, `ai_connection::start_settings`). A
    /// plan's sign-in goes in the server's environment rather than a handed-over file: see
    /// `model_environment`.
    #[test]
    fn every_regular_connection_starts_natively_as_regular_maps_it() {
        let root = crate::test_support::temp_root("native-model-parity");
        fs::create_dir_all(&root).unwrap();
        let store_path = root.join(CHATGPT_STORE_FILE);
        let store = store_path.to_string_lossy().into_owned();
        let oauth = root.join(".openbot/model-oauth.json");
        let oauth = oauth.to_string_lossy().into_owned();
        let gateway = format!("http://127.0.0.1:{PORT}/api/model-provider/v1");
        let record = r#"{"client_id":"stub","scopes":["chatgpt.tokens.use.direct"],"access_token":"a","refresh_token":"r"}"#;

        let cases: Vec<(ModelCredential, BTreeMap<String, String>)> = vec![
            (ModelCredential::None, expected(&[])),
            (
                ModelCredential::OpenAi {
                    api_key: " sk-stub ".into(),
                },
                expected(&[
                    (
                        "OPENBOT_AI_CONNECTION",
                        r#"{"login":"api-key","provider":"openai"}"#,
                    ),
                    ("OPENAI_API_KEY", "sk-stub"),
                ]),
            ),
            // A key OpenBot already keeps: none written, so the server keeps its own.
            (
                ModelCredential::OpenAi {
                    api_key: String::new(),
                },
                expected(&[(
                    "OPENBOT_AI_CONNECTION",
                    r#"{"login":"api-key","provider":"openai"}"#,
                )]),
            ),
            (
                ModelCredential::Anthropic {
                    api_key: "sk-ant-stub".into(),
                },
                expected(&[
                    (
                        "OPENBOT_AI_CONNECTION",
                        r#"{"login":"api-key","provider":"anthropic"}"#,
                    ),
                    ("ANTHROPIC_API_KEY", "sk-ant-stub"),
                    ("BOT_PROVIDER", "anthropic"),
                ]),
            ),
            (
                ModelCredential::ClaudePlan {
                    token: "sk-ant-oat01-stub".into(),
                },
                expected(&[
                    (
                        "OPENBOT_AI_CONNECTION",
                        r#"{"login":"plan","provider":"anthropic"}"#,
                    ),
                    ("CLAUDE_CODE_OAUTH_TOKEN", "sk-ant-oat01-stub"),
                ]),
            ),
            (
                ModelCredential::ChatGptPlan {
                    store: record.into(),
                },
                expected(&[
                    (
                        "OPENBOT_AI_CONNECTION",
                        r#"{"login":"plan","provider":"openai"}"#,
                    ),
                    ("CHATGPT_AUTH_FILE", &store),
                ]),
            ),
            (
                ModelCredential::ProviderOAuth {
                    provider: "xai".into(),
                    path: oauth.clone(),
                    proxy_token: "proxy-stub".into(),
                    model: "grok-4".into(),
                },
                expected(&[
                    (
                        "OPENBOT_AI_CONNECTION",
                        r#"{"login":"oauth","provider":"xai"}"#,
                    ),
                    ("OPENBOT_MODEL_OAUTH_FILE", &oauth),
                    ("OPENAI_API_KEY", "proxy-stub"),
                    ("OPENAI_BASE_URL", &gateway),
                    ("BOT_PROVIDER", "openai"),
                    ("BOT_MODEL", "grok-4"),
                ]),
            ),
            (
                ModelCredential::ProviderOAuth {
                    provider: "cloudflare".into(),
                    path: oauth.clone(),
                    proxy_token: "proxy-stub".into(),
                    model: "@cf/meta/llama".into(),
                },
                expected(&[
                    (
                        "OPENBOT_AI_CONNECTION",
                        r#"{"login":"oauth","provider":"cloudflare"}"#,
                    ),
                    ("OPENBOT_MODEL_OAUTH_FILE", &oauth),
                    ("OPENAI_API_KEY", "proxy-stub"),
                    ("OPENAI_BASE_URL", &gateway),
                    ("BOT_PROVIDER", "openai"),
                    ("BOT_MODEL", "@cf/meta/llama"),
                ]),
            ),
            // Ollama and other keyless endpoints get the placeholder key.
            (
                ModelCredential::Compatible {
                    base_url: "http://127.0.0.1:11434/v1".into(),
                    container_base_url: Some("http://host.docker.internal:11434/v1".into()),
                    api_key: String::new(),
                    model: "llama3".into(),
                },
                expected(&[
                    (
                        "OPENBOT_AI_CONNECTION",
                        r#"{"login":"endpoint","provider":"openai-compatible"}"#,
                    ),
                    ("OPENAI_API_KEY", NO_KEY_NEEDED),
                    ("OPENAI_BASE_URL", "http://127.0.0.1:11434/v1"),
                    ("BOT_MODEL", "llama3"),
                ]),
            ),
            // A named endpoint row (Gemini, xAI, TrustedRouter, Privatemode) is named as such.
            (
                ModelCredential::Compatible {
                    base_url: "https://generativelanguage.googleapis.com/v1beta/openai".into(),
                    container_base_url: None,
                    api_key: "gemini-stub".into(),
                    model: "gemini-3.8-flash".into(),
                },
                expected(&[
                    (
                        "OPENBOT_AI_CONNECTION",
                        r#"{"login":"endpoint","provider":"google"}"#,
                    ),
                    ("OPENAI_API_KEY", "gemini-stub"),
                    (
                        "OPENAI_BASE_URL",
                        "https://generativelanguage.googleapis.com/v1beta/openai",
                    ),
                    ("BOT_MODEL", "gemini-3.8-flash"),
                ]),
            ),
        ];
        let mut wrong = Vec::new();
        for (credential, want) in cases {
            let said = format!("{credential:?}");
            let got = started(&root, credential);
            if got != want {
                wrong.push(format!("{said}\n  got  {got:?}\n  want {want:?}"));
            }
        }
        assert!(wrong.is_empty(), "{}", wrong.join("\n"));
        fs::remove_dir_all(&root).unwrap();
    }

    /// The ChatGPT plan's sign-in is the file the server reads and renews, owner-only, and another
    /// answer leaves no sign-in behind in it.
    #[test]
    fn the_chatgpt_plan_hands_the_server_its_sign_in_file() {
        let root = crate::test_support::temp_root("native-chatgpt-plan-file");
        fs::create_dir_all(&root).unwrap();
        let record = r#"{"client_id":"stub","scopes":["chatgpt.tokens.use.direct"],"access_token":"a","refresh_token":"r"}"#;
        let env = started(
            &root,
            ModelCredential::ChatGptPlan {
                store: record.into(),
            },
        );
        let path = PathBuf::from(&env["CHATGPT_AUTH_FILE"]);
        assert_eq!(path, root.join(CHATGPT_STORE_FILE));
        assert_eq!(fs::read_to_string(&path).unwrap().trim(), record);
        #[cfg(unix)]
        assert_eq!(fs::metadata(&path).unwrap().mode() & 0o777, 0o600);

        let env = started(
            &root,
            ModelCredential::OpenAi {
                api_key: "sk-stub".into(),
            },
        );
        assert!(!env.contains_key("CHATGPT_AUTH_FILE"));
        assert_eq!(fs::read_to_string(&path).unwrap().trim(), "{}");
        fs::remove_dir_all(&root).unwrap();
    }
}
