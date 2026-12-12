/**
 * The model answers the model lock check replays, served by aimock (`@copilotkit/aimock`,
 * CopilotKit's mock LLM server), so no check or test ever calls a model provider.
 *
 * WHY. Until 2026-12-11 the model lock check sent one real request per locked model through every
 * harness image, on pull requests, on main and daily, with the repository's provider keys. On that
 * day it spent about 5,800 Gemini requests on pull requests alone, hit Google's daily quota and
 * turned unrelated pull requests red. A check that calls a provider passes or fails on the
 * provider's quota, credit and uptime, and spends money on every run. No test calls a real model
 * provider now: every model answer a check needs is recorded once, outside CI, by a person with
 * keys, and replayed here.
 *
 * WHAT IS REPLAYED. One fixture per model the lock verifies (shared/model-lock.json), per provider:
 * the provider's real answer to the check's prompt, recorded through aimock's recorder, so the
 * answer is the provider's own words. aimock serves it in the wire format of whichever endpoint the
 * harness's client calls (Chat Completions, Responses, Anthropic Messages, Gemini generateContent,
 * Gemini's OpenAI-compatible endpoint), and keeps that format matched to the real APIs with its own
 * daily drift tests against the providers (https://aimock.copilotkit.dev/drift-detection/). The
 * server runs strict: a request no fixture matches is answered 503 and fails the run, so a client
 * that calls an endpoint or a model nobody recorded is caught, not answered.
 *
 * WHAT A REPLAY PROVES, AND WHAT IT DOES NOT. It proves each harness image starts, reads the
 * provider's address and key as a deployment writes them, sends a well-formed request for every
 * locked model on the path its client picks for that model, and turns the provider's recorded
 * answer into a reply. It does not prove the provider still serves the model today: that is
 * `bun scripts/model-lifecycle.ts` (the providers' published deprecation schedules) and the
 * person who refreshes the lock (docs/releasing.md, "Model lock").
 *
 *   bun scripts/model-replay.ts record --env-file .env [--provider anthropic,...]
 *
 * `record` is the only command that calls a provider, and it refuses to run in CI. It sends the
 * check's prompt once per model the lock verifies, through aimock's recorder, and rewrites
 * scripts/fixtures/model-replay/<provider>.json from the answers.
 */

