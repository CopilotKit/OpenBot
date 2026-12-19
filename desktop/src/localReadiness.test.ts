import { expect, test } from "bun:test";
import {
  type ChatGateInput,
  chatGate,
  type LocalFailure,
  type LocalReason,
  type LocalReport,
  localFailures,
  type Shortfall,
} from "./localEvalCli";
import {
  engineTooSmallSaid,
  localReadiness,
  type ReadinessInput,
  resourcesShortSaid,
} from "./localReadiness";

const reasons: LocalReason[] = [
  "authentication-required",
  "eula-acceptance-required",
  "eula-unavailable",
  "eula-declined",
  "release-unavailable",
  "feature-disabled",
  "unsupported-platform",
  "unsupported-engine",
  "port-unavailable",
  "docker-unavailable",
  "update-recovery-required",
  "incompatible-release",
  "local-command-busy",
  "local-command-failed",
  "confirmation-required",
  "dashboard-unavailable",
  "browser-open-failed",
  "resources-short",
  "stack-lost",
  "backend-gone",
  "other-organization",
  "licence-unverified",
  "unrecognized",
];

function report(overrides: Partial<LocalReport> = {}): LocalReport {
  return {
    outcome: "completed",
    stack: null,
    reason: null,
    readiness: "unknown",
    licence: "unknown",
    licenceExpiresAt: null,
    checksPassed: false,
    ...overrides,
  };
}

function future(readiness: string, licence: string): LocalReport {
  return { ...report(), readiness, licence } as unknown as LocalReport;
}

const base: ReadinessInput = {
  runtime: "running",
  intelligence: report(),
  openBot: "connected",
  provider: "validated",
};

function hasText(said: string, slug: string): boolean {
  return said.toLowerCase().includes(slug);
}

/**
 * Box I: OpenBot's machine was made again and the backend went with the old one, so every status
 * failed and the row said "Setup stopped partway through with an error. Retry." for good. A lost
 * backend says what happened and what to do, honestly, and offers Start fresh instead of Retry.
 */
test("a lost backend says the saved data is gone and offers Start fresh", () => {
  const row = localReadiness({
    ...base,
    intelligence: report({
      outcome: "failed",
      reason: "stack-lost",
      stack: null,
    }),
  }).intelligence;
  expect(row).toEqual({
    state: "blocked",
    said: "OpenBot's saved data on this computer is gone, with your Bots and conversations. Start fresh to set OpenBot up again. Your sign-in and AI connection stay.",
    action: "start-fresh",
  });
});

/**
 * A Mac on Docker Desktop, Desktop 1.1.2: a prune of stopped containers removed the backend's node,
 * and every status failed as on box I. OpenBot's own database was still there, so the row says that
 * only the backend's data went, and what stays.
 */
test("a backend whose node was removed says what went and what stays, and offers to set it up again", () => {
  const row = localReadiness({
    ...base,
    intelligence: report({
      outcome: "failed",
      reason: "backend-gone",
      stack: null,
    }),
  }).intelligence;
  expect(row).toEqual({
    state: "blocked",
    said: "Your conversations and what your Bots remember are gone from this computer. Set up again to carry on. Your Bots, settings, sign-in and AI connection stay.",
    action: "start-fresh",
  });
});

test("every reason gives a plain, non-empty sentence without its own name or Intelligence's", () => {
  for (const reason of reasons) {
    const rows = localReadiness({
      ...base,
      intelligence: report({ outcome: "blocked", reason }),
    });
    for (const row of Object.values(rows)) {
      expect(row.said.length).toBeGreaterThan(0);
      expect(row.said).not.toContain("!");
      expect(row.said).not.toContain("Intelligence");
      expect(hasText(row.said, reason)).toBe(false);
    }
    expect(rows.intelligence.state).toBe("blocked");
  }
});

