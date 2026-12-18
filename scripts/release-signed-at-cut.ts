/**
 * Which Release signing run signed this release at its cut, if any: Publish release's
 * `signed installers` attaches that run's installers instead of signing the release again.
 *
 * Release signing (release-signing.yml) signs a stable release's Desktop builds on its release PR's
 * branch, `release/publish/vX.Y.Z`, as soon as the PR is open. The release commit is the PR merged
 * into main, a different commit, so what is checked is what matters: the source. A run is taken only
 * when the commit it signed has exactly the release commit's tree (git's own hash of every file), so
 * the installers are built from the very files the release publishes. Anything else, a PR changed
 * after the cut, a run that failed or was cancelled, a candidate or beta, or anything this cannot
 * read, means none is taken, and Publish release signs the release from its tag as it always did.
 *
 * A run still signing is waited for, up to WAIT_MINUTES (default 60), 30 seconds between looks.
 *
 * Usage: bun scripts/release-signed-at-cut.ts <version> <release commit>
 *   GITHUB_REPOSITORY, GH_TOKEN   as in Actions
 *   GITHUB_OUTPUT                 receives `run`, `sha`, `mac_arm64`, `mac_x64`, `windows`, `updater`
 *                                 (all empty when none is taken)
 */
import { appendFileSync } from "node:fs";
import { GH } from "./gh";
import { newerFirst } from "./run-order";

export const WORKFLOW = ".github/workflows/release-signing.yml";

/** A workflow run, as the REST API lists it. Only the fields read here. */
export type Run = {
  id: number;
  head_branch: string | null;
  head_sha: string;
  path: string;
  event: string;
  status: string;
  conclusion: string | null;
  run_attempt: number;
  created_at: string;
};

/** An artifact, as the REST API lists a run's. */
export type Artifact = { name: string; expired: boolean };

export type Choice =
  | { run: Run; reason: string }
  | { run: null; reason: string };

/**
 * The newest Release signing run of this release's branch that signed the release commit's tree and
 * has not failed. `treeOf` gives a commit's tree, or null when it cannot be read.
 */
export function pickRun(
  runs: Run[],
  version: string,
  releaseTree: string,
  treeOf: (sha: string) => string | null,
): Choice {
  if (!/^v\d+\.\d+\.\d+$/.test(version)) {
    return {
      run: null,
      reason: `${version} is not a stable release; a candidate or beta is signed from its tag.`,
    };
  }
  const branch = `release/publish/${version}`;
  const ours = runs
    .filter(
      (run) =>
        run.path === WORKFLOW &&
        run.event === "workflow_dispatch" &&
        run.head_branch === branch,
    )
    .sort(newerFirst);
  if (ours.length === 0) {
    return { run: null, reason: `Nothing signed ${branch} at the cut.` };
  }
  const reasons: string[] = [];
  for (const run of ours) {
    if (run.status === "completed" && run.conclusion !== "success") {
      reasons.push(`run ${run.id} ended ${run.conclusion}`);
      continue;
    }
    const tree = treeOf(run.head_sha);
    if (tree === null) {
      reasons.push(`run ${run.id}: could not read ${run.head_sha}'s tree`);
      continue;
    }
    if (tree !== releaseTree) {
      reasons.push(
        `run ${run.id} signed ${run.head_sha}, whose tree ${tree} is not the release's ${releaseTree}`,
      );
      continue;
    }
    return {
      run,
      reason: `Run ${run.id} signed ${run.head_sha}, the release's own tree ${releaseTree}.`,
    };
  }
  return {
    run: null,
    reason: `No run signed this release: ${reasons.join("; ")}.`,
  };
}

export type Installers = {
  mac_arm64: string;
  mac_x64: string;
  windows: string;
  /** Empty for a build without the updater. */
  updater: string;
};

/**
 * The artifacts that run signed, the latest attempt of each: a run whose failed jobs were run again
 * keeps the first attempt's artifacts for the jobs that passed, under that attempt's number.
 */
