/**
 * A probe file for a lint test, linted as if it sat in the apps' sources, without writing into them.
 *
 * Biome's plugins run only on paths biome.json names (`app/src/**`, `desktop/src/**`), so a test that
 * proves a plugin catches something needs its probe at such a path. Written into the real sources, a
 * probe is a file another test can see half-way: a test that walks app/src listed
 * `app/src/lib/storage-probe-3355-0.tsx`, the lint test removed it, and the walker's read failed with
 * ENOENT (OpenBot #3973's first CI run, 14 Dec 2026). So the probe goes into a copy of the
 * repository's Biome set-up in the system's temporary folder instead: biome.json and biome-plugins/
 * copied as they are, node_modules linked so `bunx biome` is the repository's own Biome, and the
 * probe at the same path under that copy as it would have in the repository. Nothing in the
 * repository is written, so nothing that reads it can trip over a probe.
 *
 * scripts/test-writes-outside-sources.test.ts fails a test that writes into the sources again.
 */
import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

const REPOSITORY = join(import.meta.dir, "..");

export type LintProbes = {
  /** The copy's root: run Biome from here. */
  root: string;
  /** Writes `text` at `relative` (a path as it would be in the repository) under the copy. */
  write(relative: string, text: string): string;
  /** Lints `path` as `bun run lint` does, from the copy, Biome's own output kept out of the log. */
  lint(path: string): { code: number | null; output: string };
  /** Removes the copy. */
  remove(): void;
};

export function lintProbes(): LintProbes {
  // Its real path: on a Mac the temporary folder is a link (/var to /private/var), and Biome matches
  // biome.json's paths against the real one, so a probe named through the link matched none of them.
  const root = realpathSync(mkdtempSync(join(tmpdir(), "lint-probe-")));
  cpSync(join(REPOSITORY, "biome.json"), join(root, "biome.json"));
  cpSync(join(REPOSITORY, "biome-plugins"), join(root, "biome-plugins"), {
    recursive: true,
  });
  symlinkSync(
    join(REPOSITORY, "node_modules"),
    join(root, "node_modules"),
    "dir",
  );
  return {
    root,
    write(relative, text) {
      const path = join(root, relative);
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, text);
      return path;
    },
    lint(path) {
      const run = Bun.spawnSync(
        ["bunx", "biome", "lint", "--error-on-warnings", path],
        { cwd: root, stdout: "pipe", stderr: "pipe" },
      );
      return {
        code: run.exitCode,
        output: run.stdout.toString() + run.stderr.toString(),
      };
    },
    remove() {
      rmSync(root, { recursive: true, force: true });
    },
  };
}
