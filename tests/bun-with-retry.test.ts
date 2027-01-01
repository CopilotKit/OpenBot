/**
 * A package that arrives broken is fetched again, in every `bun install` CI runs
 * (.github/actions/setup-bun/bun-with-retry.sh, which setup-bun puts on the PATH).
 *
 * FOUND ON CI, 1 Jan 2027: one tarball arrived cut short and the run was red before a test ran:
 * "Fail extracting tarball for "@mastra/core": Truncated tar archive detected while reading data (at
 * byte 9378894 of unknown)". Here the real Bun installs, as a step does, from a registry on this
 * machine that serves one package broken a given number of times and then whole.
 */
import {
  afterAll,
  beforeAll,
  describe,
  expect,
  setDefaultTimeout,
  test,
} from "bun:test";
import { createHash, randomBytes } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// Starts processes, and waits up to 6 s between an install's three tries.
setDefaultTimeout(60_000);

const BUN_SH = join(import.meta.dir, "..", ".github/actions/setup-bun/bun.sh");

const work = mkdtempSync(join(tmpdir(), "bun-with-retry-"));
afterAll(() => rmSync(work, { recursive: true, force: true }));

const source = join(work, "source/package");
mkdirSync(source, { recursive: true });
writeFileSync(
  join(source, "package.json"),
  JSON.stringify({ name: "parcel", version: "1.0.0" }),
);
writeFileSync(join(source, "data.bin"), randomBytes(300_000));
Bun.spawnSync(["tar", "-czf", join(work, "parcel.tgz"), "package"], {
  cwd: join(work, "source"),
});
const whole = new Uint8Array(readFileSync(join(work, "parcel.tgz")));
const half = whole.slice(0, whole.length >> 1);
const garbled = whole.slice().fill(0, half.length, half.length + 5000);

/** The ways a download ends normally with the wrong bytes, which Bun does not ask for again. */
const BROKEN: Record<string, () => Response> = {
  // No length given, as on 1 Jan: "at byte 9378894 of unknown".
  "cut short, with no length given": () =>
    new Response(
      new ReadableStream({
        start(controller) {
          controller.enqueue(half);
          controller.close();
        },
      }),
    ),
  "cut short, with the short length": () => new Response(half),
  garbled: () => new Response(garbled),
};

/** A registry of its own for one test, with the package `times` times broken and then whole. */
function registry(how: () => Response, times: number) {
  const asked = { tarball: 0 };
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(request) {
      const { pathname, origin } = new URL(request.url);
      if (pathname === "/parcel/-/parcel-1.0.0.tgz")
        return ++asked.tarball <= times ? how() : new Response(whole);
      if (pathname !== "/parcel")
        return Response.json({ error: "Not found" }, { status: 404 });
      return Response.json({
        name: "parcel",
        "dist-tags": { latest: "1.0.0" },
        versions: {
          "1.0.0": {
            name: "parcel",
            version: "1.0.0",
            dist: {
              tarball: `${origin}/parcel/-/parcel-1.0.0.tgz`,
              integrity: `sha512-${createHash("sha512").update(whole).digest("base64")}`,
            },
          },
        },
      });
    },
  });
  return { url: `http://127.0.0.1:${server.port}/`, asked, server };
}

/** The PATH a step has after setup-bun: cached-tool's folder, then what `bun.sh link` adds. */
let path = "";
beforeAll(() => {
  const bin = join(work, "bin");
  const added = join(work, "github-path");
  mkdirSync(bin);
  symlinkSync(process.execPath, join(bin, "bun"));
  writeFileSync(added, "");
  const linked = Bun.spawnSync(["bash", BUN_SH, "link", bin], {
    env: {
      PATH: process.env.PATH ?? "",
      RUNNER_OS: "Linux",
      RUNNER_ARCH: "X64",
      GITHUB_PATH: added,
    },
  });
  expect(linked.exitCode, linked.stderr.toString()).toBe(0);
  // The line added last comes first, as the runner does it.
  path = [
    ...readFileSync(added, "utf8").split("\n").filter(Boolean).reverse(),
    bin,
    process.env.PATH,
  ].join(":");
});

