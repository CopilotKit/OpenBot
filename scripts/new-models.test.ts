import { expect, test, setDefaultTimeout } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { MODEL_LOCK, type ModelLock } from "../shared/model-lock";
import {
  CODEX_CLIENT_FILE,
  check,
  codexClientVersion,
  newModels,
  newModelsAlert,
  renderNewModels,
} from "./new-models";

// It reads files only: 5x its slowest test (20 ms on a laptop), at least 15 s, not bun's default 5 s.
setDefaultTimeout(15_000);

/*
 * The day after OpenAI released GPT-6.3 Astra (2026-12-11), a person on a ChatGPT plan and one with an
 * OpenAI key couldn't find it in the picker. The fixtures are what models.dev and Codex's published
 * catalogue said on 2026-12-12, cut to a few models each
 * (scripts/fixtures/new-models); the provider lists are the recording of the same day
 * (scripts/fixtures/model-lifecycle/catalogues.json).
 */
const ROOT = join(import.meta.dir, "..");
const FIXTURES = join(import.meta.dir, "fixtures/new-models");
const MODELS_DEV = join(FIXTURES, "models-dev.json");
const CODEX = join(FIXTURES, "codex-models.json");
const CATALOGUES = join(
  import.meta.dir,
  "fixtures/model-lifecycle/catalogues.json",
);
const NOW = Date.parse("2026-12-12T12:00:00Z");
/** The day the providers' own lists were last recorded. */
const RECORDED = (
  JSON.parse(readFileSync(CATALOGUES, "utf8")) as { recordedAt: string }
).recordedAt;

/** The lock as it was on 2026-12-12, before GPT-6.3 Astra: this commit's, with it taken out. */
function lockWithout(model: string): ModelLock {
  const lock = structuredClone(MODEL_LOCK);
  for (const engine of Object.values(lock.engines))
    for (const pair of Object.values(engine.providers)) {
      if (!pair) continue;
      pair.verified = pair.verified.filter((id) => id !== model);
      delete pair.refused[model];
    }
  return lock;
}

/** The engines that verify OpenAI models: every engine a pick on an OpenAI key can run on. */
const openaiEngines = Object.entries(MODEL_LOCK.engines)
  .filter(([, entry]) => entry.providers.openai)
  .map(([engine]) => engine)
  .sort();

const options = {
  modelsDev: MODELS_DEV,
  codex: CODEX,
  catalogues: CATALOGUES,
  now: NOW,
  days: 30,
};

test("a model a provider released yesterday that the lock doesn't know is new, on every engine and the ChatGPT plan", async () => {
  const { found, errors } = await check({
    ...options,
    locks: [lockWithout("gpt-6.3-astra")],
    codexClient: "0.167.0",
  });
  expect(errors).toEqual([]);
  const key = found.find(
    (row) => row.provider === "openai" && row.id === "gpt-6.3-astra",
  );
  expect(key?.released).toBe("2026-12-11");
  expect(key?.from).toContain("models.dev");
  // Listed by OpenAI's own list too, as last recorded.
  expect(key?.from).toContain(`recorded ${RECORDED}`);
  expect([...(key?.hiddenOn ?? [])].sort()).toEqual(openaiEngines);
  // A ChatGPT plan: the plan's engine has no word on it, and OpenAI holds it back from 0.167.0.
  const plan = found.find(
    (row) => row.provider === "chatgpt" && row.id === "gpt-6.3-astra",
  );
  expect(plan?.hiddenOn).toEqual(["agent-langgraph-agui"]);
  expect(plan?.heldBack).toContain("needs Codex 0.177.0");
  // What the daily run posts to #staging-alerts names both.
  const line = newModelsAlert(found, errors);
  expect(line).toContain("gpt-6.3-astra (ChatGPT plan)");
  expect(line).toMatch(/gpt-6\.3-astra(?! \(ChatGPT plan\))[,.]/);
  expect(renderNewModels(found, errors)).toContain("`gpt-6.3-astra`");
});

/*
 * The fix, held: this commit's lock offers GPT-6.3 Astra on every engine an OpenAI key's Bot can
 * run on and on the ChatGPT plan's, and the harness asks the plan's list as a Codex client new
 * enough to be given it.
 */