test("every failure gives a plain, non-empty sentence without its own name or Intelligence's", () => {
  for (const failure of localFailures) {
    const rows = localReadiness({ ...base, intelligence: failure });
    expect(rows.intelligence.said.length).toBeGreaterThan(0);
    expect(rows.intelligence.said).not.toContain("!");
    expect(rows.intelligence.said).not.toContain("Intelligence");
    expect(hasText(rows.intelligence.said, failure)).toBe(false);
    expect(rows.intelligence.state).toBe("blocked");
  }
});

test("the reason and failure lists in this test match the source", () => {
  expect(new Set(reasons).size).toBe(23);
  expect(localFailures.length).toBe(19);
});

test("Docker reasons block the runtime when the probe has no answer", () => {
  const rows = localReadiness({
    ...base,
    runtime: "unknown",
    intelligence: report({ outcome: "blocked", reason: "docker-unavailable" }),
  });
  expect(rows.runtime).toEqual({
    state: "blocked",
    said: "OpenBot can't reach the software it runs on.",
    action: "retry",
  });
  expect(rows.intelligence.state).toBe("blocked");
  const engine = localReadiness({
    ...base,
    runtime: "unknown",
    intelligence: report({ outcome: "blocked", reason: "unsupported-engine" }),
  });
  expect(engine.runtime.said).toBe(
    "OpenBot can't run on this computer as it's set up.",
  );
  expect(engine.runtime.action).toBeUndefined();
});

test("a running probe is not overridden by the CLI", () => {
  const rows = localReadiness({
    ...base,
    intelligence: report({ outcome: "blocked", reason: "docker-unavailable" }),
  });
  expect(rows.runtime.state).toBe("ready");
});

test("runtime probe maps directly", () => {
  expect(localReadiness({ ...base, runtime: "running" }).runtime.state).toBe(
    "ready",
  );
  expect(localReadiness({ ...base, runtime: "not-running" }).runtime).toEqual({
    state: "blocked",
    said: "The software OpenBot runs on isn't running.",
    action: "retry",
  });
  expect(localReadiness({ ...base, runtime: "unknown" }).runtime.state).toBe(
    "unknown",
  );
});

