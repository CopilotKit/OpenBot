/** Explicit source-checkout upgrades. No startup path applies one. scripts/start.sh imports the two
 * database password functions, `checkDatabasePassword` and `applyDatabasePassword`, and nothing else.
 * `ownDatabasePassword` is a command of its own in scripts/update.ts. */
import {
  createHash,
  createHmac,
  pbkdf2Sync,
  randomBytes,
  randomUUID,
} from "node:crypto";
import {
  closeSync,
  createReadStream,
  existsSync,
  fsyncSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { isAbsolute, join, relative, resolve } from "node:path";
import { RELEASE_FROM_INSIDE } from "../shared/kubernetes-promotion";
import {
  parseReleaseManifest,
  planUpgrade,
  type ReleaseManifest,
  type UpgradePlan,
  type UpgradePolicy,
} from "../shared/release-manifest";

export interface CommandOptions {
  cwd: string;
  env?: NodeJS.ProcessEnv;
  stdoutFile?: string;
  stdinFile?: string;
  /** Text for the command's standard input, for what may not be in its arguments. */
  stdin?: string;
  /** A kill deadline, only where the caller states one. Absent means the command runs to its end:
   * a migration, backup, pull or startup cut off partway is worse than one that takes long. */
  timeoutMs?: number;
  acceptExitCodes?: number[];
}
export type CommandRunner = (
  command: readonly string[],
  options: CommandOptions,
) => Promise<string>;

/** No shell interpolation. Backup output streams to a private file instead of process memory. */
export const runCommand: CommandRunner = async (command, options) => {
  const input = options.stdinFile
    ? openSync(options.stdinFile, "r")
    : undefined;
  const output = options.stdoutFile
    ? openSync(options.stdoutFile, "w", 0o600)
    : undefined;
  try {
    // Direct descriptors preserve custom-format dump bytes and avoid a Bun 1.3 pipe/Response
    // completion hang. The parent closes its descriptors only after the child has exited.
    const child = Bun.spawn([...command], {
      cwd: options.cwd,
      env: options.env ?? process.env,
      stdin:
        input ??
        (options.stdin === undefined
          ? "ignore"
          : new TextEncoder().encode(options.stdin)),
      stdout: output ?? "pipe",
      stderr: "pipe",
      timeout: options.timeoutMs,
    });
    const text =
      child.stdout instanceof ReadableStream
        ? new Response(child.stdout).text()
        : Promise.resolve("");
    const [code, stdout, stderr] = await Promise.all([
      child.exited,
      text,
      new Response(child.stderr).text(),
    ]);
    if (!(options.acceptExitCodes ?? [0]).includes(code))
      throw new Error(
        `${command[0]} ${command[1] ?? ""} failed with exit ${code}${stderr.trim() ? "; inspect that tool's local diagnostics" : ""}`,
      );
    return stdout;
  } finally {
    if (input !== undefined) closeSync(input);
    if (output !== undefined) closeSync(output);
  }
};

export interface LocalUpdateOptions {
  root: string;
  candidate: ReleaseManifest;
  policy: UpgradePolicy;
  topology: "host" | "image";
  backupDirectory: string;
  acknowledgeInterruption?: boolean;
  timeoutSeconds?: number;
  customerPaths?: string[];
  intelligenceCapabilities?: string[];
  run?: CommandRunner;
  probe?: (url: string) => Promise<ProbeResponse | undefined>;
}
interface ProbeResponse {
  status?: string;
  version?: string;
  commit?: string;
  distributionId?: string;
  repository?: string;
  channel?: string;
}
export interface LocalUpdatePlan extends UpgradePlan {
  root: string;
  topology: "host" | "image";
  currentCommit: string;
  targetCommit: string;
  composeProject: string;
  protectedPaths: string[];
  /** The image each candidate service resolves to under the candidate's own Compose file. */
  candidateImages: Record<string, string>;
  /** The services the candidate's own Compose file runs from the server image: its server, and
   * its worker and migrate services where that file still uses them. */
  candidateServices: string[];
}
export interface UpdateJournal {
  operation: string;
  phase:
    | "staging"
    | "stopping"
    | "backing-up"
    | "installing"
    | "migrating"
    | "starting"
    | "verifying"
    | "accepted"
    | "failed"
    | "recovery-required";
  fromVersion: string;
  toVersion: string;
  previousCommit: string;
  targetCommit: string;
  topology: "host" | "image";
  composeProject: string;
  databaseMayHaveChanged: boolean;
  backupDirectory: string;
  recovery: string;
  error?: string;
}
interface ComposeService {
  image?: string;
  environment?: Record<string, string>;
  volumes?: { type?: string; source?: string; target?: string }[];
  ports?: { published?: string; target?: number }[];
}
interface ComposeConfiguration {
  /** Whether the Compose file this was resolved from says its server does the scheduled work
   * (`serverDoesScheduledWork`). Read from the file's own text, not from Compose's answer. */
  serverDoesScheduledWork: boolean;
  name: string;
  services: Record<string, ComposeService>;
  volumes?: Record<string, { name?: string; external?: boolean }>;
}
const ACCEPTED = ".openbot-release.json";
const JOURNAL = ".openbot-update-journal.json";
const LOCK = ".openbot-update.lock";

/** Asks a server for its release from inside its own container. `/release` answers only a loopback
 * peer, and a published port or a Service reaches the server from somewhere else. */
export { RELEASE_FROM_INSIDE };

const IMAGE_VARIABLES: Record<string, string> = {
  server: "SERVER_IMAGE",
  supervisor: "SUPERVISOR_IMAGE",
  "agent-computer": "COMPUTER_IMAGE",
  "agent-langgraph-agui": "LANGGRAPH_IMAGE",
  "agent-langgraph-ts": "LANGGRAPH_TS_IMAGE",
};

export function atomicJson(path: string, value: unknown) {
  const temporary = `${path}.${randomUUID()}.tmp`;
  const descriptor = openSync(temporary, "wx", 0o600);
  try {
    writeFileSync(descriptor, `${JSON.stringify(value, null, 2)}\n`);
    fsyncSync(descriptor);
  } finally {
    closeSync(descriptor);
  }
  renameSync(temporary, path);
}
function environment(
  root: string,
  inherited: NodeJS.ProcessEnv = process.env,
): NodeJS.ProcessEnv {
  const values: NodeJS.ProcessEnv = {};
  if (existsSync(join(root, ".env"))) {
    for (const line of readFileSync(join(root, ".env"), "utf8").split(
      /\r?\n/,
    )) {
      const match = line.match(
        /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/,
      );
      if (!match?.[1]) continue;
      let value = match[2] ?? "";
      if (
        (value.startsWith('"') && value.endsWith('"')) ||
        (value.startsWith("'") && value.endsWith("'"))
      )
        value = value.slice(1, -1);
      else value = value.replace(/\s+#.*$/, "").trim();
      values[match[1]] = value;
    }
  }
  return { ...values, ...inherited };
}
export function acceptedBuildEnvironment(root: string): Record<string, string> {
  const manifest = parseReleaseManifest(
    JSON.parse(readFileSync(join(root, ACCEPTED), "utf8")),
  );
  return {
    OPENBOT_BUILD_VERSION: manifest.version,
    OPENBOT_BUILD_COMMIT: manifest.source.commit,
    OPENBOT_BUILD_DISTRIBUTION_ID: manifest.distribution.id,
    OPENBOT_BUILD_REPOSITORY: manifest.distribution.repository,
    OPENBOT_BUILD_CHANNEL: manifest.distribution.channel,
  };
}
/** What the candidate runs with. A host install builds its own images from the checked-out source
 * (`start.sh` runs `up --build`), and Docker refuses to tag a build with a digest reference, so only
 * image topology names the release's pinned images. */
/** The OpenBot images' tag a tree names in backend-images.env, or nothing when it names none. */
function backendTag(root: string): string | undefined {
  try {
    const line = readFileSync(join(root, "backend-images.env"), "utf8")
      .split("\n")
      .filter((entry) => entry.startsWith("OPENBOT_BACKEND_TAG="))
      .at(-1);
    return line?.slice("OPENBOT_BACKEND_TAG=".length).trim() || undefined;
  } catch {
    return undefined;
  }
}

function candidateEnvironment(
  topology: "host" | "image",
  manifest: ReleaseManifest,
  env: NodeJS.ProcessEnv,
): NodeJS.ProcessEnv {
  const result: NodeJS.ProcessEnv = {
    ...env,
    OPENBOT_BUILD_VERSION: manifest.version,
    OPENBOT_BUILD_COMMIT: manifest.source.commit,
    OPENBOT_BUILD_DISTRIBUTION_ID: manifest.distribution.id,
    OPENBOT_BUILD_REPOSITORY: manifest.distribution.repository,
    OPENBOT_BUILD_CHANNEL: manifest.distribution.channel,
  };
  if (topology === "host") return result;
  // `missing`, not `never`: `docker compose pull` skips a service whose policy is `never`, so the
  // pull below would fetch nothing. Every later step passes `--no-build`, so nothing is built.
  result.IMAGE_PULL_POLICY = "missing";
  for (const [name, variable] of Object.entries(IMAGE_VARIABLES)) {
    const image = manifest.artifacts.images[name];
    if (image) result[variable] = image.reference;
  }
  return result;
}

/** libpq URI query keys and the environment variable that carries each one (PostgreSQL's "Environment
 * Variables" page). Anything else in the query is refused rather than passed on unread. */
const LIBPQ_QUERY_VARIABLES: Record<string, string> = {
  host: "PGHOST",
  hostaddr: "PGHOSTADDR",
  port: "PGPORT",
  dbname: "PGDATABASE",
  user: "PGUSER",
  password: "PGPASSWORD",
  passfile: "PGPASSFILE",
  service: "PGSERVICE",
  options: "PGOPTIONS",
  application_name: "PGAPPNAME",
  connect_timeout: "PGCONNECT_TIMEOUT",
  target_session_attrs: "PGTARGETSESSIONATTRS",
  load_balance_hosts: "PGLOADBALANCEHOSTS",
  require_auth: "PGREQUIREAUTH",
  channel_binding: "PGCHANNELBINDING",
  sslmode: "PGSSLMODE",
  sslnegotiation: "PGSSLNEGOTIATION",
  sslcompression: "PGSSLCOMPRESSION",
  sslcert: "PGSSLCERT",
  sslkey: "PGSSLKEY",
  sslrootcert: "PGSSLROOTCERT",
  sslcrl: "PGSSLCRL",
  sslcrldir: "PGSSLCRLDIR",
  sslsni: "PGSSLSNI",
  ssl_min_protocol_version: "PGSSLMINPROTOCOLVERSION",
  ssl_max_protocol_version: "PGSSLMAXPROTOCOLVERSION",
  requirepeer: "PGREQUIREPEER",
  gssencmode: "PGGSSENCMODE",
  krbsrvname: "PGKRBSRVNAME",
  gsslib: "PGGSSLIB",
  gssdelegation: "PGGSSDELEGATION",
};
/** The environment `pg_dump` connects with for a DATABASE_URL. libpq reads a URI only from the
 * `dbname` argument, never from PGDATABASE, so the URL is split into the variables it stands for.
 * The password goes in PGPASSWORD rather than argv, where `ps` would show it. Inherited libpq
 * variables are dropped so the URL is the only thing that picks the target. */
export function libpqEnvironment(
  databaseUrl: string | undefined,
  env: NodeJS.ProcessEnv,
): NodeJS.ProcessEnv {
  if (!databaseUrl || databaseUrl.includes("${"))
    throw new Error(
      "A fully resolved DATABASE_URL is required for a host backup",
    );
  let url: URL;
  try {
    url = new URL(databaseUrl);
  } catch {
    throw new Error(
      "DATABASE_URL is not a single-host postgres:// URL this backup can read; configure a reviewed backup path before upgrading",
    );
  }
  if (
    (url.protocol !== "postgres:" && url.protocol !== "postgresql:") ||
    url.host.includes(",")
  )
    throw new Error(
      "DATABASE_URL is not a single-host postgres:// URL this backup can read; configure a reviewed backup path before upgrading",
    );
  const result: NodeJS.ProcessEnv = { ...env };
  for (const variable of Object.values(LIBPQ_QUERY_VARIABLES))
    if (variable !== "PGPASSFILE") delete result[variable];
  delete result.PGSERVICEFILE;
  const host = url.hostname.replace(/^\[(.*)\]$/, "$1");
  if (host) result.PGHOST = decodeURIComponent(host);
  if (url.port) result.PGPORT = url.port;
  if (url.username) result.PGUSER = decodeURIComponent(url.username);
  if (url.password) result.PGPASSWORD = decodeURIComponent(url.password);
  const database = decodeURIComponent(url.pathname.replace(/^\//, ""));
  if (database) result.PGDATABASE = database;
  for (const [key, value] of url.searchParams) {
    const variable = LIBPQ_QUERY_VARIABLES[key];
    if (!variable)
      throw new Error(
        `DATABASE_URL option "${key}" has no libpq equivalent this backup can pass on; configure a reviewed backup path before upgrading`,
      );
    result[variable] = value;
  }
  return result;
}
function protectedPaths(root: string, env: NodeJS.ProcessEnv, extra: string[]) {
  const tenant = env.TENANT_PACKAGE_DIR
    ? resolve(root, "server", env.TENANT_PACKAGE_DIR)
    : join(root, "examples", "fintech");
  const paths = [
    ".env",
    ".openbot",
    ".openbot-deployment",
    ACCEPTED,
    JOURNAL,
    LOCK,
    ".openbot-update-policy.json",
    "docker-compose.override.yml",
    "compose.override.yaml",
    ".logs",
    ...extra,
  ];
  const tenantRelative = relative(root, tenant);
  if (
    tenantRelative &&
    !tenantRelative.startsWith("..") &&
    !isAbsolute(tenantRelative)
  )
    paths.push(tenantRelative);
  return [
    ...new Set(
      paths.map((path) =>
        relative(root, resolve(root, path)).replaceAll("\\", "/"),
      ),
    ),
  ];
}
function covers(path: string, protectedPath: string) {
  return path === protectedPath || path.startsWith(`${protectedPath}/`);
}
function compose(command: string[], root: string, project?: string) {
  return [
    "docker",
    "compose",
    "--project-directory",
    root,
    ...(project ? ["--project-name", project] : []),
    ...command,
  ];
}
/** Whether a `docker-compose.yml` says, on a top-level line of its own, that its server applies
 * its own migrations and does the scheduled work itself: `x-openbot-scheduled-work: server`.
 *
 * A positive statement by the file, read as text. Such a file may still define `worker` and
 * `migrate` (this release's does, for an OpenBot Desktop app from the release before) and nothing
 * starts them. A file without the line is an earlier release's, where both are in use. */
export function serverDoesScheduledWork(composeFile: string) {
  return composeFile
    .split("\n")
    .some(
      (line) =>
        (line.split("#")[0] ?? "").trimEnd() ===
        "x-openbot-scheduled-work: server",
    );
}
/** `docker compose config --format json`, with what the Compose file itself says (`composeFile`,
 * its text) about who does the scheduled work. */
function readConfiguration(
  text: string,
  composeFile: string,
): ComposeConfiguration {
  const value: ComposeConfiguration = JSON.parse(text);
  if (!value.name || !value.services?.postgres)
    throw new Error(
      "Unsupported Compose shape: a named project and a postgres service are required",
    );
  value.serverDoesScheduledWork = serverDoesScheduledWork(composeFile);
  return value;
}
/** The text of the installation's own docker-compose.yml, or nothing when there is none. */
function installedComposeFile(root: string) {
  const path = join(root, "docker-compose.yml");
  return existsSync(path) ? readFileSync(path, "utf8") : "";
}
/** Whether a Compose file runs `service` (`worker` or `migrate`) as a service of its own: it
 * defines it, and does not say its server does that work. */
function uses(configuration: ComposeConfiguration, service: string) {
  return (
    !configuration.serverDoesScheduledWork &&
    Boolean(configuration.services[service])
  );
}
/** OpenBot's own long-running services in a Compose file: `server`, and `worker` where the file
 * uses one. A release whose server does the scheduled work itself starts no `worker`; an earlier
 * release's file does, and an installation on that file is still run as it requires. */
function ownServices(configuration: ComposeConfiguration) {
  return uses(configuration, "worker") ? ["server", "worker"] : ["server"];
}
/** The shared computer and the supervisor: not the server's image's services, but made again with
 * it, where the installation runs them, so all three hold the same tokens and networks. A release
 * that changes either (this one moved the supervisor onto a network of its own and stopped falling
 * back to published tokens) would otherwise leave them on the old ones beside a new server. Their
 * volumes are kept; the supervisor replaces each per-Bot computer still holding an old token the
 * next time it is asked for it, keeping that computer's volumes too. */
const COMPANIONS = ["agent-computer", "supervisor"];
/** The fixed values docker-compose.yml once fell back to for these two tokens, printed in the
 * repository. Each per-Bot computer's token is derived from COMPUTER_TOKEN, so with these anybody
 * could work out every computer's. */
const PUBLISHED_TOKENS = new Set([
  "openbot-dev-computer-token",
  "openbot-dev-supervisor-token",
]);
/** The computer and supervisor tokens the server in `configuration` would be given that are
 * missing or published: COMPUTER_TOKEN always, SUPERVISOR_TOKEN where it calls a supervisor. */
export function unsetComputerTokens(
  configuration: Pick<ComposeConfiguration, "services">,
) {
  const environment = configuration.services.server?.environment ?? {};
  const needed = ["COMPUTER_TOKEN"];
  if (environment.COMPUTER_SUPERVISOR_URL?.trim())
    needed.push("SUPERVISOR_TOKEN");
  return needed.filter((name) => {
    if (!(name in environment)) return false;
    const value = environment[name]?.trim() ?? "";
    return !value || PUBLISHED_TOKENS.has(value);
  });
}
/** `ownServices`, with `migrate` where the file uses it. Otherwise the server applies its
 * migrations when it starts. */
function serverImageServices(configuration: ComposeConfiguration) {
  return [
    ...ownServices(configuration),
    ...(uses(configuration, "migrate") ? ["migrate"] : []),
  ];
}
/** Removes this project's containers for `migrate` and `worker` once its Compose file no longer
 * uses them. Nothing started under that file touches them, so a previous release's routine worker
 * would go on sweeping beside a server that now does that work. Found by
 * the labels Compose put on them, for this project and these two services only, and removed
 * without `-v`, so no other project and no volume is touched. */
async function removeRetiredContainers(
  configuration: ComposeConfiguration,
  root: string,
  run: CommandRunner,
) {
  for (const service of ["migrate", "worker"]) {
    if (uses(configuration, service)) continue;
    const ids = (
      await run(
        [
          "docker",
          "ps",
          "--all",
          "--quiet",
          "--filter",
          `label=com.docker.compose.project=${configuration.name}`,
          "--filter",
          `label=com.docker.compose.service=${service}`,
        ],
        { cwd: root },
      )
    )
      .trim()
      .split(/\s+/)
      .filter(Boolean);
    if (ids.length)
      await run(["docker", "rm", "--force", ...ids], { cwd: root });
  }
}
function volumeIdentity(configuration: ComposeConfiguration) {
  return JSON.stringify(
    Object.entries(configuration.volumes ?? {})
      .map(([key, value]) => [key, value.name, value.external])
      .sort(),
  );
}
function preservedState(
  before: ComposeConfiguration,
  after: ComposeConfiguration,
) {
  if (
    before.name !== after.name ||
    volumeIdentity(before) !== volumeIdentity(after)
  )
    return false;
  for (const [name, service] of Object.entries(before.services)) {
    for (const volume of service.volumes ?? []) {
      if (
        !after.services[name]?.volumes?.some(
          (candidate) =>
            candidate.type === volume.type &&
            candidate.source === volume.source &&
            candidate.target === volume.target,
        )
      )
        return false;
    }
    for (const key of [
      "COMPUTER_NAMESPACE",
      "TENANT_PACKAGE_DIR",
      "OPENBOT_MODEL_OAUTH_FILE",
      "OPENBOT_CHATGPT_SIGN_IN_FILE",
    ]) {
      const existing = service.environment?.[key];
      if (existing && existing !== after.services[name]?.environment?.[key])
        return false;
    }
  }
  return true;
}
/** The bundled backup command selects POSTGRES_DB/POSTGRES_USER over its local socket.
 * Refuse a URL that identifies another target before stopping any service. URI query options
 * may override host/user/dbname, so they require an explicit external backup integration. */
function requireBundledBackupTarget(
  configuration: ComposeConfiguration,
  database: string,
) {
  const target = new URL(database);
  if (target.hostname !== "postgres") return;
  const postgres = configuration.services.postgres?.environment;
  const user = postgres?.POSTGRES_USER || "postgres";
  const name = postgres?.POSTGRES_DB || user;
  if (
    target.search ||
    (target.port && target.port !== "5432") ||
    decodeURIComponent(target.username) !== user ||
    decodeURIComponent(target.pathname.slice(1)) !== name
  ) {
    throw new Error(
      "Bundled database backup cannot guarantee the resolved DATABASE_URL target: database/user/port must match the postgres service and URI query overrides are unsupported; configure a reviewed backup path before upgrading",
    );
  }
}
/** The password earlier releases' Compose files name. docker-compose.yml falls back to it when
 * POSTGRES_PASSWORD is unset. */
const SHARED_DATABASE_PASSWORD = "openbot";
/** The login that password belongs to: the one a bundled database is made with, a superuser. It is
 * there also when the server uses another. */
const SHARED_DATABASE_LOGIN = "openbot";
/** Said in place of the stored password by a database whose login may not read it. */
const UNREADABLE = "unreadable";
/** The login the server uses for the bundled database, as Compose resolved it, with the
 * POSTGRES_PASSWORD the database is `given`, or nothing when the server's database is somewhere
 * else. */
function bundledDatabase(configuration: ComposeConfiguration) {
  // `docker compose config` writes each `$` of a value as `$$`.
  const plain = (value = "") => value.replaceAll("$$", () => "$");
  const address = plain(
    configuration.services.server?.environment?.DATABASE_URL,
  );
  if (!address) return;
  const given = plain(
    configuration.services.postgres?.environment?.POSTGRES_PASSWORD,
  );
  let url: URL | undefined;
  let password = "";
  try {
    url = new URL(address);
    password = decodeURIComponent(url.password);
  } catch {
    // Told below, without the address: it holds the password.
  }
  // Only an address made from POSTGRES_PASSWORD for the bundled database is held to this. Any other
  // that does not parse is somebody's own, such as one that names several hosts.
  const login = address.indexOf(`:${given}@`);
  if (
    login >= 0 &&
    /^postgres(:\d+)?([/?#]|$)/.test(address.slice(login + given.length + 2)) &&
    (!url || password !== given)
  )
    throw new Error(
      "The server's DATABASE_URL cannot be read. If you set POSTGRES_PASSWORD yourself, use only letters, digits and - . _ ~ in it: it becomes part of that address",
    );
  if (url?.hostname !== "postgres") return;
  return {
    user: decodeURIComponent(url.username),
    name: decodeURIComponent(url.pathname.slice(1)),
    password,
    given,
  };
}
/** A database address without its password, for telling whether two name the same database. */
function databaseIdentity(address: string | undefined) {
  if (!address) return address;
  try {
    const url = new URL(address);
    if (url.hostname !== "postgres") return address;
    url.password = "";
    return url.href;
  } catch {
    return address;
  }
}
/** What PostgreSQL stores for a password (RFC 5802, `SCRAM-SHA-256$<iterations>:<salt>$...`). Made
 * here, as psql's own `\password` does, so the database is never sent the password and cannot write
 * it in its log. */
function scramVerifier(
  password: string,
  salt = randomBytes(16),
  iterations = 4096,
) {
  const salted = pbkdf2Sync(
    password.normalize("NFKC"),
    salt,
    iterations,
    32,
    "sha256",
  );
  const key = (name: string) =>
    createHmac("sha256", salted).update(name).digest();
  const stored = createHash("sha256")
    .update(key("Client Key"))
    .digest("base64");
  return `SCRAM-SHA-256$${iterations}:${salt.toString("base64")}$${stored}:${key("Server Key").toString("base64")}`;
}
/** Whether `password` is the one behind what the database stores for `user`. */
function opens(stored: string, password: string, user: string) {
  const scram = /^SCRAM-SHA-256\$(\d+):([^$]+)\$/.exec(stored);
  if (scram)
    return (
      scramVerifier(
        password,
        Buffer.from(scram[2] ?? "", "base64"),
        Number(scram[1]),
      ) === stored
    );
  return (
    stored ===
    `md5${createHash("md5")
      .update(password + user)
      .digest("hex")}`
  );
}
export interface DatabasePasswordOptions {
  root: string;
  project?: string;
  env?: NodeJS.ProcessEnv;
  run?: CommandRunner;
  /** How long the database may take to answer. */
  timeoutSeconds?: number;
}
async function resolvedConfiguration({
  root,
  project,
  env = process.env,
  run = runCommand,
}: DatabasePasswordOptions) {
  return readConfiguration(
    await run(
      compose(
        ["--profile", "openbot", "config", "--format", "json"],
        root,
        project,
      ),
      { cwd: root, env },
    ),
    installedComposeFile(root),
  );
}
/** Refuses a database password the server could not use, before a database is made with it. */
export async function checkDatabasePassword(options: DatabasePasswordOptions) {
  bundledDatabase(await resolvedConfiguration(options));
}
/** Puts `value` for `name` in `.env`, for its owner alone. The whole file is replaced at once, and is on
 * the disk before this returns. */
function writeSetting(root: string, name: string, value: string) {
  const link = join(root, ".env");
  const path = existsSync(link) ? realpathSync(link) : link;
  const lines = existsSync(path)
    ? readFileSync(path, "utf8")
        .split("\n")
        .filter((line) => !line.startsWith(`${name}=`))
    : [];
  while (lines.at(-1) === "") lines.pop();
  const temporary = `${path}.${randomUUID()}.tmp`;
  const descriptor = openSync(temporary, "wx", 0o600);
  try {
    writeFileSync(descriptor, `${[...lines, `${name}=${value}`].join("\n")}\n`);
    fsyncSync(descriptor);
  } finally {
    closeSync(descriptor);
  }
  renameSync(temporary, path);
}
/** Gives an installation still on the shared password one of its own in `.env`, and in `env` for the
 * commands that follow. Only `.env` changes here; `applyDatabasePassword` changes the database. An
 * installation whose Compose files do not take the password from there keeps what it has. */
async function mintDatabasePassword(
  options: DatabasePasswordOptions & { env: NodeJS.ProcessEnv },
) {
  const current = bundledDatabase(await resolvedConfiguration(options));
  // The server's own login first. With a password of its own there, the database may still be given
  // the shared one for the login it was made with.
  const which =
    current?.password === SHARED_DATABASE_PASSWORD ? "password" : "given";
  if (current?.[which] !== SHARED_DATABASE_PASSWORD) return;
  const minted = randomBytes(32).toString("hex");
  const env = { ...options.env, POSTGRES_PASSWORD: minted };
  const next = bundledDatabase(
    await resolvedConfiguration({ ...options, env }),
  );
  if (next?.[which] !== minted) return;
  writeSetting(options.root, "POSTGRES_PASSWORD", minted);
  options.env.POSTGRES_PASSWORD = minted;
}
/** Makes the bundled database's password the one the server is given.
 *
 * POSTGRES_PASSWORD counts only when the database's volume is first made, so an installation from
 * before keeps the shared password until this changes it. THE ORDER: the new password is in `.env`,
 * on the disk, before the database changes. Stopped between the two, `.env` has the new one and the
 * database the shared one, which is exactly what this looks for, so the next start finishes it. The
 * other way round, a stop would leave a database nobody has the password of.
 *
 * Only the shared password is ever replaced. A database that has neither it nor the server's was
 * given its password by somebody, and is left as it is. Everything goes to the database on standard
 * input.
 *
 * Only a superuser may read what the database stores. For any other login this logs in with each
 * password instead, and where neither works it answers "unknown" and changes nothing: the server
 * says itself whether it gets in.
 *
 * The login the database was made with is given POSTGRES_PASSWORD too when the server uses another
 * one. Whichever it uses, this ends by asking the database: "open" says that login still gets in with
 * the shared password. */
export async function applyDatabasePassword(
  options: DatabasePasswordOptions,
): Promise<"changed" | "unchanged" | "unknown" | "open"> {
  const { root, project, env = process.env, run = runCommand } = options;
  const configuration = await resolvedConfiguration(options);
  const database = bundledDatabase(configuration);
  if (!database) return "unchanged";
  const psql = (sql: string, user = database.user) =>
    run(
      compose(
        [
          "exec",
          "-T",
          "postgres",
          "psql",
          "-XqAt",
          "--set=ON_ERROR_STOP=1",
          "-U",
          user,
          "-d",
          database.name,
        ],
        root,
        project,
      ),
      { cwd: root, env, stdin: sql },
    );
  /** What the database stores as the password of `user`, asked as that login. */
  const storedFor = async (user: string) =>
    (
      await psql(
        `select has_table_privilege('pg_authid', 'select') as readable \\gset
\\if :readable
select rolpassword from pg_authid where rolname = current_user;
\\else
\\echo ${UNREADABLE}
\\endif
`,
        user,
      )
    ).trim();
  const deadline = Date.now() + (options.timeoutSeconds ?? 60) * 1000;
  let stored = "";
  for (;;)
    try {
      stored = await storedFor(database.user);
      break;
    } catch (error) {
      if (Date.now() >= deadline) throw error;
      // exact-wait: polls this machine's own Postgres container.
      await Bun.sleep(1_000);
    }
  // From the container's own network address, where PostgreSQL asks for the password. 2 is psql's
  // exit code for a connection it did not get.
  const logsIn = async (password: string, user = database.user) =>
    (
      await run(
        compose(
          [
            "exec",
            "-T",
            "postgres",
            "sh",
            "-c",
            'IFS= read -r PGPASSWORD; export PGPASSWORD; exec psql -XqAtw -h "$(hostname)" -U "$1" -d "$2" -c "select 1"',
            "sh",
            user,
            database.name,
          ],
          root,
          project,
        ),
        { cwd: root, env, stdin: `${password}\n`, acceptExitCodes: [0, 2] },
      )
    ).trim() === "1";
  const has = async (password: string) =>
    stored === UNREADABLE
      ? logsIn(password)
      : opens(stored, password, database.user);
  const give = async (user: string, password: string, as = user) => {
    const settings = join(root, ".env");
    if (existsSync(settings)) {
      const descriptor = openSync(settings, "r+");
      try {
        fsyncSync(descriptor);
      } finally {
        closeSync(descriptor);
      }
    }
    await psql(
      `alter role "${user.replaceAll('"', '""')}" password '${scramVerifier(password)}';\n`,
      as,
    );
  };
  let result: "changed" | "unchanged" | "open" = "unchanged";
  if (!(await has(database.password))) {
    const shared = await has(SHARED_DATABASE_PASSWORD);
    if (!shared && stored === UNREADABLE) return "unknown";
    if (!shared)
      throw new Error(
        'The database has another password than the one in POSTGRES_PASSWORD, so it was left as it is. See "The database\'s password" in docs/configuration.md',
      );
    await give(database.user, database.password);
    result = "changed";
  }
  // Both ways, because each misses a case: what is stored says nothing of a database that asks for no
  // password, and a login can be refused for another reason than its password. That login may be
  // gone, or have no right to log in: asking as it then fails, and so does logging in.
  const isOpen = async () => {
    const kept = await storedFor(SHARED_DATABASE_LOGIN).catch(() => UNREADABLE);
    return (
      opens(kept, SHARED_DATABASE_PASSWORD, SHARED_DATABASE_LOGIN) ||
      (await logsIn(SHARED_DATABASE_PASSWORD, SHARED_DATABASE_LOGIN))
    );
  };
  if (await isOpen()) {
    const { given } = database;
    if (
      database.user !== SHARED_DATABASE_LOGIN &&
      given &&
      given !== SHARED_DATABASE_PASSWORD
    )
      // A login may always change its own password. The server's is asked where that one can't
      // connect inside the container. Whether either worked is asked below.
      try {
        await give(SHARED_DATABASE_LOGIN, given);
        result = "changed";
      } catch {
        await give(SHARED_DATABASE_LOGIN, given, database.user).then(
          () => {
            result = "changed";
          },
          () => {},
        );
      }
    if (await isOpen()) result = "open";
  }
  // A DATABASE_URL for a server run outside Compose, where the installation publishes the database's
  // port and the address names it with the shared password.
  const address = environment(root, {}).DATABASE_URL;
  if (address) {
    const url = URL.canParse(address) ? new URL(address) : undefined;
    const password =
      url?.username === database.user
        ? database.password
        : url?.username === SHARED_DATABASE_LOGIN
          ? database.given
          : "";
    if (
      url &&
      password &&
      password !== SHARED_DATABASE_PASSWORD &&
      ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname) &&
      url.pathname === `/${database.name}` &&
      url.password === SHARED_DATABASE_PASSWORD &&
      configuration.services.postgres?.ports?.some(
        ({ published, target }) =>
          target === 5432 && published === (url.port || "5432"),
      )
    ) {
      url.password = encodeURIComponent(password);
      writeSetting(root, "DATABASE_URL", url.href);
    }
  }
  return result;
}
interface ServerContainer {
  Config: { Image: string; Env: string[] | null };
  HostConfig: {
    PortBindings: Record<string, { HostPort: string }[] | null> | null;
  };
}
/** Whether Compose, given this configuration, makes the server's container again with nothing changed but
 * the database's password: the same image, settings and published ports. */
function remakes(
  container: ServerContainer,
  configuration: ComposeConfiguration,
) {
  const server = configuration.services.server;
  const has = new Set(container.Config.Env ?? []);
  const published = Object.entries(container.HostConfig.PortBindings ?? {})
    .flatMap(([port, hosts]) =>
      (hosts ?? []).map(({ HostPort }) => `${HostPort}:${port.split("/")[0]}`),
    )
    .filter((port) => !port.startsWith(":") && !port.startsWith("0:"));
  const wanted = (server?.ports ?? [])
    .filter(({ published }) => published && published !== "0")
    .map(({ published, target }) => `${published}:${target}`);
  return (
    server?.image === container.Config.Image &&
    Object.entries(server.environment ?? {}).every(
      ([name, value]) =>
        value === null ||
        name === "DATABASE_URL" ||
        name === "POSTGRES_PASSWORD" ||
        has.has(`${name}=${value.replaceAll("$$", () => "$")}`),
    ) &&
    [...new Set(published)].sort().join() === [...new Set(wanted)].sort().join()
  );
}
/** `update.ts local database-password`: gives an installation that nothing gave a password of its own
 * one, for a server an update from an earlier release started and for a stack started with plain
 * `docker compose up`. The steps are the ones a start takes, in the same order, so a run cut off
 * anywhere is finished by the next.
 *
 * A running server is made again with the new password, or it could not open another connection. So
 * nothing changes unless this can make the same server again. Returns what to tell the person. */
export async function ownDatabasePassword({
  root,
  env: inherited = process.env,
  run = runCommand,
}: DatabasePasswordOptions): Promise<string> {
  assertLocalStartAllowed(root);
  const env = { ...inherited };
  // `.env` is where the password is kept and where the next start reads it.
  if (
    !env.POSTGRES_PASSWORD ||
    env.POSTGRES_PASSWORD === SHARED_DATABASE_PASSWORD ||
    environment(root, {}).POSTGRES_PASSWORD
  )
    delete env.POSTGRES_PASSWORD;
  const configuration = await resolvedConfiguration({ root, env, run });
  if (!bundledDatabase(configuration))
    return "This installation's server uses a database of your own, so nothing was changed.";
  const project = configuration.name;
  const id = (
    await run(
      compose(
        ["--profile", "openbot", "ps", "--quiet", "server"],
        root,
        project,
      ),
      { cwd: root, env },
    )
  ).trim();
  let serverEnv = env;
  let container: ServerContainer | undefined;
  if (id) {
    container = JSON.parse(
      await run(["docker", "inspect", "--format", "{{json .}}", id], {
        cwd: root,
      }),
    );
    // Started by hand, or by an update to the accepted release's own images.
    const starts = [env];
    // Or by hand with `--env-file backend-images.env --env-file .env`, as docs/development.md says:
    // the environment wins over .env, and .env over that file.
    const tag = environment(root, env).OPENBOT_BACKEND_TAG ?? backendTag(root);
    if (tag) starts.push({ ...env, OPENBOT_BACKEND_TAG: tag });
    if (existsSync(join(root, ACCEPTED))) {
      const accepted = candidateEnvironment(
        "image",
        parseReleaseManifest(
          JSON.parse(readFileSync(join(root, ACCEPTED), "utf8")),
        ),
        environment(root, env),
      );
      delete accepted.POSTGRES_PASSWORD;
      starts.push(accepted);
    }
    let found: NodeJS.ProcessEnv | undefined;
    for (const start of starts)
      if (
        !found &&
        container &&
        remakes(
          container,
          await resolvedConfiguration({ root, env: start, run }),
        )
      )
        found = start;
    if (!found)
      throw new Error(
        "Nothing was changed: the running server was started with other settings than this command sees, so it could not be started again the same way. If scripts/start.sh starts your OpenBot, run that instead: it changes the password itself. Otherwise set the variables you start OpenBot with and run this again",
      );
    serverEnv = found;
  }
  await mintDatabasePassword({ root, env: { ...env }, run });
  const own = await resolvedConfiguration({ root, env, run });
  if (bundledDatabase(own)?.password === SHARED_DATABASE_PASSWORD)
    throw new Error(
      "Nothing was changed: your Compose files name the database's password themselves. Have them take it from POSTGRES_PASSWORD, as docker-compose.yml does, then give this command again",
    );
  await startDatabase(root, project, env, run);
  const result = await applyDatabasePassword({ root, env, run });
  if (result === "unknown")
    throw new Error(
      "The database's password could not be checked, so it was left as it is. See \"The database's password\" in docs/configuration.md",
    );
  const address = (
    await resolvedConfiguration({ root, env: serverEnv, run })
  ).services.server?.environment?.DATABASE_URL?.replaceAll("$$", () => "$");
  const restart =
    container && !container.Config.Env?.includes(`DATABASE_URL=${address}`);
  if (restart)
    await run(
      compose(
        [
          "--profile",
          "openbot",
          "up",
          "-d",
          "--no-build",
          "--no-deps",
          "server",
        ],
        root,
        project,
      ),
      { cwd: root, env: serverEnv },
    );
  if (result === "open")
    throw new Error(
      `The database is still open: the login ${SHARED_DATABASE_LOGIN} still opens the database with the password ${SHARED_DATABASE_PASSWORD}, which every earlier release shared.${restart ? " The server was started again with the password in .env." : ""} Give that login another password, and if your settings let anybody in without one (POSTGRES_HOST_AUTH_METHOD=trust, or a pg_hba.conf of your own), change them. Then run this again. See "The database's password" in docs/configuration.md`,
    );
  // Still set here only when `.env` has none: the next start would not find it.
  const kept = env.POSTGRES_PASSWORD
    ? " It is the POSTGRES_PASSWORD this command was given, which is not in .env: put it there, or set it at every start."
    : "";
  const done =
    result === "changed"
      ? `The database now has a password of its own${kept ? `.${kept}` : ", kept in .env as POSTGRES_PASSWORD."}`
      : `The database already has a password of its own.${kept}`;
  if (!container && address) {
    // `start` and `restart` would run the stopped container as it was made.
    const stopped = (
      await run(
        compose(
          ["--profile", "openbot", "ps", "--all", "--quiet", "server"],
          root,
          project,
        ),
        { cwd: root, env },
      )
    ).trim();
    const made: ServerContainer | undefined = stopped
      ? JSON.parse(
          await run(["docker", "inspect", "--format", "{{json .}}", stopped], {
            cwd: root,
          }),
        )
      : undefined;
    if (made && !made.Config.Env?.includes(`DATABASE_URL=${address}`))
      // not a download: a sentence for the person, who runs it.
      return `${done} The server is stopped, and its container still has the earlier password. Start it with "docker compose up -d server", and the settings you start OpenBot with, so that it is made again.`;
  }
  return restart ? `${done} The server was started again with it.` : done;
}
/** Whether the backup is taken inside the bundled postgres container rather than by host tools.
 * Image topology: when its server is pointed at that service. Host topology: when `.env` still names
 * the bundled database at this machine's POSTGRES_PORT, as `.env.example` does, and the installed
 * Compose file publishes no port for it, so nothing on the host could reach it there. */
function backsUpInContainer(
  topology: LocalUpdateOptions["topology"],
  configuration: ComposeConfiguration,
  env: NodeJS.ProcessEnv,
) {
  if (topology === "image")
    return (
      new URL(configuration.services.server?.environment?.DATABASE_URL ?? "")
        .hostname === "postgres"
    );
  const postgres = configuration.services.postgres;
  if (!env.DATABASE_URL || postgres?.ports?.length) return false;
  const target = new URL(env.DATABASE_URL);
  return (
    ["localhost", "127.0.0.1", "[::1]"].includes(target.hostname) &&
    (target.port || "5432") === (env.POSTGRES_PORT || "5432") &&
    decodeURIComponent(target.username) ===
      postgres?.environment?.POSTGRES_USER &&
    decodeURIComponent(target.pathname.slice(1)) ===
      postgres?.environment?.POSTGRES_DB &&
    !target.search
  );
}
/** Whether the running database container was made from another definition than the Compose file in
 * place gives it now. Compose's own comparison: the hash it labels a container with, against the
 * file's. It is asked of the container, not of the previous file, so a container an earlier update
 * left as it was is found too. */
async function databaseIsOutdated(
  root: string,
  project: string,
  env: NodeJS.ProcessEnv,
  run: CommandRunner,
) {
  const id = (
    await run(compose(["ps", "--quiet", "postgres"], root, project), {
      cwd: root,
      env,
    })
  ).trim();
  // This installation keeps its database elsewhere.
  if (!id) return false;
  const made = (
    await run(
      [
        "docker",
        "inspect",
        "--format",
        '{{index .Config.Labels "com.docker.compose.config-hash"}}',
        id,
      ],
      { cwd: root },
    )
  ).trim();
  const wanted = (
    await run(compose(["config", "--hash", "postgres"], root, project), {
      cwd: root,
      env,
    })
  )
    .trim()
    .split(/\s+/)
    .at(-1);
  return made !== wanted;
}
/** Makes the database container again from the Compose file in place, on its own volume, and waits
 * until it answers. */
function startDatabase(
  root: string,
  project: string,
  env: NodeJS.ProcessEnv,
  run: CommandRunner,
) {
  return run(
    compose(
      [
        "up",
        "-d",
        "--no-build",
        "--no-deps",
        "--timeout",
        "30",
        "--wait",
        "postgres",
      ],
      root,
      project,
    ),
    { cwd: root, env },
  );
}
async function fileSha256(path: string) {
  const digest = createHash("sha256");
  for await (const chunk of createReadStream(path)) digest.update(chunk);
  return digest.digest("hex");
}
/** Runs `use` with the Compose arguments that select the candidate's own docker-compose.yml under
 * the original project directory, name and override, before that source is checked out. */
async function withCandidateCompose<T>(
  root: string,
  commit: string,
  project: string,
  run: CommandRunner,
  env: NodeJS.ProcessEnv,
  use: (compose: string[]) => Promise<T>,
) {
  if (env.COMPOSE_FILE || env.COMPOSE_ENV_FILES)
    throw new Error(
      "Custom COMPOSE_FILE/COMPOSE_ENV_FILES needs a reviewed integration; this updater preserves the standard Compose file and overrides",
    );
  const directory = mkdtempSync(join(tmpdir(), "openbot-compose-preflight-"));
  try {
    const source = await run(["git", "show", `${commit}:docker-compose.yml`], {
      cwd: root,
    });
    const file = join(directory, "docker-compose.yml");
    writeFileSync(file, source, { mode: 0o600 });
    const files = ["--file", file];
    const overrides = [
      "docker-compose.override.yml",
      "docker-compose.override.yaml",
    ].filter((path) => existsSync(join(root, path)));
    if (overrides.length > 1)
      throw new Error(
        "Ambiguous Compose override files require explicit integration",
      );
    for (const path of overrides) files.push("--file", join(root, path));
    return await use([
      "docker",
      "compose",
      "--project-directory",
      root,
      "--project-name",
      project,
      ...(existsSync(join(root, ".env"))
        ? ["--env-file", join(root, ".env")]
        : []),
      ...files,
    ]);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}
function candidateConfiguration(
  root: string,
  commit: string,
  project: string,
  env: NodeJS.ProcessEnv,
  run: CommandRunner,
) {
  return withCandidateCompose(root, commit, project, run, env, async (args) =>
    readConfiguration(
      await run([...args, "config", "--format", "json"], { cwd: root, env }),
      await run(["git", "show", `${commit}:docker-compose.yml`], { cwd: root }),
    ),
  );
}
/** Pulls what the candidate's server image runs as (`services`: its server, and its worker and
 * migrate services where it defines them), then proves each pinned reference is in this engine. Compose reports a failed pull of a service that also has a `build`
 * section as a warning and still exits 0, so the exit status alone proves nothing. */
async function pullCandidateImages(
  root: string,
  commit: string,
  project: string,
  env: NodeJS.ProcessEnv,
  run: CommandRunner,
  services: string[],
  references: string[],
) {
  try {
    await withCandidateCompose(root, commit, project, run, env, (args) =>
      run([...args, "pull", ...services], {
        cwd: root,
        env,
      }),
    );
  } catch (error) {
    throw new Error(
      `Pulling the candidate's pinned images failed (${error instanceof Error ? error.message : String(error)}); nothing was stopped`,
    );
  }
  for (const reference of new Set(references)) {
    try {
      await run(
        ["docker", "image", "inspect", "--format", "{{.Id}}", reference],
        {
          cwd: root,
        },
      );
    } catch {
      throw new Error(
        `Pinned candidate image ${reference} is not in this Docker engine after pulling; nothing was stopped`,
      );
    }
  }
}
async function hostStopped(
  root: string,
  env: NodeJS.ProcessEnv,
  run: CommandRunner,
) {
  if (process.platform === "win32")
    throw new Error(
      "Host update ownership checks currently require macOS or Linux; use a reviewed source integration on Windows",
    );
  for (const port of [env.APP_PORT ?? "3010", env.SERVER_PORT ?? "3001"]) {
    if (!/^\d{1,5}$/.test(port))
      throw new Error("Invalid configured host port");
    if (
      (
        await run(["lsof", "-nP", `-iTCP:${port}`, "-sTCP:LISTEN", "-t"], {
          cwd: root,
          acceptExitCodes: [0, 1],
        })
      ).trim()
    )
      throw new Error(
        "Stop this installation's app and API server before applying a host update; no port owner was stopped",
      );
  }
  const workers = (
    await run(["pgrep", "-f", "bun worker/src/index.ts"], {
      cwd: root,
      acceptExitCodes: [0, 1],
    })
  )
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  for (const pid of workers) {
    if (!/^\d+$/.test(pid))
      throw new Error("Could not establish host worker ownership");
    const cwd = await run(["lsof", "-a", "-p", pid, "-d", "cwd", "-Fn"], {
      cwd: root,
    });
    if (cwd.split("\n").includes(`n${root}`))
      throw new Error(
        "Stop this installation's routine worker before applying a host update; no process was stopped",
      );
    const directories = cwd.split("\n").filter((line) => line.startsWith("n"));
    if (directories.length !== 1 || !directories[0]?.startsWith("n/"))
      throw new Error("Could not establish host worker ownership");
    // start.sh scopes worker discovery to this checkout too; a known other installation is safe.
  }
}

export function assertLocalStartAllowed(root: string, operation?: string) {
  if (!existsSync(join(root, JOURNAL))) return;
  const journal: { phase?: string; operation?: string } = JSON.parse(
    readFileSync(join(root, JOURNAL), "utf8"),
  );
  if (journal.phase === "accepted") return;
  if (
    operation &&
    operation === journal.operation &&
    journal.phase === "starting"
  )
    return;
  throw new Error(
    "Startup is blocked until update recovery is resolved. Inspect .openbot-update-journal.json and its matching backup; starting source against an ambiguous schema is unsafe.",
  );
}

async function ownedHostProcesses(
  root: string,
  env: NodeJS.ProcessEnv,
  run: CommandRunner,
) {
  const pids = new Set<string>();
  for (const port of [env.APP_PORT ?? "3010", env.SERVER_PORT ?? "3001"]) {
    const listeners = await run(
      ["lsof", "-nP", `-iTCP:${port}`, "-sTCP:LISTEN", "-t"],
      { cwd: root, acceptExitCodes: [0, 1] },
    );
    for (const pid of listeners.trim().split(/\s+/).filter(Boolean))
      pids.add(pid);
  }
  const workers = await run(["pgrep", "-f", "bun worker/src/index.ts"], {
    cwd: root,
    acceptExitCodes: [0, 1],
  });
  for (const pid of workers.trim().split(/\s+/).filter(Boolean)) pids.add(pid);
  const owned: string[] = [];
  for (const pid of pids) {
    if (!/^\d+$/.test(pid))
      throw new Error(
        "Could not establish process ownership during failed update cleanup",
      );
    const cwd = await run(["lsof", "-a", "-p", pid, "-d", "cwd", "-Fn"], {
      cwd: root,
      acceptExitCodes: [0, 1],
    });
    if (
      cwd
        .split("\n")
        .some((line) =>
          [root, join(root, "server"), join(root, "app")].some(
            (path) => line === `n${path}`,
          ),
        )
    )
      owned.push(pid);
  }
  return owned;
}
async function stopOwnedHost(
  root: string,
  env: NodeJS.ProcessEnv,
  run: CommandRunner,
) {
  const owned = await ownedHostProcesses(root, env, run);
  if (owned.length) await run(["kill", "-TERM", ...owned], { cwd: root });
}

async function inspect(
  options: LocalUpdateOptions,
  lockHeld: boolean,
): Promise<LocalUpdatePlan> {
  const root = realpathSync(options.root);
  const run = options.run ?? runCommand;
  const candidate = parseReleaseManifest(options.candidate);
  const current = parseReleaseManifest(
    JSON.parse(readFileSync(join(root, ACCEPTED), "utf8")),
  );
  const env = environment(root);
  const plan: LocalUpdatePlan = {
    ...planUpgrade(
      {
        manifest: current,
        sourceKind: "stock",
        launcherApi: 1,
        configSchema: current.compatibility.configSchema,
        extensionApi: current.compatibility.extensionApi,
        intelligenceCapabilities:
          options.intelligenceCapabilities ??
          current.compatibility.intelligenceCapabilities,
      },
      candidate,
      options.policy,
    ),
    root,
    topology: options.topology,
    currentCommit: current.source.commit,
    targetCommit: candidate.source.commit,
    composeProject: "",
    candidateImages: {},
    candidateServices: ["server"],
    protectedPaths: protectedPaths(root, env, options.customerPaths ?? []),
  };
  try {
    if (!lockHeld && existsSync(join(root, LOCK)))
      throw new Error(
        "An update lock exists; inspect the interrupted operation before removing it",
      );
    if (existsSync(join(root, JOURNAL))) {
      const previous: { phase?: string } = JSON.parse(
        readFileSync(join(root, JOURNAL), "utf8"),
      );
      if (previous.phase !== "accepted" && previous.phase !== "failed")
        throw new Error(
          "An interrupted update requires recovery; inspect .openbot-update-journal.json before retrying",
        );
    }
    if (options.topology !== "host" && options.topology !== "image")
      throw new Error("Unknown topology; explicitly choose host or image");
    if (
      !Number.isInteger(options.timeoutSeconds ?? 120) ||
      (options.timeoutSeconds ?? 120) < 1 ||
      (options.timeoutSeconds ?? 120) > 3600
    )
      throw new Error("Timeout must be an integer between 1 and 3600 seconds");
    const toplevel = (
      await run(["git", "rev-parse", "--show-toplevel"], { cwd: root })
    ).trim();
    if (realpathSync(toplevel) !== root)
      throw new Error(
        "Unknown source layout: installation must be the Git checkout root",
      );
    const head = (
      await run(["git", "rev-parse", "HEAD"], { cwd: root })
    ).trim();
    if (head !== current.source.commit)
      throw new Error(
        "Checkout differs from accepted distribution baseline; run scripts/integrate-upstream.ts in an isolated candidate before applying",
      );
    if (
      (
        await run(["git", "status", "--porcelain", "--untracked-files=no"], {
          cwd: root,
        })
      ).trim()
    )
      throw new Error(
        "Locally modified tracked source requires isolated upstream integration before applying",
      );
    await run(
      ["git", "merge-base", "--is-ancestor", head, candidate.source.commit],
      { cwd: root },
    );
    const changed = (
      await run(
        ["git", "diff", "--name-only", "-z", head, candidate.source.commit],
        { cwd: root },
      )
    )
      .split("\0")
      .filter(Boolean);
    const collisions = changed.filter((path) =>
      plan.protectedPaths.some((protectedPath) => covers(path, protectedPath)),
    );
    if (collisions.length)
      throw new Error(
        `Candidate changes customer-owned paths: ${collisions.join(", ")}; integrate these changes explicitly`,
      );
    if (!candidate.artifacts.images.server)
      throw new Error("Release has no digest-pinned server image");
    const before = readConfiguration(
      await run(compose(["config", "--format", "json"], root), {
        cwd: root,
        env,
      }),
      installedComposeFile(root),
    );
    const after = await candidateConfiguration(
      root,
      candidate.source.commit,
      before.name,
      candidateEnvironment(options.topology, candidate, env),
      run,
    );
    if (!preservedState(before, after))
      throw new Error(
        "Candidate would change Compose project or volume identities",
      );
    // Each file is held to the services it defines itself: an earlier release's has a worker and a
    // migrate service beside the server, and a release whose server does that work has neither.
    if (
      options.topology === "image" &&
      serverImageServices(after).some(
        (service) =>
          after.services[service]?.image !==
          candidate.artifacts.images.server.reference,
      )
    )
      throw new Error(
        "Compose overrides do not resolve the server's services to the accepted candidate image",
      );
    if (options.topology === "image") {
      const database = before.services.server?.environment?.DATABASE_URL;
      const sameDatabase = (configuration: ComposeConfiguration) =>
        serverImageServices(configuration).every(
          (service) =>
            databaseIdentity(
              configuration.services[service]?.environment?.DATABASE_URL,
            ) === databaseIdentity(database),
        );
      if (!database || !sameDatabase(before) || !sameDatabase(after))
        throw new Error(
          "Candidate must preserve the same database identity for the server's services",
        );
      requireBundledBackupTarget(before, database);
      requireBundledBackupTarget(after, database);
      if (new URL(database).hostname !== "postgres")
        libpqEnvironment(database, env);
      // Before anything stops: this release's Compose file has no fallback for either token, and the
      // updater writes no new keys into .env.
      const unset = unsetComputerTokens(after);
      if (unset.length)
        throw new Error(
          `Set ${unset.join(" and ")} in .env to a long random value of its own (openssl rand -hex 32 makes one), then plan the update again. This release no longer falls back to the fixed ${unset.length === 1 ? "value" : "values"} earlier releases published, and the update makes the computer and the supervisor again with the new ${unset.length === 1 ? "one" : "ones"}. Nothing was stopped.`,
        );
    } else libpqEnvironment(env.DATABASE_URL, env);
    plan.composeProject = before.name;
    for (const [name, service] of Object.entries(after.services))
      if (service.image) plan.candidateImages[name] = service.image;
    plan.candidateServices = serverImageServices(after);
    if (options.topology === "host") await hostStopped(root, env, run);
    else if ((await ownedHostProcesses(root, env, run)).length)
      throw new Error(
        "Host processes belonging to this installation are still running; stop them before choosing image topology",
      );
  } catch (error) {
    plan.reasons.push(error instanceof Error ? error.message : String(error));
  }
  plan.allowed = plan.reasons.length === 0;
  return plan;
}
export function planLocalUpdate(options: LocalUpdateOptions) {
  return inspect(options, false);
}

async function waitForReadiness(
  options: LocalUpdateOptions,
  env: NodeJS.ProcessEnv,
  candidateEnv: NodeJS.ProcessEnv,
  root: string,
  project: string,
) {
  const run = options.run ?? runCommand;
  const probe =
    options.probe ??
    (async (url: string): Promise<ProbeResponse | undefined> => {
      try {
        // not a download: this machine's server, polled for readiness by the loop below.
        const response = await fetch(url, {
          signal: AbortSignal.timeout(3_000),
        });
        if (!response.ok) return;
        return await response.json();
      } catch {
        return;
      }
    });
  const deadline = Date.now() + (options.timeoutSeconds ?? 120) * 1000;
  while (Date.now() < deadline) {
    const base = `http://127.0.0.1:${env.SERVER_PORT ?? "3001"}`;
    const health = await probe(`${base}/health`);
    const release =
      options.topology === "host"
        ? await probe(`${base}/release`)
        : await releaseFromContainer(root, project, candidateEnv, run);
    const expected = options.candidate;
    if (
      health?.status === "ok" &&
      release?.version === expected.version &&
      release.commit === expected.source.commit &&
      release.distributionId === expected.distribution.id &&
      release.repository === expected.distribution.repository &&
      release.channel === expected.distribution.channel
    )
      return;
    await Bun.sleep(500);
  }
  throw new Error(
    "Candidate did not become ready within the configured deadline",
  );
}

async function releaseFromContainer(
  root: string,
  project: string,
  env: NodeJS.ProcessEnv,
  run: CommandRunner,
): Promise<ProbeResponse | undefined> {
  try {
    return JSON.parse(
      await run(
        compose(
          ["exec", "-T", "server", ...RELEASE_FROM_INSIDE],
          root,
          project,
        ),
        { cwd: root, env, timeoutMs: 15_000 },
      ),
    );
  } catch {
    return;
  }
}

/** Caller authenticates candidate metadata. Apply supports a clean, known Git baseline only. */
export async function applyLocalUpdate(
  options: LocalUpdateOptions,
): Promise<UpdateJournal> {
  if (!options.acknowledgeInterruption)
    throw new Error(
      "Explicitly acknowledge interruption of active work before applying an update",
    );
  const initial = await inspect(options, false);
  if (!initial.allowed) throw new Error(initial.reasons.join("; "));
  const root = initial.root;
  mkdirSync(join(root, LOCK), { mode: 0o700 });
  const run = options.run ?? runCommand;
  const env = environment(root);
  const candidateEnv = candidateEnvironment(
    options.topology,
    options.candidate,
    env,
  );
  const operation = randomUUID();
  candidateEnv.OPENBOT_UPDATE_OPERATION = operation;
  const backupDirectory = resolve(options.backupDirectory, operation);
  let installed = false;
  // OpenBot's own services in the candidate's Compose file, known once that file is in place.
  let activatedServices = ["server"];
  const journal: UpdateJournal = {
    operation,
    phase: "staging",
    fromVersion: initial.fromVersion,
    toVersion: initial.toVersion,
    previousCommit: initial.currentCommit,
    targetCommit: initial.targetCommit,
    topology: options.topology,
    composeProject: initial.composeProject,
    databaseMayHaveChanged: false,
    backupDirectory,
    recovery:
      "Before migration, restore the saved source commit and restart. After migration begins, keep writes stopped and inspect the database backup before recovery. An earlier release may need the database's earlier password: see \"The database's password\" in docs/configuration.md.",
  };
  const phase = (value: UpdateJournal["phase"]) => {
    journal.phase = value;
    atomicJson(join(root, JOURNAL), journal);
  };
  try {
    const verified = await inspect(options, true);
    if (!verified.allowed) throw new Error(verified.reasons.join("; "));
    const originalConfiguration = readConfiguration(
      await run(
        compose(["config", "--format", "json"], root, initial.composeProject),
        { cwd: root, env },
      ),
      installedComposeFile(root),
    );
    // What the candidate's own Compose file runs from the server image, which its plan listed.
    const candidateServices = verified.candidateServices;
    mkdirSync(backupDirectory, { recursive: true, mode: 0o700 });
    if (lstatSync(backupDirectory).isSymbolicLink())
      throw new Error("Backup directory must not be a symbolic link");
    phase("staging");
    await run(
      [
        "git",
        "archive",
        "--format=tar",
        `--output=${join(backupDirectory, "candidate-source.tar")}`,
        initial.targetCommit,
      ],
      { cwd: root },
    );
    await run(
      [
        "git",
        "archive",
        "--format=tar",
        `--output=${join(backupDirectory, "previous-source.tar")}`,
        initial.currentCommit,
      ],
      { cwd: root },
    );
    atomicJson(
      join(backupDirectory, "previous-release.json"),
      JSON.parse(readFileSync(join(root, ACCEPTED), "utf8")),
    );
    // Preserve settings/tenant content as a private recovery artifact without moving the originals.
    const present = initial.protectedPaths.filter(
      (path) =>
        path !== LOCK &&
        path !== JOURNAL &&
        existsSync(join(root, path)) &&
        !path.startsWith(".."),
    );
    if (present.length)
      await run(
        [
          "tar",
          "-cf",
          join(backupDirectory, "customer-state.tar"),
          "--",
          ...present,
        ],
        { cwd: root },
      );
    // The computer and the supervisor, where this installation runs them and the candidate defines
    // them (COMPANIONS): pulled with the server's images, before anything stops, and made again
    // with the server.
    const companions: string[] = [];
    if (options.topology === "image")
      for (const service of COMPANIONS)
        if (
          verified.candidateImages[service] &&
          (
            await run(
              compose(["ps", "--quiet", service], root, initial.composeProject),
              { cwd: root, env },
            )
          ).trim()
        )
          companions.push(service);
    // The database's image too, where the candidate names another one.
    const pinned = [...candidateServices];
    if (
      verified.candidateImages.postgres &&
      verified.candidateImages.postgres !==
        originalConfiguration.services.postgres?.image
    )
      pinned.push("postgres");
    if (options.topology === "image")
      await pullCandidateImages(
        root,
        initial.targetCommit,
        initial.composeProject,
        candidateEnv,
        run,
        [...pinned, ...companions],
        pinned.map((service) => verified.candidateImages[service] ?? ""),
      );
    phase("stopping");
    if (options.topology === "image")
      await run(
        compose(
          [
            "stop",
            "--timeout",
            "30",
            ...[...ownServices(originalConfiguration)].reverse(),
          ],
          root,
          initial.composeProject,
        ),
        { cwd: root, env },
      );
    else await hostStopped(root, env, run);
    phase("backing-up");
    const dump = join(backupDirectory, "database.dump");
    writeFileSync(dump, "", { flag: "wx", mode: 0o600 });
    // Image Compose's migrate/server share its resolved URL. Host uses its existing .env URL.
    const inContainer = backsUpInContainer(
      options.topology,
      originalConfiguration,
      env,
    );
    if (inContainer) {
      await run(
        compose(
          [
            "exec",
            "-T",
            "postgres",
            "sh",
            "-ec",
            'exec pg_dump --format=custom -U "$POSTGRES_USER" -d "$POSTGRES_DB"',
          ],
          root,
          initial.composeProject,
        ),
        { cwd: root, env, stdoutFile: dump },
      );
    } else {
      const databaseUrl =
        options.topology === "host"
          ? env.DATABASE_URL
          : originalConfiguration.services.server?.environment?.DATABASE_URL;
      await run(["pg_dump", "--format=custom"], {
        cwd: root,
        env: libpqEnvironment(databaseUrl, env),
        stdoutFile: dump,
      });
    }
    if (statSync(dump).size === 0)
      throw new Error("Database backup is empty; source was not changed");
    if (inContainer) {
      await run(
        compose(
          ["exec", "-T", "postgres", "pg_restore", "--list"],
          root,
          initial.composeProject,
        ),
        { cwd: root, env, stdinFile: dump },
      );
    } else await run(["pg_restore", "--list", dump], { cwd: root, env });
    atomicJson(join(backupDirectory, "backup.json"), {
      sha256: await fileSha256(dump),
      previousCommit: initial.currentCommit,
      candidateCommit: initial.targetCommit,
      composeProject: initial.composeProject,
    });
    phase("installing");
    await run(["git", "merge", "--ff-only", initial.targetCommit], {
      cwd: root,
    });
    installed = true;
    const activatedConfiguration = readConfiguration(
      await run(
        compose(["config", "--format", "json"], root, initial.composeProject),
        { cwd: root, env: candidateEnv },
      ),
      installedComposeFile(root),
    );
    activatedServices = ownServices(activatedConfiguration);
    if (!preservedState(originalConfiguration, activatedConfiguration))
      throw new Error(
        "Activated source changed Compose state identities; migration was not started",
      );
    // Host topology's start.sh does this, and the change below, itself.
    if (options.topology === "image")
      await mintDatabasePassword({
        root,
        project: initial.composeProject,
        env: candidateEnv,
        run,
      });
    // Host topology's start.sh hands the database to Compose itself. Here, before anything migrates,
    // so a database that does not come back is put back with the release that ran it.
    if (
      options.topology === "image" &&
      (await databaseIsOutdated(
        root,
        initial.composeProject,
        candidateEnv,
        run,
      ))
    )
      try {
        await startDatabase(root, initial.composeProject, candidateEnv, run);
      } catch (error) {
        const reason = error instanceof Error ? error.message : String(error);
        try {
          await run(["git", "reset", "--keep", initial.currentCommit], {
            cwd: root,
          });
          await startDatabase(root, initial.composeProject, env, run);
          // The previous release's own containers, only stopped until now.
          await run(
            compose(
              ["start", ...ownServices(originalConfiguration)],
              root,
              initial.composeProject,
            ),
            { cwd: root, env },
          );
        } catch (restoreError) {
          throw new Error(
            `The database container could not be made again (${reason}), and the previous release could not be started: ${restoreError instanceof Error ? restoreError.message : String(restoreError)}`,
          );
        }
        installed = false;
        throw new Error(
          `The database container could not be made again (${reason}); the previous release is running again with its data`,
        );
      }
    // Image topology pulled and verified its pinned images before anything was stopped.
    if (options.topology === "host")
      await run(["bun", "install", "--frozen-lockfile"], {
        cwd: root,
        env: candidateEnv,
      });
    journal.databaseMayHaveChanged = true;
    phase("migrating");
    if (options.topology === "image")
      await applyDatabasePassword({
        root,
        project: initial.composeProject,
        env: candidateEnv,
        run,
      });
    // The host topology runs the server from the OpenBot images at the tag the activated tree names
    // (backend-images.env), so its migrations are that image's, run as the image topology runs them.
    if (options.topology === "host" && !candidateEnv.OPENBOT_BACKEND_TAG)
      candidateEnv.OPENBOT_BACKEND_TAG = backendTag(root);
    // A release whose Compose file uses a `migrate` service is migrated by running it. Any other
    // is migrated by its server, when it starts below.
    if (uses(activatedConfiguration, "migrate"))
      await run(
        compose(
          [
            "up",
            "--no-build",
            "--no-deps",
            "--exit-code-from",
            "migrate",
            "migrate",
          ],
          root,
          initial.composeProject,
        ),
        { cwd: root, env: candidateEnv },
      );
    phase("starting");
    if (options.topology === "host")
      await run(["bash", "scripts/start.sh"], { cwd: root, env: candidateEnv });
    else {
      await removeRetiredContainers(activatedConfiguration, root, run);
      await run(
        compose(
          [
            "up",
            "-d",
            "--no-build",
            "--no-deps",
            ...ownServices(activatedConfiguration),
            ...companions.filter(
              (service) => activatedConfiguration.services[service],
            ),
          ],
          root,
          initial.composeProject,
        ),
        { cwd: root, env: candidateEnv },
      );
    }
    phase("verifying");
    await waitForReadiness(
      options,
      env,
      candidateEnv,
      root,
      initial.composeProject,
    );
    if (
      (await run(["git", "rev-parse", "HEAD"], { cwd: root })).trim() !==
      initial.targetCommit
    )
      throw new Error("Running source baseline changed during verification");
    if (options.topology === "image") {
      for (const service of ownServices(activatedConfiguration)) {
        const ids = (
          await run(
            compose(["ps", "--quiet", service], root, initial.composeProject),
            { cwd: root, env: candidateEnv },
          )
        )
          .trim()
          .split(/\s+/)
          .filter(Boolean);
        if (ids.length !== 1)
          throw new Error(
            `Expected one running candidate ${service} container`,
          );
        const running = (
          await run(
            ["docker", "inspect", "--format", "{{.State.Running}}", ...ids],
            { cwd: root },
          )
        ).trim();
        const reference = (
          await run(
            ["docker", "inspect", "--format", "{{.Config.Image}}", ...ids],
            { cwd: root },
          )
        ).trim();
        if (
          running !== "true" ||
          reference !== options.candidate.artifacts.images.server?.reference
        )
          throw new Error(
            `Candidate ${service} is not running the accepted image digest`,
          );
      }
    }
    atomicJson(join(root, ACCEPTED), options.candidate);
    phase("accepted");
    return journal;
  } catch (error) {
    journal.error = error instanceof Error ? error.message : String(error);
    // No automatic database or source rollback: migration can partially commit. Preserve evidence.
    journal.phase =
      installed || journal.databaseMayHaveChanged
        ? "recovery-required"
        : "failed";
    if (options.topology === "image" && installed) {
      try {
        // The candidate's file is the one in place now, so its services are the ones to name.
        await run(
          compose(
            ["stop", "--timeout", "30", ...[...activatedServices].reverse()],
            root,
            initial.composeProject,
          ),
          { cwd: root, env: candidateEnv },
        );
      } catch (stopError) {
        journal.error += `; candidate stop failed: ${stopError instanceof Error ? stopError.message : String(stopError)}`;
      }
    }
    if (options.topology === "host" && installed) {
      try {
        await stopOwnedHost(root, env, run);
      } catch (stopError) {
        journal.error += `; owned host cleanup failed: ${stopError instanceof Error ? stopError.message : String(stopError)}`;
      }
    }
    atomicJson(join(root, JOURNAL), journal);
    throw new Error(
      `Update failed during ${journal.phase}: ${journal.error}. Recovery evidence: ${backupDirectory}`,
    );
  } finally {
    rmSync(join(root, LOCK), { recursive: true });
  }
}
