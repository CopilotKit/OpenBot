#!/usr/bin/env bun
/**
 * `bun run lint`: Biome's lint, failing on every diagnostic it prints, info included.
 *
 * WHY. Biome has three severities, and `--error-on-warnings` fails on two of them: "The info
 * severity won't affect the exit status code of the CLI, even when --error-on-warnings is passed"
 * (https://biomejs.dev/linter/#change-rule-severity). Some recommended rules report at info by
 * default, so CI printed them and passed, and nobody acted on them: two sat on a main branch for a
 * day in December 2026 (`noUselessLoneBlockStatements`, `useTemplate`). A diagnostic worth printing
 * is worth fixing, or its rule is worth turning off in biome.json; never printed and passed.
 *
 * biome.json raises those two to warn; this catches every other info: the rest of the recommended
 * rules at info (28 in Biome 2.6.10, more as Biome adds them) and deprecated settings in biome.json.
 *
 * One run of Biome, two reporters: the usual one for people, and GitHub's (one `::notice` per info;
 * the JSON reporter is marked experimental) to a temporary file, counted.
 *
 *   bun scripts/biome-lint.ts [path ...]   (default: .)
 *
 * ci-reads: biome.json package.json (Biome's settings and version; the tests lint only files they
 * write, and linting the whole tree is CI's lint step, not a test's)
 */
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

/**
 * Biome's GitHub reporter writes an info as a notice: `::notice title=lint/<group>/<rule>,...` for a
 * rule, `::notice title=deserialize,...` for a deprecated setting in biome.json.
 */
const INFO = /::notice title=([^,]+)/g;

/** What `lint` says of one run: Biome's own exit code, and a failure for each info it printed. */
export function verdict(code: number, report: string | undefined) {
  if (report === undefined)
    return {
      code: code || 1,
      said: "biome lint wrote no report, so whether it printed an info is unknown.",
    };
  const rules = [...report.matchAll(INFO)].map((m) => m[1] as string);
  if (rules.length)
    return {
      code: 1,
      said: `biome lint printed ${rules.length} info diagnostic${rules.length === 1 ? "" : "s"} (${[...new Set(rules)].join(", ")}), which Biome itself lets pass. Fix each, or turn its rule off in biome.json.`,
    };
  return { code, said: "" };
}

/** Runs Biome's lint on `paths` from `cwd`, its own output shown as it goes, and judges it. */
export function biomeLint(paths: string[], cwd = process.cwd()) {
  const dir = mkdtempSync(join(tmpdir(), "biome-lint-"));
  const file = join(dir, "lint.txt");
  try {
    const run = Bun.spawnSync(
      [
        "bunx",
        "biome",
        "lint",
        "--error-on-warnings",
        "--reporter=default",
        "--reporter=github",
        `--reporter-file=${file}`,
        ...(paths.length ? paths : ["."]),
      ],
      { cwd, stdout: "inherit", stderr: "inherit" },
    );
    let report: string | undefined;
    try {
      report = readFileSync(file, "utf8");
    } catch {
      report = undefined;
    }
    return verdict(run.exitCode ?? 1, report);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

if (import.meta.main) {
  const { code, said } = biomeLint(process.argv.slice(2));
  if (said) console.error(said);
  process.exit(code);
}
