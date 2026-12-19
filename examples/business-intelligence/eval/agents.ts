/**
 * The agents under test, each started on 127.0.0.1 at a free port and stopped by the PID it was
 * started with:
 *
 * - `engine`: OpenBot's built-in engine (agent-langgraph-ts), run with Node as it ships, its model
 *   chosen by BOT_PROVIDER and BOT_MODEL, its key checked from `x-openbot-agent-token`.
 * - `stock`: a Pydantic AI agent whose only instruction is "You are a helpful assistant.", served by
 *   Pydantic AI's own AG-UI adapter with the one setting docs/agent-frameworks.md gives for it
 *   (stock-agent/app.py). It knows nothing about OpenBot.
 */
import { randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import { createServer } from "node:net";
import { join } from "node:path";
import { REPO } from "./from-app";
import type { Endpoint } from "./harness";

export type AgentKind = "engine" | "stock";
export type Provider = "anthropic" | "openai";

export type RunningAgent = {
  kind: AgentKind;
  endpoint: Endpoint;
  pid: number;
  stop: () => Promise<void>;
  log: () => string;
};

/** A free port on 127.0.0.1. */
export function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.unref();
    server.on("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      server.close(() =>
        typeof address === "object" && address
          ? resolve(address.port)
          : reject(new Error("No port.")),
      );
    });
  });
}

const ENGINE_DIR = join(REPO, "agent-langgraph-ts");
const STOCK_DIR = join(import.meta.dir, "..", "stock-agent");

/** Whether each agent can be started here, and why not. */
export function canStart(kind: AgentKind): { ok: boolean; why?: string } {
  if (kind === "engine")
    return existsSync(join(ENGINE_DIR, "node_modules"))
      ? { ok: true }
      : {
          ok: false,
          why: "agent-langgraph-ts has no node_modules (npm ci there)",
        };
  return Bun.which("uv")
    ? { ok: true }
    : { ok: false, why: "uv is not installed" };
}

async function waitForHealth(url: string, pid: number, log: () => string) {
  const deadline = Date.now() + 120_000;
  while (Date.now() < deadline) {
    try {
      const response = await fetch(url, { signal: AbortSignal.timeout(2000) });
      if (response.ok) return;
    } catch {
      // not up yet
    }
    if (!isAlive(pid))
      throw new Error(`The agent exited before it was ready:\n${log()}`);
    await Bun.sleep(300);
  }
  throw new Error(`The agent did not come up at ${url}:\n${log()}`);
}

function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

function spawnLogged(cmd: string[], cwd: string, env: Record<string, string>) {
  let output = "";
  const child = Bun.spawn(cmd, {
    cwd,
    env,
    stdout: "pipe",
    stderr: "pipe",
  });
  const drain = async (stream: ReadableStream<Uint8Array>) => {
    const decoder = new TextDecoder();
    for await (const chunk of stream) {
      output += decoder.decode(chunk);
      if (output.length > 200_000) output = output.slice(-100_000);
    }
  };
  void drain(child.stdout);
  void drain(child.stderr);
  return { child, log: () => output };
}

/** The environment an agent gets: only what it needs, never the rest of this process's. */
function baseEnv(): Record<string, string> {
  const env: Record<string, string> = {};
  for (const name of ["PATH", "HOME", "TMPDIR", "LANG"])
    if (process.env[name]) env[name] = process.env[name] as string;
  return env;
}

export type StartOptions = {
  provider: Provider;
  model: string;
  /** The model API's address, for a fake model; the provider's own when absent. */
  baseUrl?: string;
  /** The key; read from the environment when absent. */
  apiKey?: string;
};

function keyFor(options: StartOptions): string {
  const name =
    options.provider === "anthropic" ? "ANTHROPIC_API_KEY" : "OPENAI_API_KEY";
  const key = options.apiKey ?? process.env[name];
  if (!key) throw new Error(`${name} is not set.`);
  return key;
}

export async function startAgent(
  kind: AgentKind,
  options: StartOptions,
): Promise<RunningAgent> {
  const port = await freePort();
  const key = keyFor(options);
  if (kind === "engine") {
    const token = randomBytes(24).toString("hex");
    const env = {
      ...baseEnv(),
      PORT: String(port),
      MANAGED_AGENT_TOKEN: token,
      BOT_PROVIDER: options.provider,
      BOT_MODEL: options.model,
      ...(options.provider === "anthropic"
        ? {
            ANTHROPIC_API_KEY: key,
            ...(options.baseUrl ? { ANTHROPIC_BASE_URL: options.baseUrl } : {}),
          }
        : {
            OPENAI_API_KEY: key,
            ...(options.baseUrl ? { OPENAI_BASE_URL: options.baseUrl } : {}),
          }),
    };
    const { child, log } = spawnLogged(
      ["node", "src/main.ts"],
      ENGINE_DIR,
      env,
    );
    try {
      await waitForHealth(`http://127.0.0.1:${port}/health`, child.pid, log);
    } catch (error) {
      child.kill();
      throw error;
    }
    return {
      kind,
      pid: child.pid,
      endpoint: {
        url: `http://127.0.0.1:${port}/`,
        headers: { "x-openbot-agent-token": token },
      },
      log,
      stop: async () => {
        child.kill("SIGTERM");
        await child.exited;
      },
    };
  }

  const prefix = options.provider === "anthropic" ? "anthropic" : "openai";
  const env = {
    ...baseEnv(),
    BOT_MODEL: `${prefix}:${options.model}`,
    ...(options.provider === "anthropic"
      ? {
          ANTHROPIC_API_KEY: key,
          ...(options.baseUrl ? { ANTHROPIC_BASE_URL: options.baseUrl } : {}),
        }
      : {
          OPENAI_API_KEY: key,
          ...(options.baseUrl ? { OPENAI_BASE_URL: options.baseUrl } : {}),
        }),
  };
  // Synced once, then Python itself is started, so the PID stopped is the server's own.
  const sync = Bun.spawnSync(["uv", "sync", "--quiet", "--frozen"], {
    cwd: STOCK_DIR,
    env: baseEnv(),
  });
  if (sync.exitCode !== 0)
    throw new Error(`uv sync failed: ${sync.stderr.toString()}`);
  const { child, log } = spawnLogged(
    [
      join(STOCK_DIR, ".venv", "bin", "python"),
      "app.py",
      "--port",
      String(port),
    ],
    STOCK_DIR,
    env,
  );
  try {
    await waitForHealth(`http://127.0.0.1:${port}/health`, child.pid, log);
  } catch (error) {
    child.kill();
    throw error;
  }
  return {
    kind,
    pid: child.pid,
    endpoint: { url: `http://127.0.0.1:${port}/ag-ui` },
    log,
    stop: async () => {
      child.kill("SIGTERM");
      await child.exited;
    },
  };
}