test("specific wording and actions", () => {
  const said = (intelligence: ReadinessInput["intelligence"]) =>
    localReadiness({ ...base, intelligence }).intelligence;
  expect(
    said(report({ outcome: "blocked", reason: "port-unavailable" })),
  ).toEqual({
    state: "blocked",
    said: "Another app is using a network port OpenBot needs. Quit that app, then Retry.",
    action: "retry",
  });
  expect(
    said(report({ outcome: "blocked", reason: "authentication-required" })),
  ).toEqual({
    state: "blocked",
    said: "Sign in to OpenBot.",
    action: "sign-in",
  });
  expect(said("cancelled").action).toBe("retry");
  expect(said("cancelled").said).toBe(
    "Stopped at your request before it finished.",
  );
  expect(
    said(report({ outcome: "blocked", reason: "local-command-busy" })).said,
  ).toBe("OpenBot is still busy with another step. Wait a moment, then Retry.");
  expect(said("timeout")).toEqual({
    state: "blocked",
    said: "OpenBot took too long to set up, so it stopped waiting. What it already downloaded is kept, so Retry picks up from there.",
    action: "restart-intelligence",
  });
  expect(said("unexpected-exit").said).toBe(
    "Part of OpenBot stopped without saying why. Retry. If it stops again, copy the logs below.",
  );
  // A setup the CLI itself failed says so, not only that the back end could not start.
  expect(
    said(report({ outcome: "failed", reason: "local-command-failed" })).said,
  ).toBe(
    "Setup stopped partway through with an error. Retry. If it stops again, copy the logs below.",
  );
  // The CLI's resource check: which resource is short and where to raise it, on each engine.
  const short = (shortfall: Partial<Shortfall>) =>
    said(
      report({
        outcome: "failed",
        reason: "resources-short",
        shortfall: {
          podman: false,
          cpu: false,
          memory: false,
          disk: false,
          ...shortfall,
        },
      }),
    );
  expect(short({ disk: true })).toEqual({
    state: "blocked",
    said: "Docker Desktop doesn't have enough free disk space. OpenBot needs 15 GB free. Raise the disk limit in Docker Desktop > Settings > Resources, or free space in Docker, then Retry.",
    action: "retry",
  });
  expect(short({ cpu: true }).said).toBe(
    "Docker Desktop doesn't have enough CPUs. OpenBot needs 4 CPUs. Raise the CPU limit in Docker Desktop > Settings > Resources, then Retry.",
  );
  expect(short({ memory: true }).said).toBe(
    "Docker Desktop doesn't have enough memory. OpenBot needs 4 GB of free memory. Raise the memory limit in Docker Desktop > Settings > Resources to at least 6 GB, then Retry.",
  );
  expect(short({ cpu: true, memory: true, disk: true }).said).toBe(
    "Docker Desktop doesn't have enough CPUs, memory and free disk space. OpenBot needs 4 CPUs, 4 GB of free memory and 15 GB free. Raise the limits in Docker Desktop > Settings > Resources, with memory at 6 GB or more, or free space in Docker, then Retry.",
  );
  // The CLI's own figure, from its "(requires 19)": since 19 November 2026 it asks 15 GB and the
  // 5% of Docker's disk the backend keeps free, not 40 GB.
  expect(
    short({
      disk: true,
      cpus: "8",
      memoryGb: "7.6",
      diskGb: "12",
      neededGb: "19",
    }).said,
  ).toBe(
    "Docker Desktop has 12 GB of free disk space. OpenBot needs 19 GB. Raise the disk limit in Docker Desktop > Settings > Resources, or free space in Docker, then Retry.",
  );
  expect(short({ podman: true, disk: true }).said).toBe(
    "OpenBot doesn't have enough free disk space. It needs 15 GB free. Stop your Podman machine, run podman machine set --disk-size 160, start it again, then Retry.",
  );
  // With the CLI's own numbers, as `local_eval.rs` reads them from its error.
  expect(
    short({ disk: true, cpus: "9.8", memoryGb: "18.9", diskGb: "0" }).said,
  ).toBe(
    "Docker Desktop has 0 GB of free disk space. OpenBot needs 15 GB. Raise the disk limit in Docker Desktop > Settings > Resources, or free space in Docker, then Retry.",
  );
  expect(
    short({ cpu: true, cpus: "2", memoryGb: "5.2", diskGb: "51" }).said,
  ).toBe(
    "Docker Desktop has 2 CPUs. OpenBot needs 4. Raise the CPU limit in Docker Desktop > Settings > Resources, then Retry.",
  );
  // A Docker Desktop memory limit of 4 GB, which leaves its containers 2.9 GB: raising it to 4 GB
  // again can't help, so the window names a limit that works.
  expect(short({ memory: true, memoryGb: "2.9" }).said).toBe(
    "Docker Desktop has 2.9 GB of free memory. OpenBot needs 4 GB. Raise the memory limit in Docker Desktop > Settings > Resources to at least 6 GB, then Retry.",
  );
  expect(
    short({ cpu: true, disk: true, cpus: "2", memoryGb: "6", diskGb: "12" })
      .said,
  ).toBe(
    "Docker Desktop has 2 CPUs and 12 GB of free disk space. OpenBot needs 4 CPUs and 15 GB of free disk space. Raise the limits in Docker Desktop > Settings > Resources, or free space in Docker, then Retry.",
  );
  // OpenBot's own check after a start that failed (`local_eval::checked_call`), as it reports
  // each case. A nearly full disk is said as k3s's, beside what its check needs only when it is
  // below it.
  expect(
    short({
      podman: true,
      disk: true,
      diskGb: "30.5",
      nearlyFull: true,
      diskSizeGb: "1006.8",
      neededGb: "66",
      wsl: true,
      drive: "C:",
    }).said,
  ).toBe(
    "OpenBot is nearly out of disk space. It has 30.5 GB free of 1006.8 GB. It needs 66 GB. Free up space on drive C:, then Retry.",
  );
  // C: is what ran short, as `local_eval.rs` reports it after a start that failed on Windows:
  // the CLI's 15 GB, where the engine's disk grows.
  expect(
    short({
      podman: true,
      disk: true,
      diskGb: "13",
      neededGb: "15",
      wsl: true,
      drive: "C:",
      freeOnDrive: true,
    }).said,
  ).toBe(
    "This computer has 13 GB of free space on drive C:, and OpenBot needs 15 GB. Free up some space, then Retry.",
  );
  // OpenBot's machine's own disk is what ran short, and C: has room: never said as C:'s. Inside
  // it the CLI asks 15 GB and 5% of its 1006.8 GB disk.
  expect(
    short({
      podman: true,
      disk: true,
      diskGb: "10",
      neededGb: "66",
      wsl: true,
      drive: "C:",
    }).said,
  ).toBe(
    "OpenBot has 10 GB of free disk space. It needs 66 GB. Free up space on drive C:, then Retry.",
  );
  // On Windows, never `podman machine set --disk-size`: Podman refuses it for WSL machines, even
  // when WSL did not say which drive holds the disk.
  expect(short({ podman: true, disk: true, wsl: true }).said).toBe(
    "OpenBot doesn't have enough free disk space. It needs 15 GB free. Free up space on the drive OpenBot is installed on, then Retry.",
  );
  expect(
    short({
      disk: true,
      diskGb: "160",
      nearlyFull: true,
      diskSizeGb: "1827.9",
    }).said,
  ).toBe(
    "OpenBot is nearly out of disk space. Docker Desktop has 160 GB free of 1827.9 GB. Raise the disk limit in Docker Desktop > Settings > Resources, or free space in Docker, then Retry.",
  );
  expect(
    short({
      podman: true,
      disk: true,
      diskGb: "8",
      nearlyFull: true,
      diskSizeGb: "60",
    }).said,
  ).toBe(
    "OpenBot is nearly out of disk space. It has 8 GB free of 60 GB. Stop your Podman machine, run podman machine set --disk-size 160, start it again, then Retry.",
  );
  // Space was freed and k3s still says the disk is low: wait, rather than free more.
  expect(
    short({ podman: true, recovering: true, wsl: true, drive: "C:" }),
  ).toEqual({
    state: "blocked",
    said: "OpenBot is recovering from low disk space. Wait a few minutes, then Retry.",
    action: "retry",
  });
  // A back end that runs but does not answer, with OpenBot's check of its disk, and without.
  const degraded = (shortfall?: Partial<Shortfall>) =>
    said(
      report({
        readiness: "degraded",
        licence: "valid",
        ...(shortfall
          ? {
              shortfall: {
                podman: true,
                cpu: false,
                memory: false,
                disk: false,
                ...shortfall,
              },
            }
          : {}),
      }),
    );
  expect(degraded({ recovering: true, wsl: true, drive: "C:" })).toEqual({
    state: "blocked",
    said: "OpenBot is recovering from low disk space. Wait a few minutes, then Retry.",
    action: "restart-intelligence",
  });
  expect(
    degraded({
      disk: true,
      diskGb: "30.5",
      nearlyFull: true,
      diskSizeGb: "1006.8",
      wsl: true,
      drive: "C:",
    }).said,
  ).toBe(
    "OpenBot is nearly out of disk space. It has 30.5 GB free of 1006.8 GB. Free up space on drive C:, then Retry.",
  );
  expect(degraded().said).toBe(
    "OpenBot is running but not working properly. Retry to start it again.",
  );
  // The account step's check before a first setup, on Windows, as Windows F's check answered it
  // (`local-eval-terms-windows-f-short-of-disk.json`): what is free, then what is needed. With 13
  // GB free it was told "OpenBot is out of disk space" and no figure.
  expect(
    engineTooSmallSaid({
      podman: true,
      cpu: false,
      memory: false,
      disk: true,
      wsl: true,
      drive: "C:",
      diskGb: "13.2",
      freeOnDrive: true,
    }),
  ).toBe(
    "This computer has 13.2 GB of free space on drive C:, and OpenBot needs 15 GB. Free up some space, then Try again.",
  );
  // Windows G on Docker Desktop: its disk is a sparse virtual disk on C:, and C: ran short. Said
  // as C:'s, never as Docker's disk limit, which had 938.3 GB free.
  expect(
    engineTooSmallSaid({
      podman: false,
      cpu: false,
      memory: false,
      disk: true,
      drive: "C:",
      diskGb: "13.9",
      freeOnDrive: true,
    }),
  ).toBe(
    "This computer has 13.9 GB of free space on drive C:, and OpenBot needs 15 GB. Free up some space, then Try again.",
  );
  // A disk that is short is never said as out of space, measured or not.
  expect(
    engineTooSmallSaid({
      podman: true,
      cpu: false,
      memory: false,
      disk: true,
      wsl: true,
      drive: "C:",
    }),
  ).toBe(
    "OpenBot doesn't have enough free disk space. It needs 15 GB free. Free up space on drive C:, then Try again.",
  );
  // A report that does not say which is still about resources, never "partway through".
  expect(
    said(report({ outcome: "failed", reason: "resources-short" })).said,
  ).toBe(
    "Docker Desktop doesn't give OpenBot enough CPUs, memory or disk space. Raise them in Docker Desktop > Settings > Resources, then Retry.",
  );
  expect(said("unavailable").action).toBeUndefined();
  expect(said("unverified").action).toBe("repair");
  expect(said("invalid-json")).toEqual({
    state: "blocked",
    said: "OpenBot got an answer it couldn't read. Retry. If it happens again, copy the logs below.",
  });
});

