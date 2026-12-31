import { createHash } from "node:crypto";
import {
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  rmdirSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { browserJobOf } from "../browser-files";
import { parseBunOutput } from "../flaky-tests";

const root = resolve(import.meta.dir, "../..");
const systemEnv = { PATH: "/usr/bin:/bin", LC_ALL: "C" };
export const guestBunOptions = "--no-env-file";

export function browserLockPath(
  env: Record<string, string | undefined> = process.env,
) {
  const override = env.LOCAL_BROWSER_LOCK;
  if (override !== undefined) {
    if (!isAbsolute(override))
      throw new Error("LOCAL_BROWSER_LOCK must be an absolute path.");
    return override;
  }
  const uid = process.getuid?.();
  if (uid === undefined)
    throw new Error("The browser runner requires macOS or Linux.");
  return `/tmp/openbot-browser-${uid}/run.lock`;
}

export function acquireBrowserLock(lock: string) {
  mkdirSync(dirname(lock), { recursive: true, mode: 0o700 });
  try {
    mkdirSync(lock, { mode: 0o700 });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    throw new Error(
      `Browser slot is busy at ${lock}. Wait for its owner to finish.`,
    );
  }
  return () => rmdirSync(lock);
}

export function selectBrowserTest(file: string, engine: string, title: string) {
  const read = (path: string) => readFileSync(join(root, path), "utf8");
  if (
    !/^(app\/tests|desktop\/(src|tests|workbench)|extension\/tests)\/[\w./-]+\.test\.tsx?$/.test(
      file,
    ) ||
    file.split("/").some((part) => !part || part === "." || part === "..") ||
    !existsSync(join(root, file))
  ) {
    throw new Error(
      "Select one browser test file by repository-relative path.",
    );
  }
  if (file.startsWith("desktop/workbench/")) {
    throw new Error(
      "Desktop Workbench requires an offline app frame that renders /connections with a visible heading or button. The Linux guest has no verified fixture for that route.",
    );
  }
  const job = browserJobOf(file, read);
  if (!job) throw new Error("This file has no offline guest route.");
  if (file === "app/tests/renderer-crash.test.ts") {
    throw new Error("The renderer crash fixture requires its CI retry policy.");
  }
  if (
    !["chromium", "webkit"].includes(engine) ||
    (engine === "webkit" &&
      !["app-browser-webkit", "app-browser-desktop"].includes(job))
  )
    throw new Error(`Engine ${engine} is unsupported for ${file}.`);
  if (!title.trim() || /[\r\n]/.test(title))
    throw new Error("Give one full test title, including describe names.");
  return {
    file,
    engine,
    title,
    cwd: job === "app-browser-desktop" ? "desktop" : ".",
  };
}

export function requireSelectedPass(
  output: string,
  selection: ReturnType<typeof selectBrowserTest>,
) {
  const { tests, counts } = parseBunOutput(
    output,
    selection.cwd === "." ? "" : selection.cwd,
  );
  const passed = tests.filter((test) => test.status === "pass");
  if (
    counts.pass !== 1 ||
    counts.fail !== 0 ||
    counts.error ||
    tests.some((test) => test.status === "fail" || test.attempt !== 1) ||
    passed.length !== 1 ||
    passed[0]?.file !== selection.file ||
    passed[0].name !== selection.title
  ) {
    throw new Error(
      `Expected exactly one first-attempt pass of ${selection.file} > ${selection.title}.`,
    );
  }
}

function capture(
  command: string[],
  cwd = root,
  env: Record<string, string> = systemEnv,
  output?: string,
) {
  const result = Bun.spawnSync(command, {
    cwd,
    env,
    timeout: 15_000,
    stdout: output ? Bun.file(output) : "pipe",
    stderr: "pipe",
  });
  if (!result.success)
    throw new Error(`${command[0]} failed: ${result.stderr.toString().trim()}`);
  return result.stdout?.toString() ?? "";
}

function copySource(context: string, files: string[]) {
  const manifests = new Set([
    "package.json",
    "bun.lock",
    "app/package.json",
    "shared/package.json",
    "tokens/package.json",
    "management-agent/package.json",
    "extension/package.json",
    "desktop/package.json",
    "desktop/bun.lock",
  ]);
  // These two modules are required by the preloads even before they are staged in Git.
  const staged = new Set([
    ...files,
    "scripts/local-browser/policy.ts",
    "tests/support/browser-guest-preload.ts",
  ]);
  for (const file of staged) {
    // The source snapshot uses the working copies of tracked files only. Keep even
    // tracked environment files and local credential locations out of the build.
    if (
      /(?:^|\/)(?:\.(?:env[^/]*|npmrc|netrc|docker|ssh|copilotkit|git)|node_modules)(?:\/|$)/i.test(
        file,
      ) ||
      /\.(?:pem|p12|pfx|key)$/i.test(file)
    )
      continue;
    const source = join(root, file);
    if (!existsSync(source)) continue;
    if (
      realpathSync(source) !== source ||
      !lstatSync(source).isFile() ||
      Bun.file(source).size > 64 * 1024 * 1024
    ) {
      throw new Error(`Cannot stage ${file} as a regular source file.`);
    }
    const target = join(context, manifests.has(file) ? "deps" : "source", file);
    mkdirSync(dirname(target), { recursive: true });
    copyFileSync(source, target);
  }
}

async function run(selection: ReturnType<typeof selectBrowserTest>) {
  const files = capture(["git", "ls-files", "--cached", "-z"])
    .split("\0")
    .filter(Boolean);
  if (!files.includes(selection.file))
    throw new Error("Select a Git-tracked browser test.");
  const lock = browserLockPath();
  const releaseLock = acquireBrowserLock(lock);
  let temporary: string | undefined;
  let cleanup: (() => void) | undefined;
  let failure: { error: unknown } | undefined;
  const stop = new AbortController();
  const interrupt = () => stop.abort();
  process.on("SIGTERM", interrupt);
  process.on("SIGINT", interrupt);
  try {
    temporary = mkdtempSync("/tmp/openbot-browser-");
    const config = join(temporary, "docker-config");
    const bin = join(temporary, "bin");
    mkdirSync(bin);
    mkdirSync(join(config, "cli-plugins"), { recursive: true });
    const desktop = "/Applications/Docker.app/Contents/Resources";
    const docker =
      process.platform === "darwin"
        ? join(desktop, "bin/docker")
        : "/usr/bin/docker";
    const buildx = (
      process.platform === "darwin"
        ? [join(desktop, "cli-plugins/docker-buildx")]
        : [
            "/usr/libexec/docker/cli-plugins/docker-buildx",
            "/usr/lib/docker/cli-plugins/docker-buildx",
          ]
    ).find(existsSync);
    if (!buildx || !existsSync(docker))
      throw new Error("Local Docker and its bundled Buildx are required.");
    symlinkSync(buildx, join(config, "cli-plugins/docker-buildx"));
    symlinkSync(docker, join(bin, "docker"));
    writeFileSync(
      join(config, "config.json"),
      JSON.stringify({
        auths: { "mcr.microsoft.com": {}, "https://index.docker.io/v1/": {} },
      }),
      { mode: 0o600 },
    );

    const executable = join(bin, "docker");
    const env = {
      LC_ALL: "C",
      HOME: temporary,
      DOCKER_CONFIG: config,
      DOCKER_HOST: "unix:///var/run/docker.sock",
      PATH: bin,
    };
    const captureDocker = (...args: string[]) =>
      capture([executable, ...args], root, env).trim();
    const owner = `openbot.local-browser=${crypto.randomUUID()}`;
    const ids = () =>
      captureDocker("ps", "-aq", "--filter", `label=${owner}`)
        .split("\n")
        .filter(Boolean);
    const imageTag = `openbot-local-browser:${owner.split("=")[1]}`;
    const cidfile = join(temporary, "cid");
    cleanup = () => {
      const owned = new Set(ids());
      if (existsSync(cidfile)) owned.add(readFileSync(cidfile, "utf8").trim());
      for (const id of owned) {
        if (!/^[0-9a-f]{12,64}$/.test(id))
          throw new Error("Unexpected container ID.");
        captureDocker("rm", "-f", id);
      }
      if (ids().length) throw new Error("Owned browser guest cleanup failed.");
      const ownedImages = () =>
        captureDocker("image", "ls", "-q", "--filter", `label=${owner}`);
      if (ownedImages()) captureDocker("image", "rm", imageTag);
      if (ownedImages()) throw new Error("Owned browser image cleanup failed.");
      console.log("Verified owned browser guest and image cleanup.");
    };

    const dockerCommand = async (
      args: string[],
      seconds: number,
      test = false,
    ) => {
      stop.signal.throwIfAborted();
      const child = Bun.spawn([executable, ...args], {
        env,
        stdio: ["ignore", "inherit", test ? "pipe" : "inherit"],
        signal: AbortSignal.any([
          stop.signal,
          AbortSignal.timeout(seconds * 1000),
        ]),
        killSignal: "SIGKILL",
      });
      const output = test ? await new Response(child.stderr).text() : "";
      if (output) process.stderr.write(output);
      if (await child.exited)
        throw new Error(`Docker ${args[0]} failed or timed out.`);
      return output;
    };

    const [os, arch] = captureDocker(
      "version",
      "--format",
      "{{.Server.Os}}/{{.Server.Arch}}",
    ).split("/");
    if (os !== "linux" || (arch !== "arm64" && arch !== "amd64"))
      throw new Error("The local Docker daemon must run ARM64 or AMD64 Linux.");
    const context = join(temporary, "context");
    copySource(context, files);
    const pin = Object.fromEntries(
      capture(["bash", ".github/actions/setup-bun/bun.sh", "pin"], root, {
        ...systemEnv,
        RUNNER_OS: "Linux",
        RUNNER_ARCH: arch === "arm64" ? "ARM64" : "X64",
      })
        .trim()
        .split("\n")
        .map((line) => line.split("=", 2)),
    );
    if (!pin.url || !pin.extract || !pin.sha256)
      throw new Error("The repository Bun pin is incomplete.");
    const zip = join(temporary, "bun.zip");
    capture(
      [
        "curl",
        "-q",
        "--fail",
        "--silent",
        "--show-error",
        "--location",
        "--max-time",
        "12",
        "--output",
        zip,
        pin.url,
      ],
      temporary,
    );
    if (
      createHash("sha256").update(readFileSync(zip)).digest("hex") !==
      pin.sha256
    )
      throw new Error("Bun archive did not match the repository pin.");
    capture(
      ["unzip", "-p", zip, pin.extract],
      temporary,
      systemEnv,
      join(context, "bun"),
    );
    const dockerfile = join(import.meta.dir, "Dockerfile");
    const imageId = join(temporary, "image");
    await dockerCommand(
      [
        "build",
        "--tag",
        imageTag,
        "--label",
        owner,
        "--file",
        dockerfile,
        "--iidfile",
        imageId,
        context,
      ],
      420,
    );
    const image = readFileSync(imageId, "utf8").trim();
    if (!/^sha256:[0-9a-f]{64}$/.test(image))
      throw new Error("Missing immutable guest image ID.");

    const testPath =
      selection.cwd === "."
        ? selection.file
        : selection.file.slice("desktop/".length);
    const exact = `^${selection.title.replaceAll(" > ", " ").replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`;
    await dockerCommand(
      [
        "create",
        "--cidfile",
        cidfile,
        "--label",
        owner,
        "--pull=never",
        "--network=none",
        "--user=1001:1001",
        "--init",
        "--read-only",
        "--cpus=2",
        "--memory=4g",
        "--memory-swap=4g",
        "--pids-limit=512",
        "--shm-size=512m",
        "--cap-drop=ALL",
        "--security-opt=no-new-privileges",
        `--security-opt=seccomp=${join(import.meta.dir, "seccomp.json")}`,
        "--tmpfs=/tmp:rw,nosuid,nodev,exec,size=1g,mode=1777",
        `--env=BUN_OPTIONS=${guestBunOptions}`,
        "--env=HOME=/tmp",
        "--env=NO_COLOR=1",
        "--env=OPENBOT_LOCAL_BROWSER=1",
        "--env=OPENBOT_APP_BROWSER=1",
        `--env=OPENBOT_APP_ENGINES=${selection.engine}`,
        `--env=OPENBOT_APP_ENGINE=${selection.engine}`,
        `--workdir=/work/${selection.cwd}`,
        image,
        "timeout",
        "--kill-after=5s",
        "150s",
        "bun",
        guestBunOptions,
        "test",
        "--retry=0",
        "--max-concurrency=1",
        "--timeout=120000",
        "-t",
        exact,
        `./${testPath}`,
      ],
      15,
    );
    const containerId = readFileSync(cidfile, "utf8").trim();
    const isolation = captureDocker(
      "inspect",
      "--format",
      "{{.Config.User}}/{{.HostConfig.NetworkMode}}/{{.HostConfig.ReadonlyRootfs}}/{{if .HostConfig.Binds}}binds-present{{else}}0{{end}}/{{.HostConfig.NanoCpus}}/{{.HostConfig.Memory}}",
      containerId,
    );
    if (isolation !== "1001:1001/none/true/0/2000000000/4294967296")
      throw new Error(`Unexpected browser guest isolation: ${isolation}`);
    console.log(`Verified Linux guest isolation (${isolation}).`);
    const output = await dockerCommand(
      ["start", "--attach", containerId],
      170,
      true,
    );
    requireSelectedPass(output, selection);
    console.log(
      `Verified ${selection.engine}: ${selection.file} > ${selection.title}`,
    );
  } catch (error) {
    failure = { error };
  } finally {
    process.off("SIGTERM", interrupt);
    process.off("SIGINT", interrupt);
  }
  try {
    cleanup?.();
  } catch (error) {
    // Another worktree may use the slot only after this guest is accounted for.
    const message = `Could not verify cleanup. Retained the browser lock and ${temporary}.`;
    if (failure) throw new AggregateError([failure.error, error], message);
    throw new Error(message, { cause: error });
  }
  if (temporary) rmSync(temporary, { recursive: true, force: true });
  releaseLock();
  if (failure) throw failure.error;
}

if (import.meta.main) {
  const { positionals } = parseArgs({
    args: process.argv.slice(2),
    allowPositionals: true,
  });
  if (positionals.length !== 3)
    throw new Error(
      "Usage: bun --no-env-file scripts/local-browser/run.ts FILE chromium|webkit 'full test title'",
    );
  const [file, engine, title] = positionals as [string, string, string];
  await run(selectBrowserTest(file, engine, title));
}
