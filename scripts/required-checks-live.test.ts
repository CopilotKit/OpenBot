/**
 * .github/required-checks.json against the rulesets that require its checks (scripts/required-checks.ts).
 * The rulesets are GitHub's own answers for this repository: "main: required checks"
 * (GET /repos/CopilotKit/OpenBot/rulesets/28439267, recorded 11 Dec 2026 in required-checks.fixture.json,
 * with "guards on main's tip" added as the ruleset was before .github/workflows/guards.yml merged,
 * "server compatibility", posted by the server's CI's GitHub App, added 12 Dec 2026, and its bypass
 * list as GitHub returned it on 17 Dec 2026), "server compatibility" (29757193, recorded 17 Dec 2026
 * in required-checks-server.fixture.json), the ruleset with nobody on its bypass list that the
 * server's check moved to, and "main is green" (29405054, required-checks-no-bypass.fixture.json),
 * another such ruleset. The script runs against a `gh` that returns them, or a drifted copy.
 */
import { afterAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  differences,
  LIST,
  type Listed,
  problems,
  type Ruleset,
  requiredByRuleset,
} from "./required-checks";

// It starts real processes (scripts/test-timeouts.ts): at least 15 s, not bun's default 5 s.
setDefaultTimeout(15_000);

const ROOT = join(import.meta.dir, "..");
const fixture = (name: string) =>
  JSON.parse(readFileSync(join(import.meta.dir, name), "utf8")) as Ruleset;
/** "main: required checks" as it was on 17 Dec 2026: the server's check in it, admins able to bypass it. */
const MAIN = fixture("required-checks.fixture.json");
/** "main is green": a ruleset nobody can bypass. */
const NO_BYPASS = fixture("required-checks-no-bypass.fixture.json");
const OWN = JSON.parse(readFileSync(join(ROOT, LIST), "utf8")) as Listed;
const work = mkdtempSync(join(tmpdir(), "required-checks-"));
afterAll(() => rmSync(work, { recursive: true, force: true }));

const SERVER = "server compatibility";

/** A copy of a ruleset requiring these checks, in place of its own. */
const requiring = (ruleset: Ruleset, contexts: string[]): Ruleset => ({
  ...ruleset,
  rules: (ruleset.rules ?? []).map((rule) =>
    rule.type === "required_status_checks"
      ? {
          ...rule,
          parameters: {
            required_status_checks: contexts.map((context) => ({ context })),
          },
        }
      : rule,
  ),
});

/** Since 17 Dec 2026: the server's check out of the main ruleset (as GitHub then listed it), into its own. */
const MAIN_AFTER = requiring(
  MAIN,
  requiredByRuleset(MAIN).filter((name) => name !== SERVER),
);
/** "server compatibility" (29757193), as GitHub returned it on 17 Dec 2026: nobody on its bypass list. */
const SERVER_RULESET = fixture("required-checks-server.fixture.json");

/** The list as it was before 17 Dec 2026: the server's check in the main ruleset. */
const OLD: Listed = {
  checks: OWN.checks.map(({ ruleset: _, ...check }) => check),
};

/** The script's `check`, with a `gh` that answers each ruleset by its id, and the list of them. */
function check(main: Ruleset, listed: Listed, others: Ruleset[] = []) {
  const dir = mkdtempSync(join(work, "run-"));
  mkdirSync(join(dir, "bin"));
  mkdirSync(join(dir, ".github"));
  mkdirSync(join(dir, "rulesets"));
  for (const ruleset of [main, ...others])
    writeFileSync(
      join(dir, "rulesets", `${ruleset.id}.json`),
      JSON.stringify(ruleset),
    );
  writeFileSync(
    join(dir, "list.json"),
    JSON.stringify(
      [main, ...others].map(({ id, name }) => ({ id, name: name ?? "" })),
    ),
  );
  // `gh api repos/<repo>/rulesets?per_page=100` lists them; `gh api repos/<repo>/rulesets/<id>` reads one.
  writeFileSync(
    join(dir, "bin", "gh"),
    `#!/bin/sh\ncase "$2" in\n  *rulesets\\?*) cat "${dir}/list.json" ;;\n  *) cat "${dir}/rulesets/$(basename "$2").json" ;;\nesac\n`,
  );
  chmodSync(join(dir, "bin", "gh"), 0o755);
  writeFileSync(join(dir, LIST), JSON.stringify(listed));
  const run = Bun.spawnSync(
    ["bun", join(import.meta.dir, "required-checks.ts"), "check"],
    {
      env: {
        ...process.env,
        PATH: `${join(dir, "bin")}:${process.env.PATH}`,
        GITHUB_REPOSITORY: "CopilotKit/OpenBot",
        RULESET_ID: String(main.id),
        CI_ROOT: dir,
      },
    },
  );
  return { exit: run.exitCode, out: run.stdout.toString() };
}

