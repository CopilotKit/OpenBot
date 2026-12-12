/**
 * THE LIST OF REQUIRED CHECKS MATCHES THE RULESET THAT REQUIRES THEM. .github/required-checks.json
 * names each check main's ruleset requires, its workflow and its job; scripts/required-checks.test.ts
 * holds each to a job that runs on every pull request, and the stop action
 * (.github/actions/stop-on-failure) lets only their workflows' failures stop a pull request's checks.
 * It is kept by hand, so it can drift from the ruleset: a check required later but not listed would
 * never stop anything, and one listed but no longer required would still stop everything. This
 * compares the list with the ruleset as GitHub reports it (GET /repos/{owner}/{repo}/rulesets/{id})
 * and fails on any difference, or on a ruleset that is not enforced.
 *
 * Run on main, not on every pull request: the ruleset changes in the repository's settings, not in a
 * pull request. A repository that carries this one as a submodule runs it from there.
 *
 *   bun scripts/required-checks.ts check   (GITHUB_REPOSITORY, RULESET_ID, GH_TOKEN; exits 1 on a difference)
 *
 * https://docs.github.com/en/rest/repos/rules#get-a-repository-ruleset
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { GH } from "./gh";

export const LIST = ".github/required-checks.json";

/**
 * A required check: a job of this repository's (`workflow` and `job`), or a status posted from
 * outside it (`posted` says by whom), which is no workflow here.
 */
export type Listed = {
  checks: {
    context: string;
    workflow?: string;
    job?: string;
    posted?: string;
    stops?: boolean;
  }[];
};

/** A ruleset as "Get a repository ruleset" returns it; only required status checks matter here. */
export type Ruleset = {
  id: number;
  name?: string;
  enforcement: string;
  rules?: {
    type: string;
    parameters?: { required_status_checks?: { context: string }[] };
  }[];
};

/** The check names the ruleset requires. */
export function requiredByRuleset(ruleset: Ruleset): string[] {
  return [
    ...new Set(
      (ruleset.rules ?? [])
        .filter((rule) => rule.type === "required_status_checks")
        .flatMap(
          (rule) =>
            rule.parameters?.required_status_checks?.map(
              (check) => check.context,
            ) ?? [],
        ),
    ),
  ].sort();
}

/** What the list and the ruleset disagree on: checks only the ruleset requires, and only the list names. */
export function differences(
  listed: Listed,
  required: string[],
): { notListed: string[]; notRequired: string[] } {
  const names = new Set(listed.checks.map((check) => check.context));
  return {
    notListed: required.filter((name) => !names.has(name)).sort(),
    notRequired: [...names].filter((name) => !required.includes(name)).sort(),
  };
}

if (import.meta.main && process.argv[2] === "check") {
  const repository = process.env.GITHUB_REPOSITORY ?? "";
  const id = process.env.RULESET_ID ?? "";
  const root = process.env.CI_ROOT ?? process.cwd();
  const fail = (message: string) => {
    console.log(`::error title=Required checks::${message}`);
    process.exit(1);
  };
  if (!/^\d+$/.test(id)) fail("RULESET_ID is not set to a ruleset's id.");
  const listed = JSON.parse(readFileSync(join(root, LIST), "utf8")) as Listed;
  const read = Bun.spawnSync([
    ...GH,
    "api",
    `repos/${repository}/rulesets/${id}`,
  ]);
  if (read.exitCode !== 0)
    fail(
      `Could not read ruleset ${id} of ${repository}: ${read.stderr.toString().trim()}`,
    );
  const ruleset = JSON.parse(read.stdout.toString()) as Ruleset;
  if (ruleset.enforcement !== "active")
    fail(
      `Ruleset ${id} (${ruleset.name ?? "unnamed"}) is ${ruleset.enforcement}, so main requires none of ${LIST}'s checks. Turn it on, or name the ruleset that is.`,
    );
  const required = requiredByRuleset(ruleset);
  const { notListed, notRequired } = differences(listed, required);
  if (notListed.length || notRequired.length)
    fail(
      `${LIST} does not match ruleset ${id} (${required.join(", ") || "nothing required"}).${notListed.length ? ` Required but not listed: ${notListed.join(", ")}.` : ""}${notRequired.length ? ` Listed but not required: ${notRequired.join(", ")}.` : ""} Change the list or the ruleset so they agree.`,
    );
  console.log(`${LIST} matches ruleset ${id}: ${required.join(", ")}.`);
}
