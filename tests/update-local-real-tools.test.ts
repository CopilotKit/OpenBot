/**
 * The local updater against the real tools whose behaviour these steps depend on: Docker Compose's
 * pull policy, Docker's refusal to tag a build with a digest, and libpq's reading of the
 * environment. tests/update-local.test.ts fakes every one of these, which is how an update that
 * pulled nothing, a host start that could not build, and a backup that could not connect all passed.
 *
 * Only what the step under test needs is real. Stopping, migrating and starting a stack stay
 * recorded, so nothing here touches another Compose project, and every container, image and
 * project this file creates has a unique name and is removed afterwards.
 */
import {
  afterAll,
  beforeAll,
  describe,
  expect,
  setDefaultTimeout,
  test,
} from "bun:test";
import { execFileSync } from "node:child_process";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  applyDatabasePassword,
  applyLocalUpdate,
  type CommandRunner,
  checkDatabasePassword,
  type LocalUpdateOptions,
  ownDatabasePassword,
  runCommand,
} from "../scripts/update-local";
import targetFixture from "../shared/fixtures/releases/candidate.json";
import currentFixture from "../shared/fixtures/releases/installed.json";
import { parseReleaseManifest } from "../shared/release-manifest";
import { reservePort } from "./support/reserved-port";

setDefaultTimeout(180_000);
const id = randomUUID().slice(0, 8);
const composeFile = readFileSync(
  join(import.meta.dir, "../docker-compose.yml"),
  "utf8",
);
function available(command: string[]) {
  try {
    return Bun.spawnSync(command).exitCode === 0;
  } catch {
    return false;
  }
}
const docker = available(["docker", "info", "--format", "{{.ServerVersion}}"]);
const pgDump = available(["pg_dump", "--version"]);
function sh(command: string[], input?: string) {
  return execFileSync(command[0] ?? "", command.slice(1), {
    encoding: "utf8",
    input,
    stdio: ["pipe", "pipe", "pipe"],
  }).trim();
}
/**
 * The registry image both Docker describes run, in Docker before either needs it, pulled through
 * scripts/pull-image.sh (with its retries) when it is not there yet. Each describe asks for it
 * itself: the migration tests used to find it only because the registry's `docker run` had pulled
 * it first, and failed when the shuffled run put them first.
 */
function haveRegistryImage() {
  sh(["bash", join(import.meta.dir, "../scripts/pull-image.sh"), "registry:2"]);
}
const cleanup: (() => void)[] = [];
afterAll(() => {
  for (const step of cleanup.reverse())
    try {
      step();
    } catch {}
});
function directory(prefix: string) {
  const path = realpathSync(mkdtempSync(join(tmpdir(), prefix)));
  cleanup.push(() => rmSync(path, { recursive: true, force: true }));
  return path;
}
/** The two tokens docker-compose.yml has no fallback for, as `scripts/start.sh` mints them into
 * `.env`. */
const MINTED_TOKENS = `COMPUTER_TOKEN=${"c".repeat(64)}\nSUPERVISOR_TOKEN=${"5".repeat(64)}\n`;
/** A checkout on its accepted commit, with the candidate one commit ahead, both carrying this
 * repository's real docker-compose.yml, and the tokens an installation has (unless `tokens` is
 * false). */
function installation(dotenv: string, compose = composeFile, tokens = true) {
  const root = directory("openbot-real-update-");
  const git = (...args: string[]) =>
    execFileSync("git", args, { cwd: root, encoding: "utf8" }).trim();
  git("init", "--quiet");
  git("config", "user.email", "update@example.test");
  git("config", "user.name", "Update fixture");
  writeFileSync(join(root, "docker-compose.yml"), compose);
  writeFileSync(join(root, "runtime.txt"), "old runtime\n");
  git("add", ".");
  git("commit", "--quiet", "-m", "accepted");
  const old = git("rev-parse", "HEAD");
  writeFileSync(join(root, "runtime.txt"), "new runtime\n");
  git("commit", "--quiet", "-am", "candidate");
  const target = git("rev-parse", "HEAD");
  git("checkout", "--quiet", "--detach", old);
  const current = parseReleaseManifest(structuredClone(currentFixture));
  current.source.commit = old;
  const candidate = parseReleaseManifest(structuredClone(targetFixture));
  candidate.source.commit = target;
  writeFileSync(join(root, ".openbot-release.json"), JSON.stringify(current));
  writeFileSync(
    join(root, ".env"),
    tokens ? `${dotenv.replace(/\n?$/, "\n")}${MINTED_TOKENS}` : dotenv,
  );
  const identity = {
    version: candidate.version,
    commit: candidate.source.commit,
    distributionId: candidate.distribution.id,
    repository: candidate.distribution.repository,
    channel: candidate.distribution.channel,
  };
  return { root, git, old, target, candidate, identity };
}
function options(
  f: ReturnType<typeof installation>,
  topology: "host" | "image",
  run: CommandRunner,
): LocalUpdateOptions {
  return {
    root: f.root,
    candidate: f.candidate,
    policy: {
      distributionId: "acme.openbot",
      repository: "acme/openbot",
      channel: "stable",
    },
    topology,
    backupDirectory: join(f.root, "backups"),
    acknowledgeInterruption: true,
    run,
    probe: async (url) =>
      url.endsWith("/release") ? f.identity : { status: "ok" },
  };
}
const isGit = (command: readonly string[]) =>
  command[0] === "git" || command[0] === "tar";
