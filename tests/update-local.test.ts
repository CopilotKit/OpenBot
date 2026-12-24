import { afterEach, expect, setDefaultTimeout, spyOn, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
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
  applyLocalUpdate,
  assertLocalStartAllowed,
  type CommandRunner,
  type LocalUpdateOptions,
  planLocalUpdate,
  runCommand,
  unsetComputerTokens,
} from "../scripts/update-local";
import targetFixture from "../shared/fixtures/releases/candidate.json";
import currentFixture from "../shared/fixtures/releases/installed.json";
import { parseReleaseManifest } from "../shared/release-manifest";

const roots: string[] = [];
// These integration fixtures execute real Git subprocesses. Keep the watchdog finite while
// allowing the repository's one concurrent native build to occupy laptop CPU/disk.
setDefaultTimeout(20_000);
afterEach(() => {
  for (const root of roots.splice(0))
    rmSync(root, { recursive: true, force: true });
});
/** An earlier release's docker-compose.yml, as far as the updater reads the file itself. */
const EARLIER_COMPOSE = "services:\n  postgres:\n    image: postgres:17\n";
/** A release's whose server applies its own migrations and does the scheduled work itself: it says
 * so on one top-level line. It still defines `worker` and `migrate`, which the fixture's Compose
 * answers with, and nothing starts them. */
const SERVER_DOES_THE_WORK_COMPOSE = `x-openbot-scheduled-work: server\n${EARLIER_COMPOSE}`;
function fixture(
  topology: "host" | "image" = "image",
  compose: {
    installed?: string;
    candidate?: string;
    /** More of what the server is given, as Compose would resolve it. */
    serverEnvironment?: Record<string, string>;
    /** More services in the project, as Compose would resolve them. */
    services?: Record<string, unknown>;
  } = {},
) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "openbot-update-")));
  roots.push(root);
  const git = (...args: string[]) =>
    execFileSync("git", args, { cwd: root, encoding: "utf8" }).trim();
  git("init", "--quiet");
  git("config", "user.email", "update@example.test");
  git("config", "user.name", "Update fixture");
  writeFileSync(join(root, "runtime.txt"), "old runtime\n");
  writeFileSync(
    join(root, "docker-compose.yml"),
    compose.installed ?? EARLIER_COMPOSE,
  );
  git("add", ".");
  git("commit", "--quiet", "-m", "accepted");
  const old = git("rev-parse", "HEAD");
  writeFileSync(join(root, "runtime.txt"), "new runtime\n");
  writeFileSync(
    join(root, "docker-compose.yml"),
    compose.candidate ?? compose.installed ?? EARLIER_COMPOSE,
  );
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
    "ENCRYPTION_KEY=keep-this\nDATABASE_URL=postgres://openbot:openbot@localhost:5432/openbot\nTENANT_PACKAGE_DIR=../customer\n",
  );
  mkdirSync(join(root, "customer"));
  writeFileSync(join(root, "customer", "branding.json"), '{"name":"Customer"}');
  const calls: string[] = [];
  const run: CommandRunner = async (command, options) => {
    calls.push(command.join(" "));
    if (command[0] === "git" || command[0] === "tar")
      return runCommand(command, options);
    if (options.stdoutFile)
      writeFileSync(options.stdoutFile, "PGDMP fixture backup");
    // The image topology reads /release from inside the server container.
    if (command.includes("exec") && command.includes("bun"))
      return JSON.stringify({
        version: candidate.version,
        commit: candidate.source.commit,
        distributionId: candidate.distribution.id,
        repository: candidate.distribution.repository,
        channel: candidate.distribution.channel,
      });
    // What PostgreSQL stores for the password the services below are given, in its older form.
    if (command.includes("psql") && options.stdin?.includes("rolpassword"))
      return `md5${createHash("md5").update("openbotopenbot").digest("hex")}\n`;
    // The database container was made from the definition in place, unless a test says otherwise.
    if (command.includes("--hash")) return "postgres definition-in-place\n";
    if (command.some((part) => part.includes("config-hash")))
      return "definition-in-place\n";
    if (command.includes("config"))
      return JSON.stringify({
        name: "original-project",
        services: {
          postgres: {
            environment: { POSTGRES_USER: "openbot", POSTGRES_DB: "openbot" },
          },
          server: {
            image:
              options.env?.SERVER_IMAGE ??
              current.artifacts.images.server?.reference,
            environment: {
              DATABASE_URL: "postgres://openbot:openbot@postgres:5432/openbot",
              ...compose.serverEnvironment,
            },
          },
          ...compose.services,
          worker: {
            image:
              options.env?.SERVER_IMAGE ??
              current.artifacts.images.server?.reference,
            environment: {
              DATABASE_URL: "postgres://openbot:openbot@postgres:5432/openbot",
            },
          },
          migrate: {
            image:
              options.env?.SERVER_IMAGE ??
              current.artifacts.images.server?.reference,
            environment: {
              DATABASE_URL: "postgres://openbot:openbot@postgres:5432/openbot",
            },
          },
        },
        volumes: {
          "postgres-data": { name: "original-project_postgres-data" },
        },
      });
    if (command.includes("inspect"))
      if (command.includes("{{.State.Running}}")) return "true\n";
    if (command.includes("inspect"))
      return `${candidate.artifacts.images.server?.reference}\n`;
    if (command.includes("ps")) return "fixture-container\n";
    return "";
  };
  const options: LocalUpdateOptions = {
    root,
    candidate,
    policy: {
      distributionId: "acme.openbot",
      repository: "acme/openbot",
      channel: "stable",
    },
    topology,
    backupDirectory: join(root, "backups"),
    acknowledgeInterruption: true,
    run,
    probe: async (url) =>
      url.endsWith("/release")
        ? {
            version: candidate.version,
            commit: candidate.source.commit,
            distributionId: candidate.distribution.id,
            repository: candidate.distribution.repository,
            channel: candidate.distribution.channel,
          }
        : { status: "ok" },
  };
  return { root, git, old, target, candidate, current, calls, run, options };
}