test("a blocked or failed report with no reason still blocks", () => {
  for (const outcome of ["blocked", "failed"] as const) {
    const row = localReadiness({
      ...base,
      intelligence: report({ outcome, reason: null }),
    }).intelligence;
    expect(row.state).toBe("blocked");
    expect(row.action).toBe("restart-intelligence");
  }
});

test("a v1 report is unknown, never ready", () => {
  const row = localReadiness(base).intelligence;
  expect(row).toEqual({
    state: "unknown",
    said: "OpenBot started, and hasn't said yet whether it's ready.",
  });
  expect(
    localReadiness({ ...base, intelligence: null }).intelligence.state,
  ).toBe("unknown");
});

test("no v1 input ever gives an Intelligence row of ready", () => {
  const inputs: ReadinessInput["intelligence"][] = [
    null,
    ...localFailures,
    ...reasons.map((reason) => report({ outcome: "blocked", reason })),
    ...reasons.map((reason) => report({ outcome: "completed", reason })),
    report(),
    report({ outcome: "failed" }),
    report({ outcome: "blocked" }),
  ];
  for (const intelligence of inputs) {
    expect(
      localReadiness({ ...base, intelligence }).intelligence.state,
    ).not.toBe("ready");
  }
});

test("only exactly ready and valid on a completed report is ready", () => {
  expect(
    localReadiness({ ...base, intelligence: future("ready", "valid") })
      .intelligence.state,
  ).toBe("ready");
  for (const [readiness, licence] of [
    ["not-ready", "valid"],
    ["ready", "expired"],
    ["ready", "unknown"],
    ["unknown", "valid"],
    ["Ready", "valid"],
  ]) {
    expect(
      localReadiness({ ...base, intelligence: future(readiness, licence) })
        .intelligence.state,
    ).not.toBe("ready");
  }
  const failed = {
    ...future("ready", "valid"),
    outcome: "failed",
  } as LocalReport;
  expect(
    localReadiness({ ...base, intelligence: failed }).intelligence.state,
  ).not.toBe("ready");
});

