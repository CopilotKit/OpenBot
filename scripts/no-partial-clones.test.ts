/**
 * No workflow, composite action or script makes a partial clone or fetch: no `filter` on an
 * actions/checkout step, no `--filter=blob:...` or `--filter=tree:...` on a `git clone` or
 * `git fetch`, and no promisor remote set by hand.
 *
 * A partial clone has no file contents (blob:none) or no trees (tree:0) for the history it took, and
 * git fetches whatever it later reads from the remote, one connection at a time and with no
 * deadline. Those fetches failed CI again and again: "could not fetch <sha> from promisor remote" on
 * 18 and 20 Dec 2026, and on 14 Dec blobless checkouts on one Mac fetched until github.com refused
 * them. Every leader's default is a whole clone: actions/checkout fetches one commit, whole, unless
 * told otherwise; GitLab CI fetches a shallow, whole clone (GIT_DEPTH); Buildkite keeps a whole bare
 * mirror and clones from it. A job that needs history takes it whole (`fetch-depth: 0`), one that
 * does not takes a commit (`--depth=1`).
 *
 * A plain `sparse-checkout` (no `filter`) checks out a few files and reads only those; it is not
 * held here.
 */
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

// It reads every workflow, action and script (scripts/test-timeouts.ts).
setDefaultTimeout(15_000);

const ROOT = join(import.meta.dir, "..");

/** The files that run in CI or on a machine: workflows, actions and scripts, but no test or fixture. */
function scanned(): string[] {
  const listed = Bun.spawnSync(["git", "ls-files", "-z"], {
    cwd: ROOT,
    stdout: "pipe",
  });
  return listed.stdout
    .toString()
    .split("\0")
    .filter(Boolean)
    .filter(
      (path) =>
        /^\.github\/(workflows|actions|scripts)\/.+\.(ya?ml|sh|ts|js|mjs|py)$/.test(
          path,
        ) ||
        (/^(scripts|desktop\/scripts|\.github)\/.+\.(sh|ts|js|mjs|ps1|py)$/.test(
          path,
        ) &&
          !/\.test\.tsx?$/.test(path) &&
          !/(^|\/)fixtures?\//.test(path)),
    );
}

/** A partial clone or fetch, or a promisor set by hand, in a run step's or a script's text. */
const IN_TEXT: [RegExp, string][] = [
  [
    /--filter[= ]["']?(blob|tree):/,
    "a blob or tree filter on a clone or fetch",
  ],
  [
    /["']--filter["']\s*,\s*["'](blob|tree):/,
    "a blob or tree filter on a clone or fetch",
  ],
  [/partialclonefilter/i, "a partial clone filter set by hand"],
  [/remote\.[\w.$-]+\.promisor/, "a promisor remote set by hand"],
  [/extensions\.partialclone/i, "a partial clone set by hand"],
];

type Step = { uses?: string; with?: Record<string, unknown> };

/** Each problem in one file's text: a checkout's `filter`, and any partial fetch in its text. */
export function partialClones(path: string, text: string): string[] {
  const found: string[] = [];
  text.split("\n").forEach((line, i) => {
    for (const [pattern, what] of IN_TEXT)
      if (pattern.test(line)) found.push(`${path}:${i + 1}: ${what}`);
  });
  if (/\.ya?ml$/.test(path)) {
    const doc = (Bun.YAML.parse(text) ?? {}) as {
      jobs?: Record<string, { steps?: Step[] }>;
      runs?: { steps?: Step[] };
    };
    const lists: [string, Step[]][] = Object.entries(doc.jobs ?? {}).map(
      ([name, job]) => [name, job?.steps ?? []],
    );
    if (Array.isArray(doc.runs?.steps)) lists.push(["runs", doc.runs.steps]);
    for (const [job, steps] of lists)
      steps.forEach((step, i) => {
        if (
          typeof step?.uses === "string" &&
          step.uses.startsWith("actions/checkout@") &&
          step.with?.filter !== undefined &&
          String(step.with.filter).trim() !== ""
        )
          found.push(
            `${path} ${job} step ${i + 1}: actions/checkout with filter: ${String(step.with.filter)}`,
          );
      });
  }
  return found;
}

describe("no partial clones", () => {
  test("no workflow, action or script makes a partial clone or fetch", () => {
    const files = scanned();
    // It saw them: every workflow and every script.
    expect(
      files.filter((path) => path.startsWith(".github/workflows/")).length,
    ).toBeGreaterThan(20);
    expect(
      files.filter((path) => path.startsWith("scripts/")).length,
    ).toBeGreaterThan(50);
    const found = files.flatMap((path) =>
      partialClones(path, readFileSync(join(ROOT, path), "utf8")),
    );
    expect(found).toEqual([]);
  });

  test("the rule finds each partial clone this repository once made, and not a whole one", () => {
    // The lines removed on 20 Dec 2026, as they were.
    const workflow = `
jobs:
  changes:
    steps:
      - uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1
        with:
          fetch-depth: \${{ github.event_name == 'pull_request' && '0' || '1' }}
          filter: \${{ github.event_name == 'pull_request' && 'blob:none' || '' }}
      - uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1
        with:
          fetch-depth: 0
          filter: blob:none
      - run: bash scripts/retry.sh git fetch --no-tags --depth=1 --filter=blob:none origin '+refs/tags/v*:refs/tags/v*'
      - run: bash scripts/retry.sh git fetch --quiet --filter=blob:none origin "$base"
`;
    expect(partialClones("ci.yml", workflow)).toHaveLength(4);
    const script = [
      'git(["fetch", "--quiet", "--no-tags", "--depth=1", "--filter=blob:none", "origin", sha]);',
      'spawn(["git", "fetch", "--filter", "tree:0", "origin"]);',
      "git clone --bare --filter blob:none https://github.com/CopilotKit/OpenBot x.git",
      'git -C "$history" config remote.openbot.partialclonefilter tree:0',
      'git -C "$history" config remote.openbot.promisor true',
    ].join("\n");
    expect(partialClones("script.ts", script)).toHaveLength(5);

    const whole = `
jobs:
  changes:
    steps:
      - uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1
        with:
          fetch-depth: 0
      - uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1
        with:
          sparse-checkout: scripts/gh.sh
      - run: bash scripts/retry.sh git fetch --no-tags --depth=1 origin '+refs/tags/v*:refs/tags/v*'
      - run: docker ps --filter label=com.docker.compose.project=openbot
      - run: bun run --filter '*' build
`;
    expect(partialClones("ci.yml", whole)).toEqual([]);
  });
});
