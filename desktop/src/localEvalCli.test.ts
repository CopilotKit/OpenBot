import { afterEach, expect, test } from "bun:test";
import type { ChatGateInput, LocalReport } from "./localEvalCli";
import { mockModuleForThisFile } from "./moduleMock";

// Wire-format cases live with the parser in src-tauri/src/local_eval.rs. These cover the window's
// side: the command it invokes, how failures arrive, and the chat gate.

type Invoke = (command: string, args?: unknown) => Promise<unknown>;

let invokeCalls: Array<{ command: string; args?: unknown }> = [];
let invokeHandler: Invoke = async () => {
  throw new Error("invoke handler was not installed");
};

await mockModuleForThisFile("@tauri-apps/api/core", () => ({
  invoke: (command: string, args?: unknown) => {
    invokeCalls.push({ command, args });
    return invokeHandler(command, args);
  },
}));

const {
  cancelLocalEval,
  chatGate,
  connectLocalEval,
  licenceDue,
  licenceExpiresSoon,
  localLicences,
  localReadinesses,
  intelligenceStopFailed,
  intelligenceStopProblem,
  listLocalEval,
  LocalEvalError,
  runLocalEval,
  splitStopFailure,
} = await import("./localEvalCli");

afterEach(() => {
  invokeCalls = [];
});

function report(overrides: Partial<LocalReport> = {}): LocalReport {
  return {
    outcome: "completed",
    stack: {
      id: "local-abc123",
      installedRelease: "0.15.0",
      step: "ready",
      urls: {
        api: "http://localhost:8082",
        dashboard: "http://intelligence.localhost:8080",
        gateway: "ws://localhost:4401",
      },
      hasFailedStep: false,
      updateInProgress: false,
      unfinishedUpdate: null,
      observed: {
        running: true,
        services: [
          { name: "cpki-app-api-test", phase: "Running", ready: true },
        ],
      },
    },
    reason: null,
    readiness: "unknown",
    licence: "unknown",
    licenceExpiresAt: null,
    checksPassed: false,
    ...overrides,
  };
}

test("runs one native command named by its attempt", async () => {
  invokeHandler = async () => report();
  const { attempt, report: pending } = runLocalEval("status", "local-abc123");
  expect((await pending).outcome).toBe("completed");
  expect(invokeCalls).toEqual([
    {
      command: "run_local_eval",
      args: { attempt, action: "status", stack: "local-abc123" },
    },
    // Then a note for the log that the answer reached the window, under the same attempt.
    {
      command: "local_eval_answer_landed",
      args: { attempt, action: "status", landedAtMs: expect.any(Number) },
    },
  ]);
});

test("gives each call its own attempt", () => {
  invokeHandler = async () => report();
  const first = runLocalEval("status", "local-abc123");
  const second = runLocalEval("status", "local-abc123");
  expect(first.attempt).not.toBe(second.attempt);
});

test("passes known failure categories through", async () => {
  invokeHandler = async () => {
    throw "unavailable";
  };
  const error = await runLocalEval("start", "local-abc123").report.catch(
    (e) => e,
  );
  expect(error).toBeInstanceOf(LocalEvalError);
  expect(error.category).toBe("unavailable");
});

test("never echoes an unrecognized rejection", async () => {
  invokeHandler = async () => {
    throw "synthetic-secret-marker";
  };
  const error = await runLocalEval("status", "local-abc123").report.catch(
    (e) => e,
  );
  expect(error.category).toBe("unrecognized");
  expect(String(error.message)).not.toContain("synthetic-secret-marker");
});

test("lists recorded stacks without a stack argument", async () => {
  invokeHandler = async () => ({
    outcome: "completed",
    stacks: [report().stack],
    reason: null,
  });
  const { attempt, listing } = listLocalEval();
  expect((await listing).stacks[0].id).toBe("local-abc123");
  expect(invokeCalls).toEqual([
    { command: "list_local_eval", args: { attempt } },
  ]);
  invokeHandler = async () => {
    throw "timeout";
  };
  const error = await listLocalEval().listing.catch((e) => e);
  expect(error.category).toBe("timeout");
});

