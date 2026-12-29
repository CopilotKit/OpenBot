import { expect, test, setDefaultTimeout } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import {
  DEFAULT_ENGINES,
  emptyPairs,
  MODEL_LOCK,
  type ModelLock,
} from "../shared/model-lock";
import {
  brokenVerified,
  buildLock,
  describeLockChange,
  inconclusive,
  PYTHON_CLIENTS,
  pinnedClients,
  providerIdOf,
  type Result,
  type Results,
  retiredByProvider,
  staleClients,
} from "./model-compat";

// It starts real processes (scripts/test-timeouts.ts): 5x its slowest test (4 ms on a laptop), at least 15 s, not bun's default 5 s.
setDefaultTimeout(15_000);

const ROOT = join(import.meta.dir, "..");

/*
 * THE LOCK MATCHES WHAT THIS COMMIT SHIPS. Written on a commit whose Claude Agent SDK harness
 * pinned claude-agent-sdk 0.2.152 (Claude Code 2.1.259), the lock refused Opus 5.5 and Fable 5.2;
 * main then bumped the pin to a Claude Code that runs both, and the lock kept hiding them. A lock
 * proven on other clients than the ones pinned here is stale, and fails here until it is written
 * again from a run of this commit.
 */
test("the lock was proven on the model clients each harness pins in this commit", () => {
  expect(staleClients(MODEL_LOCK, ROOT)).toEqual([]);
});

/*
 * A DEFAULT ENGINE ALWAYS HAS SOMETHING TO OFFER. The LangGraph (TypeScript) engine was first
 * locked with its pairs empty, so nothing would be offered on it before a run proved a model: had
 * that reached main before a run, every new Bot on it would have had no model at all.
 */
test("every engine new Bots run on by default verifies a model on each provider it is locked for", () => {
  for (const engine of DEFAULT_ENGINES) {
    expect(MODEL_LOCK.engines[engine], engine).toBeDefined();
    expect(emptyPairs(MODEL_LOCK, engine), engine).toEqual([]);
  }
});

test("every exact pin in a harness's requirements is a client the check records", () => {
  const harnesses = readdirSync(ROOT).filter((name) =>
    name.startsWith("agent-"),
  );
  for (const harness of harnesses) {
    let text = "";
    try {
      text = readFileSync(join(ROOT, harness, "requirements.in"), "utf8");
    } catch {
      continue;
    }
    for (const match of text.matchAll(
      /^\s*([A-Za-z0-9_.-]+)(?:\[[^\]]*\])?\s*==/gm,
    ))
      expect(PYTHON_CLIENTS, `${harness}: ${match[1]}`).toContain(
        (match[1] ?? "").toLowerCase().replace(/_/g, "-"),
      );
  }
});

test("a pin that moved past the lock is caught", () => {
  const claude = pinnedClients(ROOT, "agent-claude-sdk");
  expect(Object.keys(claude)).toContain("claude-agent-sdk");
  const old: ModelLock = {
    checkedAt: "2026-11-17",
    engines: {
      "agent-claude-sdk": {
        clients: { ...claude, "claude-agent-sdk": "0.2.152" },
        providers: {},
      },
    },
  };
  expect(staleClients(old, ROOT)).toEqual([
    {
      harness: "agent-claude-sdk",
      client: "claude-agent-sdk",
      pinned: claude["claude-agent-sdk"] ?? "",
      locked: "0.2.152",
    },
  ]);
  // The Codex version the LangGraph harness sends a ChatGPT plan, and Mastra's resolved clients.
  expect(Object.keys(pinnedClients(ROOT, "agent-langgraph-agui"))).toContain(
    "codex-client",
  );
  expect(Object.keys(pinnedClients(ROOT, "agent-mastra"))).toContain(
    "@mastra/core",
  );
  // Not a client only its tests install (the AG-UI bridge they dial it through): its image
  // installs without dev dependencies, so that client never answers a model.
  expect(Object.keys(pinnedClients(ROOT, "agent-mastra"))).not.toContain(
    "@ag-ui/client",
  );
  // npm's lockfile, for the LangGraph (TypeScript) engine.
  expect(Object.keys(pinnedClients(ROOT, "agent-langgraph-ts"))).toContain(
    "@langchain/core",
  );
});

/*
 * Writing the model lock from the model check's results, and holding a client bump to it. The
 * rows are what the check reported on 2026-11-17, in its own words.
 */