test("local plan detects committed baseline divergence without touching the checkout", async () => {
  const f = fixture();
  writeFileSync(join(f.root, "runtime.txt"), "customer core change\n");
  f.git("commit", "--quiet", "-am", "customer customization");
  const before = f.git("rev-parse", "HEAD");
  const plan = await planLocalUpdate(f.options);
  expect(plan.allowed).toBe(false);
  expect(plan.reasons.join(" ")).toContain("baseline");
  expect(f.git("rev-parse", "HEAD")).toBe(before);
  expect(f.calls.some((c) => c.includes(" stop "))).toBe(false);
});

test("image apply preserves customer files and project identity and accepts only after readiness", async () => {
  const f = fixture();
  const env = readFileSync(join(f.root, ".env"), "utf8");
  const result = await applyLocalUpdate(f.options);
  expect(result.phase).toBe("accepted");
  expect(f.git("rev-parse", "HEAD")).toBe(f.target);
  expect(readFileSync(join(f.root, ".env"), "utf8")).toBe(env);
  expect(readFileSync(join(f.root, "customer", "branding.json"), "utf8")).toBe(
    '{"name":"Customer"}',
  );
  expect(
    JSON.parse(readFileSync(join(f.root, ".openbot-release.json"), "utf8"))
      .version,
  ).toBe("v0.3.0");
  const stop = f.calls.findIndex(
    (c) => c.includes("stop") && c.includes("worker"),
  );
  const dump = f.calls.findIndex((c) => c.includes("pg_dump"));
  const migrate = f.calls.findIndex(
    (c) => c.includes("--exit-code-from") && c.includes("migrate"),
  );
  expect(stop).toBeGreaterThan(-1);
  expect(dump).toBeGreaterThan(stop);
  expect(migrate).toBeGreaterThan(dump);
  expect(
    f.calls.some(
      (c) =>
        c.includes("--volumes") ||
        c.includes("pkill") ||
        c.includes("scripts/start.sh"),
    ),
  ).toBe(false);
});

test("migration failure keeps accepted metadata and durable recovery evidence", async () => {
  const f = fixture();
  const run: CommandRunner = async (command, options) => {
    if (command.includes("--exit-code-from") && command.includes("migrate"))
      throw new Error("guarded migration refused divergent history");
    return f.run(command, options);
  };
  await expect(applyLocalUpdate({ ...f.options, run })).rejects.toThrow(
    "migration",
  );
  expect(
    JSON.parse(readFileSync(join(f.root, ".openbot-release.json"), "utf8"))
      .version,
  ).toBe("v0.2.0");
  const journal = JSON.parse(
    readFileSync(join(f.root, ".openbot-update-journal.json"), "utf8"),
  );
  expect(journal.phase).toBe("recovery-required");
  expect(journal.databaseMayHaveChanged).toBe(true);
  expect(f.calls.some((c) => c.includes("reset --hard"))).toBe(false);
  expect((await planLocalUpdate(f.options)).allowed).toBe(false);
});