test("cancels the attempt it names", async () => {
  invokeHandler = async () => undefined;
  await cancelLocalEval("attempt-1");
  expect(invokeCalls).toEqual([
    { command: "cancel_local_eval", args: { attempt: "attempt-1" } },
  ]);
});

test("connects this installation as its own cancellable attempt", async () => {
  invokeHandler = async () => ({
    outcome: "completed",
    stack: report().stack,
    reason: null,
    conflicted: false,
  });
  const { attempt, connection } = connectLocalEval("/tmp/openbot");
  expect((await connection).outcome).toBe("completed");
  expect(invokeCalls).toEqual([
    {
      command: "connect_local_eval",
      args: { attempt, root: "/tmp/openbot" },
    },
  ]);
});

test("a connection OpenBot would not take up arrives as a Problem; CLI failures as categories", async () => {
  invokeHandler = async () => {
    throw {
      said: "A different backend was connected. OpenBot did not use it.",
    };
  };
  const problem = await connectLocalEval("/tmp/openbot").connection.catch(
    (e) => e,
  );
  expect(problem).toEqual({
    said: "A different backend was connected. OpenBot did not use it.",
  });
  invokeHandler = async () => {
    throw "timeout";
  };
  const error = await connectLocalEval("/tmp/openbot").connection.catch(
    (e) => e,
  );
  expect(error).toBeInstanceOf(LocalEvalError);
  expect(error.category).toBe("timeout");
});

test("a licence is due for renewal within 14 days of its end, and not before", () => {
  const now = Date.parse("2026-10-21T18:00:00Z");
  const expiring = (at: string | null) => report({ licenceExpiresAt: at });
  expect(licenceExpiresSoon(expiring("2026-10-25T18:00:00Z"), now)).toBe(true);
  expect(licenceExpiresSoon(expiring("2026-11-04T18:00:00Z"), now)).toBe(true);
  expect(licenceExpiresSoon(expiring("2026-11-04T18:00:01Z"), now)).toBe(false);
  expect(licenceExpiresSoon(expiring(null), now)).toBe(false);
  expect(licenceExpiresSoon(expiring("not a date"), now)).toBe(false);

  const status = (
    licence: LocalReport["licence"],
    at: string | null,
    outcome: LocalReport["outcome"] = "completed",
  ) => report({ outcome, licence, licenceExpiresAt: at });
  expect(licenceDue(status("expired", "2026-10-20T18:00:00Z"), now)).toBe(
    "expired",
  );
  expect(licenceDue(status("valid", "2026-10-25T18:00:00Z"), now)).toBe("soon");
  expect(licenceDue(status("valid", "2026-11-20T18:00:00Z"), now)).toBeNull();
  // Only what a completed status says: a refusal's leftovers are not a licence.
  expect(licenceDue(status("expired", null, "blocked"), now)).toBeNull();
  // Not one OpenBot can renew its way out of: missing, invalid, another organization's.
  expect(licenceDue(status("invalid", null), now)).toBeNull();
});

test("the readiness and licence lists match the native enums", async () => {
  const native = await Bun.file(
    new URL("../src-tauri/src/local_eval.rs", import.meta.url),
  ).text();
  const variants = (name: string) =>
    [
      ...(native
        .match(new RegExp(`pub enum ${name} \\{([^}]*)\\}`))?.[1]
        .matchAll(/^\s{4}([A-Z][A-Za-z]*),/gm) ?? []),
    ].map(([, variant]) =>
      variant.replace(/[A-Z]/g, (c, i) => (i ? "-" : "") + c.toLowerCase()),
    );
  expect<string[]>([...localReadinesses]).toEqual(variants("Readiness"));
  expect<string[]>([...localLicences]).toEqual(variants("Licence"));
});

const good: ChatGateInput = {
  intelligence: report(),
  openBot: "connected",
  provider: "validated",
};

test("a v1 report with every service ready does not open chat", () => {
  expect(chatGate(good)).toEqual({ open: false, blockers: ["intelligence"] });
});