const OPUS_REFUSED =
  "API Error: 400 Claude Code 2.1.259 does not support this model; version 2.1.280 or newer is required. Run 'claude update', or update the Claude desktop app, then try again.";

const row = (
  model: string,
  status: Result["status"],
  detail = "OK",
  extra: Partial<Result> = {},
): Result => ({
  harness: "agent-claude-sdk",
  tag: "source",
  provider: "Anthropic (key or Claude plan)",
  providerId: "anthropic",
  model,
  status,
  detail,
  ...extra,
});

const run: Results = {
  results: [
    row("claude-sonnet-5-5", "pass"),
    row("claude-haiku-5-5", "pass"),
    row("claude-opus-5-5", "fail", OPUS_REFUSED),
    // `latest` is what people run today; the lock is what the next release ships.
    row("claude-sonnet-5-5", "fail", OPUS_REFUSED, { tag: "latest" }),
  ],
  clients: {
    "agent-claude-sdk": {
      source: { "claude-agent-sdk": "0.2.152", "claude-code": "2.1.259" },
      latest: { "claude-agent-sdk": "0.2.150" },
    },
  },
};

test("what answered on the source image is verified, what was refused is kept in the provider's words", () => {
  const lock = buildLock(undefined, [run], "2026-11-17");
  expect(lock).toEqual({
    checkedAt: "2026-11-17",
    engines: {
      "agent-claude-sdk": {
        clients: { "claude-agent-sdk": "0.2.152", "claude-code": "2.1.259" },
        providers: {
          anthropic: {
            verified: ["claude-haiku-5-5", "claude-sonnet-5-5"],
            refused: { "claude-opus-5-5": OPUS_REFUSED },
          },
        },
      },
    },
  });
});

/*
 * A RUN NARROWED TO ONE MODEL ADDS IT, AND TAKES NOTHING ELSE AWAY. docs/releasing.md says `--model`
 * narrows the run, the way a person proves one new release (GPT-6.3 Astra, 2026-12-12); written to
 * the lock, such a run used to replace each provider's list with the one model it asked about, so
 * every other model dropped out of the picker.
 */
test("a run narrowed to one new model adds it and keeps every other model", () => {
  const before = buildLock(undefined, [run], "2026-11-17");
  const narrowed: Results = {
    results: [row("claude-fable-5-2", "pass")],
    narrowed: "^claude-fable-5-2$",
  };
  const after = buildLock(before, [narrowed], "2026-12-12");
  expect(after.engines["agent-claude-sdk"]?.providers.anthropic).toEqual({
    verified: ["claude-fable-5-2", "claude-haiku-5-5", "claude-sonnet-5-5"],
    refused: { "claude-opus-5-5": OPUS_REFUSED },
  });
  // Unnarrowed, the same rows are the whole listing: what it didn't list drops out, as before.
  const whole = buildLock(
    before,
    [{ results: narrowed.results }],
    "2026-12-12",
  );
  expect(whole.engines["agent-claude-sdk"]?.providers.anthropic).toEqual({
    verified: ["claude-fable-5-2"],
    refused: {},
  });
});

/*
 * A RUN OF ONE PROVIDER KEEPS THE CODEX CLIENT VERSION. The check reads the version the LangGraph
 * harness sends the ChatGPT plan only when it checks OpenAI. On 2026-12-18 a Google-only run for
 * gemini-helium, written to the lock, dropped it, and the lock no longer matched the harness's pin.
 */
test("a run that didn't check OpenAI keeps the Codex client version the lock had", () => {
  const harness = "agent-langgraph-agui";
  const google = (model: string): Result =>
    row(model, "pass", "OK", {
      harness,
      provider: "Google",
      providerId: "google",
    });
  const before: ModelLock = {
    checkedAt: "2026-12-12",
    engines: {
      [harness]: {
        clients: { "codex-client": "0.177.3", openai: "3.55.0" },
        providers: { google: { verified: ["gemini-4-neon"], refused: {} } },
      },
    },
  };
  const googleOnly: Results = {
    results: [google("gemini-helium")],
    clients: { [harness]: { source: { openai: "3.63.0" } } },
    narrowed: "^gemini-helium$",
  };
  const after = buildLock(before, [googleOnly], "2026-12-18");
  expect(after.engines[harness]).toEqual({
    clients: { "codex-client": "0.177.3", openai: "3.63.0" },
    providers: {
      google: { verified: ["gemini-4-neon", "gemini-helium"], refused: {} },
    },
  });
  // A run that did read it moves it.
  const withOpenAI: Results = {
    ...googleOnly,
    clients: {
      [harness]: {
        source: { "codex-client": "0.180.0", openai: "3.63.0" },
      },
    },
  };
  expect(
    buildLock(before, [withOpenAI], "2026-12-18").engines[harness]?.clients,
  ).toEqual({ "codex-client": "0.180.0", openai: "3.63.0" });
});

