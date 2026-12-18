import { expect, setDefaultTimeout, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { MODEL_LOCK } from "../shared/model-lock";
import {
  modelsNamed,
  namedNotOffered,
  offeredBy,
} from "../shared/models-named";

// It starts git (scripts/test-timeouts.ts): 5x its slowest test (about a second), at least 15 s.
setDefaultTimeout(15_000);

/*
 * Every model a Bot admin fixture, sample, test, story or API example names is one the model list
 * offers: a model the lock verifies for some engine. The server reads its own lock the same way.
 *
 * WHY. Bot admin's screens, API examples and tests named an Anthropic model after Anthropic retired
 * it (30 November 2026), another after it closed to new users, both by dateless ID and by picker
 * name, and an OpenAI model no provider lists. retired-model-ids.test.ts reads quoted IDs the lock
 * refuses by their exact ID only, so a dateless alias, a picker name, a YAML example and a model no
 * lock lists all went past it. The lock is refreshed daily (scripts/model-lifecycle.ts), so a model
 * retired tomorrow that a Bot admin file still names fails the next pull request.
 *
 * This file is a Bot admin file to the guard it holds, and the other model guards read it too, so it
 * names no model the list refuses itself: the samples below that must fail are built from their parts.
 */

const ROOT = join(import.meta.dir, "..");

/**
 * A Bot admin file, by its path: its screens, API, words, fixtures and tests. And every API example,
 * since Bot admin's tests read the catalogue's examples through the generated mocks.
 */
const BOT_ADMIN =
  /bot-(?:admin|usage|audit|models?|learned|access|sharing|spend|instructions|folders?)\b|^api\/openapi\/[^/]+\.ya?ml$/;

/** Not read: written by a generator from the API description, which this reads itself. */
const NOT_READ = [/(^|\/)generated\//, /^api\/openapi\.yaml$/];

/** Files that name a model the list doesn't offer on purpose, each with why. A file that no longer does must leave. */
const ALLOWED: Record<string, string> = {};

const offered = offeredBy(
  Object.values(MODEL_LOCK.engines).flatMap((engine) =>
    Object.values(engine.providers).flatMap((pair) => pair?.verified ?? []),
  ),
);

function botAdminFiles(): string[] {
  const listed = Bun.spawnSync(["git", "-C", ROOT, "ls-files"]);
  if (listed.exitCode !== 0)
    throw new Error(`git ls-files failed: ${listed.stderr.toString()}`);
  return listed.stdout
    .toString()
    .split("\n")
    .filter(
      (file) =>
        BOT_ADMIN.test(file) && !NOT_READ.some((rule) => rule.test(file)),
    );
}

function scan(): Map<string, string[]> {
  const found = new Map<string, string[]>();
  for (const file of botAdminFiles()) {
    let text: string;
    try {
      text = readFileSync(join(ROOT, file), "utf8");
    } catch {
      continue; // listed by git but deleted in the working tree
    }
    const missing = namedNotOffered(text, offered);
    if (missing.length) found.set(file, missing);
  }
  return found;
}

const found = scan();

test("the guard reads Bot admin's files, its API examples among them", () => {
  const files = botAdminFiles();
  expect(files).toContain("api/openapi/bot-admin-usage.yaml");
  expect(files).toContain("api/openapi/model-connections.yaml");
  expect(files).toContain("app/tests/bot-admin-screens-layout.fixture.tsx");
});

test("no Bot admin fixture, sample or test names a model the model list doesn't offer", () => {
  const offending = [...found]
    .filter(([file]) => !(file in ALLOWED))
    .map(([file, ids]) => ({ file, ids }));
  expect(offending).toEqual([]);
});

test("every file allowed to name a model the list doesn't offer still does, so the list only shrinks", () => {
  expect(Object.keys(ALLOWED).filter((file) => !found.has(file))).toEqual([]);
});

// Models the list refuses, built from their parts so no scanner reads this file as naming them.
/** Anthropic's Sonnet retired on 30 November 2026, by its dateless ID. */
const RETIRED_SONNET = ["claude", "sonnet", "4", "5"].join("-");
/** The same model by the name the picker gave it. */
const RETIRED_SONNET_NAME = ["Claude", "Sonnet", "4.5"].join(" ");
/** An OpenAI model no provider lists. */
const NEVER_LISTED = ["gpt", "6.1", "pro"].join("-");
/** OpenAI's reasoning model shut down on 2026-12-11. */
const RETIRED_REASONING = ["o", "3"].join("");

test("the samples that must fail are models the list refuses", () => {
  for (const id of [RETIRED_SONNET, NEVER_LISTED, RETIRED_REASONING])
    expect(offered(id)).toBe(false);
});

test("a model is read in every form a Bot admin file writes it, and checked against the list", () => {
  const text = [
    `mostlyModel: ${RETIRED_SONNET}`,
    `models: ["anthropic/claude-opus-5-5", "openai/${NEVER_LISTED}"],`,
    `lines: ["Mostly ${RETIRED_SONNET_NAME}"]`,
    `name: /GPT-6\\.1 Terra/`, // a pattern in a test, not a name
    `label: "GPT-6.1 Terra", "Gemini 3.5 Flash Lite", "${RETIRED_REASONING} (2025-04-16)"`,
    `"claude-haiku-4-5", "Claude Code", "gpt-image-2"`,
  ].join("\n");
  expect(modelsNamed(text)).toEqual([
    "claude-haiku-4-5",
    "claude-opus-5-5",
    RETIRED_SONNET,
    "gemini-3.5-flash-lite",
    NEVER_LISTED,
    "gpt-6.1-terra",
    RETIRED_REASONING,
  ]);
  // Retired and never listed fail; a dated release's alias passes.
  expect(namedNotOffered(text, offered)).toEqual([
    RETIRED_SONNET,
    NEVER_LISTED,
    RETIRED_REASONING,
  ]);
});