test("unknown, failed and missing Intelligence states all block", () => {
  for (const intelligence of [
    null,
    "unavailable" as const,
    "timeout" as const,
    report({ outcome: "blocked", reason: "authentication-required" }),
    report({ outcome: "failed", stack: null }),
  ]) {
    expect(chatGate({ ...good, intelligence }).blockers).toContain(
      "intelligence",
    );
  }
});

test("of every readiness and licence pair, only ready and valid open chat", () => {
  for (const readiness of localReadinesses)
    for (const licence of localLicences) {
      const open = chatGate({
        ...good,
        intelligence: report({ readiness, licence }),
      }).open;
      expect(open).toBe(readiness === "ready" && licence === "valid");
    }
  // Not on a report that did not complete.
  expect(
    chatGate({
      ...good,
      intelligence: report({
        outcome: "blocked",
        readiness: "ready",
        licence: "valid",
      }),
    }).open,
  ).toBe(false);
});

test("future readiness and licence values open chat only when exactly good", () => {
  const future = (readiness: string, licence: string) =>
    ({ ...report(), readiness, licence }) as unknown as LocalReport;
  expect(chatGate({ ...good, intelligence: future("ready", "valid") })).toEqual(
    { open: true, blockers: [] },
  );
  for (const [readiness, licence] of [
    ["not-ready", "valid"],
    ["ready", "expired"],
    ["ready", "unknown"],
    ["unknown", "valid"],
  ]) {
    expect(
      chatGate({ ...good, intelligence: future(readiness, licence) }).open,
    ).toBe(false);
  }
});

test("OpenBot and provider states block independently", () => {
  const ready = { ...report(), readiness: "ready", licence: "valid" };
  const intelligence = ready as unknown as LocalReport;
  expect(
    chatGate({ intelligence, openBot: "unknown", provider: "invalid" }),
  ).toEqual({ open: false, blockers: ["openbot", "provider"] });
  expect(
    chatGate({ intelligence, openBot: "not-connected", provider: "validated" })
      .blockers,
  ).toEqual(["openbot"]);
  expect(
    chatGate({ intelligence, openBot: "connected", provider: "unvalidated" })
      .blockers,
  ).toEqual(["provider"]);
});

test("the Stop failure prefix is the one the native side writes", async () => {
  const native = await Bun.file(
    new URL("../src-tauri/src/main.rs", import.meta.url),
  ).text();
  expect(native).toContain(
    `const INTELLIGENCE_STOP_FAILED: &str = "${intelligenceStopFailed}";`,
  );
  // The line a person can open under Technical details names the part, not the product.
  expect(intelligenceStopFailed).toBe("Backend stop failed: ");
  // A real native line, as Stop returns it after OpenBot's own, is still the back end's part.
  const said = native.match(
    /Err\(local_eval::Failure::Unavailable\) => \{?\s*Err\(\s*"([^"]+)"/,
  )?.[1];
  expect(said).toBe(
    "this build has no command-line tool to stop the backend OpenBot created",
  );
  const line = `${intelligenceStopFailed}${said}`;
  expect(splitStopFailure(`Compose down failed: busy\n${line}`)).toEqual({
    openBot: "Compose down failed: busy",
    intelligence: line,
  });
});

test("a Stop failure is split into OpenBot's part and Intelligence's part", () => {
  const intelligence = `${intelligenceStopFailed}the CLI timed out`;
  expect(splitStopFailure(intelligence)).toEqual({
    openBot: null,
    intelligence,
  });
  expect(
    splitStopFailure(`Compose down failed: busy\n${intelligence}`),
  ).toEqual({ openBot: "Compose down failed: busy", intelligence });
  expect(splitStopFailure("Compose down failed: busy")).toEqual({
    openBot: "Compose down failed: busy",
    intelligence: null,
  });
  // Anything that is not the native line format is OpenBot's own failure.
  expect(splitStopFailure({ said: "x" }).openBot).not.toBeNull();
  expect(intelligenceStopProblem(intelligence)).toEqual({
    said: "OpenBot stopped, but some of its services didn't. They may still be running.",
    detail: intelligence,
  });
});