export function pickInstallers(
  artifacts: Artifact[],
  runId: number,
): Installers | { error: string } {
  const latest = (prefix: string) => {
    const pattern = new RegExp(`^${prefix}-${runId}-(\\d+)$`);
    let best: { name: string; attempt: number } | null = null;
    for (const artifact of artifacts) {
      if (artifact.expired) continue;
      const match = pattern.exec(artifact.name);
      if (!match) continue;
      const attempt = Number(match[1]);
      if (!best || attempt > best.attempt)
        best = { name: artifact.name, attempt };
    }
    return best?.name ?? "";
  };
  const found: Installers = {
    mac_arm64: latest("openbot-macos-signed-darwin-aarch64"),
    mac_x64: latest("openbot-macos-signed-darwin-x86_64"),
    windows: latest("openbot-windows-signed"),
    updater: latest("openbot-windows-updater-signature"),
  };
  const missing = (["mac_arm64", "mac_x64", "windows"] as const).filter(
    (key) => !found[key],
  );
  if (missing.length > 0) {
    return { error: `Run ${runId} has no ${missing.join(", ")} artifact.` };
  }
  return found;
}

function gh(args: string[]): string | null {
  const result = Bun.spawnSync([...GH, ...args], {
    stdout: "pipe",
    stderr: "pipe",
  });
  if (result.exitCode !== 0) {
    console.error(`gh ${args.join(" ")}: ${result.stderr.toString().trim()}`);
    return null;
  }
  return result.stdout.toString();
}

function main(argv: string[]) {
  const [version, sha] = argv;
  const repo = process.env.GITHUB_REPOSITORY;
  if (!version || !sha || !repo) {
    throw new Error(
      "Usage: bun scripts/release-signed-at-cut.ts <version> <release commit>, with GITHUB_REPOSITORY set.",
    );
  }
  const output = (values: Record<string, string>) => {
    const lines = Object.entries(values).map(
      ([key, value]) => `${key}=${value}`,
    );
    if (process.env.GITHUB_OUTPUT) {
      appendFileSync(process.env.GITHUB_OUTPUT, `${lines.join("\n")}\n`);
    }
    console.log(lines.join("\n"));
  };
  const none = (reason: string) => {
    console.log(`::notice::${reason} Signing ${version} from its tag.`);
    output({
      run: "",
      sha: "",
      mac_arm64: "",
      mac_x64: "",
      windows: "",
      updater: "",
    });
  };

  const trees = new Map<string, string | null>();
  const treeOf = (commit: string) => {
    if (!trees.has(commit)) {
      const tree = gh([
        "api",
        `repos/${repo}/git/commits/${commit}`,
        "--jq",
        ".tree.sha",
      ]);
      trees.set(commit, tree?.trim() || null);
    }
    return trees.get(commit) ?? null;
  };
  const releaseTree = treeOf(sha);
  if (!releaseTree) return none(`Could not read the tree of ${sha}.`);
  const listed = gh([
    "api",
    `repos/${repo}/actions/workflows/release-signing.yml/runs?branch=${encodeURIComponent(`release/publish/${version}`)}&per_page=30`,
    "--jq",
    ".workflow_runs",
  ]);
  if (listed === null) return none("Could not list Release signing's runs.");
  const choice = pickRun(
    JSON.parse(listed) as Run[],
    version,
    releaseTree,
    treeOf,
  );
  console.log(choice.reason);
  if (!choice.run) return none(choice.reason);
  let run = choice.run;

  const deadline =
    Date.now() + Number(process.env.WAIT_MINUTES ?? "60") * 60_000;
  while (run.status !== "completed") {
    if (Date.now() >= deadline) {
      return none(
        `Run ${run.id} was still ${run.status} when the wait ran out.`,
      );
    }
    // A look a minute: each is a request of the Actions token's hour (scripts/api-polls.ts).
    console.log(`Run ${run.id} is ${run.status}; looking again in a minute.`);
    Bun.sleepSync(60_000);
    const fresh = gh(["api", `repos/${repo}/actions/runs/${run.id}`]);
    if (fresh !== null) run = JSON.parse(fresh) as Run;
  }
  if (run.conclusion !== "success") {
    return none(`Run ${run.id} ended ${run.conclusion}.`);
  }

  const artifacts = gh([
    "api",
    `repos/${repo}/actions/runs/${run.id}/artifacts?per_page=100`,
    "--jq",
    ".artifacts",
  ]);
  if (artifacts === null)
    return none(`Could not list run ${run.id}'s artifacts.`);
  const installers = pickInstallers(
    JSON.parse(artifacts) as Artifact[],
    run.id,
  );
  if ("error" in installers) return none(installers.error);
  output({ run: String(run.id), sha: run.head_sha, ...installers });
}

if (import.meta.main) {
  try {
    main(process.argv.slice(2));
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  }
}
