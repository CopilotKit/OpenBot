/**
 * What `get_code_from_github` and `save_code_to_github` answer, and what a save's approval previews,
 * read for their cards. The shapes are the engine's (`CheckoutResult`, `SavePlan`, `SaveResult` in
 * the backend's server/src/github-code/ports.ts). Read defensively, as every settings card reads its
 * answer: a field that isn't there, or isn't what it should be, is left out, never guessed.
 *
 * A save's approval stores its preview through the approval preview, which cuts a string over 2,000
 * characters and a list over 20 items. So the plan read here may hold a diff cut short and only the
 * first 20 commits or files; the counts the preview kept say how many there are in all.
 */

export type ChangedFileStatus = "added" | "modified" | "deleted" | "renamed";

export type ChangedFile = {
  path: string;
  status: ChangedFileStatus;
  previousPath?: string;
  additions: number;
  deletions: number;
  binary: boolean;
};

/** A commit a save writes or wrote. `sha` and `url` once it is on GitHub; `local` before. */
export type SaveCommit = {
  title: string;
  sha?: string;
  local?: string;
  url?: string;
};

export type SavePullRequest = {
  /** What the save does or did to it. */
  action: "open" | "opened" | "change_base" | "retargeted" | "unchanged";
  number?: number;
  title?: string;
  url?: string;
  base: string;
  previousBase?: string;
};

/** A save, as its card draws it: from the plan while it waits, from the result once it ran. */
export type SaveView = {
  repository: string;
  repositoryUrl: string;
  branch: string;
  /** The branch on GitHub, where it is there to open. */
  branchUrl?: string;
  /** The branch is new on GitHub. */
  isNew: boolean;
  /** Commits on GitHub's branch that leave it: how many, what they were called, where it was. */
  replaced?: { commits: number; titles: string[]; previousCommit?: string };
  commits: SaveCommit[];
  /** How many commits in all, where the list was cut to fewer. */
  commitCount: number;
  files: ChangedFile[];
  fileCount: number;
  diff: string;
  diffTruncated: boolean;
  pullRequest?: SavePullRequest;
};

