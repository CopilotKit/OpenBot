/**
 * Records a model provider's real answers into an aimock fixture: once, by hand, outside CI.
 *
 * No test calls a real model provider. A test that holds a provider's own behaviour (a cache read,
 * the exact words of a refusal, how a model's reasoning arrives) replays answers recorded from that
 * provider through aimock (`@copilotkit/aimock`, CopilotKit's mock LLM server), strict, so a request
 * the recording never saw fails instead of reaching anything. This records them:
 *
 *   bun --env-file=.env scripts/record-model-fixtures.ts --provider anthropic \
 *     --fixture agent-langgraph-ts/test/fixtures/aimock/prompt-cache.json [--cwd agent-langgraph-ts] \
 *     -- <the test's own command>
 *
 * It starts aimock in record mode in front of the real provider and runs the test's command with
 * `OPENBOT_AIMOCK_RECORDING` set to aimock's address. The test sends its model calls there instead
 * of to its own replaying aimock, so the same test, unchanged, makes the recording. Every answer is
 * kept as aimock records it (each provider's wire is rebuilt from it on replay, and aimock's own CI
 * checks that rebuild against the real APIs daily). A refusal is kept as the provider sent it,
 * byte for byte, as a raw fixture: aimock's recorder keeps only its message, type and code.
 *
 * The key is read from this process's environment (ANTHROPIC_API_KEY, OPENAI_API_KEY or
 * GEMINI_API_KEY) and added here, between aimock and the provider: neither the test nor the
 * fixture ever holds it, and the fixture is refused if the key appears in it.
 */