test("OpenBot and provider rows", () => {
  expect(localReadiness({ ...base, openBot: "connected" }).openBot.state).toBe(
    "ready",
  );
  expect(
    localReadiness({ ...base, openBot: "not-connected" }).openBot,
  ).toMatchObject({ state: "blocked", action: "restart-openbot" });
  expect(localReadiness({ ...base, openBot: "unknown" }).openBot.state).toBe(
    "unknown",
  );
  expect(
    localReadiness({ ...base, provider: "validated" }).provider.state,
  ).toBe("ready");
  expect(
    localReadiness({ ...base, provider: "invalid" }).provider,
  ).toMatchObject({
    state: "blocked",
    said: "The AI provider rejected the key.",
  });
  expect(
    localReadiness({ ...base, provider: "unvalidated" }).provider.state,
  ).toBe("unknown");
});

test("rows are independent", () => {
  const before = localReadiness(base);
  const changed = (input: ReadinessInput) => {
    const after = localReadiness(input);
    return (Object.keys(after) as (keyof typeof after)[]).filter(
      (key) => JSON.stringify(after[key]) !== JSON.stringify(before[key]),
    );
  };
  expect(changed({ ...base, runtime: "not-running" })).toEqual(["runtime"]);
  expect(changed({ ...base, openBot: "not-connected" })).toEqual(["openBot"]);
  expect(changed({ ...base, provider: "invalid" })).toEqual(["provider"]);
  expect(changed({ ...base, intelligence: "timeout" })).toEqual([
    "intelligence",
  ]);
  expect(
    changed({
      ...base,
      intelligence: report({ outcome: "blocked", reason: "port-unavailable" }),
    }),
  ).toEqual(["intelligence"]);
});