describe("a check posted from outside this repository is required by a ruleset nobody can bypass", () => {
  /*
   * OpenBot PR 4196 (17 Dec 2026) merged at 00:36Z with no `server compatibility` answer on its head:
   * the main ruleset required it, and let org and repository admins bypass it, and the merge was an
   * admin's. The server's next check of OpenBot main failed the screen guide and two journeys.
   */
  test("the rulesets as they were for PR 4196 fail: the server's check sits where admins bypass it", () => {
    // The list as it was matched the ruleset, so nothing failed.
    expect(differences(OLD, requiredByRuleset(MAIN))).toEqual({
      notListed: [],
      notRequired: [],
    });
    expect(problems(OLD, MAIN, {})).toEqual([
      expect.stringContaining(
        `${SERVER} is posted from outside this repository, and ruleset 28439267 (main: required checks) lets OrganizationAdmin, RepositoryRole 5 bypass it`,
      ),
    ]);
    const result = check(MAIN, OLD);
    expect(result.exit).toBe(1);
    expect(result.out).toContain(
      "lets OrganizationAdmin, RepositoryRole 5 bypass it",
    );
    // And this repository's list, naming the ruleset the check belongs in, fails while that ruleset
    // is not made: the check is still in the main one, and nothing is named "server compatibility".
    const now = check(MAIN, OWN);
    expect(now.exit).toBe(1);
    expect(now.out).toContain(`Required but not listed: ${SERVER}.`);
    expect(now.out).toContain(`ruleset "${SERVER}"`);
  });

  test("with the server's check in a ruleset of its own that nobody can bypass, the list matches", () => {
    expect(problems(OWN, MAIN_AFTER, { [SERVER]: SERVER_RULESET })).toEqual([]);
    const result = check(MAIN_AFTER, OWN, [SERVER_RULESET, NO_BYPASS]);
    expect(result.exit).toBe(0);
    expect(result.out).toContain(`matches ruleset 28439267 and "${SERVER}"`);
  });

  test("anyone added to that ruleset's bypass list fails it again", () => {
    const bypassed: Ruleset = {
      ...SERVER_RULESET,
      bypass_actors: [
        { actor_id: 5, actor_type: "RepositoryRole", bypass_mode: "always" },
      ],
    };
    const result = check(MAIN_AFTER, OWN, [bypassed]);
    expect(result.exit).toBe(1);
    expect(result.out).toContain("lets RepositoryRole 5 bypass it");
  });

  test("the checks of this repository's own jobs may stay in the ruleset admins can bypass", () => {
    expect(bypassedOwnJobs()).toEqual([]);
  });
});

/** The main ruleset's own jobs judged alone, with admins on its bypass list: no problem. */
function bypassedOwnJobs() {
  const own: Listed = {
    checks: OWN.checks.filter((check) => check.ruleset === undefined),
  };
  return problems(own, MAIN_AFTER, {});
}

test("a check the ruleset requires that the list does not name fails, and names it", () => {
  const result = check(
    requiring(MAIN_AFTER, [
      ...requiredByRuleset(MAIN_AFTER),
      "verify (desktop)",
    ]),
    OWN,
    [SERVER_RULESET],
  );
  expect(result.exit).toBe(1);
  expect(result.out).toContain("Required but not listed: verify (desktop).");
});

test("a check the list names that the ruleset no longer requires fails, and names it", () => {
  const result = check(requiring(MAIN_AFTER, ["verify"]), OWN, [
    SERVER_RULESET,
  ]);
  expect(result.exit).toBe(1);
  expect(result.out).toMatch(/Listed but not required: [^\n]*release note/);
});

test("a ruleset that is not enforced fails, since main then requires nothing", () => {
  const result = check({ ...MAIN_AFTER, enforcement: "disabled" }, OWN, [
    SERVER_RULESET,
  ]);
  expect(result.exit).toBe(1);
  expect(result.out).toContain("is disabled");
  const off = check(MAIN_AFTER, OWN, [
    { ...SERVER_RULESET, enforcement: "evaluate" },
  ]);
  expect(off.exit).toBe(1);
  expect(off.out).toContain("is evaluate");
});
