import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import {
  chmod,
  copyFile,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  realpath,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

/**
 * TWO WORKTREES, TWO STACKS, AND NEITHER TOUCHES THE OTHER.
 *
 * Many builders and sessions run `bash scripts/start.sh` from their own worktrees on one machine.
 * Every stack used to start on the same fixed ports, reuse whatever OpenBot already answered on
 * them, and stop by port and by command line machine-wide (`pkill -f "bun --env-file=../.env
 * src/production-entry.ts"`, every Bot computer on the machine), so one worktree's start or stop
 * killed another's server mid-test.
 *
 * This starts two stacks from two real `git worktree`s of one repository, with the real
 * scripts/start.sh, stop.sh, processes.sh, stack-own.sh and server-env.ts, a real app process (a
 * fixture program the real `bun` runs from each worktree's own `app/`), and a `.env` copied from a
 * main checkout, as a builder's worktree has it. Docker is the one thing stood in for
 * (fixtures/stack-worktrees/docker): containers per Compose project, each a real process on its
 * published port, the server's a real server, with `stop` and `down` acting on that project alone,
 * as Compose does.
 *
 * Then it holds that each stack survives the other's start and the other's stop.
 */

const SCRIPTS = import.meta.dir;
const REPOSITORY = join(SCRIPTS, "..");
const FIXTURE = join(SCRIPTS, "fixtures", "stack-worktrees");
const bash = Bun.which("bash") as string;

let directory: string;
let bin: string;
let slots: string;
let dockerState: string;
let first: string;
let second: string;

/** The `.env` of a main checkout, copied into a worktree: its ports and addresses are slot 0's. */
const COPIED_ENV = `SERVER_PORT=3001
DATABASE_URL=postgres://openbot:openbot@localhost:5432/openbot
TRUSTED_ORIGINS=http://localhost:3010
OPENBOT_EDITION=personal
OPENBOT_ONE_COMPUTER_EACH=false
SUPERVISOR_TOKEN=supervisor-token
COMPUTER_TOKEN=computer-token
MANAGED_AGENT_TOKEN=managed-token
AGENT_TOOL_TOKEN=agent-tool-token
OPENBOT_INSTALL_TOKEN=install-token
COMPOSIO_API_KEY=composio-key
`;

const APP = `
const at = process.argv.indexOf("--port");
const port = Number(process.argv[at + 1]);
Bun.serve({
  hostname: "127.0.0.1",
  port,
  fetch: () => new Response("<html><head><title>OpenBot</title></head></html>", { headers: { "content-type": "text/html" } }),
});
`;

function git(cwd: string, ...args: string[]) {
  const result = Bun.spawnSync({
    cmd: ["git", ...args],
    cwd,
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: "t",
      GIT_AUTHOR_EMAIL: "t@example.com",
      GIT_COMMITTER_NAME: "t",
      GIT_COMMITTER_EMAIL: "t@example.com",
    },
    stdout: "pipe",
    stderr: "pipe",
  });
  if (result.exitCode !== 0)
    throw new Error(`git ${args.join(" ")}: ${result.stderr.toString()}`);
}

/** A repository laid out as this one is, for what `scripts/start.sh` reads and runs. */
async function repository(root: string) {
  await mkdir(join(root, "scripts"), { recursive: true });
  for (const name of [
    "start.sh",
    "stop.sh",
    "processes.sh",
    "stack-own.sh",
    "require-bash.sh",
    "server-env.ts",
    // start.sh runs its two database password functions. It imports the two modules below.
    "update-local.ts",
  ])
    await copyFile(join(SCRIPTS, name), join(root, "scripts", name));
  await mkdir(join(root, "shared"), { recursive: true });
  for (const name of ["kubernetes-promotion.ts", "release-manifest.ts"])
    await copyFile(
      join(REPOSITORY, "shared", name),
      join(root, "shared", name),
    );
  for (const name of [".env.example", ".env.personal.example"])
    await copyFile(join(REPOSITORY, name), join(root, name));
  await writeFile(
    join(root, "scripts", "setup-composio.ts"),
    'console.log("Composio: the key in .env is kept");\n',
  );
  await writeFile(
    join(root, "docker-compose.yml"),
    "x-openbot-scheduled-work: server\nservices:\n  postgres: {}\n",
  );
  await writeFile(
    join(root, "backend-images.env"),
    "OPENBOT_BACKEND_TAG=sha-fixture\n",
  );
  await mkdir(join(root, "app"), { recursive: true });
  await writeFile(
    join(root, "app", "package.json"),
    JSON.stringify({ name: "app", scripts: { dev: "bun dev.ts" } }),
  );
  await writeFile(join(root, "app", "dev.ts"), APP);
  await writeFile(
    join(root, ".gitignore"),
    ".env\n.logs/\n.openbot/\nnode_modules/\n",
  );
  git(root, "init", "-q", "-b", "main");
  git(root, "add", ".");
  git(root, "commit", "-q", "-m", "fixture");
}