test("a bad day for the runner takes nothing away", () => {
  const before = buildLock(undefined, [run], "2026-11-17");
  const flaky: Results = {
    results: [
      row(
        "claude-sonnet-5-5",
        "fail",
        "no answer: TimeoutError: The operation timed out.",
      ),
      row(
        "claude-haiku-5-5",
        "fail",
        "the harness never became healthy: exit 1",
      ),
      // What Antigravity said for gemma-4-31b-it on 2026-11-17, while it answered on `latest`.
      row(
        "claude-opus-5-5",
        "fail",
        'AntigravityExecutionError: Agent execution terminated due to error. ("agent executor error: Error 429, Message: Resource has been exhausted")',
      ),
    ],
  };
  const after = buildLock(before, [flaky], "2026-11-18");
  expect(after).toEqual(before);
  // Nothing changed, so neither did the date, and the daily check opens no pull request.
  expect(after.checkedAt).toBe("2026-11-17");
});

test("a model that starts answering after a client bump is verified, and the clients move with it", () => {
  const before = buildLock(undefined, [run], "2026-11-17");
  const bumped: Results = {
    results: [
      row("claude-sonnet-5-5", "pass"),
      row("claude-haiku-5-5", "pass"),
      row("claude-opus-5-5", "pass"),
      row("claude-fable-5-2", "pass"),
    ],
    clients: {
      "agent-claude-sdk": {
        source: { "claude-agent-sdk": "0.2.170", "claude-code": "2.1.291" },
      },
    },
  };
  const after = buildLock(before, [bumped], "2026-11-18");
  expect(after.checkedAt).toBe("2026-11-18");
  expect(after.engines["agent-claude-sdk"]).toEqual({
    clients: { "claude-agent-sdk": "0.2.170", "claude-code": "2.1.291" },
    providers: {
      anthropic: {
        verified: [
          "claude-fable-5-2",
          "claude-haiku-5-5",
          "claude-opus-5-5",
          "claude-sonnet-5-5",
        ],
        refused: {},
      },
    },
  });
});

test("a provider with no key and a harness that did not run keep what was known", () => {
  const before: ModelLock = {
    checkedAt: "2026-11-10",
    engines: {
      "agent-agno": {
        clients: { agno: "2.0.0" },
        providers: {
          xai: { verified: ["grok-4.7"], refused: {} },
          openai: { verified: ["gpt-6.1-terra"], refused: {} },
        },
      },
      "agent-adk": {
        clients: { "google-adk": "1.0.0" },
        providers: { openai: { verified: ["gpt-5.5"], refused: {} } },
      },
    },
  };
  const today: Results = {
    results: [
      {
        harness: "agent-agno",
        tag: "latest, source",
        provider: "xAI",
        providerId: "xai",
        model: "(all)",
        status: "skipped",
        detail: "skipped: no key (XAI_API_KEY)",
      },
      {
        harness: "agent-agno",
        tag: "source",
        provider: "OpenAI",
        providerId: "openai",
        model: "gpt-6.1-terra",
        status: "pass",
        detail: "OK",
      },
    ],
  };
  const after = buildLock(before, [today], "2026-11-17");
  expect(after.engines["agent-agno"]?.providers.xai).toEqual({
    verified: ["grok-4.7"],
    refused: {},
  });
  expect(after.engines["agent-adk"]).toEqual(before.engines["agent-adk"]!);
  // No clients in the results: the ones recorded before stand.
  expect(after.engines["agent-agno"]?.clients).toEqual({ agno: "2.0.0" });
});