/** Getting code onto the Bot's computer, as its card draws it. */
export type CheckoutView = {
  repository: string;
  url: string;
  folder: string;
  checkedOut: string;
  branches: { name: string; commit: string; url?: string }[];
  pullRequest?: {
    number: number;
    url?: string;
    title: string;
    base: string;
    head: string;
    commits: number;
  };
  verified: boolean;
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  Boolean(value) && typeof value === "object" && !Array.isArray(value);

const text = (value: unknown): string =>
  typeof value === "string" ? value.trim() : "";

const count = (value: unknown): number =>
  typeof value === "number" && Number.isFinite(value) && value >= 0
    ? Math.floor(value)
    : 0;

/** Only a web address becomes a link: anything else in an answer is never followed. */
export const webAddress = (value: unknown): string | undefined =>
  typeof value === "string" && /^https:\/\//i.test(value.trim())
    ? value.trim()
    : undefined;

/** A commit as people say it: its first seven characters, as GitHub shows one. */
export const shortSha = (sha: string): string => sha.slice(0, 7);

/** `owner/repo`, the way GitHub names a repository. */
const repositoryName = (value: unknown): string => {
  const name = text(value);
  return /^[\w.-]+\/[\w.-]+$/.test(name) ? name : "";
};

/** A repository's page on GitHub, from what the answer said or from its name. */
function repositoryUrlOf(url: unknown, repository: string): string {
  return (
    webAddress(url) ??
    (repository ? `https://github.com/${repository}` : "https://github.com")
  );
}

/** A branch's page on GitHub: what the answer said, or the repository's `tree/<branch>`. */
function branchUrlOf(
  url: unknown,
  repositoryUrl: string,
  branch: string,
): string {
  return (
    webAddress(url) ??
    `${repositoryUrl}/tree/${branch.split("/").map(encodeURIComponent).join("/")}`
  );
}

const STATUSES: readonly ChangedFileStatus[] = [
  "added",
  "modified",
  "deleted",
  "renamed",
];

function filesOf(value: unknown): ChangedFile[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((file): ChangedFile[] => {
    if (!isRecord(file)) return [];
    const path = text(file.path);
    if (!path) return [];
    const status = STATUSES.includes(file.status as ChangedFileStatus)
      ? (file.status as ChangedFileStatus)
      : "modified";
    const previousPath = text(file.previousPath);
    return [
      {
        path,
        status,
        ...(previousPath ? { previousPath } : {}),
        additions: count(file.additions),
        deletions: count(file.deletions),
        binary: file.binary === true,
      },
    ];
  });
}

/** The most items of a list the approval preview keeps. */
const PREVIEW_LIST_CAP = 20;

/**
 * How many of a thing the save has in all, where its list may have been cut: the number in the
 * preview's own sentence ("Save 34 commits to …") or rows, or the list's length.
 */
function totalOf(listed: number, change: unknown, noun: RegExp): number {
  // Under the preview's cap of 20 the list is whole, and a number in the sentence may be another's.
  if (listed < PREVIEW_LIST_CAP) return listed;
  const words: string[] = [];
  if (isRecord(change)) {
    words.push(text(change.summary));
    if (Array.isArray(change.changes))
      for (const row of change.changes)
        if (isRecord(row)) words.push(text(row.label), text(row.after));
  }
  let most = listed;
  for (const said of words) {
    const match = said.match(
      new RegExp(`(\\d[\\d,]*)\\s+(?:${noun.source})`, "i"),
    );
    if (match?.[1]) most = Math.max(most, Number(match[1].replace(/,/g, "")));
  }
  return most;
}

function pullRequestOf(value: unknown): SavePullRequest | undefined {
  if (!isRecord(value)) return undefined;
  const action = value.action;
  if (
    action !== "open" &&
    action !== "opened" &&
    action !== "change_base" &&
    action !== "retargeted" &&
    action !== "unchanged"
  )
    return undefined;
  const base = text(value.base);
  if (!base) return undefined;
  const number = count(value.number);
  const title = text(value.title);
  const url = webAddress(value.url);
  const previousBase = text(value.previousBase);
  return {
    action,
    base,
    ...(number ? { number } : {}),
    ...(title ? { title } : {}),
    ...(url ? { url } : {}),
    ...(previousBase ? { previousBase } : {}),
  };
}

/** The commits on GitHub a plan replaces: `replaces` in a plan, or in a result's `after`. */
function replacesOf(
  value: unknown,
): { commits: number; titles: string[] } | undefined {
  if (!isRecord(value)) return undefined;
  const commits = count(value.commits);
  const titles = Array.isArray(value.titles)
    ? value.titles.map(text).filter(Boolean)
    : [];
  if (!commits && titles.length === 0) return undefined;
  return { commits: Math.max(commits, titles.length), titles };
}

/**
 * The plan a save's approval waits on (`change.after`, a `SavePlan`), or undefined when it isn't one.
 * `change` is the whole preview, for the counts its sentence and rows keep when a list was cut.
 */
export function savePlanOf(
  plan: unknown,
  change?: unknown,
): SaveView | undefined {
  if (!isRecord(plan)) return undefined;
  const repository = repositoryName(plan.repository);
  const branch = text(plan.branch);
  if (!repository || !branch) return undefined;
  const repositoryUrl = repositoryUrlOf(plan.repositoryUrl, repository);
  const isNew = plan.remoteHead === null || plan.remoteHead === undefined;
  const commits = Array.isArray(plan.commits)
    ? plan.commits.flatMap((commit): SaveCommit[] => {
        if (!isRecord(commit)) return [];
        const title = text(commit.title);
        const local = text(commit.local);
        return title ? [{ title, ...(local ? { local } : {}) }] : [];
      })
    : [];
  const files = filesOf(plan.files);
  const replaced = replacesOf(plan.replaces);
  const pullRequest = pullRequestOf(plan.pullRequest);
  return {
    repository,
    repositoryUrl,
    branch,
    // A branch the save makes isn't on GitHub yet: nothing to open.
    ...(isNew
      ? {}
      : { branchUrl: branchUrlOf(plan.branchUrl, repositoryUrl, branch) }),
    isNew,
    ...(replaced ? { replaced } : {}),
    commits,
    commitCount: totalOf(commits.length, change, /commits?\b/),
    files,
    fileCount: totalOf(files.length, change, /files?\b/),
    diff: typeof plan.diff === "string" ? plan.diff : "",
    // The preview cuts a long string and ends it "…": cut short, though the plan didn't say so.
    diffTruncated:
      plan.diffTruncated === true ||
      (typeof plan.diff === "string" && plan.diff.endsWith("…")),
    ...(pullRequest ? { pullRequest } : {}),
  };
}

/** What a save did (`SaveResult`, with its preview's fields beside it), or undefined. */
export function saveResultOf(value: unknown): SaveView | undefined {
  if (!isRecord(value)) return undefined;
  const repository = repositoryName(value.repository);
  const branch = text(value.branch);
  if (!repository || !branch || !Array.isArray(value.commits)) return undefined;
  const repositoryUrl = repositoryUrlOf(value.repositoryUrl, repository);
  const commits = value.commits.flatMap((commit): SaveCommit[] => {
    if (!isRecord(commit)) return [];
    const title = text(commit.title);
    const sha = text(commit.sha);
    if (!title) return [];
    const url =
      webAddress(commit.url) ??
      (/^[0-9a-f]{7,40}$/i.test(sha)
        ? `${repositoryUrl}/commit/${sha}`
        : undefined);
    return [{ title, ...(sha ? { sha } : {}), ...(url ? { url } : {}) }];
  });
  const files = filesOf(value.files);
  const pullRequest = pullRequestOf(value.pullRequest);
  // The titles of what left the branch are the plan's: the result says how many and where it was.
  const planned = isRecord(value.after)
    ? replacesOf(value.after.replaces)
    : undefined;
  const replaced = isRecord(value.replaced)
    ? (() => {
        const left = count(value.replaced.commits);
        const previousCommit = text(value.replaced.previousCommit);
        return {
          commits: Math.max(left, planned?.titles.length ?? 0),
          titles: planned?.titles ?? [],
          ...(previousCommit ? { previousCommit } : {}),
        };
      })()
    : undefined;
  return {
    repository,
    repositoryUrl,
    branch,
    branchUrl: branchUrlOf(value.branchUrl, repositoryUrl, branch),
    isNew: value.created === true,
    ...(replaced ? { replaced } : {}),
    commits,
    commitCount: commits.length,
    files,
    fileCount: files.length,
    diff: typeof value.diff === "string" ? value.diff : "",
    diffTruncated: value.diffTruncated === true,
    ...(pullRequest ? { pullRequest } : {}),
  };
}

/** What getting code onto the computer did (`CheckoutResult`), or undefined. */
export function checkoutResultOf(value: unknown): CheckoutView | undefined {
  if (!isRecord(value)) return undefined;
  const repository = repositoryName(value.repository);
  const folder = text(value.folder);
  if (!repository || !folder) return undefined;
  const url = repositoryUrlOf(value.url, repository);
  const branches = Array.isArray(value.branches)
    ? value.branches.flatMap((branch): CheckoutView["branches"] => {
        if (!isRecord(branch)) return [];
        const name = text(branch.name);
        if (!name) return [];
        return [
          {
            name,
            commit: text(branch.commit),
            url: branchUrlOf(branch.url, url, name),
          },
        ];
      })
    : [];
  const pr = isRecord(value.pullRequest) ? value.pullRequest : undefined;
  const number = count(pr?.number);
  const prUrl = webAddress(pr?.url);
  return {
    repository,
    url,
    folder,
    checkedOut: text(value.checkedOut),
    branches,
    ...(pr && number
      ? {
          pullRequest: {
            number,
            ...(prUrl ? { url: prUrl } : {}),
            title: text(pr.title),
            base: text(pr.base),
            head: text(pr.head),
            commits: count(pr.commits),
          },
        }
      : {}),
    verified: value.verified !== false,
  };
}