test("this commit offers gpt-6.3-astra on every OpenAI engine and the ChatGPT plan", async () => {
  const codexClient = codexClientVersion(ROOT);
  expect(codexClient, CODEX_CLIENT_FILE).toBeDefined();
  const { found, errors } = await check({
    ...options,
    locks: [MODEL_LOCK],
    codexClient,
  });
  expect(errors).toEqual([]);
  expect(found.filter((row) => row.id === "gpt-6.3-astra")).toEqual([]);
  for (const engine of openaiEngines)
    expect(
      MODEL_LOCK.engines[engine]?.providers.openai?.verified,
      engine,
    ).toContain("gpt-6.3-astra");
  expect(
    MODEL_LOCK.engines["agent-langgraph-agui"]?.providers.chatgpt?.verified,
  ).toContain("gpt-6.3-astra");
});

/*
 * Google released Gemini Helium (`gemini-helium`) on 2026-12-18, and the same day a person looked for
 * it in the Gemini list and it wasn't there. The fixture is models.dev on that day, cut to the
 * Gemini 4 line; Google's own list is the recording of the same day.
 */
const HELIUM = {
  ...options,
  modelsDev: join(FIXTURES, "models-dev-2026-12-18.json"),
  now: Date.parse("2026-12-18T20:00:00Z"),
};

/** The engines a Gemini key's Bot can run on: every engine locked for Google. */
const googleEngines = Object.entries(MODEL_LOCK.engines)
  .filter(([, entry]) => entry.providers.google)
  .map(([engine]) => engine)
  .sort();

test("gemini-helium, released the day before the lock knew it, is new on every Google engine", async () => {
  const { found, errors } = await check({
    ...HELIUM,
    locks: [lockWithout("gemini-helium")],
    codexClient: codexClientVersion(ROOT),
  });
  expect(errors).toEqual([]);
  const helium = found.find(
    (row) => row.provider === "google" && row.id === "gemini-helium",
  );
  expect(helium?.released).toBe("2026-12-18");
  expect(helium?.from).toContain("models.dev");
  expect([...(helium?.hiddenOn ?? [])].sort()).toEqual(googleEngines);
});

/*
 * The fix, held: this commit's lock has a word on Gemini Helium on every Google engine. It is offered
 * wherever the engine offers the Gemini 4 line it replaced (Hydrogen), and refused, in the line's
 * words, where the engine's client is refused the line.
 */
test("this commit offers gemini-helium wherever the Gemini 4 line is offered", async () => {
  const { found, errors } = await check({
    ...HELIUM,
    locks: [MODEL_LOCK],
    codexClient: codexClientVersion(ROOT),
  });
  expect(errors).toEqual([]);
  expect(found.filter((row) => row.provider === "google")).toEqual([]);
  for (const engine of googleEngines) {
    const google = MODEL_LOCK.engines[engine]?.providers.google;
    const lineOffered = google?.verified.includes("gemini-4-hydrogen");
    expect(google?.verified.includes("gemini-helium"), engine).toBe(
      lineOffered ?? false,
    );
  }
});

test("only a recent release is news; a model the lock refuses is not hidden", () => {
  const listed = [
    {
      provider: "google" as const,
      id: "gemini-4-neon",
      from: "models.dev",
      released: "2026-11-18",
    },
  ];
  const lock: ModelLock = {
    checkedAt: "2026-12-12",
    engines: {
      "agent-adk": {
        clients: {},
        providers: { google: { verified: ["gemini-4-carbon"], refused: {} } },
      },
      "agent-ag2": {
        clients: {},
        providers: {
          google: {
            verified: [],
            refused: { "gemini-4-neon": "only through the Interactions API" },
          },
        },
      },
    },
  };
  // Within 30 days, hidden where the lock has no word on it, not where it refuses it.
  expect(newModels(listed, [lock], "0.177.3", NOW, 30)).toEqual([
    { ...listed[0], hiddenOn: ["agent-adk"] },
  ]);
  // Older than the window: not news.
  expect(newModels(listed, [lock], "0.177.3", NOW, 7)).toEqual([]);
});

test("a source that can't be read is an error, not a pass", async () => {
  const { errors } = await check({
    ...options,
    modelsDev: join(FIXTURES, "missing.json"),
    locks: [MODEL_LOCK],
    codexClient: codexClientVersion(ROOT),
  });
  expect(errors.join("\n")).toContain("models.dev");
});

test("the daily check reads the Codex client version where the harness names it", () => {
  const text = readFileSync(join(ROOT, CODEX_CLIENT_FILE), "utf8");
  expect(text).toContain(
    `DEFAULT_CLIENT_VERSION = "${codexClientVersion(ROOT)}"`,
  );
});
