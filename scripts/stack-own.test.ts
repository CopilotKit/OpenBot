import {
  afterEach,
  beforeEach,
  describe,
  expect,
  test,
  setDefaultTimeout,
} from "bun:test";
import {
  mkdir,
  mkdtemp,
  realpath,
  rm,
  utimes,
  writeFile,
} from "node:fs/promises";
import { createServer, type Server } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { movedClockEnv } from "./date-bomb-time-of-day";

// It starts real processes (scripts/test-timeouts.ts): 5x its slowest test (762 ms on a laptop), at least 15 s, not bun's default 5 s.
setDefaultTimeout(15_000);

/**
 * What a local stack owns (scripts/stack-own.sh): its slot and so its ports, its name, and the
 * addresses in a `.env` it was handed. The rules, run by the real helper in bash, against real
 * directories, real `git worktree`s and real listening ports. The two-stack test beside this
 * (stack-worktrees.test.ts) holds what they add up to.
 */

const HELPER = join(import.meta.dir, "stack-own.sh");
const bash = Bun.which("bash") as string;

let directory: string;
let slots: string;

beforeEach(async () => {
  directory = await realpath(
    await mkdtemp(join(tmpdir(), "openbot-stack-own-")),
  );
  slots = join(directory, "slots");
});

afterEach(async () => {
  await rm(directory, { recursive: true, force: true });
});

async function helper(expression: string, ...args: string[]) {
  const child = Bun.spawn({
    cmd: [bash, "-c", `. "${HELPER}"; ${expression}`, "helper", ...args],
    // A slot's idle time is set from this test's clock: the helper reads the same one in a Date bomb leg.
    env: {
      PATH: process.env.PATH ?? "",
      OPENBOT_STACK_SLOTS_DIR: slots,
      ...movedClockEnv(),
    },
    stdout: "pipe",
    stderr: "pipe",
  });
  const [exitCode, stdout] = await Promise.all([
    child.exited,
    new Response(child.stdout).text(),
  ]);
  return { exitCode, stdout };
}

async function folder(name: string): Promise<string> {
  const path = join(directory, name);
  await mkdir(path, { recursive: true });
  return path;
}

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
  });
  if (result.exitCode !== 0) throw new Error(result.stderr.toString());
}

const slot = (root: string, first = 1, last = 99, kind = "local") =>
  helper(
    'stack_own_slot "$1" "$2" "$3" "$4"',
    kind,
    root,
    String(first),
    String(last),
  );

/**
 * The first slot from `from` whose ports nothing on this machine listens on. Another test file's
 * stacks run beside these in CI (stack-worktrees.test.ts starts real servers on slots 1 and 2), so
 * which slot is free is read here rather than assumed: these held only when that file ran at another
 * time, and the shuffled run put them side by side.
 */
async function firstFreeSlot(from: number): Promise<number> {
  for (let n = from; n <= 99; n += 1)
    if ((await helper('stack_own_slot_in_use local "$1"', String(n))).exitCode)
      return n;
  throw new Error(`Every slot from ${from} is in use on this machine.`);
}

describe("the slot a checkout leases", () => {
  test("two checkouts get two slots, and each keeps its own", async () => {
    const one = await folder("one");
    const two = await folder("two");
    const first = (await slot(one)).stdout;
    const second = (await slot(two)).stdout;
    expect(first).not.toBe(second);
    expect((await slot(one)).stdout).toBe(first);
    expect((await slot(two)).stdout).toBe(second);
  });

  test("a slot whose checkout is gone is free again", async () => {
    const gone = await folder("gone");
    const taken = (await slot(gone)).stdout;
    await rm(gone, { recursive: true });
    const next = await folder("next");
    expect((await slot(next)).stdout).toBe(taken);
  });

  test("a slot left idle for six hours with nothing on its ports is free again", async () => {
    const idle = await folder("idle");
    const taken = (await slot(idle)).stdout;
    const old = new Date(Date.now() - 7 * 60 * 60 * 1000);
    await utimes(join(slots, "local", taken), old, old);
    const next = await folder("next");
    expect((await slot(next)).stdout).toBe(taken);
  });

  test("a slot held recently is not taken, even with nothing on its ports", async () => {
    const busy = await folder("busy");
    const taken = (await slot(busy)).stdout;
    const next = await folder("next");
    expect((await slot(next)).stdout).not.toBe(taken);
  });

  describe("with something else on a slot's ports", () => {
    let server: Server | undefined;
    // Closed before the next test, which may lease the slot this one listened on.
    afterEach(
      () =>
        new Promise<void>((closed) =>
          server ? server.close(() => closed()) : closed(),
        ),
    );

    test("a slot nobody holds is skipped while something listens on it", async () => {
      // A free slot's app port, held by something that is not a stack of these (OpenBot Desktop, say).
      const free = await firstFreeSlot(1);
      const port = Number((await helper(`stack_own_port ${free} app`)).stdout);
      server = createServer();
      const listening = await new Promise<boolean>((settle) => {
        server?.once("error", () => settle(false));
        server?.listen(port, "127.0.0.1", () => settle(true));
      });
      if (!listening) return; // Somebody's real stack is there; the rule is the same.
      expect((await slot(await folder("one"))).stdout).toBe(
        String(await firstFreeSlot(free + 1)),
      );
    });
  });

  test("every slot held is a refusal, not a shared slot", async () => {
    const only = await firstFreeSlot(1);
    expect((await slot(await folder("one"), only, only)).stdout).toBe(
      String(only),
    );
    const refused = await slot(await folder("two"), only, only);
    expect(refused.exitCode).not.toBe(0);
    expect(refused.stdout).toBe("");
  });

  test("the main checkout takes slot 0 and a worktree never does", async () => {
    const main = await folder("another-app");
    await writeFile(join(main, "file"), "x");
    git(main, "init", "-q", "-b", "main");
    git(main, "add", ".");
    git(main, "commit", "-q", "-m", "x");
    const linked = join(directory, "builder");
    git(main, "worktree", "add", "-q", linked);
    const plain = await folder("unpacked-release");

    expect((await helper('stack_own_checkout "$1"', main)).stdout).toBe("main");
    expect((await helper('stack_own_checkout "$1"', linked)).stdout).toBe(
      "linked",
    );
    expect((await helper('stack_own_checkout "$1"', plain)).stdout).toBe(
      "none",
    );
    // A folder inside a checkout is not that checkout.
    expect(
      (await helper('stack_own_checkout "$1"', await folder("another-app/sub")))
        .stdout,
    ).toBe("none");

    const local = (root: string, kind: string) =>
      helper('stack_own_local_slot "$1" "$2"', root, kind);
    // The worktree leases first, and still leaves slot 0 to the main checkout: it takes the first
    // free slot from 1.
    expect((await local(linked, "linked")).stdout).toBe(
      String(await firstFreeSlot(1)),
    );
    expect((await local(main, "main")).stdout).toBe("0");
    expect((await local(plain, "none")).stdout).toBe("0");
  });
});

