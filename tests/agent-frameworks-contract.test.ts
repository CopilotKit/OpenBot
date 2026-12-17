import { expect, setDefaultTimeout, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { engineCapabilities } from "../agent-langgraph-ts/src/capabilities.ts";

setDefaultTimeout(15_000);

/**
 * docs/agent-frameworks.md lists every OpenBot extension a Bot can use: the capabilities an endpoint
 * declares and the `forwardedProps` keys OpenBot sends. OpenBot's own engines get nothing a connected
 * Bot can't have, so whatever they declare or read is on that list, and a developer connecting their
 * own agent finds it there. A capability or key added to an engine without a row fails here.
 */

const ROOT = join(import.meta.dir, "..");
const GUIDE = readFileSync(join(ROOT, "docs/agent-frameworks.md"), "utf8");

/** The text of the guide's `###` section whose heading starts with `heading`. */
function section(heading: string): string {
  const start = GUIDE.indexOf(`### ${heading}`);
  expect(start).toBeGreaterThan(-1);
  const rest = GUIDE.slice(start + 4);
  const end = rest.search(/\n#{2,3} /);
  return end === -1 ? rest : rest.slice(0, end);
}

/** The first column's code spans in a section's table rows. */
function firstColumn(text: string): Set<string> {
  const names = new Set<string>();
  for (const line of text.split("\n")) {
    const cell = /^\| ([^|]+) \|/.exec(line)?.[1];
    if (!cell) continue;
    for (const [, name] of cell.matchAll(/`([^`]+)`/g)) names.add(name);
  }
  return names;
}

/** Every tracked engine and shared source file, tests left out. */
function sources(): { path: string; text: string }[] {
  const listed = Bun.spawnSync(
    ["git", "ls-files", "agent-*/src/**", "shared/**"],
    { cwd: ROOT },
  );
  expect(listed.exitCode).toBe(0);
  return listed.stdout
    .toString()
    .split("\n")
    .filter((path) => /\.(ts|py)$/.test(path))
    .filter(
      (path) => !/\.test\.ts$|(^|\/)tests?\/|(^|\/)test_[^/]*\.py$/.test(path),
    )
    .map((path) => ({ path, text: readFileSync(join(ROOT, path), "utf8") }));
}

/**
 * Names that look like extensions and are not: each says what it is instead. Anything else an engine
 * names this way is a capability or a `forwardedProps` key, and belongs in the guide.
 */
const NOT_A_CAPABILITY: Record<string, string> = {
  "openbot.reconnecting":
    "an AG-UI custom event an engine streams while its provider retries",
  "openbot.reconnected": "the custom event that follows it",
  "openbot.state": "a message between OpenBot's browser page and its launcher",
  "openbot.record": "a message between OpenBot's browser page and its launcher",
  "openbot.stop": "a message between OpenBot's browser page and its launcher",
  "openbot.reasoning":
    "a name a reasoning contract checks is absent from a request body",
  "openbot.appNote":
    "the metadata key on a user message OpenBot adds itself (What your agent is sent)",
};

const NOT_SENT_TO_A_BOT: Record<string, string> = {
  openbotSendOnce: "read by OpenBot's harnesses, and never sent to any Bot yet",
  openbotModelOnly: "a harness's own model endpoint, never a Bot",
  openbotToolChoice: "a harness's own model endpoint, never a Bot",
  openbotAnswerOnly: "a harness's own model endpoint, never a Bot",
  openbotBaseInstructions: "a constant in the Mastra harness, not a key",
  openbotRunParts: "sent by OpenBot's app to its server, never on to a Bot",
  openbotWaiting: "metadata on an event OpenBot's server streams to its app",
  openbotUrl: "OpenBot's browser launcher's own address",
  openbotLauncher: "OpenBot's browser launcher's global",
};

test("every capability an engine declares or reads is in the guide's table", () => {
  const listed = firstColumn(section("Capabilities your endpoint can declare"));
  const used = new Set<string>();
  for (const { text } of sources()) {
    for (const [, name] of text.matchAll(/["'](openbot\.[a-zA-Z]+)["']/g)) {
      if (!(name in NOT_A_CAPABILITY)) used.add(name);
    }
  }
  expect(used.size).toBeGreaterThan(0);
  expect([...used].filter((name) => !listed.has(name)).sort()).toEqual([]);
});

test("every forwardedProps key an engine reads is in the guide's table", () => {
  const listed = firstColumn(section("What OpenBot puts in `forwardedProps`"));
  const used = new Set<string>();
  for (const { text } of sources()) {
    for (const [name] of text.matchAll(/\bopenbot[A-Z][A-Za-z]+\b/g)) {
      if (!(name in NOT_SENT_TO_A_BOT)) used.add(name);
    }
  }
  expect(used.size).toBeGreaterThan(0);
  expect([...used].filter((name) => !listed.has(name)).sort()).toEqual([]);
});

test("OpenBot's Claude Agent SDK harness declares what it does, as any Bot can", () => {
  const harness = readFileSync(
    join(ROOT, "agent-claude-sdk/src/main.py"),
    "utf8",
  );
  expect(harness).toContain('"openbot.searchesOwnTools": {"version": 1}');
  expect(
    firstColumn(section("Capabilities your endpoint can declare")),
  ).toContain("openbot.searchesOwnTools");
});

test("OpenBot's own engine starts calls early only by declaring it, as any Bot can", () => {
  // The engine never answers a call to OpenBot's tools itself, so it says so the way any Bot does,
  // and OpenBot gives it no early start any other way.
  expect(engineCapabilities().custom).toMatchObject({
    "openbot.clientExecutedTools": { version: 1 },
  });
  expect(
    firstColumn(section("Capabilities your endpoint can declare")),
  ).toContain("openbot.clientExecutedTools");
});
