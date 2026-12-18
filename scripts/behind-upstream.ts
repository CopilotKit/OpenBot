#!/usr/bin/env bun
/**
 * Behind upstream: a pin left behind a stable release of CopilotKit, AG-UI or CopilotKit
 * Intelligence for longer than a week goes red, once a day, in one issue.
 *
 * WHY. In December 2026 the back end shipped on Intelligence 0.17.22 while 0.18.0 and 0.18.1 were
 * out, and nothing said so. Renovate proposes an upgrade; nothing makes it land. Its CopilotKit pull
 * requests in both repositories sat red from 2 December, and its rule for the Intelligence chart only
 * arrived on 11 December. Neither Renovate nor Dependabot has a setting that fails when a pin is more
 * than N days behind (Renovate's minimumReleaseAge and Dependabot's cooldown only delay a proposal),
 * so this is the part no tool does: a monthly look at the registries, and one issue.
 *
 * WHAT IS CHECKED. The pins the calling repository ships on, as its own scripts/check-stable-pins.ts
 * reads them (`--list`), whose upstream is one of:
 *   - an npm package under @copilotkit/ or @ag-ui/: npm's registry, each version's publish time;
 *   - the Intelligence CLI OpenBot Desktop bundles: the `copilotkit` package on npm;
 *   - the `intelligence` dependency of a Chart.yaml: Intelligence's published chart,
 *     oci://ghcr.io/copilotkit/charts/intelligence, each tag's `org.opencontainers.image.created`.
 * Only stable releases count (x.y.z, no pre-release part). A release that was withdrawn never counts:
 * an npm version marked deprecated or unpublished, a chart tag deleted from the registry (0.17.24,
 * whose GitHub release still stands). The registry is the truth because it is what the pin resolves
 * against, and what Renovate reads.
 *
 * THE RULE. A pin is behind when a stable release newer than it has been out longer than the window
 * (7 days: Renovate waits 3 to propose one, which leaves 4 to land it). The release that counts is
 * the first one newer than the pin to come out, not the latest, so a project that releases every few
 * days never keeps a pin inside the window forever. A newer release still inside the window is said,
 * with the day it turns red, and is not red. A pin held by a dated exception, in prerelease-pins.json
 * (a pre-release, checked on every pull request by check-stable-pins) or in held-pins.json (a stable
 * pin held back on purpose: why, and until a day at most 30 days ahead), is said as held, with its
 * day, and is not red; the exception's own day forces the decision. A hold that has run out, runs
 * further than 30 days, says no why, or matches no pin any more is red.
 *
 * THE ISSUE. One issue, labelled `behind-upstream`, in the repository the workflow runs in: opened
 * (or reopened) when a pin is behind, naming each pin, the files it is in, the latest stable release
 * and when the first newer one came out, and Renovate's open pull request for it if there is one;
 * updated each day while red, with a comment when what is behind changes; closed the first day every
 * pin is current or held. Nobody is assigned and nothing goes to Slack: agents read the issue. GitHub
 * is read and written through the flaky-test watch's counted client, and an error there is a warning.
 * A registry that cannot be read fails the run and leaves the issue as it was: nothing is judged on
 * half the facts.
 *
 *   bun scripts/behind-upstream.ts --pins <pins.json> [--root <dir>] [--window <days>]
 *       [--ignore <path prefix>]... [--dry-run]
 *
 * --root is the calling repository's checkout (prerelease-pins.json and held-pins.json are read
 * there); --ignore leaves out pins in files under a path. Exits 1 when a pin is behind or a hold is
 * wrong, so the run itself is red too. GITHUB_REPOSITORY, GH_TOKEN (issues: write, pull-requests:
 * read) and GITHUB_RUN_ID name where the issue is kept.
 */