/** A worktree of it, with the `.env` a builder copies in. */
async function worktree(main: string, path: string) {
  git(main, "worktree", "add", "-q", path);
  await writeFile(join(path, ".env"), COPIED_ENV);
}

function environment(): Record<string, string> {
  // Only what a shell needs: nothing from the runner's environment (Bun loads the `.env` of the
  // directory it runs in) may pick the stack's ports, names or settings for it.
  const inherited: Record<string, string> = {};
  for (const name of ["HOME", "TMPDIR", "USER", "LANG", "SHELL"])
    if (process.env[name]) inherited[name] = process.env[name] as string;
  return {
    ...inherited,
    PATH: `${bin}:${process.env.PATH}`,
    OPENBOT_STACK_SLOTS_DIR: slots,
    FAKE_DOCKER_STATE: dockerState,
  };
}

async function run(root: string, script: string) {
  const child = Bun.spawn({
    cmd: [bash, join(root, "scripts", script)],
    cwd: root,
    env: environment(),
    stdout: "pipe",
    stderr: "pipe",
  });
  const [exitCode, stdout, stderr] = await Promise.all([
    child.exited,
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
  ]);
  return { exitCode, stdout, stderr };
}

type Stack = { root: string; app: number; server: number; database: number };

async function start(root: string): Promise<Stack> {
  const result = await run(root, "start.sh");
  expect(
    result.exitCode,
    `start.sh in ${root}:\n${result.stdout}\n${result.stderr}`,
  ).toBe(0);
  // The ports the stack says it took. A stack that says nothing (as every stack did before they
  // had slots) is on the defaults.
  const own = /app (\d+), server (\d+), database (\d+)/.exec(result.stdout) ?? [
    undefined,
    "3010",
    "3001",
    "5432",
  ];
  return {
    root,
    app: Number(own[1]),
    server: Number(own[2]),
    database: Number(own[3]),
  };
}

/** What `stop.sh` said, by checkout, for a failure to show beside what still answered. */
const said = new Map<string, string>();

async function stop(stack: Stack) {
  const result = await run(stack.root, "stop.sh");
  expect(result.exitCode, `${result.stdout}\n${result.stderr}`).toBe(0);
  said.set(stack.root, result.stdout);
}

async function answers(url: string): Promise<boolean> {
  try {
    return (await fetch(url, { signal: AbortSignal.timeout(2_000) })).ok;
  } catch {
    return false;
  }
}

const SERVICES = ["server", "app", "database"] as const;
const port = (stack: Stack, service: (typeof SERVICES)[number]) =>
  stack[service];

async function status(stack: Stack) {
  return Promise.all([
    answers(`http://127.0.0.1:${stack.server}/api/copilotkit/info`),
    answers(`http://127.0.0.1:${stack.app}/`),
    answers(`http://127.0.0.1:${stack.database}/health`),
  ]);
}

/** Whether a stack is whole: its server, its app and its database all answer. */
const up = async (stack: Stack) => (await status(stack)).every(Boolean);

/** What listens on a port: the process, its parent, its age and its directory. */
function listener(at: number): string {
  const pids = Bun.spawnSync([
    "lsof",
    "-t",
    "-nP",
    `-iTCP:${at}`,
    "-sTCP:LISTEN",
  ])
    .stdout.toString()
    .trim()
    .split("\n")
    .filter(Boolean);
  if (!pids.length) return `nothing listens on ${at}`;
  return pids
    .map((pid) => {
      const ps = Bun.spawnSync([
        "ps",
        "-o",
        "pid=,ppid=,stat=,etime=,args=",
        "-p",
        pid,
      ])
        .stdout.toString()
        .trim();
      const cwd = Bun.spawnSync(["lsof", "-a", "-p", pid, "-d", "cwd", "-Fn"])
        .stdout.toString()
        .split("\n")
        .find((line) => line.startsWith("n"))
        ?.slice(1);
      return `${at}: ${ps} (in ${cwd ?? "?"})`;
    })
    .join("\n");
}

