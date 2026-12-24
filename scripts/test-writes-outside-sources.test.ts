/**
 * No test writes into a source folder (./test-writes-outside-sources.ts says why): every test file
 * and test helper in the repository is read, and each write into a `src` folder is named.
 */
// ci-reads: **/*.test.ts, **/*.test.tsx, **/tests/**
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { writesIntoSources } from "./test-writes-outside-sources";

// It starts a real process (scripts/test-timeouts.ts): git, to list the tracked test files.
setDefaultTimeout(30_000);

const root = join(import.meta.dir, "..");

describe("the rule", () => {
  test("catches the probe the lint tests wrote into app/src/lib, as they wrote it", () => {
    // scripts/storage-lint.test.ts before 14 Dec 2026: its probe, removed after each test, was seen
    // half-way by a test walking app/src.
    const before = `
      const root = join(import.meta.dir, "..");
      function source(where: "app" | "desktop", text: string) {
        const path =
          where === "app"
            ? join(root, "app", "src", "lib", \`storage-probe-\${process.pid}-\${written.length}.tsx\`)
            : join(root, "desktop", "src", \`storage-probe-\${process.pid}-\${written.length}.ts\`);
        writeFileSync(path, text);
        written.push(path);
        return path;
      }`;
    expect(writesIntoSources(before)).toEqual(["8: writeFileSync(path, …)"]);
  });

  test("catches a path written in place, and every way a file is written or made", () => {
    const writes = [
      'const root = join(import.meta.dir, "..");',
      "const ROOT = process.cwd();",
      'writeFileSync(join(root, "app", "src", "x.ts"), "");',
      'Bun.write("app/src/lib/x.ts", "");',
      'mkdirSync(join(ROOT, "desktop", "src", "probe"));',
      'cpSync(fixture, join(root, "src", "copy.ts"));',
      'await rename(from, "mobile/src/x.ts");',
    ].join("\n");
    expect(writesIntoSources(writes)).toHaveLength(5);
  });

  test("lets through what only reads the sources, and writes under a temporary folder", () => {
    const fine = [
      'const root = join(import.meta.dir, "..");',
      'const entry = join(APP, "src", "styles.css");',
      "const css = readFileSync(entry, 'utf8');",
      'const scratch = mkdtempSync(join(tmpdir(), "probe-"));',
      'writeFileSync(join(scratch, "probe.ts"), "");',
      'probes.write("app/src/lib/probe.tsx", text);',
      'cpSync(join(root, "src", "a.ts"), join(scratch, "a.ts"));',
    ].join("\n");
    expect(writesIntoSources(fine)).toEqual([]);
  });
});

test("no test in the repository writes into a source folder", () => {
  const listed = Bun.spawnSync(
    [
      "git",
      "ls-files",
      "--",
      "*.test.ts",
      "*.test.tsx",
      "**/tests/**/*.ts",
      "**/tests/**/*.tsx",
      "tests/**/*.ts",
    ],
    { cwd: root, stdout: "pipe", stderr: "pipe" },
  );
  expect(listed.exitCode).toBe(0);
  // This file's own cases are text the rule reads, never writes it makes.
  const files = [...new Set(listed.stdout.toString().split("\n"))].filter(
    (file) => file && file !== "scripts/test-writes-outside-sources.test.ts",
  );
  expect(files.length).toBeGreaterThan(100);
  const found = files.flatMap((file) =>
    writesIntoSources(readFileSync(join(root, file), "utf8")).map(
      (hit) => `${file}:${hit}`,
    ),
  );
  expect(found).toEqual([]);
});
