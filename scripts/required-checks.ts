/**
 * THE LIST OF REQUIRED CHECKS MATCHES THE RULESETS THAT REQUIRE THEM. .github/required-checks.json
 * names each check main's rulesets require, its workflow and its job; scripts/required-checks.test.ts
 * holds each to a job that runs on every pull request, and the stop action
 * (.github/actions/stop-on-failure) lets only their workflows' failures stop a pull request's checks.
 * It is kept by hand, so it can drift from the rulesets: a check required later but not listed would
 * never stop anything, and one listed but no longer required would still stop everything. This
 * compares the list with the rulesets as GitHub reports them (GET /repos/{owner}/{repo}/rulesets/{id})
 * and fails on any difference, or on a ruleset that is not enforced.
 *
 * A check names its ruleset (`ruleset`, by name) when it is not the main one (RULESET_ID).
 *
 * A CHECK POSTED FROM OUTSIDE THIS REPOSITORY IS REQUIRED BY A RULESET NOBODY CAN BYPASS (17 Dec 2026).
 * Such a check (`posted`) is another repository's answer about this one: whether what it builds on
 * still holds after this pull request. A ruleset with anyone on its bypass list lets that person's
 * merge go past a missing or red answer without a word: GitHub merges for a bypass actor as if the
 * rule were not there. OpenBot PR 4196 merged that way at 00:36Z with no answer on its head (the
 * server's sweep had not reached it), and the server's next check of OpenBot main went red; 34 of the
 * 80 merges before it had no green answer at their head either. So each posted check's ruleset must
 * have an empty bypass list, as "main is green" and "release freeze" already do. The checks of this
 * repository's own jobs may stay in a ruleset admins can bypass, for a CI-only merge that skips CI's
 * full run (CONTRIBUTING.md, "One CI process"). GitHub's own advice is the same layering: a narrow
 * bypass list on one ruleset, an empty one on another
 * (https://github.blog/news-insights/product-news/github-repository-rules-are-now-generally-available/).
 *
 * Run on main, not on every pull request: the rulesets change in the repository's settings, not in a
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
 * outside it (`posted` says by whom), which is no workflow here. `ruleset` names the ruleset that
 * requires it, when that is not the main one.
 */
export type Listed = {
  checks: {
    context: string;
    workflow?: string;
    job?: string;
    posted?: string;
    stops?: boolean;
    ruleset?: string;
    integration_id?: number;
  }[];
};

/** A ruleset as "Get a repository ruleset" returns it; only required status checks and who may bypass them matter here. */
export type Ruleset = {
  id: number;
  name?: string;
  enforcement: string;
  bypass_actors?: {
    actor_id: number | null;
    actor_type: string;
    bypass_mode?: string;
  }[];
  rules?: {
    type: string;
    parameters?: {
      required_status_checks?: { context: string; integration_id?: number }[];
    };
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

/** The names of the other rulesets the list names, which the check reads besides the main one. */
export const rulesetsNamed = (listed: Listed): string[] =>
  [
    ...new Set(
      listed.checks.flatMap((check) => (check.ruleset ? [check.ruleset] : [])),
    ),
  ].sort();

/** Who a ruleset lets bypass it, in words: empty when nobody can. */
export const bypassers = (ruleset: Ruleset): string[] =>
  (ruleset.bypass_actors ?? []).map((actor) =>
    actor.actor_id === null
      ? actor.actor_type
      : `${actor.actor_type} ${actor.actor_id}`,
  );

/**
 * Everything wrong with the list against the rulesets: `main` is the ruleset RULESET_ID names, and
 * `named` each other ruleset the list names, by its name (missing when no ruleset has that name).
 */
export function problems(
  listed: Listed,
  main: Ruleset,
  named: Readonly<Record<string, Ruleset | undefined>>,
): string[] {
  const out: string[] = [];
  const groups: {
    label: string;
    ruleset: Ruleset | undefined;
    key?: string;
  }[] = [
    { label: `ruleset ${main.id}`, ruleset: main },
    ...rulesetsNamed(listed).map((name) => ({
      label: `ruleset "${name}"`,
      ruleset: named[name],
      key: name,
    })),
  ];
  for (const { label, ruleset, key } of groups) {
    const own: Listed = {
      checks: listed.checks.filter((check) => check.ruleset === key),
    };
    if (!ruleset) {
      out.push(
        `${LIST} names ${label} for ${own.checks.map((check) => check.context).join(", ")}, and main has no ruleset by that name. Make it, or name the ruleset that requires them.`,
      );
      continue;
    }
    if (ruleset.enforcement !== "active") {
      out.push(
        `Ruleset ${ruleset.id} (${ruleset.name ?? "unnamed"}) is ${ruleset.enforcement}, so main requires none of ${own.checks.map((check) => check.context).join(", ")}. Turn it on, or name the ruleset that is.`,
      );
      continue;
    }
    const required = requiredByRuleset(ruleset);
    const { notListed, notRequired } = differences(own, required);
    if (notListed.length || notRequired.length)
      out.push(
        `${LIST} does not match ${label} (${required.join(", ") || "nothing required"}).${notListed.length ? ` Required but not listed: ${notListed.join(", ")}.` : ""}${notRequired.length ? ` Listed but not required: ${notRequired.join(", ")}.` : ""} Change the list or the ruleset so they agree.`,
      );
    const sources = (ruleset.rules ?? [])
      .filter((rule) => rule.type === "required_status_checks")
      .flatMap((rule) => rule.parameters?.required_status_checks ?? []);
    for (const check of own.checks) {
      if (
        check.integration_id !== undefined &&
        !sources.some(
          (source) =>
            source.context === check.context &&
            source.integration_id === check.integration_id,
        )
      )
        out.push(
          `${check.context} in ${label} does not require integration ${check.integration_id}.`,
        );
    }
    const who = bypassers(ruleset);
    const posted = own.checks.filter((check) => check.posted !== undefined);
    if (posted.length && who.length)
      out.push(
        `${posted.map((check) => check.context).join(", ")} is posted from outside this repository, and ${label} (${ruleset.name ?? "unnamed"}) lets ${who.join(", ")} bypass it: an admin merge goes past a missing or red answer without a word. Require it in a ruleset with nobody on its bypass list, and name that ruleset in ${LIST}.`,
      );
  }
  return out;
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
  const read = <T>(path: string): T => {
    const run = Bun.spawnSync([...GH, "api", path]);
    if (run.exitCode !== 0)
      fail(
        `Could not read ${path} of ${repository}: ${run.stderr.toString().trim()}`,
      );
    return JSON.parse(run.stdout.toString()) as T;
  };
  const main = read<Ruleset>(`repos/${repository}/rulesets/${id}`);
  const named: Record<string, Ruleset | undefined> = {};
  const names = rulesetsNamed(listed);
  if (names.length) {
    // The repository's rulesets, by name; each named one read whole for its rules and bypass list.
    const all = read<{ id: number; name: string }[]>(
      `repos/${repository}/rulesets?per_page=100`,
    );
    for (const name of names) {
      const found = all.find((ruleset) => ruleset.name === name);
      named[name] = found
        ? read<Ruleset>(`repos/${repository}/rulesets/${found.id}`)
        : undefined;
    }
  }
  const found = problems(listed, main, named);
  if (found.length) fail(found.join(" "));
  console.log(
    `${LIST} matches ruleset ${id}${names.length ? ` and ${names.map((name) => `"${name}"`).join(", ")}` : ""}: ${listed.checks.map((check) => check.context).join(", ")}.`,
  );
}