/**
 * That nothing of a stopped stack answers, and when something does, which service, what holds its
 * port and what `stop.sh` said about it.
 */
async function expectDown(stack: Stack) {
  const statuses = await status(stack);
  const still = SERVICES.filter((_, i) => statuses[i]);
  let records = "";
  if (still.length)
    // ci-reads: none (the fake Docker's own records)
    for (const project of await readdir(dockerState).catch(() => []))
      for (const file of await readdir(join(dockerState, project)).catch(
        () => [],
      )) {
        const text = (
          await readFile(join(dockerState, project, file), "utf8")
        ).trim();
        let alive = "";
        if (file.endsWith(".pid"))
          try {
            process.kill(Number(text), 0);
            alive = " (alive)";
          } catch {
            alive = " (gone)";
          }
        records += `${project}/${file}: ${text}${alive}\n`;
      }
  expect(
    still,
    `still answering after stop.sh in ${stack.root}:\n${still.map((s) => listener(port(stack, s))).join("\n")}\nfake docker's records:\n${records}stop.sh said:\n${said.get(stack.root) ?? "(nothing)"}`,
  ).toEqual([]);
}

beforeAll(async () => {
  directory = await realpath(
    await mkdtemp(join(tmpdir(), "openbot-stack-worktrees-")),
  );
  bin = join(directory, "bin");
  slots = join(directory, "slots");
  dockerState = join(directory, "docker");
  await mkdir(bin, { recursive: true });
  for (const name of ["docker", "health.ts", "server.ts", "stopping.ts"])
    await copyFile(join(FIXTURE, name), join(bin, name));
  await chmod(join(bin, "docker"), 0o755);
  const main = join(directory, "openbot");
  await repository(main);
  first = join(directory, "builder-one");
  second = join(directory, "builder-two");
  await worktree(main, first);
  await worktree(main, second);
});

afterAll(async () => {
  for (const root of [first, second])
    if (root) await run(root, "stop.sh").catch(() => undefined);
  // Anything the fake Docker still has up.
  for (const project of await readdir(dockerState).catch(() => [])) {
    for (const file of await readdir(join(dockerState, project)).catch(
      () => [],
    )) {
      if (!file.endsWith(".pid")) continue;
      try {
        process.kill(
          Number(await readFile(join(dockerState, project, file), "utf8")),
          "SIGKILL",
        );
      } catch {}
    }
  }
  await rm(directory, { recursive: true, force: true });
});

describe("two worktrees' stacks on one machine", () => {
  test("each survives the other's start and the other's stop", async () => {
    const one = await start(first);
    expect(await up(one)).toBe(true);

    const two = await start(second);
    expect(await up(two)).toBe(true);
    // Their own ports, though both .env files name 3001.
    expect(
      new Set([
        one.app,
        one.server,
        one.database,
        two.app,
        two.server,
        two.database,
      ]).size,
    ).toBe(6);
    // Starting the second left the first whole.
    expect(await up(one)).toBe(true);

    // Each server was started with its own app's origin: the copied .env's 3010, which is the main
    // checkout's, moved to its own slot.
    for (const stack of [one, two]) {
      const settings = (await (
        await fetch(`http://127.0.0.1:${stack.server}/test/settings`)
      ).json()) as { origins: string };
      expect(settings.origins).toBe(`http://localhost:${stack.app}`);
    }

    // Starting the first again reuses its own stack and touches nothing of the second's.
    expect(await start(first)).toEqual(one);
    expect(await up(two)).toBe(true);

    // Stopping the second leaves the first whole.
    await stop(two);
    await expectDown(two);
    expect(await up(one)).toBe(true);

    // The second, started again, gets its own ports back while the first runs.
    expect(await start(second)).toEqual(two);
    expect(await up(one)).toBe(true);

    // Stopping the first leaves the second whole.
    await stop(one);
    await expectDown(one);
    expect(await up(two)).toBe(true);

    await stop(two);
    await expectDown(two);
  }, 240_000);
});
