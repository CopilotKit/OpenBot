// ci-reads: none (the fake docker's log the test writes itself)
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import {
  chmod,
  mkdir,
  readFile,
  rm,
  stat,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

// It starts real processes (scripts/test-timeouts.ts): at least 15 s; its tests need tools a laptop may lack, so it was not timed here, not bun's default 5 s.
setDefaultTimeout(15_000);

/** One setting from the file the server's container was handed, as Compose reads it. */
function serverSetting(file: string, name: string): string | undefined {
  for (const line of file.split("\n")) {
    const match = /^([A-Za-z_][A-Za-z0-9_]*)=(['"])(.*)\2$/.exec(line);
    if (match?.[1] === name) return match[3];
  }
  return undefined;
}

async function writeExecutable(path: string, contents: string) {
  await writeFile(path, contents);
  await chmod(path, 0o755);
}

/**
 * How this run differs from the ordinary one, which is the whole vocabulary these tests need.
 *
 * `shell` IS A PARAMETER BECAUSE THE INVOCATION IS PART OF WHAT IS UNDER TEST. `bash` is the
 * supported one and the one the docs name; `sh` is the one somebody reaches for out of habit, and
 * what it produced was exit 1 with no output at all.
 *
 * `omitFromEnv` IS THE OTHER HALF. Every key below has a default in the script, so a `.env` without
 * one is an ordinary `.env` rather than a broken one — `.env.example` does not list `APP_PORT` at
 * all.
 */
type Run = {
  otherWorker?: boolean;
  shell?: "bash" | "sh";
  omitFromEnv?: readonly string[];
  settings?: Record<string, string>;
  processEnvironment?: Record<string, string>;
  unavailableHealthPorts?: readonly number[];
  composioSetup?: "configured" | "failed" | "real-helper" | "real-cli";
  /** What `npx` does when the real helper runs the CopilotKit CLI. */
  cli?: "missing-provision" | "provisions";
  /** The tag `backend-images.env` names in the copied checkout. */
  pinnedTag?: string;
  /** The checkout's docker-compose.yml. This checkout's own unless a test gives another. */
  composeFile?: string;
  /** A sentence an earlier start's server left in `.openbot/refusal`. */
  staleRefusal?: string;
};

async function runStart({
  otherWorker = false,
  shell = "bash",
  omitFromEnv = [],
  settings = {},
  processEnvironment = {},
  unavailableHealthPorts = [],
  composioSetup,
  cli,
  pinnedTag = "sha-pinned-for-the-test",
  composeFile,
  staleRefusal,
}: Run = {}) {
  const root =
    await Bun.$`mktemp -d ${tmpdir()}/openbot-start-guard-XXXXXX`.text();
  const directory = root.trim();
  const fakeBin = join(directory, "bin");
  const scripts = join(directory, "scripts");
  const logPath = join(directory, "pkill.log");
  const dockerLogPath = join(directory, "docker.log");
  const curlLogPath = join(directory, "curl.log");
  const serverEnvironmentPath = join(directory, "server-environment.log");
  await mkdir(fakeBin, { recursive: true });
  await mkdir(scripts, { recursive: true });
  const environment = [
    "APP_PORT=3010",
    "SERVER_PORT=3001",
    "COMPUTER_PORT=4100",
    "BOT_PORT=4200",
    "LANGGRAPH_PORT=4201",
    "SUPERVISOR_PORT=4500",
    "SUPERVISOR_TOKEN=supervisor-token",
    "COMPUTER_TOKEN=computer-token",
    "WORKER_SHARED_SECRET=worker-secret",
    "MANAGED_AGENT_TOKEN=managed-token",
    "MODEL_GATEWAY_TOKEN=gateway-token",
    "AGENT_TOOL_TOKEN=agent-tool-token",
    "OPENBOT_INSTALL_TOKEN=install-token",
    "MANAGED_AGENT_AG_UI_URL=http://127.0.0.1:4201/",
    "OPENBOT_ONE_COMPUTER_EACH=true",
    "DATABASE_URL=postgres://openbot:openbot@localhost:5432/openbot",
    "POSTGRES_PASSWORD=database-password",
  ].filter(
    (line) =>
      ![...omitFromEnv, ...Object.keys(settings)].some((key) =>
        line.startsWith(`${key}=`),
      ),
  );
  environment.push(
    ...Object.entries(settings).map(([key, value]) => `${key}=${value}`),
  );
  await writeFile(join(directory, ".env"), `${environment.join("\n")}\n`);
  if (staleRefusal !== undefined) {
    await mkdir(join(directory, ".openbot"), { recursive: true });
    await writeFile(join(directory, ".openbot", "refusal"), staleRefusal);
  }
  await writeFile(
    join(scripts, "start.sh"),
    await readFile("scripts/start.sh"),
  );
  await chmod(join(scripts, "start.sh"), 0o755);
  // Copied beside it because `start.sh` sources it by its own directory, so a temp root without it
  // would fail on a missing file rather than on whatever the test is about.
  await writeFile(
    join(scripts, "require-bash.sh"),
    await readFile("scripts/require-bash.sh"),
  );
  await writeFile(
    join(scripts, "processes.sh"),
    await readFile("scripts/processes.sh"),
  );
  await writeFile(
    join(scripts, "stack-own.sh"),
    await readFile("scripts/stack-own.sh"),
  );
  // What the server's container is handed, written by the real script.
  await writeFile(
    join(scripts, "server-env.ts"),
    await readFile("scripts/server-env.ts"),
  );
  // The templates that say which settings the server reads.
  for (const template of [".env.example", ".env.personal.example"])
    await writeFile(join(directory, template), await readFile(template));
  await writeFile(
    join(directory, "docker-compose.yml"),
    composeFile ?? (await readFile("docker-compose.yml")),
  );
  await writeFile(
    join(directory, "backend-images.env"),
    `# The images the test runs.\nOPENBOT_BACKEND_TAG=${pinnedTag}\n`,
  );
  if (composioSetup === "real-cli") {
    // The real helper, unchanged. Bun resolves its imports from the checkout it links to.
    await symlink(
      resolve("scripts/setup-composio.ts"),
      join(scripts, "setup-composio.ts"),
    );
  } else
    await writeFile(
      join(scripts, "setup-composio.ts"),
      `
import { writeFile, readFile } from "node:fs/promises";
import { setupComposio } from ${JSON.stringify(resolve("scripts/setup-composio.ts"))};
const result = await setupComposio({ runCli: async (args) => {
  await writeFile(".env", (await readFile(".env", "utf8")) + "\\nCOMPOSIO_API_KEY=synthetic-project-key\\n");
  return { exitCode: 0, stdout: JSON.stringify({type: "completed", installation_id: args[4], project_id: "project-synthetic", environment_file_written: true, reused: false}) };
} });
console.log(result === "configured" ? "COMPOSIO-CONFIGURED" : "COMPOSIO-PRESERVED");
`,
    );

  // The CopilotKit CLI the real helper starts. One that predates `integrations composio provision`
  // fails the way an old CLI, a signed-out CLI or an Ops without provisioning does.
  await writeExecutable(
    join(fakeBin, "npx"),
    `#!/usr/bin/env bash
# Fixed when written: the helper hands the CLI only an allowlisted environment.
if [ "${cli ?? "missing-provision"}" = provisions ]; then
  while [ $# -gt 0 ]; do
    case "$1" in
      --installation-id) id="$2"; shift ;;
      --env-path) env_path="$2"; shift ;;
    esac
    shift
  done
  printf 'COMPOSIO_API_KEY=synthetic-cli-key\\n' >> "$env_path"
  printf '{"type":"completed","installation_id":"%s","project_id":"pr_synthetic","environment_file_written":true,"reused":false}' "$id"
  exit 0
fi
echo "error: unknown command 'integrations'" >&2
exit 1
`,
  );
  await writeExecutable(
    join(fakeBin, "lsof"),
    // What holds a port is a `bun` an earlier start of this checkout ran (pid TEST_HOLDER_PID,
    // or 123), running from the checkout. A process the test names in TEST_OTHER_PID runs from
    // another checkout. Every call is made from the checkout, so its own directory is the checkout.
    `#!/usr/bin/env bash
if [[ "$*" == *"-d cwd"* ]]; then
  pid=""
  while [ $# -gt 0 ]; do [ "$1" = -p ] && pid="$2"; shift; done
  if [ -n "\${TEST_OTHER_PID:-}" ] && [ "$pid" = "$TEST_OTHER_PID" ]; then
    printf 'p%s\\nn/another/openbot\\n' "$pid"
  else
    printf 'p%s\\nn%s\\n' "$pid" "$(pwd -P)"
  fi
elif [[ " $* " == *" -t "* ]]; then
  echo "\${TEST_HOLDER_PID:-123}"
else
  echo "p\${TEST_HOLDER_PID:-123}"; echo "cbun"; echo "n*:3001"
fi
`,
  );
  await writeExecutable(
    join(fakeBin, "curl"),
    `#!/usr/bin/env bash
args="$*"
printf '%s\\n' "$args" >> "$CURL_LOG"
for port in ${unavailableHealthPorts.join(" ")}; do
  if [[ "$args" == *"http://localhost:$port/health"* || "$args" == *"http://127.0.0.1:$port/health"* ]]; then exit 7; fi
done
if [[ "$args" == *"/api/copilotkit/info"* ]] && [ -n "\${TEST_SERVER_REFUSES:-}" ] && [ -f .openbot/refusal ]; then exit 7; fi
if [[ "$args" == *"/api/copilotkit/info"* ]] && [ -f "$DOCKER_LOG.server-up" ]; then exit 7; fi
if [[ "$args" == *"/api/copilotkit/info"* ]]; then
  printf '{"licenseStatus":"valid","mode":"test","agents":{"analyst":{}}}'
  exit 0
fi
if [[ "$args" == *"http://localhost:3010/"* ]]; then
  printf '<title>OpenBot</title>'
  exit 0
fi
exit 0
`,
  );
  await writeExecutable(
    join(fakeBin, "docker"),
    `#!/usr/bin/env bash
args="$*"
# A pull says which policy it ran with, and fails when the test asks it to.
if [[ "$args" == *"compose pull"* ]]; then args="$args policy=\${IMAGE_PULL_POLICY:-}"; fi
printf '%s tool=%s network=%s tag=%s\\n' "$args" "$OPENBOT_TOOL_URL" "$COMPUTER_NETWORK" "$OPENBOT_BACKEND_TAG" >> "$DOCKER_LOG"
if [[ "$args" == *"compose pull"* ]] && [ -n "\${TEST_PULL_FAILS:-}" ]; then echo "registry unreachable" >&2; exit 1; fi
# The server's container refused: for any reason, every time; or the way Docker Desktop refuses a
# strict bind of a folder whose view is stale, until a plain -v bind of that folder resolves it.
if [[ "$args" == run*" -v $PWD/.openbot:"* ]]; then touch "$DOCKER_LOG.seen"; fi
if [[ "$args" == *"up -d --no-deps"*"server"* ]]; then
  if [ -n "\${TEST_SERVER_FAILS:-}" ]; then echo "Error response from daemon: no space left on device" >&2; exit 1; fi
  if [ -n "\${TEST_MOUNT_NOT_SEEN:-}" ] && [ ! -f "$DOCKER_LOG.seen" ]; then
    echo "Error response from daemon: invalid mount config for type bind: bind source path does not exist: /host_mnt$PWD/.openbot" >&2
    exit 1
  fi
fi
# What the engine says it is, when a test says what to say.
if [[ "$args" == version* ]] && [ -n "\${TEST_DOCKER_VERSION:-}" ]; then printf '%s\\n' "$TEST_DOCKER_VERSION"; exit 0; fi
# What the computer and the supervisor would be created with, kept for the test to read.
if [[ "$args" == *"compose up -d --build"* ]]; then printf '%s' "$COMPUTER_LOOPBACK_RELAYS" > "$DOCKER_LOG.relays"; fi
if [[ "$args" == *"compose up -d --build"* ]]; then printf 'supervisor=%s computer=%s' "\${SUPERVISOR_TOKEN-unset}" "\${COMPUTER_TOKEN-unset}" > "$DOCKER_LOG.tokens"; fi
if [[ "$args" == *"compose up -d --build"* ]]; then printf '%s' "\${COMPOSE_FILE-unset}" > "$DOCKER_LOG.compose-file"; fi
# And how the engines would reach their model: the gateway's token and addresses, as Compose reads them.
if [[ "$args" == *"compose up -d --build"* ]]; then printf 'token=%s gateway=%s openai=%s anthropic=%s' "\${MODEL_GATEWAY_TOKEN-unset}" "\${OPENBOT_MODEL_GATEWAY_URL-unset}" "\${MODEL_GATEWAY_OPENAI_URL-unset}" "\${MODEL_GATEWAY_ANTHROPIC_URL-unset}" > "$DOCKER_LOG.model-gateway"; fi
# A server that refuses to start writes why, as the real one does through its mount.
if [[ "$args" == *"up -d --no-deps"*"server"* ]] && [ -n "\${TEST_SERVER_REFUSES:-}" ]; then printf 'No licence.\\n' > .openbot/refusal; fi
# Or one that cannot write that file, as on Linux where the folder is another user's: the shell it
# runs in says so in the log, after the server's own sentence.
if [[ "$args" == *"up -d --no-deps"*"server"* ]] && [ -n "\${TEST_SERVER_REFUSES_IN_LOG:-}" ]; then touch "$DOCKER_LOG.server-up"; fi
if [[ "$args" == *"compose logs --no-log-prefix --tail 2 server"* ]] && [ -f "$DOCKER_LOG.server-up" ]; then printf 'No licence, said in the log.\\nThe server refused to start (exit 78), for the reason above.\\n'; fi
# The settings the server's container would be created with, kept for the test to read.
if [[ "$args" == *"up -d --no-deps"*"server"* ]]; then cp "$OPENBOT_SERVER_ENV_FILE" "$SERVER_ENVIRONMENT"; fi
# What docker-compose.yml would read for the server's way to the Intelligence gateway, kept too.
if [[ "$args" == *"up -d --no-deps"*"server"* ]]; then printf 'proxy=%s browser=%s container=%s' "\${OPENBOT_GATEWAY_PROXY-unset}" "\${OPENBOT_BROWSER_GATEWAY_WS_URL-unset}" "\${INTELLIGENCE_CONTAINER_GATEWAY_WS_URL-unset}" > "$DOCKER_LOG.gateway"; fi
# And what it would read for the server's way to the TypeScript LangGraph engine.
if [[ "$args" == *"up -d --no-deps"*"server"* ]]; then printf '%s' "\${LANGGRAPH_TS_AG_UI_URL-unset}" > "$DOCKER_LOG.engine"; fi
# What Compose calls this checkout's project, and the services its file defines.
if [[ "$args" == "compose config" ]]; then printf 'name: fixture-project\\nservices: {}\\n'; fi
# A routine worker's container, left by a start from when the worker was a Compose service.
if [[ "$args" == "ps -aq --filter label=com.docker.compose.project=fixture-project --filter label=com.docker.compose.service=worker" ]] && [ -n "\${TEST_OLD_WORKER_CONTAINER:-}" ]; then echo old-worker-container; fi
if [[ "$args" == *"to_regclass('public.agent_profiles')"* ]]; then echo agent_profiles; fi
if [[ "$args" == *"to_regclass('public.agent_preferences')"* ]]; then echo agent_preferences; fi
exit 0
`,
  );
  await writeExecutable(
    join(fakeBin, "pgrep"),
    `#!/usr/bin/env bash\n${otherWorker ? "echo 888" : ""}\nfor pid in \${TEST_PGREP_PIDS:-}; do echo "$pid"; done\nexit 0\n`,
  );
  await writeExecutable(
    join(fakeBin, "pkill"),
    '#!/usr/bin/env bash\nprintf "%s\\n" "$*" >> "$PKILL_LOG"\nexit 0\n',
  );
  await writeExecutable(
    join(fakeBin, "sleep"),
    "#!/usr/bin/env bash\nexit 0\n",
  );
  // The runtime health check is a script piped into `bun run -`, so that one invocation is the real
  // Bun: it is what decides whether the run carries on. Everything else Bun would start is faked.
  // The Learning container check answers with one line, which start.sh relays.
  await writeExecutable(
    join(fakeBin, "bun"),
    '#!/usr/bin/env bash\nif [ "$1" = run ] && [ "$2" = - ]; then\n  exec "$REAL_BUN" "$@"\nfi\nif [ "$2" = scripts/server-env.ts ]; then exec "$REAL_BUN" "$@"; fi\nif [ "$1" = scripts/setup-learning.ts ]; then echo "noise"; echo "LEARNING-CHECK $*"; fi\nif [ "$1" = scripts/setup-composio.ts ]; then\n  if [ "$TEST_COMPOSIO_SETUP" = real-helper ] || [ "$TEST_COMPOSIO_SETUP" = real-cli ]; then exec "$REAL_BUN" "$@"; fi\n  if [ "$TEST_COMPOSIO_SETUP" = failed ]; then echo "Composio setup failed. Sign in and retry." >&2; exit 1; fi\n  if [ "$TEST_COMPOSIO_SETUP" = configured ]; then printf "COMPOSIO_API_KEY=synthetic-project-key\\n" >> .env; echo "COMPOSIO-CONFIGURED"; fi\nfi\nexit 0\n',
  );
  // What `python3` is on a stock Windows machine: the Microsoft Store alias, which runs nothing. A
  // script that still needed it would stop at the health check in every test in this file.
  await writeExecutable(
    join(fakeBin, "python3"),
    '#!/usr/bin/env bash\necho "Python was not found; run without arguments to install from the Microsoft Store, or disable this shortcut from Settings > Apps > Advanced app settings > App execution aliases." >&2\nexit 49\n',
  );

  try {
    const child = Bun.spawn({
      cmd: [shell, "scripts/start.sh"],
      cwd: directory,
      env: {
        PATH: `${fakeBin}:${process.env.PATH ?? ""}`,
        REAL_BUN: process.execPath,
        PKILL_LOG: logPath,
        DOCKER_LOG: dockerLogPath,
        CURL_LOG: curlLogPath,
        TEST_COMPOSIO_SETUP: composioSetup ?? "preserved",
        SERVER_ENVIRONMENT: serverEnvironmentPath,
        ...processEnvironment,
      },
      stdout: "pipe",
      stderr: "pipe",
    });
    const [exitCode, stdout, stderr] = await Promise.all([
      child.exited,
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
    ]);
    const pkillLog = await Bun.file(logPath)
      .text()
      .catch(() => "");
    const dockerLog = await Bun.file(dockerLogPath)
      .text()
      .catch(() => "");
    const curlLog = await Bun.file(curlLogPath)
      .text()
      .catch(() => "");
    const loopbackRelays = await Bun.file(`${dockerLogPath}.relays`)
      .text()
      .catch(() => undefined);
    const serverEnvironment = await Bun.file(serverEnvironmentPath)
      .text()
      .catch(() => "");
    const gatewaySettings = await Bun.file(`${dockerLogPath}.gateway`)
      .text()
      .catch(() => undefined);
    const engineSetting = await Bun.file(`${dockerLogPath}.engine`)
      .text()
      .catch(() => undefined);
    const envFile = await Bun.file(join(directory, ".env")).text();
    const envFileMode = (await stat(join(directory, ".env"))).mode & 0o777;
    const composeTokens = await Bun.file(`${dockerLogPath}.tokens`)
      .text()
      .catch(() => undefined);
    const composeFileSetting = await Bun.file(`${dockerLogPath}.compose-file`)
      .text()
      .catch(() => undefined);
    const refusalLeft = await Bun.file(join(directory, ".openbot", "refusal"))
      .text()
      .catch(() => undefined);
    const modelGateway = await Bun.file(`${dockerLogPath}.model-gateway`)
      .text()
      .catch(() => undefined);
    return {
      modelGateway,
      composeTokens,
      composeFileSetting,
      refusalLeft,
      exitCode,
      stdout,
      stderr,
      pkillLog,
      dockerLog,
      curlLog,
      loopbackRelays,
      serverEnvironment,
      gatewaySettings,
      engineSetting,
      envFile,
      envFileMode,
    };
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

/** The change inside a real database is in tests/update-local-real-tools.test.ts. */
describe("start.sh and the database's password", () => {
  const password = (envFile: string) =>
    [...envFile.matchAll(/^POSTGRES_PASSWORD=(.*)$/gm)].map(
      ([, value]) => value,
    );

  test.each<[string, Run]>([
    ["none", { omitFromEnv: ["POSTGRES_PASSWORD"] }],
    ["an empty one", { settings: { POSTGRES_PASSWORD: "" } }],
    ["the earlier shared one", { settings: { POSTGRES_PASSWORD: "openbot" } }],
  ])(
    "generates one where .env has %s, for the owner alone and never shown",
    async (_name, run) => {
      const result = await runStart(run);
      expect(result.exitCode).toBe(0);
      const [minted, ...more] = password(result.envFile);
      expect(minted).toMatch(/^[0-9a-f]{64}$/);
      expect(more).toEqual([]);
      expect(result.envFileMode).toBe(0o600);
      expect(result.stdout + result.stderr + result.dockerLog).not.toContain(
        minted as string,
      );
    },
  );

  test("keeps the one somebody chose", async () => {
    const result = await runStart();
    expect(result.exitCode).toBe(0);
    expect(password(result.envFile)).toEqual(["database-password"]);
  });
});

describe("start.sh and a server an earlier start ran on the host", () => {
  /**
   * The faked `lsof` says a `bun` holds the server's port and the faked `curl` answers there as
   * OpenBot: a server and its routine worker left running on the host by a start from before the
   * server ran in a container. They are stopped by the commands they were started with, so the
   * container can have the port, and then the container is started.
   *
   * Only this checkout's. The same command lines run from other checkouts on the same machine (a
   * worktree's, another repository's stack), and `pkill -f` by those command lines stopped
   * every one of them: one builder's start killed another's server mid-test. Real processes here,
   * which the faked `pgrep` names for every pattern and the faked `lsof` places in this checkout or
   * in another.
   */
  test("stops this checkout's, leaves another checkout's running, then starts the server's container", async () => {
    const sleep = Bun.which("sleep") as string;
    const own = Bun.spawn({ cmd: [sleep, "300"], stdout: "ignore" });
    const other = Bun.spawn({ cmd: [sleep, "300"], stdout: "ignore" });
    try {
      const result = await runStart({
        processEnvironment: {
          TEST_HOLDER_PID: String(own.pid),
          TEST_OTHER_PID: String(other.pid),
          TEST_PGREP_PIDS: `${own.pid} ${other.pid}`,
        },
      });

      expect({ exitCode: result.exitCode, stderr: result.stderr }).toEqual({
        exitCode: 0,
        stderr: "",
      });
      expect(await own.exited).not.toBeNull();
      expect(other.killed || other.exitCode !== null).toBe(false);
      expect(result.pkillLog).toBe("");
      expect(result.dockerLog).toContain(
        "compose up -d --no-deps server tool=",
      );
    } finally {
      own.kill("SIGKILL");
      other.kill("SIGKILL");
    }
  });

  test("leaves another checkout's server on the port alone, and says whose it is", async () => {
    const sleep = Bun.which("sleep") as string;
    const other = Bun.spawn({ cmd: [sleep, "300"], stdout: "ignore" });
    try {
      const result = await runStart({
        processEnvironment: {
          TEST_HOLDER_PID: String(other.pid),
          TEST_OTHER_PID: String(other.pid),
          TEST_PGREP_PIDS: String(other.pid),
        },
      });

      expect(result.exitCode).toBe(1);
      expect(result.stdout).toContain(
        "held by another checkout's OpenBot, running from /another/openbot",
      );
      expect(other.exitCode).toBeNull();
      expect(result.dockerLog).not.toContain("compose up -d --no-deps server");
    } finally {
      other.kill("SIGKILL");
    }
  });
});

/**
 * Record in a Bot's browser, from a checkout: "Not saved to your Learning space. It's kept in this browser until you
 * connect it to OpenBot again." The Recorder there is handed the address the person's window uses,
 * `http://127.0.0.1:<app port>`, which inside a computer's container is that container. OpenBot Desktop told its
 * computer where each such port is reached (`COMPUTER_LOOPBACK_RELAYS`) and this script never did. The faked `docker`
 * keeps what the computer and the supervisor are started with.
 */
describe("start.sh and the loopback addresses a Bot's computer relays", () => {
  test("names the app's and the server's ports, as the computers reach the server", async () => {
    const result = await runStart({ settings: { SERVER_PORT: "3301" } });
    expect({ exitCode: result.exitCode, stderr: result.stderr }).toEqual({
      exitCode: 0,
      stderr: "",
    });
    expect(result.loopbackRelays).toBe("3010=server:3001,3301=server:3001");
  });

  test("names both by their defaults in a .env that sets neither", async () => {
    const result = await runStart({ omitFromEnv: ["APP_PORT", "SERVER_PORT"] });
    expect(result.exitCode).toBe(0);
    expect(result.loopbackRelays).toBe("3010=server:3001,3001=server:3001");
  });

  test.each([
    "ws://localhost:14401",
    "ws://127.0.0.1:14401/socket",
    "ws://[::1]:14401",
  ])(
    "relays an Intelligence gateway on this machine (%s) to this machine",
    async (gateway) => {
      const result = await runStart({
        settings: { INTELLIGENCE_GATEWAY_WS_URL: gateway },
      });
      expect(result.exitCode).toBe(0);
      expect(result.loopbackRelays).toBe(
        "3010=server:3001,3001=server:3001,14401=host.docker.internal:14401",
      );
    },
  );

  test("relays no gateway that is reached at its own address", async () => {
    const result = await runStart({
      settings: {
        INTELLIGENCE_GATEWAY_WS_URL: "wss://realtime.intelligence.example",
      },
    });
    expect(result.exitCode).toBe(0);
    expect(result.loopbackRelays).toBe("3010=server:3001,3001=server:3001");
  });

  test("leaves relays that .env already names as they are", async () => {
    const result = await runStart({
      settings: { COMPUTER_LOOPBACK_RELAYS: "3010=elsewhere:3001" },
    });
    expect(result.loopbackRelays).toBe("3010=elsewhere:3001");
  });

  test("leaves relays that the environment already names as they are", async () => {
    const result = await runStart({
      processEnvironment: { COMPUTER_LOOPBACK_RELAYS: "3010=another:3001" },
    });
    expect(result.loopbackRelays).toBe("3010=another:3001");
  });
});

/**
 * One address, where it can be kept. With an Intelligence gateway on this machine the server can carry the gateway's
 * socket, so the app dials one port. From a checkout it does only when a public URL is named: the Recorder needs that
 * socket as a whole address, and the server, in a container, has none to write without one, so a recording would not
 * save. Without a public URL the server is given exactly what it was given before: the gateway's own address for the
 * browser, which each computer relays.
 *
 * start.sh run whole against the faked tools, and what it exported read through the real docker-compose.yml by the
 * real Compose, so the two files are held to each other.
 */
describe("start.sh and the browser's way to an Intelligence gateway on this machine", () => {
  const GATEWAY = "ws://127.0.0.1:14401";

  /** The server's settings for the gateway, as Compose writes them from what start.sh exported. */
  function serverSettings(gatewaySettings: string | undefined) {
    const exported = Object.fromEntries(
      (gatewaySettings ?? "").split(" ").map((pair) => {
        const at = pair.indexOf("=");
        return [pair.slice(0, at), pair.slice(at + 1)];
      }),
    ) as { proxy: string; browser: string; container: string };
    const environment: Record<string, string> = {
      PATH: process.env.PATH ?? "",
      HOME: process.env.HOME ?? "",
      INTELLIGENCE_GATEWAY_WS_URL: GATEWAY,
    };
    if (exported.proxy !== "unset")
      environment.OPENBOT_GATEWAY_PROXY = exported.proxy;
    if (exported.browser !== "unset")
      environment.OPENBOT_BROWSER_GATEWAY_WS_URL = exported.browser;
    if (exported.container !== "unset")
      environment.INTELLIGENCE_CONTAINER_GATEWAY_WS_URL = exported.container;
    const config = Bun.spawnSync(
      [
        "docker",
        "compose",
        "--env-file",
        "/dev/null",
        "--profile",
        "harness",
        "--profile",
        "openbot",
        "config",
        "--format",
        "json",
      ],
      {
        cwd: join(import.meta.dir, ".."),
        env: {
          ...environment,
          PICKED_HARNESS_IMAGE: "openbot-agent-langgraph-agui:test",
        },
        stdout: "pipe",
        stderr: "pipe",
      },
    );
    if (config.exitCode !== 0)
      throw new Error(new TextDecoder().decode(config.stderr));
    const server = (
      JSON.parse(new TextDecoder().decode(config.stdout)) as {
        services: { server: { environment: Record<string, string | null> } };
      }
    ).services.server.environment;
    return {
      gateway: server.INTELLIGENCE_GATEWAY_WS_URL ?? "",
      relay: server.INTELLIGENCE_GATEWAY_PROXY ?? "",
      browser: server.INTELLIGENCE_BROWSER_GATEWAY_WS_URL ?? "",
    };
  }

  test("with no public URL, the server is given what it was before: the gateway's own address for the browser, and no relay", async () => {
    const result = await runStart({
      settings: { INTELLIGENCE_GATEWAY_WS_URL: GATEWAY },
    });
    expect(result.exitCode).toBe(0);
    expect(serverSettings(result.gatewaySettings)).toEqual({
      gateway: "ws://host.docker.internal:14401",
      relay: "",
      browser: GATEWAY,
    });
    // And the computers still relay that port, so a recording made in a Bot's browser saves.
    expect(result.loopbackRelays).toContain("14401=host.docker.internal:14401");
    // The first `docker compose config` on a CI runner takes six to seven seconds, past bun's five.
  }, 30_000);

  test.each<
    [
      string,
      {
        settings?: Record<string, string>;
        processEnvironment?: Record<string, string>;
      },
    ]
  >([
    ["in .env", { settings: { OPENBOT_PUBLIC_URL: "http://127.0.0.1:3010" } }],
    [
      "in the environment",
      { processEnvironment: { OPENBOT_PUBLIC_URL: "http://127.0.0.1:3010" } },
    ],
  ])(
    "with a public URL %s, the server carries the gateway's socket and is given no second address for the browser",
    async (_where, named) => {
      const result = await runStart({
        ...named,
        settings: {
          INTELLIGENCE_GATEWAY_WS_URL: GATEWAY,
          ...(named.settings ?? {}),
        },
      });
      expect(result.exitCode).toBe(0);
      expect(serverSettings(result.gatewaySettings)).toEqual({
        gateway: "ws://host.docker.internal:14401",
        relay: "on",
        browser: "",
      });
    },
  );

  test("an Intelligence somewhere else is reached at its own address, public URL or not", async () => {
    for (const settings of [
      {} as Record<string, string>,
      { OPENBOT_PUBLIC_URL: "https://openbot.example.com" },
    ]) {
      const result = await runStart({
        settings: {
          INTELLIGENCE_GATEWAY_WS_URL: "wss://realtime.intelligence.example",
          ...settings,
        },
      });
      expect(result.exitCode).toBe(0);
      expect(result.gatewaySettings).toStartWith(
        "proxy= browser=wss://realtime.intelligence.example ",
      );
    }
  });
});

describe("start.sh automatic Composio setup", () => {
  test.each(["", " \t "])(
    "a blank exported Composio key (%j) leaves the server the provisioned key",
    async (value) => {
      const result = await runStart({
        composioSetup: "real-helper",
        processEnvironment: { COMPOSIO_API_KEY: value },
      });
      expect(result.exitCode).toBe(0);
      expect(result.stdout).toContain("COMPOSIO-CONFIGURED");
      expect(serverSetting(result.serverEnvironment, "COMPOSIO_API_KEY")).toBe(
        "synthetic-project-key",
      );
      expect(result.stdout + result.stderr).not.toContain(
        "synthetic-project-key",
      );
    },
  );

  test.each([
    [
      "supplied Composio",
      { COMPOSIO_API_KEY: "existing-composio" },
      {},
      { COMPOSIO_API_KEY: "existing-composio" },
    ],
    [
      "saved Composio behind a blank export",
      { COMPOSIO_API_KEY: "   " },
      { COMPOSIO_API_KEY: "saved-composio" },
      { COMPOSIO_API_KEY: "saved-composio" },
    ],
    [
      "Arcade",
      { COMPOSIO_API_KEY: "" },
      { ARCADE_API_KEY: "existing-arcade", OPENBOT_BROKER_PROVIDER: "arcade" },
      { ARCADE_API_KEY: "existing-arcade" },
    ],
  ] as const)(
    "the server is started with %s",
    async (_, processEnvironment, settings, expected) => {
      const result = await runStart({
        composioSetup: "real-helper",
        processEnvironment,
        settings,
      });
      expect(result.exitCode).toBe(0);
      expect(result.stdout).toContain("COMPOSIO-PRESERVED");
      for (const [name, value] of Object.entries(expected))
        expect(serverSetting(result.serverEnvironment, name)).toBe(value);
    },
  );

  test("provisions without Learning configuration and restarts a server to reload its environment", async () => {
    const result = await runStart({
      composioSetup: "configured",
    });
    expect(result.exitCode).toBe(0);
    expect(result.stdout).toContain("COMPOSIO-CONFIGURED");
    expect(result.stdout).toContain(
      "a secret was generated this run, so the server is restarted",
    );
    expect(result.stdout).not.toContain("LEARNING-CHECK");
  });

  /**
   * PROVISIONING IS BEST-EFFORT, LIKE LEARNING. It ran under `set -e`, so a checkout with no
   * Composio key could not start at all while offline, signed out of the CLI, on a CLI without
   * `integrations composio provision`, or against an Ops without the provisioning service.
   */
  test("starts with apps unavailable and the helper's reason when provisioning cannot complete", async () => {
    const result = await runStart({
      composioSetup: "failed",
    });
    expect(result.exitCode).toBe(0);
    expect(result.stdout).toContain(
      "Composio: apps are unavailable this run. Composio setup failed. Sign in and retry.",
    );
    expect(result.dockerLog).toContain("up -d");
    expect(result.stdout).toContain("server ready");
    expect(result.stdout).not.toContain(
      "a secret was generated this run, so the server is restarted",
    );
  });

  test("the real helper with a CLI that cannot provision leaves startup running", async () => {
    const result = await runStart({
      composioSetup: "real-cli",
      cli: "missing-provision",
    });
    expect(result.exitCode).toBe(0);
    expect(result.stdout).toContain(
      "Composio: apps are unavailable this run. Composio project setup did not complete.",
    );
    expect(result.stdout + result.stderr).not.toContain("unknown command");
    expect(result.dockerLog).toContain("up -d");
    expect(result.stdout).toContain("server ready");
    expect(result.envFile).not.toContain("COMPOSIO_API_KEY");
    expect(result.stdout).not.toContain(
      "a secret was generated this run, so the server is restarted",
    );
  });

  test("the real helper with a CLI that provisions restarts a running server for the new key", async () => {
    const result = await runStart({
      composioSetup: "real-cli",
      cli: "provisions",
    });
    expect(result.exitCode).toBe(0);
    expect(result.stdout).toContain(
      "Composio: project key configured in .env.",
    );
    expect(result.envFile).toContain("COMPOSIO_API_KEY=synthetic-cli-key");
    expect(result.stdout).toContain(
      "a secret was generated this run, so the server is restarted",
    );
    expect(result.stdout + result.stderr).not.toContain("synthetic-cli-key");
  });
});

describe("start.sh runtime health", () => {
  /**
   * THE LICENCE IS CHECKED WITHOUT PYTHON.
   *
   * The check used to be a `python3` heredoc. On Windows `python3` is usually the Microsoft Store
   * alias, which exits 49, so `set -e` ended the run at "3/4 Runtime health" with the server and
   * worker already up and the app never started. The fake `python3` beside this file's other fakes
   * is that alias; the line below is only printed if the check ran, in Bun, and passed.
   */
  test("checks the licence and names the Bots without python3", async () => {
    const result = await runStart();

    expect({ exitCode: result.exitCode, stderr: result.stderr }).toEqual({
      exitCode: 0,
      stderr: "",
    });
    expect(result.stdout).toContain(
      "licence valid · mode test · Bots: analyst",
    );
  });
});

/**
 * The personal edition only admits requests carrying its install's token. start.sh runs the server
 * in a container, single-user unless `.env` signs people in, so it mints the token once, keeps it in
 * `.env` like the other secrets it generates, hands it to the server, sends it on its own checks of
 * the server, and opens a single-user OpenBot through the address that lets a browser in.
 */
describe("start.sh and the computer and supervisor tokens", () => {
  const minted = (envFile: string, name: string) =>
    new RegExp(`^${name}=([0-9a-f]{64})$`, "m").exec(envFile)?.[1];

  test("mints both once, writes them to .env and hands them to Compose", async () => {
    const result = await runStart({
      omitFromEnv: ["SUPERVISOR_TOKEN", "COMPUTER_TOKEN"],
    });
    expect(result.exitCode).toBe(0);
    const supervisor = minted(result.envFile, "SUPERVISOR_TOKEN");
    const computer = minted(result.envFile, "COMPUTER_TOKEN");
    expect(supervisor).toBeDefined();
    expect(computer).toBeDefined();
    expect(supervisor).not.toBe(computer);
    expect(result.composeTokens).toBe(
      `supervisor=${supervisor} computer=${computer}`,
    );
    expect(result.stdout).toContain(
      "a secret was generated this run, so the server is restarted",
    );
  });

  test("replaces the fixed ones earlier releases published, in place", async () => {
    const result = await runStart({
      settings: {
        SUPERVISOR_TOKEN: "openbot-dev-supervisor-token",
        COMPUTER_TOKEN: "openbot-dev-computer-token",
      },
    });
    expect(result.exitCode).toBe(0);
    expect(result.envFile).not.toContain("openbot-dev-");
    expect(result.envFile.match(/^SUPERVISOR_TOKEN=/gm)).toHaveLength(1);
    expect(result.envFile.match(/^COMPUTER_TOKEN=/gm)).toHaveLength(1);
    const supervisor = minted(result.envFile, "SUPERVISOR_TOKEN");
    const computer = minted(result.envFile, "COMPUTER_TOKEN");
    expect(result.composeTokens).toBe(
      `supervisor=${supervisor} computer=${computer}`,
    );
    // The server is made again with them; the computer and the supervisor are, by Compose, because
    // their settings changed.
    expect(result.dockerLog).toMatch(/up -d --no-deps --force-recreate server/);
  });

  test("a published one in the environment is replaced too, not handed on", async () => {
    const result = await runStart({
      omitFromEnv: ["COMPUTER_TOKEN"],
      processEnvironment: { COMPUTER_TOKEN: "openbot-dev-computer-token" },
    });
    expect(result.exitCode).toBe(0);
    const computer = minted(result.envFile, "COMPUTER_TOKEN");
    expect(computer).toBeDefined();
    expect(result.composeTokens).toBe(
      `supervisor=supervisor-token computer=${computer}`,
    );
  });

  test("keeps the ones .env already has", async () => {
    const result = await runStart();
    expect(result.exitCode).toBe(0);
    expect(result.composeTokens).toBe(
      "supervisor=supervisor-token computer=computer-token",
    );
    expect(result.stdout).not.toContain("Generated SUPERVISOR_TOKEN");
    expect(result.stdout).not.toContain("Generated COMPUTER_TOKEN");
    expect(result.stdout).not.toContain("a secret was generated this run");
  });
});

describe("start.sh and the health check cadence", () => {
  const DOCKER_29 =
    "1.52|Docker Engine - Community|Engine,containerd,runc,docker-init,";

  test("lays docker-compose.healthchecks.yml over the project on an engine that runs start_interval", async () => {
    const result = await runStart({
      processEnvironment: { TEST_DOCKER_VERSION: DOCKER_29 },
    });
    expect(result.exitCode).toBe(0);
    expect(result.composeFileSetting).toBe(
      "docker-compose.yml:docker-compose.healthchecks.yml",
    );
  });

  test("not on Docker Engine 24, where Compose refuses start_interval", async () => {
    const result = await runStart({
      processEnvironment: {
        TEST_DOCKER_VERSION:
          "1.43|Docker Engine - Community|Engine,containerd,",
      },
    });
    expect(result.exitCode).toBe(0);
    expect(result.composeFileSetting).toBe("unset");
  });

  test("not on Podman, which ignores start_interval", async () => {
    const result = await runStart({
      processEnvironment: {
        TEST_DOCKER_VERSION: "1.44|linux/amd64/fedora-43|Podman Engine,Conmon,",
      },
    });
    expect(result.exitCode).toBe(0);
    expect(result.composeFileSetting).toBe("unset");
  });

  test("not when the engine cannot be asked", async () => {
    const result = await runStart();
    expect(result.exitCode).toBe(0);
    expect(result.composeFileSetting).toBe("unset");
  });

  test("leaves a COMPOSE_FILE somebody set as it is", async () => {
    const result = await runStart({
      settings: { COMPOSE_FILE: "docker-compose.yml:mine.yml" },
      processEnvironment: { TEST_DOCKER_VERSION: DOCKER_29 },
    });
    expect(result.exitCode).toBe(0);
    // Compose reads it from .env itself; this script exports nothing over it.
    expect(result.composeFileSetting).toBe("unset");
  });
});

describe("start.sh and a server that refuses to start", () => {
  test("says the server's own sentence at once, rather than waiting out the tries", async () => {
    const result = await runStart({
      processEnvironment: { TEST_SERVER_REFUSES: "1" },
    });
    expect(result.exitCode).toBe(1);
    expect(result.stdout).toContain("The server refused to start: No licence.");
    expect(result.stdout).not.toContain("never answered as OpenBot");
  });

  test("reads it from the log where the server could not write the file", async () => {
    const result = await runStart({
      processEnvironment: { TEST_SERVER_REFUSES_IN_LOG: "1" },
    });
    expect(result.exitCode).toBe(1);
    expect(result.stdout).toContain(
      "The server refused to start: No licence, said in the log.",
    );
    expect(result.stdout).not.toContain("never answered as OpenBot");
  });

  test("makes again a server that refused last time, and reads only this start's sentence", async () => {
    const result = await runStart({ staleRefusal: "An old reason.\n" });
    expect(result.exitCode).toBe(0);
    expect(result.dockerLog).toMatch(/up -d --no-deps --force-recreate server/);
    expect(result.stdout).not.toContain("An old reason.");
    expect(result.refusalLeft).toBeUndefined();
  });
});

describe("start.sh and the install's token", () => {
  test("mints it once, writes it to .env and hands it to the server", async () => {
    const result = await runStart({ omitFromEnv: ["OPENBOT_INSTALL_TOKEN"] });
    expect(result.exitCode).toBe(0);
    const minted = /^OPENBOT_INSTALL_TOKEN=([0-9a-f]{64})$/m.exec(
      result.envFile,
    )?.[1];
    expect(minted).toBeDefined();
    expect(
      serverSetting(result.serverEnvironment, "OPENBOT_INSTALL_TOKEN"),
    ).toBe(minted);
    expect(result.stdout).toContain(
      "a secret was generated this run, so the server is restarted",
    );
  });

  test("keeps the one .env already has", async () => {
    const result = await runStart();
    expect(result.exitCode).toBe(0);
    expect(result.envFile.match(/^OPENBOT_INSTALL_TOKEN=/gm)).toEqual([
      "OPENBOT_INSTALL_TOKEN=",
    ]);
    expect(
      serverSetting(result.serverEnvironment, "OPENBOT_INSTALL_TOKEN"),
    ).toBe("install-token");
    expect(result.stdout).not.toContain("a secret was generated this run");
  });

  test("asks the server as its one person with it", async () => {
    const result = await runStart();
    expect(result.exitCode).toBe(0);
    const asked = result.curlLog
      .split("\n")
      .filter((line) => line.includes("/api/copilotkit/info"));
    expect(asked.length).toBeGreaterThan(0);
    for (const line of asked)
      expect(line).toContain("X-OpenBot-Install-Token: install-token");
  });

  test("opens a single-user OpenBot through the address that lets the browser in", async () => {
    const result = await runStart({
      settings: { OPENBOT_SINGLE_USER: "true" },
    });
    expect(result.exitCode).toBe(0);
    expect(result.stdout).toContain(
      "Ready. http://localhost:3010/api/install/enter?token=install-token&to=/",
    );
  });

  test("opens one where people sign in at its own address", async () => {
    const result = await runStart();
    expect(result.exitCode).toBe(0);
    expect(result.stdout).toContain("Ready. http://localhost:3010");
    expect(result.stdout).not.toContain("/api/install/enter");
    expect(result.stdout).not.toContain("install-token");
  });
});

describe("start.sh under the wrong shell", () => {
  /**
   * THE WRONG INVOCATION SAYS SO, AND SAYING NOTHING IS THE DEFECT.
   *
   * CRITERION. `sh scripts/start.sh` exits non-zero having named bash and the command to run
   * instead, on stderr.
   *
   * REASON. The shebang says bash and `sh` overrides it. On macOS `sh` IS bash, in POSIX mode,
   * where a failed assignment inside a function is fatal instead of survivable — so the script died
   * at the first setting it read out of `.env` and printed NOTHING: no line number, no failing
   * command, no exit message. The whole of what somebody had to go on was `1`, which reads as "this
   * script is broken" rather than "run it the other way", and it cost an afternoon.
   *
   * THE SENTENCE NAMES THE FIX AND NOT ONLY THE FAULT, because "wrong shell" is not actionable to
   * somebody who typed the only invocation they knew.
   */
  test("sh refuses with a sentence naming bash, rather than exiting in silence", async () => {
    const result = await runStart({ shell: "sh" });

    expect(result.exitCode).not.toBe(0);
    expect(result.stderr).toMatch(/bash/);
    expect(result.stderr).toMatch(/bash scripts\/start\.sh/);
    // On stderr rather than stdout, so it survives a caller that is reading the progress output.
    expect(result.stdout).toBe("");
  });
});

describe("start.sh settings with no line in .env", () => {
  /**
   * A KEY THIS SCRIPT HAS A DEFAULT FOR IS ALLOWED TO BE ABSENT, WHICH IS WHAT THE DEFAULT IS FOR.
   *
   * CRITERION. With no `APP_PORT` line in `.env` at all, the run completes exactly as it does with
   * one — the app is probed on 3010, the port the script falls back to.
   *
   * THIS ONE PASSED BEFORE THE CHANGE IT GUARDS, AND THAT IS SAID PLAINLY RATHER THAN DRESSED UP.
   * `setting` reads the key with a `grep` pipeline, `grep` finding nothing is an exit status of 1,
   * and `pipefail` makes it the pipeline's — but under bash that status does not escape the command
   * substitution, so the fallback won and this run was already green. It was fatal only under `sh`,
   * where the sibling test now keeps anybody from arriving at all. So there is no invocation left
   * that can watch this fail, and what it does instead is pin the CONTRACT: the second argument to
   * `setting` is the value an absent key takes, and nothing about which shell is reading the script
   * may decide otherwise.
   *
   * THE `|| true` IN THE SCRIPT IS WHAT MAKES THAT TRUE BY CONSTRUCTION rather than by a subtlety
   * of where `set -e` applies. Both halves are worth having: the refusal stops the invocation that
   * was silently fatal, and this stops the fallback depending on a detail nobody should have to
   * know to add a setting.
   *
   * `APP_PORT` IS THE ONE OMITTED BECAUSE IT IS THE REAL CASE. `.env.example` lists `PORT` and
   * `SERVER_PORT` and not this one, so every `.env` copied from it is missing exactly this key, and
   * it is the first setting the script reads — which is why the silent exit under `sh` happened
   * before any output at all.
   *
   * THE ASSERTION IS THE WHOLE RUN rather than a printed port: the faked `curl` answers the app
   * probe for `http://localhost:3010/` and nothing else, so a fallback that produced any other port
   * fails the run instead of quietly reporting a different number.
   */
  test("a .env with no APP_PORT still starts, on the default port", async () => {
    const result = await runStart({
      omitFromEnv: ["APP_PORT"],
    });

    expect({ exitCode: result.exitCode, stderr: result.stderr }).toMatchObject({
      exitCode: 0,
      stderr: "",
    });
    expect(result.stdout).toContain("http://localhost:3010");
  });
});

describe("start.sh one computer each", () => {
  /**
   * `OPENBOT_ONE_COMPUTER_EACH=false` IN `.env` TURNS THE SUPERVISOR OFF, AS THE DOCS SAY.
   *
   * The key was read from the environment alone, so a `.env` line was ignored: the supervisor was
   * still started and the server still told to use it. docs/configuration.md says to set it "in
   * `.env` or in the environment", and every other setting in this script is read that way.
   *
   * THE SUPERVISOR IS WHAT GIVES EACH BOT ITS OWN COMPUTER, so its absence from the services handed
   * to `docker compose up` is the observable half; the shared computer stays.
   */
  test("false in .env starts no supervisor", async () => {
    const result = await runStart({
      settings: { OPENBOT_ONE_COMPUTER_EACH: "false" },
    });

    expect({ exitCode: result.exitCode, stderr: result.stderr }).toEqual({
      exitCode: 0,
      stderr: "",
    });
    expect(result.dockerLog).toContain(
      "compose up -d --build postgres object-storage agent-computer agent-langgraph-agui",
    );
    expect(result.dockerLog).not.toContain("supervisor");
  });

  test("false in the process environment starts no supervisor either", async () => {
    const result = await runStart({
      settings: { OPENBOT_ONE_COMPUTER_EACH: "true" },
      processEnvironment: { OPENBOT_ONE_COMPUTER_EACH: "false" },
    });

    expect(result.exitCode).toBe(0);
    expect(result.dockerLog).not.toContain("supervisor");
  });

  test("true, or absent, still starts it", async () => {
    for (const omitFromEnv of [[], ["OPENBOT_ONE_COMPUTER_EACH"]] as const) {
      const result = await runStart({ omitFromEnv });

      expect(result.exitCode).toBe(0);
      expect(result.dockerLog).toContain(
        "compose up -d --build postgres object-storage supervisor agent-computer agent-langgraph-agui",
      );
    }
    // Two whole starts, one after the other.
  }, 20_000);
});

describe("start.sh Learning container check", () => {
  /**
   * The server assigns `openbot` once it exists, but its runtime key cannot create it. start.sh asks
   * the setup helper, without a browser or a prompt, to make sure it exists, and relays its last line.
   */
  test.each(["INTELLIGENCE_API_KEY", "CPK_INTELLIGENCE_API_KEY"])(
    "runs the non-interactive check when %s is set",
    async (keyName) => {
      const result = await runStart({
        settings: { [keyName]: "cpk-synthetic" },
      });

      expect(result.exitCode).toBe(0);
      expect(result.stdout).toContain(
        "LEARNING-CHECK scripts/setup-learning.ts --non-interactive",
      );
      expect(result.stdout).not.toContain("noise");
    },
  );

  test.each([
    [
      "a container is named",
      { CPK_INTELLIGENCE_LEARNING_CONTAINER_ID: "mine" },
    ],
    ["it is switched off", { OPENBOT_LEARNING_AUTO_ASSIGN: "false" }],
    ["it is switched off with 0", { OPENBOT_LEARNING_AUTO_ASSIGN: "0" }],
  ])("is skipped when %s", async (_, settings) => {
    const result = await runStart({
      settings: { INTELLIGENCE_API_KEY: "cpk-synthetic", ...settings },
    });

    expect(result.exitCode).toBe(0);
    expect(result.stdout).not.toContain("LEARNING-CHECK");
  });

  test("is skipped without a runtime key", async () => {
    const result = await runStart();

    expect(result.exitCode).toBe(0);
    expect(result.stdout).not.toContain("LEARNING-CHECK");
  });
});

describe("start.sh and the managed Bot", () => {
  /**
   * The managed Bot is the LangGraph harness (agent-langgraph-agui), on whichever provider
   * BOT_PROVIDER names. agent-bot, an OpenAI-only proof of concept, and the TypeScript
   * agent-langgraph were retired, so neither is started or waited for, whichever provider is picked.
   * The TypeScript LangGraph engine (agent-langgraph-ts), which new Bots run on, starts beside the
   * managed Bot, is waited for on its own port, and the server is told where it is.
   */
  test.each([
    ["the default provider", {}],
    [
      "an Anthropic-only selection",
      {
        BOT_PROVIDER: "anthropic",
        ANTHROPIC_API_KEY: "synthetic-anthropic-key",
      },
    ],
  ])("%s starts the harness and no retired Bot", async (_, settings) => {
    const result = await runStart({ settings });
    expect({ exitCode: result.exitCode, stderr: result.stderr }).toEqual({
      exitCode: 0,
      stderr: "",
    });
    expect(result.dockerLog).toContain(
      "compose up -d --build postgres object-storage supervisor agent-computer agent-langgraph-agui agent-langgraph-ts",
    );
    expect(result.dockerLog).not.toMatch(
      /agent-bot|agent-langgraph(?!-agui|-ts)/,
    );
    expect(result.curlLog).toContain("http://127.0.0.1:4201/health");
    expect(result.curlLog).toContain("http://127.0.0.1:4215/health");
    expect(result.curlLog).not.toContain(":4200/health");
    expect(result.stdout).toContain("agent-langgraph-agui ready");
    expect(result.stdout).toContain("agent-langgraph-ts ready");
    expect(result.stdout).not.toMatch(/agent-bot/);
    expect(result.stdout).toContain(
      "managed coworker endpoint: http://127.0.0.1:4201/",
    );
    expect(result.stdout).toContain("Ready. http://localhost:3010");
  });

  test("names the harness's own address when .env names none", async () => {
    const result = await runStart({ omitFromEnv: ["MANAGED_AGENT_AG_UI_URL"] });
    expect(result.exitCode).toBe(0);
    expect(result.stdout).toContain(
      "managed coworker endpoint: http://127.0.0.1:4201/",
    );
  });

  test("startup fails if the managed Bot is unavailable", async () => {
    const result = await runStart({ unavailableHealthPorts: [4201] });
    expect(result.exitCode).toBe(1);
    expect(result.curlLog).toContain("http://127.0.0.1:4201/health");
    expect(result.stdout).toContain("agent-langgraph-agui never became ready");
    expect(result.stdout).not.toContain("Ready. http://localhost:3010");
  });
});

describe("start.sh and the TypeScript LangGraph engine", () => {
  /**
   * Every Bot runs on agent-langgraph-ts, and the server refuses a Bot whose engine it cannot reach
   * rather than run it on its built-in agent. So every edition starts the engine, waits for it on
   * its own port, and tells the server where it is. The personal edition still skips the managed
   * Bot, whose Personal Assistant runs in the server.
   */
  test.each([
    [
      "the team edition",
      {},
      "compose up -d --build postgres object-storage supervisor agent-computer agent-langgraph-agui agent-langgraph-ts tool=",
    ],
    [
      "the personal edition",
      { OPENBOT_EDITION: "personal", OPENBOT_ONE_COMPUTER_EACH: "false" },
      "compose up -d --build postgres object-storage agent-computer agent-langgraph-ts tool=",
    ],
  ])(
    "%s starts it and points the server at it",
    async (edition, settings, up) => {
      const result = await runStart({
        settings,
        omitFromEnv:
          edition === "the personal edition" ? ["MANAGED_AGENT_AG_UI_URL"] : [],
      });

      expect({ exitCode: result.exitCode, stderr: result.stderr }).toEqual({
        exitCode: 0,
        stderr: "",
      });
      expect(result.dockerLog).toContain(up);
      expect(result.curlLog).toContain("http://127.0.0.1:4215/health");
      expect(result.stdout).toContain("agent-langgraph-ts ready");
      // What Compose reads for the server's `LANGGRAPH_TS_AG_UI_URL`, and the file it is handed.
      expect(result.engineSetting).toBe("http://127.0.0.1:4215/");
      expect(
        serverSetting(result.serverEnvironment, "LANGGRAPH_TS_AG_UI_URL"),
      ).toBe("http://127.0.0.1:4215/");
      if (edition === "the personal edition") {
        expect(result.dockerLog).not.toContain("agent-langgraph-agui");
        expect(result.curlLog).not.toContain(":4201/health");
      }
    },
  );

  test("the personal edition stops if the engine never answers", async () => {
    const result = await runStart({
      settings: {
        OPENBOT_EDITION: "personal",
        OPENBOT_ONE_COMPUTER_EACH: "false",
      },
      omitFromEnv: ["MANAGED_AGENT_AG_UI_URL"],
      unavailableHealthPorts: [4215],
    });
    expect(result.exitCode).toBe(1);
    expect(result.stdout).toContain("agent-langgraph-ts never became ready");
    expect(result.stdout).not.toContain("Ready. http://localhost:3010");
  });
});

describe("start.sh and the work the server does itself", () => {
  /**
   * The server applies its own migrations when it starts and does the scheduled work itself.
   * docker-compose.yml still defines `migrate` and `worker`, for one release, and nothing starts
   * them: the start runs no migration step and starts no worker, as a container or on the host, and
   * looks for the migrated tables once the server is up.
   */
  test("runs no migrate step and starts no worker", async () => {
    const result = await runStart();

    expect({ exitCode: result.exitCode, stderr: result.stderr }).toEqual({
      exitCode: 0,
      stderr: "",
    });
    const calls = result.dockerLog.trim().split("\n");
    // Compose is never handed either name: not to pull, run, start or read logs from.
    for (const call of calls.filter((call) => call.startsWith("compose "))) {
      expect(call).not.toMatch(/\b(migrate|worker)\b/);
    }
    expect(calls.filter((call) => call.includes("--no-deps"))).toHaveLength(1);
    expect(result.dockerLog).toContain("compose up -d --no-deps server tool=");
    expect(result.stdout).not.toMatch(/\bworker\b/);
    expect(result.dockerLog.indexOf("to_regclass")).toBeGreaterThan(
      result.dockerLog.indexOf("compose up -d --no-deps server tool="),
    );
    expect(result.stdout).toContain("coworker tables migrated");
    // Nothing of an earlier start's is there to remove.
    expect(result.dockerLog).not.toMatch(/^rm /m);
  });

  /**
   * The server is started with `--no-deps`, so the artifacts bucket set-up docker-compose.yml makes
   * it wait for is not run for it. The start runs it itself, to its end, after the store is up and
   * before the server starts, because the server checks the bucket is versioned as it starts.
   */
  test("sets up the artifacts bucket after the store is up and before the server starts", async () => {
    const result = await runStart();

    expect({ exitCode: result.exitCode, stderr: result.stderr }).toEqual({
      exitCode: 0,
      stderr: "",
    });
    const calls = result.dockerLog.trim().split("\n");
    const services = calls.findIndex((call) =>
      call.startsWith("compose up -d --build postgres object-storage "),
    );
    const bucket = calls.findIndex((call) =>
      call.startsWith("compose run --rm object-storage-init"),
    );
    const server = calls.findIndex((call) =>
      call.startsWith("compose up -d --no-deps server"),
    );
    expect(services).toBeGreaterThanOrEqual(0);
    expect(bucket).toBeGreaterThan(services);
    expect(server).toBeGreaterThan(bucket);
  });

  /**
   * A checkout started before this had a `worker` container. Nothing starts that service now, as
   * docker-compose.yml says on its `x-openbot-scheduled-work` line, so the container would be left
   * running beside a server that does the same work. It is removed, found by this checkout's own
   * Compose project and that one service.
   */
  test("removes the worker container an earlier start left", async () => {
    const result = await runStart({
      processEnvironment: { TEST_OLD_WORKER_CONTAINER: "1" },
    });

    expect(result.exitCode).toBe(0);
    expect(result.dockerLog).toMatch(/^rm -f old-worker-container /m);
    expect(result.dockerLog.match(/^rm /gm)).toHaveLength(1);
    expect(result.stdout).toContain(
      "worker: removed the container an earlier start left",
    );
  });
});

describe("start.sh and a docker-compose.yml from an earlier release", () => {
  /**
   * A docker-compose.yml without the `x-openbot-scheduled-work` line is an earlier release's, where
   * `worker` is a service in use. Its container is not a left-over there and is never removed.
   */
  test("leaves that file's worker container alone", async () => {
    const result = await runStart({
      processEnvironment: { TEST_OLD_WORKER_CONTAINER: "1" },
      composeFile: await readFile(
        "desktop/src-tauri/test-fixtures/compose/docker-compose-v1.0.2.yml",
        "utf8",
      ),
    });

    expect(result.exitCode).toBe(0);
    expect(result.dockerLog).not.toMatch(/^rm /m);
    expect(result.dockerLog).not.toMatch(/^ps -aq /m);
  });
});

describe("start.sh and the OpenBot images", () => {
  /**
   * The server, the computer and the supervisor all run from the
   * published OpenBot images, at the one tag `backend-images.env` names. Compose reads it as
   * OPENBOT_BACKEND_TAG, so every Compose call the script makes is handed it.
   */
  test("runs every Compose service at the tag backend-images.env names", async () => {
    const result = await runStart({ pinnedTag: "sha-from-the-file" });

    expect(result.exitCode).toBe(0);
    const calls = result.dockerLog.trim().split("\n");
    expect(calls.length).toBeGreaterThan(0);
    for (const call of calls) expect(call).toEndWith(" tag=sha-from-the-file");
    expect(result.dockerLog).toContain("compose up -d --no-deps server tool=");
  });

  /**
   * The server is on the Compose network, so the Bots call their tools back at `server:3001` and
   * the supervisor attaches each Bot's computer to that network. Both are told before they start:
   * a container keeps what it was started with.
   */
  test("tells the Bots and the supervisor where the server is before they start", async () => {
    const result = await runStart();

    expect(result.exitCode).toBe(0);
    expect(result.dockerLog).toContain(
      "compose up -d --build postgres object-storage supervisor agent-computer agent-langgraph-agui agent-langgraph-ts tool=http://server:3001/api/agent-tools/call network=openbot_default tag=",
    );
  });

  /**
   * `main` moves with every build, so a checkout of main must run the build that is current, not a
   * copy pulled the week before. Compose's own policy keeps a copy it already has, so start.sh
   * fetches the images itself, before anything starts from them.
   */
  test("fetches the OpenBot images at the tag on every start, before anything starts", async () => {
    const result = await runStart({ pinnedTag: "main" });

    expect(result.exitCode).toBe(0);
    expect(result.stdout).toContain("OpenBot images: main");
    const pull = result.dockerLog.indexOf(
      "compose pull --quiet server supervisor agent-computer policy=always",
    );
    expect(pull).toBeGreaterThan(-1);
    expect(pull).toBeLessThan(
      result.dockerLog.indexOf("compose up -d --build"),
    );
  });

  /**
   * On a fresh clone, Docker Desktop refused the server's container with "bind source path does
   * not exist" for `.openbot`, which was there, and kept refusing until a plain `-v` bind of the
   * folder made it look again. The start makes that bind and starts the server again.
   */
  test("shows Docker the server's .openbot folder when it refuses it, then starts the server", async () => {
    const result = await runStart({
      processEnvironment: { TEST_MOUNT_NOT_SEEN: "1" },
    });

    expect(result.exitCode).toBe(0);
    expect(result.stdout).toContain("/.openbot; showing it the folder");
    expect(result.stdout).toContain("server ready");
    expect(result.dockerLog).toMatch(
      /run --rm -v \S+\/\.openbot:\/openbot --entrypoint true ghcr\.io\/copilotkit\/openbot:sha-pinned-for-the-test /,
    );
    expect(result.dockerLog.match(/compose up -d --no-deps/g)).toHaveLength(2);
  });

  test("any other refusal of the server stops the start at once", async () => {
    const result = await runStart({
      processEnvironment: { TEST_SERVER_FAILS: "1" },
    });

    expect(result.exitCode).toBe(1);
    expect(result.stdout).toContain("The server did not start");
    expect(result.stderr).toContain("no space left on device");
    expect(result.dockerLog.match(/compose up -d --no-deps/g)).toHaveLength(1);
  });

  test("offline, it starts from the copies already on this machine", async () => {
    const result = await runStart({
      processEnvironment: { TEST_PULL_FAILS: "1" },
    });

    expect(result.exitCode).toBe(0);
    expect(result.stdout).toContain(
      "Could not fetch the OpenBot images at sha-pinned-for-the-test",
    );
    expect(result.dockerLog).toContain("compose up -d --no-deps server tool=");
  });

  test("IMAGE_PULL_POLICY=never fetches nothing", async () => {
    const result = await runStart({
      processEnvironment: { IMAGE_PULL_POLICY: "never" },
    });

    expect(result.exitCode).toBe(0);
    expect(result.dockerLog).not.toContain("compose pull");
    expect(result.dockerLog).toContain("compose up -d --no-deps server tool=");
  });

  test("a tag in .env or the environment runs another build", async () => {
    for (const run of [
      { settings: { OPENBOT_BACKEND_TAG: "sha-from-env-file" } },
      { processEnvironment: { OPENBOT_BACKEND_TAG: "sha-from-env-file" } },
    ]) {
      const result = await runStart(run);
      expect(result.exitCode).toBe(0);
      expect(result.dockerLog).toMatch(
        /compose up -d --no-deps server tool=.* tag=sha-from-env-file\n/,
      );
    }
    // Two whole starts, one after the other.
  }, 20_000);

  test("with no tag at all it says so and starts nothing", async () => {
    const result = await runStart({ pinnedTag: "" });

    expect(result.exitCode).toBe(1);
    expect(result.stdout).toContain(
      "backend-images.env names no OPENBOT_BACKEND_TAG",
    );
    expect(result.dockerLog).toBe("");
  });

  /**
   * The server runs in a container, which is handed only what is named for it. It gets `.env` with
   * whatever the environment sets winning, as Bun gave it on the host, and the addresses of what
   * runs on this machine as the container reaches them.
   */
  test("hands the server .env with the environment on top, and this machine's addresses", async () => {
    const result = await runStart({
      settings: {
        OPENAI_BASE_URL: "http://127.0.0.1:46400/v1",
        OPENBOT_LEARNING_AUTO_ASSIGN: "true",
      },
      processEnvironment: {
        OPENBOT_LEARNING_AUTO_ASSIGN: "false",
        OPENBOT_MODEL_CAPABILITIES_URL: "off",
      },
    });

    expect(result.exitCode).toBe(0);
    expect(
      serverSetting(result.serverEnvironment, "OPENBOT_LEARNING_AUTO_ASSIGN"),
    ).toBe("false");
    expect(
      serverSetting(result.serverEnvironment, "OPENBOT_MODEL_CAPABILITIES_URL"),
    ).toBe("off");
    expect(serverSetting(result.serverEnvironment, "MANAGED_AGENT_TOKEN")).toBe(
      "managed-token",
    );
  });

  /*
   * EVERY ENGINE THROUGH THE SERVER'S MODEL GATEWAY, as OpenBot Desktop, the image and the Helm chart
   * run them. FOUND LIVE, 12 Dec 2026: started here, the Pydantic AI Bot called Claude with the key in
   * .env, asked for no prompt cache, and read 0% of its history back on every step of a 15-step job;
   * through the gateway, which marks the cache, every step read the whole step before it back. The
   * gateway's token is generated once and kept; the engines are handed the gateway's addresses on
   * the Compose network, which docker-compose.yml turns into their base URLs and key
   * (tests/compose.test.ts, "points every engine at the model gateway").
   */
  const modelGatewayOf = (said: string | undefined) =>
    Object.fromEntries(
      (said ?? "").split(" ").map((pair) => {
        const at = pair.indexOf("=");
        return [pair.slice(0, at), pair.slice(at + 1)];
      }),
    );

  test("generates the model gateway's token once and points every engine at the gateway", async () => {
    const result = await runStart({ omitFromEnv: ["MODEL_GATEWAY_TOKEN"] });
    expect(result.exitCode).toBe(0);
    const token = /^MODEL_GATEWAY_TOKEN=(.+)$/m.exec(result.envFile)?.[1];
    if (!token) throw new Error(".env holds no MODEL_GATEWAY_TOKEN.");
    expect(token).toMatch(/^[0-9a-f]{64}$/);
    expect(modelGatewayOf(result.modelGateway)).toEqual({
      token,
      gateway: "http://server:3001/api/model-provider",
      openai: "http://server:3001/api/model-provider/v1",
      anthropic: "http://server:3001/api/model-provider/anthropic",
    });
    // The server is given the same token, so the gateway takes it.
    expect(serverSetting(result.serverEnvironment, "MODEL_GATEWAY_TOKEN")).toBe(
      token,
    );
    // And .env keeps the addresses beside the token, so a `docker compose up` by hand later never
    // hands an engine the token with the provider's address, which would refuse it.
    expect(result.envFile).toContain(
      "MODEL_GATEWAY_ANTHROPIC_URL=http://server:3001/api/model-provider/anthropic",
    );
    expect(result.envFile).toContain(
      "MODEL_GATEWAY_OPENAI_URL=http://server:3001/api/model-provider/v1",
    );
    expect(result.envFile).toContain(
      "OPENBOT_MODEL_GATEWAY_URL=http://server:3001/api/model-provider",
    );
  });

  test("keeps a model gateway token and addresses that are already set", async () => {
    const result = await runStart({
      settings: {
        MODEL_GATEWAY_TOKEN: "kept-gateway-token",
        OPENBOT_MODEL_GATEWAY_URL:
          "http://openbot.internal:3001/api/model-provider",
      },
    });
    expect(result.exitCode).toBe(0);
    expect(result.envFile.match(/^MODEL_GATEWAY_TOKEN=/gm)).toHaveLength(1);
    expect(modelGatewayOf(result.modelGateway)).toEqual({
      token: "kept-gateway-token",
      gateway: "http://openbot.internal:3001/api/model-provider",
      openai: "http://openbot.internal:3001/api/model-provider/v1",
      anthropic: "http://openbot.internal:3001/api/model-provider/anthropic",
    });
  });
});