test("an interrupted operation blocks another apply without starting containers", async () => {
  const f = fixture();
  writeFileSync(
    join(f.root, ".openbot-update-journal.json"),
    JSON.stringify({ phase: "migrating", databaseMayHaveChanged: true }),
  );
  await expect(applyLocalUpdate(f.options)).rejects.toThrow("interrupted");
  expect(f.git("rev-parse", "HEAD")).toBe(f.old);
  expect(f.calls.some((c) => c.includes(" stop "))).toBe(false);
});

test("host apply installs source, runs the image's guarded migration and restarts the host topology", async () => {
  const f = fixture("host");
  await applyLocalUpdate(f.options);
  expect(f.calls.some((c) => c.includes("scripts/start.sh"))).toBe(true);
  // The server's own migrations, from its image, as the image topology runs them.
  expect(
    f.calls.some(
      (c) => c.includes("--exit-code-from") && c.includes("migrate"),
    ),
  ).toBe(true);
  expect(
    f.calls.some((c) => c.includes("up") && c.includes("server worker")),
  ).toBe(false);
});

/** docker-compose.yml publishes no database port, so host tools cannot reach the bundled database. */
test("a host update backs the bundled database up in its container, unless its port is published", async () => {
  const bundled = fixture("host");
  await applyLocalUpdate(bundled.options);
  const backup = bundled.calls.filter((c) => /pg_dump|pg_restore/.test(c));
  expect(backup.length).toBe(2);
  for (const call of backup) expect(call).toContain("exec -T postgres");

  // An earlier release, or somebody's own override, publishes it: the host's tools, as before.
  const published = fixture("host");
  const run: CommandRunner = async (command, options) => {
    const output = await published.run(command, options);
    if (!command.includes("config")) return output;
    const configuration = JSON.parse(output);
    configuration.services.postgres.ports = [
      { host_ip: "127.0.0.1", published: "5432", target: 5432 },
    ];
    return JSON.stringify(configuration);
  };
  await applyLocalUpdate({ ...published.options, run });
  expect(published.calls).toContain("pg_dump --format=custom");
});

const makesDatabase = (call: string) => call.endsWith(" --wait postgres");

test("an image update makes the database container again only when its definition changed, after the backup and before the server starts", async () => {
  const unchanged = fixture();
  await applyLocalUpdate(unchanged.options);
  expect(unchanged.calls.some(makesDatabase)).toBe(false);

  const f = fixture();
  const run: CommandRunner = async (command, options) =>
    command.some((part) => part.includes("config-hash"))
      ? "an-earlier-definition\n"
      : f.run(command, options);
  const result = await applyLocalUpdate({ ...f.options, run });
  expect(result.phase).toBe("accepted");
  const made = f.calls.findIndex(makesDatabase);
  expect(made).toBeGreaterThan(
    f.calls.findIndex((c) => c.includes("pg_restore --list")),
  );
  expect(made).toBeLessThan(
    f.calls.findIndex((c) => c.includes("up -d") && c.includes("server")),
  );
});

test("a database container that cannot be made again leaves the previous release running", async () => {
  const f = fixture();
  let refused = false;
  const run: CommandRunner = async (command, options) => {
    if (command.some((part) => part.includes("config-hash")))
      return "an-earlier-definition\n";
    const output = await f.run(command, options);
    if (makesDatabase(command.join(" ")) && !refused) {
      refused = true;
      throw new Error("container is unhealthy");
    }
    return output;
  };
  await expect(applyLocalUpdate({ ...f.options, run })).rejects.toThrow(
    "the previous release is running again",
  );
  expect(f.git("rev-parse", "HEAD")).toBe(f.old);
  expect(f.calls.filter(makesDatabase).length).toBe(2);
  expect(f.calls.at(-1)).toEndWith(" start server worker");
  // Nothing migrated, so the same update can be applied again.
  expect((await planLocalUpdate(f.options)).allowed).toBe(true);
});