let projects = 0;
/** Runs `command` as a step does, in a project that depends on `dependencies`, with its own cache. */
async function step(
  command: string,
  url: string,
  dependencies: Record<string, string>,
  lock?: string,
) {
  const cwd = join(work, `project-${++projects}`);
  mkdirSync(cwd);
  writeFileSync(
    join(cwd, "package.json"),
    JSON.stringify({ name: "project", dependencies }),
  );
  if (lock) writeFileSync(join(cwd, "bun.lock"), lock);
  const child = Bun.spawn(["bash", "-eo", "pipefail", "-c", command], {
    cwd,
    env: {
      PATH: path,
      HOME: cwd,
      BUN_CONFIG_REGISTRY: url,
      BUN_INSTALL_CACHE_DIR: join(cwd, "cache"),
      BUN_CONFIG_HTTP_RETRY_COUNT: "10",
    },
    stdin: "ignore",
    stdout: "pipe",
    stderr: "pipe",
  });
  const [stdout, stderr, code] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  return {
    code,
    stdout,
    said: stdout + stderr,
    installed: existsSync(join(cwd, "node_modules/parcel/data.bin")),
  };
}

const AGAIN = "Installing again";

describe("a bun install in a CI step", () => {
  for (const [name, how] of Object.entries(BROKEN))
    test(`a package ${name}, once, is fetched again and the step passes`, async () => {
      const { url, asked, server } = registry(how, 1);
      const got = await step("bun install", url, { parcel: "1.0.0" });
      await server.stop(true);
      expect(got.code, got.said).toBe(0);
      expect(got.installed).toBe(true);
      expect(asked.tarball).toBe(2);
      // The run says it happened.
      expect(got.said).toContain("::warning title=bun install::");
    });

  test("a package broken every time fails after three tries, with Bun's own message", async () => {
    const { url, asked, server } = registry(BROKEN.garbled!, Infinity);
    const got = await step("bun install", url, { parcel: "1.0.0" });
    await server.stop(true);
    expect(got.code).toBe(1);
    expect(got.said).toMatch(/error: .*extracting tarball/);
    expect(asked.tarball).toBe(3);
  });

  test("a package that does not exist, and a lockfile out of date, fail at once", async () => {
    const { url, server } = registry(BROKEN.garbled!, 0);
    const missing = await step("bun install", url, { nowhere: "1.0.0" });
    expect(missing.code).toBe(1);
    expect(missing.said).toContain("404");
    expect(missing.said).not.toContain(AGAIN);

    const stale = await step(
      "bun install --frozen-lockfile",
      url,
      { parcel: "1.0.0" },
      '{"lockfileVersion": 1, "workspaces": {"": {"name": "project"}}, "packages": {}}',
    );
    await server.stop(true);
    expect(stale.code).toBe(1);
    expect(stale.said).toContain(
      "lockfile had changes, but lockfile is frozen",
    );
    expect(stale.said).not.toContain(AGAIN);
  });

  test("an install that works runs once, and every other command is the real bun", async () => {
    const { url, asked, server } = registry(BROKEN.garbled!, 0);
    const got = await step("bun install", url, { parcel: "1.0.0" });
    expect(got.code, got.said).toBe(0);
    expect(got.installed).toBe(true);
    expect(asked.tarball).toBe(1);
    expect(got.said).not.toContain(AGAIN);

    // What a container is handed as its bun: the executable, not the script on the PATH.
    const real = await step("bun -p process.execPath", url, {});
    expect(realpathSync(real.stdout.trim())).toBe(
      realpathSync(process.execPath),
    );
    expect((await step("bun -e 'process.exit(7)'", url, {})).code).toBe(7);
    await server.stop(true);
  });
});

// PowerShell takes a file named exactly `bun` before bun.exe, can't run a shell script, and the step
// passes with nothing run.
test("on Windows, no folder setup-bun puts on the PATH holds a bun that is not bun.exe", () => {
  const bin = join(work, "windows");
  const added = join(work, "windows-github-path");
  mkdirSync(bin);
  symlinkSync(process.execPath, join(bin, "bun.exe"));
  writeFileSync(added, "");
  const linked = Bun.spawnSync(["bash", BUN_SH, "link", bin], {
    env: {
      PATH: process.env.PATH ?? "",
      RUNNER_OS: "Windows",
      RUNNER_ARCH: "X64",
      GITHUB_PATH: added,
    },
  });
  expect(linked.exitCode, linked.stderr.toString()).toBe(0);
  const folders = [
    bin,
    ...readFileSync(added, "utf8").split("\n").filter(Boolean),
  ];
  expect(folders.filter((folder) => existsSync(join(folder, "bun")))).toEqual(
    [],
  );
});