describe("a slot's ports", () => {
  test("slot 0 is the defaults, and each other slot a block of its own", async () => {
    const ports = async (n: number) =>
      (
        await helper(
          'for name in server app computer browser langgraph langgraph_ts supervisor postgres; do printf "%s " "$(stack_own_port "$1" "$name")"; done',
          String(n),
        )
      ).stdout.trim();
    expect(await ports(0)).toBe("3001 3010 4100 4101 4201 4215 4500 5432");
    expect(await ports(1)).toBe(
      "10101 10110 10120 10121 10130 10131 10140 10150",
    );
    expect(await ports(99)).toBe(
      "19901 19910 19920 19921 19930 19931 19940 19950",
    );
  });

  test.each([
    // environment, .env, slot, expected
    ["", "", "3", "10301"],
    ["", "3001", "3", "10301"],
    ["", "4001", "3", "4001"],
    ["4002", "3001", "3", "4002"],
    ["", "3001", "0", "3001"],
    ["", "", "0", "3001"],
  ])(
    "the server's port with %p in the environment and %p in .env on slot %p is %p",
    async (environment, file, n, expected) => {
      const result = await helper(
        'stack_own_port_setting "$1" "$2" "$3" server',
        environment,
        file,
        n,
      );
      expect(result.stdout).toBe(expected);
    },
  );
});

describe("a .env copied from the main checkout, on a worktree's slot", () => {
  test("every address on this machine at a default port is moved to the slot's, and nothing else", async () => {
    const env = join(directory, ".env");
    await writeFile(
      env,
      [
        "DATABASE_URL=postgres://openbot:openbot@localhost:5432/openbot",
        "TRUSTED_ORIGINS=http://localhost:3010,http://127.0.0.1:3010,https://openbot.example.com",
        'AGENT_COMPUTER_URL="http://127.0.0.1:4100"',
        "OPENBOT_TOOL_URL=http://host.docker.internal:3001/api/agent-tools/call",
        "BETTER_AUTH_URL=http://localhost:3010",
        // Not one of the stack's own: kept.
        "INTELLIGENCE_API_URL=http://localhost:20701",
        "OPENAI_BASE_URL=https://api.openai.com:3001/v1",
        "SERVER_PORT=3001",
        "# DATABASE_URL=postgres://localhost:5432/commented",
      ].join("\n"),
    );
    const moved = await helper('stack_own_moved_settings "$1" 2', env);
    expect(moved.stdout).toBe(
      [
        "DATABASE_URL\tpostgres://openbot:openbot@localhost:10250/openbot",
        "TRUSTED_ORIGINS\thttp://localhost:10210,http://127.0.0.1:10210,https://openbot.example.com",
        "AGENT_COMPUTER_URL\thttp://127.0.0.1:10220",
        "OPENBOT_TOOL_URL\thttp://host.docker.internal:10201/api/agent-tools/call",
        "BETTER_AUTH_URL\thttp://localhost:10210",
        "",
      ].join("\n"),
    );
    // Slot 0 moves nothing.
    expect((await helper('stack_own_moved_settings "$1" 0', env)).stdout).toBe(
      "",
    );

    // Exported for whatever the environment does not already say.
    const exported = await helper(
      'DATABASE_URL=postgres://kept@db.example.com/openbot; export DATABASE_URL; stack_own_export_moved "$1" 2; printf "%s|%s" "$DATABASE_URL" "$TRUSTED_ORIGINS"',
      env,
    );
    expect(exported.stdout).toBe(
      "postgres://kept@db.example.com/openbot|http://localhost:10210,http://127.0.0.1:10210,https://openbot.example.com",
    );
  });
});

describe("a worktree's name", () => {
  test("the main checkout keeps its name, and each worktree has one of its own", async () => {
    const name = (root: string, kind: string) =>
      helper('stack_own_name another-app "$1" "$2"', root, kind);
    const one = await folder("Fix Login");
    const two = await folder("elsewhere/Fix Login");
    expect((await name(one, "main")).stdout).toBe("another-app");
    expect((await name(one, "none")).stdout).toBe("another-app");
    const first = (await name(one, "linked")).stdout;
    const second = (await name(two, "linked")).stdout;
    // What Compose accepts, and different for two folders of the same name.
    expect(first).toMatch(/^another-app-fix-login-[0-9a-f]{6}$/);
    expect(second).toMatch(/^another-app-fix-login-[0-9a-f]{6}$/);
    expect(first).not.toBe(second);
    expect((await name(one, "linked")).stdout).toBe(first);
  });
});