test("running host services cause an actionable refusal before mutation", async () => {
  const f = fixture("host");
  const run: CommandRunner = async (command, options) =>
    command[0] === "lsof" ? "4242\n" : f.run(command, options);
  const plan = await planLocalUpdate({ ...f.options, run });
  expect(plan.allowed).toBe(false);
  expect(plan.reasons.join(" ")).toContain("Stop");
  expect(f.git("rev-parse", "HEAD")).toBe(f.old);
});

test("target Compose volume or database changes refuse before stopping existing services", async () => {
  const f = fixture();
  const run: CommandRunner = async (command, options) => {
    const result = await f.run(command, options);
    if (command.includes("--file"))
      return result.replace(
        "original-project_postgres-data",
        "different-database-volume",
      );
    return result;
  };
  const plan = await planLocalUpdate({ ...f.options, run });
  expect(plan.allowed).toBe(false);
  expect(plan.reasons.join(" ")).toContain("identities");
  expect(f.calls.some((command) => command.includes("stop"))).toBe(false);
});

test("a ready server reporting the wrong release is never accepted", async () => {
  const f = fixture();
  const run: CommandRunner = async (command, options) =>
    command.includes("exec") && command.includes("bun")
      ? JSON.stringify({ version: "wrong-version" })
      : f.run(command, options);
  await expect(
    applyLocalUpdate({
      ...f.options,
      run,
      timeoutSeconds: 1,
      probe: async () => ({ status: "ok", version: "wrong-version" }),
    }),
  ).rejects.toThrow("ready");
  expect(
    JSON.parse(readFileSync(join(f.root, ".openbot-release.json"), "utf8"))
      .version,
  ).toBe("v0.2.0");
});

test("manual startup refuses an interrupted journal while the exact update operation may start", () => {
  const f = fixture();
  writeFileSync(
    join(f.root, ".openbot-update-journal.json"),
    JSON.stringify({ phase: "starting", operation: "this-operation" }),
  );
  expect(() => assertLocalStartAllowed(f.root)).toThrow("recovery");
  expect(() => assertLocalStartAllowed(f.root, "another-operation")).toThrow(
    "recovery",
  );
  expect(() => assertLocalStartAllowed(f.root, "this-operation")).not.toThrow();
});

test("binary subprocess backups stream to disk and close without hanging", () => {
  const f = fixture();
  const output = join(f.root, "binary.dump");
  const program = `import {runCommand} from ${JSON.stringify(join(import.meta.dir, "../scripts/update-local.ts"))}; await runCommand([process.execPath,"-e","process.stdout.write(Buffer.from([0,255,1,128,10]))"],{cwd:${JSON.stringify(f.root)},stdoutFile:${JSON.stringify(output)}});`;
  execFileSync(process.execPath, ["-e", program], {
    cwd: f.root,
    timeout: 2000,
  });
  expect([...readFileSync(output)]).toEqual([0, 255, 1, 128, 10]);
});

test("failed host readiness stops only candidate processes whose cwd belongs to this root", async () => {
  const f = fixture("host");
  let started = false;
  const run: CommandRunner = async (command, options) => {
    const output = await f.run(command, options);
    if (command[0] === "bash") started = true;
    if (started && command[0] === "lsof")
      return command.includes("-p") ? `n${join(f.root, "server")}\n` : "4242\n";
    return output;
  };
  await expect(
    applyLocalUpdate({
      ...f.options,
      run,
      timeoutSeconds: 1,
      probe: async () => ({ status: "ok", version: "wrong" }),
    }),
  ).rejects.toThrow("ready");
  expect(f.calls.some((command) => command === "kill -TERM 4242")).toBe(true);
  expect(f.calls.some((command) => command.includes("pkill"))).toBe(false);
});

test("an absent worker cannot be accepted just because the server is ready", async () => {
  const f = fixture();
  const run: CommandRunner = async (command, options) => {
    if (command.includes("ps"))
      return command.includes("worker") && !command.includes("server")
        ? ""
        : "fixture-server\n";
    return f.run(command, options);
  };
  await expect(applyLocalUpdate({ ...f.options, run })).rejects.toThrow(
    "worker",
  );
  expect(
    JSON.parse(readFileSync(join(f.root, ".openbot-release.json"), "utf8"))
      .version,
  ).toBe("v0.2.0");
});

