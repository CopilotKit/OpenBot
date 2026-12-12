/**
 * No test, check or workflow calls a real model provider (David, 2026-12-11: "an actual mistake").
 *
 * On 2026-12-11 the model checks spent the CI Gemini key's daily quota on pull requests (about
 * 5,800 requests in a day), and unrelated pull requests went red on Google's limit. A check that
 * calls a provider passes or fails on the provider's quota, credit and uptime, and spends money on
 * every run. Every model answer a check needs is now recorded once, outside CI, and replayed by
 * aimock (scripts/model-replay.ts); the catalogues the lifecycle check reads are recorded the same
 * way (scripts/model-lifecycle.ts `record`).
 *
 * This holds it:
 *  - no workflow or composite action reads a model provider's key, or names a provider's API host;
 *  - no test opts into calling a provider: no `*.live.test.*` / `*_live.py` file, and no
 *    `OPENBOT_LIVE_*` switch that names a provider, a model or a plan sign-in;
 *  - the commands that do call providers (recording, `--live`) refuse to run in CI;
 *  - the replay answers every model the lock verifies, in each provider's wire format, and refuses
 *    (503) anything nobody recorded.
 */

import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { ModelLock } from "../shared/model-lock";
import {
  lockedModels,
  PROMPT,
  REPLAY_DIR,
  REPLAY_KEY,
  REPLAYED,
  replayedModels,
  startReplay,
} from "./model-replay";

// It starts processes and an aimock server; the slowest test takes about 3 seconds.
setDefaultTimeout(15_000);

const ROOT = join(import.meta.dir, "..");
const SELF = "scripts/no-live-model-providers.test.ts";

function tracked(...patterns: string[]): string[] {
  const listed = Bun.spawnSync(["git", "ls-files", "-z", "--", ...patterns], {
    cwd: ROOT,
  });
  return listed.stdout.toString().split("\0").filter(Boolean);
}

/** A secret or variable that holds a model provider's key, by the names providers and SDKs use. */
const PROVIDER_KEY =
  /\b(?:secrets|vars)\.([A-Z0-9_]*(?:OPENAI|ANTHROPIC|CLAUDE|GEMINI|GOOGLE_API|GOOGLE_GENERATIVE|XAI|GROK|OPENROUTER|GROQ|MISTRAL|DEEPSEEK|COHERE|TOGETHER|FIREWORKS|PERPLEXITY|CODEX|BEDROCK)[A-Z0-9_]*)/g;

/** The API hosts of model providers: a request to one is a model call or a keyed catalogue read. */
const PROVIDER_API =
  /\b(api\.openai\.com|api\.anthropic\.com|generativelanguage\.googleapis\.com|aiplatform\.googleapis\.com|api\.x\.ai|openrouter\.ai\/api|api\.groq\.com|api\.mistral\.ai|api\.deepseek\.com|api\.cohere\.(?:com|ai)|api\.together\.(?:xyz|ai)|api\.fireworks\.ai|api\.perplexity\.ai|bedrock-runtime\.[a-z0-9-]+\.amazonaws\.com|chatgpt\.com\/backend-api)\b/g;

/**
 * A workflow allowed to read a provider key, with why. Only one that configures a deployed server
 * or stack no test drives into a model call may be here. Empty: none does today.
 */
const ALLOWED_KEY_READS: Record<string, { secret: string; why: string }[]> = {};

/** An `OPENBOT_LIVE_*` switch that would point a test at a provider, a model or a plan sign-in. */
const LIVE_PROVIDER_SWITCH =
  /OPENBOT_LIVE_[A-Z0-9_]*(?:ANTHROPIC|OPENAI|GOOGLE|GEMINI|XAI|GROK|CLAUDE|CODEX|CHATGPT|PROVIDER|MODEL|OPENROUTER|RESPONSES)[A-Z0-9_]*/g;

describe("no workflow calls a model provider", () => {
  const files = tracked(".github/workflows/*.yml", ".github/actions/**");

  test("there are workflows to read", () => {
    expect(files.length).toBeGreaterThan(10);
  });

  test("no workflow or action reads a provider key", () => {
    const reads: string[] = [];
    for (const file of files) {
      const text = readFileSync(join(ROOT, file), "utf8");
      for (const [, secret] of text.matchAll(PROVIDER_KEY)) {
        const name = file.split("/").at(-1) ?? file;
        if (ALLOWED_KEY_READS[name]?.some((row) => row.secret === secret))
          continue;
        reads.push(`${file}: ${secret}`);
      }
    }
    expect(reads).toEqual([]);
  });

  test("no workflow or action names a provider's API", () => {
    const named: string[] = [];
    for (const file of files) {
      const text = readFileSync(join(ROOT, file), "utf8");
      for (const [host] of text.matchAll(PROVIDER_API))
        named.push(`${file}: ${host}`);
    }
    expect(named).toEqual([]);
  });

  test("the rules catch what the old workflows did", () => {
    // The lines the keyed model checks carried until 2026-12-11. (An expression is spelled in
    // pieces: a `${{ }}` in a plain string reads as a template mistake to the linter.)
    const expression = (inner: string) => ["$", "{{ ", inner, " }}"].join("");
    expect(
      `ANTHROPIC_API_KEY: ${expression("secrets.ANTHROPIC_API_KEY")}`.match(
        PROVIDER_KEY,
      ),
    ).not.toBeNull();
    expect(
      expression("secrets.GEMINI_API_KEY != ''").match(PROVIDER_KEY),
    ).not.toBeNull();
    expect(
      expression("secrets.XAI_API_KEY").match(PROVIDER_KEY),
    ).not.toBeNull();
    expect(
      "curl https://api.x.ai/v1/language-models".match(PROVIDER_API),
    ).not.toBeNull();
    // A provider's public, keyless deprecations page is not its API.
    expect(
      "https://developers.openai.com/api/docs/deprecations.md".match(
        PROVIDER_API,
      ),
    ).toBeNull();
    expect(
      expression("secrets.STAGING_ALERTS_SLACK_WEBHOOK").match(PROVIDER_KEY),
    ).toBeNull();
  });
});