import {
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
// A type only: aimock is loaded when a replay or a recording starts, so the scripts that import
// this module for its rules (`model-compat.ts harnesses`, `model-lifecycle.ts`) run with no install.
import type { LLMock } from "@copilotkit/aimock";
import type { LockProvider, ModelLock } from "../shared/model-lock";
import { fetchWithRetry } from "./fetch-retry";
import type { ProviderId } from "./model-compat";

const ROOT = join(import.meta.dir, "..");

/** The prompt every replayed run sends, and every fixture is recorded and matched on. */
export const PROMPT = "Reply with the single word OK.";

/** Where the recorded answers live, one file per provider. */
export const REPLAY_DIR = join(ROOT, "scripts/fixtures/model-replay");

/**
 * The key a replayed harness is given. aimock's recorder treats an `sk-aimock-` key as a
 * placeholder, and no provider accepts it, so a harness that dialled a provider directly would be
 * refused rather than answered.
 */
export const REPLAY_KEY = "sk-aimock-replay-not-a-key";

/** The providers a replay serves, as the lock names them. */
export const REPLAYED: readonly LockProvider[] = [
  "openai",
  "anthropic",
  "google",
  "xai",
];

/** One recorded answer: the model, the prompt, and what the provider said. */
export type ReplayFixture = {
  match: { model: string; userMessage: string };
  response: { content: string };
};

/** Every model the lock verifies for one provider, on any engine. */
export function lockedModels(
  lock: ModelLock,
  provider: LockProvider,
): string[] {
  const models = new Set<string>();
  for (const engine of Object.values(lock.engines))
    for (const model of engine.providers[provider]?.verified ?? [])
      models.add(model);
  return [...models].sort();
}

/**
 * Fixtures in the order aimock must try them. aimock matches `model` by prefix (a fixture for
 * `gpt-5.5` also answers `gpt-5.5-pro`) and serves the first match, so a longer ID goes first and
 * every model gets its own recorded answer.
 */
export function orderFixtures(
  fixtures: readonly ReplayFixture[],
): ReplayFixture[] {
  return [...fixtures].sort(
    (a, b) =>
      b.match.model.length - a.match.model.length ||
      a.match.model.localeCompare(b.match.model),
  );
}

/**
 * The fixture a recording keeps for one model: today's answer when the check passes it, else the
 * earlier recording when that one passes, else none (the recording fails for that model).
 *
 * A model asked to reply OK sometimes says something else (gpt-4o on 2026-12-12: "I'm here to help
 * if you need anything!"); recorded as it was, the replay would fail every pull request on it.
 * `passes` is the check's own reading of a reply (`judgeReply` in scripts/model-compat.ts).
 */
export function fixtureToKeep(
  model: string,
  recorded: string,
  earlier: ReplayFixture | undefined,
  passes: (text: string) => boolean,
): ReplayFixture | undefined {
  if (passes(recorded))
    return {
      match: { model, userMessage: PROMPT },
      response: { content: recorded },
    };
  return earlier && passes(earlier.response.content) ? earlier : undefined;
}

/** The models a provider's fixture file answers. */
export function replayedModels(dir: string, provider: LockProvider): string[] {
  const file = join(dir, `${provider}.json`);
  if (!existsSync(file)) return [];
  const { fixtures } = JSON.parse(readFileSync(file, "utf8")) as {
    fixtures: ReplayFixture[];
  };
  return fixtures.map((fixture) => fixture.match.model).sort();
}

/**
 * The environment a harness gets for one provider on a replay: the provider's address pointed at
 * aimock, and a key no provider accepts. These are the variables a deployment writes for a gateway
 * (shared/model-providers.json `base_url_variable`), so the harness takes its ordinary path.
 * `base` is aimock's address as the container reaches it.
 */
export function replayEnv(
  provider: LockProvider,
  credential: string,
  base: string,
): Record<string, string> {
  switch (provider) {
    case "openai":
      return {
        OPENAI_API_KEY: REPLAY_KEY,
        OPENAI_BASE_URL: `${base}/v1`,
        BOT_PROVIDER: "openai",
      };
    case "anthropic":
      return {
        ANTHROPIC_API_KEY: REPLAY_KEY,
        ANTHROPIC_BASE_URL: base,
        BOT_PROVIDER: "anthropic",
      };
    case "google":
      // Antigravity is pinned to Gemini's own API; the others reach Gemini through its
      // OpenAI-compatible endpoint, as the Desktop writes it.
      return credential === "google"
        ? { GOOGLE_API_KEY: REPLAY_KEY, GOOGLE_GENERATIVE_AI_BASE_URL: base }
        : {
            OPENAI_API_KEY: REPLAY_KEY,
            OPENAI_BASE_URL: `${base}/v1beta/openai/`,
            BOT_PROVIDER: "openai",
          };
    case "xai":
      return {
        OPENAI_API_KEY: REPLAY_KEY,
        OPENAI_BASE_URL: `${base}/v1`,
        BOT_PROVIDER: "openai",
      };
    default:
      throw new Error(`No replay for ${provider}`);
  }
}

/**
 * aimock, serving every recorded answer, strict. Listens on every interface so a harness container
 * reaches it at the host's address (`host.docker.internal`, mapped with `--add-host`).
 */
export async function startReplay(dir = REPLAY_DIR): Promise<LLMock> {
  const { LLMock } = await import("@copilotkit/aimock");
  const mock = new LLMock({
    host: "0.0.0.0",
    port: 0,
    strict: true,
    logLevel: "warn",
  });
  for (const provider of REPLAYED) {
    const file = join(dir, `${provider}.json`);
    if (existsSync(file)) mock.loadFixtureFile(file);
  }
  await mock.start();
  return mock;
}

// ---------------------------------------------------------------------------------------------
// Recording, outside CI only.
// ---------------------------------------------------------------------------------------------

/** True in any CI system: GitHub Actions sets both. */
export function inCi(
  env: Record<string, string | undefined> = process.env,
): boolean {
  return ["CI", "GITHUB_ACTIONS"].some((name) => {
    const value = (env[name] ?? "").trim().toLowerCase();
    return value !== "" && value !== "false" && value !== "0";
  });
}

const UPSTREAMS = {
  openai: "https://api.openai.com",
  anthropic: "https://api.anthropic.com",
  gemini: "https://generativelanguage.googleapis.com",
} as const;

/** The request `record` sends for one model, through aimock's recorder at `base`. */
function recordRequest(
  provider: LockProvider,
  model: string,
  key: string,
  base: string,
): { url: string; init: RequestInit } {
  const test = { "x-test-id": `${provider}-${model}` };
  switch (provider) {
    case "openai":
      // The Responses API serves every OpenAI chat model, Responses-only ones included.
      return {
        url: `${base}/v1/responses`,
        init: {
          method: "POST",
          headers: {
            ...test,
            authorization: `Bearer ${key}`,
            "content-type": "application/json",
          },
          body: JSON.stringify({ model, input: PROMPT }),
        },
      };
    case "anthropic":
      return {
        url: `${base}/v1/messages`,
        init: {
          method: "POST",
          headers: {
            ...test,
            "x-api-key": key,
            "anthropic-version": "2023-06-01",
            "content-type": "application/json",
          },
          body: JSON.stringify({
            model,
            max_tokens: 64,
            messages: [{ role: "user", content: PROMPT }],
          }),
        },
      };
    case "google":
      return {
        url: `${base}/v1beta/models/${encodeURIComponent(model)}:generateContent`,
        init: {
          method: "POST",
          headers: {
            ...test,
            "x-goog-api-key": key,
            "content-type": "application/json",
          },
          body: JSON.stringify({
            contents: [{ role: "user", parts: [{ text: PROMPT }] }],
          }),
        },
      };
    default:
      throw new Error(`No recorder for ${provider}`);
  }
}

/** Every fixture file under a directory, recursively. */
function fixtureFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    return statSync(path).isDirectory()
      ? fixtureFiles(path)
      : name.endsWith(".json")
        ? [path]
        : [];
  });
}