const isComposeConfig = (command: readonly string[]) =>
  command[0] === "docker" &&
  command[1] === "compose" &&
  command.includes("config");

function imageRunner(
  f: ReturnType<typeof installation>,
  calls: string[],
  reference: string,
  actualMigrationOutput?: string,
) {
  const run: CommandRunner = async (command, commandOptions) => {
    calls.push(command.join(" "));
    if (
      isGit(command) ||
      isComposeConfig(command) ||
      (command[0] === "docker" &&
        command[1] === "compose" &&
        command.includes("pull")) ||
      (command[0] === "docker" &&
        command[1] === "image" &&
        command[2] === "inspect")
    )
      return runCommand(command, commandOptions);
    if (
      actualMigrationOutput &&
      command.includes("migrate") &&
      (command.includes("run") || command.includes("--exit-code-from"))
    )
      return runCommand(command, {
        ...commandOptions,
        stdoutFile: actualMigrationOutput,
      });
    // Other lifecycle boundaries stay recorded in this scoped real-tool test.
    if (commandOptions.stdoutFile)
      writeFileSync(commandOptions.stdoutFile, "PGDMP fixture backup");
    if (command.includes("exec") && command.includes("bun"))
      return JSON.stringify(f.identity);
    // What PostgreSQL stores for the shared password an earlier release's database has, in its
    // older form.
    if (
      command.includes("psql") &&
      commandOptions.stdin?.includes("rolpassword")
    )
      return `md5${createHash("md5").update("openbotopenbot").digest("hex")}\n`;
    // The server runs; this installation runs no computer or supervisor of its own.
    if (command.includes("ps"))
      return command.includes("agent-computer") ||
        command.includes("supervisor")
        ? ""
        : "fixture-container\n";
    if (command[0] === "docker" && command[1] === "inspect")
      return command.includes("{{.State.Running}}")
        ? "true\n"
        : `${reference}\n`;
    return "";
  };
  return run;
}

describe.skipIf(!docker)(
  "image topology pulls with real Docker Compose",
  () => {
    let registry = "";
    let reference = "";
    // A pinned digest that exists only in a local registry, and not yet in this engine.
    beforeAll(async () => {
      haveRegistryImage();
      const name = `fix979-registry-${id}`;
      // Chosen here rather than by `-p 127.0.0.1::5000`, because Docker Desktop's engine cannot
      // reach a host port it picked itself for a push.
      const port = await reservePort();
      sh([
        "docker",
        "run",
        "-d",
        "--rm",
        "--name",
        name,
        "-p",
        `127.0.0.1:${port}:5000`,
        "registry:2",
      ]);
      cleanup.push(() => sh(["docker", "rm", "-f", name]));
      registry = `127.0.0.1:${port}`;
      const context = directory("openbot-real-image-");
      writeFileSync(join(context, "payload"), randomBytes(16).toString("hex"));
      writeFileSync(
        join(context, "Dockerfile"),
        "FROM scratch\nCOPY payload /payload\n",
      );
      const tag = `${registry}/openbot-update-test/server:${id}`;
      sh(["docker", "build", "--quiet", "--tag", tag, context]);
      cleanup.push(() => sh(["docker", "image", "rm", "-f", tag]));
      for (let attempt = 0; ; attempt++) {
        try {
          sh(["docker", "push", "--quiet", tag]);
          break;
        } catch (error) {
          if (attempt > 20) throw error;
          Bun.sleepSync(500);
        }
      }
      reference = sh([
        "docker",
        "image",
        "inspect",
        "--format",
        "{{index .RepoDigests 0}}",
        tag,
      ]);
      sh(["docker", "image", "rm", tag]);
      cleanup.push(() => sh(["docker", "image", "rm", "-f", reference]));
      expect(available(["docker", "image", "inspect", reference])).toBe(false);
    });

    test("the update pulls the pinned server image before it stops anything", async () => {
      const f = installation("COMPOSE_PROFILES=openbot\n");
      f.candidate.artifacts.images.server = { reference };
      const calls: string[] = [];
      const result = await applyLocalUpdate(
        options(f, "image", imageRunner(f, calls, reference)),
      );
      expect(result.phase).toBe("accepted");
      expect(available(["docker", "image", "inspect", reference])).toBe(true);
      const pull = calls.findIndex((call) =>
        // The real Compose file says its server does the scheduled work, so nothing is pulled
        // for its worker or migrate service by name.
        call.endsWith(" pull server"),
      );
      const stop = calls.findIndex((call) => call.includes(" stop "));
      expect(pull).toBeGreaterThan(-1);
      expect(stop).toBeGreaterThan(pull);
    });

    test("a pinned digest the registry does not have refuses before stopping anything", async () => {
      const f = installation("COMPOSE_PROFILES=openbot\n");
      f.candidate.artifacts.images.server = {
        reference: `${registry}/openbot-update-test/server@sha256:${"0".repeat(64)}`,
      };
      const calls: string[] = [];
      await expect(
        applyLocalUpdate(options(f, "image", imageRunner(f, calls, reference))),
      ).rejects.toThrow("nothing was stopped");
      expect(calls.some((call) => call.includes(" stop "))).toBe(false);
      expect(f.git("rev-parse", "HEAD")).toBe(f.old);
      expect(
        JSON.parse(
          readFileSync(join(f.root, ".openbot-update-journal.json"), "utf8"),
        ).phase,
      ).toBe("failed");
    });

    /** This Compose file has no fallback for the computer and supervisor tokens, and the updater
     * writes no keys, so an installation that never set them, or set the ones earlier releases
     * published, is told so before anything stops: Compose, asked for real, gives the server
     * neither. */
    test("an installation without its own computer and supervisor tokens is refused before stopping anything", async () => {
      for (const dotenv of [
        "COMPOSE_PROFILES=openbot\n",
        "COMPOSE_PROFILES=openbot\nCOMPUTER_TOKEN=openbot-dev-computer-token\nSUPERVISOR_TOKEN=openbot-dev-supervisor-token\n",
      ]) {
        const f = installation(dotenv, composeFile, false);
        const calls: string[] = [];
        await expect(
          applyLocalUpdate(
            options(f, "image", imageRunner(f, calls, reference)),
          ),
        ).rejects.toThrow(
          "Set COMPUTER_TOKEN and SUPERVISOR_TOKEN in .env to a long random value of its own",
        );
        expect(calls.some((call) => call.includes(" stop "))).toBe(false);
        expect(calls.some((call) => call.includes(" pull "))).toBe(false);
        expect(f.git("rev-parse", "HEAD")).toBe(f.old);
      }
    });
  },
);

