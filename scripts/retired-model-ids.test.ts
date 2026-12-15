import { expect, setDefaultTimeout, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { MODEL_LOCK, replacementOf } from "../shared/model-lock";

// It starts git (scripts/test-timeouts.ts): 5x its slowest test (about a second), at least 15 s.
setDefaultTimeout(15_000);

/*
 * No model ID a provider has retired or closed to new users is hard-coded in this repository.
 *
 * WHY. On 2026-12-11 OpenAI shut down gpt-5, gpt-5-mini, gpt-5-nano, gpt-5-pro, o3 and o3-pro.
 * The model lock refused all six the same day, but IDs written straight into source (a test
 * harness's agent, a fallback list, a seed) are not in the lock or the defaults, so nothing looked at
 * them, and the first sign was the provider's 404. This reads every tracked source file for a
 * quoted model ID the lock refuses as retired or closed and fails, naming the file, the ID and the
 * provider's named replacement. A model's retirement reaches the lock through the daily refresh
 * (scripts/model-lifecycle.ts, docs/releasing.md "Model lifecycle"), so a newly retired ID that is
 * still hard-coded fails the next pull request.
 *
 * Only quoted literals ("gpt-5-mini", 'openai/o3') are read: a name in backticks in a comment or a
 * doc is history, not a model anything runs.
 */

const ROOT = join(import.meta.dir, "..");

/** The lock's words for a model its provider retired or closed to new users. */
const RETIRED_REASON = /\bretired\b|no longer available|closed to new/i;

/** Files that name a retired ID on purpose, each with why. A file that no longer does must leave. */
const ALLOWED: Record<string, string> = {
  "agent-adk/tests/test_gemini_signatures.py":
    "a model name in, a signing decision out: no request reaches Google",
  "agent-ag2/tests/test_responses_api.py":
    "the Responses-API rule by model name, the -pro and o-series families included",
  "agent-crewai/tests/test_main.py":
    "the Responses-API fallback by model name, against a fake provider",
  "agent-langgraph-agui/tests/test_model_choice.py":
    "the Responses-API rule by model name, every OpenAI family it has seen",
  "agent-langgraph-ts/test/fake-provider.ts":
    "the fake Gemini refuses Google's retired models exactly as Google does",
  "agent-langgraph-ts/test/responses-rule.test.ts":
    "the Responses-API rule by model name, every OpenAI family it has seen",
  "agent-langroid/tests/test_responses_api.py":
    "the Responses-API rule by model name, the -pro and o-series families included",
  "app/tests/model-fallback-layout.fixture.tsx":
    "draws the note for a run moved off a model OpenAI retired, as the server sends it",
  "app/tests/model-fallback-notice.test.tsx":
    "the note for a retired model, and the naming rule against the retired ids it names",
  "app/tests/model-sizes.test.ts":
    "the size rule reads a model's name; retired names are real inputs it has met",
  "scripts/model-compat-langgraph-ts.test.ts":
    "the model check's handling of a model Google closed to new users",
  "scripts/model-compat.test.ts":
    "the model check's handling of retired and closed models",
  "scripts/model-lifecycle.test.ts":
    "the lifecycle check's verdicts on retired and closed models",
  "scripts/model-lock.test.ts": "the lock keeps a retired model refused",
  "scripts/retired-model-ids.test.ts":
    "this guard, which must name the models it looks for",
  "shared/model-providers.test.ts":
    "the Responses-API rule by model name, every OpenAI family it has seen",
};

const SOURCE =
  /\.(ts|tsx|js|jsx|mjs|cjs|py|rs|swift|kt|json|ya?ml|toml|sh|md|mdx)$/;
const NOT_SOURCE = [
  /(^|\/)fixtures\//, // payloads captured from providers on a given day
  /^shared\/model-lock\.json$/, // the lock itself, which names them to refuse them
  /^CHANGELOG\.md$/, // what each release changed, retirements included
  /(^|\/)(bun\.lock|package-lock\.json|uv\.lock|Cargo\.lock)$/,
];

/** Every retired or closed model ID in the lock, with one refused reason that says so. */
function retiredIds(): Map<string, string> {
  const found = new Map<string, string>();
  for (const engine of Object.values(MODEL_LOCK.engines))
    for (const pair of Object.values(engine.providers))
      for (const [id, said] of Object.entries(pair?.refused ?? {}))
        if (RETIRED_REASON.test(said) && !found.has(id)) found.set(id, said);
  return found;
}

/** The retired IDs a file's text quotes, as `vendor/id`, `models/id` or bare. */
export function quotedRetired(
  text: string,
  retired: ReadonlyMap<string, string>,
): string[] {
  const hits = new Set<string>();
  for (const [, quoted] of text.matchAll(
    /["']((?:[a-z]+\/)?[a-z0-9][a-z0-9.:-]*)["']/g,
  )) {
    const id = (quoted ?? "").replace(/^[a-z]+\//, "");
    if (retired.has(id)) hits.add(id);
  }
  return [...hits].sort();
}

function trackedSources(): string[] {
  const listed = Bun.spawnSync(["git", "-C", ROOT, "ls-files"]);
  if (listed.exitCode !== 0)
    throw new Error(`git ls-files failed: ${listed.stderr.toString()}`);
  return listed.stdout
    .toString()
    .split("\n")
    .filter(
      (file) =>
        SOURCE.test(file) && !NOT_SOURCE.some((rule) => rule.test(file)),
    );
}

function scan(): Map<string, string[]> {
  const retired = retiredIds();
  const found = new Map<string, string[]>();
  for (const file of trackedSources()) {
    let text: string;
    try {
      text = readFileSync(join(ROOT, file), "utf8");
    } catch {
      continue; // listed by git but deleted in the working tree
    }
    const hits = quotedRetired(text, retired);
    if (hits.length) found.set(file, hits);
  }
  return found;
}

const retired = retiredIds();
const found = scan();

test("the lock refuses the models OpenAI shut down on 2026-12-11, so this guard sees them", () => {
  for (const id of [
    "gpt-5",
    "gpt-5-mini",
    "gpt-5-nano",
    "gpt-5-pro",
    "o3",
    "o3-pro",
  ])
    expect(retired.has(id)).toBe(true);
});

test("no source file hard-codes a model its provider retired or closed", () => {
  const offending = [...found]
    .filter(([file]) => !(file in ALLOWED))
    .map(([file, ids]) => ({
      file,
      ids: ids.map((id) => {
        const next = replacementOf(retired.get(id) ?? "");
        return next ? `${id} (use ${next})` : id;
      }),
    }));
  expect(offending).toEqual([]);
});

test("every file allowed to name a retired model still does, so the list only shrinks", () => {
  const stale = Object.keys(ALLOWED).filter((file) => !found.has(file));
  expect(stale).toEqual([]);
});

test("a quoted retired ID is found in every form a source writes it", () => {
  const ids = new Map([["gpt-5-mini", "retired"]]);
  expect(quotedRetired(`model: "openai/gpt-5-mini",`, ids)).toEqual([
    "gpt-5-mini",
  ]);
  expect(quotedRetired(`MODEL = 'gpt-5-mini'`, ids)).toEqual(["gpt-5-mini"]);
  expect(quotedRetired(`"models/gpt-5-mini"`, ids)).toEqual(["gpt-5-mini"]);
  // A newer model whose name starts the same is not the retired one; history in backticks is not code.
  expect(quotedRetired(`"gpt-5-mini-2"`, ids)).toEqual([]);
  expect(quotedRetired("which `gpt-5-mini` refused", ids)).toEqual([]);
});
