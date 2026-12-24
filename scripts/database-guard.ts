/**
 * A pull request that changes the database must be up to date with main before it merges.
 *
 * Without a merge queue, two pull requests can each pass against an older main and both merge: for
 * most changes that is fine (main's own run catches the rare clash), but two changes to the
 * database's versions (release-policy.json's `compatibility.database`) would each pass and together
 * name a database no release was tested against. GitHub's "require branches to be up to date" holds
 * every pull request to that, not only these; so, as Ramp does for its migrations, the database
 * block's fingerprint is committed in .github/database-guard. Every pull request that changes the
 * block changes that one line, so a second one conflicts with the first once it has merged, and
 * cannot merge until it is brought up to date with main and passes again.
 *
 *   bun scripts/database-guard.ts check   fails when the line is not the block's fingerprint
 *   bun scripts/database-guard.ts write   writes it
 */
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const ROOT = join(import.meta.dir, "..");
export const GUARD = ".github/database-guard";

/** The fingerprint of release-policy.json's database block, key order ignored. */
export function fingerprint(policyText: string): string {
  const policy = JSON.parse(policyText) as {
    compatibility?: { database?: unknown };
  };
  const database = policy.compatibility?.database;
  if (database === undefined)
    throw new Error("release-policy.json has no compatibility.database");
  const canonical = (value: unknown): unknown =>
    Array.isArray(value)
      ? value.map(canonical)
      : value && typeof value === "object"
        ? Object.fromEntries(
            Object.entries(value as Record<string, unknown>)
              .sort(([a], [b]) => a.localeCompare(b))
              .map(([k, v]) => [k, canonical(v)]),
          )
        : value;
  return createHash("sha256")
    .update(JSON.stringify(canonical(database)))
    .digest("hex");
}

/** The guard file's text for a policy: what it guards, then the fingerprint. */
export function guardText(policyText: string): string {
  const to = (
    JSON.parse(policyText) as { compatibility: { database: { to?: string } } }
  ).compatibility.database.to;
  return `# release-policy.json compatibility.database (to ${to}); written by bun scripts/database-guard.ts write\n${fingerprint(policyText)}\n`;
}

/** Undefined when the guard matches the policy, else why not. */
export function check(policyText: string, guard: string): string | undefined {
  const want = fingerprint(policyText);
  const have = guard
    .split("\n")
    .map((line) => line.trim())
    .find((line) => line && !line.startsWith("#"));
  return have === want
    ? undefined
    : `${GUARD} does not match release-policy.json's database block. A change to the database must be up to date with main: merge main into this branch, then run \`bun scripts/database-guard.ts write\` and commit.`;
}

if (import.meta.main) {
  const policy = readFileSync(join(ROOT, "release-policy.json"), "utf8");
  const mode = process.argv[2];
  if (mode === "write") {
    writeFileSync(join(ROOT, GUARD), guardText(policy));
  } else if (mode === "check") {
    let guard = "";
    try {
      guard = readFileSync(join(ROOT, GUARD), "utf8");
    } catch {}
    const why = check(policy, guard);
    if (why) {
      console.log(`::error title=Database change not up to date::${why}`);
      process.exit(1);
    }
  } else {
    console.error("usage: bun scripts/database-guard.ts check|write");
    process.exit(2);
  }
}