test("the refresh pull request says which models started and stopped answering", () => {
  const before = buildLock(undefined, [run], "2026-11-17");
  const after = buildLock(
    before,
    [
      {
        results: [
          row(
            "claude-sonnet-5-5",
            "fail",
            "API Error: 400 invalid_request_error",
          ),
          row("claude-haiku-5-5", "pass"),
          row("claude-opus-5-5", "pass"),
        ],
        clients: {
          "agent-claude-sdk": {
            source: { "claude-agent-sdk": "0.2.170", "claude-code": "2.1.291" },
          },
        },
      },
    ],
    "2026-11-18",
  );
  const said = describeLockChange(before, after);
  expect(said).toContain("now answers `claude-opus-5-5`");
  expect(said).toContain("**stopped answering** `claude-sonnet-5-5`");
  expect(said).toContain("claude-code 2.1.259 to 2.1.291");
  expect(describeLockChange(before, before)).toBe("No model changed.");
});

test("a run of the published images alone does not move the lock", () => {
  const before = buildLock(undefined, [run], "2026-11-17");
  const latestOnly: Results = {
    results: [row("claude-opus-5-5", "pass", "OK", { tag: "latest" })],
  };
  expect(buildLock(before, [latestOnly], "2026-11-18")).toEqual(before);
});

test("results written before rows named their provider are read by its label", () => {
  expect(providerIdOf({ provider: "Anthropic (key or Claude plan)" })).toBe(
    "anthropic",
  );
  expect(providerIdOf({ provider: "ChatGPT plan" })).toBe("chatgpt");
  expect(providerIdOf({ provider: "Google" })).toBe("google");
});

test("a client bump that breaks a verified model is caught, and one the lock already refuses is not", () => {
  const lock = buildLock(undefined, [run], "2026-11-17");
  const afterBump: Result[] = [
    row("claude-sonnet-5-5", "fail", "API Error: 400 invalid_request_error"),
    row("claude-haiku-5-5", "pass"),
    row("claude-opus-5-5", "fail", OPUS_REFUSED),
  ];
  expect(brokenVerified(lock, afterBump).map((broken) => broken.model)).toEqual(
    ["claude-sonnet-5-5"],
  );
});

test("a model the provider retires is refused, and fails no pull request", () => {
  // What Google answered through Antigravity on 2026-11-18, for a model the lock had verified.
  const RETIRED_SAID =
    'AntigravityExecutionError: Agent execution terminated due to error. ("agent executor error: Error 404, Message: This model models/gemini-2.5-flash-lite is no longer available to new users. Please update your code to use models/gemini-3.5-flash-lite for the latest features and improvements.';
  const google = (status: Result["status"], detail = "OK", tag = "source") =>
    row("gemini-2.5-flash-lite", status, detail, {
      harness: "agent-antigravity",
      provider: "Google",
      providerId: "google",
      tag,
    });
  const before = buildLock(
    undefined,
    [{ results: [google("pass")] }],
    "2026-11-17",
  );
  const after = buildLock(
    before,
    [{ results: [google("fail", RETIRED_SAID)] }],
    "2026-11-18",
  );
  const pair = after.engines["agent-antigravity"]?.providers.google;
  expect(pair?.verified).toEqual([]);
  expect(pair?.refused["gemini-2.5-flash-lite"]).toContain(
    "no longer available to new users",
  );
  // The provider's doing, on every image: not the change's.
  expect(brokenVerified(before, [google("fail", RETIRED_SAID)])).toEqual([]);
  // CI's Gemini key belongs to an older project, which Google still answers for a model it has
  // closed to new users. That pass must not offer the model to people again.
  const later = buildLock(after, [{ results: [google("pass")] }], "2026-11-19");
  expect(later.engines["agent-antigravity"]?.providers.google).toEqual(pair);
});

test("each way Google words a retired model counts as retired", () => {
  // What Google's countTokens answered on 2026-12-10 for models it has shut down: for older
  // projects only (2.5), and for everyone (2.0, 3 Pro preview).
  for (const said of [
    "Error code: 404 - This model models/gemini-2.5-pro is no longer available to new users. Please update your code to use models/gemini-3.8-flash for the latest features and improvements.",
    "Error code: 404 - This model models/gemini-2.0-flash is no longer available. Please update your code to use models/gemini-3.8-flash for the latest features and improvements.",
    "Error code: 404 - This model models/gemini-3-pro-preview is no longer available. Please update your code to use models/gemini-3.1-pro-preview for the latest features and improvements.",
  ])
    expect(retiredByProvider(said)).toBe(true);
  // A model the key can't see is not a retirement: another key may run it.
  expect(
    retiredByProvider(
      "models/gemini-3.5-pro is not found for API version v1beta, or is not supported for countTokens.",
    ),
  ).toBe(false);
});

