/**
 * Every download CI makes from outside the runner survives a network blip, and nothing CI needs from
 * git is downloaded at all.
 *
 * On 10 Dec 2026 a CI job read a release's api/openapi.yaml with `curl -fsSL --retry 3` from
 * raw.githubusercontent.com, the connection failed (exit 7), and a main branch went red. curl's
 * --retry alone does not retry that: "a refused connection is not considered a transient error and
 * therefore would not otherwise trigger a retry" (--retry-connrefused), and only "a timeout, an FTP
 * 4xx response code or an HTTP 408, 429, 500, 502, 503, 504" count as transient (--retry);
 * --retry-all-errors retries on any error (https://curl.se/docs/manpage.html). And the file was in
 * git all along.
 *
 * Held to, across every workflow, composite action and CI script (.github/, scripts/,
 * desktop/scripts/):
 * - a curl to anything but this machine carries `--retry 5` (or more), `--retry-all-errors`,
 *   `--retry-connrefused`, `--retry-max-time` and `--connect-timeout` (desktop/scripts/download.sh
 *   carries them for the desktop scripts);
 * - wget is not used (curl, with those flags, is the one downloader);
 * - `gh release download` and `gh release list` run through scripts/retry.sh, and PowerShell's
 *   Invoke-WebRequest carries -MaximumRetryCount, which retries only a 4xx/5xx answer
 *   (https://learn.microsoft.com/en-us/powershell/module/microsoft.powershell.utility/invoke-webrequest),
 *   inside a loop that retries a failed connection too;
 * - a CI script's HTTP request to anything but this machine goes through scripts/fetch-retry.ts
 *   (`fetchWithRetry`), never a bare fetch();
 * - nothing reads this repository over raw.githubusercontent.com: its files are in git
 *   (scripts/git-file.ts reads them from there).
 * A line that is not a download (a probe meant to fail fast, a request to a model under test) says
 * so on the line before: `# not a download: <why>` (or `// not a download: <why>`).
 */
import {
  afterAll,
  afterEach,
  beforeEach,
  describe,
  expect,
  setDefaultTimeout,
  test,
} from "bun:test";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fetchWithRetry } from "./fetch-retry";
import { fetchRefs, fileAt, gitIn } from "./git-file";
import { atTestEnd, waitUntil } from "../tests/support/wait-until";

// Each test starts processes (scripts/test-timeouts.test.ts): a loaded runner's spawns take longer than bun's 5 s.
setDefaultTimeout(30_000);

const ROOT = join(import.meta.dir, "..");

const SCANNED =
  /^(\.github\/.+\.(ya?ml|sh|ts|ps1)|scripts\/.+\.(sh|ts)|desktop\/scripts\/.+\.(sh|ts|ps1))$/;
const NOT_SCANNED =
  /\.test\.ts$|(^|\/)fixtures?\/|\.fixtures?\b|fakes?\.ts$|scripts\/test-timings/;
const RAW_SCANNED =
  /^(\.github|scripts|desktop\/scripts|tests)\/.+\.(ya?ml|sh|ts)$/;
const SELF = "scripts/ci-downloads.test.ts";