describe.skipIf(!docker)(
  "host topology starts with a real Docker build",
  () => {
    test("start.sh's build gets the source's own image names, never the release's digests", async () => {
      const f = installation(
        "DATABASE_URL=postgres://openbot:openbot@127.0.0.1:5432/openbot\n",
      );
      // start.sh runs `up --build` on the real Compose file. Each service built here is
      // pointed at a one-file Dockerfile, and its default tag is made unique so no real local
      // `openbot-*:latest` image is replaced; the `${VARIABLE:-...}` each one reads stays the real one.
      const project = directory("openbot-real-build-");
      writeFileSync(join(project, "docker-compose.yml"), composeFile);
      writeFileSync(join(project, "payload"), id);
      writeFileSync(
        join(project, "fixture.Dockerfile"),
        "FROM scratch\nCOPY payload /payload\n",
      );
      writeFileSync(
        join(project, "compose.fixture.yml"),
        `services:\n  migrate:\n    build: { context: ., dockerfile: fixture.Dockerfile }\n    image: \${SERVER_IMAGE:-openbot-update-test-server:${id}}\n  agent-computer:\n    build: { context: ., dockerfile: fixture.Dockerfile }\n    image: \${COMPUTER_IMAGE:-openbot-update-test-computer:${id}}\n`,
      );
      cleanup.push(() =>
        sh([
          "docker",
          "image",
          "rm",
          "-f",
          `openbot-update-test-server:${id}`,
          `openbot-update-test-computer:${id}`,
        ]),
      );
      const run: CommandRunner = async (command, commandOptions) => {
        if (isGit(command) || isComposeConfig(command))
          return runCommand(command, commandOptions);
        if (command[0] === "bash" && command[1] === "scripts/start.sh")
          return runCommand(
            [
              "docker",
              "compose",
              "--project-directory",
              project,
              "--project-name",
              `fix979-host-${id}`,
              "--file",
              join(project, "docker-compose.yml"),
              "--file",
              join(project, "compose.fixture.yml"),
              "build",
              "migrate",
              "agent-computer",
            ],
            { ...commandOptions, cwd: project },
          );
        if (commandOptions.stdoutFile)
          writeFileSync(commandOptions.stdoutFile, "PGDMP fixture backup");
        return "";
      };
      const result = await applyLocalUpdate(options(f, "host", run));
      expect(result.phase).toBe("accepted");
      expect(
        available([
          "docker",
          "image",
          "inspect",
          `openbot-update-test-computer:${id}`,
        ]),
      ).toBe(true);
    });
  },
);