test.each([
  "postgres://openbot:openbot@postgres:5432/customer_db",
  "postgres://customer_user:openbot@postgres:5432/openbot",
  "postgres://openbot:openbot@postgres:5432/openbot?dbname=customer_db",
])(
  "bundled backup target mismatch refuses before stopping services: %s",
  async (databaseUrl) => {
    const f = fixture();
    const run: CommandRunner = async (command, options) => {
      const output = await f.run(command, options);
      return command.includes("config")
        ? output.replaceAll(
            "postgres://openbot:openbot@postgres:5432/openbot",
            databaseUrl,
          )
        : output;
    };
    await expect(applyLocalUpdate({ ...f.options, run })).rejects.toThrow(
      "backup",
    );
    expect(
      f.calls.some(
        (command) => command.includes(" stop ") || command.includes("pg_dump"),
      ),
    ).toBe(false);
    expect(f.git("rev-parse", "HEAD")).toBe(f.old);
  },
);

test.each([
  ["image", ["backup", "migration", "pull", "start"]],
  ["host", ["backup", "install", "migration", "start"]],
] as const)(
  "%s apply runs its long steps to completion with no kill deadline",
  async (topology, expected) => {
    const f = fixture(topology);
    const long: [string, (command: readonly string[]) => boolean][] = [
      ["pull", (c) => c.includes("pull")],
      ["backup", (c) => c.some((part) => part.includes("pg_dump"))],
      [
        "migration",
        (c) =>
          c.includes("scripts/migrate.ts") ||
          (c.includes("--exit-code-from") && c.includes("migrate")),
      ],
      ["install", (c) => c[0] === "bun" && c[1] === "install"],
      ["start", (c) => c.includes("scripts/start.sh") || c.includes("up")],
    ];
    const spawn = spyOn(Bun, "spawn");
    const deadlines: Record<string, unknown> = {};
    const run: CommandRunner = async (command, options) => {
      const step = long.find(([, matches]) => matches(command))?.[0];
      if (!step) return f.run(command, options);
      // The real runner, with the options this step gets, on a stand-in command.
      await runCommand(
        ["sh", "-c", options.stdoutFile ? "printf PGDMP" : "true"],
        options,
      );
      deadlines[step] = (
        spawn.mock.lastCall?.[1] as { timeout?: number } | undefined
      )?.timeout;
      return "";
    };
    try {
      expect((await applyLocalUpdate({ ...f.options, run })).phase).toBe(
        "accepted",
      );
    } finally {
      spawn.mockRestore();
    }
    expect(Object.keys(deadlines).sort()).toEqual([...expected]);
    for (const step of expected)
      expect([step, deadlines[step]]).toEqual([step, undefined]);
  },
);

test("host planning allows established unrelated workers and refuses its own or unknown ownership", async () => {
  const f = fixture("host");
  const planning = (cwd: string) =>
    planLocalUpdate({
      ...f.options,
      run: async (command, options) => {
        if (command[0] === "pgrep") return "4242\n";
        if (command[0] === "lsof" && command.includes("cwd")) return cwd;
        return f.run(command, options);
      },
    });
  expect((await planning("p4242\nn/another/openbot\n")).allowed).toBe(true);
  expect((await planning(`p4242\nn${f.root}\n`)).reasons.join(" ")).toContain(
    "this installation's routine worker",
  );
  expect((await planning("p4242\n")).allowed).toBe(false);
  expect(f.calls.some((command) => command.includes(" stop "))).toBe(false);
});

/**
 * A fixture whose candidate release's server applies its own migrations and does the scheduled work
 * itself: its docker-compose.yml says so, still defines `worker` and `migrate` (the fixture's
 * Compose answers with both, whichever file it is asked about), and nothing starts them. With
 * `installedToo`, the installation is already on such a release. Otherwise the previous release
 * left one `worker` container behind, which this project's labels find.
 */