const LOCAL = /127\.0\.0\.1|localhost|\[::1\]|0\.0\.0\.0/;
const MARK = /(#|\/\/)\s*not a download: \S/;
const VALUE = String.raw`(\d+|"?\$\{?[A-Z_]+\}?"?)`;
const CURL_FLAGS = [
  /--retry[ =]([5-9]|\d{2,}|"?\$\{?[A-Z_]+\}?"?)(\s|$)/,
  /--retry-all-errors\b/,
  /--retry-connrefused\b/,
  new RegExp(`--retry-max-time[ =]${VALUE}`),
  new RegExp(`--connect-timeout[ =]${VALUE}`),
];
const NAMES = [
  "--retry 5",
  "--retry-all-errors",
  "--retry-connrefused",
  "--retry-max-time",
  "--connect-timeout",
];
const OWN_RAW =
  /raw\.githubusercontent\.com\/(CopilotKit\/OpenBot\b|\$\{|\$[A-Z_]+)/i;

/**
 * Every fetch CI makes, of any kind, is retried by the tool itself or through scripts/retry.sh. On 11
 * Dec 2026 a CI run that shares these rules failed when `k3d cluster create` pulled its own tools
 * image, once, and the runner's DNS timed out that once: k3d pulls a missing image once and never
 * again, and dockerd's own --max-download-attempts covers a layer's download, not the lookup of the
 * image (https://docs.docker.com/reference/cli/dockerd/). So:
 * - an image: `docker pull` through retry (scripts/pull-image.sh); `docker run`, `docker create`
 *   and Compose's `up`, `run` and `create` pass `--pull never`, the image pulled or built before;
 *   `k3d cluster create` names its k3s image (`--image`), and its file pulls k3d's own helper images
 *   (K3D_IMAGE_TOOLS, and K3D_IMAGE_LOADBALANCER unless `--no-lb`) through scripts/pull-image.sh;
 * - a chart: `helm pull`, a remote `helm show`, `helm repo` and `helm dependency` run through
 *   retry; nothing installs a chart straight from a registry (pull it, retried, and install the file:
 *   a retried install would hide the failure the install is there to show);
 * - git: `git fetch`, `clone`, `ls-remote`, `pull` and `submodule update` run through retry;
 * - a tool with no retry of its own (go, cargo, gem, brew, crane, oras, skopeo) runs through retry,
 *   and no package manager's own retry is turned off (apt, pip, npm and uv retry by default);
 * - every action a workflow uses is one whose downloads were read and found retried (ACTIONS).
 * A line that is retried some other way says how on the line before: `# retried: <how>`.
 */
const RETRIED =
  /retry\.sh\b|pull-image\.sh\b|\/gh\.sh\b|\$GH_SH\b|\$\{retry\[@\]\}|(^|[\s;&|("'`])retry\s|\bwithRetry\(|\bretry\(/;
const RETRY_MARK = /(#|\/\/)\s*retried: \S/;
const RUN_LOCAL = /--pull[ =]never\b/;

/**
 * Every action a workflow uses, and how it survives a blip in what it downloads (read at the pinned
 * commit, 11 Dec 2026). A new action is read the same way and added here, or this test fails.
 */
export const ACTIONS: Record<string, string> = {
  "actions/checkout":
    "git fetch retried by its retry-helper (3 tries, 10-20 s apart)",
  "actions/upload-artifact": "the artifact client retries each request",
  "actions/download-artifact": "the artifact client retries each request",
  "actions/cache": "the cache client retries each request",
  "actions/cache/save": "the cache client retries each request",
  "actions/cache/restore": "the cache client retries each request",
  "actions/setup-node":
    "@actions/tool-cache downloadTool: 3 tries (tool-cache.ts maxAttempts)",
  "actions/setup-python":
    "@actions/tool-cache downloadTool: 3 tries (tool-cache.ts maxAttempts)",
  "actions/github-script":
    "downloads nothing, and may not call GitHub's API (githubScriptProblems): its client tries nothing again",
  "oven-sh/setup-bun":
    "@actions/tool-cache downloadTool: 3 tries (src/action.ts)",
  "azure/login": "downloads nothing (signs in to Azure)",
  "aws-actions/configure-aws-credentials":
    "downloads nothing; retries its STS call",
  "docker/setup-buildx-action":
    "BuildKit's image through @docker/actions-toolkit pullWithRetry: 5 tries",
  "docker/login-action": "downloads nothing (signs in to a registry)",
  "sigstore/cosign-installer":
    "curl --retry 6 --retry-all-errors --retry-max-time 120 from v4.1.4 (v4.1.2 had --retry alone, which a DNS failure does not trigger)",
  "Swatinem/rust-cache": "the cache client retries each request",
  "actions/setup-go":
    "@actions/tool-cache downloadTool: 3 tries (dist/setup/index.js RetryHelper); a failed version-manifest read falls back to go.dev's list",
  "actions/create-github-app-token":
    "p-retry around the installation lookup and the token request: 4 tries on a 5xx or a network error (lib/main.js createTokenRetryOptions)",
  "actions/attest-build-provenance":
    "actions/attest: Fulcio, Rekor and the timestamp authority through @sigstore/sign fetchWithRetry (4 tries), the attestations API through @octokit/plugin-retry (6 tries)",
  "expo/expo-github-action":
    "installs eas-cli with npm, which tries a download 3 times by default (fetch-retries 2)",
  "peter-evans/create-pull-request":
    "GitHub's API through @octokit/plugin-retry (4 tries) and plugin-throttling; its git fetch and push run once (src/git-command-manager.ts)",
};

/** Actions that ask once, with nothing to try it again: what to use instead. */
const REFUSED: Record<string, string> = {
  "docker/build-push-action":
    "has no limit on a push the registry never answers (14 minutes of nothing, 26 Dec 2026); use $/.github/actions/push-image",
  "zizmorcore/zizmor-action":
    "runs zizmor once, so one refused call to GitHub's API fails the check; run scripts/zizmor.sh",
};

/**
 * An API call is a fetch like any other. On 11 Dec 2026 a zizmor check that shares these rules went
 * red with nothing found: its online audit asked api.github.com/advisories, GitHub answered 403 (one
 * of the two ways it answers a secondary rate limit), and zizmor, which tries a 5xx, a 408 or a 429
 * again but not a 403, stopped. So:
 * - a `gh` call to the API (api, pr, issue, run, release, ...) runs through scripts/gh.sh (from
 *   TypeScript, GH in scripts/gh.ts), which tries a 5xx, a rate limit or a dropped connection again;
 * - a step that calls gh carries a token (GH_TOKEN or GITHUB_TOKEN, on the step, the job or the
 *   workflow): gh refuses to run in Actions without one, and an unauthenticated call has the
 *   smallest rate limit;
 * - a curl to GitHub's API sends a token (an Authorization header);
 * - an actions/github-script step calls no API (githubScriptProblems, below);
 * - zizmor runs through scripts/zizmor.sh, or with its online audits off.
 */
const GH_API = String.raw`gh (api|pr|issue|run|workflow|search|cache|variable|secret|label|repo|release|attestation|gist|ruleset|project)\b`;
const GH_CALL =
  /(^|[\s"'`(|;&$/[])gh(\.sh)? (api|pr|issue|run|workflow|search|cache|variable|secret|label|repo|release|attestation|gist|ruleset|project)\b/;
const TOKEN = /^(GH_TOKEN|GITHUB_TOKEN)$/;
/**
 * Run by a person at a terminal, never by CI, so held to the curl rules above and not to these: the
 * self-hosted start (scripts/start.sh) and its Composio check, and the desktop app's local build.
 * Each failure shows at once to the person running it, who runs it again.
 */
const PERSON_RUN =
  /^(scripts\/(start|composio-smoke)\.sh|desktop\/scripts\/local-build\.sh):/;
/**
 * gh commands that spend several of the token's 1,000 requests an hour where the REST API takes one:
 * `gh run cancel` reads the run and its workflow before it cancels (3). A dispatch stays
 * `gh workflow run`, two requests, which checks its inputs against the workflow as GitHub does:
 * scripts/github-requests.test.ts sends each one to a stand-in that answers as GitHub would.
 */
const MANY_REQUESTS: [RegExp, string][] = [
  [
    /(^|[\s"'`(|;&$/[])(gh|gh\.sh"?|GH_SH"?) run cancel\b|["'`]run["'`],\s*["'`]cancel["'`]/,
    'gh run cancel costs three requests; cancel in one: gh api -X POST "repos/$REPOSITORY/actions/runs/$ID/cancel" (202, or 409 when the run is over)',
  ],
];
type Step = { run?: unknown; env?: Record<string, unknown>; name?: unknown };
type Job = { steps?: Step[]; env?: Record<string, unknown> };

/** A workflow's or a composite action's steps that call gh with no token in reach. */
function tokenProblems(path: string, text: string): string[] {
  if (!/^\.github\/.+\.ya?ml$/.test(path)) return [];
  let parsed: {
    env?: Record<string, unknown>;
    jobs?: Record<string, Job>;
    runs?: { steps?: Step[] };
  };
  try {
    parsed = Bun.YAML.parse(text) as typeof parsed;
  } catch {
    return [];
  }
  if (!parsed || typeof parsed !== "object") return [];
  const has = (env: Record<string, unknown> | undefined) =>
    Object.keys(env ?? {}).some((key) => TOKEN.test(key));
  const groups: { env: boolean; steps: Step[] }[] = [];
  for (const job of Object.values(parsed.jobs ?? {}))
    groups.push({
      env: has(parsed.env) || has(job?.env),
      steps: job?.steps ?? [],
    });
  if (parsed.runs?.steps) groups.push({ env: false, steps: parsed.runs.steps });
  const found: string[] = [];
  for (const { env, steps } of groups)
    for (const step of steps) {
      const run = typeof step?.run === "string" ? step.run : "";
      const calls = run
        .split("\n")
        .some((line) => !comment(line) && GH_CALL.test(line));
      if (calls && !env && !has(step.env))
        found.push(
          `${path}: step "${String(step.name ?? run.split("\n")[0])}" calls gh with no GH_TOKEN or GITHUB_TOKEN on the step, its job or the workflow`,
        );
    }
  return found;
}

/**
 * actions/github-script's client (`github`, or one from `getOctokit`) tries no request again unless
 * a step sets `retries`, and then through @octokit/plugin-retry: a fixed 1, 4, 9 s with no jitter,
 * no wait for `retry-after`, and never a 403, so a secondary rate limit fails at once
 * (https://github.com/actions/github-script, @octokit/plugin-retry 8.1.1, read 17 Dec 2026). On
 * 17 Dec 2026 Publish release's classify (run 50128164068) died on one connect timeout in such a
 * step. So no github-script step calls GitHub's API: it runs as a step through scripts/gh.sh, or a
 * script on scripts/fetch-retry.ts. A file of this repository a step requires is read as a call
 * too, since what it does with `github` can't be seen from here. A github-script step may still do
 * what needs no request (ci.yml copies the runner's ACTIONS_* values into the job's environment,
 * and a step may require node's own modules).
 */
const GITHUB_SCRIPT_CALL =
  /\bgithub\s*\.\s*(rest|request|graphql|paginate|hook)\b|\bgetOctokit\b|\boctokit\b|(^|[^.\w])fetch\(|\brequire\(\s*["'`]\.\.?\//i;

function githubScriptProblems(path: string, text: string): string[] {
  if (!/^\.github\/.+\.ya?ml$/.test(path)) return [];
  let parsed: { jobs?: Record<string, Job>; runs?: { steps?: Step[] } };
  try {
    parsed = Bun.YAML.parse(text) as typeof parsed;
  } catch {
    return [];
  }
  if (!parsed || typeof parsed !== "object") return [];
  type ScriptStep = Step & { uses?: unknown; with?: Record<string, unknown> };
  const steps: ScriptStep[] = [
    ...Object.values(parsed.jobs ?? {}).flatMap((job) => job?.steps ?? []),
    ...(parsed.runs?.steps ?? []),
  ];
  return steps
    .filter(
      (step) =>
        typeof step?.uses === "string" &&
        step.uses.startsWith("actions/github-script@") &&
        GITHUB_SCRIPT_CALL.test(String(step.with?.script ?? "")),
    )
    .map(
      (step) =>
        `${path}: github-script step "${String(step.name ?? step.uses)}" calls GitHub's API with a client that tries nothing again; call it from a step through scripts/gh.sh, or a script on scripts/fetch-retry.ts`,
    );
}

/**
 * EVERY GITHUB API CALL GOES THROUGH ONE OF THE TWO RETRIES: scripts/gh.sh (GH in scripts/gh.ts)
 * for `gh`, scripts/fetch-retry.ts for HTTP. On 17 Dec 2026 a Guards sweep that shares these rules
 * died on "gh api graphql failed: unexpected end of JSON input": GitHub cut a GraphQL answer short,
 * and the sweep's own loop around gh.sh tried only a 5xx or a timeout. The rules above
 * let a gh call pass on a `# retried:` or `# not a download:` line, or a generic `retry`, none of
 * which knows a rate limit's wait or an answer cut short; and they read only CI's own folders. So,
 * in every workflow, action and script outside the product's sources (tests and their fakes
 * excepted), with no mark excusing it:
 * - a gh call to the API runs through scripts/gh.sh, never `gh` itself (not as a fallback either);
 * - no curl, wget or PowerShell request goes to api.github.com: `bash scripts/gh.sh api` instead;
 * - no fetch() goes to api.github.com: fetchWithRetry;
 * - no Octokit client outside github-script (whose steps githubScriptProblems holds to no call).
 * The only gh calls written out by hand are the marked copies of gh.sh, where it can't run (a job
 * with no checkout, the Windows signing runner), each held to its words below.
 */
const API_SCANNED =
  /^(\.github\/|scripts\/|desktop\/scripts\/|server\/scripts\/|e2e\/|tests\/|[^/]+$).*\.(sh|[cm]?[jt]s|ya?ml|ps1)$/;
const API_NOT_SCANNED =
  /\.test\.[cm]?[jt]s$|(^|\/)fixtures?\/|\.fixtures?\b|fakes?\.ts$|(^|\/)fake-|stand-in|(^|\/)node_modules\//;
const GH_COPY = "scripts/ci-downloads.test.ts holds this copy to its words";
const GH_SHELL_CALL = new RegExp(String.raw`(^|[\s"'\`(|;&$/[])${GH_API}`);
const GH_TS_CALL =
  /(^|[[(,\s])["'`]gh["'`]\s*(,|\])(?!\s*["'`]auth["'`])|\$`gh\s/;
const VIA_GH_SH = /gh\.sh\b|\$\{?GH_SH\b|\.\.\.GH\b/;
const GITHUB_API =
  /api\.github\.com|\$\{?GITHUB_API_URL\b|env\.GITHUB_API_URL\b/;

export function githubApiProblems(path: string, text: string): string[] {
  if (text.includes(GH_COPY)) return [];
  const found: string[] = [];
  const isScript = /\.[cm]?[jt]s$/.test(path);
  for (const { text: line, at } of commands(text)) {
    if (comment(line)) continue;
    const where = `${path}:${at}`;
    if (PERSON_RUN.test(where)) continue;
    const gh = isScript ? GH_TS_CALL.test(line) : GH_SHELL_CALL.test(line);
    if (
      gh &&
      !VIA_GH_SH.test(line) &&
      !/\bgh release (download|list)\b/.test(line)
    )
      found.push(
        `${where}: a GitHub API call that goes around scripts/gh.sh (GH in scripts/gh.ts), the one retry that rides out a 5xx, a cut-short answer and a rate limit`,
      );
    if (
      GITHUB_API.test(line) &&
      /(^|[\s"'`(|;&$])(curl|wget)\s|Invoke-(WebRequest|RestMethod)\b/.test(
        line,
      )
    )
      found.push(
        `${where}: a request to GitHub's API by hand; call it through scripts/gh.sh api`,
      );
    if (isScript && GITHUB_API.test(line) && /(^|[^.\w])fetch\(/.test(line))
      found.push(
        `${where}: a fetch() of GitHub's API; use fetchWithRetry (scripts/fetch-retry.ts)`,
      );
    if (
      !/\.ya?ml$/.test(path) &&
      /\bnew Octokit\b|\bgetOctokit\(|["']@octokit\/(rest|core|request|graphql)["']/.test(
        line,
      )
    )
      found.push(
        `${where}: an Octokit client; call GitHub through scripts/gh.sh or fetchWithRetry`,
      );
  }
  return found;
}

/** Rules that need the whole file: k3d pulls its own helper images unless the file did first. */
function fileProblems(path: string, text: string): string[] {
  const found: string[] = [];
  for (const { text: line, at } of commands(text)) {
    if (comment(line) || !/(^|[\s"'`(|;&])k3d cluster create\b/.test(line))
      continue;
    const where = `${path}:${at}`;
    if (!/--image[ =]/.test(line))
      found.push(
        `${where}: k3d cluster create without --image, so k3d pulls its default k3s itself; name the image, pulled through scripts/pull-image.sh`,
      );
    const helpers = /--no-lb\b/.test(line)
      ? ["K3D_IMAGE_TOOLS"]
      : ["K3D_IMAGE_TOOLS", "K3D_IMAGE_LOADBALANCER"];
    for (const name of helpers)
      if (
        !new RegExp(`pull-image\\.sh[^\\n]*\\$\\{?${name}\\b`).test(text) ||
        !new RegExp(`export ${name}=`).test(text)
      )
        found.push(
          `${where}: k3d cluster create pulls ${name} itself, once; export it and pull it first through scripts/pull-image.sh`,
        );
  }
  return found;
}

/** A TypeScript argument list read as the command it runs: `["git", "fetch"` as `git fetch`. */
const asCommand = (line: string) => line.replace(/["'`],\s*["'`]/g, " ");

/**
 * A git call written one argument to a line, as a formatter leaves a long one: `git(\n  root,\n
 * "fetch",` or `["bash", retry, "git",\n  "fetch",`. Line by line, the `"fetch",` line looks like
 * nothing, and support-window.ts's tag fetch went past this guard that way until it turned main red
 * on 18 Dec 2026 with one try. The call starts on the nearest line above that names git; it is
 * retried when scripts/retry.sh (or a `retried:` mark) is there or just before.
 */
function splitGitFetch(
  raw: string,
  lead: string,
): "retried" | "unretried" | undefined {
  if (!/^\s*["'](fetch|clone|ls-remote)["'],?\s*$/.test(raw)) return undefined;
  const lines = lead.split("\n");
  let start = lines.length - 1;
  while (start >= 0 && !/["']git["']|\bgit\(/.test(lines[start] as string))
    start--;
  if (start < 0) return undefined;
  const call = lines.slice(Math.max(0, start - 2)).join("\n");
  return RETRIED.test(call) || RETRY_MARK.test(call) ? "retried" : "unretried";
}

function fetchProblems(
  where: string,
  raw: string,
  before: string,
  lead = before,
): string[] {
  const found: string[] = [];
  const line = asCommand(raw);
  const start = String.raw`(^|[\s"'\`(\[|;&$])`;
  const retried =
    RETRIED.test(line) || RETRY_MARK.test(before) || RETRY_MARK.test(line);
  const at = (pattern: string) => new RegExp(`${start}${pattern}`).test(line);
  if (!retried && at(String.raw`(docker|podman)( image)? pull(?=[\s"'\`]|$)`))
    found.push(
      `${where}: an image pull without retry; use scripts/pull-image.sh`,
    );
  if (
    at(String.raw`(docker|podman)( container)? (run|create)(?=[\s"'\`])`) &&
    !RUN_LOCAL.test(line) &&
    !RETRY_MARK.test(before)
  )
    found.push(
      `${where}: docker run/create may pull its image once, unretried; pull it with scripts/pull-image.sh (or build it) and pass --pull=never`,
    );
  if (
    at(String.raw`(docker[ -])?compose\b[^|;]*\s(up|run|create)(?=\s|$)`) &&
    !RUN_LOCAL.test(line) &&
    !RETRY_MARK.test(before)
  )
    found.push(
      `${where}: compose up/run/create may pull a missing image once, unretried; pull its images through retry first and say where (# retried:), or pass --pull never`,
    );
  if (at(String.raw`k3d registry create\b`) && !RETRY_MARK.test(before))
    found.push(
      `${where}: k3d registry create pulls the registry image itself, once`,
    );
  if (
    at(String.raw`helm (install|upgrade|template)\b`) &&
    /oci:\/\/|--repo\b|\bhttps?:\/\//.test(line) &&
    !LOCAL.test(line)
  )
    found.push(
      `${where}: helm installs a chart straight from a registry, unretried; helm pull it through scripts/retry.sh and install the file`,
    );
  if (
    !retried &&
    (at(String.raw`helm pull\b`) ||
      (at(String.raw`helm show \w+`) &&
        /oci:\/\/|--repo\b|\bhttps?:\/\//.test(line)) ||
      at(String.raw`helm repo (add|update)\b`) ||
      at(String.raw`helm (dependency|dep) (build|update)\b`)) &&
    !LOCAL.test(line)
  )
    found.push(`${where}: a chart fetched without scripts/retry.sh`);
  if (
    (!retried &&
      (at(
        String.raw`git( -C \S+)?( -c \S+)* (fetch|clone|ls-remote|pull|submodule update)\b`,
      ) ||
        // A script's own git helper, its arguments on one line: `git(["fetch", ...])`.
        /\bgit\(\s*\[?\s*["'](fetch|clone|ls-remote|pull)\b/.test(raw))) ||
    splitGitFetch(raw, lead) === "unretried"
  )
    found.push(
      `${where}: a git fetch without scripts/retry.sh (fetchRefs in scripts/git-file.ts, for a script's tags and commits)`,
    );
  if (
    !retried &&
    at(
      String.raw`(go (install|get)|cargo install|gem install|brew install|crane (pull|copy|export)|oras (pull|copy)|skopeo (copy|inspect))\b`,
    )
  )
    found.push(
      `${where}: a download by a tool that does not retry; run it through scripts/retry.sh`,
    );
  if (
    /Acquire::Retries[= ]"?0\b|--retries[ =]0\b|fetch-retries[ =]0\b|UV_HTTP_RETRIES=0\b/.test(
      line,
    )
  )
    found.push(`${where}: a package manager's own retry turned off`);
  // TypeScript calls gh as an argument list (`["gh", "api", path]`, `["gh", ...args]`, or a `"gh",`
  // line of its own); a "gh api" in its text is a message, and `gh auth token` reads the local
  // sign-in, asking nothing of the API. gh release download and list have their own rule.
  const ghCall = /\.ts:\d+$/.test(where)
    ? /(^|[[(,\s])["'`]gh["'`],(\s|$)(?!\s*["'`]auth["'`])|\$`gh\s/.test(raw)
    : at(GH_API);
  if (!retried && ghCall && !/\bgh release (download|list)\b/.test(line))
    found.push(
      `${where}: a GitHub API call without scripts/gh.sh (GH in scripts/gh.ts), which tries a 5xx, a rate limit or a dropped connection again`,
    );
  if (
    at(String.raw`zizmor(@\S+)?\s`) &&
    !/zizmor\.sh\b|--offline\b|--no-online-audits\b/.test(line)
  )
    found.push(
      `${where}: zizmor's online audits stop on one refused call to GitHub's API; run it through scripts/zizmor.sh`,
    );
  if (
    /api\.github\.com|\$\{?GITHUB_API_URL\b/.test(line) &&
    /(^|[\s"'`(|;&$])curl\s/.test(line) &&
    !/(-H|--header)\s*["']?Authorization|--oauth2-bearer|\s(-u|--user)\s/i.test(
      line,
    )
  )
    found.push(
      `${where}: a curl to GitHub's API without a token (an Authorization header), on the smallest rate limit`,
    );
  const uses = /^\s*-?\s*uses:\s*([^@\s]+)@/.exec(raw);
  if (uses && !/^[.$]/.test(uses[1] as string)) {
    const name = uses[1] as string;
    if (name in REFUSED) found.push(`${where}: ${name} ${REFUSED[name]}`);
    else if (!(name in ACTIONS))
      found.push(
        `${where}: action ${name} is not in scripts/ci-downloads.test.ts ACTIONS; read how it retries what it downloads and add it`,
      );
  }
  return found;
}

function tracked(): string[] {
  const listed = Bun.spawnSync(["git", "-C", ROOT, "ls-files"], {
    stdout: "pipe",
  });
  return listed.stdout.toString().split("\n").filter(Boolean);
}

/** `lead`: the lines above, up to 8, for a call written one argument to a line (splitGitFetch). */
type Line = { text: string; at: number; before: string; lead: string };

/** The file's commands, a line continued with a trailing backslash joined to the next. */
function commands(text: string): Line[] {
  const raw = text.split("\n");
  const out: Line[] = [];
  for (let i = 0; i < raw.length; i++) {
    const at = i + 1;
    const before = i > 0 ? (raw[i - 1] as string) : "";
    let line = raw[i] as string;
    while (/\\\s*$/.test(line) && i + 1 < raw.length)
      line = `${line.replace(/\\\s*$/, " ")}${raw[++i]}`;
    const lead = raw.slice(Math.max(0, at - 9), at - 1).join("\n");
    out.push({ text: line, at, before, lead });
  }
  return out;
}

const comment = (line: string) => /^\s*(#|\/\/|\*|\/\*)/.test(line);

export function problems(path: string, text: string): string[] {
  const found: string[] = [];
  const isTs = path.endsWith(".ts");
  for (const { text: line, at, before, lead } of commands(text)) {
    if (comment(line)) continue;
    const where = `${path}:${at}`;
    const marked = MARK.test(before) || MARK.test(line);
    if (OWN_RAW.test(line))
      found.push(
        `${where}: reads this repository over raw.githubusercontent.com; read it from git (scripts/git-file.ts)`,
      );
    if (marked) continue;
    if (!PERSON_RUN.test(where))
      found.push(...fetchProblems(where, line, before, lead));
    for (const match of line.matchAll(/(^|[\s"'`(|;&$])curl\s[^|;]*/g)) {
      const command = match[0];
      if (LOCAL.test(command)) continue;
      // `check-runner-tools.sh bash git curl jq`: the tool, not a request (a request has a flag, a
      // URL or a $).
      if (!/\s-|:\/\/|\$/.test(command)) continue;
      const missing = NAMES.filter((_, i) => !CURL_FLAGS[i]?.test(command));
      if (missing.length > 0)
        found.push(`${where}: curl without ${missing.join(", ")}`);
    }
    if (/(^|[\s"'`(|;&])wget\s/.test(line))
      found.push(`${where}: wget; use curl with the retry flags`);
    if (
      /\bgh release (download|list)\b/.test(line) &&
      !/retry\.sh["']?\s+gh release|\bretry\s+gh release/.test(line)
    )
      found.push(`${where}: gh release without scripts/retry.sh`);
    const many = MANY_REQUESTS.find(([pattern]) => pattern.test(line));
    if (many) found.push(`${where}: ${many[1]}`);
    if (
      /Invoke-WebRequest\b/.test(line) &&
      !/-MaximumRetryCount\s+\d/.test(line)
    )
      found.push(`${where}: Invoke-WebRequest without -MaximumRetryCount`);
    if (
      isTs &&
      /(^|[^.\w])fetch\(/.test(line) &&
      !/fetch\([^)]*\)\s*\{/.test(line) &&
      !LOCAL.test(line)
    )
      found.push(
        `${where}: a bare fetch(); use fetchWithRetry (scripts/fetch-retry.ts)`,
      );
  }
  return [
    ...found,
    ...fileProblems(path, text),
    ...tokenProblems(path, text),
    ...githubScriptProblems(path, text),
  ];
}

describe("a release's file, read from git (scripts/git-file.ts)", () => {
  // A real repository and a real shallow clone of it, as CI's checkout is: no network.
  const dir = mkdtempSync(join(tmpdir(), "git-file-"));
  const run = (cwd: string, ...args: string[]) => {
    const done = Bun.spawnSync(
      [
        "git",
        "-c",
        "user.name=t",
        "-c",
        "user.email=t@t",
        "-c",
        "init.defaultBranch=main",
        ...args,
      ],
      { cwd, stdout: "pipe", stderr: "pipe" },
    );
    if (done.exitCode !== 0) throw new Error(done.stderr.toString());
    return done.stdout.toString().trim();
  };
  const origin = join(dir, "origin");
  mkdirSync(join(origin, "api"), { recursive: true });
  run(dir, "init", "-q", origin);
  writeFileSync(join(origin, "api", "openapi.yaml"), "openapi: 3.1.0 # v1\n");
  run(origin, "add", ".");
  run(origin, "commit", "-qm", "v1");
  run(origin, "tag", "v1");
  const v1 = run(origin, "rev-parse", "HEAD");
  writeFileSync(join(origin, "api", "openapi.yaml"), "openapi: 3.1.0 # main\n");
  run(origin, "commit", "-qam", "main");
  // Each test its own shallow clone: a test fetches tags into it, and the next must start without them.
  let shallow = "";
  beforeEach(() => {
    shallow = mkdtempSync(join(dir, "shallow-"));
    run(
      dir,
      "clone",
      "-q",
      "--depth",
      "1",
      "--no-tags",
      `file://${origin}`,
      shallow,
    );
  });
  afterEach(() => rmSync(shallow, { recursive: true, force: true }));
  const noWait = () => {};
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  test("a tag the shallow checkout lacks is fetched, and its file read from git", () => {
    const git = gitIn(shallow);
    expect(
      git(["rev-parse", "--verify", "--quiet", "v1^{commit}"]).exitCode,
    ).not.toBe(0);
    expect(fileAt("v1", "api/openapi.yaml", git)).toBe("openapi: 3.1.0 # v1\n");
    expect(fileAt(v1, "api/openapi.yaml", git)).toBe("openapi: 3.1.0 # v1\n");
    expect(git(["rev-parse", "--is-shallow-repository"]).stdout.trim()).toBe(
      "true",
    );
  });

  test("a file the release does not have is undefined", () => {
    expect(fileAt("v1", "docker-compose.yml", gitIn(shallow))).toBeUndefined();
  });

  test("a tag that is nowhere fails after its tries, saying so", () => {
    expect(() => fetchRefs(["v9"], gitIn(shallow), noWait)).toThrow(/No v9/);
  });

  test("a connection github.com drops is tried again, as the support window's tag fetch now is (main, 18 Dec 2026)", () => {
    // The real fetch, through a stand-in for the far end that drops the first connection the way
    // "The 12-month support window holds" saw it (SSL connection timeout), then serves.
    const count = join(shallow, "..", `${shallow.split("/").pop()}-count`);
    const wrapper = join(
      shallow,
      "..",
      `${shallow.split("/").pop()}-upload-pack.sh`,
    );
    writeFileSync(
      wrapper,
      `#!/bin/sh
n=$(( $(cat "${count}" 2>/dev/null || echo 0) + 1 ))
echo "$n" > "${count}"
if [ "$n" -eq 1 ]; then
  echo "fatal: unable to access 'https://github.com/': SSL connection timeout" >&2
  exit 128
fi
exec git-upload-pack "$@"
`,
      { mode: 0o755 },
    );
    run(shallow, "config", "remote.origin.uploadpack", wrapper);
    const git = gitIn(shallow);
    // One try, as support-window.ts had it: the dropped connection fails the job.
    expect(
      git([
        "fetch",
        "--no-tags",
        "--depth=1",
        "origin",
        "+refs/tags/v1:refs/tags/v1",
      ]).exitCode,
    ).not.toBe(0);
    rmSync(count, { force: true });
    // fetchRefs, as it has it now: the second try reads the release's spec.
    fetchRefs(["refs/tags/v1"], git, noWait);
    expect(readFileSync(count, "utf8").trim()).toBe("2");
    expect(fileAt("v1", "api/openapi.yaml", git)).toBe("openapi: 3.1.0 # v1\n");
  });

  test("a connection that stalls is stopped and tried again, not waited out (main's API spec, 19 Dec 2026)", () => {
    // One try stalled for curl's 300 s and the step was cancelled before a second. Here the far end
    // answers nothing on the first connection: the try is stopped at its limit and the next reads it.
    const count = join(
      shallow,
      "..",
      `${shallow.split("/").pop()}-stall-count`,
    );
    const wrapper = join(
      shallow,
      "..",
      `${shallow.split("/").pop()}-stall-upload-pack.sh`,
    );
    writeFileSync(
      wrapper,
      `#!/bin/sh
n=$(( $(cat "${count}" 2>/dev/null || echo 0) + 1 ))
echo "$n" > "${count}"
if [ "$n" -eq 1 ]; then
  exec sleep 30
fi
exec git-upload-pack "$@"
`,
      { mode: 0o755 },
    );
    run(shallow, "config", "remote.origin.uploadpack", wrapper);
    const git = gitIn(shallow);
    // Without a limit this test would wait out the stall and fail on its own time limit.
    fetchRefs(["refs/tags/v1"], git, noWait, Math.random, 2);
    expect(readFileSync(count, "utf8").trim()).toBe("2");
    expect(fileAt("v1", "api/openapi.yaml", git)).toBe("openapi: 3.1.0 # v1\n");
  });
});

describe("the retries themselves", () => {
  test("scripts/retry.sh tries again until the command passes, and fails hard with its status", () => {
    const dir = mkdtempSync(join(tmpdir(), "retry-"));
    try {
      const count = join(dir, "count");
      // Fails twice, then passes: the third try is the one that counts.
      const flaky = `n=$(cat "${count}" 2>/dev/null || echo 0); n=$((n+1)); echo $n > "${count}"; [ $n -ge 3 ]`;
      const env = { ...process.env, RETRY_FIRST_DELAY: "0" };
      const passes = Bun.spawnSync(
        ["bash", join(ROOT, "scripts/retry.sh"), "bash", "-c", flaky],
        { env, stderr: "pipe" },
      );
      expect(passes.exitCode).toBe(0);
      expect(readFileSync(count, "utf8").trim()).toBe("3");
      const fails = Bun.spawnSync(
        ["bash", join(ROOT, "scripts/retry.sh"), "bash", "-c", "exit 7"],
        { env: { ...env, RETRY_ATTEMPTS: "3" }, stderr: "pipe" },
      );
      expect(fails.exitCode).toBe(7);
      expect(fails.stderr.toString()).toContain("3 times in a row");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("scripts/pull-image.sh rides out a DNS timeout on a pull, and pulls nothing Docker has", () => {
    const dir = mkdtempSync(join(tmpdir(), "pull-image-"));
    try {
      // A docker that answers as the real CLI does: `image inspect` fails for an image it does not
      // have; the first pull meets a runner's DNS timeout (exit 1), the next works.
      fake(
        dir,
        "docker",
        `case "$1" in
  image) [ -e "$w/have" ] ;;
  pull)
    echo "$*" >> "$w/pulls"
    if [ ! -e "$w/blipped" ]; then
      touch "$w/blipped"
      echo 'Error response from daemon: failed to resolve reference "mcr.microsoft.com/playwright:v1.62.1-noble": failed to do request: Head "https://mcr.microsoft.com/v2/playwright/manifests/v1.62.1-noble": dial tcp: lookup mcr.microsoft.com on 127.0.0.53:53: read udp 127.0.0.1:40878->127.0.0.53:53: i/o timeout' >&2
      exit 1
    fi
    touch "$w/have" ;;
esac`,
      );
      const env = {
        ...process.env,
        PATH: `${dir}:${process.env.PATH}`,
        RETRY_FIRST_DELAY: "0",
      };
      const image = "mcr.microsoft.com/playwright:v1.62.1-noble";
      const pull = () =>
        Bun.spawnSync(["bash", join(ROOT, "scripts/pull-image.sh"), image], {
          env,
          stderr: "pipe",
        });
      expect(pull().exitCode).toBe(0);
      const pulls = () =>
        readFileSync(join(dir, "pulls"), "utf8").trim().split("\n");
      expect(pulls()).toEqual([`pull -q ${image}`, `pull -q ${image}`]);
      // Docker has it now: nothing is pulled, so nothing can fail.
      expect(pull().exitCode).toBe(0);
      expect(pulls()).toHaveLength(2);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("fetchWithRetry tries a refused connection and a 503 again, and gives up after its tries", async () => {
    const noWait = async () => {};
    let asked = 0;
    const server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch() {
        asked++;
        return asked < 3
          ? new Response("busy", { status: 503 })
          : new Response("ok");
      },
    });
    try {
      const response = await fetchWithRetry(
        `http://127.0.0.1:${server.port}/`,
        {},
        { wait: noWait },
      );
      expect(await response.text()).toBe("ok");
      expect(asked).toBe(3);
    } finally {
      server.stop(true);
    }
    // A port nothing listens on refuses every connection: five tries, each said, then the error
    // itself (scripts/release-classify.test.ts holds the rest of the policy to GitHub's answers).
    const closed = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch: () => new Response(),
    });
    const port = closed.port;
    closed.stop(true);
    let tries = 0;
    const said: string[] = [];
    await expect(
      fetchWithRetry(
        `http://127.0.0.1:${port}/`,
        {},
        {
          wait: noWait,
          log: (line) => said.push(line),
          fetcher: (input, init) => {
            tries++;
            return fetch(input, init);
          },
        },
      ),
    ).rejects.toThrow();
    expect(tries).toBe(5);
    expect(said.at(-1)).toContain("5 times in a row");
  });
});

describe("CI's downloads", () => {
  const files = tracked();

  test("every outside download retries through a blip; nothing in git is downloaded", () => {
    const found = files
      .filter((path) => SCANNED.test(path) && !NOT_SCANNED.test(path))
      .flatMap((path) =>
        problems(path, readFileSync(join(ROOT, path), "utf8")),
      );
    expect(found).toEqual([]);
  });

  test("no test or script reads this repository over raw.githubusercontent.com", () => {
    const found = files
      .filter((path) => RAW_SCANNED.test(path) && path !== SELF)
      .flatMap((path) =>
        readFileSync(join(ROOT, path), "utf8")
          .split("\n")
          .flatMap((line, i) =>
            !comment(line) && OWN_RAW.test(line) ? [`${path}:${i + 1}`] : [],
          ),
      );
    expect(found).toEqual([]);
  });

  test("the rule catches a release's spec read over raw.githubusercontent.com with curl's --retry 3", () => {
    const red =
      '        run: curl -fsSL --retry 3 -o "$RUNNER_TEMP/release-openapi.yaml" "https://raw.githubusercontent.com/CopilotKit/OpenBot/$RELEASE/api/openapi.yaml"';
    const found = problems(".github/workflows/api.yml", red);
    expect(found.some((f) => f.includes("raw.githubusercontent.com"))).toBe(
      true,
    );
    expect(found.some((f) => f.includes("curl without"))).toBe(true);
    const robust =
      'curl -fsSL --retry 5 --retry-all-errors --retry-connrefused --retry-max-time 120 --connect-timeout 20 -o "$out" "https://github.com/x/y/releases/download/v1/z"';
    expect(problems(".github/workflows/x.yml", robust)).toEqual([]);
    expect(
      problems(
        ".github/workflows/x.yml",
        'curl -fsS "http://127.0.0.1:3000/health"',
      ),
    ).toEqual([]);
    expect(
      problems("scripts/x.sh", 'gh release download "$tag" --dir d --clobber'),
    ).toHaveLength(1);
    expect(
      problems(
        "scripts/x.sh",
        'bash scripts/retry.sh gh release download "$tag" --dir d --clobber',
      ),
    ).toEqual([]);
    expect(
      problems("scripts/x.ts", "const r = await fetch(url);"),
    ).toHaveLength(1);
  });

  test("the rule catches every fetch that has no retry: the browser image ci.yml's docker run pulled itself, and its kin", () => {
    // .github/workflows/ci.yml as it was on main: `docker run` pulled the Playwright image itself,
    // once, unretried.
    const before = `          bun scripts/flaky-tests.ts run -- \\
          docker run --rm --ipc=host \\
            --volume "$GITHUB_WORKSPACE:$GITHUB_WORKSPACE" --workdir "$GITHUB_WORKSPACE" \\
            "$PLAYWRIGHT_IMAGE" \\
            bun test --parallel "\${files[@]}"`;
    expect(problems(".github/workflows/ci.yml", before)).toEqual([
      ".github/workflows/ci.yml:1: docker run/create may pull its image once, unretried; pull it with scripts/pull-image.sh (or build it) and pass --pull=never",
    ]);
    const after = `          bash scripts/pull-image.sh "$PLAYWRIGHT_IMAGE"
${before.replace("docker run --rm", "docker run --rm --pull=never")}`;
    expect(problems(".github/workflows/ci.yml", after)).toEqual([]);

    // k3d pulls its own helper images unless the file pulled them first.
    const k3d = `  k3d cluster create "$CLUSTER" \\
    --image "$K3S_IMAGE" \\
    --servers 1 --agents 0 --no-lb`;
    expect(problems("scripts/x.sh", k3d)).toEqual([
      "scripts/x.sh:1: k3d cluster create pulls K3D_IMAGE_TOOLS itself, once; export it and pull it first through scripts/pull-image.sh",
    ]);
    expect(
      problems(
        "scripts/x.sh",
        `  export K3D_IMAGE_TOOLS="ghcr.io/k3d-io/k3d-tools:$version"\n  bash "$ROOT/scripts/pull-image.sh" "$K3D_IMAGE_TOOLS"\n${k3d}`,
      ),
    ).toEqual([]);

    const bad = [
      'docker pull "$image"',
      'podman pull "$image"',
      'docker run -d --name registry "$REGISTRY_IMAGE"',
      'docker create "$image"',
      "compose up --detach --quiet-pull",
      "helm install x oci://ghcr.io/example/charts/x --version 1",
      "helm install argocd argo-cd --repo https://argoproj.github.io/argo-helm",
      'helm pull oci://ghcr.io/stefanprodan/charts/podinfo --version "$v"',
      "helm dependency build charts/x",
      "git fetch --tags --quiet origin",
      'git clone --depth 1 https://github.com/CopilotKit/OpenBot "$dir"',
      "git ls-remote https://github.com/CopilotKit/OpenBot.git refs/heads/main",
      "git submodule update --init",
      "go install example.com/tool@v1",
      "brew install minisign",
      "crane pull ghcr.io/x/y:1 y.tar",
      "apt-get -o Acquire::Retries=0 install -y jq",
      '  run(["git", "fetch", "origin", sha]);',
      // support-window.ts's tag fetch through its own git helper, one argument to a line (main, 18
      // Dec 2026, "The 12-month support window holds": SSL connection timeout, one try).
      '    git(\n      "fetch",',
      'const done = Bun.spawnSync([\n  "git",\n  "-C",\n  dir,\n  "clone",',
      '    git(["fetch", "--quiet", "--depth=100", "origin", "main"]);',
      '    : exec(["docker", "pull", "--quiet", imageOf(harness, tag)]);',
      "      - uses: some-org/some-action@0123456789abcdef0123456789abcdef01234567 # v1",
    ];
    for (const line of bad)
      expect(problems("scripts/x.ts", line), line).toHaveLength(1);

    const good = [
      'bash scripts/pull-image.sh "$image"',
      'bash scripts/retry.sh docker pull "$image"',
      'docker run --rm --pull=never "$IMAGE" server',
      'container="$(docker create --pull never "$repository@$digest" /release)"',
      "compose up --detach --pull never",
      'bash scripts/retry.sh helm pull oci://ghcr.io/x/charts/y --version "$v" -d "$dir"',
      'helm install x "$dir/y-1.tgz"',
      "bash scripts/retry.sh git fetch --tags --quiet origin",
      "fetchRefs([tag], gitIn(root));",
      'run([\n  "bash",\n  join(import.meta.dir, "retry.sh"),\n  "git",\n  "fetch",',
      // A list of names, not a git call.
      'export const KINDS = [\n  "fetch",\n  "sleep",',
      "bash scripts/retry.sh brew install minisign",
      "# retried: three tries over two registries, this loop\ndocker pull -q x",
      "apt-get install -y jq",
      "      - uses: actions/checkout@0123456789abcdef0123456789abcdef01234567 # v6",
      "      - uses: $/.github/actions/stop-on-failure",
    ];
    for (const line of good)
      expect(problems("scripts/x.sh", line), line).toEqual([]);
  });

  test("the rule catches every API call that has no retry or no token: zizmor-action's single try, and its kin", () => {
    // .github/workflows/security_zizmor.yml as it was on main.
    expect(
      problems(
        ".github/workflows/security_zizmor.yml",
        "        uses: zizmorcore/zizmor-action@1b4550e929643b8b26a62303c6bd64814271a4f1 # v0.9.2",
      ),
    ).toEqual([
      ".github/workflows/security_zizmor.yml:1: zizmorcore/zizmor-action runs zizmor once, so one refused call to GitHub's API fails the check; run scripts/zizmor.sh",
    ]);
    const bad = [
      "uvx zizmor@1.33.1 --min-severity low .",
      "zizmor --min-severity low --config .github/zizmor.yml .",
      'started=$(gh api "repos/$GITHUB_REPOSITORY/actions/runs/$GITHUB_RUN_ID" --jq .run_started_at)',
      'number=$(gh pr list --repo "$GITHUB_REPOSITORY" --head "$BRANCH" --state open)',
      'gh api -X POST "repos/$REPOSITORY/actions/runs/$id/cancel" --silent',
      'gh release upload "$tag" -R "$GITHUB_REPOSITORY" latest.json --clobber',
      'gh api -X POST "repos/$GITHUB_REPOSITORY/actions/workflows/downloads-sync.yml/dispatches" -f ref=main --silent',
      // Through gh.sh, so retried, but three requests where one would do.
      'if bash "$GH_SH" run cancel "$id" --repo "$REPOSITORY"; then',
      'if retry gh run cancel "$RUN_ID" --repo "$REPOSITORY"; then',
      'curl -fsSL --retry 5 --retry-all-errors --retry-connrefused --retry-max-time 120 --connect-timeout 20 "https://api.github.com/advisories?ecosystem=actions"',
    ];
    for (const line of bad)
      expect(problems("scripts/x.sh", line), line).toHaveLength(1);
    // A cancel that spends several requests says how to make it one.
    expect(
      problems("scripts/x.sh", 'bash scripts/gh.sh run cancel "$id"'),
    ).toEqual([
      'scripts/x.sh:1: gh run cancel costs three requests; cancel in one: gh api -X POST "repos/$REPOSITORY/actions/runs/$ID/cancel" (202, or 409 when the run is over)',
    ]);
    // A dispatch through gh.sh stays `gh workflow run` (scripts/github-requests.test.ts sends it).
    expect(
      problems(
        "scripts/x.sh",
        'bash scripts/gh.sh workflow run downloads-sync.yml -R "$GITHUB_REPOSITORY" --ref main',
      ),
    ).toEqual([]);
    // TypeScript runs gh as an argument list.
    for (const line of [
      '  const result = Bun.spawnSync(["gh", "api", path], {',
      '  const run = spawnSync("gh", ["api", path], { encoding: "utf8" });',
      '    const result = run(["gh", ...args], input);',
      '        "gh",',
    ])
      expect(problems("scripts/x.ts", line), line).toHaveLength(1);
    // A TypeScript message that names a gh command runs nothing, and `gh auth token` asks no API.
    for (const line of [
      // biome-ignore lint/suspicious/noTemplateCurlyInString: a line of TypeScript, as the rule reads it.
      "throw new Error(`gh api ${path} failed`);",
      '  Bun.spawnSync(["gh", "auth", "token"]).stdout.toString().trim();',
      '  const result = Bun.spawnSync([...GH, "api", path], {',
    ])
      expect(problems("scripts/x.ts", line), line).toEqual([]);
    const good = [
      "bash scripts/zizmor.sh --min-severity low --config .github/zizmor.yml .",
      "zizmor --offline .",
      'started=$(bash scripts/gh.sh api "repos/$GITHUB_REPOSITORY/actions/runs/$GITHUB_RUN_ID" --jq .run_started_at)',
      'out=$(bash "$GH_SH" api -X GET "repos/$REPOSITORY/actions/runs")',
      // biome-ignore lint/suspicious/noTemplateCurlyInString: a line of shell, as the rule reads it.
      'bash "$(dirname "${BASH_SOURCE[0]}")/gh.sh" release upload "$tag" latest.json --clobber',
      'if retry gh api -X POST "repos/$REPOSITORY/actions/runs/$RUN_ID/cancel" --silent; then',
      'bash scripts/gh.sh api -X POST "repos/$GITHUB_REPOSITORY/actions/workflows/downloads-sync.yml/dispatches" -f ref=main --silent',
      "gh auth token",
      'curl -fsSL --retry 5 --retry-all-errors --retry-connrefused --retry-max-time 120 --connect-timeout 20 -H "Authorization: Bearer $GH_TOKEN" "https://api.github.com/advisories"',
    ];
    for (const line of good)
      expect(problems("scripts/x.sh", line), line).toEqual([]);

    // A step that calls gh needs a token on the step, its job or the workflow.
    const workflow = (env: string) => `name: x
on: push
jobs:
  a:
    runs-on: depot-ubuntu-24.04
    steps:
      - name: Ask GitHub
${env}        run: bash scripts/gh.sh api repos/x/y
`;
    expect(problems(".github/workflows/x.yml", workflow(""))).toEqual([
      '.github/workflows/x.yml: step "Ask GitHub" calls gh with no GH_TOKEN or GITHUB_TOKEN on the step, its job or the workflow',
    ]);
    expect(
      problems(
        ".github/workflows/x.yml",
        workflow(`        env:\n          GH_TOKEN: \${{ github.token }}\n`),
      ),
    ).toEqual([]);
  });

  test("the rule catches a github-script step that calls GitHub's API: Publish release's classify, and its kin", () => {
    const step = (script: string, name = "Decide") => `name: x
on: push
jobs:
  metadata:
    runs-on: depot-ubuntu-24.04-4
    steps:
      - id: release
        name: ${name}
        uses: actions/github-script@3a2844b7e9c422d3c10d287c895573f7108da1b3 # v9.0.0
        with:
          script: |
${script
  .split("\n")
  .map((line) => `            ${line}`)
  .join("\n")}
`;
    // publish-release.yml's classify as it was on main when run 50128164068 died in it.
    const classify = `const { owner, repo } = context.repo;
const { data: pulls } =
  await github.rest.repos.listPullRequestsAssociatedWithCommit({
    owner, repo, commit_sha: context.sha,
  });`;
    expect(
      problems(".github/workflows/publish-release.yml", step(classify)),
    ).toEqual([
      `.github/workflows/publish-release.yml: github-script step "Decide" calls GitHub's API with a client that tries nothing again; call it from a step through scripts/gh.sh, or a script on scripts/fetch-retry.ts`,
    ]);
    for (const script of [
      'const { data: pulls } = await github.rest.pulls.list({ owner, repo, state: "open" });',
      "await github.request('GET /repos/{owner}/{repo}', context.repo);",
      "const all = await github.paginate(github.rest.issues.listLabelsForRepo, context.repo);",
      'await github.graphql("query { viewer { login } }");',
      "const gh = getOctokit(process.env.TOKEN);",
      "const r = await fetch('https://api.github.com/repos/x/y');",
      "const run = require('./scripts/ask-github.js');",
    ])
      expect(
        problems(".github/actions/x/action.yml", step(script)),
      ).toHaveLength(1);
    // ci.yml's step copies the runner's values into the job's environment: no request.
    const exports = `for (const [name, value] of Object.entries(process.env)) {
  if (!name.startsWith("ACTIONS_") || !value) continue;
  if (name.endsWith("_TOKEN")) core.setSecret(value);
  core.exportVariable(name, value);
}`;
    expect(problems(".github/workflows/ci.yml", step(exports))).toEqual([]);
    // Node's own modules ask nothing of GitHub.
    const local = `const fs = require("node:fs");
fs.writeFileSync(process.env.RUNNER_TEMP + "/x.env", "x=1\\n");`;
    expect(problems(".github/workflows/ci.yml", step(local))).toEqual([]);
  });

  test("every GitHub API call goes through scripts/gh.sh or fetchWithRetry, with no mark excusing one", () => {
    const found = files
      .filter((path) => API_SCANNED.test(path) && !API_NOT_SCANNED.test(path))
      .filter((path) => existsSync(join(ROOT, path)))
      .flatMap((path) =>
        githubApiProblems(path, readFileSync(join(ROOT, path), "utf8")),
      );
    expect(found).toEqual([]);
  });

  test("the GitHub API rule catches the calls that went around the retries on main, 17 Dec 2026, and their kin", () => {
    const red: [string, string][] = [
      // scripts/guards-on-tip.ts, the gh it fell back to.
      ["scripts/guards-on-tip.ts", '  : ["gh"];'],
      // .github/workflows/internal-build.yml: a generic retry around a bare gh, excused by a mark.
      // (It listed the run's artifacts; the path is $LIST here, since scripts/ci-diagnostic-steps.test.ts
      // reads this file for workflows that name it, and would take the path for theirs.)
      [
        ".github/workflows/internal-build.yml",
        `          # retried: scripts/ci-diagnostic.sh's --tries 5
          bash scripts/ci-diagnostic.sh --tries 5 --within 60 "Installer links" -- \\
            bash -c 'gh api "$LIST" --paginate \\
              > "$RUNNER_TEMP/installers.tsv"'`,
      ],
      // gh in a loop of its own, excused by a mark.
      [
        "scripts/x.ts",
        `    // retried: this loop, a 5xx three times and a rate limit waited out within its budget.
    const result = Bun.spawnSync(["gh", "api", path], {`,
      ],
      // A live check's own fetch of GitHub's API.
      [
        "scripts/x.ts",
        // biome-ignore lint/suspicious/noTemplateCurlyInString: a line of TypeScript, as the rule reads it.
        "  const response = await fetch(`https://api.github.com${path}`, {",
      ],
      [
        "scripts/x.sh",
        'curl -fsSL --retry 5 --retry-all-errors --retry-connrefused --retry-max-time 120 --connect-timeout 20 -H "Authorization: Bearer $GH_TOKEN" "https://api.github.com/advisories"',
      ],
      [
        "scripts/x.sh",
        'retry gh api "repos/$REPOSITORY/actions/runs" --jq .total_count',
      ],
      ["scripts/x.ts", 'import { Octokit } from "@octokit/rest";'],
      [
        "scripts/x.ps1",
        'Invoke-RestMethod -Uri "https://api.github.com/repos/$Repo/releases"',
      ],
    ];
    for (const [path, text] of red)
      expect([text, githubApiProblems(path, text).length]).toEqual([text, 1]);
    const fine: [string, string][] = [
      [
        "scripts/x.ts",
        '  const result = Bun.spawnSync([...GH, "api", path], {',
      ],
      [
        "scripts/x.ts",
        '  Bun.spawnSync(["gh", "auth", "token"]).stdout.toString().trim();',
      ],
      // biome-ignore lint/suspicious/noTemplateCurlyInString: a line of TypeScript, as the rule reads it.
      ["scripts/x.ts", "throw new Error(`gh api ${path} failed`);"],
      [
        "scripts/x.ts",
        // biome-ignore lint/suspicious/noTemplateCurlyInString: a line of TypeScript, as the rule reads it.
        "const response = await fetchWithRetry(`${api}/repos/${repo}/pulls`);",
      ],
      [
        "scripts/x.ts",
        'const api = process.env.GITHUB_API_URL ?? "https://api.github.com";',
      ],
      [
        "scripts/x.sh",
        'bash scripts/gh.sh api "repos/$GITHUB_REPOSITORY/actions/runs" --paginate',
      ],
      [
        "scripts/x.sh",
        'bash scripts/retry.sh gh release download "$tag" --dir d',
      ],
      // A copy of gh.sh's loop where gh.sh can't run, held to its words by the test below.
      [
        ".github/workflows/stop-run.yml",
        `# scripts/ci-downloads.test.ts holds this copy to its words
info=$(retry gh api "repos/$REPOSITORY/actions/runs/$RUN_ID")`,
      ],
    ];
    for (const [path, text] of fine)
      expect([text, githubApiProblems(path, text)]).toEqual([text, []]);
  });

  test("every copy of scripts/gh.sh's words for a blip is the script's own", () => {
    // Where gh.sh cannot run (a job with no checkout, a step before its job's checkout, a Windows
    // signing runner that may have no bash), the same retry is written out: it reads a blip with
    // exactly the script's words.
    const words = /grep -qiE '([^']+)' "\$err"/.exec(
      readFileSync(join(ROOT, "scripts/gh.sh"), "utf8"),
    )?.[1];
    expect(words).toBeDefined();
    // A copy says so ("holds this copy to its words"). Another list of a rate limit's words (as
    // scripts/guards-on-tip.ts keeps one) is not a copy, but a file holding the script's own run of
    // words for a dropped connection is one, and must say so.
    const MARK = "scripts/ci-downloads.test.ts holds this copy to its words";
    const sources = files.filter(
      (path) =>
        /^(\.github\/.+\.ya?ml|.+\.(sh|ts))$/.test(path) &&
        path !== "scripts/gh.sh" &&
        !path.endsWith(".test.ts"),
    );
    const text = (path: string) => readFileSync(join(ROOT, path), "utf8");
    const copies = sources.filter((path) => text(path).includes(MARK));
    const unmarked = sources.filter(
      (path) =>
        /TLS handshake timeout\|no such host/.test(text(path)) &&
        !text(path).includes(MARK),
    );
    expect(unmarked).toEqual([]);
    expect(copies.sort()).toEqual([
      ".github/workflows/stop-run.yml",
      ".github/workflows/supersede.yml",
      "desktop/scripts/signed-build.ts",
      // For a script with a retry loop of its own (scripts/release-freeze.ts).
      "scripts/gh.ts",
    ]);
    for (const path of copies) {
      const copy = path.endsWith(".ts")
        ? /const GH_TRANSIENT =\s*\/(.+)\/i;/
            .exec(text(path))?.[1]
            ?.replace(/\\\//g, "/")
        : /grep -qiE '([^']+)' "\$err"/.exec(text(path))?.[1];
      expect({ path, copy }).toEqual({ path, copy: words });
    }
  });
});

/** A fake executable on PATH, `name`, that runs `body` (bash), in `dir`. */
function fake(dir: string, name: string, body: string) {
  const path = join(dir, name);
  writeFileSync(path, `#!/usr/bin/env bash\nw="${dir}"\n${body}\n`);
  chmodSync(path, 0o755);
}

describe("GitHub's API, tried again", () => {
  // zizmor's own words when GitHub refused its advisories call with a 403.
  const REFUSED_403 = `fatal: no audit was performed
'known-vulnerable-actions' audit failed on file://./.github/actions/stop-on-failure/action.yml

Caused by:
    0: error in 'known-vulnerable-actions' audit
    1: request error while accessing GitHub API
    2: HTTP status client error (403 Forbidden) for url (https://api.github.com/advisories?ecosystem=actions&affects=actions%2Fcache%40v6.1.0)`;

  /**
   * zizmor as the real one answers: online, the advisories call meets GitHub's 403 for the first
   * `refusals` runs (exit 1); offline (`--no-online-audits`) or past them, it audits, and exits
   * `findings` (0 for none, 11 to 14 by severity).
   */
  function zizmor(
    dir: string,
    refusals: number,
    findings: number,
    said = REFUSED_403,
  ) {
    fake(
      dir,
      "zizmor",
      `echo "$*" >> "$w/runs"
n=$(grep -vc -- --no-online-audits "$w/runs")
if [[ " $* " != *" --no-online-audits "* ]] && [ "$n" -le ${refusals} ]; then
  cat <<'SAID' >&2
${said}
SAID
  exit 1
fi
[ ${findings} = 0 ] || echo "error[template-injection]: code injection via template expansion"
exit ${findings}`,
    );
  }

  const runZizmor = (dir: string) => {
    const result = Bun.spawnSync(
      ["bash", join(ROOT, "scripts/zizmor.sh"), "--min-severity", "low", "."],
      {
        env: {
          ...process.env,
          ZIZMOR: join(dir, "zizmor"),
          ZIZMOR_FIRST_DELAY: "0",
        },
        stdout: "pipe",
        stderr: "pipe",
      },
    );
    const runs = readFileSync(join(dir, "runs"), "utf8").trim().split("\n");
    return { code: result.exitCode, err: result.stderr.toString(), runs };
  };

  const within = (body: (dir: string) => void) => {
    const dir = mkdtempSync(join(tmpdir(), "zizmor-"));
    try {
      body(dir);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  };

  test("scripts/zizmor.sh: GitHub's 403 once, then the online audits run on the next try", () =>
    within((dir) => {
      zizmor(dir, 1, 0);
      const run = runZizmor(dir);
      expect(run.code).toBe(0);
      expect(run.runs).toEqual([
        "--min-severity low .",
        "--min-severity low .",
      ]);
    }));

  test("scripts/zizmor.sh: GitHub refuses every try, so the offline audits run and pass, with a warning", () =>
    within((dir) => {
      zizmor(dir, 99, 0);
      const run = runZizmor(dir);
      expect(run.code).toBe(0);
      expect(run.runs).toEqual([
        "--min-severity low .",
        "--min-severity low .",
        "--no-online-audits --min-severity low .",
      ]);
      expect(run.err).toContain("::warning::");
    }));

  test("scripts/zizmor.sh: a real finding still fails while GitHub refuses", () =>
    within((dir) => {
      zizmor(dir, 99, 13);
      expect(runZizmor(dir).code).toBe(13);
    }));

  test("scripts/zizmor.sh: a finding fails at once, and a refused token is no blip", () => {
    within((dir) => {
      zizmor(dir, 0, 14);
      const run = runZizmor(dir);
      expect(run.code).toBe(14);
      expect(run.runs).toHaveLength(1);
    });
    within((dir) => {
      zizmor(
        dir,
        99,
        0,
        REFUSED_403.replace("403 Forbidden", "401 Unauthorized"),
      );
      const run = runZizmor(dir);
      expect(run.code).toBe(1);
      expect(run.runs).toHaveLength(1);
    });
  });

  test("scripts/gh.sh tries a secondary rate limit and a 502 again, prints the answer once, and fails a 404 at once", () =>
    within((dir) => {
      // gh as the real CLI answers: a 403 secondary rate limit, then a 502, then the answer; and a
      // 404 for anything under repos/x/missing.
      fake(
        dir,
        "gh",
        `echo "$*" >> "$w/calls"
n=$(($(wc -l < "$w/calls")))
case "$2" in
  repos/x/missing) echo '{"message":"Not Found"}'; echo "gh: Not Found (HTTP 404)" >&2; exit 1 ;;
esac
case "$n" in
  1) echo "gh: You have exceeded a secondary rate limit. Please wait a few minutes before you try again. (HTTP 403)" >&2; exit 1 ;;
  2) echo '{"partial":'; echo "gh: HTTP 502: Server Error (https://api.github.com/repos/x/y)" >&2; exit 1 ;;
esac
echo '{"ok":true}'`,
      );
      const env = {
        ...process.env,
        PATH: `${dir}:${process.env.PATH}`,
        GH_FIRST_DELAY: "0",
        GH_RATE_LIMIT_DELAY: "0",
      };
      const gh = (path: string) =>
        Bun.spawnSync(["bash", join(ROOT, "scripts/gh.sh"), "api", path], {
          env,
          stdout: "pipe",
          stderr: "pipe",
        });
      const answered = gh("repos/x/y");
      expect(answered.exitCode).toBe(0);
      expect(answered.stdout.toString()).toBe('{"ok":true}\n');
      const calls = () =>
        readFileSync(join(dir, "calls"), "utf8").trim().split("\n");
      expect(calls()).toHaveLength(3);
      const missing = gh("repos/x/missing");
      expect(missing.exitCode).toBe(1);
      expect(missing.stderr.toString()).toContain("HTTP 404");
      expect(calls()).toHaveLength(4);
    }));
});

/**
 * Every checkout has a limit of its own and is tried once more when it fails or reaches it.
 *
 * actions/checkout v7.0.1 retries its fetch (3 tries, 10 to 20 s apart) and nothing else: its
 * `git checkout` and `git submodule update` run once (src/git-command-manager.ts; its own fix,
 * actions/checkout#2392, is unreleased). A partial clone (`sparse-checkout`, or a `filter`) fetches
 * its files inside that `git checkout`, in one more connection to github.com; on 18 Dec 2026 that
 * connection stalled for curl's 300 s and failed "watched workflows" on a pull request (#4330,
 * "SSL connection timeout", "could not fetch <sha> from promisor remote"). A submodule's fetch is the
 * same single try, and a step limit shorter than one stall stops even the retried fetch before its
 * retry. So each such checkout is followed by the same checkout again, run only when the first
 * failed, as GitLab (GET_SOURCES_ATTEMPTS) and Buildkite (the agent's checkout retries) try a whole
 * source step again. Between the two, a step stops the first try's git if any is still
 * running (the last describe here), then clears its `.git`: a try cut off mid-fetch
 * can leave a half-made repository, which actions/checkout would reuse (on 19 Dec 2026 a second try
 * stopped at once on "Unable to find current revision in submodule path"); with no `.git` it empties
 * the folder and starts clean, as Buildkite's agent wipes a failed checkout before it tries again. A
 * first try that runs after a failure needs a status function in what follows it, or the failed job
 * skips them.
 *
 * FOUND ON MAIN, 28 Dec 2026: a second try that never started. A first checkout with no limit of its own
 * stalled for its job's whole 20 minutes; another took 6.5 of its job's 10, and the tests after it were
 * cut off. So every checkout has a limit, and room for its second try within its job's. A good one took
 * 29 s at the most (6,000 of them, every kind and runner) and a stalled one 70 s or more, so 2 minutes;
 * 1 in a job of 2.
 *
 * FOUND THE SAME DAY: a stall the second try met too (an upgrade check: its fetch silent for 2 minutes, stopped,
 * and silent for the second try's 2), which turned a stall that ends by itself, after 1 to 6.5 minutes,
 * into a red run. actions/checkout tries a failed fetch 3 times, but a silent one never fails. So:
 * - git's own limit (http.lowSpeedLimit and http.lowSpeedTime, which actions/checkout hands on to git)
 *   ends a transfer after 20 s under 1,000 bytes a second, and actions/checkout tries it again on a new
 *   connection. A whole fetch of every branch and tag was never silent for more than 5 s.
 *   Bazel's CI sets the same two.
 * - That limit doesn't cover the TLS handshake, which curl gives 300 s (the "SSL connection timeout" of
 *   18 Dec). So the second try has 6 minutes: one such wait, and the fetch after it.
 */
type CheckoutStep = {
  id?: string;
  name?: string;
  if?: string;
  uses?: string;
  run?: string;
  env?: Record<string, string>;
  with?: Record<string, unknown>;
  "continue-on-error"?: unknown;
  "timeout-minutes"?: unknown;
};
const isCheckout = (step: CheckoutStep | undefined) =>
  typeof step?.uses === "string" && step.uses.startsWith("actions/checkout@");
const afterFailure = (step: CheckoutStep | undefined) =>
  /\b(failure|always|cancelled)\(\)/.test(String(step?.if ?? ""));
const afterFirst = (step: CheckoutStep | undefined, id: string | undefined) =>
  id !== undefined &&
  [
    `steps.${id}.outcome == 'failure'`,
    `always() && steps.${id}.outcome == 'failure'`,
  ].includes(String(step?.if ?? "").trim());
// The folder comes from `${{ github.workspace }}`, which only the runner fills in, never from
// $GITHUB_WORKSPACE: tests run workflow steps' scripts with the job's environment, and in CI that
// names this very checkout. Anywhere else the folder is empty or unset, and `:?` stops the command.
const WORKSPACE = ["$", "{{ github.workspace }}"].join("");
const CLEAR = `# A step stopped at its limit leaves its git running: GitHub's runner signals the action, not the
# git it started, and that git would check out over the second try. So the first try's git, known
# by the folder it works in, is stopped before its .git goes.
[ -d "\${FIRST_TRY:?}" ] || exit 0
folder="$(cd "$FIRST_TRY" && pwd -P)"
working_folders() {
  if [ -d /proc/self ]; then
    find /proc/[0-9]*/cwd -maxdepth 0 -printf '%h %l\\n' 2>/dev/null | sed 's|^/proc/||'
  else
    lsof -a -u "$(id -u)" -d cwd -Fpn 2>/dev/null | sed -n 's/^p//p; s/^n//p' | paste -d ' ' - -
  fi || true
}
first_git() {
  working_folders | while read -r pid at; do
    case "$at/" in "$folder"/*) ;; *) continue ;; esac
    if ps -o args= -p "$pid" | grep -E '^([^ ]*/)?git(-[^ ]*)?( |$)|^[^ ]*sh [^ ]*/git-[^ ]*( |$)' >/dev/null; then
      echo "$pid"
    fi
  done
}
for _ in $(seq 200); do
  left="$(first_git)"
  if [ -z "$left" ]; then break; fi
  echo "Stopping the first try's git: $(tr '\\n' ' ' <<<"$left")"
  xargs kill -9 <<<"$left" 2>/dev/null || true
done
if [ -n "$left" ]; then echo "::error::The first try's git is still running: $left"; exit 1; fi
rm -rf "$FIRST_TRY/.git"`;
/** The script as one YAML string, for the workflows written out below. */
const CLEAR_YAML = JSON.stringify(CLEAR);
const clearing = (first: CheckoutStep) =>
  `${WORKSPACE}${first.with?.path ? `/${String(first.with.path)}` : ""}`;
const clears = (
  step: CheckoutStep | undefined,
  first: CheckoutStep | undefined,
) =>
  first !== undefined &&
  afterFirst(step, first.id) &&
  String(step?.run ?? "").trim() === CLEAR &&
  step?.env?.FIRST_TRY === clearing(first);
const secondTry = (step: CheckoutStep | undefined, id: string | undefined) =>
  isCheckout(step) && afterFirst(step, id);
/** Longer than curl's 300 s for a handshake, with the wait and the fetch that follow it. */
const SECOND_TRY_MINUTES = 6;
/** What a checkout with no `timeout-minutes` is told. */
const UNLIMITED =
  "without timeout-minutes, so a stall takes the job's whole time and the second try never starts";

/** What kind of checkout a step is, or undefined: every kind needs a limit and a second try. */
function checkoutKind(step: CheckoutStep): string | undefined {
  if (!isCheckout(step)) return undefined;
  if (step.with?.["sparse-checkout"] || step.with?.filter)
    return "a partial checkout";
  if (["true", "recursive"].includes(String(step.with?.submodules ?? false)))
    return "a checkout with submodules";
  return "a checkout";
}

export function checkoutProblems(where: string, text: string): string[] {
  const doc = (Bun.YAML.parse(text) ?? {}) as {
    jobs?: Record<
      string,
      { steps?: CheckoutStep[]; "timeout-minutes"?: unknown }
    >;
    runs?: { steps?: CheckoutStep[] };
  };
  const lists: [string, CheckoutStep[], unknown][] = Object.entries(
    doc.jobs ?? {},
  ).map(([name, job]) => [name, job?.steps ?? [], job?.["timeout-minutes"]]);
  if (Array.isArray(doc.runs?.steps))
    lists.push(["runs", doc.runs.steps, undefined]);
  const found: string[] = [];
  for (const [job, steps, minutes] of lists)
    steps.forEach((step, i) => {
      const what = checkoutKind(step);
      if (!what) return;
      // The second try itself, after the first and the step that clears it.
      const before = steps[i - 2];
      if (
        isCheckout(before) &&
        secondTry(step, before?.id) &&
        clears(steps[i - 1], before)
      )
        return;
      const at = `${where} ${job} step ${i + 1}`;
      const limit = step["timeout-minutes"];
      if (limit === undefined) found.push(`${at}: ${what} ${UNLIMITED}`);
      else if (
        typeof limit === "number" &&
        typeof minutes === "number" &&
        limit + SECOND_TRY_MINUTES + 1 > minutes
      )
        found.push(
          `${at}: ${what} may take ${limit} of its job's ${minutes} minutes, which leaves no room for its second try's ${SECOND_TRY_MINUTES} and a minute more`,
        );
      const id = step.id ?? "<id>";
      if (!step.id) found.push(`${at}: ${what} has no id`);
      if (step["continue-on-error"] !== true)
        found.push(`${at}: ${what} without continue-on-error: true`);
      const clear = steps[i + 1];
      if (!clears(clear, step)) {
        found.push(
          `${at}: not followed by a step clearing it for the second try (if: steps.${id}.outcome == 'failure', FIRST_TRY: ${clearing(step).replace(WORKSPACE, "<workspace>")})`,
        );
        return;
      }
      const next = steps[i + 2];
      if (!secondTry(next, step.id)) {
        found.push(
          `${at}: not followed by actions/checkout with if: steps.${id}.outcome == 'failure'`,
        );
        return;
      }
      if (afterFailure(step) && !(afterFailure(clear) && afterFailure(next)))
        found.push(
          `${at}: runs after a failure, but its second try's if has no status function, so a failed job skips it`,
        );
      if (next?.uses !== step.uses)
        found.push(`${at}: the second try is another version (${next?.uses})`);
      if (JSON.stringify(next?.with) !== JSON.stringify(step.with))
        found.push(`${at}: the second try's inputs differ from the first's`);
      if (
        limit !== undefined &&
        !(Number(next?.["timeout-minutes"]) >= SECOND_TRY_MINUTES)
      )
        found.push(
          `${at}: the second try has under ${SECOND_TRY_MINUTES} minutes, less than one stalled handshake`,
        );
    });
  return found;
}

describe("a checkout is stopped at its limit and tried again", () => {
  test("every checkout, in every workflow and composite action, has a limit and its second try", () => {
    const files = tracked().filter((path) =>
      /^\.github\/(workflows|actions)\/.+\.ya?ml$/.test(path),
    );
    expect(files.length).toBeGreaterThan(10);
    let partial = 0;
    const found = files.flatMap((path) => {
      const text = readFileSync(join(ROOT, path), "utf8");
      partial += (text.match(/^\s+(sparse-checkout|filter): /gm) ?? []).length;
      return checkoutProblems(path, text);
    });
    expect(found).toEqual([]);
    // The rule saw them: there are dozens.
    expect(partial).toBeGreaterThan(20);
  });

  test("a clearing step run anywhere but on the runner deletes nothing, though $GITHUB_WORKSPACE names a checkout", () => {
    // Tests that run workflow steps' scripts pass on the job's environment, where $GITHUB_WORKSPACE
    // is this very checkout: a step reading its folder from there would delete it mid-suite.
    const work = mkdtempSync(join(tmpdir(), "clearing-step-"));
    try {
      const repo = join(work, "repo");
      mkdirSync(join(repo, ".git", "objects"), { recursive: true });
      const sub = join(repo, "ci");
      mkdirSync(join(sub, ".git"), { recursive: true });
      const steps = tracked()
        .filter((path) =>
          /^\.github\/(workflows|actions)\/.+\.ya?ml$/.test(path),
        )
        .flatMap((path) => {
          const doc = (Bun.YAML.parse(readFileSync(join(ROOT, path), "utf8")) ??
            {}) as {
            jobs?: Record<string, { steps?: CheckoutStep[] }>;
            runs?: { steps?: CheckoutStep[] };
          };
          return [
            ...Object.values(doc.jobs ?? {}).flatMap((job) => job?.steps ?? []),
            ...(doc.runs?.steps ?? []),
          ].filter((step) => step.name === "Clear the first try's checkout");
        });
      expect(steps.length).toBeGreaterThan(20);
      const run = (script: string, env: Record<string, string>) =>
        Bun.spawnSync(["bash", "-c", script], {
          cwd: repo,
          env: { ...process.env, GITHUB_WORKSPACE: repo, ...env },
          stdout: "pipe",
          stderr: "pipe",
        });
      for (const step of steps) {
        const script = String(step.run);
        // The step's env as written, as expanded with nothing for the expression, and left out.
        const literal = step.env ?? {};
        const blank = Object.fromEntries(
          Object.entries(literal).map(([key, value]) => [
            key,
            value.replace(/\$\{\{[^}]*\}\}/g, ""),
          ]),
        );
        for (const env of [literal, blank, {}]) run(script, env);
        expect(existsSync(join(repo, ".git", "objects"))).toBe(true);
        expect(existsSync(join(sub, ".git"))).toBe(true);
      }
      // The control: a step reading $GITHUB_WORKSPACE deletes the checkout.
      run('rm -rf "$GITHUB_WORKSPACE/.git"', {});
      expect(existsSync(join(repo, ".git"))).toBe(false);
    } finally {
      rmSync(work, { recursive: true, force: true });
    }
  });

  test("the rule catches a checkout with no limit, whose stall took its job's whole time (28 Dec 2026), and one whose limit leaves the second try no room", () => {
    const job = (
      minutes: number,
      limit: string,
      second = limit && "\n        timeout-minutes: 6",
    ) => `
jobs:
  proof:
    timeout-minutes: ${minutes}
    steps:
      - uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1
        id: checkout
        continue-on-error: true${limit}
        with: &c
          persist-credentials: false
      - if: steps.checkout.outcome == 'failure'
        env:
          FIRST_TRY: \${{ github.workspace }}
        run: ${CLEAR_YAML}
      - if: steps.checkout.outcome == 'failure'
        uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1${second}
        with: *c
`;
    const minutes = (limit: number) => `\n        timeout-minutes: ${limit}`;
    expect(checkoutProblems("images.yml", job(20, ""))).toEqual([
      "images.yml proof step 1: a checkout without timeout-minutes, so a stall takes the job's whole time and the second try never starts",
    ]);
    expect(checkoutProblems("images.yml", job(20, minutes(2)))).toEqual([]);
    expect(checkoutProblems("images.yml", job(2, minutes(2)))).toEqual([
      "images.yml proof step 1: a checkout may take 2 of its job's 2 minutes, which leaves no room for its second try's 6 and a minute more",
    ]);
    // Cut off in its second try's last seconds, as the job's start and the clearing take time too.
    expect(checkoutProblems("images.yml", job(8, minutes(2)))).toHaveLength(1);
    expect(checkoutProblems("images.yml", job(9, minutes(2)))).toEqual([]);
    // The one both tries of which stalled: 2 minutes each.
    expect(
      checkoutProblems("api.yml", job(20, minutes(2), minutes(2))),
    ).toEqual([
      "api.yml proof step 1: the second try has under 6 minutes, less than one stalled handshake",
    ]);
    // The plain checkout as it was: no limit, and nothing to try it again.
    expect(
      checkoutProblems(
        "ci.yml",
        "jobs:\n  test:\n    steps:\n      - uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1\n",
      ),
    ).toEqual([
      "ci.yml test step 1: a checkout without timeout-minutes, so a stall takes the job's whole time and the second try never starts",
      "ci.yml test step 1: a checkout has no id",
      "ci.yml test step 1: a checkout without continue-on-error: true",
      "ci.yml test step 1: not followed by a step clearing it for the second try (if: steps.<id>.outcome == 'failure', FIRST_TRY: <workspace>)",
    ]);
  });

  test("the rule catches the checkout that failed watched workflows (#4330), and its kin", () => {
    const watched = `
jobs:
  watched:
    steps:
      - uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1
        with:
          persist-credentials: false
          sparse-checkout: |
            scripts/watched-on-pull.ts
          sparse-checkout-cone-mode: false
`;
    expect(checkoutProblems("ci.yml", watched)).toEqual([
      `ci.yml watched step 1: a partial checkout ${UNLIMITED}`,
      "ci.yml watched step 1: a partial checkout has no id",
      "ci.yml watched step 1: a partial checkout without continue-on-error: true",
      "ci.yml watched step 1: not followed by a step clearing it for the second try (if: steps.<id>.outcome == 'failure', FIRST_TRY: <workspace>)",
    ]);
    const kin = `
jobs:
  verify:
    steps:
      - if: failure()
        id: checkout
        continue-on-error: true
        uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1
        timeout-minutes: 3
        with: &v
          sparse-checkout: scripts/cancelled-by.ts
      - if: always() && steps.checkout.outcome == 'failure'
        env:
          FIRST_TRY: \${{ github.workspace }}
        run: ${CLEAR_YAML}
      - if: steps.checkout.outcome == 'failure'
        uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1
        timeout-minutes: 6
        with: *v
      - id: sub
        continue-on-error: true
        timeout-minutes: 3
        uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1
        with:
          submodules: true
      - if: steps.sub.outcome == 'failure'
        env:
          FIRST_TRY: \${{ github.workspace }}
        run: ${CLEAR_YAML}
      - if: steps.sub.outcome == 'failure'
        uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1
        with:
          submodules: recursive
      # The second try straight after the first, over the half-made repository the first left
      # (19 Dec 2026: "Unable to find current revision in submodule path"), and a clearing of the
      # wrong folder.
      - id: bare
        continue-on-error: true
        uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1
        timeout-minutes: 3
        with: &b
          submodules: true
      - if: steps.bare.outcome == 'failure'
        uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1
        timeout-minutes: 6
        with: *b
      - id: pipeline
        continue-on-error: true
        uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1
        timeout-minutes: 3
        with: &p
          path: pipeline
          sparse-checkout: scripts/gh.sh
      - if: steps.pipeline.outcome == 'failure'
        env:
          FIRST_TRY: \${{ github.workspace }}
        run: ${CLEAR_YAML}
      - if: steps.pipeline.outcome == 'failure'
        uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1
        timeout-minutes: 6
        with: *p
`;
    expect(checkoutProblems("ci.yml", kin)).toEqual([
      "ci.yml verify step 1: runs after a failure, but its second try's if has no status function, so a failed job skips it",
      "ci.yml verify step 4: the second try's inputs differ from the first's",
      "ci.yml verify step 4: the second try has under 6 minutes, less than one stalled handshake",
      "ci.yml verify step 7: not followed by a step clearing it for the second try (if: steps.bare.outcome == 'failure', FIRST_TRY: <workspace>)",
      "ci.yml verify step 8: a checkout with submodules has no id",
      "ci.yml verify step 8: a checkout with submodules without continue-on-error: true",
      "ci.yml verify step 8: not followed by a step clearing it for the second try (if: steps.<id>.outcome == 'failure', FIRST_TRY: <workspace>)",
      "ci.yml verify step 9: not followed by a step clearing it for the second try (if: steps.pipeline.outcome == 'failure', FIRST_TRY: <workspace>/pipeline)",
      "ci.yml verify step 11: a partial checkout has no id",
      "ci.yml verify step 11: a partial checkout without continue-on-error: true",
      "ci.yml verify step 11: not followed by a step clearing it for the second try (if: steps.<id>.outcome == 'failure', FIRST_TRY: <workspace>/pipeline)",
    ]);
    const fixed = `
jobs:
  watched:
    steps:
      - uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1
        timeout-minutes: 3
        id: checkout
        continue-on-error: true
        with: &watched-checkout
          sparse-checkout: scripts/watched-on-pull.ts
      - name: Clear the first try's checkout
        if: steps.checkout.outcome == 'failure'
        shell: bash
        env:
          FIRST_TRY: \${{ github.workspace }}
        run: ${CLEAR_YAML}
      - name: Check out again, the first try having failed
        if: steps.checkout.outcome == 'failure'
        uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1
        timeout-minutes: 6
        with: *watched-checkout
`;
    expect(checkoutProblems("ci.yml", fixed)).toEqual([]);
  });
});

/** A workflow whose git would wait on a silent connection: no limit at its top, or one too slow to help. */
function silentGitProblems(where: string, text: string): string[] {
  const doc = (Bun.YAML.parse(text) ?? {}) as {
    env?: Record<string, unknown>;
    jobs?: Record<string, { steps?: { uses?: string; run?: string }[] }>;
  };
  const steps = Object.values(doc.jobs ?? {}).flatMap(
    (job) => job?.steps ?? [],
  );
  const fetches = steps.some(
    (step) =>
      String(step.uses ?? "").startsWith("actions/checkout@") ||
      /\bgit (-\S+ \S+ )*(fetch|clone|ls-remote|submodule update)\b/.test(
        String(step.run ?? ""),
      ),
  );
  if (!fetches) return [];
  const bytes = Number(doc.env?.GIT_HTTP_LOW_SPEED_LIMIT);
  const seconds = Number(doc.env?.GIT_HTTP_LOW_SPEED_TIME);
  return bytes > 0 && seconds > 0 && seconds <= 30
    ? []
    : [
        `${where}: its env needs GIT_HTTP_LOW_SPEED_LIMIT: 1000 and GIT_HTTP_LOW_SPEED_TIME: 20, or git waits on a silent connection until the step is stopped`,
      ];
}

describe("git on a connection that goes silent (28 Dec 2026)", () => {
  test("every workflow that fetches gives git its limit", () => {
    const paths = tracked().filter((path) =>
      /^\.github\/(workflows|actions)\/.+\.ya?ml$/.test(path),
    );
    expect(
      paths.flatMap((path) =>
        silentGitProblems(path, readFileSync(join(ROOT, path), "utf8")),
      ),
    ).toEqual([]);
    const flow = (env: string, step: string) =>
      silentGitProblems(
        "x.yml",
        `${env}jobs:\n  a:\n    steps:\n      - ${step}\n`,
      ).length;
    const limit = (time: number) =>
      `env:\n  GIT_HTTP_LOW_SPEED_LIMIT: 1000\n  GIT_HTTP_LOW_SPEED_TIME: ${time}\n`;
    expect(flow("", "uses: actions/checkout@abc")).toBe(1);
    expect(
      flow("", "run: bash scripts/retry.sh git -C x fetch -q origin"),
    ).toBe(1);
    expect(flow(limit(600), "uses: actions/checkout@abc")).toBe(1);
    expect(flow(limit(20), "uses: actions/checkout@abc")).toBe(0);
    expect(flow("", "run: git status")).toBe(0);
  });

  // Real git over HTTP, from a server that accepts one request and never answers it.
  const stages = [
    ["before its first answer", "GET"],
    ["when asked for the files", "POST"],
  ] as const;
  for (const [stage, silent] of stages)
    test(`silent ${stage}: git fails at its limit, and the next try gets the commit; without the limit it waits`, async () => {
      const dir = mkdtempSync(join(tmpdir(), "silent-git-"));
      const clean: Record<string, string | undefined> = {
        ...process.env,
        GIT_TERMINAL_PROMPT: "0",
        NO_PROXY: "127.0.0.1",
        no_proxy: "127.0.0.1",
        GIT_HTTP_LOW_SPEED_LIMIT: undefined,
        GIT_HTTP_LOW_SPEED_TIME: undefined,
      };
      const git = (cwd: string, ...args: string[]) => {
        const ran = Bun.spawnSync(["git", ...args], {
          cwd,
          env: clean,
          stdout: "pipe",
          stderr: "pipe",
        });
        if (ran.exitCode !== 0) throw new Error(ran.stderr.toString());
        return ran.stdout.toString().trim();
      };
      const source = join(dir, "source");
      git(dir, "init", "--quiet", source);
      const who = ["-c", "user.name=test", "-c", "user.email=test@example.com"];
      git(
        source,
        ...who,
        ...["-c", "commit.gpgsign=false", "commit", "--quiet", "--allow-empty"],
        ...["-m", "main"],
      );
      const sha = git(source, "rev-parse", "HEAD");
      // How many more requests of the silent kind go unanswered, by the repository's name in the address.
      const unanswered: Record<string, number> = { limited: 1, unlimited: 1 };
      const server = Bun.serve({
        hostname: "127.0.0.1",
        port: 0,
        idleTimeout: 0,
        async fetch(request) {
          const name = new URL(request.url).pathname.split("/")[1] ?? "";
          if (request.method === silent && (unanswered[name] ?? 0) > 0) {
            unanswered[name] = (unanswered[name] ?? 0) - 1;
            return new Promise<Response>(() => {});
          }
          const advertise = request.method === "GET";
          const pack = Bun.spawn(
            [
              ...["git", "upload-pack", "--stateless-rpc"],
              ...(advertise ? ["--advertise-refs"] : []),
              source,
            ],
            {
              env: {
                ...clean,
                GIT_PROTOCOL: request.headers.get("git-protocol") ?? "",
              },
              stdin: advertise ? "ignore" : await request.blob(),
              stdout: "pipe",
              stderr: "ignore",
            },
          );
          const body = await new Response(pack.stdout).bytes();
          const head = advertise ? "001e# service=git-upload-pack\n0000" : "";
          return new Response(Buffer.concat([Buffer.from(head), body]), {
            headers: {
              "content-type": `application/x-git-upload-pack-${advertise ? "advertisement" : "result"}`,
            },
          });
        },
      });
      const fetching = (name: string, limit: Record<string, string>) => {
        const into = join(dir, name);
        git(dir, "init", "--quiet", into);
        return Bun.spawn(
          [
            ...["git", "-c", "protocol.version=2", "fetch", "--no-tags"],
            ...["--depth=1", `http://127.0.0.1:${server.port}/${name}`, "HEAD"],
          ],
          {
            cwd: into,
            env: { ...clean, ...limit },
            stdout: "ignore",
            stderr: "pipe",
          },
        );
      };
      const unlimited = fetching("unlimited", {});
      try {
        // The workflows' limit, in 2 seconds instead of 20.
        const limit = {
          GIT_HTTP_LOW_SPEED_LIMIT: "1000",
          GIT_HTTP_LOW_SPEED_TIME: "2",
        };
        const first = fetching("limited", limit);
        expect(await new Response(first.stderr).text()).toContain(
          "Operation too slow",
        );
        expect(await first.exited).not.toBe(0);
        // The healthy try has the workflows' own 20 seconds: a slow machine takes over 2 to answer.
        const second = fetching("limited", {
          ...limit,
          GIT_HTTP_LOW_SPEED_TIME: "20",
        });
        expect(await second.exited).toBe(0);
        expect(git(join(dir, "limited"), "rev-parse", "FETCH_HEAD")).toBe(sha);
        // The same silence with no limit, begun before both: still waiting.
        expect(unanswered.unlimited).toBe(0);
        expect(unlimited.exitCode).toBe(null);
      } finally {
        unlimited.kill("SIGKILL");
        await server.stop(true);
        rmSync(dir, { recursive: true, force: true });
      }
    });
});

/**
 * FOUND TWICE, 25 and 28 Dec 2026, on a checkout with a submodule: a first try stopped at its step
 * limit was still at work under the second. GitHub's runner signals the action's own process and
 * nothing it started (actions/runner, ProcessInvoker: what is left over is stopped only at the job's
 * end), and actions/checkout gives its git no limit of its own, so the stalled git lived on. When its
 * connection failed at last, `git clone` deleted the submodule's folder, by then the second try's,
 * and `git submodule update` cloned it again: files missing mid-job, or a green job on another
 * commit. GitLab's runner and Buildkite's agent stop a command's whole process group; here the clear
 * step stops the first try's git before the second try starts.
 *
 * Real git, stalled inside the submodule's clone by a stand-in for the connection to github.com, and
 * the clear step as the workflows have it.
 */
describe("a first try stopped at its limit, its git still running", () => {
  const root = mkdtempSync(join(tmpdir(), "first-try-left-running-"));
  afterAll(() => rmSync(root, { recursive: true, force: true }));
  // The connection: with `stall` there, the first one hangs until it is killed, as a dropped one ends.
  const connection = join(root, "connection.sh");
  writeFileSync(
    connection,
    [
      "#!/usr/bin/env bash",
      `echo connection >> "$STALL_DIR/connections"`,
      `if [ -e "$STALL_DIR/stall" ] && [ "$(wc -l < "$STALL_DIR/connections" | tr -d ' ')" = 1 ]; then`,
      '  echo $$ > "$STALL_DIR/stalled"',
      "  exec sleep 600",
      "fi",
      "shift",
      'exec sh -c "$*"',
      "",
    ].join("\n"),
  );
  chmodSync(connection, 0o755);
  // The action: starts git with its output piped, as @actions/exec does, and dies of SIGINT alone.
  const action = join(root, "action.ts");
  writeFileSync(
    action,
    [
      `import { spawn } from "node:child_process";`,
      `import { writeFileSync } from "node:fs";`,
      `const git = spawn("git", process.argv.slice(3), { stdio: "pipe" });`,
      `writeFileSync(process.argv[2], String(git.pid));`,
      `git.stdout.resume();`,
      `git.stderr.resume();`,
      `git.on("exit", (code) => process.exit(code ?? 1));`,
      "",
    ].join("\n"),
  );
  const env = (stall: string) => ({
    ...process.env,
    GIT_TERMINAL_PROMPT: "0",
    // Only the stand-in below and folders on this disk: no test reaches a real host.
    GIT_ALLOW_PROTOCOL: "file:ssh",
    GIT_SSH_COMMAND: connection,
    GIT_SSH_VARIANT: "simple",
    STALL_DIR: stall,
  });
  const run = (args: string[], stall = root) => {
    const result = Bun.spawnSync(
      [
        "git",
        "-c",
        "user.name=test",
        "-c",
        "user.email=test@example.com",
        "-c",
        "commit.gpgsign=false",
        "-c",
        "init.defaultBranch=main",
        ...args,
      ],
      { stdout: "pipe", stderr: "pipe", env: env(stall) },
    );
    if (result.exitCode !== 0)
      throw new Error(`git ${args.join(" ")}: ${result.stderr.toString()}`);
    return result.stdout.toString().trim();
  };
  const alive = (pid: number) => {
    try {
      process.kill(pid, 0);
      return true;
    } catch {
      return false;
    }
  };

  const library = join(root, "library-source");
  run(["init", "--quiet", library]);
  run(["-C", library, "config", "uploadpack.allowAnySHA1InWant", "true"]);
  mkdirSync(join(library, "scripts"));
  writeFileSync(join(library, "scripts", "start.sh"), "pinned\n");
  run(["-C", library, "add", "--all"]);
  run(["-C", library, "commit", "--quiet", "-m", "pinned"]);
  const pin = run(["-C", library, "rev-parse", "HEAD"]);
  writeFileSync(join(library, "scripts", "start.sh"), "moved on\n");
  run(["-C", library, "commit", "--quiet", "-am", "later"]);
  const candidate = run(["-C", library, "rev-parse", "HEAD"]);
  const source = join(root, "source");
  run(["init", "--quiet", source]);
  const url = `ssh://github.test${library}`;
  run(["-C", source, "submodule", "add", "--quiet", url, "library"]);
  run(["-C", join(source, "library"), "checkout", "--quiet", pin]);
  run(["-C", source, "add", "--all"]);
  run(["-C", source, "commit", "--quiet", "-m", "pin library"]);

  /** The job: a first try stopped mid-clone, `clear`, the second try, then the submodule at `candidate`. */
  async function job(name: string, clear: string) {
    const stall = join(root, name);
    const workspace = join(stall, "workspace");
    mkdirSync(workspace, { recursive: true });
    const repository = () => {
      run(["init", "--quiet", workspace]);
      run(["-C", workspace, "fetch", "--quiet", "--depth=1", source, "main"]);
      run(["-C", workspace, "checkout", "--quiet", "--force", "FETCH_HEAD"]);
    };
    const update = "submodule update --init --force --depth=1".split(" ");
    // Work that is not the first try's: git in another folder, and another program in this one.
    const others = [
      Bun.spawn(["git", "cat-file", "--batch"], { cwd: source, stdin: "pipe" }),
      Bun.spawn(["sleep", "60"], { cwd: workspace }),
    ];
    atTestEnd(() => {
      for (const other of others) other.kill("SIGKILL");
    });
    repository();
    writeFileSync(join(stall, "stall"), "");
    const pidFile = join(stall, "git.pid");
    const first = Bun.spawn([process.execPath, action, pidFile, ...update], {
      cwd: workspace,
      env: env(stall),
      stdout: "ignore",
      stderr: "ignore",
    });
    const stalled = await waitUntil(
      () =>
        existsSync(join(stall, "stalled")) &&
        Number(readFileSync(join(stall, "stalled"), "utf8")),
      "the first try's clone stalled",
    );
    atTestEnd(() => alive(stalled) && process.kill(stalled, "SIGKILL"));
    const left = Number(readFileSync(pidFile, "utf8"));
    // The step's limit, as the runner applies it.
    first.kill("SIGINT");
    await first.exited;
    expect(alive(left)).toBe(true);

    const cleared = Bun.spawnSync(["bash", "-eo", "pipefail", "-c", clear], {
      cwd: workspace,
      env: { ...process.env, FIRST_TRY: workspace },
      stdout: "pipe",
      stderr: "pipe",
    });
    expect(cleared.stderr.toString()).toBe("");
    expect(cleared.exitCode).toBe(0);
    const leftAfterClear = alive(left);
    expect(others.map((other) => alive(other.pid))).toEqual([true, true]);

    // The second try: actions/checkout empties a folder with no .git, and starts again.
    for (const entry of readdirSync(workspace))
      rmSync(join(workspace, entry), { recursive: true, force: true });
    repository();
    run(["-C", workspace, ...update], stall);
    const checkout = join(workspace, "library");
    run(["-C", checkout, "fetch", "--quiet", "origin", candidate], stall);
    run(["-C", checkout, "checkout", "--quiet", "--detach", candidate]);

    // The first try's connection fails at last, while the job runs.
    process.kill(stalled, "SIGKILL");
    await waitUntil(() => !alive(left), "what the first try left ended");
    return {
      leftAfterClear,
      commit: run(["-C", checkout, "rev-parse", "HEAD"]),
      changes: run(["-C", checkout, "status", "--porcelain"]),
      file: readFileSync(join(checkout, "scripts", "start.sh"), "utf8"),
    };
  }

  test("clearing only its .git, the first try's git moves the submodule back under the job (28 Dec 2026)", async () => {
    expect(
      await job("before", ['rm -rf "$', '{FIRST_TRY:?}/.git"'].join("")),
    ).toEqual({
      leftAfterClear: true,
      commit: pin,
      changes: "",
      file: "pinned\n",
    });
  });

  test("the clear step stops the first try's git, and no other work: the submodule stays whole, at the job's commit", async () => {
    expect(await job("after", CLEAR)).toEqual({
      leftAfterClear: false,
      commit: candidate,
      changes: "",
      file: "moved on\n",
    });
  });
});

/**
 * EVERY TRY HAS A TIME LIMIT. FOUND 28 Dec 2026: the backend's "The window's releases" (a release
 * list and a git fetch, usually 10 s) printed nothing for 4 min 27 s, then passed, its job's 5
 * minutes gone. A call that stalls never fails, so a retry with no limit on a try never starts.
 * curl, fetchWithRetry and scripts/registry-retry.sh had one; scripts/gh.sh and scripts/retry.sh,
 * which nearly every other call goes through, did not. So:
 * - both stop each try at a limit (one_try, the same lines in each);
 * - no caller turns that limit off;
 * - a workflow's step has a minute left after one try at its limit, or the second never gets to run
 *   (OpenBot candidate's plan, the same day: a git fetch in a step of 3 minutes);
 * - a git call to the network that goes around them, which its mark excuses, says its limit there.
 */
const GIT_ALONE = /^\s*["'](fetch|clone|ls-remote)["'],?\s*$/;
const GIT_INLINE =
  /\b(git|at)\(.*["'](fetch|clone|ls-remote)["']\s*,|["']git["'].*["'](fetch|clone|ls-remote)["']\s*,/;
const SAYS_LIMIT =
  /\blimit\b|time budget|on this runner|through scripts\/retry\.sh/;

/** The seconds one try of a command may take: scripts/retry.sh's and scripts/gh.sh's own. */
function trySeconds(line: string, env: Record<string, unknown>): number {
  const name = /gh\.sh\b/.test(line) ? "GH_TRY_SECONDS" : "RETRY_TRY_SECONDS";
  const own =
    new RegExp(`\\b${name}=(\\d+)`).exec(line)?.[1] ??
    /retry\.sh"? g?timeout (?:-\S+ )*(\d+)\b/.exec(line)?.[1] ??
    env[name];
  if (own !== undefined) return Number(own);
  if (
    /release (?!list|view|edit)\w+ |run download |\/(zip|logs)\b| docker .* ?pull | --unshallow/.test(
      line,
    )
  )
    return 600;
  if (name === "GH_TRY_SECONDS") return 60;
  if (/ --depth| git ls-remote | release list | helm /.test(line)) return 60;
  return / git (clone|submodule update) /.test(line) ? 600 : 120;
}

/** Steps too short for a try that stalls and a second one. */
function shortSteps(path: string, text: string): string[] {
  if (!/^\.github\/workflows\/.+\.ya?ml$/.test(path)) return [];
  type Timed = Step & { "timeout-minutes"?: unknown };
  const { jobs = {}, env = {} } = (Bun.YAML.parse(text) ?? {}) as {
    env?: Record<string, unknown>;
    jobs?: Record<
      string,
      {
        "timeout-minutes"?: unknown;
        env?: Record<string, unknown>;
        steps?: Timed[];
      }
    >;
  };
  return Object.entries(jobs).flatMap(([id, job]) =>
    (job.steps ?? []).flatMap((step) => {
      const minutes = Number(step["timeout-minutes"] ?? job["timeout-minutes"]);
      if (typeof step.run !== "string" || !minutes) return [];
      return (
        commands(step.run)
          .filter(({ text: line }) => !comment(line))
          .filter(({ text: line }) => /(^|[^-\w])(gh|retry)\.sh\b/.test(line))
          .map(({ text: line }) => ({
            line,
            takes: trySeconds(line, { ...env, ...job.env, ...step.env }),
          }))
          // Half a minute is left in a step of one, a whole minute in any longer.
          .filter(
            ({ takes }) => takes + Math.min(60, minutes * 30) > minutes * 60,
          )
          .map(
            ({ line, takes }) =>
              `${path} ${id}: a try may take ${takes} s of its step's ${minutes} minutes, which leaves no room for a second: ${line.trim().slice(0, 90)}`,
          )
      );
    }),
  );
}

export function unlimitedProblems(path: string, text: string): string[] {
  const found: string[] = shortSteps(path, text);
  for (const { text: line, at, before, lead } of commands(text)) {
    if (comment(line)) continue;
    const where = `${path}:${at}`;
    if (/\b(GH|RETRY|REGISTRY_RETRY)_TRY_SECONDS\b["'\s:=]*0\b/.test(line))
      found.push(`${where}: turns off the limit on each try`);
    if (!path.endsWith(".ts")) continue;
    const alone = GIT_ALONE.test(line) && splitGitFetch(line, lead);
    if (!alone && !GIT_INLINE.test(line)) continue;
    if (RETRIED.test(line) || (alone && /retry\.sh|\bRETRY\b/.test(lead)))
      continue;
    if (
      !SAYS_LIMIT.test(before) ||
      !(MARK.test(before) || RETRY_MARK.test(before))
    )
      found.push(
        `${where}: a git call to the network with no limit; run it through scripts/retry.sh, or give it a timeout and say so on the line before`,
      );
  }
  return found;
}

describe("a try that stalls", () => {
  const shared = (file: string) =>
    /# One try, stopped after[\s\S]*?# \(one try ends\)\n/.exec(
      readFileSync(join(ROOT, file), "utf8"),
    )?.[0];
  const inside = async (body: (dir: string) => void | Promise<void>) => {
    const dir = mkdtempSync(join(tmpdir(), "stall-"));
    try {
      await body(dir);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  };
  const alive = (pid: string) =>
    Bun.spawnSync(["kill", "-0", pid.trim()], { stderr: "ignore" }).exitCode ===
    0;
  /** Stalls on its first run as a dead connection does, with a child of its own; then answers. */
  const STALLS = `if [ ! -s "$w/runs" ]; then
  sleep 60 &
  echo $! > "$w/child"
  echo run >> "$w/runs"
  wait
fi
echo run >> "$w/runs"
echo '{"ok":true}'`;

  test("scripts/retry.sh and scripts/gh.sh stop it at the limit, with what it started, and try again", () =>
    inside((dir) => {
      fake(dir, "gh", STALLS);
      const env = {
        ...process.env,
        PATH: `${dir}:${process.env.PATH}`,
        RETRY_FIRST_DELAY: "0",
        GH_FIRST_DELAY: "0",
        // Timed on purpose: the limit under test. A slow machine only gets another try, which changes nothing.
        RETRY_TRY_SECONDS: "1",
        // Timed on purpose: the limit under test. A slow machine only gets another try, which changes nothing.
        GH_TRY_SECONDS: "1",
      };
      for (const command of [
        ["scripts/retry.sh", "gh", "release", "list"],
        ["scripts/gh.sh", "api", "repos/x/y"],
      ]) {
        rmSync(join(dir, "runs"), { force: true });
        const [script, ...args] = command as [string, ...string[]];
        const done = Bun.spawnSync(["bash", join(ROOT, script), ...args], {
          env,
          stdout: "pipe",
          stderr: "pipe",
        });
        expect(done.exitCode).toBe(0);
        expect(done.stdout.toString()).toBe('{"ok":true}\n');
        expect(done.stderr.toString()).toMatch(/no answer/);
        expect(readFileSync(join(dir, "runs"), "utf8")).toMatch(
          /^run\n(run\n)+$/,
        );
        expect(alive(readFileSync(join(dir, "child"), "utf8"))).toBe(false);
      }
    }));

  test("stopping the script stops its command, not only the script", () =>
    inside(async (dir) => {
      fake(dir, "gh", STALLS);
      const running = Bun.spawn(
        ["bash", join(ROOT, "scripts/retry.sh"), join(dir, "gh")],
        { stdout: "ignore", stderr: "ignore" },
      );
      const child = await waitUntil(
        () =>
          existsSync(join(dir, "child")) &&
          readFileSync(join(dir, "child"), "utf8").trim(),
        "the command to start its child",
      );
      running.kill("SIGTERM");
      expect(await running.exited).toBe(143);
      await waitUntil(() => !alive(child), "the child to be stopped too");
    }));

  test("a command something else killed fails at once: that is not a stall", () =>
    inside((dir) => {
      fake(dir, "gh", 'echo run >> "$w/runs"; kill -KILL $$');
      const done = Bun.spawnSync(
        ["bash", join(ROOT, "scripts/gh.sh"), "api", "repos/x/y"],
        {
          env: { ...process.env, PATH: `${dir}:${process.env.PATH}` },
          stderr: "pipe",
        },
      );
      expect(done.exitCode).toBe(137);
      expect(done.stderr.toString()).not.toContain("timed out");
      expect(readFileSync(join(dir, "runs"), "utf8")).toBe("run\n");
    }));

  test("a call reads its body from stdin on every try, the stalled one included", () =>
    inside((dir) => {
      fake(dir, "gh", `cat > "$w/body"\n${STALLS}`);
      const done = Bun.spawnSync(
        [
          "bash",
          join(ROOT, "scripts/gh.sh"),
          "api",
          "repos/x/y",
          "--input",
          "-",
        ],
        {
          env: {
            ...process.env,
            PATH: `${dir}:${process.env.PATH}`,
            GH_FIRST_DELAY: "0",
            // Timed on purpose: the limit under test. A slow machine only gets another try, which changes nothing.
            GH_TRY_SECONDS: "1",
          },
          stdin: Buffer.from("the body"),
          stdout: "pipe",
          stderr: "pipe",
        },
      );
      expect(done.exitCode).toBe(0);
      expect(readFileSync(join(dir, "body"), "utf8")).toBe("the body");
    }));

  test("the limit is a minute or two, ten for what moves a lot, and the command's own when it brings one", () =>
    inside((dir) => {
      fake(dir, "timeout", `echo "$2" >> "$w/limits"\nshift 2\nexec "$@"`);
      for (const name of ["gh", "git", "docker"]) fake(dir, name, "exit 0");
      const limit = (script: string, ...args: string[]) => {
        rmSync(join(dir, "limits"), { force: true });
        const done = Bun.spawnSync(["bash", join(ROOT, script), ...args], {
          env: { ...process.env, PATH: `${dir}:${process.env.PATH}` },
          stdout: "pipe",
          stderr: "pipe",
        });
        expect(done.exitCode).toBe(0);
        return readFileSync(join(dir, "limits"), "utf8")
          .trim()
          .split("\n")
          .slice(1);
      };
      const retry = "scripts/retry.sh";
      expect(limit(retry, "gh", "release", "list")).toEqual(["60s"]);
      expect(limit(retry, "git", "clone", "--depth", "1", "x")).toEqual([
        "60s",
      ]);
      expect(limit(retry, "git", "ls-remote", "x")).toEqual(["60s"]);
      expect(limit(retry, "git", "fetch", "origin", "x")).toEqual(["120s"]);
      expect(limit(retry, "git", "clone", "x")).toEqual(["600s"]);
      expect(limit(retry, "git", "fetch", "--unshallow", "origin")).toEqual([
        "600s",
      ]);
      expect(limit(retry, "gh", "release", "download", "v1")).toEqual(["600s"]);
      expect(
        limit(retry, "docker", "compose", "-p", "x", "pull", "db"),
      ).toEqual(["600s"]);
      expect(limit(retry, "timeout", "-k5s", "30s", "git", "fetch")).toEqual([
        "30s",
      ]);
      expect(limit("scripts/gh.sh", "api", "repos/x/y")).toEqual(["60s"]);
      expect(limit("scripts/gh.sh", "release", "view", "v1")).toEqual(["60s"]);
      expect(limit("scripts/gh.sh", "release", "upload", "v1", "file")).toEqual(
        ["600s"],
      );
      expect(
        limit("scripts/gh.sh", "api", "repos/x/y/actions/jobs/1/logs"),
      ).toEqual(["600s"]);
    }));

  test("every script stops its tries: the same lines in both, never turned off, and no git call around them without a limit", () => {
    expect(shared("scripts/retry.sh")).toBeTruthy();
    expect(shared("scripts/gh.sh")).toBe(shared("scripts/retry.sh") as string);
    const files = tracked().filter(
      (path) => SCANNED.test(path) && !NOT_SCANNED.test(path) && path !== SELF,
    );
    expect(files.length).toBeGreaterThan(50);
    expect(
      files.flatMap((path) =>
        unlimitedProblems(path, readFileSync(join(ROOT, path), "utf8")),
      ),
    ).toEqual([]);
  });

  test("the rule catches a git call with no limit, and a limit turned off", () => {
    const bad = (text: string, path = "scripts/x.ts") =>
      unlimitedProblems(path, text).length;
    expect(bad('  at(["fetch", "--quiet", "origin", sha]);')).toBe(1);
    expect(bad('  git(dir, "fetch", "--quiet", "origin", pin);')).toBe(1);
    expect(
      bad('  git([\n    // retried: up to five tries below\n    "fetch",\n'),
    ).toBe(1);
    expect(
      bad(
        '  git([\n    // retried: five tries, each with its limit\n    "fetch",\n',
      ),
    ).toBe(0);
    expect(
      bad(
        '  run([\n    "bash",\n    join(dir, "retry.sh"),\n    "git",\n    "fetch",\n',
      ),
    ).toBe(0);
    expect(
      bad(
        "RETRY_TRY_SECONDS=0 bash scripts/retry.sh git fetch origin",
        "scripts/x.sh",
      ),
    ).toBe(1);
    expect(bad("          GH_TRY_SECONDS: 0", ".github/workflows/x.yml")).toBe(
      1,
    );
    const step = (minutes: number, run: string) =>
      bad(
        `jobs:\n  plan:\n    timeout-minutes: 5\n    steps:\n      - timeout-minutes: ${minutes}\n        run: ${run}\n`,
        ".github/workflows/x.yml",
      );
    // The step of 28 Dec 2026, at the 2 minutes of any other command, and at its own.
    expect(step(2, "bash scripts/retry.sh git fetch -q origin main")).toBe(1);
    expect(
      step(3, "bash scripts/retry.sh git fetch -q --unshallow origin main"),
    ).toBe(1);
    expect(
      step(3, "bash scripts/retry.sh git fetch -q --depth=256 origin main"),
    ).toBe(0);
    expect(step(1, "bash scripts/gh.sh workflow run batch.yml")).toBe(1);
    expect(
      step(1, "GH_TRY_SECONDS=20 bash scripts/gh.sh workflow run batch.yml"),
    ).toBe(0);
  });
});