describe.skipIf(!docker)("the bundled database's password", () => {
  /** Logs in as a client on the network does, where the database asks for the password. */
  function logsIn(compose: string[], password: string, user = "openbot") {
    const login = Bun.spawnSync(
      [
        ...compose,
        "exec",
        "-T",
        "postgres",
        "sh",
        "-c",
        'IFS= read -r PGPASSWORD; export PGPASSWORD; exec psql -w -h "$(hostname)" -U "$1" -d openbot -Atc "select count(*) from kept"',
        "sh",
        user,
      ],
      { stdin: new TextEncoder().encode(`${password}\n`) },
    );
    if (login.exitCode === 0) return login.stdout.toString().trim();
    expect(login.stderr.toString()).toContain("password authentication failed");
    return "refused";
  }

  test("an address of somebody's own with several hosts is left alone", async () => {
    const root = directory("openbot-real-address-");
    writeFileSync(join(root, "docker-compose.yml"), composeFile);
    const own = (password: string) =>
      writeFileSync(join(root, ".env"), `POSTGRES_PASSWORD=${password}\n`);
    const env = { ...process.env };
    delete env.POSTGRES_PASSWORD;
    // One the bundled database's address cannot hold is still refused.
    own("a/b");
    await expect(checkDatabasePassword({ root, env })).rejects.toThrow(
      "cannot be read",
    );
    writeFileSync(
      join(root, "docker-compose.override.yml"),
      "services:\n  server:\n    environment:\n      DATABASE_URL: postgres://openbot:openbot@db1.example.test:5432,db2.example.test:5432/openbot\n",
    );
    for (const password of ["", "openbot", "a/b"]) {
      own(password);
      await checkDatabasePassword({ root, env });
      expect(await applyDatabasePassword({ root, env })).toBe("unchanged");
    }
  });

  test("an installation on the shared one is given its own, finishes after a stop, and keeps a chosen one", async () => {
    const root = directory("openbot-real-password-");
    const project = `openbot-password-${id}`;
    const compose = [
      "docker",
      "compose",
      "--project-directory",
      root,
      "--project-name",
      project,
    ];
    const settings = (text: string) => writeFileSync(join(root, ".env"), text);
    writeFileSync(join(root, "docker-compose.yml"), composeFile);
    // As an earlier release made it: no password of its own named anywhere.
    settings("");
    cleanup.push(() => sh([...compose, "down", "--volumes"]));
    sh([...compose, "up", "-d", "--wait", "postgres"]);
    sh([
      ...compose,
      "exec",
      "-T",
      "postgres",
      "psql",
      "-U",
      "openbot",
      "-c",
      "create table kept as select generate_series(1, 3)",
    ]);
    expect(logsIn(compose, "openbot")).toBe("3");

    const env = { ...process.env };
    delete env.POSTGRES_PASSWORD;
    const commands: string[] = [];
    const recorded: CommandRunner = (command, commandOptions) => {
      commands.push(command.join(" "));
      return runCommand(command, commandOptions);
    };
    const change = (run = recorded) =>
      applyDatabasePassword({ root, project, env, run });

    // Stopped once `.env` has it and before the database does.
    const own = randomBytes(32).toString("hex");
    settings(`POSTGRES_PASSWORD=${own}\n`);
    await expect(
      change((command, commandOptions) => {
        if (commandOptions.stdin?.startsWith("alter role"))
          throw new Error("stopped here");
        return recorded(command, commandOptions);
      }),
    ).rejects.toThrow("stopped here");
    expect(logsIn(compose, "openbot")).toBe("3");

    // The next start finishes it, and the one after finds nothing to do.
    expect(await change()).toBe("changed");
    expect(logsIn(compose, "openbot")).toBe("refused");
    expect(logsIn(compose, own)).toBe("3");
    expect(await change()).toBe("unchanged");
    expect(commands.join("\n")).not.toContain(own);
    expect(sh([...compose, "logs", "postgres"])).not.toContain(own);

    // A database given another password by somebody is left as it is.
    settings(`POSTGRES_PASSWORD=${"a".repeat(64)}\n`);
    await expect(change()).rejects.toThrow("left as it is");
    expect(logsIn(compose, own)).toBe("3");

    // One somebody chose, with the character Compose writes twice when it is asked for its settings.
    const chosen = "pa$word";
    settings(`POSTGRES_PASSWORD='${chosen}'\n`);
    sh([
      ...compose,
      "exec",
      "-T",
      "postgres",
      "psql",
      "-U",
      "openbot",
      "-c",
      `alter role openbot password '${chosen}'`,
    ]);
    expect(await change()).toBe("unchanged");
    expect(logsIn(compose, chosen)).toBe("3");
  });

  test("a server whose login is no superuser is given its own too, and one it cannot check is left alone", async () => {
    const root = directory("openbot-real-login-");
    const project = `openbot-login-${id}`;
    const compose = [
      "docker",
      "compose",
      "--project-directory",
      root,
      "--project-name",
      project,
    ];
    const settings = (text: string) => writeFileSync(join(root, ".env"), text);
    writeFileSync(join(root, "docker-compose.yml"), composeFile);
    writeFileSync(
      join(root, "docker-compose.override.yml"),
      `services:\n  server:\n    environment:\n      DATABASE_URL: postgres://plain:\${POSTGRES_PASSWORD:-openbot}@postgres:5432/openbot\n`,
    );
    settings("");
    cleanup.push(() => sh([...compose, "down", "--volumes"]));
    sh([...compose, "up", "-d", "--wait", "postgres"]);
    sh([
      ...compose,
      "exec",
      "-T",
      "postgres",
      "psql",
      "-U",
      "openbot",
      "-c",
      "create table kept as select generate_series(1, 3); create role plain login password 'openbot'; grant select on kept to plain",
    ]);
    const env = { ...process.env };
    delete env.POSTGRES_PASSWORD;
    const change = () =>
      applyDatabasePassword({ root, project, env, timeoutSeconds: 3 });
    const own = randomBytes(32).toString("hex");
    settings(`POSTGRES_PASSWORD=${own}\n`);
    expect(await change()).toBe("changed");
    expect(logsIn(compose, "openbot", "plain")).toBe("refused");
    expect(logsIn(compose, own, "plain")).toBe("3");
    expect(await change()).toBe("unchanged");

    settings(`POSTGRES_PASSWORD=${"a".repeat(64)}\n`);
    expect(await change()).toBe("unknown");
    expect(logsIn(compose, own, "plain")).toBe("3");
  });
});