// chatGate does not take the runtime. So the direction that holds is: if every row is ready, chat
// is open; and if chat is open, the Intelligence, OpenBot and provider rows are ready (the runtime
// row may still be unknown or blocked).
test("agrees with chatGate", () => {
  const intelligences: ChatGateInput["intelligence"][] = [
    null,
    "timeout",
    report(),
    report({ outcome: "blocked", reason: "authentication-required" }),
    future("ready", "valid"),
    future("ready", "expired"),
  ];
  const runtimes: ReadinessInput["runtime"][] = [
    "running",
    "not-running",
    "unknown",
  ];
  const openBots: ChatGateInput["openBot"][] = [
    "connected",
    "not-connected",
    "unknown",
  ];
  const providers: ChatGateInput["provider"][] = [
    "validated",
    "invalid",
    "unvalidated",
  ];
  let allReady = 0;
  for (const intelligence of intelligences)
    for (const runtime of runtimes)
      for (const openBot of openBots)
        for (const provider of providers) {
          const rows = localReadiness({
            runtime,
            intelligence,
            openBot,
            provider,
          });
          const open = chatGate({ intelligence, openBot, provider }).open;
          const every = Object.values(rows).every((r) => r.state === "ready");
          const three = [rows.intelligence, rows.openBot, rows.provider].every(
            (r) => r.state === "ready",
          );
          if (every) {
            allReady += 1;
            expect(open).toBe(true);
          }
          expect(three).toBe(open);
        }
  expect(allReady).toBe(1);
});

test("types: the failure and reason inputs are the upstream ones", () => {
  const failure: LocalFailure = "spawn";
  expect(
    localReadiness({ ...base, intelligence: failure }).intelligence.said,
  ).toBe("OpenBot couldn't run part of its own software. Retry.");
});

test("each readiness state of a valid licence has its own row", () => {
  const row = (readiness: LocalReport["readiness"]) =>
    localReadiness({
      ...base,
      intelligence: report({ readiness, licence: "valid" }),
    }).intelligence;
  expect(row("ready")).toEqual({
    state: "ready",
    said: "OpenBot is ready.",
  });
  expect(row("starting")).toEqual({
    state: "unknown",
    said: "OpenBot is starting.",
  });
  expect(row("stopped")).toEqual({
    state: "blocked",
    said: "OpenBot's services are stopped.",
    action: "start-intelligence",
  });
  expect(row("degraded")).toEqual({
    state: "blocked",
    said: "OpenBot is running but not working properly. Retry to start it again.",
    action: "restart-intelligence",
  });
  expect(row("unknown")).toEqual({
    state: "unknown",
    said: "OpenBot started, and hasn't said yet whether it's ready.",
  });
});

