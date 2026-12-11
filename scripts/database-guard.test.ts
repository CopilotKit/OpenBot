/**
 * A change to the database merges only once it is up to date with main (scripts/database-guard.ts):
 * real git, on today's release-policy.json. Two pull requests that each change the database block in
 * different places merge cleanly into each other without the guard; with it, the second conflicts.
 */
import { describe, expect, test, setDefaultTimeout } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { check, GUARD, guardText } from "./database-guard";

// It starts real processes (scripts/test-timeouts.ts): 5x its slowest test (216 ms on a laptop), at least 15 s, not bun's default 5 s.
setDefaultTimeout(15_000);

const ROOT = join(import.meta.dir, "..");
const POLICY = readFileSync(join(ROOT, "release-policy.json"), "utf8");

type Policy = { compatibility: { database: { from: string[]; to: string } } };
const edit = (text: string, change: (p: Policy) => void) => {
  const policy = JSON.parse(text) as Policy;
  change(policy);
  return `${JSON.stringify(policy, null, 2)}\n`;
};

/** main with today's policy, and two branches off it that each change the database block. */
function repo(withGuard: boolean) {
  const dir = mkdtempSync(join(tmpdir(), "database-guard-"));
  const git = (...args: string[]) =>
    Bun.spawnSync(
      ["git", "-c", "user.name=t", "-c", "user.email=t@t", ...args],
      { cwd: dir },
    );
  const commit = (policy: string, message: string) => {
    writeFileSync(join(dir, "release-policy.json"), policy);
    const files = ["release-policy.json"];
    if (withGuard) {
      Bun.spawnSync(["mkdir", "-p", ".github"], { cwd: dir });
      writeFileSync(join(dir, GUARD), guardText(policy));
      files.push(GUARD);
    }
    git("add", ...files);
    git("commit", "-qm", message);
  };
  git("init", "-qb", "main");
  // Today's policy, pretty-printed as a writer would leave it.
  const base = edit(POLICY, () => {});
  commit(base, "main");
  git("checkout", "-qb", "a");
  commit(
    edit(base, (p) => p.compatibility.database.from.unshift("9998_a")),
    "a: a database it can upgrade from",
  );
  git("checkout", "-q", "main");
  git("checkout", "-qb", "b");
  commit(
    edit(base, (p) => (p.compatibility.database.to = "9999_b")),
    "b: a newer database",
  );
  git("checkout", "-q", "main");
  git("merge", "-q", "--no-edit", "a");
  const second = git("merge", "--no-edit", "b");
  rmSync(dir, { recursive: true, force: true });
  return second.exitCode;
}

describe("a change to the database must be up to date with main", () => {
  test("without the guard, the second of two database changes merges without being brought up to date", () => {
    expect(repo(false)).toBe(0);
  });

  test("with the guard, the second conflicts until it is brought up to date with main", () => {
    expect(repo(true)).not.toBe(0);
  });

  test("the committed guard matches today's release-policy.json", () => {
    expect(
      check(POLICY, readFileSync(join(ROOT, GUARD), "utf8")),
    ).toBeUndefined();
  });

  test("a database change without a new guard line fails the check, with the fix", () => {
    const changed = edit(
      POLICY,
      (p) => (p.compatibility.database.to = "9999_b"),
    );
    const why = check(changed, readFileSync(join(ROOT, GUARD), "utf8"));
    expect(why).toContain("bun scripts/database-guard.ts write");
  });

  test("any other change to release-policy.json leaves the guard alone", () => {
    const changed = edit(
      POLICY,
      (p) => ((p as unknown as { x: number }).x = 1),
    );
    expect(
      check(changed, readFileSync(join(ROOT, GUARD), "utf8")),
    ).toBeUndefined();
  });
});