/** `bun scripts/update.ts local database-password`, for the installations no start gives a password. */
describe.skipIf(!docker)("the command for the database's password", () => {
  const shell = () => {
    const env = { ...process.env };
    delete env.POSTGRES_PASSWORD;
    return env;
  };
  function stack(name: string) {
    const root = directory(`openbot-real-${name}-`);
    const compose = [
      "docker",
      "compose",
      "--project-directory",
      root,
      "--project-name",
      `openbot-${name}-${id}`,
    ];
    writeFileSync(join(root, "docker-compose.yml"), composeFile);
    cleanup.push(() =>
      sh([...compose, "--profile", "openbot", "down", "--volumes"]),
    );
    const database = (...args: string[]) =>
      Bun.spawnSync([...compose, "exec", "-T", "postgres", ...args]);
    return {
      root,
      compose,
      database,
      start: () => {
        sh([...compose, "up", "-d", "--wait", "postgres"]);
        database(
          "psql",
          "-U",
          "openbot",
          "-c",
          "create table kept as select generate_series(1, 3)",
        );
      },
      /** Compose settings of the installation's own. */
      override: (services: string) =>
        writeFileSync(
          join(root, "docker-compose.override.yml"),
          `services:\n${services}`,
        ),
      /** What the table holds for a client on the network, or that it was refused. */
      login: (password: string) => {
        const result = database(
          "sh",
          "-c",
          `PGPASSWORD=${password} exec psql -w -h "$(hostname)" -U openbot -d openbot -Atc "select count(*) from kept"`,
        );
        if (result.exitCode === 0) return result.stdout.toString().trim();
        expect(result.stderr.toString()).toContain(
          "password authentication failed",
        );
        return "refused";
      },
      password: () =>
        /^POSTGRES_PASSWORD=(.*)$/m.exec(
          readFileSync(join(root, ".env"), "utf8"),
        )?.[1] ?? "",
      command: (more: NodeJS.ProcessEnv = {}) => {
        const child = Bun.spawnSync(
          [
            process.execPath,
            "--no-env-file",
            join(import.meta.dir, "../scripts/update.ts"),
            "local",
            "database-password",
            "--root",
            root,
          ],
          {
            cwd: root,
            env: {
              ...shell(),
              COMPOSE_PROJECT_NAME: compose.at(-1),
              ...more,
            },
          },
        );
        return {
          exitCode: child.exitCode,
          said: child.stdout.toString() + child.stderr.toString(),
        };
      },
    };
  }

  test("a stack started with plain docker compose up gets its own, once", () => {
    const own = stack("plain");
    own.start();
    expect(own.login("openbot")).toBe("3");
    const first = own.command();
    expect(first.said).toContain("now has a password of its own");
    expect(first.exitCode).toBe(0);
    const password = own.password();
    expect(password).toMatch(/^[0-9a-f]{64}$/);
    expect(first.said).not.toContain(password);
    expect(own.login("openbot")).toBe("refused");
    expect(own.login(password)).toBe("3");
    const second = own.command();
    expect(second.said).toContain("already has a password of its own");
    expect(second.exitCode).toBe(0);
    expect(own.password()).toBe(password);
    expect(own.login(password)).toBe("3");
  });

  test("a server an earlier release's update started keeps getting in, also when a run is cut off", async () => {
    const own = stack("updated");
    const image = /image: (pgvector\/\S+)/.exec(composeFile)?.[1] ?? "";
    const accepted = parseReleaseManifest(structuredClone(currentFixture));
    accepted.artifacts.images.server = {
      reference: `pgvector/pgvector@${image.split("@")[1]}`,
    };
    writeFileSync(
      join(own.root, ".openbot-release.json"),
      JSON.stringify(accepted),
    );
    const port = await reservePort();
    writeFileSync(
      join(own.root, ".env"),
      `POSTGRES_PASSWORD=\nSERVER_PORT=${port}\n${MINTED_TOKENS}`,
    );
    // The server's place is taken by the database's own client, which logs in with the address the
    // real one is given.
    mkdirSync(join(own.root, ".openbot"));
    writeFileSync(
      join(own.root, "docker-compose.override.yml"),
      `services:\n  server:\n    working_dir: /\n    entrypoint: ["sh", "-c", 'psql "$$DATABASE_URL" -Atc "select count(*) from kept" && exec sleep 600']\n`,
    );
    own.start();
    // As 1.3.2's updater starts it: the release's images and identity in the environment.
    const updater = {
      ...shell(),
      IMAGE_PULL_POLICY: "missing",
      SERVER_IMAGE: accepted.artifacts.images.server.reference,
      OPENBOT_BUILD_VERSION: accepted.version,
      OPENBOT_BUILD_COMMIT: accepted.source.commit,
      OPENBOT_BUILD_DISTRIBUTION_ID: accepted.distribution.id,
      OPENBOT_BUILD_REPOSITORY: accepted.distribution.repository,
      OPENBOT_BUILD_CHANNEL: accepted.distribution.channel,
    };
    const up = (env: NodeJS.ProcessEnv) =>
      runCommand(
        [...own.compose, "up", "-d", "--no-build", "--no-deps", "server"],
        { cwd: own.root, env },
      );
    const server = () =>
      sh([...own.compose, "--profile", "openbot", "ps", "--quiet", "server"]);
    const logged = async (container: string) => {
      for (let attempt = 0; attempt < 40; attempt++) {
        const result = Bun.spawnSync(["docker", "logs", container]);
        const said = result.stdout.toString() + result.stderr.toString();
        if (said.trim()) return said.trim();
        await Bun.sleep(250);
      }
      return "";
    };

    // One started with settings the command cannot see is left as it is, and so is the database.
    await up({ ...updater, OPENBOT_BUILD_VERSION: "somebody-elses" });
    const refused = own.command();
    expect(refused.exitCode).toBe(1);
    expect(refused.said).toContain("Nothing was changed");
    expect(own.password()).toBe("");
    expect(own.login("openbot")).toBe("3");

    await up(updater);
    const before = server();
    expect(await logged(before)).toBe("3");

    // Cut off once the database has the new password and before the server does.
    await expect(
      ownDatabasePassword({
        root: own.root,
        env: { ...shell(), COMPOSE_PROJECT_NAME: own.compose.at(-1) },
        run: (command, commandOptions) => {
          if (command.includes("up") && command.at(-1) === "server")
            throw new Error("stopped here");
          return runCommand(command, commandOptions);
        },
      }),
    ).rejects.toThrow("stopped here");
    expect(server()).toBe(before);

    const finished = own.command();
    expect(finished.said).toContain("The server was started again with it");
    expect(finished.exitCode).toBe(0);
    const after = server();
    expect(after).not.toBe(before);
    expect(await logged(after)).toBe("3");
    const password = own.password();
    expect(own.login("openbot")).toBe("refused");
    expect(own.login(password)).toBe("3");
    expect(
      sh([
        "docker",
        "inspect",
        "--format",
        "{{range .Config.Env}}{{println .}}{{end}}",
        after,
      ]),
    ).toContain(`OPENBOT_BUILD_VERSION=${accepted.version}`);

    // Again: nothing left to do, and the server is left running.
    expect(own.command().said).toContain("already has a password of its own");
    expect(server()).toBe(after);
  });

  test("the login openbot is closed too when the server uses another", () => {
    const own = stack("other-login");
    own.override(
      `  server:\n    environment:\n      DATABASE_URL: postgres://app%22s%20one:\${POSTGRES_PASSWORD:-openbot}@postgres:5432/openbot\n`,
    );
    own.start();
    own.database(
      "psql",
      "-U",
      "openbot",
      "-c",
      `create role "app""s one" superuser login password 'openbot'`,
    );
    expect(own.login("openbot")).toBe("3");
    const first = own.command();
    expect(first.said).toContain("now has a password of its own");
    expect(first.exitCode).toBe(0);
    expect(own.login("openbot")).toBe("refused");
    expect(own.login(own.password())).toBe("3");
    expect(first.said).not.toContain(own.password());
    const second = own.command();
    expect(second.said).toContain("already has a password of its own");
    expect(second.exitCode).toBe(0);
    expect(own.login("openbot")).toBe("refused");
  });

  test("a server's login with no rights and a password of its own still leaves openbot closed", () => {
    const own = stack("plain-login");
    own.override(
      "  server:\n    environment:\n      DATABASE_URL: postgres://app:theirs@postgres:5432/openbot\n",
    );
    own.start();
    const admin = (sql: string, user = "openbot") =>
      expect(
        own.database("psql", "-U", user, "-d", "openbot", "-c", sql).exitCode,
      ).toBe(0);
    admin(
      "create role app login password 'theirs'; create role boss superuser login",
    );
    const first = own.command();
    expect(first.said).toContain("now has a password of its own");
    expect(first.exitCode).toBe(0);
    expect(own.login("openbot")).toBe("refused");
    expect(own.login(own.password())).toBe("3");

    // A login with no password, and then no such login at all: nothing is open.
    for (const sql of [
      "alter role openbot password null",
      "alter role openbot rename to somebody",
    ]) {
      admin(sql, "boss");
      const again = own.command();
      expect(again.said).toContain("already has a password of its own");
      expect(again.exitCode).toBe(0);
      expect(own.login("openbot")).toBe("refused");
    }
  });

  test("an openbot login that stays open is said to be, with an error", () => {
    // This database asks nobody on the network for a password.
    const own = stack("left-open");
    own.override(
      "  postgres:\n    environment:\n      POSTGRES_HOST_AUTH_METHOD: trust\n",
    );
    own.start();
    for (let run = 0; run < 2; run++) {
      const result = own.command();
      expect(result.said).toContain("still opens the database");
      expect(result.said).not.toContain("password of its own");
      expect(result.said).not.toContain(own.password());
      expect(result.exitCode).toBe(1);
      expect(own.login("openbot")).toBe("3");
    }
  });

  test("a stopped server and a password only the shell has are both said", () => {
    const own = stack("stopped");
    writeFileSync(join(own.root, ".env"), MINTED_TOKENS);
    mkdirSync(join(own.root, ".openbot"));
    const image = /image: (pgvector\/\S+)/.exec(composeFile)?.[1];
    own.override(
      `  server:\n    image: ${image}\n    working_dir: /\n    entrypoint: ["sleep", "600"]\n    ports: !reset []\n`,
    );
    own.start();
    const server = ["up", "--no-start", "--no-build", "--no-deps", "server"];
    sh([...own.compose, ...server]);
    const password = "d".repeat(64);
    const result = own.command({ POSTGRES_PASSWORD: password });
    expect(result.exitCode).toBe(0);
    expect(result.said).toContain("not in .env");
    expect(result.said).not.toContain("kept in .env");
    expect(result.said).toContain("docker compose up -d server");
    expect(result.said).not.toContain(password);
    expect(own.password()).toBe("");
    expect(own.login("openbot")).toBe("refused");
    expect(own.login(password)).toBe("3");
  });

  test("a stack started with backend-images.env is started again the same way", async () => {
    const own = stack("backend-images");
    // The server's place is taken by the database's own image, at the tag that file names.
    const tag = /image: pgvector\/pgvector:([^@\s]+)@/.exec(composeFile)?.[1];
    writeFileSync(
      join(own.root, "backend-images.env"),
      `OPENBOT_BACKEND_TAG=${tag}\n`,
    );
    writeFileSync(
      join(own.root, ".env"),
      `SERVER_PORT=${await reservePort()}\nSERVER_APP_PORT=\n${MINTED_TOKENS}`,
    );
    mkdirSync(join(own.root, ".openbot"));
    own.override(
      `  server:\n    image: pgvector/pgvector:\${OPENBOT_BACKEND_TAG:-see-backend-images.env}\n    working_dir: /\n    entrypoint: ["sleep", "600"]\n`,
    );
    own.start();
    // As docs/development.md says to run Compose by hand.
    const files = ["backend-images.env", ".env"].flatMap((file) => [
      "--env-file",
      join(own.root, file),
    ]);
    const up = () =>
      runCommand(
        [
          ...own.compose,
          ...files,
          "up",
          "-d",
          "--no-build",
          "--no-deps",
          "server",
        ],
        { cwd: own.root, env: shell() },
      );
    await up();
    const server = () =>
      sh([...own.compose, "--profile", "openbot", "ps", "--quiet", "server"]);
    const before = server();
    const first = own.command();
    expect(first.said).toContain("The server was started again with it");
    expect(first.exitCode).toBe(0);
    expect(own.login("openbot")).toBe("refused");
    const after = server();
    expect(after).not.toBe(before);
    const container = (format: string) =>
      sh(["docker", "inspect", "--format", format, after]);
    expect(container("{{.Config.Image}}")).toBe(`pgvector/pgvector:${tag}`);
    expect(container("{{json .Config.Env}}")).toContain(own.password());
    // The documented command finds nothing to change.
    await up();
    expect(server()).toBe(after);
  });
});