/** The text a recorded fixture answered, or undefined when it recorded no text. */
export function recordedText(fixture: {
  response?: { content?: unknown };
}): string | undefined {
  const content = fixture.response?.content;
  return typeof content === "string" && content.trim() ? content : undefined;
}

async function record(argv: string[]): Promise<number> {
  if (inCi()) {
    console.error(
      'model-replay record calls the model providers with real keys, and never runs in CI. Run it on your own machine: docs/releasing.md, "Model lock".',
    );
    return 2;
  }
  let envFile: string | undefined;
  let only: string[] | undefined;
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--env-file") envFile = argv[++i];
    else if (argv[i] === "--provider") only = (argv[++i] ?? "").split(",");
    else throw new Error(`Unknown option ${argv[i]}`);
  }
  // The key names the check has always read (scripts/model-compat.ts PROVIDERS).
  const { readKeys, judgeReply } = await import("./model-compat");
  const keys = readKeys(envFile);
  const lock = JSON.parse(
    readFileSync(join(ROOT, "shared/model-lock.json"), "utf8"),
  ) as ModelLock;
  const scratch = mkdtempSync(join(tmpdir(), "model-replay-"));
  const { LLMock } = await import("@copilotkit/aimock");
  const recorder = new LLMock({ port: 0, logLevel: "warn" });
  recorder.enableRecording({ providers: UPSTREAMS, fixturePath: scratch });
  await recorder.start();
  let failed = 0;
  const seen = new Set<string>();
  try {
    for (const provider of REPLAYED) {
      if (only && !only.includes(provider)) continue;
      // Longest first: the recorder keeps each answer and matches `model` by prefix, so after
      // `claude-fable-5` it would answer `claude-fable-5-1` itself instead of asking the provider.
      const models = orderFixtures(
        lockedModels(lock, provider).map((model) => ({
          match: { model, userMessage: PROMPT },
          response: { content: "" },
        })),
      ).map((fixture) => fixture.match.model);
      if (!models.length) continue;
      // REPLAYED holds only providers with a key of their own; the ChatGPT plan is not one.
      const key = keys.get(provider as ProviderId);
      if (!key) {
        console.error(
          `${provider}: no key, so its ${models.length} fixtures stay as they are.`,
        );
        continue;
      }
      const fixtures: ReplayFixture[] = [];
      // What was recorded before, so a model that answers off-script today keeps its passing answer.
      const file = join(REPLAY_DIR, `${provider}.json`);
      const earlier = new Map(
        (existsSync(file)
          ? (
              JSON.parse(readFileSync(file, "utf8")) as {
                fixtures: ReplayFixture[];
              }
            ).fixtures
          : []
        ).map((fixture) => [fixture.match.model, fixture] as const),
      );
      for (const model of models) {
        const { url, init } = recordRequest(provider, model, key, recorder.url);
        const response = await fetchWithRetry(url, init, {
          timeoutMs: 120_000,
        });
        const text = await response.text();
        // What the recorder wrote for this request: the files that were not there before it.
        const files = fixtureFiles(scratch).filter((file) => !seen.has(file));
        for (const file of files) seen.add(file);
        const recorded = files
          .flatMap(
            (file) =>
              (
                JSON.parse(readFileSync(file, "utf8")) as {
                  fixtures: { response?: { content?: unknown } }[];
                }
              ).fixtures,
          )
          .map(recordedText)
          .find((content) => content !== undefined);
        if (!response.ok || recorded === undefined) {
          failed++;
          console.error(
            `${provider} ${model}: HTTP ${response.status}, nothing recorded: ${text.slice(0, 300).split(key).join("[key]")}`,
          );
          continue;
        }
        const passes = (text: string) => judgeReply(text, "").status === "pass";
        const kept = fixtureToKeep(model, recorded, earlier.get(model), passes);
        if (!kept) {
          failed++;
          console.error(
            `${provider} ${model}: answered ${JSON.stringify(recorded.slice(0, 60))}, not OK; nothing recorded`,
          );
          continue;
        }
        if (kept.response.content !== recorded)
          console.error(
            `${provider} ${model}: answered ${JSON.stringify(recorded.slice(0, 60))}, not OK; kept the earlier recording`,
          );
        fixtures.push(kept);
        console.error(
          `${provider} ${model}: recorded ${JSON.stringify(recorded.slice(0, 40))}`,
        );
      }
      writeFileSync(
        join(REPLAY_DIR, `${provider}.json`),
        `${JSON.stringify({ fixtures: orderFixtures(fixtures) }, null, 2)}\n`,
      );
    }
  } finally {
    await recorder.stop();
    rmSync(scratch, { recursive: true, force: true });
  }
  if (failed)
    console.error(
      `${failed} model(s) the lock verifies answered nothing: the provider refused them to this key. Refresh the lock (docs/releasing.md, "Model lock") before recording again.`,
    );
  return failed ? 1 : 0;
}

if (import.meta.main) {
  const [command, ...rest] = process.argv.slice(2);
  if (command !== "record") {
    console.error(
      "Usage: bun scripts/model-replay.ts record [--env-file .env] [--provider a,b]",
    );
    process.exit(2);
  }
  process.exit(await record(rest));
}
