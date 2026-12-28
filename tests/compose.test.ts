import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  setDefaultTimeout,
  test,
} from "bun:test";
import { execFileSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { parse } from "yaml";

// It starts real processes (scripts/test-timeouts.ts): at least 15 s; its tests need tools a laptop may lack, so it was not timed here, not bun's default 5 s.
setDefaultTimeout(15_000);

function composeFile() {
  return readFileSync(
    join(import.meta.dir, "..", "docker-compose.yml"),
    "utf8",
  );
}

/** The file as Compose reads it before interpolation: every `${...}` is still text. */
function composeServices() {
  return (
    parse(composeFile()) as {
      services: Record<
        string,
        {
          profiles?: string[];
          image?: string;
          build?: { context: string; dockerfile: string };
          entrypoint?: string[];
          command?: string[];
          working_dir?: string;
          env_file?: Array<{ path: string; required: boolean }>;
          environment?: Record<string, string>;
          depends_on?: Record<string, { condition: string }>;
          restart?: string;
          networks?: string[];
          user?: string;
          volumes?: Array<
            | string
            | {
                type: string;
                source: string;
                target: string;
                bind?: { create_host_path?: boolean };
              }
          >;
        }
      >;
    }
  ).services;
}

function runLangGraphAguiModelProbe(
  openaiBaseUrl: string | undefined,
  options: {
    botProvider?: string;
    botModel?: string;
    openaiApiKey?: string;
  } = {},
) {
  const dir = mkdtempSync(join(tmpdir(), "openbot-langgraph-agui-"));
  try {
    writeFileSync(
      join(dir, "ag_ui_langgraph.py"),
      [
        "class LangGraphAgent:",
        "    def __init__(self, **kwargs):",
        "        pass",
        "",
        "def add_langgraph_fastapi_endpoint(**kwargs):",
        "    pass",
        "",
      ].join("\n"),
    );
    writeFileSync(
      join(dir, "probe.py"),
      [
        "import json",
        "import os",
        "import sys",
        "from types import ModuleType",
        "from ag_ui_langgraph import LangGraphAgent",
        // This probe tests provider configuration without framework dependencies.
        // Real tool execution is covered by the Python protocol regressions.
        "tools = ModuleType('src.tool_runtime')",
        "tools.ToolAwareAgent = LangGraphAgent",
        "tools.bind_tools = tools.execute_tools = tools.next_step = lambda *args: None",
        "tools.billing_refusal = tools.provider_message = tools.provider_refusal = lambda *args, **kwargs: None",
        "from types import SimpleNamespace",
        // No run chose a model or effort, so the deployment's own configuration applies.
        "tools.current_tools = lambda: SimpleNamespace(model='', effort='')",
        "tools.model_messages = lambda messages: messages",
        "sys.modules['src.tool_runtime'] = tools",
        // An OpenAI-compatible model is built as `SignedChatOpenAI(model=..., **kwargs)`, which is
        // `init_chat_model`'s own construction for `openai`: stood in for the same way.
        "signatures = ModuleType('src.thought_signatures')",
        "signatures.SignedChatOpenAI = lambda model, **kwargs: {'model': model, 'model_provider': 'openai'}",
        "signatures.is_gemini = lambda model: False",
        "signatures.signed = lambda messages, found: messages",
        "sys.modules['src.thought_signatures'] = signatures",
        "from src import main",
        "chosen = main._model()",
        "print(json.dumps({'base_url': os.environ.get('OPENAI_BASE_URL'), **chosen}))",
        "",
      ].join("\n"),
    );
    mkdirSync(join(dir, "langchain"), { recursive: true });
    writeFileSync(
      join(dir, "langchain", "chat_models.py"),
      [
        // As LangChain's own takes them: the rest go to the model class (max_retries among them).
        "def init_chat_model(model, *, model_provider=None, configurable_fields=None, config_prefix=None, **kwargs):",
        "    return {'model': model, 'model_provider': model_provider}",
        "",
      ].join("\n"),
    );
    writeFileSync(join(dir, "langchain", "__init__.py"), "");
    mkdirSync(join(dir, "fastapi"), { recursive: true });
    writeFileSync(
      join(dir, "fastapi", "__init__.py"),
      [
        "class FastAPI:",
        "    def add_middleware(self, *_args, **_kwargs):",
        "        pass",
        "    def middleware(self, *_args, **_kwargs):",
        "        def decorator(fn):",
        "            return fn",
        "        return decorator",
        "    def get(self, *_args, **_kwargs):",
        "        def decorator(fn):",
        "            return fn",
        "        return decorator",
        "    def post(self, *_args, **_kwargs):",
        "        def decorator(fn):",
        "            return fn",
        "        return decorator",
        "",
        "class Request:",
        "    pass",
        "",
      ].join("\n"),
    );
    writeFileSync(
      join(dir, "fastapi", "responses.py"),
      [
        "class JSONResponse:",
        "    def __init__(self, *args, **kwargs):",
        "        self.args = args",
        "        self.kwargs = kwargs",
        "",
      ].join("\n"),
    );
    mkdirSync(join(dir, "langgraph", "checkpoint"), { recursive: true });
    writeFileSync(
      join(dir, "langgraph", "graph.py"),
      [
        "START = 'start'",
        "END = 'end'",
        "MessagesState = dict",
        "class StateGraph:",
        "    def __init__(self, *_args, **_kwargs):",
        "        pass",
        "    def add_node(self, *_args, **_kwargs):",
        "        pass",
        "    def add_edge(self, *_args, **_kwargs):",
        "        pass",
        "    def add_conditional_edges(self, *_args, **_kwargs):",
        "        pass",
        "    def compile(self, **_kwargs):",
        "        return object()",
        "",
      ].join("\n"),
    );
    writeFileSync(join(dir, "langgraph", "__init__.py"), "");
    writeFileSync(join(dir, "langgraph", "checkpoint", "__init__.py"), "");
    writeFileSync(
      join(dir, "langgraph", "checkpoint", "memory.py"),
      ["class MemorySaver:", "    pass", ""].join("\n"),
    );
    // The ChatGPT plan's model list (`chatgpt_models`) imports httpx at module level. The probe
    // only builds a model, so a stand-in is enough, like the packages above.
    writeFileSync(
      join(dir, "httpx.py"),
      [
        "class AsyncClient:",
        "    def __init__(self, *_args, **_kwargs):",
        "        pass",
        "",
      ].join("\n"),
    );

    const env: NodeJS.ProcessEnv = {
      ...process.env,
      BOT_MODEL: options.botModel ?? "gpt-test",
      OPENAI_API_KEY: options.openaiApiKey ?? "sk-test",
      PYTHONPATH: `${dir}:${join(import.meta.dir, "..", "agent-langgraph-agui")}`,
    };
    delete env.CHATGPT_AUTH_FILE;
    if (options.botProvider !== undefined) {
      env.BOT_PROVIDER = options.botProvider;
    } else {
      delete env.BOT_PROVIDER;
    }
    if (openaiBaseUrl === undefined) {
      delete env.OPENAI_BASE_URL;
    } else {
      env.OPENAI_BASE_URL = openaiBaseUrl;
    }
    const result: {
      base_url: string | null;
      model: string;
      model_provider: string | null;
    } = JSON.parse(
      execFileSync("python3", [join(dir, "probe.py")], {
        env,
        encoding: "utf8",
      }),
    );
    return result;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function runComposeConfig(
  env: Record<string, string>,
  desktop = false,
  userOverride?: string,
) {
  const output = execFileSync(
    "docker",
    [
      "compose",
      ...(desktop
        ? [
            "-f",
            "docker-compose.yml",
            "-f",
            "desktop/src-tauri/telemetry.compose.yml",
            ...(userOverride ? ["-f", userOverride] : []),
            ...([env.COPILOTKIT_TELEMETRY_DISABLED, env.DO_NOT_TRACK].some(
              (value) => value === "1" || value === "true",
            )
              ? ["-f", "desktop/src-tauri/telemetry-disabled.compose.yml"]
              : []),
          ]
        : []),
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
        PATH: process.env.PATH ?? "",
        PICKED_HARNESS_IMAGE: "openbot-agent-langgraph-agui:test",
        ...env,
      },
      encoding: "utf8",
    },
  );
  return JSON.parse(output) as {
    services: Record<
      string,
      {
        image?: string;
        entrypoint?: string[] | null;
        command?: string[] | null;
        working_dir?: string;
        healthcheck?: { disable?: boolean; test?: string[] };
        environment: Record<string, string>;
        extra_hosts?: string[];
        volumes?: Array<{ type: string; source: string; target: string }>;
      }
    >;
  };
}

test("passes desktop identity, metadata and opt-out into the server container", () => {
  const telemetry = {
    CPK_TELEMETRY_ID: "12345678-1234-4123-8123-123456789012",
    COPILOTKIT_TELEMETRY_SAMPLE_RATE: "1",
    COPILOTKIT_TELEMETRY_URL: "http://127.0.0.1:4321/ingest",
    OPENBOT_DISTRIBUTION: "desktop",
    OPENBOT_VERSION: "1.0.0",
    OPENBOT_PLATFORM: "macos",
    OPENBOT_ARCH: "aarch64",
    OPENBOT_OS_VERSION: "26.0",
    OPENBOT_ENGINE: "docker",
    COPILOTKIT_TELEMETRY_DISABLED: "1",
    DO_NOT_TRACK: "1",
    OPENBOT_PRODUCT_TELEMETRY: "0",
  };
  const enterprise = runComposeConfig(telemetry).services;
  for (const key of Object.keys(telemetry)) {
    expect(enterprise.server.environment[key]).toBeUndefined();
  }
  const services = runComposeConfig(
    {
      ...telemetry,
      OPENBOT_ACCOUNT_EMAIL: "synthetic@example.invalid",
      OPENBOT_PROMPT: "synthetic private content",
    },
    true,
  ).services;
  for (const [key, value] of Object.entries(telemetry)) {
    expect(services.server.environment[key]).toBe(value);
    expect(services["agent-computer"].environment[key]).toBeUndefined();
  }
  expect(services.server.environment.OPENBOT_ACCOUNT_EMAIL).toBeUndefined();
  expect(services.server.environment.OPENBOT_PROMPT).toBeUndefined();
  const overlay = parse(
    readFileSync(
      join(import.meta.dir, "../desktop/src-tauri/telemetry.compose.yml"),
      "utf8",
    ),
  );
  expect(Object.keys(overlay.services)).toEqual(["server"]);
  expect(Object.keys(overlay.services.server.environment).sort()).toEqual(
    Object.keys(telemetry).sort(),
  );
  // Telemetry configuration must not change the local server's runtime mode.
  expect(services.server.environment.NODE_ENV).toBe("");
});

test("keeps a server opt-out from the user's Compose override", () => {
  const dir = mkdtempSync(join(tmpdir(), "openbot-telemetry-override-"));
  try {
    const override = join(dir, "custom.yml");
    writeFileSync(
      override,
      'services:\n  server:\n    environment:\n      DO_NOT_TRACK: "1"\n      OPENBOT_PRODUCT_TELEMETRY: "0"\n',
    );
    const env = runComposeConfig(
      { OPENBOT_DISTRIBUTION: "desktop" },
      true,
      override,
    ).services.server.environment;
    expect(env.DO_NOT_TRACK).toBe("1");
    expect(env.OPENBOT_PRODUCT_TELEMETRY).toBe("0");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("native opt-out wins over a Compose override that enables telemetry", () => {
  const dir = mkdtempSync(join(tmpdir(), "openbot-native-opt-out-"));
  try {
    const override = join(dir, "custom.yml");
    writeFileSync(
      override,
      'services:\n  server:\n    environment:\n      DO_NOT_TRACK: "0"\n      COPILOTKIT_TELEMETRY_DISABLED: "0"\n      OPENBOT_PRODUCT_TELEMETRY: "1"\n',
    );
    for (const key of ["DO_NOT_TRACK", "COPILOTKIT_TELEMETRY_DISABLED"]) {
      for (const value of ["true", "1"]) {
        const env = runComposeConfig({ [key]: value }, true, override).services
          .server.environment;
        expect(env.COPILOTKIT_TELEMETRY_DISABLED).toBe("1");
      }
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("leaves optional telemetry settings absent for ordinary Compose startup", () => {
  const env = runComposeConfig({}).services.server.environment;
  for (const key of [
    "CPK_TELEMETRY_ID",
    "COPILOTKIT_TELEMETRY_URL",
    "OPENBOT_DISTRIBUTION",
    "OPENBOT_PRODUCT_TELEMETRY",
    "COPILOTKIT_TELEMETRY_DISABLED",
    "DO_NOT_TRACK",
  ]) {
    expect(env[key] ?? undefined).toBeUndefined();
  }
});

// `docker compose config` pays a one-off cold start on the first call in a process — the Compose
// plugin initialising and resolving every image reference — which is several seconds on a loaded CI
// runner and a fraction of that once warm. A test that happened to be the first to call it was
// eating that cost inside its own 5s timeout and flaking, while every later test ran in well under a
// second. Absorb the cold start once here, under a timeout that has room for it, so no individual
// test carries it.
beforeAll(() => {
  runComposeConfig({});
}, 60_000);

/**
 * Older Compose (v2.24.5, for one) validates every service before it applies profiles, so one
 * service whose image comes out blank fails the whole project, profile or not. The desktop app
 * runs `compose config` before it starts anything, so on those versions Start stopped with
 * "Compose config exited with exit status: 15" whenever no harness was picked.
 *
 * Current Compose applies the same check to every service a profile turns on, so turning them all
 * on with nothing set is how this suite sees what older Compose sees. CI also runs v2.24.5 itself.
 */
test("gives every service a real image when nothing is set, so older Compose reads the file", () => {
  const output = execFileSync(
    "docker",
    [
      "compose",
      "-f",
      "docker-compose.yml",
      "-f",
      "desktop/src-tauri/telemetry.compose.yml",
      "-f",
      "desktop/src-tauri/telemetry-disabled.compose.yml",
      "--env-file",
      "/dev/null",
      "--profile",
      "*",
      "config",
      "--format",
      "json",
    ],
    {
      cwd: join(import.meta.dir, ".."),
      env: { PATH: process.env.PATH ?? "" },
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    },
  );
  const services = (
    JSON.parse(output) as { services: Record<string, { image?: string }> }
  ).services;
  expect(Object.keys(services)).toContain("agent-harness");
  const blank = Object.entries(services)
    .filter(([, service]) => !service.image?.trim())
    .map(([name]) => name);
  expect(blank).toEqual([]);
});

/**
 * SPIRE issued each Bot's computer a workload identity that nothing ever checked, so it went: no
 * service, volume, setting or mount for it, and the supervisor is not told where one would be.
 */
test("runs no SPIRE", () => {
  const services = composeServices();
  const mentions = /spire|spiffe/i;
  expect(Object.keys(services).filter((name) => mentions.test(name))).toEqual(
    [],
  );
  const volumes = Object.keys(
    (parse(composeFile()) as { volumes?: Record<string, unknown> }).volumes ??
      {},
  );
  expect(volumes.filter((name) => mentions.test(name))).toEqual([]);
  for (const [name, service] of Object.entries(services)) {
    const settings = Object.keys(service.environment ?? {});
    const mounts = (service.volumes ?? []).map((volume) =>
      typeof volume === "string" ? volume : volume.source,
    );
    expect({
      name,
      found: [...settings, ...mounts].filter((entry) => mentions.test(entry)),
    }).toEqual({ name, found: [] });
  }
});

/**
 * The managed Bot is the LangGraph harness. agent-bot, a proof of concept that wrote the protocol by
 * hand, and the TypeScript agent-langgraph were retired; the fintech example's Risk Analyst is
 * registered at MANAGED_AGENT_AG_UI_URL, so the address the server is given must name a service
 * this file starts, built from a harness this repository has, on the port its image listens on.
 */
test("runs the LangGraph harness as the managed Bot, and neither retired Bot", () => {
  const services = composeServices();
  // Both names are still in the file for one release, behind a profile nothing turns on, so an app
  // from the release before can read it (tests/older-apps.test.ts). Neither is run: with every
  // profile anything asks for, Compose brings up neither, and neither is built from this tree.
  const run = Object.keys(runComposeConfig({}).services);
  for (const retired of ["agent-bot", "agent-langgraph"]) {
    expect(run).not.toContain(retired);
    expect(services[retired]?.profiles).toEqual(["for-older-apps"]);
    expect(services[retired]?.build).toBeUndefined();
  }
  const address = new URL(
    runComposeConfig({
      MANAGED_AGENT_AG_UI_URL: "http://127.0.0.1:4201/",
    }).services.server.environment.MANAGED_AGENT_AG_UI_URL ?? "",
  );
  const managed = services[address.hostname];
  expect(managed?.build?.dockerfile).toBe("agent-langgraph-agui/Dockerfile");
  const dockerfile = readFileSync(
    join(import.meta.dir, "..", "agent-langgraph-agui", "Dockerfile"),
    "utf8",
  );
  expect(address.port).toBe(/^EXPOSE (\d+)$/m.exec(dockerfile)?.[1]);
});

/**
 * The TypeScript LangGraph engine, the default Bot engine, runs beside the Python one: built from its
 * own folder in a checkout, pulled from the release elsewhere, on the port the engine fixes (4215),
 * and ready when `/health` answers. Nothing gates it behind a profile, as nothing gates the managed
 * Bot, because the server's new Bots run on it.
 */
test("runs the TypeScript LangGraph engine beside the others", () => {
  const services = composeServices();
  const engine = services["agent-langgraph-ts"];
  expect(engine?.build?.dockerfile).toBe("agent-langgraph-ts/Dockerfile");
  expect(engine?.profiles).toBeUndefined();

  const config = runComposeConfig({ MANAGED_AGENT_TOKEN: "synthetic-token" });
  const running = config.services["agent-langgraph-ts"];
  expect(running.environment.MANAGED_AGENT_TOKEN).toBe("synthetic-token");
  expect(running.healthcheck?.test?.join(" ")).toContain(
    "http://127.0.0.1:4215/health",
  );
  expect(composeFile()).toContain(
    // biome-ignore lint/suspicious/noTemplateCurlyInString: the literal `${...}` is the fixture.
    '"127.0.0.1:${LANGGRAPH_TS_PORT:-4215}:4215"',
  );
  // The port its image listens on, as its Dockerfile says.
  const dockerfile = readFileSync(
    join(import.meta.dir, "..", "agent-langgraph-ts", "Dockerfile"),
    "utf8",
  );
  expect(/^EXPOSE (\d+)$/m.exec(dockerfile)?.[1]).toBe("4215");

  // The server finds it by name, on the compose network, when the deployment says it runs.
  const told = runComposeConfig({
    LANGGRAPH_TS_AG_UI_URL: "http://127.0.0.1:4215/",
  });
  expect(told.services.server.environment.LANGGRAPH_TS_AG_UI_URL).toBe(
    "http://agent-langgraph-ts:4215/",
  );
  const untold = runComposeConfig({});
  expect(untold.services.server.environment.LANGGRAPH_TS_AG_UI_URL ?? "").toBe(
    "",
  );
});

/**
 * Every Bot runs on that engine, and the server refuses a Bot it cannot reach the engine for rather
 * than run it on its built-in agent. So the server is always told the engine's name on this network,
 * whatever the deployment sets, as LANGGRAPH_TS_COMPOSE_AG_UI_URL: the address the server tries
 * last, after one an operator names in LANGGRAPH_TS_AG_UI_URL and after a picked harness that is
 * the engine (OpenBot Desktop's, which it starts as `agent-harness`).
 *
 * The engine is under no profile, so a plain `docker compose up` starts it, and the server does not
 * wait on it: OpenBot Desktop starts its services by name from images it pulled, and a dependency
 * would make it start one it never pulled.
 */
test("always names the TypeScript engine to the server, and does not make the server wait for it", () => {
  const services = composeServices();
  expect(services["agent-langgraph-ts"]?.profiles).toBeUndefined();
  expect(services.server?.environment?.LANGGRAPH_TS_COMPOSE_AG_UI_URL).toBe(
    "http://agent-langgraph-ts:4215/",
  );
  const dependsOn: unknown = services.server?.depends_on ?? {};
  const waitsFor = Array.isArray(dependsOn)
    ? dependsOn
    : Object.keys(dependsOn as Record<string, unknown>);
  expect(waitsFor).not.toContain("agent-langgraph-ts");

  for (const env of [
    {},
    { LANGGRAPH_TS_AG_UI_URL: "" },
    { LANGGRAPH_TS_AG_UI_URL: "http://127.0.0.1:4215/" },
    { PICKED_HARNESS_URL: "http://agent-harness:4215/" },
  ]) {
    expect(
      runComposeConfig(env).services.server.environment
        .LANGGRAPH_TS_COMPOSE_AG_UI_URL,
    ).toBe("http://agent-langgraph-ts:4215/");
  }
});

test("tags the TypeScript engine's built image by the stack's project, unless LANGGRAPH_TS_IMAGE names one", () => {
  const image = (env: Record<string, string>) =>
    (
      JSON.parse(
        execFileSync(
          "docker",
          [
            "compose",
            "-p",
            "one",
            "--env-file",
            "/dev/null",
            "config",
            "--format",
            "json",
          ],
          {
            cwd: join(import.meta.dir, ".."),
            env: { PATH: process.env.PATH ?? "", ...env },
            encoding: "utf8",
          },
        ),
      ) as { services: Record<string, { image: string }> }
    ).services["agent-langgraph-ts"].image;
  expect(image({})).toBe("one-agent-langgraph-ts:latest");
  const published = "ghcr.io/copilotkit/openbot-agent-langgraph-ts:v9.9.9";
  expect(image({ LANGGRAPH_TS_IMAGE: published })).toBe(published);
});

/**
 * A ChatGPT plan signed in on a box configured by hand (not OpenBot Desktop's Sign in with ChatGPT,
 * which the server reads itself): its Bot is the TypeScript engine, and LangChain's ChatGPT plan
 * model is Python only, so the Python engine runs beside it holding the plan's token store, and the
 * Bot and the server send the plan's model calls there. The address names that service on the port its image listens
 * on, and the token store reaches it as a folder, because the plan's tokens are renewed in place.
 */
test("runs the ChatGPT plan's model calls through the Python engine, with the token store mounted there", () => {
  const plan = "http://agent-langgraph-agui:4206";
  const config = runComposeConfig({
    CHATGPT_AUTH_FILE: "/root/.langchain/chatgpt-auth.json",
    CHATGPT_PLAN_HARNESS_URL: plan,
    CHATGPT_PLAN_HARNESS_TOKEN: "synthetic-plan-token",
  });
  const python = config.services["agent-langgraph-agui"];
  expect(python.environment.CHATGPT_AUTH_FILE).toBe(
    "/root/.langchain/chatgpt-auth.json",
  );
  expect(python.volumes).toContainEqual(
    expect.objectContaining({ type: "bind", target: "/root/.langchain" }),
  );
  for (const service of ["agent-harness", "agent-langgraph-ts", "server"]) {
    expect(config.services[service].environment).toMatchObject({
      CHATGPT_PLAN_HARNESS_URL: plan,
      CHATGPT_PLAN_HARNESS_TOKEN: "synthetic-plan-token",
    });
  }
  const address = new URL(plan);
  expect(composeServices()[address.hostname]?.build?.dockerfile).toBe(
    "agent-langgraph-agui/Dockerfile",
  );
  const dockerfile = readFileSync(
    join(import.meta.dir, "..", "agent-langgraph-agui", "Dockerfile"),
    "utf8",
  );
  expect(address.port).toBe(/^EXPOSE (\d+)$/m.exec(dockerfile)?.[1]);

  // Any other sign-in: no address, so the Bot calls its provider directly.
  const key = runComposeConfig({ OPENAI_API_KEY: "sk-synthetic" });
  for (const service of ["agent-harness", "agent-langgraph-ts", "server"]) {
    expect(
      key.services[service].environment.CHATGPT_PLAN_HARNESS_URL ?? "",
    ).toBe("");
  }
});

test("provides PostgreSQL with pgvector for local development", () => {
  const compose = composeFile();

  expect(compose).toContain("postgres:");
  expect(compose).toContain("pgvector/pgvector:");
});

/**
 * The database is reached by name on its own network and by nothing on the host. OpenBot Desktop
 * writes POSTGRES_PORT on every installation, so naming a port must not be what publishes one: only
 * the override in docs/configuration.md does, on IPv4 loopback alone.
 */
test("publishes no database port unless an override asks for one", () => {
  const settings = { POSTGRES_PORT: "15432" };
  const ports = (override?: string) =>
    (
      runComposeConfig(settings, override !== undefined, override).services
        .postgres as { ports?: unknown[] }
    ).ports ?? [];
  expect(ports()).toEqual([]);

  const documented =
    /### Connecting to the database[\s\S]*?```yaml\n([\s\S]*?)```/.exec(
      readFileSync(
        join(import.meta.dir, "..", "docs", "configuration.md"),
        "utf8",
      ),
    )?.[1];
  if (!documented) throw new Error("docs/configuration.md shows no override");
  const directory = mkdtempSync(join(tmpdir(), "openbot-database-port-"));
  try {
    const override = join(directory, "docker-compose.override.yml");
    writeFileSync(override, documented);
    expect(ports(override)).toEqual([
      expect.objectContaining({
        host_ip: "127.0.0.1",
        published: "15432",
        target: 5432,
      }),
    ]);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

/**
 * Every published port is settable, and defaults to the number the documentation gives.
 *
 * `scripts/start.sh` reads these same names to decide where to look for each service.
 */
test("publishes every service on a settable port with the documented default", () => {
  const compose = composeFile();

  const published = [
    ["COMPUTER_PORT", "4100", "4100"],
    ["SUPERVISOR_PORT", "4500", "4300"],
    ["LANGGRAPH_PORT", "4201", "4206"],
    ["LANGGRAPH_TS_PORT", "4215", "4215"],
    ["SERVER_PORT", "3001", "3001"],
  ] as const;

  for (const [name, host, container] of published) {
    expect(compose).toContain(`\${${name}:-${host}}:${container}`);
  }
  // One process behind both: the server serves the built app on its own port, unless
  // SERVER_APP_PORT is set empty, which is how scripts/start.sh leaves APP_PORT to the checkout's app.
  // biome-ignore lint/suspicious/noTemplateCurlyInString: the literal `${...}` is the fixture.
  expect(compose).toContain("${SERVER_APP_PORT-${APP_PORT:-3010}}:3001");
});

/**
 * The services that answer to a secret are published to the host's loopback and no further.
 *
 * A published port with no interface in front of it binds every address the host has, so the
 * service answers anything that can route to the machine. That is the wrong default for all of
 * these and worst for the supervisor, which holds the Docker socket: reaching it is root on the
 * host by way of four verbs, and `SUPERVISOR_TOKEN` is a shared secret rather than a network
 * boundary. The computer says the same thing about itself in a comment beside its own port, and
 * this is that reasoning applied to every service that has one.
 *
 * Named ports rather than a blanket rule, so adding a service is a decision about where it should
 * answer rather than something this test quietly grants.
 */
test("publishes every service that holds a secret on loopback only", () => {
  const compose = composeFile();

  for (const name of [
    "SUPERVISOR_PORT",
    "COMPUTER_PORT",
    "LANGGRAPH_PORT",
    "LANGGRAPH_TS_PORT",
    "PICKED_HARNESS_PORT",
    "APP_PORT",
    "SERVER_PORT",
  ]) {
    const published = [
      ...compose.matchAll(
        new RegExp(
          `^\\s*- "([^"\\n]*?)\\$\\{(?:SERVER_APP_PORT-\\$\\{)?${name}:-\\d+\\}\\}?:[^"\\n]+"`,
          "gm",
        ),
      ),
    ];
    expect(published.length).toBeGreaterThan(0);
    for (const mapping of published) {
      expect(["127.0.0.1:", "[::1]:"]).toContain(mapping[1]);
    }
  }
  // The artifacts host's, which has no default port: on 127.0.0.1 alone.
  expect(
    [...compose.matchAll(/^\s*- "([^"\n]*?)\$\{ARTIFACTS_PORT-\}:3001"/gm)].map(
      (mapping) => mapping[1],
    ),
  ).toEqual(["127.0.0.1:"]);
});

/**
 * An artifact's page is served from the artifacts host and framed by the app. OpenBot Desktop gave
 * the server no artifacts host, so every page read "This page can't be shown here". It names
 * ARTIFACTS_PORT, and the file makes the host from it: 127.0.0.1 and that port, published to the
 * same server, so it is another origin than the app's and nothing but this machine can open it.
 * Without ARTIFACTS_PORT (`scripts/start.sh`) there is no artifacts host, as before.
 */
test("serves artifacts from a loopback port of their own where ARTIFACTS_PORT names one", () => {
  type Port = { host_ip?: string; published?: string; target?: number };
  const server = (env: Record<string, string>) =>
    (
      runComposeConfig(env).services as Record<
        string,
        { environment: Record<string, string>; ports?: Port[] }
      >
    ).server;
  const desktop = server({ ARTIFACTS_PORT: "3011", APP_PORT: "3010" });
  expect(desktop?.environment.ARTIFACTS_PUBLIC_HOST).toBe("127.0.0.1:3011");
  expect(
    (desktop?.ports ?? []).filter((port) => port.published === "3011"),
  ).toEqual([
    expect.objectContaining({
      host_ip: "127.0.0.1",
      published: "3011",
      target: 3001,
    }),
  ]);
  const checkout = server({});
  expect(checkout?.environment.ARTIFACTS_PUBLIC_HOST ?? "").toBe("");
});

/**
 * The host reads OPENAI_BASE_URL directly; containers can need a different route to that model.
 * Exercise Compose's nested interpolation so all shipped Bots and the picked harness receive the
 * override when present and keep the host fallback when it is absent or explicitly cleared.
 */
const compatibleEndpointCases: Array<{
  name: string;
  environment: Record<string, string>;
  expected: string;
}> = [
  {
    name: "uses the container override ahead of the host endpoint",
    environment: {
      OPENAI_BASE_URL: "http://127.0.0.1:11434/v1",
      OPENAI_CONTAINER_BASE_URL: "http://model-service:11434/v1",
    },
    expected: "http://model-service:11434/v1",
  },
  {
    name: "uses the host endpoint when the container override is unset",
    environment: { OPENAI_BASE_URL: "https://models.example/v1" },
    expected: "https://models.example/v1",
  },
  {
    name: "uses the host endpoint when the container override is cleared",
    environment: {
      OPENAI_BASE_URL: "https://models.example/v1",
      OPENAI_CONTAINER_BASE_URL: "",
    },
    expected: "https://models.example/v1",
  },
  {
    name: "leaves the endpoint empty when neither route is configured",
    environment: {},
    expected: "",
  },
];

for (const { name, environment, expected } of compatibleEndpointCases) {
  test(`every Bot ${name}`, () => {
    const config = runComposeConfig({
      OPENAI_API_KEY: "synthetic-openai-key",
      ...environment,
    });
    for (const service of [
      "agent-langgraph-agui",
      "agent-langgraph-ts",
      "agent-harness",
    ]) {
      expect(config.services[service].environment.OPENAI_BASE_URL).toBe(
        expected,
      );
    }
  });
}

test("passes every other provider's key and endpoint into the managed Bot and the picked harness", () => {
  const config = runComposeConfig({
    ANTHROPIC_API_KEY: "sk-ant-synthetic",
    ANTHROPIC_BASE_URL: "https://anthropic-gateway.example",
    GOOGLE_API_KEY: "synthetic-google",
    GOOGLE_GENERATIVE_AI_BASE_URL: "https://generativelanguage.example/v1beta",
  });

  // A service either receives the variable or it does not; reading the file's text cannot tell
  // the difference, because any one service declaring it would satisfy a raw `toContain`.
  for (const service of [
    "agent-langgraph-agui",
    "agent-langgraph-ts",
    "agent-harness",
  ]) {
    expect(config.services[service].environment).toMatchObject({
      ANTHROPIC_API_KEY: "sk-ant-synthetic",
      ANTHROPIC_BASE_URL: "https://anthropic-gateway.example",
      GOOGLE_API_KEY: "synthetic-google",
      GOOGLE_GENERATIVE_AI_BASE_URL:
        "https://generativelanguage.example/v1beta",
    });
  }
});

test("normalizes the picked LangGraph harness's blank OpenAI endpoint before model construction", () => {
  expect(runLangGraphAguiModelProbe("").base_url).toBeNull();
  expect(runLangGraphAguiModelProbe("   ").base_url).toBeNull();
  expect(runLangGraphAguiModelProbe("http://127.0.0.1:4310/v1").base_url).toBe(
    "http://127.0.0.1:4310/v1",
  );
});

test("passes the selected Anthropic provider and model into the picked harness", () => {
  const config = runComposeConfig({
    ANTHROPIC_API_KEY: "sk-ant-synthetic",
    ANTHROPIC_BASE_URL: "https://anthropic-gateway.example",
    BOT_PROVIDER: "anthropic",
    BOT_MODEL: "claude-sonnet-4-5",
    OPENAI_API_KEY: "",
  });

  expect(config.services["agent-harness"].environment).toMatchObject({
    ANTHROPIC_API_KEY: "sk-ant-synthetic",
    ANTHROPIC_BASE_URL: "https://anthropic-gateway.example",
    BOT_PROVIDER: "anthropic",
    BOT_MODEL: "claude-sonnet-4-5",
    OPENAI_API_KEY: "",
  });

  expect(
    runLangGraphAguiModelProbe(undefined, {
      botProvider: "anthropic",
      botModel: "claude-sonnet-4-5",
      openaiApiKey: "",
    }),
  ).toMatchObject({
    model: "claude-sonnet-4-5",
    model_provider: "anthropic",
  });

  const openaiConfig = runComposeConfig({
    OPENAI_API_KEY: "sk-openai-synthetic",
    OPENAI_BASE_URL: "https://openai-compatible.example/v1",
  });
  expect(openaiConfig.services["agent-harness"].environment).toMatchObject({
    OPENAI_API_KEY: "sk-openai-synthetic",
    OPENAI_BASE_URL: "https://openai-compatible.example/v1",
    BOT_PROVIDER: "openai",
    // Unset arrives as unset: the server, not a stand-in here, decides the model.
    BOT_MODEL: "",
    ANTHROPIC_API_KEY: "",
    ANTHROPIC_BASE_URL: "",
  });
});

/**
 * The server, the computer and the supervisor are pulled, never built: the published OpenBot
 * images, at the one tag backend-images.env names, read as OPENBOT_BACKEND_TAG. The server and the
 * computer are one image, `openbot`, started with a command each; the supervisor is its own. Each
 * is still overridable by its own setting, which is how OpenBot Desktop pins a release's digests.
 */
test("runs the server and the computer from the one published image, and the supervisor from its own", () => {
  const services = composeServices();
  const images = {
    server: ["openbot", "SERVER_IMAGE"],
    "agent-computer": ["openbot", "COMPUTER_IMAGE"],
    supervisor: ["openbot-supervisor", "SUPERVISOR_IMAGE"],
  } as const;
  for (const [name, [image, variable]] of Object.entries(images)) {
    expect(services[name].build).toBeUndefined();
    expect(services[name].image).toBe(
      `\${${variable}:-ghcr.io/copilotkit/${image}:\${OPENBOT_BACKEND_TAG:-see-backend-images.env}}`,
    );
    expect(services[name].pull_policy).toBe(
      // biome-ignore lint/suspicious/noTemplateCurlyInString: the literal `${...}` is the fixture.
      "${IMAGE_PULL_POLICY:-missing}",
    );
  }
  // Each Bot's computer runs the image the shared one does.
  expect(services.supervisor.environment?.COMPUTER_IMAGE).toBe(
    services["agent-computer"].image,
  );

  const pinned = /^OPENBOT_BACKEND_TAG=(\S+)$/m.exec(
    readFileSync(join(import.meta.dir, "..", "backend-images.env"), "utf8"),
  )?.[1];
  expect(pinned).toMatch(/^[A-Za-z0-9_][A-Za-z0-9._-]{0,127}$/);
  const config = runComposeConfig({ OPENBOT_BACKEND_TAG: pinned ?? "" });
  expect(config.services["agent-computer"].image).toBe(
    `ghcr.io/copilotkit/openbot:${pinned}`,
  );
  expect(config.services.server.image).toBe(
    config.services["agent-computer"].image,
  );
});

/**
 * The OpenBot image started with no command is the whole of OpenBot in one container: a server, a
 * computer beside it and the process that minds them. So every service on it names the executable
 * for the one part it is, as its entrypoint, which is what drops the image's own. Read from what
 * Compose itself resolves, with a release's one pinned image under both settings.
 */
test("starts each service on the OpenBot image as its own part of it, never as the whole image", () => {
  const pinned = `ghcr.io/copilotkit/openbot@sha256:${"1".repeat(64)}`;
  const { services } = runComposeConfig({
    SERVER_IMAGE: pinned,
    COMPUTER_IMAGE: pinned,
  });
  expect(services.server.image).toBe(pinned);
  expect(services["agent-computer"].image).toBe(pinned);
  expect(services.supervisor.environment?.COMPUTER_IMAGE).toBe(pinned);

  // The server's executable and command, in a shell that waits after a refusal (see the test of
  // that shell below).
  expect(services.server.entrypoint?.slice(0, 2)).toEqual(["/bin/sh", "-c"]);
  expect(services.server.entrypoint?.[2]).toContain(
    "\n/app/bin/openbot server &\n",
  );
  expect(services.server.command ?? null).toBeNull();
  expect(services.server.working_dir).toBe("/app/server");
  expect(services["agent-computer"].entrypoint).toEqual([
    "/app/bin/openbot-computer",
  ]);
  expect(services["agent-computer"].command ?? null).toBeNull();
  // The image's own PORT is the server's, so the computer is told its own.
  expect(services["agent-computer"].environment?.PORT).toBe("4100");

  // And each answers for its own health, or says it has none to answer for. The image's own check
  // asks after a server on its port, so a service left with it that is not the server (the worker
  // an app from the release before starts) is unhealthy for ever, and `up --wait` fails on it.
  for (const [name, service] of Object.entries(services)) {
    if (service.image !== pinned) continue;
    const check = service.healthcheck;
    expect({
      name,
      own: check?.disable === true || (check?.test?.length ?? 0) > 0,
    }).toEqual({ name, own: true });
  }

  // Every other service on that image names an executable too.
  for (const [name, service] of Object.entries(services)) {
    if (service.image !== pinned || name === "server") continue;
    expect({ name, entrypoint: service.entrypoint?.[0] }).toEqual({
      name,
      entrypoint:
        name === "agent-computer"
          ? "/app/bin/openbot-computer"
          : "/app/bin/openbot",
    });
  }
});

/**
 * A Bot has a shell in its computer, and the image there now carries the server's executable. What
 * keeps that harmless is that the computer is a container of its own, given only what is written
 * under it: none of the deployment's `.env`, no database address, no key, no licence.
 */
test("gives the computer's container none of the server's settings", () => {
  const secrets = {
    KEY_ENCRYPTION_KEY: "sentinel-key-encryption-key",
    BETTER_AUTH_SECRET: "sentinel-better-auth-secret",
    COPILOTKIT_LICENSE_TOKEN: "sentinel-licence",
    CPK_INTELLIGENCE_API_KEY: "sentinel-project-key",
    INTELLIGENCE_API_KEY: "sentinel-intelligence-key",
    OPENAI_API_KEY: "sentinel-openai-key",
    ANTHROPIC_API_KEY: "sentinel-anthropic-key",
    COMPOSIO_API_KEY: "sentinel-composio-key",
    SUPERVISOR_TOKEN: "sentinel-supervisor-token",
    AGENT_TOOL_TOKEN: "sentinel-agent-tool-token",
    MANAGED_AGENT_TOKEN: "sentinel-managed-agent-token",
  };
  const { services } = runComposeConfig(secrets);
  const computer = JSON.stringify(services["agent-computer"]);
  for (const [name, value] of Object.entries(secrets)) {
    expect(computer).not.toContain(name);
    expect(computer).not.toContain(value);
  }
  expect(computer).not.toContain("DATABASE_URL");
  // The control: the same settings do reach the server.
  const server = JSON.stringify(services.server);
  expect(server).toContain("sentinel-key-encryption-key");
  expect(server).toContain("sentinel-intelligence-key");
  expect(server).toContain("DATABASE_URL");
});

/**
 * The server applies its own migrations when it starts and does its scheduled work itself (firing
 * routines, cleaning up unsent attachments, suspending idle computers). `migrate` and `worker` are
 * still defined, for this one release, so an OpenBot Desktop app from the release before reads the
 * file as current: that app requires a `worker` service and asks for `migrate`'s image by name.
 * Nothing in this release starts either, so nothing waits on one, both sit behind the profile, and
 * neither is handed the secret the worker used to present.
 */
test("still defines migrate and worker for one release, with nothing that waits on either", () => {
  const services = composeServices();

  for (const [name, service] of Object.entries(services)) {
    const waitsOn = Object.keys(service.depends_on ?? {});
    expect({ name, waitsOn }).toEqual({
      name,
      waitsOn: waitsOn.filter(
        (other) => other !== "migrate" && other !== "worker",
      ),
    });
    expect(Object.keys(service.environment ?? {})).not.toContain(
      "WORKER_SHARED_SECRET",
    );
  }
  expect(composeFile()).not.toContain("WORKER_SHARED_SECRET");

  expect(services.worker).toEqual({
    profiles: ["openbot"],
    image: services.server.image,
    // biome-ignore lint/suspicious/noTemplateCurlyInString: the literal `${...}` is the fixture.
    pull_policy: "${IMAGE_PULL_POLICY:-missing}",
    entrypoint: ["/app/bin/openbot"],
    command: ["worker"],
    working_dir: "/app/server",
    healthcheck: { disable: true },
    restart: "unless-stopped",
    networks: ["data"],
  });
  expect(services.migrate).toEqual({
    profiles: ["openbot"],
    image: services.server.image,
    // biome-ignore lint/suspicious/noTemplateCurlyInString: the literal `${...}` is the fixture.
    pull_policy: "${IMAGE_PULL_POLICY:-missing}",
    entrypoint: ["/app/bin/openbot"],
    command: ["migrate"],
    working_dir: "/app/server",
    healthcheck: { disable: true },
    environment: {
      DATABASE_URL:
        // biome-ignore lint/suspicious/noTemplateCurlyInString: the literal `${...}` is the fixture.
        "postgres://openbot:${POSTGRES_PASSWORD:-openbot}@postgres:5432/openbot",
    },
    depends_on: { postgres: { condition: "service_healthy" } },
    restart: "no",
    networks: ["data"],
  });
});

/**
 * The managed Bot is built from the checkout, and a built image's tag is one name on the whole
 * machine. With a single fixed tag, starting one stack moved the tag another stack's Bot was made
 * from. So the tag carries the stack's Compose project name, however the project got it: `-p`,
 * `COMPOSE_PROJECT_NAME`, or the directory the file is in. `LANGGRAPH_IMAGE` still names the image
 * outright, which is how a published one is pinned.
 */
test("tags the managed Bot's built image by the stack's project, unless LANGGRAPH_IMAGE names one", () => {
  const managedBot = (flags: string[], env: Record<string, string>) => {
    const config = JSON.parse(
      execFileSync(
        "docker",
        [
          "compose",
          ...flags,
          "--env-file",
          "/dev/null",
          "config",
          "--format",
          "json",
        ],
        {
          cwd: join(import.meta.dir, ".."),
          env: { PATH: process.env.PATH ?? "", ...env },
          encoding: "utf8",
        },
      ),
    ) as { name: string; services: Record<string, { image: string }> };
    return {
      project: config.name,
      image: config.services["agent-langgraph-agui"].image,
    };
  };

  expect(managedBot(["-p", "one"], {})).toEqual({
    project: "one",
    image: "one-agent-langgraph-agui:latest",
  });
  expect(managedBot([], { COMPOSE_PROJECT_NAME: "two" })).toEqual({
    project: "two",
    image: "two-agent-langgraph-agui:latest",
  });
  // Neither set: the project is named after the directory, and so is the tag.
  const byDirectory = managedBot([], {});
  expect(byDirectory.project).not.toBe("");
  expect(byDirectory.image).toBe(
    `${byDirectory.project}-agent-langgraph-agui:latest`,
  );

  const published = "ghcr.io/copilotkit/openbot-agent-langgraph-agui:v9.9.9";
  expect(managedBot(["-p", "one"], { LANGGRAPH_IMAGE: published }).image).toBe(
    published,
  );
});

/**
 * The server reads no `WORKER_SHARED_SECRET`, so the example files do not offer one to fill in.
 * `scripts/server-env.ts` hands the server's container every setting they list, so a line here
 * would also hand it a setting nothing reads.
 */
test("the example files list no secret for a worker", () => {
  for (const example of [".env.example", ".env.personal.example"]) {
    const text = readFileSync(join(import.meta.dir, "..", example), "utf8");
    expect({
      example,
      listsIt: text.includes("WORKER_SHARED_SECRET"),
    }).toEqual({ example, listsIt: false });
  }
});

/**
 * What tells this file from an earlier release's, in which `worker` and `migrate` are in use: one
 * top-level line. OpenBot Desktop, scripts/start.sh and the updater read it as text, so it is at
 * column 0, once, and Compose (which ignores a top-level `x-` field) still reads the file.
 */
test("says on one top-level line that the server does the scheduled work", () => {
  const marked = composeFile()
    .split("\n")
    .filter((line) => line.startsWith("x-openbot-scheduled-work"));
  expect(marked).toEqual(["x-openbot-scheduled-work: server"]);
  expect(Object.keys(runComposeConfig({}).services)).toContain("server");
});

test("starts the server once PostgreSQL is healthy, because it migrates as it starts", () => {
  const server = composeServices().server;

  expect(server.command).toBeUndefined();
  // And once the artifacts bucket is made and versioned, which it checks as it starts.
  expect(server.depends_on).toEqual({
    postgres: { condition: "service_healthy" },
    "object-storage-init": { condition: "service_completed_successfully" },
  });
});

/**
 * Per-Bot egress reaches the processes that read it.
 *
 * `EGRESS_PROXY_<BOT>` and `EGRESS_PROXY_DEFAULT` are resolved from `process.env` by the computer
 * itself (the computer), and the supervisor forwards every `EGRESS_PROXY` key out
 * of its own environment into each computer it creates (the supervisor). Compose gives a
 * container only what its `environment:` and `env_file:` blocks name, and for a long time neither
 * named these, so an operator who configured a proxy per the documentation got a browser that went
 * out directly and no error saying so.
 *
 * A file rather than `environment:` entries because the names are per-Bot and therefore not knowable
 * here, and a file of its own rather than `.env` because that one holds the deployment's secrets and
 * the browser container is deliberately not given them.
 */
test("carries per-Bot egress into the computer and the supervisor", () => {
  const compose = composeFile();

  // Both halves: the shared computer reads them itself, and the supervisor passes them on.
  const services = compose.split(/^ {2}(?=\S)/m);
  for (const name of ["agent-computer:", "supervisor:"]) {
    const service = services.find((block) => block.startsWith(name));
    expect(service).toBeDefined();
    expect(service).toContain("egress.env");
  }

  // Optional, because a deployment with no proxy is the ordinary case and must still start.
  expect(compose).toContain("required: false");
});

/**
 * The personal edition's one computer is its one person's (scripts/start.sh sets `COMPUTER_PERSON_ID`), so Record runs
 * in their Bots' browsers there. Anywhere else it is unset, and the shared computer stays nobody's.
 */
test("starts the shared computer as one person's only when told whose it is", () => {
  expect(
    runComposeConfig({ COMPUTER_PERSON_ID: "personal" }).services[
      "agent-computer"
    ]?.environment.COMPUTER_PERSON_ID,
  ).toBe("personal");
  expect(
    runComposeConfig({}).services["agent-computer"]?.environment
      .COMPUTER_PERSON_ID,
  ).toBe("");
});

/**
 * The personal edition's one computer runs the person's own browser beside their Bots, which it knows from the edition
 * (agent-computer's person-access.ts): the edition in `.env` has to reach it, as it reaches the server.
 */
/**
 * A Recorder in the shared computer is handed the laptop's loopback addresses for OpenBot and a local gateway, which in
 * that container are the container: OpenBot Desktop names where each is reached instead, and the computer relays them
 * (agent-computer's loopback-relay.ts). The setting, and the host the gateway's relay names, have to reach it.
 */
test("hands the shared computer the loopback addresses it relays, and this machine by name", () => {
  const computer = runComposeConfig({
    COMPUTER_LOOPBACK_RELAYS:
      "3010=server:3001,14401=host.docker.internal:14401",
  }).services["agent-computer"];
  expect(computer?.environment.COMPUTER_LOOPBACK_RELAYS).toBe(
    "3010=server:3001,14401=host.docker.internal:14401",
  );
  expect(computer?.extra_hosts).toEqual(["host.docker.internal=host-gateway"]);
  expect(
    runComposeConfig({}).services["agent-computer"]?.environment
      .COMPUTER_LOOPBACK_RELAYS,
  ).toBe("");
});

/**
 * Each person's computer is made by the supervisor, not by Compose, and Record runs in a Bot's browser there. A
 * recording made on one was never saved from a checkout ("Not saved to your Learning space"): the setting reached the
 * one Compose computer and not the supervisor, which is what tells the computers it makes.
 */
test("hands the supervisor the loopback addresses for the computers it makes", () => {
  expect(
    runComposeConfig({
      COMPUTER_LOOPBACK_RELAYS: "3010=server:3001,3001=server:3001",
    }).services.supervisor?.environment.COMPUTER_LOOPBACK_RELAYS,
  ).toBe("3010=server:3001,3001=server:3001");
  expect(
    runComposeConfig({}).services.supervisor?.environment
      .COMPUTER_LOOPBACK_RELAYS,
  ).toBe("");
});

test("tells the shared computer which edition it runs in", () => {
  expect(
    runComposeConfig({ OPENBOT_EDITION: "personal" }).services["agent-computer"]
      ?.environment.OPENBOT_EDITION,
  ).toBe("personal");
  expect(
    runComposeConfig({}).services["agent-computer"]?.environment
      .OPENBOT_EDITION,
  ).toBe("");
});

test("gives the selected harness the same governed callback as the managed Bot", () => {
  const config = runComposeConfig({
    OPENBOT_TOOL_URL: "http://callback.example/api/agent-tools/call",
    AGENT_TOOL_TOKEN: "synthetic-callback-token",
  });
  for (const service of ["agent-harness", "agent-langgraph-agui"] as const) {
    expect(config.services[service].environment).toMatchObject({
      OPENBOT_TOOL_URL: "http://callback.example/api/agent-tools/call",
      AGENT_TOOL_TOKEN: "synthetic-callback-token",
    });
    expect(config.services[service].extra_hosts).toContain(
      "host.docker.internal=host-gateway",
    );
  }
});

/**
 * The TypeScript engine calls nothing back: every OpenBot tool it calls is handed back over AG-UI,
 * as a Bot somebody connects hands it back, so it holds neither the callback's address nor its
 * secret.
 */
test("gives the TypeScript engine no tool callback", () => {
  const config = runComposeConfig({
    OPENBOT_TOOL_URL: "http://callback.example/api/agent-tools/call",
    AGENT_TOOL_TOKEN: "synthetic-callback-token",
  });
  const environment = config.services["agent-langgraph-ts"].environment;
  expect(environment.OPENBOT_TOOL_URL).toBeUndefined();
  expect(environment.AGENT_TOOL_TOKEN).toBeUndefined();
});

/**
 * Rootless Podman on Linux gives `host-gateway` an address that is not this machine's loopback, where
 * the person's browser and a local Intelligence listen. OpenBot Desktop sets `OPENBOT_HOST_GATEWAY`
 * there, to the address its Podman configuration maps to loopback, and every service that calls the
 * host by name takes it.
 */
test("sends host.docker.internal where OPENBOT_HOST_GATEWAY says", () => {
  const config = runComposeConfig({ OPENBOT_HOST_GATEWAY: "10.0.2.2" });
  for (const service of [
    "server",
    "agent-harness",
    "agent-langgraph-agui",
  ] as const) {
    expect(config.services[service].extra_hosts).toContain(
      "host.docker.internal=10.0.2.2",
    );
  }
});

/**
 * OpenBot's own server, started by name.
 *
 * A plain `docker compose up -d` starts what it always did; `scripts/start.sh` and an installed
 * OpenBot name it. The profile is what keeps it out of the plain run; naming the service is
 * still enough to start it.
 */
test("keeps OpenBot's own server behind a profile, restarted by Docker", () => {
  const server = composeServices().server;

  expect(server.profiles).toEqual(["openbot"]);
  // Restarted by Docker, because nothing on the host is watching it.
  expect(server.restart).toBe("unless-stopped");
});

/**
 * Every address the server is given names a service on its network.
 *
 * `.env` says `127.0.0.1` and `localhost`, which is right for a server on the host and means the
 * container itself inside one. The settings in `environment:` win over that file, so these are what
 * the server actually uses.
 */
test("gives the server container addresses, not the host's loopback", () => {
  const server = composeServices().server;
  const environment = server.environment ?? {};

  expect(server.env_file).toEqual([
    // biome-ignore lint/suspicious/noTemplateCurlyInString: the literal `${...}` is the fixture.
    { path: "${OPENBOT_SERVER_ENV_FILE:-./.env}", required: false },
  ]);
  expect(environment).toMatchObject({
    PORT: "3001",
    SERVER_PORT: "3001",
    DATABASE_URL:
      // biome-ignore lint/suspicious/noTemplateCurlyInString: the literal `${...}` is the fixture.
      "postgres://openbot:${POSTGRES_PASSWORD:-openbot}@postgres:5432/openbot",
    AGENT_COMPUTER_URL: "http://agent-computer:4100",
  });
  for (const [name, value] of Object.entries(environment)) {
    // The artifacts host is the one address here a browser opens, never one the server dials.
    if (name === "ARTIFACTS_PUBLIC_HOST") continue;
    expect(`${name}=${value}`).not.toMatch(/localhost|127\.0\.0\.1|\[::1\]/);
  }
  // Production refuses `AGENT_COMPUTER_ALLOW_PRIVATE_HOSTS`, which a local OpenBot needs.
  expect(environment.NODE_ENV).toBe("");
});

/**
 * The supervisor by name unless the deployment says there is none.
 *
 * Unset is every deployment that predates the setting. Set empty is OpenBot Desktop, which runs the
 * personal edition on one computer, and that edition refuses to start with a supervisor.
 */
test("gives the server the supervisor unless the deployment empties it", () => {
  expect(
    runComposeConfig({}).services.server?.environment.COMPUTER_SUPERVISOR_URL,
  ).toBe("http://supervisor:4300");
  const none = runComposeConfig({ COMPUTER_SUPERVISOR_CONTAINER_URL: "" })
    .services.server?.environment;
  expect(none?.COMPUTER_SUPERVISOR_URL ?? "").toBe("");
  expect(none?.AGENT_COMPUTER_URL).toBe("http://agent-computer:4100");
});

/**
 * The image carries no release version: one image serves as any release of its commit, so the
 * server is told which. By the release an update accepted when it names one, else by the tag the
 * image was pulled by, as the Helm chart does.
 */
test("tells the server the release it runs as: the accepted release, else the image's tag", () => {
  const release = (env: Record<string, string>) =>
    runComposeConfig(env).services.server?.environment.OPENBOT_BUILD_VERSION;
  expect(release({ OPENBOT_BACKEND_TAG: "v1.2.19" })).toBe("v1.2.19");
  expect(
    release({
      OPENBOT_BACKEND_TAG: "v1.2.19",
      OPENBOT_BUILD_VERSION: "v1.2.19-rc.1",
    }),
  ).toBe("v1.2.19-rc.1");
  expect(release({}) ?? "").toBe("");
});

test("tells the server the public commit it is from, which its image does not carry", () => {
  const commit = (env: Record<string, string>) =>
    runComposeConfig(env).services.server?.environment.OPENBOT_BUILD_COMMIT;
  const said = "0123456789abcdef0123456789abcdef01234567";
  // OpenBot Desktop writes it from the release's image list; an update from the accepted release.
  expect(commit({ OPENBOT_BUILD_COMMIT: said })).toBe(said);
  expect(commit({}) ?? "").toBe("");
});

test("puts the server beside the database and the Bots, and nothing a Bot can reach beside the database", () => {
  const services = composeServices();

  expect(services.server.networks).toEqual(["data", "default", "control"]);
  const besideTheDatabase = Object.entries(services)
    .filter(([, service]) => service.networks?.includes("data"))
    .map(([name]) => name);
  // `migrate` and `worker` for this one release, on `data` alone, as they always were. The
  // artifacts store and its bucket's set-up, on `data` alone: a Bot's computer cannot reach them.
  expect(besideTheDatabase.sort()).toEqual([
    "migrate",
    "object-storage",
    "object-storage-init",
    "postgres",
    "server",
    "worker",
  ]);
  for (const name of ["object-storage", "object-storage-init"])
    expect(services[name]?.networks).toEqual(["data"]);
});

/**
 * The supervisor holds the Docker socket, which is root on the host. Every computer is on `default`,
 * the shared one and every per-Bot one the supervisor makes there, and each runs what a Bot's shell
 * asks. So the supervisor is on a network of its own with the server, the one service that calls
 * it, and nothing else is.
 */
test("puts the supervisor on a network with the server alone", () => {
  const services = composeServices();
  expect(services.supervisor.networks).toEqual(["control"]);
  const besideTheSupervisor = Object.entries(services)
    .filter(([, service]) => service.networks?.includes("control"))
    .map(([name]) => name);
  expect(besideTheSupervisor.sort()).toEqual(["server", "supervisor"]);
  // A service with no `networks:` is on `default`, beside the computers, and never on `control`.
  expect(services["agent-computer"].networks).toBeUndefined();
});

/**
 * Each per-Bot computer's token is derived from COMPUTER_TOKEN and whose computer it is, so a
 * fallback printed in this file would let anybody work out every computer's token. Neither token
 * has one: OpenBot Desktop and `scripts/start.sh` mint both, and the computer and the supervisor
 * refuse to start without them. Not `:?` either, which would fail `compose ps`, `logs` and `stop`
 * too, and OpenBot Desktop runs those with no secrets in hand.
 */
test("falls back to no published token, and still reads without one", () => {
  const services = composeServices();
  for (const [name, service] of Object.entries(services))
    for (const [key, value] of Object.entries(service.environment ?? {}))
      if (key.endsWith("_TOKEN"))
        expect({ name, key, published: /openbot-dev-/.test(value) }).toEqual({
          name,
          key,
          published: false,
        });
  for (const [name, key] of [
    ["server", "COMPUTER_TOKEN"],
    ["server", "SUPERVISOR_TOKEN"],
    ["agent-computer", "COMPUTER_TOKEN"],
    ["supervisor", "COMPUTER_TOKEN"],
    ["supervisor", "SUPERVISOR_TOKEN"],
  ] as const)
    expect({ name, value: services[name]?.environment?.[key] }).toEqual({
      name,
      value: `\${${key}:-}`,
    });
  // With neither set, as OpenBot Desktop's `ps` and `stop` run it, Compose still reads the file.
  const resolved = runComposeConfig({}).services;
  expect(resolved.supervisor.environment?.SUPERVISOR_TOKEN ?? "").toBe("");
  expect(resolved["agent-computer"].environment?.COMPUTER_TOKEN ?? "").toBe("");
});

/**
 * Artifacts are kept in a versioned S3-compatible store, never in Postgres. The store runs beside
 * the database with no published port; a one-shot service makes the bucket and switches versioning
 * on, on every start, and the server waits for it; the server is pointed at it with exactly the
 * settings it reads. One set of credentials reaches all three, so the server signs in with the key
 * the store was started with.
 */
test("keeps artifacts in a versioned bucket the server waits for, on a store nothing else reaches", () => {
  const services = composeServices();
  const store = services["object-storage"];
  const init = services["object-storage-init"];
  expect(store?.image).toStartWith(
    "ghcr.io/copilotkit/intelligence/local-object-storage@sha256:",
  );
  expect(init?.image).toStartWith(
    "ghcr.io/copilotkit/intelligence/local-object-storage-init@sha256:",
  );
  expect(store?.volumes).toEqual(["artifacts-data:/data"]);
  expect(
    Object.keys(
      (parse(composeFile()) as { volumes: Record<string, unknown> }).volumes,
    ),
  ).toContain("artifacts-data");
  expect(composeFile()).not.toMatch(/^\s*- "[^"]*:9000"/m);
  const script = init?.command?.join(" ") ?? "";
  expect(script).toContain("mc mb --ignore-existing local/openbot-artifacts");
  expect(script).toContain("mc version enable local/openbot-artifacts");
  expect(init?.depends_on).toEqual({
    "object-storage": { condition: "service_healthy" },
  });
  expect(services.server.depends_on?.["object-storage-init"]).toEqual({
    condition: "service_completed_successfully",
  });

  const config = runComposeConfig({
    OBJECT_STORAGE_ACCESS_KEY: "0123456789abcdef0123",
    OBJECT_STORAGE_SECRET_KEY: "0123456789abcdef0123456789abcdef01234567",
  });
  const rendered = config.services as Record<
    string,
    { environment: Record<string, string>; ports?: unknown[] }
  >;
  expect(rendered["object-storage"]?.ports).toBeUndefined();
  expect(rendered["object-storage-init"]?.ports).toBeUndefined();
  expect(rendered["object-storage"]?.environment).toMatchObject({
    MINIO_ROOT_USER: "0123456789abcdef0123",
    MINIO_ROOT_PASSWORD: "0123456789abcdef0123456789abcdef01234567",
  });
  expect(rendered["object-storage-init"]?.environment).toMatchObject({
    OBJECT_STORAGE_ACCESS_KEY: "0123456789abcdef0123",
    OBJECT_STORAGE_SECRET_KEY: "0123456789abcdef0123456789abcdef01234567",
  });
  const server = rendered.server?.environment ?? {};
  expect(
    Object.fromEntries(
      Object.entries(server).filter(
        ([name]) => name.startsWith("ARTIFACTS_") || name.startsWith("S3_"),
      ),
    ),
  ).toEqual({
    // No artifacts host without ARTIFACTS_PORT (see the test below).
    ARTIFACTS_PUBLIC_HOST: "",
    ARTIFACTS_STORE: "s3",
    ARTIFACTS_BUCKET: "openbot-artifacts",
    ARTIFACTS_PREFIX: "openbot/",
    ARTIFACTS_ENDPOINT: "http://object-storage:9000",
    ARTIFACTS_REGION: "us-east-1",
    ARTIFACTS_FORCE_PATH_STYLE: "true",
    ARTIFACTS_ACCESS_KEY_ID: "0123456789abcdef0123",
    ARTIFACTS_SECRET_ACCESS_KEY: "0123456789abcdef0123456789abcdef01234567",
  });
  // The artifacts store's keys are its own: a deployment's files-store keys don't change them,
  // and Compose hands the files store none of the artifacts store's.
  const ownKeys = runComposeConfig({
    OBJECT_STORAGE_ACCESS_KEY: "0123456789abcdef0123",
    OBJECT_STORAGE_SECRET_KEY: "0123456789abcdef0123456789abcdef01234567",
    S3_ACCESS_KEY_ID: "AKIAFILESSTOREKEY000",
    S3_SECRET_ACCESS_KEY: "files-store-secret",
  }).services.server?.environment;
  expect(ownKeys?.ARTIFACTS_ACCESS_KEY_ID).toBe("0123456789abcdef0123");
  expect(ownKeys?.ARTIFACTS_SECRET_ACCESS_KEY).toBe(
    "0123456789abcdef0123456789abcdef01234567",
  );
  expect(ownKeys?.S3_ACCESS_KEY_ID).toBeUndefined();
  // The store's credentials reach the store, its set-up and the server, and no Bot.
  const holders = Object.entries(rendered)
    .filter(([, service]) =>
      Object.values(service.environment ?? {}).includes(
        "0123456789abcdef0123456789abcdef01234567",
      ),
    )
    .map(([name]) => name)
    .sort();
  expect(holders).toEqual(["object-storage", "object-storage-init", "server"]);
});

test("hands the desktop's host-access token to the server and nothing else", () => {
  const holders = Object.entries(composeServices())
    .filter(([, service]) =>
      Object.keys(service.environment ?? {}).includes(
        "OPENBOT_DESKTOP_HOST_TOKEN",
      ),
    )
    .map(([name]) => name);

  expect(holders).toEqual(["server"]);
});

/**
 * The personal edition only admits requests carrying its install's token. OpenBot Desktop hands it
 * to Compose in its environment and `scripts/start.sh` writes it into `.env`; either way it reaches
 * the server and no other service.
 */
test("hands the install's token to the server and nothing else", () => {
  const holders = Object.entries(composeServices())
    .filter(([, service]) =>
      Object.keys(service.environment ?? {}).includes("OPENBOT_INSTALL_TOKEN"),
    )
    .map(([name]) => name);
  expect(holders).toEqual(["server"]);

  const given = runComposeConfig({
    OPENBOT_INSTALL_TOKEN: "sentinel-install-token",
  }).services.server?.environment;
  expect(given?.OPENBOT_INSTALL_TOKEN).toBe("sentinel-install-token");
  const none = runComposeConfig({}).services.server?.environment;
  expect(none?.OPENBOT_INSTALL_TOKEN ?? "").toBe("");
});

test("addresses the server's Bots and endpoints from inside the network", () => {
  const withBots = runComposeConfig({
    MANAGED_AGENT_AG_UI_URL: "http://127.0.0.1:4201/",
    PICKED_HARNESS_URL: "http://127.0.0.1:4202/run",
    PICKED_HARNESS_CONTAINER_URL: "http://agent-harness:4202/run",
    OPENAI_BASE_URL: "http://127.0.0.1:3001/api/model-provider/v1",
    OPENAI_CONTAINER_BASE_URL:
      "http://host.docker.internal:3001/api/model-provider/v1",
    INTELLIGENCE_GATEWAY_WS_URL: "ws://localhost:14401",
    INTELLIGENCE_CONTAINER_GATEWAY_WS_URL: "ws://host.docker.internal:14401",
    OPENBOT_THIS_MACHINE_CONTAINER_HOST: "host.docker.internal",
  });
  expect(withBots.services.server.environment).toMatchObject({
    // How the server reaches an agent the person registered on their own loopback.
    OPENBOT_THIS_MACHINE_HOST: "host.docker.internal",
    MANAGED_AGENT_AG_UI_URL: "http://agent-langgraph-agui:4206/",
    PICKED_HARNESS_URL: "http://agent-harness:4202/run",
    OPENAI_BASE_URL: "http://host.docker.internal:3001/api/model-provider/v1",
    // The server's own way to the gateway, which it carries the browser's socket to.
    INTELLIGENCE_GATEWAY_WS_URL: "ws://host.docker.internal:14401",
    INTELLIGENCE_GATEWAY_PROXY: "on",
  });
  // One address: nothing the server is given names the gateway's own port on this machine, which
  // is the address a client would otherwise be handed beside OpenBot's.
  expect(
    withBots.services.server.environment.INTELLIGENCE_BROWSER_GATEWAY_WS_URL ??
      "",
  ).toBe("");
  for (const [name, value] of Object.entries(
    withBots.services.server.environment,
  )) {
    expect(`${name}=${value}`).not.toMatch(/(localhost|127\.0\.0\.1):14401/);
  }

  // An Intelligence somewhere else has a host of its own, which the browser reaches itself: the
  // server is given no container address for it and carries nothing.
  const elsewhere = runComposeConfig({
    INTELLIGENCE_GATEWAY_WS_URL: "wss://realtime.intelligence.example",
  });
  expect(elsewhere.services.server.environment).toMatchObject({
    INTELLIGENCE_GATEWAY_WS_URL: "wss://realtime.intelligence.example",
  });
  expect(
    elsewhere.services.server.environment.INTELLIGENCE_GATEWAY_PROXY ?? "",
  ).toBe("");
  expect(
    elsewhere.services.server.environment.INTELLIGENCE_BROWSER_GATEWAY_WS_URL ??
      "",
  ).toBe("");

  // Whoever starts the server may keep the gateway's own address for the browser instead, as
  // `scripts/start.sh` does for a checkout with no public URL: the relay off, said by setting it
  // empty, and the browser's address named.
  const kept = runComposeConfig({
    INTELLIGENCE_GATEWAY_WS_URL: "ws://127.0.0.1:14401",
    INTELLIGENCE_CONTAINER_GATEWAY_WS_URL: "ws://host.docker.internal:14401",
    OPENBOT_GATEWAY_PROXY: "",
    OPENBOT_BROWSER_GATEWAY_WS_URL: "ws://127.0.0.1:14401",
  });
  expect(kept.services.server.environment).toMatchObject({
    INTELLIGENCE_GATEWAY_WS_URL: "ws://host.docker.internal:14401",
    INTELLIGENCE_GATEWAY_PROXY: "",
    INTELLIGENCE_BROWSER_GATEWAY_WS_URL: "ws://127.0.0.1:14401",
  });

  // No managed Bot stays no managed Bot, and a remote harness keeps its own address.
  const without = runComposeConfig({
    MANAGED_AGENT_AG_UI_URL: "",
    PICKED_HARNESS_URL: "https://agents.example/run",
  });
  expect(without.services.server.environment).toMatchObject({
    OPENBOT_THIS_MACHINE_HOST: "",
    MANAGED_AGENT_AG_UI_URL: "",
    PICKED_HARNESS_URL: "https://agents.example/run",
  });
});

/**
 * An xAI or Cloudflare sign-in is a file the server renews itself, so it reaches the container as the
 * folder it sits in: the renewal writes a sibling and renames it over the original.
 */
test("mounts the model sign-in folder into the server, and only there", () => {
  const services = composeServices();
  const server = services.server;

  expect(server.volumes).toContainEqual({
    type: "bind",
    source: "./.openbot",
    target: "/openbot",
    bind: { create_host_path: false },
  });
  expect(server.environment?.OPENBOT_MODEL_OAUTH_FILE).toBe(
    // biome-ignore lint/suspicious/noTemplateCurlyInString: the unexpanded placeholder is what is asserted.
    "${OPENBOT_MODEL_OAUTH_FILE:+/openbot/model-oauth.json}",
  );
  // biome-ignore lint/suspicious/noTemplateCurlyInString: the unexpanded placeholder is what is asserted.
  expect(server.user).toBe("${OPENBOT_SERVER_USER:-1001:1001}");
  for (const [name, service] of Object.entries(services)) {
    if (name === "server") continue;
    expect(JSON.stringify(service.volumes ?? [])).not.toContain(".openbot");
  }
});

/*
 * The Compose computer runs with the same permissions as a per-Bot computer: no new privileges,
 * every capability dropped, and back only the ownership and user/group changes APT and dpkg need.
 * The same list on Docker and on Podman, because both are given it explicitly.
 */
test("the computer has the same permissions as a per-Bot computer", () => {
  const computer = (
    parse(composeFile()) as {
      services: Record<
        string,
        { cap_add?: string[]; cap_drop?: string[]; security_opt?: string[] }
      >;
    }
  ).services["agent-computer"];
  expect(computer?.security_opt).toEqual(["no-new-privileges:true"]);
  expect(computer?.cap_drop).toEqual(["ALL"]);
  expect(computer?.cap_add).toEqual([
    "CHOWN",
    "DAC_OVERRIDE",
    "FOWNER",
    "SETUID",
    "SETGID",
  ]);
});

/*
 * A Bot's shell runs `ping` on its computer, which has no NET_RAW. Every group may open ICMP echo
 * sockets instead, so `ping` works without raw sockets, on Docker and on Podman.
 */
test("the computer lets every group ping without raw sockets", () => {
  const computer = (
    parse(composeFile()) as {
      services: Record<string, { sysctls?: Record<string, string> }>;
    }
  ).services["agent-computer"];
  expect(computer?.sysctls?.["net.ipv4.ping_group_range"]).toBe("0 65535");
});

/*
 * A program in the computer may listen on a port below 1024 with no NET_BIND_SERVICE. Docker sets
 * this by default and Podman does not, so the file sets it for both.
 */
test("the computer lets programs use ports below 1024", () => {
  const computer = (
    parse(composeFile()) as {
      services: Record<string, { sysctls?: Record<string, string> }>;
    }
  ).services["agent-computer"];
  expect(computer?.sysctls?.["net.ipv4.ip_unprivileged_port_start"]).toBe("0");
});

/*
 * The AI connection changes inside the app, with no restart. Engines stop holding provider keys:
 * with the deployment's model gateway token set (OpenBot Desktop mints one), every engine reaches
 * models through the server's gateway, which adds the organisation's live key per request. A
 * ChatGPT plan goes through that gateway too, on the sign-in the server reads. The Claude plan's
 * model calls go to a service of its own, behind a profile, so it can start alone while everything
 * else keeps running.
 */
function runEveryProfileConfig(env: Record<string, string>) {
  const output = execFileSync(
    "docker",
    [
      "compose",
      "--env-file",
      "/dev/null",
      "--profile",
      "*",
      "config",
      "--format",
      "json",
    ],
    {
      cwd: join(import.meta.dir, ".."),
      env: {
        PATH: process.env.PATH ?? "",
        PICKED_HARNESS_IMAGE: "openbot-agent-langgraph-agui:test",
        ...env,
      },
      encoding: "utf8",
    },
  );
  return JSON.parse(output) as {
    services: Record<
      string,
      {
        image?: string;
        profiles?: string[];
        ports?: unknown[];
        healthcheck?: { test?: string[] };
        environment: Record<string, string>;
        volumes?: Array<{
          type: string;
          source: string;
          target: string;
          read_only?: boolean;
          bind?: { create_host_path?: boolean };
        }>;
      }
    >;
  };
}

/** What OpenBot Desktop hands Compose for a running personal edition, the person's keys included. */
const desktopGateway = {
  MODEL_GATEWAY_TOKEN: "sentinel-gateway-token",
  OPENBOT_MODEL_GATEWAY_URL: "http://server:3001/api/model-provider",
  MODEL_GATEWAY_OPENAI_URL: "http://server:3001/api/model-provider/v1",
  MODEL_GATEWAY_ANTHROPIC_URL:
    "http://server:3001/api/model-provider/anthropic",
  // What an earlier release wrote for a Claude plan's own model service, still in an old `.env`.
  CLAUDE_PLAN_HARNESS_URL: "http://agent-claude-plan:4212",
  CLAUDE_PLAN_IMAGE: "openbot-agent-claude-sdk:test",
  // The Sign in with ChatGPT record, which the server reads and renews itself.
  OPENBOT_CHATGPT_SIGN_IN_FILE:
    "/home/someone/OpenBot/.langchain/chatgpt-auth.json",
  // The Claude plan sign-in OpenBot Desktop hands the server.
  OPENBOT_CLAUDE_SIGN_IN_FILE:
    "/home/someone/OpenBot/.openbot/claude-plan-sign-in.json",
  // The person's own keys and plan token, which the server reads only to import the connection.
  OPENAI_API_KEY: "sentinel-openai-key",
  ANTHROPIC_API_KEY: "sentinel-anthropic-key",
  OPENAI_BASE_URL: "https://api.example.test/v1",
  CLAUDE_CODE_OAUTH_TOKEN: "sentinel-claude-plan-token",
};

const providerSecrets = [
  "sentinel-openai-key",
  "sentinel-anthropic-key",
  "sentinel-claude-plan-token",
];

test("points every engine at the model gateway and gives it no provider key", () => {
  const config = runEveryProfileConfig(desktopGateway);
  for (const service of ["agent-harness", "agent-langgraph-agui"]) {
    const environment = config.services[service].environment;
    expect(environment).toMatchObject({
      OPENAI_BASE_URL: "http://server:3001/api/model-provider/v1",
      ANTHROPIC_BASE_URL: "http://server:3001/api/model-provider/anthropic",
      OPENAI_API_KEY: "sentinel-gateway-token",
      ANTHROPIC_API_KEY: "sentinel-gateway-token",
      OPENBOT_MODEL_GATEWAY_URL: "http://server:3001/api/model-provider",
    });
    const given = JSON.stringify(environment);
    for (const secret of providerSecrets) {
      expect(given).not.toContain(secret);
    }
  }
});

test("keeps the provider keys for an engine when no gateway token is set", () => {
  const config = runEveryProfileConfig({
    OPENAI_API_KEY: "sentinel-openai-key",
    ANTHROPIC_API_KEY: "sentinel-anthropic-key",
    OPENAI_BASE_URL: "https://api.example.test/v1",
  });
  expect(config.services["agent-langgraph-agui"].environment).toMatchObject({
    OPENAI_API_KEY: "sentinel-openai-key",
    ANTHROPIC_API_KEY: "sentinel-anthropic-key",
    OPENAI_BASE_URL: "https://api.example.test/v1",
  });
});

test("never hands a plan's sign-in to the picked harness", () => {
  const config = runEveryProfileConfig({
    ...desktopGateway,
    CHATGPT_AUTH_FILE: "/root/.langchain/chatgpt-auth.json",
  });
  const harness = config.services["agent-harness"];
  expect(harness.environment.CLAUDE_CODE_OAUTH_TOKEN ?? "").toBe("");
  expect(harness.environment.CHATGPT_AUTH_FILE ?? "").toBe("");
  expect(JSON.stringify(harness.volumes ?? [])).not.toContain(".langchain");
});

/*
 * A Claude plan has no engine of its own either: every Bot runs on OpenBot's one engine, and the
 * server reads the Claude plan sign-in OpenBot Desktop hands it and calls Claude on the plan through
 * its model gateway. So no profile starts a Claude plan service, and no engine is told an address
 * for one, even where an earlier release's `.env` still names it. The sign-in is in the folder the
 * server already mounts.
 */
test("runs no Claude plan engine of its own: the server reads the sign-in Desktop hands it", () => {
  const config = runEveryProfileConfig(desktopGateway);
  expect(Object.keys(config.services)).not.toContain("agent-claude-plan");
  expect(
    Object.values(config.services).flatMap((service) => service.profiles ?? []),
  ).not.toContain("claude-plan");
  for (const [name, service] of Object.entries(config.services)) {
    expect(
      service.environment?.CLAUDE_PLAN_HARNESS_URL ?? "",
      `${name} is told a Claude plan service`,
    ).toBe("");
  }
  const server = config.services.server;
  expect(server.environment.OPENBOT_CLAUDE_SIGN_IN_FILE).toBe(
    "/openbot/claude-plan-sign-in.json",
  );
  expect(server.volumes).toContainEqual(
    expect.objectContaining({
      type: "bind",
      source: join(import.meta.dir, "..", ".openbot"),
      target: "/openbot",
    }),
  );
  // No sign-in, no file: empty stays empty.
  const none = runEveryProfileConfig({}).services.server.environment;
  expect(none.OPENBOT_CLAUDE_SIGN_IN_FILE ?? "").toBe("");
});

/*
 * A ChatGPT plan has no engine of its own: every Bot runs on OpenBot's one engine, and the server
 * reads OpenBot Desktop's Sign in with ChatGPT record and calls OpenAI's Responses API on the plan
 * through its model gateway. So no profile starts a ChatGPT plan service, and the server is handed
 * the record's folder, read-write, because it renews the token in place (a sibling renamed over the
 * original, with a lock directory beside it). The folder is made when missing, so a launcher that
 * never makes `.langchain` (`scripts/start.sh`, a plain `docker compose up`) still starts the server.
 */
test("runs no ChatGPT plan engine of its own: the server reads the sign-in from the folder it renews it in", () => {
  const config = runEveryProfileConfig(desktopGateway);
  expect(Object.keys(config.services)).not.toContain("agent-chatgpt-plan");
  expect(
    Object.values(config.services).flatMap((service) => service.profiles ?? []),
  ).not.toContain("chatgpt-plan");

  const server = config.services.server;
  expect(server.environment.OPENBOT_CHATGPT_SIGN_IN_FILE).toBe(
    "/openbot-chatgpt/chatgpt-auth.json",
  );
  const mount = server.volumes?.find(
    (volume) => volume.target === "/openbot-chatgpt",
  );
  expect(mount).toMatchObject({
    type: "bind",
    source: join(import.meta.dir, "..", ".langchain"),
  });
  // Made when missing: Compose drops `create_host_path` from what it resolves when it is the default
  // (true), so the file says so outright and the resolved mount never turns it off.
  expect(mount?.bind?.create_host_path).not.toBe(false);
  expect(composeServices().server.volumes).toContainEqual({
    type: "bind",
    source: "./.langchain",
    target: "/openbot-chatgpt",
    bind: { create_host_path: true },
  });
  expect(mount).not.toHaveProperty("read_only", true);
  // The folder, never the file: a single-file mount cannot take a rename over it.
  expect(server.volumes ?? []).not.toContainEqual(
    expect.objectContaining({ target: "/openbot-chatgpt/chatgpt-auth.json" }),
  );

  // No sign-in, no file: empty stays empty.
  const none = runEveryProfileConfig({}).services.server.environment;
  expect(none.OPENBOT_CHATGPT_SIGN_IN_FILE ?? "").toBe("");
});

/*
 * Which computer the mounted sign-in files are on, as OpenBot Desktop hands Compose it at Start: on
 * Windows the mount shows them as 0777, so the server tests their mode only when it is not told
 * `windows` (issue 4383). Started by hand, nothing is said and the test holds.
 */
test("the server is told which computer its mounted sign-in files are on", () => {
  const windows = runEveryProfileConfig({
    ...desktopGateway,
    OPENBOT_HOST_OS: "windows",
  }).services.server.environment;
  expect(windows.OPENBOT_HOST_OS).toBe("windows");
  const byHand = runEveryProfileConfig({}).services.server.environment;
  expect(byHand.OPENBOT_HOST_OS ?? "").toBe("");
});

/**
 * A ChatGPT plan set in `.env` (CHATGPT_AUTH_FILE) names its token store inside the LangGraph
 * harness's container. The server serves that plan through its model gateway itself, so it must
 * read the same store: the harness's `.langchain` folder, mounted into the server at the folder
 * OPENBOT_CHATGPT_AUTH_DIR names, read-write for the renewal by rename, and CHATGPT_AUTH_FILE reaches
 * the server from `.env`.
 */
test("a ChatGPT plan set in .env reaches the server: the harness's token store folder is the server's", () => {
  const services = composeServices();
  const server = services.server;
  const harness = services["agent-langgraph-agui"];
  // biome-ignore lint/suspicious/noTemplateCurlyInString: the unexpanded placeholder is what is asserted.
  expect(harness.environment?.CHATGPT_AUTH_FILE).toBe("${CHATGPT_AUTH_FILE:-}");
  expect(harness.volumes).toContain("./.langchain:/root/.langchain");

  expect(server.env_file).toContainEqual({
    // biome-ignore lint/suspicious/noTemplateCurlyInString: the unexpanded placeholder is what is asserted.
    path: "${OPENBOT_SERVER_ENV_FILE:-./.env}",
    required: false,
  });
  const folder = server.environment?.OPENBOT_CHATGPT_AUTH_DIR;
  expect(folder).toBe("/openbot-chatgpt");
  const mount = (server.volumes ?? []).find(
    (volume) => typeof volume !== "string" && volume.target === folder,
  );
  expect(mount).toMatchObject({ type: "bind", source: "./.langchain" });
  expect(mount).not.toHaveProperty("read_only", true);
});

test("gives the server the gateway token, each plan's sign-in, the connection and the picked harness file", () => {
  const config = runEveryProfileConfig({
    ...desktopGateway,
    OPENBOT_AI_CONNECTION: '{"provider":"anthropic","login":"plan"}',
    OPENBOT_AI_CONNECTION_CHOSEN_AT: "2026-11-17T23:00:00Z",
    OPENBOT_PICKED_HARNESS_FILE:
      "/home/someone/OpenBot/.openbot/picked-harness.json",
  });
  expect(config.services.server.environment).toMatchObject({
    MODEL_GATEWAY_TOKEN: "sentinel-gateway-token",
    CHATGPT_PLAN_HARNESS_URL: "",
    // Inside the ChatGPT sign-in folder the server mounts.
    OPENBOT_CHATGPT_SIGN_IN_FILE: "/openbot-chatgpt/chatgpt-auth.json",
    // Inside the sign-in folder the server already mounts.
    OPENBOT_CLAUDE_SIGN_IN_FILE: "/openbot/claude-plan-sign-in.json",
    OPENBOT_AI_CONNECTION: '{"provider":"anthropic","login":"plan"}',
    OPENBOT_AI_CONNECTION_CHOSEN_AT: "2026-11-17T23:00:00Z",
    // Inside the sign-in folder the server already mounts.
    OPENBOT_PICKED_HARNESS_FILE: "/openbot/picked-harness.json",
  });
  const none = runEveryProfileConfig({}).services.server.environment;
  expect(none.OPENBOT_PICKED_HARNESS_FILE ?? "").toBe("");
  expect(none.MODEL_GATEWAY_TOKEN ?? "").toBe("");
});

test("tells every engine where the model gateway is, and no plan an address of its own", () => {
  const config = runEveryProfileConfig(desktopGateway);
  for (const service of [
    "agent-harness",
    "agent-langgraph-ts",
    "agent-langgraph-agui",
  ]) {
    expect(config.services[service].environment.OPENBOT_MODEL_GATEWAY_URL).toBe(
      "http://server:3001/api/model-provider",
    );
  }
  for (const service of ["agent-harness", "agent-langgraph-ts"]) {
    expect(config.services[service].environment.CLAUDE_PLAN_HARNESS_URL).toBe(
      undefined,
    );
    expect(config.services[service].environment).toMatchObject({
      // A plan's calls go through the model gateway, like a key's: no address of its own.
      CHATGPT_PLAN_HARNESS_URL: "",
      OPENAI_API_KEY: "sentinel-gateway-token",
      ANTHROPIC_API_KEY: "sentinel-gateway-token",
    });
  }
});

test("gives the gateway token to the server and the engines, and to no service a Bot's shell runs in", () => {
  const holders = Object.entries(composeServices())
    .filter(([, service]) =>
      JSON.stringify(service.environment ?? {}).includes("MODEL_GATEWAY_TOKEN"),
    )
    .map(([name]) => name)
    .sort();
  expect(holders).toEqual([
    "agent-harness",
    "agent-langgraph-agui",
    "agent-langgraph-ts",
    "server",
  ]);
});

type HealthCheck = {
  test?: string[];
  interval?: string;
  start_period?: string;
  start_interval?: string;
  retries?: number;
};

/** Each service's healthcheck as written, before Compose interpolates anything. */
function healthChecks(text: string) {
  const parsed = parse(text) as {
    services: Record<string, { healthcheck?: HealthCheck }>;
  };
  return Object.fromEntries(
    Object.entries(parsed.services).map(([name, service]) => [
      name,
      service.healthcheck,
    ]),
  );
}

/** Compose's own escaping undone: `$$` in the file is one `$` in the container. */
function asTheContainerSeesIt(text: string) {
  return text.replaceAll("$$", "$");
}

/**
 * A computer or a supervisor that answers 500 is not healthy. Their checks used to `await fetch` and
 * nothing more, which passes on any answer at all. Run here as the container runs them, against a
 * server that answers 500 and then 200.
 */
test("the server's, computer's and supervisor's health checks fail on an error answer", async () => {
  let status = 500;
  const health = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    fetch: () => new Response("{}", { status }),
  });
  try {
    const checks = healthChecks(composeFile());
    for (const [name, port] of [
      ["server", 3001],
      ["agent-computer", 4100],
      ["supervisor", 4300],
    ] as const) {
      const command = checks[name]?.test ?? [];
      expect(command[0]).toBe("CMD");
      // As the engine runs `CMD`: the words as they are, the first found on PATH, no shell.
      const argv = command
        .slice(1)
        .map((word) =>
          asTheContainerSeesIt(word).replace(
            `127.0.0.1:${port}`,
            `127.0.0.1:${health.port}`,
          ),
        );
      expect(argv.join(" ")).toContain(`127.0.0.1:${health.port}`);
      // Not spawnSync: the answering server is in this process, and must keep running.
      const run = () =>
        Bun.spawn(argv, {
          env: { PATH: `${dirname(process.execPath)}:${process.env.PATH}` },
        }).exited;
      status = 500;
      expect({ name, status, exit: await run() }).toEqual({
        name,
        status,
        exit: 1,
      });
      status = 200;
      expect({ name, status, exit: await run() }).toEqual({
        name,
        status,
        exit: 0,
      });
    }
  } finally {
    health.stop(true);
  }
}, 30_000);

/**
 * Every container health check runs its command directly (`CMD`), never through a shell
 * (`CMD-SHELL`, or a Dockerfile `HEALTHCHECK CMD` with no brackets). A check that runs past its
 * timeout is killed by the engine, and through a shell only the shell is: the command it started is
 * left and handed to the container's PID 1. Postgres, as PID 1, takes such a child that exits with 2
 * or more for a crashed server process and restarts every process (proven on a real container by
 * desktop/src-tauri/src/health_check_tests.rs); a server as PID 1 never reaps it. Every Compose file
 * and Dockerfile in the tree, but the copies of old releases' files kept as test fixtures.
 */
// ci-reads: **/*compose*.yml, **/*compose*.yaml, **/Dockerfile*
test("every health check runs its command directly, never through a shell", () => {
  const root = join(import.meta.dir, "..");
  const tracked = execFileSync("git", ["ls-files"], {
    cwd: root,
    encoding: "utf8",
  })
    .split("\n")
    .filter((path) => !path.startsWith("desktop/src-tauri/test-fixtures/"));
  const composeFiles = tracked.filter((path) =>
    /(^|\/)[^/]*compose[^/]*\.ya?ml$/.test(path),
  );
  expect(composeFiles).toContain("docker-compose.yml");
  const forms: { at: string; form: string }[] = [];
  for (const path of composeFiles) {
    const services =
      (
        parse(readFileSync(join(root, path), "utf8")) as {
          services?: Record<string, { healthcheck?: HealthCheck }>;
        } | null
      )?.services ?? {};
    for (const [name, service] of Object.entries(services)) {
      const form = service?.healthcheck?.test?.[0];
      if (form !== undefined && form !== "NONE")
        forms.push({ at: `${path} ${name}`, form });
    }
  }
  for (const path of tracked.filter((path) =>
    /(^|\/)Dockerfile[^/]*$/.test(path),
  )) {
    const instructions = readFileSync(join(root, path), "utf8").replaceAll(
      /\\\r?\n/g,
      " ",
    );
    for (const [instruction] of instructions.matchAll(
      /^\s*HEALTHCHECK\b.*$/gm,
    )) {
      if (/^\s*HEALTHCHECK\s+NONE\b/.test(instruction)) continue;
      forms.push({
        at: path,
        form: /\sCMD\s+\[/.test(instruction) ? "CMD" : "CMD-SHELL",
      });
    }
  }
  expect(forms.length).toBeGreaterThan(0);
  expect(forms.filter(({ form }) => form !== "CMD")).toEqual([]);
});

/**
 * docker-compose.healthchecks.yml: once a minute after a fast start, laid over this file by
 * `scripts/start.sh` and OpenBot Desktop where the engine runs `start_interval`. Every service it
 * names is one this file checks, so a renamed service cannot drop out of it unnoticed, and every
 * service this file checks with an interpreter is in it.
 */
test("the once-a-minute health checks cover every service checked here, and Compose reads them laid over", () => {
  const base = healthChecks(composeFile());
  const overlay = healthChecks(
    readFileSync(
      join(import.meta.dir, "..", "docker-compose.healthchecks.yml"),
      "utf8",
    ),
  );
  const checked = Object.entries(base)
    .filter(([, check]) => (check?.test?.length ?? 0) > 0)
    .map(([name]) => name)
    .sort();
  expect(Object.keys(overlay).sort()).toEqual(checked);
  for (const [name, check] of Object.entries(overlay))
    expect({ name, ...check }).toEqual({
      name,
      interval: "60s",
      start_period: expect.stringMatching(/^\d+s$/),
      start_interval: "1s",
      retries: 3,
    });

  const resolved = JSON.parse(
    execFileSync(
      "docker",
      [
        "compose",
        "-f",
        "docker-compose.yml",
        "-f",
        "docker-compose.healthchecks.yml",
        "--env-file",
        "/dev/null",
        "--profile",
        "*",
        "config",
        "--format",
        "json",
      ],
      {
        cwd: join(import.meta.dir, ".."),
        env: { PATH: process.env.PATH ?? "" },
        encoding: "utf8",
        stdio: ["ignore", "pipe", "pipe"],
      },
    ),
  ) as {
    services: Record<
      string,
      { healthcheck?: HealthCheck & { test?: string[] } }
    >;
  };
  for (const name of checked) {
    const check = resolved.services[name]?.healthcheck;
    // The test itself is the base file's; only when it runs changes.
    expect({ name, test: check?.test }).toEqual({
      name,
      test: base[name]?.test?.map(asTheContainerSeesIt),
    });
    expect({ name, interval: check?.interval }).toEqual({
      name,
      interval: "1m0s",
    });
    expect({ name, start_interval: check?.start_interval }).toEqual({
      name,
      start_interval: "1s",
    });
  }
});

/**
 * The server exits 78 when it refuses to start, and refuses again until its settings change, so
 * `restart: unless-stopped` used to start it again at once, for ever. The shell around it waits
 * after a 78, passes every other exit straight on, and hands a stop to the server. Run here as the
 * container runs it, with the server stood in for and the wait shortened.
 */
describe("the shell the server runs in", () => {
  // Each test its own directory for the stand-in server, removed after it, in whatever order they run.
  let directory = "";
  let stub = "";
  beforeEach(() => {
    directory = mkdtempSync(join(tmpdir(), "openbot-server-shell-"));
    stub = join(directory, "openbot");
  });
  afterEach(() => rmSync(directory, { recursive: true, force: true }));
  const script = () => {
    const entrypoint = (
      parse(composeFile()) as {
        services: { server: { entrypoint: string[] } };
      }
    ).services.server.entrypoint;
    // The five-minute wait is kept as it is: it outlasts each test here, so a shell that waited
    // where it should not, or a stop that did not end the wait, meets the test's own timeout.
    return asTheContainerSeesIt(entrypoint[2] ?? "").replace(
      "/app/bin/openbot server",
      `${stub} server`,
    );
  };
  const start = (server: string, env: Record<string, string> = {}) => {
    writeFileSync(stub, `#!/bin/sh\n${server}\n`, { mode: 0o755 });
    const shell = Bun.spawn(["sh", "-c", script()], {
      stderr: "pipe",
      env: { ...process.env, ...env },
    });
    const reader = shell.stderr.getReader();
    const decoder = new TextDecoder();
    let said = "";
    return {
      shell,
      /** Reads what the shell writes to stderr until it has said `words`. */
      async until(words: string) {
        while (!said.includes(words)) {
          const { value, done } = await reader.read();
          if (done) throw new Error(`stderr ended without "${words}": ${said}`);
          said += decoder.decode(value, { stream: true });
        }
      },
      /** Everything the shell wrote to stderr, once it has closed it. */
      async all() {
        for (;;) {
          const { value, done } = await reader.read();
          if (done) return said;
          said += decoder.decode(value, { stream: true });
        }
      },
    };
  };
  /** Polls until `parent` has a running `sleep` of its own: the pause it starts in the background. */
  const pausing = async (parent: number) => {
    while (Bun.spawnSync(["pgrep", "-P", String(parent), "sleep"]).exitCode)
      await Bun.sleep(20);
  };

  test("after a refusal it says so and waits, and a stop ends the wait with 78", async () => {
    const run = start('echo "No licence." >&2; exit 78');
    // It says it waits, then starts its five-minute pause: from there it is waiting, not done.
    await run.until("The server refused to start (exit 78)");
    await pausing(run.shell.pid);
    expect(run.shell.exitCode).toBeNull();
    run.shell.kill("SIGTERM");
    expect(await run.shell.exited).toBe(78);
    expect(await run.all()).toContain("No licence.");
  }, 20_000);

  test("passes the server's own clean stop straight on, at once", async () => {
    // At once: a wait here would be a sleep the stand-in `sleep` below never stands in for, and the
    // crash wait it would be starts at a second; the test's own timeout catches a five-minute one.
    const run = start("exit 0");
    expect(await run.shell.exited).toBe(0);
    expect(await run.all()).not.toContain("It starts again");
  }, 20_000);

  /*
   * A crash used to be passed straight on, and the engine started the server again at once: about
   * 130 installs did that every few seconds for days on 7 Dec 2026, each start asking Intelligence
   * for every operation OpenBot calls. Each container (here, its own temporary directory) keeps the
   * wait so far, and `sleep` is stood in for so the waits are read, not waited.
   */
  test("after a crash it waits, longer after each crash that follows a short run, up to a minute, each wait drawn at random", async () => {
    const container = mkdtempSync(join(directory, "container-"));
    const waits = join(container, "waits");
    const sleep = join(container, "bin");
    mkdirSync(sleep);
    writeFileSync(
      join(sleep, "sleep"),
      `#!/bin/sh\necho "$1" >> "${waits}"\n`,
      {
        mode: 0o755,
      },
    );
    const env = { TMPDIR: container, PATH: `${sleep}:${process.env.PATH}` };
    let said = "";
    for (let i = 0; i < 9; i++) {
      const run = start('echo "It broke." >&2; exit 3', env);
      said = await run.all();
      expect(await run.shell.exited).toBe(3);
    }
    // A ceiling that doubles to a minute, each wait between half of it and all of it, at random
    // (equal jitter): every install one outage crashed must not start again on the same beat.
    const ceilings = [1, 2, 4, 8, 16, 32, 60, 60, 60];
    const waited = readFileSync(waits, "utf8").trim().split("\n").map(Number);
    expect(waited).toHaveLength(ceilings.length);
    waited.forEach((wait, index) => {
      const ceiling = ceilings[index] as number;
      expect(wait).toBeGreaterThanOrEqual(ceiling / 2);
      expect(wait).toBeLessThanOrEqual(ceiling);
    });
    // Nine draws all at the bottom or all at the top of their ranges is no draw at all.
    expect(waited.every((wait, index) => wait === ceilings[index])).toBe(false);
    expect(
      waited.every((wait, index) => wait === (ceilings[index] as number) / 2),
    ).toBe(false);
    expect(said).toContain("It broke.");
    expect(said).toMatch(/It starts again in \d+\.\d s\./);

    // A new container starts from a second again.
    const fresh = mkdtempSync(join(directory, "container-"));
    expect(
      await start("exit 3", { TMPDIR: fresh, PATH: env.PATH }).shell.exited,
    ).toBe(3);
    const last = Number(readFileSync(waits, "utf8").trim().split("\n").at(-1));
    expect(last).toBeGreaterThanOrEqual(0.5);
    expect(last).toBeLessThanOrEqual(1);
  }, 30_000);

  test("a stop during the wait after a crash ends it at once", async () => {
    // A container that has crashed before, so the wait (30 to 60 s) outlasts the test's look at it.
    const container = mkdtempSync(join(directory, "container-"));
    writeFileSync(join(container, "openbot-server-backoff"), "30");
    const run = start("exit 3", { TMPDIR: container });
    // It says it waits, then starts its pause: from there it is waiting, not done.
    await run.until("It starts again in ");
    await pausing(run.shell.pid);
    expect(run.shell.exitCode).toBeNull();
    run.shell.kill("SIGTERM");
    expect(await run.shell.exited).toBe(3);
  }, 20_000);

  test("hands a stop to the server, which shuts down as it would on its own", async () => {
    const run = start(
      'trap \'kill "$pause"; echo "stopping cleanly" >&2; exit 0\' TERM; sleep 30 & pause=$!; echo "server up" >&2; wait "$pause"',
    );
    await run.until("server up");
    run.shell.kill("SIGTERM");
    expect(await run.shell.exited).toBe(0);
    expect(await run.all()).toContain("stopping cleanly");
  }, 20_000);
});
