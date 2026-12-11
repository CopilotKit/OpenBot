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
import { afterAll, describe, expect, test, setDefaultTimeout } from "bun:test";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fetchWithRetry } from "./fetch-retry";
import { fetchRefs, fileAt, gitIn } from "./git-file";

// It starts real processes (scripts/test-timeouts.ts): 5x its slowest test (200 ms on a laptop), at least 15 s, not bun's default 5 s.
setDefaultTimeout(15_000);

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

function tracked(): string[] {
  const listed = Bun.spawnSync(["git", "-C", ROOT, "ls-files"], {
    stdout: "pipe",
  });
  return listed.stdout.toString().split("\n").filter(Boolean);
}

type Line = { text: string; at: number; before: string };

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
    out.push({ text: line, at, before });
  }
  return out;
}

const comment = (line: string) => /^\s*(#|\/\/|\*|\/\*)/.test(line);

export function problems(path: string, text: string): string[] {
  const found: string[] = [];
  const isTs = path.endsWith(".ts");
  for (const { text: line, at, before } of commands(text)) {
    if (comment(line)) continue;
    const where = `${path}:${at}`;
    const marked = MARK.test(before) || MARK.test(line);
    if (OWN_RAW.test(line))
      found.push(
        `${where}: reads this repository over raw.githubusercontent.com; read it from git (scripts/git-file.ts)`,
      );
    if (marked) continue;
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
  return found;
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
  const shallow = join(dir, "shallow");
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
    // A port nothing listens on refuses every connection: five tries, then the error.
    const closed = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch: () => new Response(),
    });
    const port = closed.port;
    closed.stop(true);
    let tries = 0;
    await expect(
      fetchWithRetry(
        `http://127.0.0.1:${port}/`,
        {},
        {
          wait: noWait,
          fetcher: (input, init) => {
            tries++;
            return fetch(input, init);
          },
        },
      ),
    ).rejects.toThrow(/5 times in a row/);
    expect(tries).toBe(5);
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
});