function serverDoesTheWork(
  topology: "host" | "image" = "image",
  { installedToo = false } = {},
) {
  const f = fixture(topology, {
    installed: installedToo ? SERVER_DOES_THE_WORK_COMPOSE : EARLIER_COMPOSE,
    candidate: SERVER_DOES_THE_WORK_COMPOSE,
  });
  const run: CommandRunner = async (command, options) => {
    if (command[0] === "docker" && command[1] === "ps") {
      f.calls.push(command.join(" "));
      return command.includes("label=com.docker.compose.service=worker") &&
        !installedToo
        ? "previous-worker\n"
        : "";
    }
    return f.run(command, options);
  };
  return { ...f, options: { ...f.options, run } };
}

test("image apply onto a release whose server migrates and sweeps for itself runs no migrate or worker service, and removes the previous worker's container", async () => {
  const f = serverDoesTheWork();
  const result = await applyLocalUpdate(f.options);
  expect(result.phase).toBe("accepted");

  const compose = f.calls.filter((c) => c.startsWith("docker compose "));
  // The installed file still defines the worker, so it is stopped with the server.
  const stop = f.calls.findIndex((c) =>
    c.endsWith(" stop --timeout 30 worker server"),
  );
  expect(stop).toBeGreaterThan(-1);
  // From the candidate's file on, neither name is handed to Compose again.
  expect(compose.filter((c) => c.includes(" pull "))).toEqual([
    expect.stringMatching(/ pull server$/),
  ]);
  expect(f.calls.some((c) => c.includes("--exit-code-from"))).toBe(false);
  expect(compose.filter((c) => c.includes(" up "))).toEqual([
    expect.stringMatching(/ up -d --no-build --no-deps server$/),
  ]);
  expect(compose.some((c) => / ps --quiet (worker|migrate)$/.test(c))).toBe(
    false,
  );
  // The previous release's worker container is an orphan now: removed, by this project's labels,
  // before the server starts.
  const lookup = f.calls.indexOf(
    "docker ps --all --quiet --filter label=com.docker.compose.project=original-project --filter label=com.docker.compose.service=worker",
  );
  const removal = f.calls.indexOf("docker rm --force previous-worker");
  const up = f.calls.findIndex((c) => c.includes(" up -d "));
  expect(lookup).toBeGreaterThan(stop);
  expect(removal).toBeGreaterThan(lookup);
  expect(up).toBeGreaterThan(removal);
  expect(f.calls.filter((c) => c.startsWith("docker rm "))).toHaveLength(1);
  expect(
    f.calls.some((c) => c.includes("--volumes") || c.includes(" -v")),
  ).toBe(false);
});

test("an installation already on such a release updates without ever naming migrate or worker to Compose", async () => {
  const f = serverDoesTheWork("image", { installedToo: true });
  const result = await applyLocalUpdate(f.options);
  expect(result.phase).toBe("accepted");
  for (const call of f.calls.filter((c) => c.startsWith("docker compose ")))
    expect(call).not.toMatch(/\b(migrate|worker)\b/);
  expect(f.calls.some((c) => c.endsWith(" stop --timeout 30 server"))).toBe(
    true,
  );
  expect(f.calls.some((c) => c.startsWith("docker rm "))).toBe(false);
});

test("host apply onto such a release leaves the migrations to the server that start.sh starts", async () => {
  const f = serverDoesTheWork("host");
  const result = await applyLocalUpdate(f.options);
  expect(result.phase).toBe("accepted");
  expect(f.calls.some((c) => c.includes("scripts/start.sh"))).toBe(true);
  expect(f.calls.some((c) => c.includes("--exit-code-from"))).toBe(false);
});

/** A release's Compose file with no fallback for either token, as Compose resolves it from `.env`. */
const MINTED = {
  COMPUTER_TOKEN:
    "6f1d0c5e9a7b4c2d8e3f1a0b9c8d7e6f5a4b3c2d1e0f9a8b7c6d5e4f3a2b1c0d",
  SUPERVISOR_TOKEN:
    "0d1c2b3a4f5e6d7c8b9a0f1e2d3c4b5a6f7e8d9c0b1a2f3e4d5c6b7a8f9e0d1c",
  COMPUTER_SUPERVISOR_URL: "http://supervisor:4300",
};
const COMPANION_SERVICES = {
  "agent-computer": {
    image: "ghcr.io/copilotkit/openbot:candidate",
    environment: { COMPUTER_TOKEN: MINTED.COMPUTER_TOKEN },
  },
  supervisor: {
    image: "ghcr.io/copilotkit/openbot-supervisor:candidate",
    environment: {
      COMPUTER_TOKEN: MINTED.COMPUTER_TOKEN,
      SUPERVISOR_TOKEN: MINTED.SUPERVISOR_TOKEN,
    },
  },
};