test("a licence that is not valid blocks a ready Intelligence", () => {
  const row = (licence: LocalReport["licence"]) =>
    localReadiness({
      ...base,
      intelligence: report({ readiness: "ready", licence }),
    }).intelligence;
  // Retry renews it (LocalIntelligence.test.tsx: an ended licence is renewed).
  expect(row("expired")).toEqual({
    state: "blocked",
    said: "Your OpenBot license has ended. Retry to renew it.",
    action: "retry",
  });
  expect(row("missing")).toEqual({
    state: "blocked",
    said: "OpenBot has no evaluation licence on this computer.",
  });
  expect(row("invalid")).toEqual({
    state: "blocked",
    said: "The evaluation licence is not valid.",
  });
  expect(row("organization-mismatch")).toEqual({
    state: "blocked",
    said: "The licence belongs to a different organization.",
  });
  expect(row("unknown").state).toBe("unknown");
});

test("a licence ending within 14 days is ready with a warning", () => {
  const now = Date.parse("2026-10-21T18:00:00Z");
  const expiring = (licenceExpiresAt: string) =>
    localReadiness({
      ...base,
      now,
      intelligence: report({
        readiness: "ready",
        licence: "valid",
        licenceExpiresAt,
      }),
    }).intelligence;
  expect(expiring("2026-10-25T18:00:00.000Z")).toEqual({
    state: "ready",
    said: "OpenBot is ready. Its license ends within 14 days. Renew it from the banner in OpenBot.",
  });
  expect(expiring("2026-11-03T18:00:00.000Z")).toMatchObject({
    state: "ready",
    said: expect.stringContaining("14 days"),
  });
  expect(expiring("2026-11-05T18:00:00.000Z")).toEqual({
    state: "ready",
    said: "OpenBot is ready.",
  });
});

/*
 * Every way the back end's setup, start or update can stop, as a person reads it. A tester could
 * not tell what "The back end's disk is nearly full. Podman has 30.5 GB free…" wanted of them. The
 * rule: what happened, then what to do, in plain words. The CLI's words, the engine and the back
 * end are for the log and the logs a person copies from the same card. A product is named only
 * where the person has to act in it: Docker Desktop's settings, or a Podman command they run.
 */
const TECHNICAL = [
  /Podman/i,
  /\bWSL\b/,
  /Windows Subsystem for Linux/i,
  /\bengines?\b/i,
  /back ?end/i,
  /\bk3[sd]\b/i,
  /\bHelm\b/,
  /kubectl/i,
  /\bCLI\b/,
  /\bCompose\b/,
  /\bcontainers?\b/i,
  /\brootful\b/i,
  /\bcluster\b/i,
  /Intelligence/,
];

/** The instructions a person follows inside Podman: the one place its name stays. */
const ACTS_IN_PODMAN =
  /Stop your Podman machine|run podman machine set(?: --[a-z-]+(?: \d+)?)+|raise them with podman machine set|your Podman machine/g;

function plain(said: string): string[] {
  const left = said.replace(ACTS_IN_PODMAN, "");
  return TECHNICAL.filter((word) => word.test(left)).map(
    (word) => `${left.match(word)?.[0]} in: ${said}`,
  );
}

