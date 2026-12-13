/**
 * `bun run lint` fails on every diagnostic Biome prints, info included (scripts/biome-lint.ts).
 * Each case lints a real file with the repository's own biome.json and Biome, as CI does.
 */
import { afterAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { biomeLint } from "./biome-lint";

setDefaultTimeout(15_000);

const root = join(import.meta.dir, "..");
const dir = mkdtempSync(join(tmpdir(), "biome-lint-test-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

function file(name: string, source: string) {
  const path = join(dir, name);
  writeFileSync(path, source);
  return path;
}

/** Biome alone, as `--error-on-warnings` judges it. */
const biomeAlone = (path: string) =>
  Bun.spawnSync(["bunx", "biome", "lint", "--error-on-warnings", path], {
    cwd: root,
    stdout: "pipe",
    stderr: "pipe",
  }).exitCode;

describe("bun run lint fails on every diagnostic it prints", () => {
  test("an info Biome itself lets pass fails lint, named by its rule", () => {
    // noExtraBooleanCast is recommended at info: Biome prints it and exits 0.
    const path = file(
      "info.ts",
      "export const f = (x: unknown) => (!!x ? 1 : 0);\n",
    );
    expect(biomeAlone(path)).toBe(0);
    const { code, said } = biomeLint([path], root);
    expect(code).toBe(1);
    expect(said).toContain("lint/complexity/noExtraBooleanCast");
  });

  test("the two rules main carried at info fail Biome on their own", () => {
    const block = file(
      "block.ts",
      "export function f(xs: number[]) {\n  {\n    for (const x of xs) console.log(x);\n  }\n}\n",
    );
    const concat = file(
      "concat.ts",
      'export const g = (n: number) => "a" + String(n);\n',
    );
    expect(biomeAlone(block)).toBe(1);
    expect(biomeAlone(concat)).toBe(1);
  });

  test("a clean file passes", () => {
    const path = file("clean.ts", "export const h = (n: number) => n + 1;\n");
    expect(biomeLint([path], root)).toEqual({ code: 0, said: "" });
  });

  test("package.json's lint runs it", () => {
    const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
    expect(pkg.scripts.lint).toContain("bun scripts/biome-lint.ts");
    expect(pkg.scripts.lint).not.toContain("biome lint");
  });
});