import { appendFileSync, existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { Exception, Pin } from "./check-stable-pins";
import { fetchWithRetry } from "./fetch-retry";
import { GitHub } from "./flaky-tests-watch";

export const LABEL = "behind-upstream";
export const TITLE =
  "Behind upstream: a pin is behind a stable CopilotKit or Intelligence release";
export const STATE_MARK = "behind-upstream-state";
/** Renovate waits 3 days to propose a release; 4 more to land it. */
export const WINDOW_DAYS = 7;
/** The longest a hold may run, as a pre-release exception. */
export const LONGEST_HOLD_DAYS = 30;
const DAY = 86_400_000;

/** Intelligence's published chart: what the bundle's `intelligence` dependency resolves against. */
export const INTELLIGENCE_CHART = "ghcr.io/copilotkit/charts/intelligence";

export type Release = { version: string; published: string };

export type Upstream =
  | { kind: "npm"; name: string }
  | { kind: "chart"; reference: string };

/** Where a pin's releases come from, or nothing for a pin this check does not watch. */
export function upstreamOf(pin: Pin): Upstream | undefined {
  if (/^@(copilotkit|ag-ui)\//.test(pin.name))
    return { kind: "npm", name: pin.name };
  if (pin.name === "copilotkit (Intelligence CLI)")
    return { kind: "npm", name: "copilotkit" };
  if (pin.name === "intelligence" && pin.file.endsWith("Chart.yaml"))
    return { kind: "chart", reference: INTELLIGENCE_CHART };
  return undefined;
}

export const upstreamKey = (upstream: Upstream) =>
  upstream.kind === "npm"
    ? `npm:${upstream.name}`
    : `oci:${upstream.reference}`;

const STABLE = /^\d+\.\d+\.\d+$/;
export const isStable = (version: string) => STABLE.test(version);
const order = (a: string, b: string) => Bun.semver.order(a, b);

// ---------------------------------------------------------------------------------------------
// The registries.

/** npm's stable releases of a package, each with its publish time; deprecated ones left out. */
export function npmReleases(packument: {
  versions?: Record<string, { deprecated?: unknown }>;
  time?: Record<string, string>;
}): Release[] {
  const releases: Release[] = [];
  for (const [version, manifest] of Object.entries(packument.versions ?? {})) {
    const published = packument.time?.[version];
    if (!isStable(version) || manifest.deprecated || !published) continue;
    releases.push({ version, published });
  }
  return releases;
}

async function fetchNpm(name: string): Promise<Release[]> {
  const url = `https://registry.npmjs.org/${name.replace("/", "%2F")}`;
  const response = await fetchWithRetry(url, {
    headers: { Accept: "application/json" },
  });
  if (!response.ok) throw new Error(`npm ${name}: HTTP ${response.status}`);
  return npmReleases(await response.json());
}

/**
 * Which of a chart's registry tags are stable releases that can make one of the pins behind: each
 * stable tag newer than the oldest pin, and the newest, for the report. A deleted tag (a withdrawn
 * release) is not in the list, and a release candidate is not stable. Pure.
 */
export function chartTagsToDate(
  tags: readonly string[],
  pins: readonly string[],
): string[] {
  const stable = tags.filter(isStable).sort(order);
  const oldestPin = pins.filter(isStable).sort(order)[0];
  const newest = stable.at(-1);
  return stable.filter(
    (tag) =>
      tag === newest || (oldestPin !== undefined && order(tag, oldestPin) > 0),
  );
}

/**
 * A chart's stable releases: the registry's tags (a deleted tag is a withdrawn release), each with
 * the time its manifest says it was created. Only the tags newer than `after` are dated, one
 * request each, and the newest: older ones can't make a pin behind.
 */
async function fetchChart(
  reference: string,
  after: string[],
): Promise<Release[]> {
  const [host, ...path] = reference.split("/");
  const repository = path.join("/");
  const tokenResponse = await fetchWithRetry(
    `https://${host}/token?scope=repository:${repository}:pull`,
  );
  if (!tokenResponse.ok)
    throw new Error(`${reference}: token, HTTP ${tokenResponse.status}`);
  const { token } = (await tokenResponse.json()) as { token: string };
  const auth = { Authorization: `Bearer ${token}` };
  const tagsResponse = await fetchWithRetry(
    `https://${host}/v2/${repository}/tags/list?n=10000`,
    { headers: auth },
  );
  if (!tagsResponse.ok)
    throw new Error(`${reference}: tags, HTTP ${tagsResponse.status}`);
  const { tags } = (await tagsResponse.json()) as { tags: string[] };
  const releases: Release[] = [];
  for (const tag of chartTagsToDate(tags, after)) {
    const manifest = await fetchWithRetry(
      `https://${host}/v2/${repository}/manifests/${tag}`,
      {
        headers: {
          ...auth,
          Accept: "application/vnd.oci.image.manifest.v1+json",
        },
      },
    );
    if (!manifest.ok)
      throw new Error(`${reference}:${tag}: manifest, HTTP ${manifest.status}`);
    const { annotations } = (await manifest.json()) as {
      annotations?: Record<string, string>;
    };
    const created = annotations?.["org.opencontainers.image.created"];
    if (!created)
      throw new Error(
        `${reference}:${tag} says no org.opencontainers.image.created`,
      );
    releases.push({ version: tag, published: created });
  }
  return releases;
}

// ---------------------------------------------------------------------------------------------
// The rule.

export type Hold = Exception & {
  source: "prerelease-pins.json" | "held-pins.json";
};

export type Verdict = {
  pin: Pin;
  upstream: string;
  status: "current" | "inside-window" | "behind" | "held" | "not-judged";
  latest?: Release;
  /** The first release newer than the pin to come out: the one whose age counts. */
  firstNewer?: Release;
  /** Inside the window: the day it turns red. */
  redOn?: string;
  hold?: Hold;
  note?: string;
};

const dayOf = (date: Date) => date.toISOString().slice(0, 10);
const addDays = (day: string, days: number) =>
  dayOf(new Date(Date.parse(`${day}T00:00:00Z`) + days * DAY));

/** One pin, against its upstream's stable releases. Pure. */
export function judge(
  pin: Pin,
  upstream: string,
  releases: readonly Release[],
  holds: readonly Hold[],
  now: Date,
  windowDays = WINDOW_DAYS,
): Verdict {
  const today = dayOf(now);
  const hold = holds.find(
    (candidate) =>
      candidate.name === pin.name &&
      candidate.version === pin.version &&
      candidate.until >= today,
  );
  const latest = [...releases]
    .sort((a, b) => order(a.version, b.version))
    .at(-1);
  if (hold) return { pin, upstream, status: "held", hold, latest };
  const version = pin.version.replace(/^=?v?/, "");
  if (!isStable(version))
    return {
      pin,
      upstream,
      status: "not-judged",
      latest,
      note: "not an exact stable version (a range, a pre-release or a build); check-stable-pins judges pre-releases",
    };
  const newer = releases.filter(
    (release) => order(release.version, version) > 0,
  );
  if (newer.length === 0) return { pin, upstream, status: "current", latest };
  const firstNewer = [...newer].sort(
    (a, b) => Date.parse(a.published) - Date.parse(b.published),
  )[0] as Release;
  const turnsRed = Date.parse(firstNewer.published) + windowDays * DAY;
  if (now.getTime() > turnsRed)
    return { pin, upstream, status: "behind", latest, firstNewer };
  return {
    pin,
    upstream,
    status: "inside-window",
    latest,
    firstNewer,
    redOn: dayOf(new Date(turnsRed)),
  };
}

/** What is wrong with the holds themselves, one line each. Pure. */
export function holdProblems(
  holds: readonly Hold[],
  pins: readonly Pin[],
  now: Date,
): string[] {
  const today = dayOf(now);
  const latest = addDays(today, LONGEST_HOLD_DAYS);
  const problems: string[] = [];
  for (const hold of holds) {
    const name = `${hold.name}@${hold.version}`;
    const used = pins.some(
      (pin) => pin.name === hold.name && pin.version === hold.version,
    );
    // A pre-release exception nothing uses is check-stable-pins' to fail, on every pull request.
    if (hold.source === "prerelease-pins.json" && !used) continue;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(hold.until))
      problems.push(`${hold.source}: ${name} has no until date (YYYY-MM-DD).`);
    else if (hold.until < today)
      problems.push(
        `${hold.source}: the hold on ${name} ran out on ${hold.until}. Move the pin, or renew the hold with a new reason.`,
      );
    else if (hold.until > latest)
      problems.push(
        `${hold.source}: the hold on ${name} runs to ${hold.until}, more than ${LONGEST_HOLD_DAYS} days ahead.`,
      );
    if (!hold.why?.trim())
      problems.push(`${hold.source}: the hold on ${name} says no why.`);
    if (!used)
      problems.push(
        `${hold.source}: nothing is pinned to ${name} any more. Remove the hold.`,
      );
  }
  return problems;
}

// ---------------------------------------------------------------------------------------------
// The report and the issue.

export type PullRequest = {
  number: number;
  title: string;
  body: string | null;
  html_url: string;
  user: { login: string } | null;
};

/** Renovate's open pull request that moves a package, if there is one. */
export function renovatePullFor(
  pulls: readonly PullRequest[],
  name: string,
): PullRequest | undefined {
  return pulls.find(
    (pull) =>
      /renovate/i.test(pull.user?.login ?? "") &&
      (pull.title.includes(name) ||
        (pull.body ?? "").includes(`[${name}]`) ||
        (pull.body ?? "").includes(`| ${name} |`)),
  );
}

// ---------------------------------------------------------------------------------------------
// Renovate proposes every watched pin.

export type RenovateRule = {
  matchManagers?: string[];
  matchFileNames?: string[];
  matchPackageNames?: string[];
  matchDatasources?: string[];
  matchUpdateTypes?: string[];
  matchDepTypes?: string[];
  matchDepNames?: string[];
  enabled?: boolean;
};
export type RenovateConfig = {
  enabledManagers?: string[];
  packageRules?: RenovateRule[];
};

/**
 * The Renovate manager that reads a package.json: `bun` when a bun lockfile sits beside it (or it
 * is a workspace of one), `npm` when a package-lock.json does. Renovate's bun manager starts from
 * each bun.lock and reads only the package.json beside it and its workspaces
 * (renovatebot/renovate, lib/modules/manager/bun/extract.ts), so a package.json with an npm lock
 * is the npm manager's or nobody's.
 */
export function renovateManagerOf(
  root: string,
  file: string,
): "bun" | "npm" | undefined {
  const dir = file.includes("/") ? file.slice(0, file.lastIndexOf("/")) : "";
  const at = (name: string) => existsSync(join(root, dir, name));
  if (at("bun.lock") || at("bun.lockb")) return "bun";
  if (at("package-lock.json")) return "npm";
  const workspaces: unknown = JSON.parse(
    readFileSync(join(root, "package.json"), "utf8"),
  ).workspaces;
  if (
    Array.isArray(workspaces) &&
    workspaces.some((pattern) =>
      new Bun.Glob(`${pattern}/package.json`).match(file),
    ) &&
    existsSync(join(root, "bun.lock"))
  )
    return "bun";
  return undefined;
}

/**
 * Whether Renovate proposes a new release of a pin: its manager is enabled, and the repository's
 * packageRules, read in order as Renovate applies them, leave it enabled. A rule that also matches
 * on update type, dependency type, data source or dependency name is skipped: it applies to some
 * releases of a pin, not to the pin. Without this, the monthly check goes red on a pin no rule
 * proposes, saying "none open" (December 2026: `@ag-ui/mastra` in agent-mastra/package.json).
 */
export function renovateProposes(
  config: RenovateConfig,
  pin: Pin,
  manager: string | undefined,
): boolean {
  if (!manager || !(config.enabledManagers ?? [manager]).includes(manager))
    return false;
  const matches = (patterns: string[] | undefined, value: string) =>
    patterns === undefined ||
    patterns.some((pattern) => new Bun.Glob(pattern).match(value));
  let enabled = true;
  for (const rule of config.packageRules ?? []) {
    if (
      rule.matchUpdateTypes ||
      rule.matchDepTypes ||
      rule.matchDatasources ||
      rule.matchDepNames ||
      rule.enabled === undefined
    )
      continue;
    if (rule.matchManagers && !rule.matchManagers.includes(manager)) continue;
    if (!matches(rule.matchFileNames, pin.file)) continue;
    if (!matches(rule.matchPackageNames, pin.name)) continue;
    enabled = rule.enabled;
  }
  return enabled;
}

export type Report = {
  verdicts: Verdict[];
  problems: string[];
  /** Renovate's pull request for each package that is behind or inside the window. */
  pulls: Record<string, { number: number; url: string }>;
  now: string;
  windowDays: number;
};

export const isRed = (report: Report) =>
  report.problems.length > 0 ||
  report.verdicts.some((verdict) => verdict.status === "behind");

const cell = (text: string) =>
  text.replaceAll("|", "\\|").replaceAll("\n", " ");
const ageDays = (published: string, now: string) =>
  Math.floor((Date.parse(now) - Date.parse(published)) / DAY);

type Row = { verdict: Verdict; files: string[] };

/** One row per package and pinned version: the same pin in several files is one row. */
function rows(verdicts: readonly Verdict[], status: Verdict["status"]): Row[] {
  const byPin = new Map<string, Row>();
  for (const verdict of verdicts) {
    if (verdict.status !== status) continue;
    const key = `${verdict.pin.name}@${verdict.pin.version}`;
    const row = byPin.get(key) ?? { verdict, files: [] };
    row.files.push(verdict.pin.file);
    byPin.set(key, row);
  }
  return [...byPin.values()].sort((a, b) =>
    a.verdict.pin.name.localeCompare(b.verdict.pin.name),
  );
}

function renovateCell(report: Report, verdict: Verdict): string {
  const pull = report.pulls[verdict.pin.name];
  return pull ? `[#${pull.number}](${pull.url})` : "none open";
}

function releaseCell(release: Release | undefined, now: string): string {
  return release
    ? `${release.version} (${release.published.slice(0, 10)}, ${ageDays(release.published, now)} days ago)`
    : "none";
}

/** The report, as markdown: the issue's table and the run's summary. */
export function renderReport(report: Report): string {
  const lines: string[] = [];
  const behind = rows(report.verdicts, "behind");
  if (behind.length) {
    lines.push(
      `**Behind** (a newer stable release has been out more than ${report.windowDays} days):`,
      "",
      "| Pin | Pinned | First newer release | Latest stable | Files | Renovate |",
      "| --- | --- | --- | --- | --- | --- |",
      ...behind.map(
        ({ verdict, files }) =>
          `| ${cell(verdict.pin.name)} | ${cell(verdict.pin.version)} | ${releaseCell(verdict.firstNewer, report.now)} | ${releaseCell(verdict.latest, report.now)} | ${files.map((file) => `\`${cell(file)}\``).join(", ")} | ${renovateCell(report, verdict)} |`,
      ),
      "",
    );
  }
  if (report.problems.length) {
    lines.push(
      "**Holds that are wrong:**",
      "",
      ...report.problems.map((p) => `- ${p}`),
      "",
    );
  }
  const waiting = rows(report.verdicts, "inside-window");
  if (waiting.length) {
    lines.push(
      "**Inside the window** (red on the day named unless the pin moves):",
      "",
      ...waiting.map(
        ({ verdict, files }) =>
          `- ${verdict.pin.name} ${verdict.pin.version}: ${verdict.firstNewer?.version} came out ${verdict.firstNewer?.published.slice(0, 10)} (latest ${verdict.latest?.version}); red on ${verdict.redOn}. Renovate: ${renovateCell(report, verdict)}. In ${files.join(", ")}.`,
      ),
      "",
    );
  }
  const held = rows(report.verdicts, "held");
  if (held.length) {
    lines.push(
      "**Held** (a dated exception holds it; its day forces the decision):",
      "",
      ...held.map(
        ({ verdict }) =>
          `- ${verdict.pin.name} ${verdict.pin.version}, held in ${verdict.hold?.source} until ${verdict.hold?.until} (latest stable ${verdict.latest?.version ?? "unknown"}): ${verdict.hold?.why}`,
      ),
      "",
    );
  }
  const current = rows(report.verdicts, "current");
  const notJudged = rows(report.verdicts, "not-judged");
  lines.push(
    `Current: ${current.length ? current.map(({ verdict }) => `${verdict.pin.name} ${verdict.pin.version}`).join(", ") : "none"}.`,
  );
  if (notJudged.length)
    lines.push(
      "",
      `Not judged: ${notJudged.map(({ verdict }) => `${verdict.pin.name} ${verdict.pin.version} (${verdict.note})`).join("; ")}.`,
    );
  return lines.join("\n");
}

export type State = {
  v: 1;
  /** What was red on the last red run, as "name@version" or a hold's line. */
  red: string[];
  /** The runs already counted, newest last. */
  runs: number[];
};

export type Issue = {
  number: number;
  title: string;
  state: "open" | "closed";
  body: string | null;
};

export type Run = { id: number; url: string };

export type Action =
  | { kind: "none"; why: string }
  | { kind: "open"; title: string; body: string }
  | {
      kind: "update";
      number: number;
      body: string;
      state?: "open" | "closed";
      comment?: string;
    };

const STATE_BLOCK = new RegExp(`<!-- ${STATE_MARK} (\\{.*?\\}) -->`, "s");

export function readState(body: string | null): State | undefined {
  const json = STATE_BLOCK.exec(body ?? "")?.[1];
  if (!json) return undefined;
  try {
    const state = JSON.parse(json) as State;
    return state.v === 1 ? state : undefined;
  } catch {
    return undefined;
  }
}

function redKeys(report: Report): string[] {
  return [
    ...new Set([
      ...report.verdicts
        .filter((verdict) => verdict.status === "behind")
        .map((verdict) => `${verdict.pin.name}@${verdict.pin.version}`),
      ...report.problems,
    ]),
  ].sort();
}

function renderBody(
  report: Report,
  run: Run,
  state: State,
  red: boolean,
): string {
  return [
    `The monthly Behind upstream check (scripts/behind-upstream.ts, from OpenBot's shared CI) reads each pin's upstream registry. A pin named here is behind a stable release that has been out more than ${report.windowDays} days. Move it: merge Renovate's pull request, or fix what keeps it red. If it is held back on purpose, write the hold in held-pins.json, with why and until (at most ${LONGEST_HOLD_DAYS} days ahead), so the decision has a date.`,
    "",
    red
      ? `**Last run: red,** in [run ${run.id}](${run.url}), on ${report.now.slice(0, 10)}.`
      : `**Last run: green,** in [run ${run.id}](${run.url}), on ${report.now.slice(0, 10)}.`,
    "",
    renderReport(report),
    "",
    `<!-- ${STATE_MARK} ${JSON.stringify(state)} -->`,
  ].join("\n");
}

/** What to do with the one issue after a run. Pure: it reads and changes nothing. */
export function planIssue(
  issue: Issue | undefined,
  report: Report,
  run: Run,
): Action {
  const previous = readState(issue?.body ?? null);
  if (previous?.runs.includes(run.id))
    return { kind: "none", why: `run ${run.id} is already counted` };
  const runs = [...(previous?.runs ?? []), run.id].slice(-60);
  const red = redKeys(report);
  if (red.length) {
    const state: State = { v: 1, red, runs };
    const body = renderBody(report, run, state, true);
    if (!issue) return { kind: "open", title: TITLE, body };
    const reopen = issue.state === "closed";
    const changed = JSON.stringify(previous?.red ?? []) !== JSON.stringify(red);
    const comment = reopen
      ? `Behind again in [run ${run.id}](${run.url}): ${red.join(", ")}. Reopened.`
      : changed
        ? `What is behind changed in [run ${run.id}](${run.url}): ${red.join(", ")}.`
        : undefined;
    return {
      kind: "update",
      number: issue.number,
      body,
      ...(reopen ? { state: "open" as const } : {}),
      ...(comment ? { comment } : {}),
    };
  }
  if (!issue || issue.state === "closed")
    return {
      kind: "none",
      why: "every pin current or held, and no open issue",
    };
  return {
    kind: "update",
    number: issue.number,
    body: renderBody(report, run, { v: 1, red: [], runs }, false),
    state: "closed",
    comment: `Current in [run ${run.id}](${run.url}): every pin is current with its upstream, or held with a date. Closed; it reopens the next day one is behind.`,
  };
}

export async function fileReport(
  github: GitHub,
  repository: string,
  report: Report,
  run: Run,
  dryRun: boolean,
): Promise<string> {
  const issues = (
    await github.call<(Issue & { pull_request?: unknown })[]>(
      "GET",
      `repos/${repository}/issues?labels=${LABEL}&state=all&sort=created&direction=asc&per_page=10`,
    )
  ).filter((issue) => !issue.pull_request && issue.title === TITLE);
  const action = planIssue(issues[0], report, run);
  if (action.kind === "none") return `Nothing to change: ${action.why}.`;
  if (dryRun)
    return action.kind === "open"
      ? "Would open the behind-upstream issue."
      : `Would change #${action.number}${action.state ? ` (${action.state})` : ""}.`;
  if (action.kind === "open") {
    const created = await github.call<{ number: number }>(
      "POST",
      `repos/${repository}/issues`,
      { title: action.title, body: action.body, labels: [LABEL] },
    );
    return `Opened #${created.number}.`;
  }
  await github.call("PATCH", `repos/${repository}/issues/${action.number}`, {
    body: action.body,
    ...(action.state ? { state: action.state } : {}),
    ...(action.state === "closed" ? { state_reason: "completed" } : {}),
  });
  if (action.comment)
    await github.call(
      "POST",
      `repos/${repository}/issues/${action.number}/comments`,
      { body: action.comment },
    );
  return `${action.state === "closed" ? "Closed" : action.state === "open" ? "Reopened" : "Updated"} #${action.number}.`;
}

// ---------------------------------------------------------------------------------------------

function readHolds(root: string): Hold[] {
  const read = (
    file: "prerelease-pins.json" | "held-pins.json",
    field: string,
  ) => {
    const path = join(root, file);
    if (!existsSync(path)) return [];
    const list = (
      JSON.parse(readFileSync(path, "utf8")) as Record<string, Exception[]>
    )[field];
    return (list ?? []).map((entry) => ({ ...entry, source: file }));
  };
  return [
    ...read("prerelease-pins.json", "exceptions"),
    ...read("held-pins.json", "holds"),
  ];
}

if (import.meta.main) {
  const args = process.argv.slice(2);
  const option = (name: string) => {
    const at = args.indexOf(name);
    return at >= 0 ? args[at + 1] : undefined;
  };
  const ignore = args.flatMap((arg, at) =>
    arg === "--ignore" && args[at + 1] ? [args[at + 1] as string] : [],
  );
  const pinsFile = option("--pins");
  if (!pinsFile) {
    console.error(
      "Usage: bun scripts/behind-upstream.ts --pins <pins.json> [--root <dir>] [--window <days>] [--ignore <path prefix>]... [--dry-run]",
    );
    process.exit(2);
  }
  const root = option("--root") ?? process.cwd();
  const windowDays = Number(option("--window") ?? WINDOW_DAYS);
  const now = new Date();
  const pins = (JSON.parse(readFileSync(pinsFile, "utf8")) as Pin[]).filter(
    (pin) => !ignore.some((prefix) => pin.file.startsWith(prefix)),
  );
  const holds = readHolds(root);

  // Each upstream once.
  const watched = pins.flatMap((pin) => {
    const upstream = upstreamOf(pin);
    return upstream ? [{ pin, upstream }] : [];
  });
  const byUpstream = new Map<string, { upstream: Upstream; pins: Pin[] }>();
  for (const { pin, upstream } of watched) {
    const key = upstreamKey(upstream);
    const entry = byUpstream.get(key) ?? { upstream, pins: [] };
    entry.pins.push(pin);
    byUpstream.set(key, entry);
  }
  const releases = new Map<string, Release[]>();
  const failed: string[] = [];
  for (const [key, { upstream, pins: its }] of byUpstream) {
    try {
      releases.set(
        key,
        upstream.kind === "npm"
          ? await fetchNpm(upstream.name)
          : await fetchChart(
              upstream.reference,
              its.map((pin) => pin.version),
            ),
      );
    } catch (error) {
      failed.push(`${key}: ${(error as Error).message}`);
    }
  }
  if (failed.length) {
    for (const line of failed)
      console.log(`::error title=Behind upstream::Could not read ${line}`);
    console.log(
      "Nothing judged and the issue left as it was: a registry could not be read.",
    );
    process.exit(1);
  }

  const verdicts = watched.map(({ pin, upstream }) =>
    judge(
      pin,
      upstreamKey(upstream),
      releases.get(upstreamKey(upstream)) ?? [],
      holds,
      now,
      windowDays,
    ),
  );
  const report: Report = {
    verdicts,
    problems: holdProblems(holds, pins, now),
    pulls: {},
    now: now.toISOString(),
    windowDays,
  };

  const said: string[] = [];
  let github: GitHub | undefined;
  try {
    const repository = process.env.GITHUB_REPOSITORY ?? "";
    const id = Number(process.env.GITHUB_RUN_ID);
    const run: Run = {
      id,
      url: `${process.env.GITHUB_SERVER_URL || "https://github.com"}/${repository}/actions/runs/${id}`,
    };
    github = new GitHub(
      (process.env.GITHUB_API_URL || "https://api.github.com").replace(
        /\/+$/,
        "",
      ),
      process.env.GH_TOKEN ?? "",
    );
    const named = verdicts.filter(
      (verdict) =>
        verdict.status === "behind" || verdict.status === "inside-window",
    );
    if (named.length) {
      const pulls = await github.call<PullRequest[]>(
        "GET",
        `repos/${repository}/pulls?state=open&per_page=100`,
      );
      for (const verdict of named) {
        // Renovate names a package, and a chart's dependency, as the pin does.
        const pull = renovatePullFor(pulls, verdict.pin.name);
        if (pull)
          report.pulls[verdict.pin.name] = {
            number: pull.number,
            url: pull.html_url,
          };
      }
    }
    said.push(
      await fileReport(
        github,
        repository,
        report,
        run,
        args.includes("--dry-run"),
      ),
    );
  } catch (error) {
    const message = (error as Error).message;
    said.push(`The issue was not changed: ${message}.`);
    console.log(`::warning title=Behind upstream issue::${message}.`);
  }
  said.push(`${github?.requests ?? 0} request(s) to GitHub.`);
  const text = `### Behind upstream\n\n${renderReport(report)}\n\n${said.map((line) => `- ${line}`).join("\n")}\n`;
  console.log(text);
  if (process.env.GITHUB_STEP_SUMMARY)
    appendFileSync(process.env.GITHUB_STEP_SUMMARY, text);
  if (isRed(report)) {
    console.log(
      `::error title=Behind upstream::${redKeys(report).join(", ")}: behind a stable release out more than ${windowDays} days, or a hold that is wrong.`,
    );
    process.exit(1);
  }
}