test("the lock offers no model Google has retired", () => {
  // Google's own answer for each (shared/model-lock.json records it under "refused"). A lock that
  // verifies one offers a person a model that answers every message with a 404.
  const retired = [
    "gemini-2.5-flash",
    "gemini-2.5-pro",
    "gemini-2.5-flash-lite",
  ];
  for (const [engine, entry] of Object.entries(MODEL_LOCK.engines))
    for (const model of retired)
      expect({
        engine,
        model,
        verified: entry.providers.google?.verified.includes(model) ?? false,
      }).toEqual({ engine, model, verified: false });
});

test("a model its provider retired is refused though the check's old key still gets an answer", () => {
  /*
   * 2026-12-10: the CI key is an older Google project's, so gemini-2.5-flash still answered through
   * every harness, nine days after Google shut it to new users. The lock kept verifying it. The
   * provider's own word (scripts/model-lifecycle.ts) now outranks the old key's pass.
   */
  const google = (model: string, status: Result["status"], detail = "OK") =>
    row(model, status, detail, {
      harness: "agent-adk",
      provider: "Google",
      providerId: "google",
    });
  const before = buildLock(
    undefined,
    [
      {
        results: [
          google("gemini-2.5-flash", "pass"),
          google("gemini-3.8-flash", "pass"),
        ],
      },
    ],
    "2026-11-30",
  );
  expect(before.engines["agent-adk"]?.providers.google?.verified).toContain(
    "gemini-2.5-flash",
  );
  const said =
    "This model has been retired, by its provider's catalogue (2026-12-01): shutdown: December 1, 2026; replacement: `gemini-3.5-flash-lite`";
  const after = buildLock(
    before,
    [
      {
        results: [
          google("gemini-2.5-flash", "pass"),
          google("gemini-3.8-flash", "pass"),
        ],
      },
    ],
    "2026-12-10",
    { google: { "gemini-2.5-flash": said } },
  );
  expect(after.engines["agent-adk"]?.providers.google).toEqual({
    verified: ["gemini-3.8-flash"],
    refused: { "gemini-2.5-flash": said },
  });
  expect(describeLockChange(before, after)).toContain(
    "**stopped answering** `gemini-2.5-flash`",
  );
});

test("a model the check's key can't use is the key's, not the client's", () => {
  const google = (model: string, status: Result["status"], detail = "OK") =>
    row(model, status, detail, {
      harness: "agent-langgraph-agui",
      provider: "Google",
      providerId: "google",
    });
  // One Gemini key's run on 2026-11-17; another key, through the same image, disagreed.
  const lock = buildLock(
    undefined,
    [
      {
        results: [
          google("gemini-3.5-flash-lite", "pass"),
          google("gemini-decision-1", "fail", "Error code: 404"),
          google(
            "gemini-omni-1.1-flash",
            "fail",
            "Error code: 400 - [{'error': {'code': 400, 'message': 'This model only supports Interactions API.'}}]",
          ),
        ],
      },
    ],
    "2026-11-17",
  );
  const pair = lock.engines["agent-langgraph-agui"]?.providers.google;
  expect(pair?.verified).toEqual(["gemini-3.5-flash-lite"]);
  // A bare 404 isn't refused: another key may run it, and a later run with one proves it.
  expect(Object.keys(pair?.refused ?? {})).toEqual(["gemini-omni-1.1-flash"]);
  expect(
    brokenVerified(lock, [
      google("gemini-3.5-flash-lite", "fail", "Error code: 404"),
    ]),
  ).toEqual([]);
  // CrewAI hides the provider's words; the published image failing too, with the same key in the
  // same run, says it isn't the change.
  const hidden = () =>
    google(
      "gemini-3.5-flash-lite",
      "fail",
      "CrewAI flow failed; see server logs",
    );
  expect(
    brokenVerified(lock, [hidden(), { ...hidden(), tag: "latest" }]),
  ).toEqual([]);
  expect(
    brokenVerified(lock, [
      hidden(),
      { ...google("gemini-3.5-flash-lite", "pass"), tag: "latest" },
    ]).map((broken) => broken.model),
  ).toEqual(["gemini-3.5-flash-lite"]);
  // A 404 that names the client's endpoint is the client's.
  expect(
    inconclusive(
      "NotFoundError('Error code: 404 - This model is only supported in v1/responses and not in v1/chat/completions.')",
    ),
  ).toBe(false);
});