const pgMajor = pgDump
  ? (sh(["pg_dump", "--version"]).match(/(\d+)\.\d+/)?.[1] ?? "")
  : "";
describe.skipIf(!docker || !pgDump)("host backups with real pg_dump", () => {
  test("a DATABASE_URL with an encoded password and query option backs up the named database", async () => {
    // The server's major version matches the host pg_dump, which refuses a newer server.
    const name = `fix979-pg-${id}`;
    const password = "p@ss:w/rd%#?";
    sh([
      "docker",
      "run",
      "-d",
      "--rm",
      "--name",
      name,
      "-e",
      "POSTGRES_USER=update_owner",
      "-e",
      `POSTGRES_PASSWORD=${password}`,
      "-e",
      "POSTGRES_DB=customer_data",
      "-p",
      "127.0.0.1::5432",
      `postgres:${pgMajor}-alpine`,
    ]);
    cleanup.push(() => sh(["docker", "rm", "-f", name]));
    const port = sh(["docker", "port", name, "5432/tcp"])
      .split("\n")[0]
      ?.split(":")
      .pop();
    for (let attempt = 0; ; attempt++) {
      if (
        available([
          "docker",
          "exec",
          name,
          "pg_isready",
          "-h",
          "127.0.0.1",
          "-U",
          "update_owner",
          "-d",
          "customer_data",
        ])
      )
        break;
      if (attempt > 120)
        throw new Error("throwaway Postgres never became ready");
      Bun.sleepSync(500);
    }
    sh([
      "docker",
      "exec",
      name,
      "psql",
      "-h",
      "127.0.0.1",
      "-U",
      "update_owner",
      "-d",
      "customer_data",
      "-c",
      "create table customer_records (id int); insert into customer_records values (1);",
    ]);
    const databaseUrl = `postgres://update_owner:${encodeURIComponent(password)}@127.0.0.1:${port}/customer_data?sslmode=disable`;
    const f = installation(`DATABASE_URL=${databaseUrl}\n`);
    const calls: { command: string[]; env?: NodeJS.ProcessEnv }[] = [];
    const run: CommandRunner = async (command, commandOptions) => {
      calls.push({ command: [...command], env: commandOptions.env });
      if (
        isGit(command) ||
        isComposeConfig(command) ||
        command[0] === "pg_dump" ||
        command[0] === "pg_restore"
      )
        return runCommand(command, commandOptions);
      return "";
    };
    // The process environment outranks .env for the updater, and the test job sets its own.
    const inherited = process.env.DATABASE_URL;
    process.env.DATABASE_URL = databaseUrl;
    try {
      const result = await applyLocalUpdate(options(f, "host", run));
      expect(result.phase).toBe("accepted");
      const dump = join(result.backupDirectory, "database.dump");
      expect(existsSync(dump)).toBe(true);
      expect(sh(["pg_restore", "--list", dump])).toContain("customer_records");
      for (const call of calls)
        expect(call.command.join(" ")).not.toContain(password);
      const backup = calls.find((call) => call.command[0] === "pg_dump");
      expect(backup?.env?.PGDATABASE).toBe("customer_data");
    } finally {
      if (inherited === undefined) delete process.env.DATABASE_URL;
      else process.env.DATABASE_URL = inherited;
    }
  });
});