test("every way setup, start or update can stop is said in plain words, with what to do", () => {
  const said: string[] = [];
  const row = (intelligence: ReadinessInput["intelligence"]) =>
    said.push(localReadiness({ ...base, intelligence }).intelligence.said);
  for (const reason of reasons)
    row(report({ outcome: "blocked", reason, stack: null }));
  for (const failure of localFailures) row(failure);
  for (const licence of [
    "expired",
    "missing",
    "invalid",
    "organization-mismatch",
  ])
    row(future("ready", licence));
  for (const readiness of [
    "ready",
    "starting",
    "stopped",
    "degraded",
    "unknown",
  ])
    row(future(readiness, "valid"));
  row(null);
  // Short of something, on Docker Desktop, on OpenBot's own Podman machine, and in WSL.
  const resources = [
    { cpu: true },
    { memory: true },
    { disk: true },
    { cpu: true, memory: true, disk: true },
    {},
  ];
  for (const engine of [
    { podman: false },
    { podman: true },
    { podman: true, wsl: true, drive: "C:" },
  ])
    for (const short of resources)
      for (const extra of [
        {},
        { cpus: "3.7", memoryGb: "2.9", diskGb: "12" },
        { nearlyFull: true, diskGb: "30.5", diskSizeGb: "1006.8" },
        { recovering: true },
      ]) {
        const shortfall = {
          cpu: false,
          memory: false,
          disk: false,
          ...engine,
          ...short,
          ...extra,
        };
        said.push(resourcesShortSaid(shortfall), engineTooSmallSaid(shortfall));
      }
  const rows = localReadiness({
    runtime: "not-running",
    intelligence: report({ reason: "unsupported-engine", outcome: "blocked" }),
    openBot: "not-connected",
    provider: "invalid",
  });
  said.push(rows.runtime.said, rows.openBot.said);
  said.push(
    localReadiness({ ...base, runtime: "unknown", intelligence: null }).runtime
      .said,
  );

  expect(said.flatMap(plain)).toEqual([]);
  // Each stop that the person can do something about says what: a Retry, a setting, a command.
  for (const sentence of said) expect(sentence).toMatch(/^[A-Z][^—]*[.]$/);
});

/*
 * A Mac updating to 1.1.0 with 7.5 GB free of 926 GB: Docker's disk showed room, the update filled
 * the Mac, and the card showed only containerd's input/output errors. The update is checked first
 * now (`local_eval::update_room`), and short of room it says what the Mac has and what the update
 * needs, and what to do.
 */
test("an update with no room says what is free and what the update needs", () => {
  const mac: Shortfall = {
    podman: false,
    cpu: false,
    memory: false,
    disk: true,
    diskGb: "7.5",
    freeOnDrive: true,
    mac: true,
    updating: true,
    neededGb: "13",
  };
  expect(resourcesShortSaid(mac)).toBe(
    "This Mac has 7.5 GB of free space, and OpenBot needs about 13 GB to update. Free up some space, then Retry.",
  );
  // Windows G's C:, under Docker Desktop's disk.
  expect(
    resourcesShortSaid({
      ...mac,
      mac: false,
      drive: "C:",
      diskGb: "11.8",
    }),
  ).toBe(
    "This computer has 11.8 GB of free space on drive C:, and OpenBot needs about 13 GB to update. Free up some space, then Retry.",
  );
  // Docker Desktop's own disk limit is what is short: raised or freed there.
  expect(
    resourcesShortSaid({
      ...mac,
      mac: false,
      freeOnDrive: false,
      diskGb: "12",
      neededGb: "16",
    }),
  ).toBe(
    "Docker Desktop has 12 GB of free disk space, and OpenBot needs about 16 GB to update. Raise the disk limit in Docker Desktop > Settings > Resources, or free space in Docker, then Retry.",
  );
  // Memory short as well: said after the disk.
  expect(resourcesShortSaid({ ...mac, memory: true })).toBe(
    "This Mac has 7.5 GB of free space, and OpenBot needs about 13 GB to update. Free up some space, then Retry. Docker Desktop doesn't have enough memory. OpenBot needs 4 GB of free memory. Raise the memory limit in Docker Desktop > Settings > Resources to at least 6 GB, then Retry.",
  );
  // A first setup on that Mac: its own disk, said as the Mac's, with the setup's 15 GB.
  expect(
    engineTooSmallSaid({
      podman: false,
      cpu: false,
      memory: false,
      disk: true,
      diskGb: "7.5",
      freeOnDrive: true,
      mac: true,
    }),
  ).toBe(
    "This Mac has 7.5 GB of free space, and OpenBot needs 15 GB. Free up some space, then Try again.",
  );
});
