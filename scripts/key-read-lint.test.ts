/**
 * Lint fails a string method called straight on an event's `key` or `code` in the apps' sources
 * (biome-plugins/key-read-through-pressed-key.grit).
 *
 * Why: a browser's autofill sends a `keydown` and `keyup` that are plain `Event`s, with no `key` and
 * no `code` (Chrome and Edge on a saved address or password, Safari on iOS from its keyboard's
 * suggestions). DOM types still say `key: string`, so TypeScript's strict null checks cannot see it.
 * 1.2.18's shortcut listener read `event.key.toLowerCase()` and threw "Cannot read properties of
 * undefined (reading 'toLowerCase')" on every such pick: 52 times in PostHog, on every release from
 * 1.1.2 to 1.2.18. The fix (#3531) reads the key through `pressedKey`; this keeps the next listener
 * from reading it the old way.
 *
 * Each case lints a real file under app/src with the repository's own biome.json and Biome, as CI
 * does. The plugin only runs on the apps' sources, so the file has to be there; it is removed after.
 */
// ci-reads: biome.json, biome-plugins/**, package.json
import { afterEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { biomeLint } from "./biome-lint";

setDefaultTimeout(15_000);

const root = join(import.meta.dir, "..");
const written: string[] = [];
afterEach(() => {
  for (const path of written.splice(0)) rmSync(path, { force: true });
});

/** A file in the web app's sources, where the shortcut listeners live. */
function appSource(source: string) {
  const path = join(
    root,
    "app",
    "src",
    "lib",
    "hotkeys",
    `lint-probe-${process.pid}-${written.length}.ts`,
  );
  writeFileSync(path, source);
  written.push(path);
  return path;
}

/** Lint `path` as `bun run lint` does, Biome's own output kept out of the test log. */
function lint(path: string) {
  const run = Bun.spawnSync(
    ["bunx", "biome", "lint", "--error-on-warnings", path],
    { cwd: root, stdout: "pipe", stderr: "pipe" },
  );
  return {
    code: run.exitCode,
    output: run.stdout.toString() + run.stderr.toString(),
  };
}

describe("an event's key is read through pressedKey, never called on directly", () => {
  test("the key reader 1.2.18 shipped fails lint, at the call that threw", () => {
    // keyOf as v1.2.18 had it (app/src/lib/hotkeys/hotkeys.ts).
    const path = appSource(
      [
        "export function keyOf(event: KeyboardEvent): string {",
        "  const written = event.key.toLowerCase();",
        "  return written;",
        "}",
        "",
      ].join("\n"),
    );
    const { code, output } = lint(path);
    expect(code).toBe(1);
    expect(output).toContain("event.key.toLowerCase()");
    expect(biomeLint([path], root).code).toBe(1);
  });

  test("every spelling of the event and of the field is caught", () => {
    const path = appSource(
      [
        "export const a = (e: KeyboardEvent) => e.code.startsWith('Key');",
        "export const b = (evt: KeyboardEvent) => evt.key.slice(0, 1);",
        "export const c = (ev: KeyboardEvent) => ev.key.toUpperCase();",
        "export const d = (nativeEvent: KeyboardEvent) => nativeEvent.key.trim();",
        "",
      ].join("\n"),
    );
    const { code, output } = lint(path);
    expect(code).toBe(1);
    expect(output).toContain("Found 4 errors");
  });

  test("the safe readings pass: pressedKey, keyOf, optional chaining, comparing, a checked const", () => {
    const path = appSource(
      [
        'import { keyOf, pressedKey } from "./hotkeys";',
        "export const a = (event: KeyboardEvent) => pressedKey(event)?.toLowerCase();",
        "export const b = (event: KeyboardEvent) => keyOf(event) === 'k';",
        "export const c = (event: KeyboardEvent) => event.key?.toLowerCase();",
        "export const d = (event: KeyboardEvent) => event.key === 'Escape';",
        "export function e(event: StorageEvent) {",
        "  const { key } = event;",
        "  return key === null ? '' : key.slice(1);",
        "}",
        "export const f = (combo: { key: string }) => combo.key.toUpperCase();",
        "",
      ].join("\n"),
    );
    expect(lint(path).code).toBe(0);
    expect(biomeLint([path], root)).toEqual({ code: 0, said: "" });
  });
});