test("a server given no computer token, or a published one, is named; a minted one is not", () => {
  const server = (environment: Record<string, string>) => ({
    services: { server: { environment } },
  });
  expect(unsetComputerTokens(server(MINTED))).toEqual([]);
  // What this release's file gives a server whose .env never set them: empty.
  expect(
    unsetComputerTokens(
      server({ ...MINTED, COMPUTER_TOKEN: "", SUPERVISOR_TOKEN: "" }),
    ),
  ).toEqual(["COMPUTER_TOKEN", "SUPERVISOR_TOKEN"]);
  // What an earlier release's file fell back to.
  expect(
    unsetComputerTokens(
      server({
        ...MINTED,
        COMPUTER_TOKEN: "openbot-dev-computer-token",
        SUPERVISOR_TOKEN: "openbot-dev-supervisor-token",
      }),
    ),
  ).toEqual(["COMPUTER_TOKEN", "SUPERVISOR_TOKEN"]);
  // A server with no supervisor needs no supervisor token.
  expect(
    unsetComputerTokens(
      server({ ...MINTED, COMPUTER_SUPERVISOR_URL: "", SUPERVISOR_TOKEN: "" }),
    ),
  ).toEqual([]);
});

test("an image update whose server would run on a published computer token is refused before anything stops", async () => {
  const f = serverDoesTheWork("image", { installedToo: true });
  const published = fixture("image", {
    installed: SERVER_DOES_THE_WORK_COMPOSE,
    serverEnvironment: {
      ...MINTED,
      COMPUTER_TOKEN: "openbot-dev-computer-token",
    },
  });
  const plan = await planLocalUpdate(published.options);
  expect(plan.allowed).toBe(false);
  expect(plan.reasons.join(" ")).toContain("Set COMPUTER_TOKEN in .env");
  await expect(applyLocalUpdate(published.options)).rejects.toThrow(
    "Nothing was stopped",
  );
  expect(published.calls.some((c) => c.includes(" stop "))).toBe(false);
  expect(published.git("rev-parse", "HEAD")).toBe(published.old);
  // And one with minted tokens goes ahead.
  expect((await applyLocalUpdate(f.options)).phase).toBe("accepted");
});

test("an image update pulls and makes again the computer and the supervisor it runs, with the server", async () => {
  const f = fixture("image", {
    installed: SERVER_DOES_THE_WORK_COMPOSE,
    serverEnvironment: MINTED,
    services: COMPANION_SERVICES,
  });
  const result = await applyLocalUpdate(f.options);
  expect(result.phase).toBe("accepted");
  const compose = f.calls.filter((c) => c.startsWith("docker compose "));
  const pull = compose.findIndex((c) => c.includes(" pull "));
  const stop = compose.findIndex((c) => c.includes(" stop "));
  expect(compose[pull]).toMatch(/ pull server agent-computer supervisor$/);
  // Pulled before anything stops, so a release whose images cannot be had stops nothing.
  expect(pull).toBeLessThan(stop);
  expect(compose.filter((c) => c.includes(" up "))).toEqual([
    expect.stringMatching(
      / up -d --no-build --no-deps server agent-computer supervisor$/,
    ),
  ]);
  // Only the server is stopped first: the others keep running until Compose replaces them.
  expect(compose[stop]).toMatch(/ stop --timeout 30 server$/);
});

test("an image update leaves alone a computer or supervisor the installation does not run", async () => {
  const f = fixture("image", {
    installed: SERVER_DOES_THE_WORK_COMPOSE,
    serverEnvironment: MINTED,
    services: COMPANION_SERVICES,
  });
  const run: CommandRunner = async (command, options) => {
    if (command.includes("ps") && command.includes("supervisor")) {
      f.calls.push(command.join(" "));
      return "";
    }
    return f.run(command, options);
  };
  const result = await applyLocalUpdate({ ...f.options, run });
  expect(result.phase).toBe("accepted");
  const compose = f.calls.filter((c) => c.startsWith("docker compose "));
  expect(compose.filter((c) => c.includes(" up "))).toEqual([
    expect.stringMatching(/ up -d --no-build --no-deps server agent-computer$/),
  ]);
});