describe("no test calls a model provider", () => {
  const tests = tracked(
    "*.test.ts",
    "*.test.tsx",
    "*.test.mts",
    "*.test.js",
    "*.spec.ts",
    "**/test_*.py",
    "**/*_test.py",
    "**/conftest.py",
  ).filter((file) => file !== SELF);

  test("there are tests to read", () => {
    expect(tests.length).toBeGreaterThan(100);
  });

  test("no test file is a live provider test", () => {
    const live = tracked("*.live.test.*", "**/*_live.py", "**/test_*_live.py");
    expect(live).toEqual([]);
  });

  test("no test reads a switch that points it at a provider", () => {
    const switches: string[] = [];
    for (const file of tests) {
      const text = readFileSync(join(ROOT, file), "utf8");
      for (const [name] of text.matchAll(LIVE_PROVIDER_SWITCH))
        switches.push(`${file}: ${name}`);
    }
    expect(switches).toEqual([]);
  });
});

describe("the commands that call providers refuse to run in CI", () => {
  const ci = { ...process.env, CI: "true", GITHUB_ACTIONS: "true" };
  for (const command of [
    ["scripts/model-replay.ts", "record"],
    ["scripts/model-lifecycle.ts", "record"],
    ["scripts/model-lifecycle.ts", "--live"],
    ["scripts/model-compat.ts", "--live", "--harness", "agent-adk"],
    [
      "scripts/record-model-fixtures.ts",
      "--provider",
      "openai",
      "--fixture",
      "nowhere.json",
      "--",
      "true",
    ],
  ]) {
    test(command.join(" "), () => {
      const run = Bun.spawnSync([process.execPath, ...command], {
        cwd: ROOT,
        // No key reaches it either way: the refusal comes first.
        env: {
          ...ci,
          ANTHROPIC_API_KEY: "",
          OPENAI_API_KEY: "",
          GEMINI_API_KEY: "",
          XAI_API_KEY: "",
        },
      });
      expect(run.exitCode).toBe(2);
      expect(run.stderr.toString()).toContain("never runs in CI");
    });
  }
});

describe("the replay answers what the lock verifies, and nothing else", () => {
  const lock = JSON.parse(
    readFileSync(join(ROOT, "shared/model-lock.json"), "utf8"),
  ) as ModelLock;

  test("every model the lock verifies has a recorded answer", () => {
    // A lock refresh without a recording would turn the model lock check red on every harness.
    const missing = REPLAYED.flatMap((provider) => {
      const recorded = new Set(replayedModels(REPLAY_DIR, provider));
      return lockedModels(lock, provider)
        .filter((model) => !recorded.has(model))
        .map((model) => `${provider}/${model}`);
    });
    expect(missing).toEqual([]);
  });

  test("each provider's wire format carries the recorded answer, and an unrecorded model is refused", async () => {
    const replay = await startReplay();
    const base = `http://127.0.0.1:${new URL(replay.url).port}`;
    const post = (
      path: string,
      headers: Record<string, string>,
      body: unknown,
    ) =>
      fetch(`${base}${path}`, {
        method: "POST",
        headers: { "content-type": "application/json", ...headers },
        body: JSON.stringify(body),
      });
    try {
      const openai = lockedModels(lock, "openai")[0] ?? "";
      const anthropic = lockedModels(lock, "anthropic")[0] ?? "";
      const google = lockedModels(lock, "google")[0] ?? "";
      const bearer = { authorization: `Bearer ${REPLAY_KEY}` };

      const chat = await post("/v1/chat/completions", bearer, {
        model: openai,
        messages: [{ role: "user", content: PROMPT }],
      });
      expect(chat.status).toBe(200);
      const chatBody = (await chat.json()) as {
        choices: { message: { content: string } }[];
      };
      expect(chatBody.choices[0]?.message.content).toMatch(/OK/);

      const responses = await post("/v1/responses", bearer, {
        model: openai,
        input: PROMPT,
      });
      expect(responses.status).toBe(200);

      const messages = await post(
        "/v1/messages",
        { "x-api-key": REPLAY_KEY, "anthropic-version": "2023-06-01" },
        {
          model: anthropic,
          max_tokens: 16,
          messages: [{ role: "user", content: PROMPT }],
        },
      );
      expect(messages.status).toBe(200);
      const messagesBody = (await messages.json()) as {
        content: { type: string; text?: string }[];
      };
      expect(
        messagesBody.content.find((part) => part.type === "text")?.text,
      ).toMatch(/OK/);

      // Gemini's own API (Antigravity) and its OpenAI-compatible endpoint (every other harness).
      const native = await post(
        `/v1beta/models/${google}:generateContent`,
        { "x-goog-api-key": REPLAY_KEY },
        { contents: [{ role: "user", parts: [{ text: PROMPT }] }] },
      );
      expect(native.status).toBe(200);
      const compat = await post("/v1beta/openai/chat/completions", bearer, {
        model: google,
        messages: [{ role: "user", content: PROMPT }],
      });
      expect(compat.status).toBe(200);

      // Strict: nobody recorded this model, so it is refused rather than answered.
      const unrecorded = await post("/v1/chat/completions", bearer, {
        model: "model-nobody-recorded",
        messages: [{ role: "user", content: PROMPT }],
      });
      expect(unrecorded.status).toBe(503);
    } finally {
      await replay.stop();
    }
  });
});