describe.skipIf(!docker)("image migration with real Docker Compose", () => {
  beforeAll(haveRegistryImage);
  test.each([0, 7])(
    "executes the image without building and propagates migration exit %s",
    async (exitCode) => {
      const project = `fix979-migrate-${id}-${exitCode}`;
      // A release whose Compose file uses a `migrate` service: 1.0.2's own file, which is 1.0.3's too. The real file
      // says its server applies its own migrations, and is never asked to run one.
      const f = installation(
        `COMPOSE_PROJECT_NAME=${project}\nCOMPOSE_PROFILES=openbot\n`,
        readFileSync(
          join(
            import.meta.dir,
            "..",
            "desktop/src-tauri/test-fixtures/compose/docker-compose-v1.0.2.yml",
          ),
          "utf8",
        ),
      );
      const reference = sh([
        "docker",
        "image",
        "inspect",
        "--format",
        "{{index .RepoDigests 0}}",
        "registry:2",
      ]);
      f.candidate.artifacts.images.server = { reference };
      // An executable cached image and no Dockerfile in the checkout: any accidental build fails.
      // SQL/backup/server boundaries remain recorded; the actual migration CLI must reach this process.
      writeFileSync(
        join(f.root, "docker-compose.override.yml"),
        `services:\n  migrate:\n    entrypoint: ["/bin/sh"]\n    command: ${JSON.stringify(["-ec", `printf 'compose-migration-executed\\n'; exit ${exitCode}`])}\n`,
      );
      cleanup.push(() =>
        sh([
          "docker",
          "compose",
          "--project-directory",
          f.root,
          "--project-name",
          project,
          "down",
          "--volumes",
        ]),
      );
      const output = join(f.root, "migration-output.log");
      const run = imageRunner(f, [], reference, output);
      if (exitCode === 0) {
        expect((await applyLocalUpdate(options(f, "image", run))).phase).toBe(
          "accepted",
        );
      } else {
        await expect(
          applyLocalUpdate(options(f, "image", run)),
        ).rejects.toThrow(`exit ${exitCode}`);
        expect(
          JSON.parse(
            readFileSync(join(f.root, ".openbot-update-journal.json"), "utf8"),
          ).phase,
        ).toBe("recovery-required");
        expect(
          JSON.parse(
            readFileSync(join(f.root, ".openbot-release.json"), "utf8"),
          ).source.commit,
        ).toBe(f.old);
      }
      expect(readFileSync(output, "utf8")).toContain(
        "compose-migration-executed",
      );
    },
  );
});