import {
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { LLMock } from "@copilotkit/aimock";
import { fetchWithRetry } from "./fetch-retry";
import { inCi } from "./model-replay";

type Provider = "anthropic" | "openai" | "google";

/** Where each provider really is, and how aimock's path maps onto it. */
const UPSTREAMS: Record<
  Provider,
  {
    /** aimock's name for the wire these calls arrive on. */
    record: "anthropic" | "openai";
    base: string;
    /** The provider's own path for one of aimock's. */
    path: (path: string) => string;
    key: string;
    auth: (key: string) => Record<string, string>;
  }
> = {
  anthropic: {
    record: "anthropic",
    base: "https://api.anthropic.com",
    path: (path) => path,
    key: "ANTHROPIC_API_KEY",
    auth: (key) => ({ "x-api-key": key }),
  },
  openai: {
    record: "openai",
    base: "https://api.openai.com",
    path: (path) => path,
    key: "OPENAI_API_KEY",
    auth: (key) => ({ authorization: `Bearer ${key}` }),
  },
  // Google's OpenAI-compatible endpoint: aimock's /v1/chat/completions is its
  // /v1beta/openai/chat/completions.
  google: {
    record: "openai",
    base: "https://generativelanguage.googleapis.com",
    path: (path) => path.replace(/^\/v1\//, "/v1beta/openai/"),
    key: "GEMINI_API_KEY",
    auth: (key) => ({ authorization: `Bearer ${key}` }),
  },
};

/** The wire a refusal came back on, for its raw fixture. */
function wireOf(path: string): string {
  if (path.endsWith("/messages")) return "anthropic";
  if (path.endsWith("/responses")) return "openai-responses";
  return "openai-chat";
}

function parse(argv: string[]) {
  const split = argv.indexOf("--");
  if (split < 0) throw new Error("Give the test's command after --.");
  const flags = argv.slice(0, split);
  const value = (name: string) => {
    const at = flags.indexOf(name);
    return at >= 0 ? flags[at + 1] : undefined;
  };
  const provider = value("--provider") as Provider | undefined;
  const fixture = value("--fixture");
  if (!provider || !(provider in UPSTREAMS))
    throw new Error("--provider is anthropic, openai or google.");
  if (!fixture) throw new Error("--fixture names the fixture file to write.");
  return {
    provider,
    fixture: resolve(fixture),
    cwd: resolve(value("--cwd") ?? "."),
    command: argv.slice(split + 1),
  };
}

if (inCi()) {
  console.error(
    "record-model-fixtures calls a model provider with a real key, and never runs in CI. Run it on your own machine.",
  );
  process.exit(2);
}

const options = parse(process.argv.slice(2));
const upstream = UPSTREAMS[options.provider];
const key = process.env[upstream.key]?.trim();
if (!key) throw new Error(`${upstream.key} is not set.`);

/** Refusals in the order the provider sent them, as it sent them. */
const refusals: { path: string; status: number; body: string }[] = [];

// Between aimock and the provider: adds the key, and keeps every refusal's body.
const relay = Bun.serve({
  hostname: "127.0.0.1",
  port: 0,
  idleTimeout: 255,
  async fetch(request) {
    const path = new URL(request.url).pathname;
    const headers = new Headers(request.headers);
    for (const name of ["host", "content-length", "authorization", "x-api-key"])
      headers.delete(name);
    for (const [name, value] of Object.entries(upstream.auth(key)))
      headers.set(name, value);
    const answer = await fetchWithRetry(
      `${upstream.base}${upstream.path(path)}`,
      {
        method: request.method,
        headers,
        body:
          request.method === "GET" ? undefined : await request.arrayBuffer(),
      },
      { timeoutMs: 240_000 },
    );
    const body = await answer.text();
    if (answer.status >= 400)
      refusals.push({ path, status: answer.status, body });
    return new Response(body, {
      status: answer.status,
      headers: {
        "content-type":
          answer.headers.get("content-type") ?? "application/json",
      },
    });
  },
});

const recorded = mkdtempSync(join(tmpdir(), "aimock-record-"));
const mock = new LLMock({ port: 0, logLevel: "warn" });
mock.enableRecording({
  providers: { [upstream.record]: `http://127.0.0.1:${relay.port}` },
  fixturePath: recorded,
});
await mock.start();

let code = 1;
try {
  const child = Bun.spawn(options.command, {
    cwd: options.cwd,
    env: {
      ...Object.fromEntries(
        Object.entries(process.env).filter(
          ([name]) => !Object.values(UPSTREAMS).some((row) => row.key === name),
        ),
      ),
      OPENBOT_AIMOCK_RECORDING: mock.url,
    },
    stdio: ["inherit", "inherit", "inherit"],
  });
  code = await child.exited;
} finally {
  await mock.stop();
  relay.stop(true);
}

type Entry = { match?: unknown; response: Record<string, unknown> } & Record<
  string,
  unknown
>;
const fixtures: Entry[] = [];
for (const file of readdirSync(recorded, { recursive: true })
  .map(String)
  .filter((name) => name.endsWith(".json"))
  .sort())
  fixtures.push(
    ...(
      JSON.parse(readFileSync(join(recorded, file), "utf8")) as {
        fixtures: Entry[];
      }
    ).fixtures,
  );
rmSync(recorded, { recursive: true, force: true });

// aimock matches `userMessage` as a substring, so a whole pasted chat need not be kept to find it
// again: its opening is enough, and the fixture stays readable.
const KEPT = 300;
for (const entry of fixtures) {
  const match = entry.match as { userMessage?: unknown } | undefined;
  if (typeof match?.userMessage === "string" && match.userMessage.length > KEPT)
    match.userMessage = match.userMessage.slice(0, KEPT);
}

// Each refusal as the provider sent it, in the order it came.
let next = 0;
for (const entry of fixtures) {
  if (!("error" in entry.response)) continue;
  const refusal = refusals[next++];
  if (!refusal)
    throw new Error("aimock recorded a refusal the relay never saw.");
  entry.response = {
    raw: {
      wire: wireOf(refusal.path),
      status: refusal.status,
      json: JSON.parse(refusal.body),
    },
  };
}

const text = `${JSON.stringify({ fixtures }, null, 2)}\n`;
if (text.includes(key))
  throw new Error("The recording holds the key: not written.");
writeFileSync(options.fixture, text);
console.error(
  `Recorded ${fixtures.length} answer(s) from ${options.provider} into ${options.fixture}; the test exited ${code}.`,
);
process.exit(code);
