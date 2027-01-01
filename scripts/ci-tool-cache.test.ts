/**
 * Every pinned tool CI downloads comes from the Actions cache, through .github/actions/cached-tool,
 * and is downloaded only when the cache has none.
 *
 * WHY (16 Dec 2026). Two runs failed in one hour on a download alone, with retries on: oasdiff from
 * GitHub Releases answered 504 and cancelled a pull request's checks, and in a run that shares these
 * rules k3d sat 120 s at 0 bytes and an end-to-end job died, turning a main branch red. Each run
 * downloaded the same pinned file again; retries only ride out a blip, not an hour of a slow host.
 * GitHub's advice is to cache what a run downloads
 * (https://docs.github.com/en/actions/reference/workflows-and-actions/dependency-caching), and the
 * tool managers that do this (mise-action, aqua) cache their downloads with actions/cache too.
 *
 * Held to, across .github/ (workflows, composite actions and their scripts):
 * - a download to a file (curl -o/-O, wget, Invoke-WebRequest -OutFile, download.sh's `download
 *   -o`) and any release asset address (`/releases/download/`) goes through cached-tool, or says
 *   why not on the line before: `# not cached: <why>` (a job that must build only from the tree);
 * - cached-tool itself installs from the cache with no request at all, downloads on a miss, and
 *   runs nothing whose SHA-256 is not the pinned one (tool.sh, run here against a local server).
 */
import { afterAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// Each test starts processes (scripts/test-timeouts.test.ts): a loaded runner's spawns take longer than bun's 5 s.
setDefaultTimeout(30_000);

const ROOT = join(import.meta.dir, "..");
const ACTION = ".github/actions/cached-tool/";
const TOOL_SH = join(ROOT, ACTION, "tool.sh");
const SCANNED = /^\.github\/.+\.(ya?ml|sh|ps1)$/;
const MARK = /#\s*not cached: \S/;
const LOCAL = /127\.0\.0\.1|localhost|\[::1\]|0\.0\.0\.0/;

const comment = (line: string) => /^\s*#/.test(line);

/** The file's lines, a line continued with a trailing backslash (or PowerShell's backtick) joined to the next. */
function commands(text: string) {
  const raw = text.split("\n");
  const out: { text: string; at: number; before: string }[] = [];
  for (let i = 0; i < raw.length; i++) {
    const at = i + 1;
    const before = i > 0 ? (raw[i - 1] as string) : "";
    let line = raw[i] as string;
    while (/[\\`]\s*$/.test(line) && i + 1 < raw.length)
      line = `${line.replace(/[\\`]\s*$/, " ")}${raw[++i]}`;
    out.push({ text: line, at, before });
  }
  return out;
}

/**
 * Actions that download their tool from outside on every run. oven-sh/setup-bun did, with no time
 * limit on a stalled download (18 Dec 2026: bun-linux-x64.zip sat at 0 bytes for about 5 minutes,
 * three runs in 30 minutes, until each job's limit cancelled it). Bun comes from
 * .github/actions/setup-bun, through cached-tool.
 */
const DOWNLOADING_ACTIONS: Record<string, string> = {
  "oven-sh/setup-bun": ".github/actions/setup-bun",
};
/** Bun's pin, whose release addresses cached-tool downloads on a miss. */
const BUN_PIN = ".github/actions/setup-bun/bun.sh";

/** The downloads in one file that do not come through cached-tool. */
export function uncached(path: string, text: string): string[] {
  if (path.startsWith(ACTION) || path === BUN_PIN) return [];
  const found: string[] = [];
  // The step being read uses cached-tool: its `url:` input is where the action downloads on a miss.
  let inCachedTool = false;
  for (const { text: line, at, before } of commands(text)) {
    if (/^\s*-\s/.test(line)) inCachedTool = false;
    if (/^\s*-?\s*uses:\s*\S*\.github\/actions\/cached-tool\s*$/.test(line))
      inCachedTool = true;
    if (inCachedTool && /^\s*url:\s/.test(line)) continue;
    if (comment(line) || MARK.test(before) || MARK.test(line)) continue;
    const where = `${path}:${at}`;
    const action = /^\s*-?\s*uses:\s*([\w.-]+\/[\w.-]+)@/.exec(line)?.[1];
    if (action && DOWNLOADING_ACTIONS[action]) {
      found.push(
        `${where}: ${action} downloads its tool on every run; use ${DOWNLOADING_ACTIONS[action]} (cached, SHA-256 checked)`,
      );
      continue;
    }
    const curlToFile = [...line.matchAll(/(^|[\s"'`(|;&$])curl\s[^|;]*/g)].some(
      ([command]) =>
        /\s(-[a-zA-Z]*[oO]|--output|--remote-name)(\s|=|$)/.test(command) &&
        !/(-o|--output)[\s=]+["']?\/dev\/null/.test(command) &&
        /https?:\/\/|\$/.test(command) &&
        !LOCAL.test(command),
    );
    const downloads =
      curlToFile ||
      /(^|[\s"'`(|;&])wget\s/.test(line) ||
      (/Invoke-WebRequest\b/i.test(line) && /-OutFile\b/i.test(line)) ||
      /(^|[\s;&|])download\s+-o\s/.test(line) ||
      /\/releases\/download\//.test(line);
    if (downloads)
      found.push(
        `${where}: a download CI makes on every run; install the pinned tool through ${ACTION} (cached, SHA-256 checked), or say why not on the line before: # not cached: <why>`,
      );
  }
  return found;
}

function tracked(): string[] {
  // ci-reads: .github/**
  const listed = Bun.spawnSync(["git", "-C", ROOT, "ls-files", ".github"], {
    stdout: "pipe",
  });
  return listed.stdout.toString().split("\n").filter(Boolean);
}

describe("CI's pinned tools", () => {
  test("every download in .github/ comes through cached-tool, or says why not", () => {
    const found = tracked()
      .filter((path) => SCANNED.test(path))
      .flatMap((path) =>
        uncached(path, readFileSync(join(ROOT, path), "utf8")),
      );
    expect(found).toEqual([]);
  });

  test("the rule catches the downloads that failed runs: k3d and oasdiff from GitHub Releases, and their kin", () => {
    const bad = [
      // The k3d download that sat at 0 bytes for 120 s (16 Dec 2026).
      `curl -fsSL --retry 5 --retry-all-errors --retry-connrefused --retry-max-time 120 --connect-timeout 20 --max-time 120 "https://github.com/k3d-io/k3d/releases/download/\${K3D_VERSION}/k3d-linux-amd64" -o "$RUNNER_TEMP/k3d"`,
      // oasdiff, answered 504 (16 Dec 2026).
      `curl -fsSL --retry 5 --retry-all-errors --retry-connrefused --retry-max-time 120 --connect-timeout 20 -o "$archive" "https://github.com/oasdiff/oasdiff/releases/download/v\${OASDIFF_VERSION}/oasdiff_\${OASDIFF_VERSION}_linux_amd64.tar.gz"`,
      `curl -fsSL --retry 5 --retry-all-errors --retry-connrefused --retry-max-time 120 --connect-timeout 20 -o "$RUNNER_TEMP/helm3.tar.gz" https://get.helm.sh/helm-v3.22.1-linux-amd64.tar.gz`,
      `curl -fsSLO https://example.com/tool.tar.gz`,
      `wget -q https://example.com/tool`,
      `Invoke-WebRequest 'https://github.com/vcsjones/AzureSignTool/releases/download/v7.0.1/AzureSignTool-x64.exe' -OutFile $tool -MaximumRetryCount 5`,
      `download -o "$archive" "https://ziglang.org/download/$ZIG_VERSION/zig.tar.xz"`,
      `curl -fsSL --retry 5 https://github.com/a/b/releases/download/v1/x.yaml | kubectl apply -f -`,
    ];
    for (const line of bad)
      expect(
        uncached(".github/workflows/x.yml", `run: |\n  ${line}\n`),
      ).toHaveLength(1);
    // setup-bun, which sat at 0 bytes on bun-linux-x64.zip for about 5 minutes (18 Dec 2026), in a
    // workflow and in a composite action, with or without its own cache.
    // (Built from its name, so scripts/bun-pins.test.ts doesn't read these as real steps.)
    const setupBun = ["oven-sh", "setup-bun"].join("/");
    for (const step of [
      `      - uses: ${setupBun}@0c5077e51419868618aeaa5fe8019c62421857d6 # v2.2.0\n        with:\n          no-cache: true\n`,
      `    - uses: ${setupBun}@0c5077e51419868618aeaa5fe8019c62421857d6 # v2.2.0\n`,
      `      - if: failure()\n        uses: ${setupBun}@v2\n`,
    ])
      expect(uncached(".github/actions/x/action.yml", step)).toHaveLength(1);
    expect(
      uncached(
        ".github/workflows/x.yml",
        '      - uses: $/.github/actions/setup-bun\n        with:\n          cache: "false"\n',
      ),
    ).toEqual([]);
  });

  test("the rule leaves alone what is not a download to keep, and what says why", () => {
    const fine = [
      `curl -fsS http://127.0.0.1:3001/ -o "$RUNNER_TEMP/page.html"`,
      `curl -fsS --retry 5 --retry-all-errors --retry-connrefused --retry-max-time 120 --connect-timeout 20 --max-time 15 -o /dev/null "$url"`,
      `curl --retry 5 --retry-all-errors --retry-connrefused --retry-max-time 120 --connect-timeout 20 --fail -H 'content-type: application/json' --data-binary @- "$WEBHOOK"`,
      `run: bash scripts/check-runner-tools.sh bash git curl jq`,
      `# curl -o x https://github.com/a/b/releases/download/v1/x`,
    ];
    for (const line of fine)
      expect(
        uncached(".github/workflows/x.yml", `run: |\n  ${line}\n`),
      ).toEqual([]);
    expect(
      uncached(
        ".github/workflows/x.yml",
        "run: |\n  # not cached: a release builds only from the tree\n  curl -fsSL -o t https://github.com/a/b/releases/download/v1/t\n",
      ),
    ).toEqual([]);
    // A cached-tool step's url, wherever `uses:` sits in the step.
    expect(
      uncached(
        ".github/workflows/x.yml",
        "      - name: Install k3d\n        uses: $/.github/actions/cached-tool\n        with:\n          name: k3d\n          url: https://github.com/k3d-io/k3d/releases/download/v5.9.0/k3d-linux-amd64\n",
      ),
    ).toEqual([]);
    expect(
      uncached(
        ".github/workflows/x.yml",
        "      - uses: $/.github/actions/cached-tool\n        with:\n          url: https://example.com/a.tar.gz\n      - run: curl -fsSL -o b https://github.com/a/b/releases/download/v1/b\n",
      ),
    ).toHaveLength(1);
    expect(
      uncached(`${ACTION}tool.sh`, `curl -fsSL -o "$file.part" "$URL"\n`),
    ).toEqual([]);
  });
});

// ---- tool.sh, run as the action runs it, against a server on this machine ----

const work = mkdtempSync(join(tmpdir(), "ci-tool-cache-"));
afterAll(() => rmSync(work, { recursive: true, force: true }));

const TOOL = "#!/bin/sh\necho pinned-tool-ran\n";
const archiveDir = join(work, "archive-src");
Bun.spawnSync(["mkdir", "-p", join(archiveDir, "pkg/bin")]);
writeFileSync(join(archiveDir, "pkg/bin/mytool"), TOOL, { mode: 0o755 });
Bun.spawnSync([
  "tar",
  "-czf",
  join(work, "mytool.tar.gz"),
  "-C",
  archiveDir,
  "pkg",
]);
const FILES: Record<string, Uint8Array<ArrayBuffer>> = {
  "mytool-linux-amd64": new TextEncoder().encode(TOOL),
  "mytool.tar.gz": new Uint8Array(readFileSync(join(work, "mytool.tar.gz"))),
};
const sha256 = (bytes: Uint8Array) =>
  new Bun.CryptoHasher("sha256").update(bytes).digest("hex");

// A zip laid out as Bun's release zips are: bun-linux-x64/bun.
const bunDir = join(work, "bun-src");
Bun.spawnSync(["mkdir", "-p", join(bunDir, "bun-linux-x64")]);
writeFileSync(join(bunDir, "bun-linux-x64/bun"), TOOL, { mode: 0o755 });
Bun.spawnSync(
  ["zip", "-q", "-r", join(work, "bun-linux-x64.zip"), "bun-linux-x64"],
  { cwd: bunDir },
);
FILES["bun-linux-x64.zip"] = new Uint8Array(
  readFileSync(join(work, "bun-linux-x64.zip")),
);

let requests = 0;
/** Names under /stall-once/ whose first request already stalled. */
const stalled = new Set<string>();
const server = Bun.serve({
  hostname: "127.0.0.1",
  port: 0,
  // A stalled answer is held open far longer than the test waits for it.
  idleTimeout: 0,
  fetch(request) {
    requests++;
    let name = new URL(request.url).pathname.slice(1);
    // The first request answers 200 and a few bytes, then nothing more: the download sits at a
    // byte count that never moves, as bun-linux-x64.zip did on 18 Dec 2026.
    if (name.startsWith("stall-once/")) {
      name = name.slice("stall-once/".length);
      if (!stalled.has(name)) {
        stalled.add(name);
        return new Response(
          new ReadableStream({
            start(controller) {
              controller.enqueue(new TextEncoder().encode("PK"));
            },
          }),
        );
      }
    }
    const body = FILES[name];
    return body ? new Response(body) : new Response("no", { status: 404 });
  },
});
afterAll(() => server.stop(true));
const url = (name: string) => `http://127.0.0.1:${server.port}/${name}`;

/** Runs tool.sh install as the action does. Not spawnSync: the server answers on this process's event loop. */
async function install(env: Record<string, string>, run: string) {
  const temp = join(work, run, "temp");
  Bun.spawnSync(["mkdir", "-p", temp]);
  const output = join(work, run, "output");
  const path = join(work, run, "path");
  writeFileSync(output, "");
  writeFileSync(path, "");
  const child = Bun.spawn(["bash", TOOL_SH, "install"], {
    env: {
      PATH: process.env.PATH ?? "",
      HOME: work,
      CACHE_ROOT: join(work, "cache"),
      RUNNER_TEMP: temp,
      GITHUB_OUTPUT: output,
      GITHUB_PATH: path,
      EXTRACT: "",
      ...env,
    },
    stdout: "pipe",
    stderr: "pipe",
  });
  const [code, stdout, stderr] = await Promise.all([
    child.exited,
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
  ]);
  const outputs = Object.fromEntries(
    readFileSync(output, "utf8")
      .split("\n")
      .filter(Boolean)
      .map((line) => line.split(/=(.*)/s).slice(0, 2) as [string, string]),
  );
  return {
    code,
    log: `${stdout}${stderr}`,
    outputs,
    onPath: readFileSync(path, "utf8").trim(),
  };
}

const runs = (tool: string) =>
  Bun.spawnSync([tool], { stdout: "pipe" }).stdout.toString().trim();

describe("cached-tool's tool.sh", () => {
  const bare = {
    NAME: "mytool",
    VERSION: "1.2.3",
    URL: url("mytool-linux-amd64"),
    SHA256: sha256(FILES["mytool-linux-amd64"] as Uint8Array),
  };

  test("a miss downloads, checks and installs the tool; the next run takes it from the cache and asks the network nothing", async () => {
    requests = 0;
    const first = await install(bare, "miss");
    expect(first.code, first.log).toBe(0);
    expect(first.outputs.downloaded).toBe("true");
    expect(requests).toBe(1);
    const tool = first.outputs.path as string;
    expect(tool.endsWith("/mytool")).toBe(true);
    expect(runs(tool)).toBe("pinned-tool-ran");
    expect(first.onPath).toBe(first.outputs.dir);

    const second = await install(bare, "hit");
    expect(second.code, second.log).toBe(0);
    expect(second.outputs.downloaded).toBe("false");
    expect(requests).toBe(1);
    expect(runs(second.outputs.path as string)).toBe("pinned-tool-ran");
  });

  test("an archive is opened and the named file installed from it", async () => {
    const got = await install(
      {
        NAME: "mytool",
        VERSION: "2.0.0",
        URL: url("mytool.tar.gz"),
        SHA256: sha256(FILES["mytool.tar.gz"] as Uint8Array),
        EXTRACT: "pkg/bin/mytool",
      },
      "archive",
    );
    expect(got.code, got.log).toBe(0);
    expect(got.outputs.path?.endsWith("/pkg/bin/mytool")).toBe(true);
    expect(got.onPath.endsWith("/pkg/bin")).toBe(true);
    expect(runs(got.outputs.path as string)).toBe("pinned-tool-ran");
  });

  test("a toolchain is opened whole, and only its bin folder goes on the PATH (Go's go/bin)", async () => {
    const got = await install(
      {
        NAME: "mytool",
        VERSION: "2.1.0",
        URL: url("mytool.tar.gz"),
        SHA256: sha256(FILES["mytool.tar.gz"] as Uint8Array),
        EXTRACT: "pkg",
        BIN: "bin",
      },
      "toolchain",
    );
    expect(got.code, got.log).toBe(0);
    expect(got.outputs.path?.endsWith("/pkg")).toBe(true);
    expect(got.outputs.dir?.endsWith("/pkg/bin")).toBe(true);
    expect(got.onPath).toBe(got.outputs.dir);
    expect(runs(join(got.onPath, "mytool"))).toBe("pinned-tool-ran");
    const missing = await install(
      {
        NAME: "mytool",
        VERSION: "2.2.0",
        URL: url("mytool.tar.gz"),
        SHA256: sha256(FILES["mytool.tar.gz"] as Uint8Array),
        EXTRACT: "pkg",
        BIN: "nope",
      },
      "toolchain-missing-bin",
    );
    expect(missing.code).not.toBe(0);
    expect(missing.onPath).toBe("");
  });

  test("a second version beside the PATH's own is installed and left off the PATH", async () => {
    const got = await install(
      { ...bare, VERSION: "1.0.0", ON_PATH: "false" },
      "off-path",
    );
    expect(got.code, got.log).toBe(0);
    expect(got.onPath).toBe("");
    expect(runs(got.outputs.path as string)).toBe("pinned-tool-ran");
  });

  test("a download that is not the pinned file fails, and nothing is kept for the cache", async () => {
    const wrong = { ...bare, VERSION: "9.9.9", SHA256: "0".repeat(64) };
    const got = await install(wrong, "wrong");
    expect(got.code).not.toBe(0);
    expect(got.outputs.path).toBeUndefined();
    const kept = join(
      work,
      "cache",
      `mytool-9.9.9-${"0".repeat(12)}`,
      "mytool-linux-amd64",
    );
    expect(existsSync(kept)).toBe(false);
  });

  test("a cached copy that does not match its SHA-256 is never run: it is downloaded again", async () => {
    const pinned = { ...bare, VERSION: "3.0.0" };
    expect((await install(pinned, "seed")).code).toBe(0);
    const cached = join(
      work,
      "cache",
      `mytool-3.0.0-${pinned.SHA256.slice(0, 12)}`,
      "mytool-linux-amd64",
    );
    writeFileSync(cached, "#!/bin/sh\necho tampered\n");
    requests = 0;
    const got = await install(pinned, "tampered");
    expect(got.code, got.log).toBe(0);
    expect(got.outputs.downloaded).toBe("true");
    expect(requests).toBe(1);
    expect(runs(got.outputs.path as string)).toBe("pinned-tool-ran");
    expect(statSync(cached).size).toBe(TOOL.length);
  });

  test("a download that stalls is given up and tried again, in seconds, not left to the job's limit", async () => {
    // STALL_SECONDS stands in for the 30 s a job waits on a download with no byte arriving.
    requests = 0;
    const got = await install(
      {
        ...bare,
        VERSION: "4.0.0",
        URL: url("stall-once/mytool-linux-amd64"),
        STALL_SECONDS: "2",
      },
      "stall",
    );
    expect(got.code, got.log).toBe(0);
    // A download left stalled would hang here until the test's own limit failed it.
    expect(requests).toBe(2);
    expect(runs(got.outputs.path as string)).toBe("pinned-tool-ran");
  });
});

// ---- .github/actions/setup-bun: Bun, through cached-tool ----

const BUN_SH = join(ROOT, ".github/actions/setup-bun/bun.sh");
const PACKAGE_BUN = /^bun@(\d+\.\d+\.\d+)$/.exec(
  JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8")).packageManager,
)?.[1];

/** bun.sh's pin for a runner, as the action's first step reads it. */
function pin(os: string, arch: string) {
  const ran = Bun.spawnSync(["bash", BUN_SH, "pin"], {
    env: { PATH: process.env.PATH ?? "", RUNNER_OS: os, RUNNER_ARCH: arch },
    stdout: "pipe",
    stderr: "pipe",
  });
  return {
    code: ran.exitCode,
    said: Object.fromEntries(
      ran.stdout
        .toString()
        .split("\n")
        .filter(Boolean)
        .map((line) => line.split(/=(.*)/s).slice(0, 2) as [string, string]),
    ),
  };
}

describe("setup-bun", () => {
  test("every runner CI uses gets package.json's Bun, from Bun's release, with its SHA-256", () => {
    const runners: [string, string, string][] = [
      ["Linux", "X64", "bun-linux-x64/bun"],
      ["Linux", "ARM64", "bun-linux-aarch64/bun"],
      ["macOS", "ARM64", "bun-darwin-aarch64/bun"],
      ["macOS", "X64", "bun-darwin-x64/bun"],
      ["Windows", "X64", "bun-windows-x64/bun.exe"],
      ["Windows", "ARM64", "bun-windows-aarch64/bun.exe"],
    ];
    const sums = new Set<string>();
    for (const [os, arch, extract] of runners) {
      const { code, said } = pin(os, arch);
      expect({ os, arch, code }).toEqual({ os, arch, code: 0 });
      const asset = extract.split("/")[0];
      expect(said).toEqual({
        version: PACKAGE_BUN as string,
        url: `https://github.com/oven-sh/bun/releases/download/bun-v${PACKAGE_BUN}/${asset}.zip`,
        sha256: expect.stringMatching(/^[0-9a-f]{64}$/),
        extract,
      });
      sums.add(said.sha256 as string);
    }
    expect(sums.size).toBe(runners.length);
    expect(pin("FreeBSD", "X64").code).not.toBe(0);
  });

  test("the action hands bun.sh's pin to cached-tool, and never caches on Windows", () => {
    const action = Bun.YAML.parse(
      readFileSync(join(ROOT, ".github/actions/setup-bun/action.yml"), "utf8"),
    ) as {
      runs: {
        steps: { id?: string; uses?: string; with?: Record<string, string> }[];
      };
    };
    const install = action.runs.steps.find(
      (step) => step.uses === "$/.github/actions/cached-tool",
    );
    // The workflow's own expressions, unexpanded.
    const expr = (inner: string) => `\${{ ${inner} }}`;
    expect(install?.with).toEqual({
      name: "bun",
      version: expr("steps.pin.outputs.version"),
      url: expr("steps.pin.outputs.url"),
      sha256: expr("steps.pin.outputs.sha256"),
      extract: expr("steps.pin.outputs.extract"),
      cache: expr("inputs.cache == 'true' && runner.os != 'Windows'"),
    });
  });

  test("Bun's zip, opened as the action opens it: bun on the PATH, bunx beside it, and the cache hit asks nothing", async () => {
    const zip = {
      NAME: "bun",
      VERSION: "0.0.1",
      URL: url("bun-linux-x64.zip"),
      SHA256: sha256(FILES["bun-linux-x64.zip"] as Uint8Array),
      EXTRACT: "bun-linux-x64/bun",
    };
    requests = 0;
    const first = await install(zip, "bun-miss");
    expect(first.code, first.log).toBe(0);
    expect(first.outputs.downloaded).toBe("true");
    expect(first.outputs.path?.endsWith("/bun-linux-x64/bun")).toBe(true);
    const second = await install(zip, "bun-hit");
    expect(second.code, second.log).toBe(0);
    expect(second.outputs.downloaded).toBe("false");
    expect(requests).toBe(1);
    // bunx, as the action's last step puts it beside bun.
    const dir = second.outputs.dir as string;
    const bunx = Bun.spawnSync(["bash", BUN_SH, "link", dir], {
      env: {
        PATH: process.env.PATH ?? "",
        RUNNER_OS: "Linux",
        RUNNER_ARCH: "X64",
      },
      stdout: "pipe",
      stderr: "pipe",
    });
    // The stand-in "bun" prints the same line whatever it is asked.
    expect(bunx.exitCode, bunx.stderr.toString()).toBe(0);
    expect(runs(join(dir, "bunx"))).toBe("pinned-tool-ran");
  });
});
