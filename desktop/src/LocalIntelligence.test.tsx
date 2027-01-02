import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { cleanup, render, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useEffect } from "react";
import type { StartOutcome } from "./LocalIntelligence";
import type { LocalConnection, LocalReport } from "./localEvalCli";
import { mockModuleForThisFile } from "./moduleMock";

type Invoke = (command: string, args?: unknown) => Promise<unknown>;

let invokeCalls: Array<{ command: string; args?: unknown }> = [];
let invokeHandler: Invoke = async () => {
  throw new Error("invoke handler was not installed");
};
/** What `local_eval_update_step` answers for the update running now, and who asked. */
let updateStep: unknown = null;
let updateStepAsked: unknown[] = [];

/** What `local_eval_steps` answers for the CLI call running now: the steps it has finished. */
let localSteps: unknown = null;
/** What the window told the log as each `run_local_eval` answer reached it. */
const answerNotes: unknown[] = [];

await mockModuleForThisFile("@tauri-apps/api/core", () => ({
  invoke: (command: string, args?: unknown) => {
    // The engine already answers here: these tests are about the CLI calls after it. Waking a
    // stopped engine is App.test.tsx's "relaunch with Docker Desktop quit".
    if (command === "wake_engine") return Promise.resolve(null);
    // Asked every second while a CLI call runs: not a step of the sequence.
    if (command === "local_eval_steps") return Promise.resolve(localSteps);
    // What the window tells the log when an answer reaches it: not a step either.
    if (command === "local_eval_answer_landed") {
      answerNotes.push(args);
      return Promise.resolve(null);
    }
    // Asking which step an update is in is not a step of the sequence either.
    if (command === "local_eval_update_step") {
      updateStepAsked.push(args);
      return Promise.resolve(updateStep);
    }
    invokeCalls.push({ command, args });
    return invokeHandler(command, args);
  },
}));

const { LocalIntelligence, LocalStatus, useLocalSequence } = await import(
  "./LocalIntelligence"
);

beforeAll(() => GlobalRegistrator.register());
afterEach(() => {
  // Unmounting cancels a running step, so clear the record after it.
  cleanup();
  invokeCalls = [];
  updateStep = null;
  updateStepAsked = [];
  localSteps = null;
  answerNotes.length = 0;
});
afterAll(() => GlobalRegistrator.unregister());

function report(overrides: Partial<LocalReport> = {}): LocalReport {
  return {
    outcome: "completed",
    stack: {
      id: "local-abc123",
      installedRelease: "0.13.14",
      step: "ready",
      urls: {
        api: "http://localhost:64770",
        dashboard: "http://cpk.localhost:64771",
        gateway: "ws://localhost:64772",
      },
      hasFailedStep: false,
      updateInProgress: false,
      unfinishedUpdate: null,
      observed: null,
    },
    reason: null,
    readiness: "unknown",
    licence: "unknown",
    licenceExpiresAt: null,
    checksPassed: false,
    ...overrides,
  };
}

const ready = report({ readiness: "ready", licence: "valid" });
const starting = report({ readiness: "starting", licence: "valid" });

function connection(overrides: Partial<LocalConnection> = {}): LocalConnection {
  return {
    outcome: "completed",
    stack: report().stack,
    reason: null,
    conflicted: false,
    ...overrides,
  };
}

const startableUrls = {
  apiUrl: "http://localhost:64770",
  gatewayWsUrl: "ws://localhost:64772",
};

const blockedOnTerms = report({
  outcome: "blocked",
  stack: null,
  reason: "eula-acceptance-required",
});

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((done, fail) => {
    resolve = done;
    reject = fail;
  });
  return { promise, resolve, reject };
}

type Startable = { apiUrl: string; gatewayWsUrl: string; notice?: string };

type Props = {
  offerStart?: boolean;
  open?: import("./SetupProgress").Progress[];
  stack?: string | null;
  connected?: boolean;
  /** Gives the go-ahead on arrival. Without it, Start OpenBot does. */
  auto?: boolean;
  /** Runs up to ready on arrival, without the go-ahead, under its status line. */
  prepare?: boolean;
  /** Shows the status card another screen shows, whatever runs. */
  status?: boolean;
  onStart?: (startable: Startable) => Promise<StartOutcome>;
  onForgotten?: () => void;
  installAgain?: () => Promise<boolean>;
  pollDelays?: number[];
  roomEveryMs?: number;
  /** What Docker Desktop's window wants meanwhile (`handOffNow`), as the window passes it. */
  handOff?: string | null;
};

/** The window's part: it holds the sequence, and a screen shows it. */
function Holder(props: Props) {
  const sequence = useLocalSequence({
    root: "/tmp/openbot",
    stack: props.stack ?? null,
    connected: props.connected ?? false,
    onStart: props.onStart ?? (async () => "started"),
    onForgotten: props.onForgotten,
    installAgain: props.installAgain,
    pollDelays: props.pollDelays ?? [0, 0, 0],
    roomEveryMs: props.roomEveryMs,
  });
  // biome-ignore lint/correctness/useExhaustiveDependencies: once, on arrival.
  useEffect(() => {
    if (props.prepare) sequence.prepare();
    else if (props.auto ?? true) sequence.start();
  }, []);
  return (
    <>
      {(props.prepare || props.status) && <LocalStatus sequence={sequence} />}
      <LocalIntelligence
        sequence={sequence}
        offerStart={props.offerStart ?? true}
        handOff={props.handOff}
        open={props.open}
      />
    </>
  );
}

function view(props: Props = {}) {
  return render(<Holder {...props} />);
}

/** Answers each command from its own queue; the last answer repeats. */
function answers(queues: Record<string, unknown[]>): Invoke {
  return async (command) => {
    const queue = queues[command];
    if (!queue) throw new Error(`unexpected ${command}`);
    const next = queue.length > 1 ? queue.shift() : queue[0];
    if (next instanceof Error) throw next;
    return next;
  };
}

function statusCalls() {
  return invokeCalls.filter(
    (call) =>
      call.command === "run_local_eval" &&
      (call.args as { action: string }).action === "status",
  );
}

/** The steps the sequence ran. Asking how far a download has got is not one. */
/** The step's calls, in order. Not the download poll, nor what it tells the log. */
function commands() {
  return invokeCalls
    .filter(
      (call) =>
        call.command !== "local_eval_download" &&
        call.command !== "back_end_wait_ended",
    )
    .map((call) =>
      call.command === "run_local_eval"
        ? `${call.command}:${(call.args as { action: string }).action}`
        : call.command,
    );
}

function row(screen: ReturnType<typeof view>, name: string) {
  return screen.getByRole("listitem", { name });
}

/** The Start's one journey: what is happening now, how far along, and any download's measure. */
function journeyOf(screen: ReturnType<typeof view>) {
  return screen.getByRole("region", { name: "How far along" });
}

/** The journey is the only current operation; completed rows are quiet milestones. */
function expectJourneyOnly(screen: ReturnType<typeof view>, name: string) {
  expect(screen.queryByRole("listitem", { name })).toBeNull();
  expect(journeyOf(screen).querySelector(".step-spinner")).not.toBeNull();
  const local = screen.getByRole("region", {
    name: "OpenBot on this computer",
  });
  expect(local.querySelectorAll(".step-spinner")).toHaveLength(1);
  expect(local.querySelectorAll(".step-current")).toHaveLength(0);
}

const SETUP = "Setting up OpenBot";
const CONNECT = "Connecting OpenBot";
const WAIT = "Getting OpenBot ready";
const START = "Opening OpenBot";

test("the whole sequence runs by itself: set up, connect, wait for ready and valid, start", async () => {
  invokeHandler = answers({
    set_up_local_eval: [report()],
    connect_local_eval: [connection()],
    run_local_eval: [starting, starting, ready],
  });
  const started: Startable[] = [];
  const screen = view({
    onStart: async (startable) => {
      started.push(startable);
      return "started";
    },
  });
  await waitFor(() => expect(started).toEqual([startableUrls]));
  expect(commands()).toEqual([
    "set_up_local_eval",
    "connect_local_eval",
    "run_local_eval:status",
    "run_local_eval:status",
    "run_local_eval:status",
  ]);
  // Each answer that reaches the window is noted for the log, under its own call (`answerLanded`).
  const asked = invokeCalls
    .filter((call) => call.command === "run_local_eval")
    .map((call) => (call.args as { attempt: string }).attempt);
  await waitFor(() =>
    expect(
      answerNotes.map((note) => (note as { attempt: string }).attempt),
    ).toEqual(asked),
  );
  expect(answerNotes[0]).toMatchObject({ action: "status" });
  expect(typeof (answerNotes[0] as { landedAtMs: unknown }).landedAtMs).toBe(
    "number",
  );
  expect(
    invokeCalls.find((call) => call.command === "set_up_local_eval")?.args,
  ).toMatchObject({ root: "/tmp/openbot" });
  expect(
    invokeCalls.find((call) => call.command === "connect_local_eval")?.args,
  ).toMatchObject({ root: "/tmp/openbot" });
  for (const name of [SETUP, CONNECT, WAIT, START]) {
    expect(row(screen, name).textContent).toContain("Complete");
  }
  // Nothing to press: the installation is the consent.
  expect(screen.queryByRole("button", { name: /Connect/ })).toBeNull();
});

test("the journey is the sole current operation above completed milestones and Cancel still recovers", async () => {
  const connecting = deferred<LocalConnection>();
  invokeHandler = answers({
    set_up_local_eval: [report()],
    connect_local_eval: [connecting.promise],
    local_eval_download: [null],
    cancel_local_eval: [null],
  });
  const screen = view();
  await waitFor(() =>
    expect(row(screen, SETUP).textContent).toContain("Complete"),
  );
  expectJourneyOnly(screen, CONNECT);
  const milestones = screen.getByRole("list", { name: "Setup progress" });
  expect(milestones.classList.contains("setup-milestones")).toBe(true);
  expect(within(milestones).getAllByRole("listitem")).toEqual([
    row(screen, SETUP),
  ]);
  expect(screen.getAllByRole("progressbar")).toHaveLength(1);
  await userEvent.click(screen.getByRole("button", { name: "Cancel" }));
  await waitFor(() =>
    expect(screen.queryByRole("region", { name: "How far along" })).toBeNull(),
  );
  const stopped = row(screen, CONNECT);
  expect(
    stopped.parentElement?.classList.contains("setup-progress-focus"),
  ).toBe(true);
  expect(stopped.parentElement?.firstElementChild).toBe(stopped);
  await userEvent.click(screen.getByRole("button", { name: "Retry" }));
  await waitFor(() =>
    expect(
      commands().filter((command) => command === "connect_local_eval"),
    ).toHaveLength(2),
  );
  expectJourneyOnly(screen, CONNECT);
});

test("release reassurance stays below completed milestones when the update begins", async () => {
  invokeHandler = answers({ run_local_eval: [ready] });
  const opening = deferred<StartOutcome>();
  const props: Props = {
    stack: "local-abc123",
    connected: true,
    onStart: () => opening.promise,
  };
  const screen = view(props);
  await screen.findByText(
    "You can't cancel this last step. Stopping it partway could leave OpenBot half started.",
  );
  expectJourneyOnly(screen, START);
  const milestones = row(screen, SETUP).parentElement;
  const above = milestones?.previousElementSibling;
  screen.rerender(
    <Holder
      {...props}
      open={[
        {
          step: "release",
          ok: true,
          running: true,
          detail: "Updating OpenBot.",
        },
      ]}
    />,
  );
  const reassurance = screen.getByText(
    "Updating OpenBot. Your Bots, sign-ins and data stay as they are.",
  );
  expect(row(screen, SETUP).parentElement).toBe(milestones);
  expect(milestones?.previousElementSibling === above).toBe(true);
  expect(milestones?.nextElementSibling === reassurance).toBe(true);
  expectJourneyOnly(screen, START);
  expect(screen.queryByRole("button", { name: "Cancel" })).toBeNull();
  expect(
    screen.getByText(
      "You can't cancel this last step. Stopping it partway could leave the update half done.",
    ),
  ).toBeTruthy();
});

/**
 * The Windows fresh-install probe: "Setting up OpenBot · In progress" said nothing while ~690 MB of
 * back-end images came down, and the person waited behind the AI screen with nothing either. A
 * first setup's download now shows on the screen in front of it while it runs there, with the bar
 * Install shows, and on Start as the journey's own step: one bar, which the download moves, and
 * its measure under it. The setup's row has no bar of its own.
 */
test("a first setup shows its download on the journey and on the screen in front of it", async () => {
  const settingUp = deferred<LocalReport>();
  let arrived: { done: number; total: number } | null = null;
  invokeHandler = async (command) => {
    if (command === "cancel_local_eval") return null;
    if (command === "local_eval_download") return arrived;
    if (command === "set_up_local_eval") return settingUp.promise;
    throw new Error(`unexpected ${command}`);
  };
  const screen = view({ prepare: true });
  await waitFor(() => expect(journeyOf(screen)).toBeTruthy());
  expectJourneyOnly(screen, SETUP);
  arrived = { done: 245_000_000, total: 690_000_000 };
  await waitFor(
    () =>
      expect(journeyOf(screen).textContent).toContain("245.0 MB of 690.0 MB"),
    { timeout: 3_000 },
  );
  const journey = within(journeyOf(screen));
  expect(journey.getByText("Downloading the rest of OpenBot")).toBeTruthy();
  // One bar on Start; the screen in front keeps its separate download below.
  expectJourneyOnly(screen, SETUP);
  // The screen in front (Install, or Connect your AI) shows the same download while it runs.
  const behind = within(screen.getByRole("list", { name: "OpenBot download" }));
  expect(
    behind.getByRole("listitem", { name: "Downloading the rest of OpenBot" })
      .textContent,
  ).toContain("245.0 MB of 690.0 MB");
  expect(
    Number(
      behind
        .getByRole("progressbar", { name: "Download progress" })
        .getAttribute("value"),
    ),
  ).toBeCloseTo(245 / 690, 3);
  // It asked about the setup's own call.
  const setup = invokeCalls.find(
    (call) => call.command === "set_up_local_eval",
  );
  expect(
    invokeCalls.find((call) => call.command === "local_eval_download")?.args,
  ).toEqual({
    attempt: (setup?.args as { attempt?: string } | undefined)?.attempt,
  });
  // Downloaded: its measure and the front screen's row go, and the setup carries on.
  arrived = null;
  await waitFor(
    () => expect(journeyOf(screen).textContent).not.toContain("MB"),
    { timeout: 3_000 },
  );
  expect(
    screen.queryByRole("progressbar", { name: "Download progress" }),
  ).toBeNull();
  expect(screen.queryByRole("list", { name: "OpenBot download" })).toBeNull();
});

test("a recorded, connected stack skips straight to waiting", async () => {
  invokeHandler = answers({ run_local_eval: [ready] });
  const started: Startable[] = [];
  view({
    stack: "local-abc123",
    connected: true,
    onStart: async (startable) => {
      started.push(startable);
      return "started";
    },
  });
  await waitFor(() => expect(started).toEqual([startableUrls]));
  expect(commands()).toEqual(["run_local_eval:status"]);
  expect(statusCalls()[0]?.args).toMatchObject({ stack: "local-abc123" });
});

/** A ready stack an older app set up on rc.8, which this app's CLI would install as rc.9. */
function onRelease(installedRelease: string, updateTo: string | null) {
  const base = report({ readiness: "ready", licence: "valid", updateTo });
  return { ...base, stack: base.stack && { ...base.stack, installedRelease } };
}

test("a backend an older app installed is updated to this app's release before OpenBot starts on it", async () => {
  const updating = deferred<LocalReport>();
  let calls = 0;
  invokeHandler = async (command, args) => {
    if (command === "cancel_local_eval") return null;
    const action = (args as { action: string }).action;
    if (action === "update") return updating.promise;
    calls += 1;
    return calls === 1
      ? onRelease("0.16.0-rc.8", "0.16.0-rc.9")
      : onRelease("0.16.0-rc.9", null);
  };
  const started: Startable[] = [];
  const screen = view({
    stack: "local-abc123",
    connected: true,
    onStart: async (startable) => {
      started.push(startable);
      return "started";
    },
  });
  // One plain line while it runs, on the back end's own row.
  await waitFor(() => expect(screen.getByText(UPDATING_SAID)).toBeTruthy());
  expect(started).toEqual([]);
  updating.resolve(onRelease("0.16.0-rc.9", null));
  await waitFor(() => expect(started).toEqual([startableUrls]));
  expect(commands()).toEqual([
    "run_local_eval:status",
    "run_local_eval:update",
    "run_local_eval:status",
  ]);
  expect(
    invokeCalls.find(
      (call) => (call.args as { action?: string })?.action === "update",
    )?.args,
  ).toMatchObject({ stack: "local-abc123" });
  expect(
    screen.queryByRole("listitem", { name: "Updating OpenBot's services" }),
  ).toBeNull();
});

/**
 * Found on a Mac: Quit stops the back end, so the first Start after an app update finds an rc.8
 * stack stopped. Updated while stopped, the CLI waited three minutes for services that were not
 * running and failed. It is started first, as any stopped stack is, and updated once it is up.
 */
test("a stopped backend an older app installed is started first, then updated", async () => {
  const stopped = {
    ...onRelease("0.16.0-rc.8", "0.16.0-rc.9"),
    readiness: "stopped" as const,
  };
  invokeHandler = async (command, args) => {
    if (command === "cancel_local_eval") return null;
    const action = (args as { action: string }).action;
    const done = (what: string) =>
      invokeCalls.some(
        (call) => (call.args as { action?: string })?.action === what,
      );
    if (action === "start") return report();
    if (action === "update") return onRelease("0.16.0-rc.9", null);
    if (done("update")) return onRelease("0.16.0-rc.9", null);
    return done("start") ? onRelease("0.16.0-rc.8", "0.16.0-rc.9") : stopped;
  };
  const started: Startable[] = [];
  view({
    stack: "local-abc123",
    connected: true,
    onStart: async (startable) => {
      started.push(startable);
      return "started";
    },
  });
  await waitFor(() => expect(started).toEqual([startableUrls]));
  expect(commands()).toEqual([
    "run_local_eval:status",
    "run_local_eval:start",
    "run_local_eval:status",
    "run_local_eval:update",
    "run_local_eval:status",
  ]);
});

test("a backend already on this app's release is not updated", async () => {
  invokeHandler = answers({
    run_local_eval: [onRelease("0.16.0-rc.9", null)],
  });
  const started: Startable[] = [];
  view({
    stack: "local-abc123",
    connected: true,
    onStart: async (startable) => {
      started.push(startable);
      return "started";
    },
  });
  await waitFor(() => expect(started).toEqual([startableUrls]));
  expect(commands()).toEqual(["run_local_eval:status"]);
});

test("an update that fails says so and starts OpenBot on the release the backend still has", async () => {
  for (const failed of [
    report({
      outcome: "failed",
      stack: null,
      reason: "local-command-failed",
    }),
    new Error("timeout"),
  ]) {
    let calls = 0;
    invokeHandler = async (command, args) => {
      if (command === "cancel_local_eval") return null;
      if (command === "local_eval_download") return null;
      const action = (args as { action: string }).action;
      if (action === "update") {
        if (failed instanceof Error) throw "timeout";
        return failed;
      }
      calls += 1;
      // Still rc.8, and still due: tried once in this run, not again.
      return onRelease("0.16.0-rc.8", "0.16.0-rc.9");
    };
    const started: Startable[] = [];
    const screen = view({
      stack: "local-abc123",
      connected: true,
      onStart: async (startable) => {
        started.push(startable);
        return "started";
      },
    });
    await waitFor(() => expect(started).toEqual([startableUrls]));
    expect(commands()).toEqual([
      "run_local_eval:status",
      "run_local_eval:update",
      "run_local_eval:status",
    ]);
    expect(row(screen, "Updating OpenBot's services").textContent).toContain(
      "OpenBot's services couldn't update, so they run the version they had. Your data is kept, and OpenBot tries again the next time it starts.",
    );
    expect(calls).toBe(2);
    cleanup();
    invokeCalls = [];
  }
});

/**
 * Found on Windows K, updating Desktop over a local install: the CLI refused the services' update
 * (`release_unavailable`: it could not get the release this app installs) and a red "Updating
 * OpenBot · Failed" row came up while OpenBot's own update was still running at step 4. The services
 * kept the version they had and OpenBot started on it. The row names the part, and says it as a
 * note while the Start runs and after it: nothing failed that stops OpenBot.
 */
test("a services update the CLI refuses is a note on their own row while the Start runs, never Failed", async () => {
  invokeHandler = async (command, args) => {
    if (command === "cancel_local_eval") return null;
    if (command === "local_eval_download") return null;
    const action = (args as { action: string }).action;
    if (action === "update")
      return report({
        outcome: "blocked",
        stack: null,
        reason: "release-unavailable",
      });
    return onRelease("0.16.0-rc.11", "0.16.0-rc.13");
  };
  const opening = deferred<StartOutcome>();
  const screen = view({
    stack: "local-abc123",
    connected: true,
    onStart: () => opening.promise,
  });
  const services = await screen.findByRole("listitem", {
    name: "Updating OpenBot's services",
  });
  // OpenBot's own start, its update included, is still running: the journey on its row.
  expectJourneyOnly(screen, START);
  const said =
    "OpenBot's services couldn't update, so they run the version they had. Your data is kept, and OpenBot tries again the next time it starts.";
  const isNote = () => {
    const now = row(screen, "Updating OpenBot's services");
    expect(now.querySelector(".step-status")?.textContent).toBe("Not updated");
    expect(now.querySelector(".mark.bad, .step-status.bad")).toBeNull();
    expect(now.querySelector(".detail")?.textContent).toBe(said);
  };
  isNote();
  expect(services.closest(".setup-milestones")).toBeNull();
  expect(services.closest(".setup-progress-focus")).not.toBeNull();
  expect(services.textContent).not.toContain("Failed");
  expect(
    screen.queryByRole("listitem", { name: "Updating OpenBot" }),
  ).toBeNull();
  expect(screen.container.textContent).not.toContain("Failed");
  // And once OpenBot has started on the version the services had.
  opening.resolve("started");
  await waitFor(() =>
    expect(row(screen, START).textContent).toContain("Complete"),
  );
  isNote();
  expect(screen.container.textContent).not.toContain("Failed");
});

/**
 * Found on OpenBot Desktop, 0.16.0-rc.9 to rc.10: every Start after an interrupted update failed
 * with the same generic line, while the CLI had recorded exactly where it stopped. The row now
 * says where it stopped from the record, in plain words, and that the data is kept. The step's own
 * name is the log's.
 */
test("an update that fails says the step it stopped at and that the data is kept", async () => {
  const stoppedAt = {
    ...onRelease("0.16.0-rc.9", "0.16.0-rc.10"),
    readiness: "degraded" as const,
  };
  const recorded = {
    ...stoppedAt,
    stack: stoppedAt.stack && {
      ...stoppedAt.stack,
      updateInProgress: true,
      unfinishedUpdate: {
        to: "0.16.0-rc.10",
        prepared: false,
        stoppedDownloading: false,
        failedStep: "update-quiesce",
      },
    },
  };
  let calls = 0;
  invokeHandler = async (command, args) => {
    if (command === "cancel_local_eval") return null;
    if (command === "local_eval_download") return null;
    const action = (args as { action: string }).action;
    if (action === "update")
      return report({
        outcome: "failed",
        stack: null,
        reason: "local-command-failed",
      });
    calls += 1;
    return calls === 1 ? onRelease("0.16.0-rc.9", "0.16.0-rc.10") : recorded;
  };
  const screen = view({ stack: "local-abc123", connected: true });
  await waitFor(() =>
    expect(row(screen, "Updating OpenBot's services").textContent).toContain(
      "OpenBot's services couldn't finish updating. The update stopped while pausing OpenBot's services. Your data is kept. Retry to try the update again.",
    ),
  );
});

/**
 * After an update fails, the back end with the CLI's record of it, its checks passing. `state` is
 * how far the record says the update got.
 */
function afterFailedUpdate(
  state: "prepared" | "migrating" | "migrated",
  failedStep?: string,
): LocalReport {
  const base = report({
    readiness: "degraded",
    licence: "valid",
    checksPassed: true,
    updateTo: "0.16.0-rc.13",
  });
  return {
    ...base,
    stack: base.stack && {
      ...base.stack,
      installedRelease: "0.16.0-rc.11",
      step: "bootstrapped",
      updateInProgress: true,
      unfinishedUpdate: {
        to: "0.16.0-rc.13",
        prepared: state === "prepared",
        state,
        stoppedDownloading: false,
        ...(failedStep ? { failedStep } : {}),
      },
    },
  };
}

/** Runs a Start whose update fails, over `after`, and returns the services' update row. */
async function servicesRowAfterFailedUpdate(after: LocalReport) {
  let calls = 0;
  invokeHandler = async (command, args) => {
    if (command === "cancel_local_eval") return null;
    if (command === "local_eval_download") return null;
    const action = (args as { action: string }).action;
    if (action === "update") return updateStopped;
    calls += 1;
    return calls === 1 ? onRelease("0.16.0-rc.11", "0.16.0-rc.13") : after;
  };
  const screen = view({
    stack: "local-abc123",
    connected: true,
    onStart: async () => "started",
  });
  // Stopped at Retry, or opened on the release the back end still has: either way, settled.
  await waitFor(() =>
    expect(
      screen.queryByRole("button", { name: "Retry" }) !== null ||
        row(screen, START).textContent?.includes("Complete"),
    ).toBe(true),
  );
  expect(commands()).toEqual([
    "run_local_eval:status",
    "run_local_eval:update",
    "run_local_eval:status",
  ]);
  return row(screen, "Updating OpenBot's services");
}

/**
 * Found on a Mac, rc.11 to rc.13: the CLI was stopped at `migrated`, while the new services were
 * starting, and the repair after it failed. The database was already on rc.13, yet the row said
 * the services ran the version they had. The next start finished the update.
 */
test("an update that stops after its data is updated says it didn't finish starting, not that the services run the version they had", async () => {
  for (const failedStep of [undefined, "services-wait"]) {
    const services = await servicesRowAfterFailedUpdate(
      afterFailedUpdate("migrated", failedStep),
    );
    expect(services.querySelector(".detail")?.textContent).toBe(
      "The update of OpenBot's services didn't finish starting. Your data is kept, and OpenBot finishes the update the next time it starts.",
    );
    expect(services.querySelector(".step-status")?.textContent).toBe(
      "Not finished",
    );
    expect(services.querySelector(".mark.bad, .step-status.bad")).toBeNull();
    expect(services.textContent).not.toContain("the version they had");
    cleanup();
    invokeCalls = [];
  }
});

/** Stopped part-way through updating the data: neither the version they had nor the new one. */
test("an update that stops while updating the data says it stopped part-way, not that the services run the version they had", async () => {
  const services = await servicesRowAfterFailedUpdate(
    afterFailedUpdate("migrating"),
  );
  expect(services.querySelector(".detail")?.textContent).toBe(
    "The update of OpenBot's services stopped while updating your data. Your data is kept, and OpenBot picks up the update the next time it starts.",
  );
  expect(services.querySelector(".step-status")?.textContent).toBe(
    "Not finished",
  );
  expect(services.textContent).not.toContain("the version they had");
});

/** Before any data was updated, the services do still run the version they had. */
test("an update that fails before updating the data still says the services run the version they had", async () => {
  const services = await servicesRowAfterFailedUpdate(
    afterFailedUpdate("prepared", "chart-render"),
  );
  expect(services.querySelector(".step-status")?.textContent).toBe(
    "Not updated",
  );
  expect(services.querySelector(".detail")?.textContent).toBe(
    "OpenBot's services couldn't finish updating, so they run the version they had. The update stopped while preparing the update. Your data is kept, and OpenBot tries again the next time it starts.",
  );
});

/**
 * Found on OpenBot Desktop: an update sat on "Updating the back end" for minutes with nothing
 * else on the row, while the CLI waited on its databases and Jobs (up to ten minutes each) and
 * logged nothing until each ended. The journey now says which step it is in, from the steps the
 * CLI has finished, and how long is left; the row keeps what this part is, and a part that failed
 * is said on it at once, not ten minutes later.
 */
const UPDATING_SAID = "Updating OpenBot. Your Bots and data stay as they are.";

test("a running update says what it is doing on the journey, and a failed part at once below it", async () => {
  const updating = deferred<LocalReport>();
  invokeHandler = async (command, args) => {
    if (command === "cancel_local_eval") return null;
    if (command === "local_eval_download") return null;
    const action = (args as { action: string }).action;
    if (action === "update") return updating.promise;
    return invokeCalls.some(
      (call) => (call.args as { action?: string })?.action === "update",
    )
      ? onRelease("0.16.0-rc.10", null)
      : onRelease("0.16.0-rc.9", "0.16.0-rc.10");
  };
  const screen = view({ stack: "local-abc123", connected: true });
  await waitFor(() => expect(screen.getByText(UPDATING_SAID)).toBeTruthy());
  // Waiting on its databases: everything before them finished.
  localSteps = {
    ended: [
      "release-download",
      "chart-download",
      "chart-render",
      "cluster-discovery",
      "kubeconfig",
      "runtime-identity-write",
      "image-download",
      "system-image-download",
      "system-image-tag",
      "secrets-apply",
      "update-schedules",
      "update-suspend",
      "update-quiesce",
      "update-quiesce-wait",
      "update-jobs",
      "update-agent-stop",
      "update-agent-wait",
      "dependencies-install",
    ],
    quietSeconds: 4,
  };
  updateStep = { step: "dependencies-wait", seconds: 130 };
  await waitFor(
    () =>
      expect(journeyOf(screen).textContent).toContain(
        "Updating where OpenBot keeps your data",
      ),
    { timeout: 3_000 },
  );
  // Said once: the row does not repeat the step or its time.
  expect(screen.getByText(UPDATING_SAID)).toBeTruthy();
  expectJourneyOnly(screen, WAIT);
  // In the chart's Jobs: a failed one at once, not ten minutes later. Its name is the log's.
  updateStep = {
    step: "jobs",
    seconds: 40,
    job: null,
    failedJob: "cpki-bootstrap-ef56ab78",
  };
  await waitFor(
    () =>
      expect(
        screen.getByText(
          `${UPDATING_SAID} Part of the update didn't work, so it will stop. OpenBot waits up to 10 minutes for it first. Your data is kept.`,
        ),
      ).toBeTruthy(),
    { timeout: 3_000 },
  );
  expect(screen.container.textContent).not.toContain("cpki");
  // It asked about the update's own call.
  const update = invokeCalls.find(
    (call) => (call.args as { action?: string })?.action === "update",
  );
  expect(updateStepAsked[0]).toEqual({
    attempt: (update?.args as { attempt?: string } | undefined)?.attempt,
  });
  updating.resolve(onRelease("0.16.0-rc.10", null));
});

/** `run_local_eval` answers from the CLI this app pins: see `local_eval_ipc_tests.rs`. */
const pinnedCli = JSON.parse(
  readFileSync(
    join(
      import.meta.dir,
      "../src-tauri/test-fixtures/local-eval/update-did-not-finish.json",
    ),
    "utf8",
  ),
);

/**
 * Quit stopped the back end with an update on record. The CLI refuses `start` then, and `update`
 * starts the stack itself. When the update stops again, the release the stack had is still coming
 * up: its checks fail for a while, and it is waited on, not called not healthy.
 */
test("after Quit, the unfinished update starts the stack, and the release it had is waited on", async () => {
  const statuses = [
    pinnedCli.stoppedByQuit,
    pinnedCli.apiCheckFails,
    pinnedCli.updateDidNotFinish,
  ];
  invokeHandler = async (command, args) => {
    if (command === "cancel_local_eval") return null;
    const action = (args as { action: string }).action;
    if (action === "update")
      return report({
        outcome: "failed",
        stack: null,
        reason: "local-command-failed",
      });
    if (action !== "status") throw new Error(`unexpected ${action}`);
    return statuses.length > 1 ? statuses.shift() : statuses[0];
  };
  const started: Startable[] = [];
  view({
    stack: "local-abc123",
    connected: true,
    onStart: async (startable) => {
      started.push(startable);
      return "started";
    },
  });
  await waitFor(() =>
    expect(started).toEqual([
      {
        apiUrl: "http://localhost:18082",
        gatewayWsUrl: "ws://localhost:14401",
        notice:
          "The OpenBot update didn't finish downloading, so OpenBot is running the version it had. It tries again the next time it starts.",
      },
    ]),
  );
  expect(commands()).toEqual([
    "run_local_eval:status",
    "run_local_eval:update",
    "run_local_eval:status",
    "run_local_eval:status",
  ]);
});

/**
 * Found in a dogfooding report, 0.16.0-rc.10 to rc.11 on a Mac: the update paused the back end's
 * services (`update-quiesce`) and then failed at `dependencies-install`. The stack was left
 * running with its checks failing and the update on record. The CLI refuses `start` while the
 * update is on record, so every Retry asked for status once and stopped, and the update was never
 * tried again.
 */
const leftByUpdate = (() => {
  const base = report({
    readiness: "degraded",
    licence: "valid",
    checksPassed: false,
    updateTo: "0.16.0-rc.11",
  });
  return {
    ...base,
    stack: base.stack && {
      ...base.stack,
      installedRelease: "0.16.0-rc.10",
      step: "update-quiesce",
      hasFailedStep: true,
      updateInProgress: true,
      unfinishedUpdate: {
        to: "0.16.0-rc.11",
        prepared: false,
        stoppedDownloading: false,
        failedStep: "dependencies-install",
      },
      observed: {
        running: true,
        services: ["postgres", "redis", "minio"].map((name) => ({
          name,
          phase: "Running",
          ready: true,
        })),
      },
    },
  };
})();

const updateStopped = report({
  outcome: "failed",
  stack: null,
  reason: "local-command-failed",
});

test("a backend an update left not working runs the update again, and opens once it finishes", async () => {
  const statuses: LocalReport[] = [
    leftByUpdate,
    onRelease("0.16.0-rc.11", null),
  ];
  invokeHandler = async (command, args) => {
    if (command === "cancel_local_eval") return null;
    if (command === "local_eval_download") return null;
    const action = (args as { action: string }).action;
    if (action === "update") return onRelease("0.16.0-rc.11", null);
    if (action !== "status") throw new Error(`unexpected ${action}`);
    return statuses.length > 1 ? statuses.shift() : statuses[0];
  };
  const started: Startable[] = [];
  const screen = view({
    stack: "local-abc123",
    connected: true,
    onStart: async (startable) => {
      started.push(startable);
      return "started";
    },
  });
  await waitFor(() => expect(started).toEqual([startableUrls]));
  expect(commands()).toEqual([
    "run_local_eval:status",
    "run_local_eval:update",
    "run_local_eval:status",
  ]);
  expect(
    screen.queryByRole("listitem", { name: "Updating OpenBot's services" }),
  ).toBeNull();
});

test("an update that stops again is tried once per Start, and Retry tries it once more", async () => {
  let updates: Array<LocalReport> = [
    updateStopped,
    onRelease("0.16.0-rc.11", null),
  ];
  invokeHandler = async (command, args) => {
    if (command === "cancel_local_eval") return null;
    if (command === "local_eval_download") return null;
    const action = (args as { action: string }).action;
    if (action === "update") return updates.shift();
    if (action !== "status") throw new Error(`unexpected ${action}`);
    // Not working until an update finishes.
    return updates.length === 0
      ? onRelease("0.16.0-rc.11", null)
      : leftByUpdate;
  };
  const started: Startable[] = [];
  const screen = view({
    stack: "local-abc123",
    connected: true,
    onStart: async (startable) => {
      started.push(startable);
      return "started";
    },
  });
  const retry = await screen.findByRole("button", { name: "Retry" });
  // The failed update's row, and the wait stopped at once: no second update, no start.
  expect(row(screen, "Updating OpenBot's services").textContent).toContain(
    "OpenBot's services couldn't finish updating. The update stopped while updating where OpenBot keeps your data. Your data is kept. Retry to try the update again.",
  );
  expect(row(screen, "Updating OpenBot's services").textContent).not.toContain(
    "runs the version it had",
  );
  expect(row(screen, WAIT).textContent).toContain(
    "OpenBot is running but not working properly. Retry to start it again.",
  );
  expect(commands()).toEqual([
    "run_local_eval:status",
    "run_local_eval:update",
    "run_local_eval:status",
  ]);
  expect(started).toEqual([]);
  await userEvent.click(retry);
  await waitFor(() => expect(started).toEqual([startableUrls]));
  expect(commands()).toEqual([
    "run_local_eval:status",
    "run_local_eval:update",
    "run_local_eval:status",
    "run_local_eval:status",
    "run_local_eval:update",
    "run_local_eval:status",
  ]);
  updates = [];
});

/**
 * Found on Windows, rc.11 to rc.12: an interrupted update left the services at 0 replicas, its
 * record `prepared` with no failed step. After the retried update failed, the first answer said
 * `starting` and the next `degraded`, and the row still said "so it runs the version it had" over a
 * back end that did not.
 */
test("an update that fails again says Retry once the back end settles not working, after a first answer of starting", async () => {
  const paused = (readiness: "starting" | "degraded") => {
    const stack = leftByUpdate.stack;
    return {
      ...leftByUpdate,
      readiness,
      stack: stack && {
        ...stack,
        step: "ready",
        unfinishedUpdate: {
          to: "0.16.0-rc.12",
          prepared: true,
          stoppedDownloading: false,
        },
      },
      updateTo: "0.16.0-rc.12",
    };
  };
  const statuses: LocalReport[] = [
    paused("degraded"),
    paused("starting"),
    paused("degraded"),
  ];
  invokeHandler = async (command, args) => {
    if (command === "cancel_local_eval") return null;
    if (command === "local_eval_download") return null;
    const action = (args as { action: string }).action;
    if (action === "update") return updateStopped;
    if (action !== "status") throw new Error(`unexpected ${action}`);
    return statuses.length > 1 ? statuses.shift() : statuses[0];
  };
  const screen = view({ stack: "local-abc123", connected: true });
  await screen.findByRole("button", { name: "Retry" });
  expect(commands()).toEqual([
    "run_local_eval:status",
    "run_local_eval:update",
    "run_local_eval:status",
    "run_local_eval:status",
  ]);
  expect(row(screen, "Updating OpenBot's services").textContent).toContain(
    "OpenBot's services couldn't finish updating. Your data is kept. Retry to try the update again.",
  );
  expect(row(screen, "Updating OpenBot's services").textContent).not.toContain(
    "runs the version it had",
  );
  expect(row(screen, WAIT).textContent).toContain(
    "OpenBot is running but not working properly.",
  );
});

/** A back end starting with no update on record and then not working has no update row. */
test("a back end that starts and then is not working, with no update on record, says nothing about an update", async () => {
  const statuses: LocalReport[] = [
    report({ readiness: "starting", licence: "valid" }),
    report({ readiness: "degraded", licence: "valid" }),
  ];
  invokeHandler = async (command, args) => {
    if (command === "cancel_local_eval") return null;
    if (command === "local_eval_download") return null;
    const action = (args as { action: string }).action;
    if (action !== "status") throw new Error(`unexpected ${action}`);
    return statuses.length > 1 ? statuses.shift() : statuses[0];
  };
  const screen = view({ stack: "local-abc123", connected: true });
  await screen.findByRole("button", { name: "Retry" });
  expect(commands()).toEqual([
    "run_local_eval:status",
    "run_local_eval:status",
  ]);
  expect(
    screen.queryByRole("listitem", { name: "Updating OpenBot's services" }),
  ).toBeNull();
  expect(screen.queryByText(/couldn't finish updating/)).toBeNull();
});

/**
 * The same stack with a disk OpenBot found short: the update downloads the new release's images
 * and would fail there again, after up to ten minutes. The row says to free space, and nothing is
 * updated until a Retry finds the disk no longer short.
 */
test("a backend an update left not working on a full disk says so, and updates on the Retry after space is freed", async () => {
  let short = true;
  invokeHandler = async (command, args) => {
    if (command === "cancel_local_eval") return null;
    if (command === "local_eval_download") return null;
    const action = (args as { action: string }).action;
    if (action === "update") return onRelease("0.16.0-rc.11", null);
    if (action !== "status") throw new Error(`unexpected ${action}`);
    if (commands().includes("run_local_eval:update"))
      return onRelease("0.16.0-rc.11", null);
    return short
      ? {
          ...leftByUpdate,
          shortfall: {
            podman: false,
            cpu: false,
            memory: false,
            disk: true,
            diskGb: "2",
            nearlyFull: true,
            diskSizeGb: "60",
          },
        }
      : leftByUpdate;
  };
  const started: Startable[] = [];
  const screen = view({
    stack: "local-abc123",
    connected: true,
    onStart: async (startable) => {
      started.push(startable);
      return "started";
    },
  });
  const retry = await screen.findByRole("button", { name: "Retry" });
  expect(row(screen, WAIT).textContent).toContain(
    "Docker Desktop has 2 GB free",
  );
  expect(commands()).toEqual(["run_local_eval:status"]);
  short = false;
  await userEvent.click(retry);
  await waitFor(() => expect(started).toEqual([startableUrls]));
  expect(commands()).toEqual([
    "run_local_eval:status",
    "run_local_eval:status",
    "run_local_eval:update",
    "run_local_eval:status",
  ]);
});

/**
 * The next Start's retry of an update that did not finish: its download shows on the journey while
 * it runs, and when it stalls OpenBot opens on the release the back end has, with the
 * running screen's "did not finish" line.
 */
test("a retried update shows its download, and a stall keeps the line that it did not finish", async () => {
  const updating = deferred<LocalReport>();
  let arrived: { done: number; total: number } | null = null;
  invokeHandler = async (command, args) => {
    if (command === "cancel_local_eval") return null;
    if (command === "local_eval_download") return arrived;
    const action = (args as { action: string }).action;
    if (action === "update") return updating.promise;
    if (action !== "status") throw new Error(`unexpected ${action}`);
    return pinnedCli.updateDidNotFinish;
  };
  const started: Startable[] = [];
  const screen = view({
    stack: "local-abc123",
    connected: true,
    onStart: async (startable) => {
      started.push(startable);
      return "started";
    },
  });
  arrived = { done: 61_400_000, total: 147_000_000 };
  await waitFor(
    () =>
      expect(journeyOf(screen).textContent).toContain("61.4 MB of 147.0 MB"),
    { timeout: 3_000 },
  );
  updating.reject("download-stalled");
  await waitFor(() =>
    expect(started).toEqual([
      {
        apiUrl: "http://localhost:18082",
        gatewayWsUrl: "ws://localhost:14401",
        notice:
          "The OpenBot update didn't finish downloading, so OpenBot is running the version it had. It tries again the next time it starts.",
      },
    ]),
  );
  expect(commands()).toEqual([
    "run_local_eval:status",
    "run_local_eval:update",
    "run_local_eval:status",
  ]);
});

test("an update says how much of its download has arrived, so a slow line reads as moving", async () => {
  const updating = deferred<LocalReport>();
  let arrived: { done: number; total: number } | null = null;
  let calls = 0;
  invokeHandler = async (command, args) => {
    if (command === "cancel_local_eval") return null;
    if (command === "local_eval_download") return arrived;
    const action = (args as { action: string }).action;
    if (action === "update") return updating.promise;
    calls += 1;
    return calls === 1
      ? onRelease("0.16.0-rc.5", "0.16.0-rc.9")
      : onRelease("0.16.0-rc.9", null);
  };
  const started: Startable[] = [];
  const screen = view({
    stack: "local-abc123",
    connected: true,
    onStart: async (startable) => {
      started.push(startable);
      return "started";
    },
  });
  await waitFor(() => expect(screen.getByText(UPDATING_SAID)).toBeTruthy());
  arrived = { done: 48_200_000, total: 147_000_000 };
  await waitFor(
    () =>
      expect(journeyOf(screen).textContent).toContain("48.2 MB of 147.0 MB"),
    { timeout: 3_000 },
  );
  // The journey says it is downloading, and its one bar is the only one on the screen: the row
  // keeps what this part is, with no bar or measure of its own.
  const journey = within(journeyOf(screen));
  expect(journey.getByText("Downloading the update")).toBeTruthy();
  expect(screen.getAllByRole("progressbar")).toEqual([
    journey.getByRole("progressbar", { name: "How far along" }),
  ]);
  expectJourneyOnly(screen, WAIT);
  expect(screen.getByText(UPDATING_SAID)).toBeTruthy();
  // Downloaded: the measure goes, while the update's data reassurance stays visible.
  arrived = null;
  await waitFor(
    () => expect(journeyOf(screen).textContent).not.toContain("MB"),
    { timeout: 3_000 },
  );
  expect(screen.getByText(UPDATING_SAID)).toBeTruthy();
  expectJourneyOnly(screen, WAIT);
  updating.resolve(onRelease("0.16.0-rc.9", null));
  await waitFor(() => expect(started).toEqual([startableUrls]));
  const asked = invokeCalls.find(
    (call) => call.command === "local_eval_download",
  );
  const update = invokeCalls.find(
    (call) => (call.args as { action?: string })?.action === "update",
  );
  // It asked about the update's own call.
  expect(asked?.args).toEqual({
    attempt: (update?.args as { attempt?: string } | undefined)?.attempt,
  });
});

test("an update whose download stopped says so, and that the next start continues it", async () => {
  let calls = 0;
  invokeHandler = async (command, args) => {
    if (command === "cancel_local_eval") return null;
    if (command === "local_eval_download") return null;
    const action = (args as { action: string }).action;
    if (action === "update") throw "download-stalled";
    calls += 1;
    return onRelease("0.16.0-rc.5", "0.16.0-rc.9");
  };
  const started: Startable[] = [];
  const screen = view({
    stack: "local-abc123",
    connected: true,
    onStart: async (startable) => {
      started.push(startable);
      return "started";
    },
  });
  await waitFor(() => expect(started).toEqual([startableUrls]));
  expect(row(screen, "Updating OpenBot's services").textContent).toContain(
    "The update of OpenBot's services stopped downloading, so they run the version they had. OpenBot picks up the download the next time it starts.",
  );
  expect(calls).toBe(2);
});

test("a setup whose download stopped offers Retry, which continues where it left off", async () => {
  let setups = 0;
  invokeHandler = async (command) => {
    if (command === "cancel_local_eval") return null;
    if (command === "local_eval_download") return null;
    if (command === "set_up_local_eval") {
      setups += 1;
      if (setups === 1) throw "download-stalled";
      return report();
    }
    if (command === "connect_local_eval") return connection();
    return ready;
  };
  const started: Startable[] = [];
  const screen = view({
    onStart: async (startable) => {
      started.push(startable);
      return "started";
    },
  });
  await waitFor(() =>
    expect(row(screen, "Setting up OpenBot").textContent).toContain(
      "The download stopped. Retry continues where it left off.",
    ),
  );
  await userEvent.click(screen.getByRole("button", { name: "Retry" }));
  await waitFor(() => expect(started).toEqual([startableUrls]));
  expect(setups).toBe(2);
});

/**
 * Box I: OpenBot's machine was made again, and the backend went with the old one. Every status
 * failed, the card said "Setup stopped partway through with an error. Retry.", and Retry did the
 * same. The native side now says the backend is lost (`stack-lost`, from the CLI's
 * "local-command-failed, no stack" with the backend's cluster gone). The card says so in plain
 * words, offers Start fresh in place of Retry, and Start fresh sets OpenBot up again, connects it,
 * waits for it and opens it.
 */
test("a lost backend offers Start fresh, which sets OpenBot up again and opens it", async () => {
  const lost = report({ outcome: "failed", stack: null, reason: "stack-lost" });
  invokeHandler = answers({
    run_local_eval: [lost, ready],
    set_up_local_eval: [report()],
    connect_local_eval: [connection()],
  });
  const started: Startable[] = [];
  let forgotten = 0;
  const screen = view({
    stack: "local-1915a7aafba78d6207a561b0",
    connected: true,
    onStart: async (startable) => {
      started.push(startable);
      return "started";
    },
    onForgotten: () => {
      forgotten += 1;
    },
  });
  await screen.findByText(
    "OpenBot's saved data on this computer is gone, with your Bots and conversations. Start fresh to set OpenBot up again. Your sign-in and AI connection stay.",
  );
  // Retry would only ask again about what is gone.
  expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();
  expect(commands()).toEqual(["run_local_eval:status"]);

  await userEvent.click(screen.getByRole("button", { name: "Start fresh" }));
  await waitFor(() => expect(started).toEqual([startableUrls]));
  expect(forgotten).toBe(1);
  expect(commands()).toEqual([
    "run_local_eval:status",
    "set_up_local_eval",
    "connect_local_eval",
    "run_local_eval:status",
  ]);
});

/**
 * A Mac on Docker Desktop, Desktop 1.1.2: `docker container prune` removed the backend's stopped
 * node, every status failed "local-command-failed, no stack", and Retry failed the same way five
 * times. The native side now says only the backend is gone (`backend-gone`: its cluster is gone,
 * OpenBot's own database is not). The card says what went and what stays, offers Set up again in
 * place of Retry, and Set up again sets the backend up, connects it, waits for it and opens OpenBot.
 */
test("a backend whose node was removed offers Set up again, which sets it up and opens OpenBot", async () => {
  const gone = report({
    outcome: "failed",
    stack: null,
    reason: "backend-gone",
  });
  invokeHandler = answers({
    run_local_eval: [gone, ready],
    set_up_local_eval: [report()],
    connect_local_eval: [connection()],
  });
  const started: Startable[] = [];
  let installs = 0;
  const screen = view({
    stack: "local-044466e209069a0812bc9764",
    connected: true,
    onStart: async (startable) => {
      started.push(startable);
      return "started";
    },
    installAgain: async () => {
      installs += 1;
      return true;
    },
  });
  await screen.findByText(
    "Your conversations and what your Bots remember are gone from this computer. Set up again to carry on. Your Bots, settings, sign-in and AI connection stay.",
  );
  expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();
  expect(screen.queryByRole("button", { name: "Start fresh" })).toBeNull();

  await userEvent.click(screen.getByRole("button", { name: "Set up again" }));
  await waitFor(() => expect(started).toEqual([startableUrls]));
  // OpenBot's own installation is left as it is: Start, not a first install, moves it forward.
  // A folder still on 1.0.3 under Desktop 1.1.2 failed that first install every time.
  expect(installs).toBe(0);
  expect(commands()).toEqual([
    "run_local_eval:status",
    "set_up_local_eval",
    "connect_local_eval",
    "run_local_eval:status",
  ]);
});

/** The same stop on a screen about something else: its card says what is gone and offers Start fresh. */
test("a lost backend is said on the status card too, with Start fresh", async () => {
  invokeHandler = answers({
    run_local_eval: [
      report({ outcome: "failed", stack: null, reason: "stack-lost" }),
    ],
  });
  const screen = view({
    stack: "local-1915a7aafba78d6207a561b0",
    connected: true,
    status: true,
  });
  const card = await screen.findByRole("alert", { name: "Setup" });
  await waitFor(() =>
    expect(card.textContent).toContain(
      "OpenBot's saved data on this computer is gone, with your Bots and conversations.",
    ),
  );
  expect(within(card).getByRole("heading").textContent).toBe("Setup needs you");
  expect(
    within(card).getByRole("button", { name: "Start fresh" }),
  ).toBeTruthy();
  expect(within(card).queryByRole("button", { name: "Retry" })).toBeNull();
});

/**
 * A first install on a Mac: on Finishing setup, "Connecting OpenBot" stopped with "Setup stopped
 * partway through with an error. Retry. If it stops again, copy the logs below.", and nothing was
 * below it but Retry. The card now offers the logs it names, with what failed in them.
 */
test("a step that stops offers the logs its sentence names", async () => {
  const partway =
    "Setup stopped partway through with an error. Retry. If it stops again, copy the logs below.";
  invokeHandler = answers({
    set_up_local_eval: [report()],
    connect_local_eval: [
      connection({
        outcome: "failed",
        stack: null,
        reason: "local-command-failed",
      }),
    ],
    save_troubleshooting_logs: [null],
  });
  const screen = view();
  await waitFor(() =>
    expect(row(screen, CONNECT).textContent).toContain(partway),
  );
  expect(screen.getByRole("button", { name: "Retry" })).toBeTruthy();
  expect(screen.getByRole("button", { name: "Copy logs" })).toBeTruthy();
  await userEvent.click(screen.getByRole("button", { name: "Save to a file" }));
  await screen.findByText("Saved in the log folder.");
  expect(
    invokeCalls.find((call) => call.command === "save_troubleshooting_logs")
      ?.args,
  ).toEqual({ failure: partway });
});

const blockedOnSignIn = report({
  outcome: "blocked",
  stack: null,
  reason: "authentication-required",
});

const requiredTerms = {
  status: "required",
  accepted: false,
  version: "developer-edition-2026-10-01-web",
  url: "https://copilotkit.ai/legal/developer-edition",
  organizationName: "Acme",
};

test("setup that needs a sign-in offers it in the window, then carries on by itself", async () => {
  invokeHandler = answers({
    // Blocked on the sign-in, then set up once it is done.
    set_up_local_eval: [blockedOnSignIn, report()],
    sign_in_to_copilotkit: [{ signedIn: true }],
    connect_local_eval: [connection()],
    run_local_eval: [ready],
    cancel_local_eval: [null],
  });
  const screen = view();
  await userEvent.click(
    await screen.findByRole("button", { name: "Sign in to OpenBot" }),
  );
  await waitFor(() =>
    expect(row(screen, START).textContent).toContain("Complete"),
  );
  expect(commands().filter((c) => c === "sign_in_to_copilotkit")).toHaveLength(
    1,
  );
  expect(commands().filter((c) => c === "set_up_local_eval")).toHaveLength(2);
});

/**
 * A fresh Mac stopped at Start with "The back end stopped with an error partway through": Docker's
 * disk was full, and the CLI's resource check failed. Its report, as `local_eval.rs` reads the
 * CLI's `LOCAL_DOCKER_RESOURCES_SHORT` with "0 GiB free storage (requires 40)", now says the disk
 * is short and where to raise it.
 */
test("a setup refused for a full Docker disk says so, with Retry", async () => {
  invokeHandler = answers({
    set_up_local_eval: [
      report({
        outcome: "failed",
        stack: null,
        reason: "resources-short",
        // As `local_eval.rs` reads the rc.10 CLI's "Docker available resources: 9.871234 CPUs
        // (requires 4), 18.9 GiB RAM available (requires 4), 0 GiB free storage (requires 40)."
        shortfall: {
          podman: false,
          cpu: false,
          memory: false,
          disk: true,
          cpus: "9.8",
          memoryGb: "18.9",
          diskGb: "0",
        },
      }),
    ],
    local_eval_download: [null],
    cancel_local_eval: [null],
  });
  const screen = view();
  await screen.findByRole("button", { name: "Retry" });
  const setup = row(screen, SETUP).textContent;
  expect(setup).toContain(
    "Docker Desktop has 0 GB of free disk space. OpenBot needs 15 GB. Raise the disk limit in Docker Desktop > Settings > Resources, or free space in Docker, then Retry.",
  );
  expect(setup).not.toContain("partway through");
});

/**
 * A person's own Podman machine with fewer CPUs than the CLI's 4 used to stop at one sentence with
 * a command crammed into it: "OpenBot has 2 CPUs. It needs 4. Stop your Podman machine, run podman
 * machine set --cpus 6, start it again, then Retry." The row now says what happened, and OpenBot
 * offers to make the machine bigger and sets up again after.
 */
const cpuShortOnPodman = report({
  outcome: "failed",
  stack: null,
  reason: "resources-short",
  // As `local_eval.rs` reads the rc.12 CLI's "Docker available resources: 2 CPUs (requires 4),
  // 5.2 GiB RAM available (requires 4), 51 GiB free storage (requires 40)." on Podman.
  shortfall: {
    podman: true,
    cpu: true,
    memory: false,
    disk: false,
    cpus: "2",
    memoryGb: "5.2",
    diskGb: "51",
  },
});
// `machine_size::plan` for that machine on a 10-CPU Mac.
const resizeToSix = {
  machine: "podman-machine-default",
  cpus: 2,
  memoryMib: 6144,
  toCpus: 6,
  toMemoryMib: 6144,
  forThem: true,
};

test("a 2-CPU Podman machine says so, and Resize makes it bigger and sets up again", async () => {
  invokeHandler = answers({
    set_up_local_eval: [cpuShortOnPodman, report()],
    podman_machine_plan: [resizeToSix],
    resize_podman_machine: [null],
    connect_local_eval: [connection()],
    run_local_eval: [ready],
    local_eval_download: [null],
    cancel_local_eval: [null],
  });
  const started: Startable[] = [];
  const screen = view({
    onStart: async (startable) => {
      started.push(startable);
      return "started";
    },
  });
  const offer = await screen.findByRole("region", {
    name: "OpenBot can fix this for you",
  });
  expect(row(screen, SETUP).textContent).toContain(
    "Your Podman machine has 2 CPUs. OpenBot needs 4.",
  );
  // The command is not crammed into the sentence any more.
  expect(row(screen, SETUP).textContent).not.toContain("podman machine set");
  expect(offer.textContent).toContain(
    "Resizing restarts your Podman machine with 6 CPUs.",
  );
  // The native side is asked about what the CLI found, the measured number included.
  expect(
    invokeCalls.find((call) => call.command === "podman_machine_plan")?.args,
  ).toEqual({ short: cpuShortOnPodman.shortfall });
  // Nothing is changed until the person says so.
  expect(commands()).not.toContain("resize_podman_machine");
  await userEvent.click(
    within(offer).getByRole("button", { name: "Resize my Podman" }),
  );
  await waitFor(() => expect(started).toEqual([startableUrls]));
  expect(
    invokeCalls.find((call) => call.command === "resize_podman_machine")?.args,
  ).toEqual({ cpus: 6, memoryMib: 6144 });
  expect(commands()).toEqual([
    "set_up_local_eval",
    "podman_machine_plan",
    "resize_podman_machine",
    "set_up_local_eval",
    "connect_local_eval",
    "run_local_eval:status",
  ]);
});

test("when OpenBot can't resize the Podman machine, the fix is numbered steps, each command in its own block with Copy", async () => {
  const withDisk = report({
    ...cpuShortOnPodman,
    shortfall: {
      ...(cpuShortOnPodman.shortfall as NonNullable<LocalReport["shortfall"]>),
      disk: true,
      diskGb: "12",
    },
  });
  invokeHandler = answers({
    set_up_local_eval: [withDisk],
    podman_machine_plan: [{ ...resizeToSix, forThem: false }],
    local_eval_download: [null],
    cancel_local_eval: [null],
  });
  const screen = view();
  const steps = await screen.findByRole("region", {
    name: "Make your Podman machine bigger",
  });
  expect(row(screen, SETUP).textContent).toContain(
    "Your Podman machine doesn't have enough CPUs and free disk space for OpenBot.",
  );
  const items = within(steps).getAllByRole("listitem");
  expect(items.map((item) => item.querySelector("code")?.textContent)).toEqual([
    "podman machine stop podman-machine-default",
    "podman machine set --cpus 6 --disk-size 160 podman-machine-default",
    "podman machine start podman-machine-default",
    undefined,
  ]);
  expect(items[3].textContent).toBe("Come back here and click Retry.");
  expect(within(steps).getAllByRole("button", { name: "Copy" }).length).toBe(3);
  expect(
    within(steps).queryByRole("button", { name: "Resize my Podman" }),
  ).toBeNull();
  // Retry is the way on after doing it by hand.
  expect(screen.getByRole("button", { name: "Retry" }).className).not.toContain(
    "quiet",
  );
});

test("a resize Podman refused says so and gives the steps instead", async () => {
  invokeHandler = answers({
    set_up_local_eval: [cpuShortOnPodman],
    podman_machine_plan: [resizeToSix],
    resize_podman_machine: [
      {
        said: "OpenBot couldn't resize your Podman machine. Use the steps below instead.",
        resized: false,
      },
    ],
    local_eval_download: [null],
    cancel_local_eval: [null],
  });
  // The native side rejects with its sentence (`ResizeStopped`).
  const answer = invokeHandler;
  invokeHandler = async (command, args) => {
    const answered = await answer(command, args);
    if (command === "resize_podman_machine") throw answered;
    return answered;
  };
  const screen = view();
  const offer = await screen.findByRole("region", {
    name: "OpenBot can fix this for you",
  });
  await userEvent.click(
    within(offer).getByRole("button", { name: "Resize my Podman" }),
  );
  const steps = await screen.findByRole("region", {
    name: "Make your Podman machine bigger",
  });
  expect(steps.textContent).toContain(
    "OpenBot couldn't resize your Podman machine. Use the steps below instead.",
  );
  expect(steps.textContent).toContain(
    "podman machine set --cpus 6 podman-machine-default",
  );
  expect(commands().filter((c) => c === "set_up_local_eval")).toHaveLength(1);
});

test("a machine resized but not ready to download in time says so, with Retry alone", async () => {
  invokeHandler = answers({
    set_up_local_eval: [cpuShortOnPodman, report()],
    podman_machine_plan: [resizeToSix],
    resize_podman_machine: [
      {
        said: "Your Podman machine has more room now, but it can't download yet. Check your internet connection, then click Retry.",
        resized: true,
      },
    ],
    connect_local_eval: [connection()],
    run_local_eval: [ready],
    local_eval_download: [null],
    cancel_local_eval: [null],
  });
  const answer = invokeHandler;
  invokeHandler = async (command, args) => {
    const answered = await answer(command, args);
    if (command === "resize_podman_machine") throw answered;
    return answered;
  };
  const started: Startable[] = [];
  const screen = view({
    onStart: async (startable) => {
      started.push(startable);
      return "started";
    },
  });
  const offer = await screen.findByRole("region", {
    name: "OpenBot can fix this for you",
  });
  await userEvent.click(
    within(offer).getByRole("button", { name: "Resize my Podman" }),
  );
  const waiting = await screen.findByRole("region", {
    name: "Your Podman machine is bigger now",
  });
  expect(waiting.textContent).toContain("it can't download yet");
  // The machine is already bigger: no steps to do it by hand.
  expect(within(waiting).queryAllByRole("listitem")).toHaveLength(0);
  // Setup is not run again until the person says so.
  expect(commands().filter((c) => c === "set_up_local_eval")).toHaveLength(1);
  await userEvent.click(within(waiting).getByRole("button", { name: "Retry" }));
  await waitFor(() => expect(started).toEqual([startableUrls]));
});

/**
 * Windows G, on Docker Desktop with C: at 15 GB free: the native side did not start the setup on a
 * drive that short (`local_eval::checked_call`). Its report, as `local_eval.rs` gives it for G.
 */
const notStartedOnC = report({
  outcome: "blocked",
  stack: null,
  reason: "resources-short",
  shortfall: {
    podman: false,
    cpu: false,
    memory: false,
    disk: true,
    diskGb: "13.9",
    drive: "C:",
    freeOnDrive: true,
  },
});
const shortOnC = notStartedOnC.shortfall;
const ACCOUNT_STEP_SAYS =
  "This computer has 13.9 GB of free space on drive C:, and OpenBot needs 15 GB. Free up some space, then Try again.";

/**
 * On Windows G that setup was a red "Setup stopped" card with Retry and the troubleshooting logs,
 * and with the space freed it still said 13.9 GB 50 seconds later, until Retry. A drive short of
 * room is not an error: the setup is paused, says so in the account step's words with Try again,
 * looks again by itself, and carries on once there is room.
 */
test("a setup paused for room on its drive says so calmly and carries on by itself", async () => {
  invokeHandler = answers({
    set_up_local_eval: [notStartedOnC, report()],
    // Still short at the first look; room at the second.
    local_eval_room: [shortOnC, null],
    local_eval_download: [null],
    connect_local_eval: [connection()],
    run_local_eval: [ready],
  });
  const started: Startable[] = [];
  const screen = view({
    roomEveryMs: 300,
    onStart: async (startable) => {
      started.push(startable);
      return "started";
    },
  });
  const setup = await screen.findByRole("listitem", { name: SETUP });
  await waitFor(() => expect(setup.textContent).toContain(ACCOUNT_STEP_SAYS));
  expect(within(setup).getByText("Step 1 of 4 · Paused")).toBeTruthy();
  expect(setup.textContent).not.toContain("elapsed");
  expect(setup.querySelector(".step-spinner")).toBeNull();
  expect(within(setup).getByRole("button", { name: "Try again" })).toBeTruthy();
  expect(setup.closest(".setup-progress-focus")).not.toBeNull();
  expect(screen.queryByRole("region", { name: "How far along" })).toBeNull();
  // Not an error: no stop, no Retry, no logs.
  expect(screen.queryByText("Setup stopped")).toBeNull();
  expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();
  expect(screen.queryByRole("button", { name: "Copy logs" })).toBeNull();
  expect(screen.queryByRole("alert")).toBeNull();
  // Room: it sets up again by itself, and goes on to start.
  await waitFor(() => expect(started).toEqual([startableUrls]));
  expect(
    commands().filter((call) => call === "set_up_local_eval"),
  ).toHaveLength(2);
  expect(
    invokeCalls.filter((call) => call.command === "local_eval_room"),
  ).toHaveLength(2);
});

/*
 * One spinner at a time. While the setup is paused for room no journey runs, so the hand-off to
 * Docker Desktop's window is said in its own line, which spins. The paused row beside it is marked,
 * not spun: it waits for room, not on work.
 */
test("a setup paused for room beside Docker Desktop's hand-off shows one spinner, the hand-off's", async () => {
  invokeHandler = answers({
    set_up_local_eval: [notStartedOnC],
    local_eval_room: [shortOnC],
    local_eval_download: [null],
  });
  // As `docker_desktop::HAND_OFF` says it.
  const handOff =
    "Docker Desktop is starting in its own window. If it asks you to accept its terms or sign in, do that there. OpenBot comes back when Docker is ready.";
  const screen = view({ roomEveryMs: 60_000, handOff });
  const setup = await screen.findByRole("listitem", { name: SETUP });
  await waitFor(() =>
    expect(within(setup).getByText("Step 1 of 4 · Paused")).toBeTruthy(),
  );
  const spinners = screen.container.querySelectorAll(".step-spinner");
  expect(spinners).toHaveLength(1);
  expect(spinners[0]?.closest(".status-line")?.textContent).toBe(handOff);
});

/** Try again looks at once, rather than at the next look. */
test("Try again on a setup paused for room looks again at once", async () => {
  invokeHandler = answers({
    set_up_local_eval: [notStartedOnC, report()],
    local_eval_room: [null],
    local_eval_download: [null],
    connect_local_eval: [connection()],
    run_local_eval: [ready],
  });
  const started: Startable[] = [];
  const screen = view({
    roomEveryMs: 60_000,
    onStart: async (startable) => {
      started.push(startable);
      return "started";
    },
  });
  await userEvent.click(
    await screen.findByRole("button", { name: "Try again" }),
  );
  await waitFor(() => expect(started).toEqual([startableUrls]));
  expect(
    commands().filter((call) => call === "set_up_local_eval"),
  ).toHaveLength(2);
});

test("a sign-in that does not finish says so and can be tried again", async () => {
  invokeHandler = answers({
    set_up_local_eval: [blockedOnSignIn],
    sign_in_to_copilotkit: [{ signedIn: false }],
    cancel_local_eval: [null],
  });
  const screen = view();
  await userEvent.click(
    await screen.findByRole("button", { name: "Sign in to OpenBot" }),
  );
  await screen.findByText("Sign-in did not finish. Try again.");
  expect(
    screen.getByRole("button", { name: "Sign in to OpenBot" }),
  ).toBeTruthy();
  expect(commands().filter((c) => c === "set_up_local_eval")).toHaveLength(1);
});

test("a sign-in waiting on the browser shows its code and page, and Cancel stops it", async () => {
  const page = {
    url: "https://dashboard.copilotkit.ai/cli-auth/device?user_code=WXYZ-2345",
    userCode: "WXYZ-2345",
  };
  invokeHandler = answers({
    set_up_local_eval: [blockedOnSignIn],
    // Waits on the browser until it is stopped.
    sign_in_to_copilotkit: [new Promise(() => {})],
    copilotkit_sign_in_page: [page],
    cancel_local_eval: [null],
  });
  const screen = view();
  await userEvent.click(
    await screen.findByRole("button", { name: "Sign in to OpenBot" }),
  );
  await screen.findByText("WXYZ-2345");
  expect(
    screen.getByText("Finish signing in to OpenBot in your browser…"),
  ).toBeTruthy();
  expect(
    screen
      .getByRole("link", { name: "Open the sign-in page" })
      .getAttribute("href"),
  ).toBe(page.url);
  await userEvent.click(screen.getByRole("button", { name: "Cancel" }));
  const signIn = invokeCalls.find(
    (call) => call.command === "sign_in_to_copilotkit",
  );
  expect(
    invokeCalls.filter((call) => call.command === "cancel_local_eval"),
  ).toContainEqual({
    command: "cancel_local_eval",
    args: {
      attempt: (signIn?.args as { attempt?: string } | undefined)?.attempt,
    },
  });
  expect(
    await screen.findByRole("button", { name: "Sign in to OpenBot" }),
  ).toBeTruthy();
  expect(screen.queryByText("WXYZ-2345")).toBeNull();
});

/*
 * The sign-in setup stops for leads with OpenBot by CopilotKit, before and while it waits on the
 * browser, as the Account step does. It showed none, then CopilotKit's logotype alone.
 */
test("a sign-in setup stops for leads with OpenBot by CopilotKit, before and while it waits", async () => {
  invokeHandler = answers({
    set_up_local_eval: [blockedOnSignIn],
    sign_in_to_copilotkit: [new Promise(() => {})],
    copilotkit_sign_in_page: [
      {
        url: "https://dashboard.copilotkit.ai/cli-auth/device",
        userCode: "WXYZ-2345",
      },
    ],
    cancel_local_eval: [null],
  });
  const screen = view();
  const leads = () => {
    const card = screen.getByText("Sign in to finish setting up OpenBot.")
      .parentElement as HTMLElement;
    expect(card.querySelector(".lockup")?.textContent).toBe(
      "OpenBot™by CopilotKit",
    );
    expect(screen.queryByRole("img", { name: "CopilotKit" })).toBeNull();
  };
  await userEvent.click(
    await screen.findByRole("button", { name: "Sign in to OpenBot" }),
  );
  await screen.findByText("WXYZ-2345");
  leads();
  await userEvent.click(screen.getByRole("button", { name: "Cancel" }));
  await screen.findByRole("button", { name: "Sign in to OpenBot" });
  leads();
});

test("setup that needs the agreement shows it, and only Accept sets up again with that version", async () => {
  invokeHandler = answers({
    set_up_local_eval: [blockedOnTerms, report()],
    local_eval_terms: [requiredTerms],
    connect_local_eval: [connection()],
    run_local_eval: [ready],
    cancel_local_eval: [null],
  });
  const screen = view();
  await screen.findByText(
    "To run OpenBot on this computer, accept the OpenBot by CopilotKit license agreement.",
  );
  expect(
    screen.getByRole("link", { name: "Read the license agreement" }),
  ).toBeTruthy();
  // The agreement's version and the organization are the log's, not the screen's.
  expect(document.body.textContent).not.toMatch(/developer-edition|Acme/);
  // Nothing is accepted until the person clicks Accept.
  expect(
    invokeCalls.filter((call) => call.command === "set_up_local_eval"),
  ).toEqual([
    {
      command: "set_up_local_eval",
      args: expect.objectContaining({ acceptedEulaVersion: null }),
    },
  ]);
  await userEvent.click(screen.getByRole("button", { name: "Accept" }));
  await waitFor(() =>
    expect(row(screen, START).textContent).toContain("Complete"),
  );
  const setups = invokeCalls.filter(
    (call) => call.command === "set_up_local_eval",
  );
  expect(
    setups.map(
      (call) =>
        (call.args as { acceptedEulaVersion: string | null })
          .acceptedEulaVersion,
    ),
  ).toEqual([null, "developer-edition-2026-10-01-web"]);
});

test("an acceptance setup does not take is said once, not offered again", async () => {
  invokeHandler = answers({
    set_up_local_eval: [blockedOnTerms, blockedOnTerms],
    local_eval_terms: [requiredTerms, requiredTerms],
    cancel_local_eval: [null],
  });
  const screen = view();
  await userEvent.click(await screen.findByRole("button", { name: "Accept" }));
  await screen.findByText(/OpenBot couldn't record your acceptance/);
  expect(screen.queryByRole("button", { name: "Accept" })).toBeNull();
  expect(
    invokeCalls.filter((call) => call.command === "set_up_local_eval"),
  ).toHaveLength(2);
});

test("no build sends the person to a terminal", async () => {
  for (const [blocked, terms] of [
    [blockedOnTerms, requiredTerms],
    [blockedOnSignIn, requiredTerms],
  ] as const) {
    invokeHandler = answers({
      set_up_local_eval: [blocked],
      local_eval_terms: [terms],
      cancel_local_eval: [null],
    });
    const screen = view();
    await screen.findByRole("button", {
      name: blocked === blockedOnTerms ? "Accept" : "Sign in to OpenBot",
    });
    expect(screen.queryByText(/copilotkit |Terminal/)).toBeNull();
    cleanup();
    invokeCalls = [];
  }
});

test("a blocked or conflicted connection stops at its row, and Retry resumes at Connect", async () => {
  for (const [answer, said] of [
    [
      connection({ outcome: "blocked", reason: "confirmation-required" }),
      "Setup stopped to ask something OpenBot can't answer. Copy the logs below and ask for help.",
    ],
    [
      connection({ outcome: "blocked", conflicted: true }),
      "Settings OpenBot saved were changed since, so it didn't connect. Retry, or repair the installation.",
    ],
  ] as const) {
    invokeHandler = answers({
      set_up_local_eval: [report()],
      connect_local_eval: [answer],
    });
    const started: Startable[] = [];
    const screen = view({
      onStart: async (startable) => {
        started.push(startable);
        return "started";
      },
    });
    await waitFor(() =>
      expect(row(screen, CONNECT).textContent).toContain(said),
    );
    expect(statusCalls()).toHaveLength(0);
    invokeHandler = answers({
      connect_local_eval: [connection()],
      run_local_eval: [ready],
    });
    await userEvent.click(screen.getByRole("button", { name: "Retry" }));
    await waitFor(() => expect(started).toEqual([startableUrls]));
    expect(commands().filter((c) => c === "set_up_local_eval")).toHaveLength(1);
    cleanup();
    invokeCalls = [];
  }
});

test("readiness or a licence that is not exactly ready and valid never starts", async () => {
  for (const [answer, said] of [
    [report(), "OpenBot started, and hasn't said yet whether it's ready."],
    [
      report({ readiness: "ready", licence: "invalid" }),
      "The evaluation license is not valid.",
    ],
    [
      report({ readiness: "degraded", licence: "valid" }),
      "OpenBot is running but not working properly. Retry to start it again.",
    ],
  ] as const) {
    invokeHandler = answers({ run_local_eval: [answer] });
    const started: Startable[] = [];
    const screen = view({
      stack: "local-abc123",
      connected: true,
      onStart: async (startable) => {
        started.push(startable);
        return "started";
      },
    });
    await waitFor(() => expect(row(screen, WAIT).textContent).toContain(said));
    // Unknown is not polled: an older CLI never reports more.
    expect(statusCalls()).toHaveLength(1);
    expect(started).toEqual([]);
    expect(screen.queryByRole("listitem", { name: START })).toBeNull();
    invokeHandler = answers({ run_local_eval: [ready] });
    await userEvent.click(screen.getByRole("button", { name: "Retry" }));
    await waitFor(() => expect(started).toEqual([startableUrls]));
    expect(commands()).toEqual([
      "run_local_eval:status",
      "run_local_eval:status",
    ]);
    cleanup();
    invokeCalls = [];
  }
});

/** `local renew`'s calls, with the agreement version each passed. */
function renewals() {
  return invokeCalls
    .filter((call) => call.command === "renew_local_eval")
    .map(
      (call) =>
        (call.args as { acceptedEulaVersion: string | null })
          .acceptedEulaVersion,
    );
}

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * A dogfooding Mac, 30 days after setup: the licence ended, the backend stopped, and the window said
 * "The evaluation licence has expired." with a Retry that read the same licence forever. Renewal
 * asks for the agreement again, so OpenBot asks the person once and renews; the backend then starts
 * with the new licence and OpenBot opens.
 */
test("an ended licence is renewed with the person's acceptance, then OpenBot starts", async () => {
  const ended = report({
    readiness: "stopped",
    licence: "expired",
    licenceExpiresAt: "2026-12-09T22:41:39.000Z",
  });
  const renewedStopped = report({ readiness: "stopped", licence: "valid" });
  invokeHandler = answers({
    run_local_eval: [ended],
    renew_local_eval: [blockedOnTerms],
    local_eval_terms: [requiredTerms],
    cancel_local_eval: [null],
  });
  const started: Startable[] = [];
  const screen = view({
    stack: "local-abc123",
    connected: true,
    onStart: async (startable) => {
      started.push(startable);
      return "started";
    },
  });
  // Asked on its own first, with no agreement: refused, so the window asks the person.
  const accept = await screen.findByRole("button", {
    name: "Accept and renew",
  });
  expect(renewals()).toEqual([null]);
  expect(started).toEqual([]);
  expect(
    screen.getByRole("link", { name: "Read the license agreement" }),
  ).toBeTruthy();
  // One way on: a Retry beside it would only ask again without the person.
  expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();

  invokeHandler = answers({
    renew_local_eval: [report({ stack: report().stack })],
    // Renewed: the stopped backend is started, which applies the new licence, and gets ready.
    run_local_eval: [
      ended,
      renewedStopped,
      report({ outcome: "completed" }),
      ready,
    ],
    cancel_local_eval: [null],
  });
  await userEvent.click(accept);
  await waitFor(() => expect(started).toEqual([startableUrls]));
  expect(renewals()).toEqual([null, requiredTerms.version]);
  // The agreement's own calls (reading it, and letting it go once accepted) aside.
  expect(
    commands().filter(
      (c) => c !== "local_eval_terms" && c !== "cancel_local_eval",
    ),
  ).toEqual([
    "run_local_eval:status",
    "renew_local_eval",
    "run_local_eval:status",
    "renew_local_eval",
    "run_local_eval:status",
    "run_local_eval:start",
    "run_local_eval:status",
  ]);
});

/**
 * The CopilotKit sign-in Desktop makes at setup lasts 30 days, as the licence does, and does not
 * slide: on the day the licence ends the sign-in has usually ended too. The real CLI then answers
 * `authentication_required` first (local_eval_ipc_tests.rs), and only once signed in asks for the
 * agreement. The window takes the person through both, one card at a time, and OpenBot starts.
 */
test("an ended licence with an ended sign-in: Sign in, then Accept and renew, then OpenBot starts", async () => {
  const ended = report({ readiness: "stopped", licence: "expired" });
  const signedOut = report({
    outcome: "blocked",
    stack: null,
    reason: "authentication-required",
  });
  invokeHandler = answers({
    run_local_eval: [ended],
    renew_local_eval: [signedOut],
    sign_in_to_copilotkit: [{ signedIn: true }],
    local_eval_terms: [requiredTerms],
    cancel_local_eval: [null],
  });
  const started: Startable[] = [];
  const screen = view({
    stack: "local-abc123",
    connected: true,
    onStart: async (startable) => {
      started.push(startable);
      return "started";
    },
  });
  const signIn = await screen.findByRole("button", {
    name: "Sign in to OpenBot",
  });
  expect(renewals()).toEqual([null]);
  // One way on, with no Retry beside it.
  expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();

  // Signed in: renewing again now asks for the agreement.
  invokeHandler = answers({
    run_local_eval: [ended],
    renew_local_eval: [blockedOnTerms],
    sign_in_to_copilotkit: [{ signedIn: true }],
    local_eval_terms: [requiredTerms],
    cancel_local_eval: [null],
  });
  await userEvent.click(signIn);
  const accept = await screen.findByRole("button", {
    name: "Accept and renew",
  });
  expect(renewals()).toEqual([null, null]);

  invokeHandler = answers({
    run_local_eval: [
      ended,
      report({ readiness: "stopped", licence: "valid" }),
      report({ outcome: "completed" }),
      ready,
    ],
    renew_local_eval: [report({ stack: report().stack })],
    cancel_local_eval: [null],
  });
  await userEvent.click(accept);
  await waitFor(() => expect(started).toEqual([startableUrls]));
  expect(renewals()).toEqual([null, null, requiredTerms.version]);
  expect(commands().filter((c) => c === "sign_in_to_copilotkit")).toHaveLength(
    1,
  );
});

/**
 * One press: Accept and renew when the CopilotKit sign-in has ended in the meantime. The real CLI
 * answers `authentication_required` before it reads an acceptance (local_eval_ipc_tests.rs), so the
 * window signs in straight away, as a signed-in app re-authenticates and carries on, and then
 * renews with the acceptance already given: no Sign in to press, and no second Accept.
 */
test("Accept and renew with the sign-in ended signs in by itself, then renews with that acceptance", async () => {
  const ended = report({ readiness: "stopped", licence: "expired" });
  invokeHandler = answers({
    run_local_eval: [ended],
    renew_local_eval: [blockedOnTerms],
    local_eval_terms: [requiredTerms],
    cancel_local_eval: [null],
  });
  const started: Startable[] = [];
  const screen = view({
    stack: "local-abc123",
    connected: true,
    onStart: async (startable) => {
      started.push(startable);
      return "started";
    },
  });
  const accept = await screen.findByRole("button", {
    name: "Accept and renew",
  });

  // The acceptance is refused for the sign-in, which then finishes, and the renewal goes through.
  const signedIn = deferred<{ signedIn: boolean }>();
  invokeHandler = answers({
    run_local_eval: [
      ended,
      ended,
      report({ readiness: "stopped", licence: "valid" }),
      report({ outcome: "completed" }),
      ready,
    ],
    renew_local_eval: [
      report({
        outcome: "blocked",
        stack: null,
        reason: "authentication-required",
      }),
      report({ stack: report().stack }),
    ],
    sign_in_to_copilotkit: [signedIn.promise],
    copilotkit_sign_in_page: [null],
    cancel_local_eval: [null],
  });
  await userEvent.click(accept);
  // Signing in began with no press of its own.
  await waitFor(() =>
    expect(
      invokeCalls.some((call) => call.command === "sign_in_to_copilotkit"),
    ).toBe(true),
  );
  expect(
    screen.queryByRole("button", { name: "Sign in to OpenBot" }),
  ).toBeNull();
  signedIn.resolve({ signedIn: true });
  await waitFor(() => expect(started).toEqual([startableUrls]));
  expect(renewals()).toEqual([
    null,
    requiredTerms.version,
    requiredTerms.version,
  ]);
});

/**
 * Two Macs on 1.2.22, 14 Dec: the licence ended, renewal asked for the agreement, and the card said
 * "The license agreement could not be shown" with Try again forever. The shell had measured the
 * Mac's free disk (27 GB, then 40.7 GB once the person cleared space) against first setup's 40 GiB,
 * though the backend was installed, and the CLI was never asked. `local_eval_terms` answers here as
 * the shell does (`window_terms`): first setup's room check unless the window asks for a renewal.
 * A shell still bringing the engine up answers that it is not ready, which the card waits out.
 */
test("an ended licence on a Mac short of first setup's room shows the agreement, and renews", async () => {
  const ended = report({ readiness: "stopped", licence: "expired" });
  const macShortOfDisk = {
    status: "engine-too-small",
    podman: true,
    cpu: false,
    memory: false,
    disk: true,
    diskGb: "26.4",
    freeOnDrive: true,
    mac: true,
  };
  let engineAnswers = false;
  const terms = (args: unknown) => {
    if (!(args as { renewal?: boolean }).renewal) return macShortOfDisk;
    if (!engineAnswers) {
      engineAnswers = true;
      return { status: "engine-not-ready" };
    }
    return requiredTerms;
  };
  const queued = answers({
    run_local_eval: [ended],
    renew_local_eval: [blockedOnTerms],
    cancel_local_eval: [null],
  });
  invokeHandler = async (command, args) =>
    command === "local_eval_terms" ? terms(args) : queued(command, args);
  const started: Startable[] = [];
  const screen = view({
    stack: "local-abc123",
    connected: true,
    onStart: async (startable) => {
      started.push(startable);
      return "started";
    },
  });
  // The engine not answering at first is waited out, never a dead end.
  const accept = await screen.findByRole(
    "button",
    { name: "Accept and renew" },
    { timeout: 10_000 },
  );
  expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
  expect(
    invokeCalls.filter((call) => call.command === "local_eval_terms").length,
  ).toBe(2);

  const renewed = answers({
    renew_local_eval: [report({ stack: report().stack })],
    run_local_eval: [
      ended,
      report({ readiness: "stopped", licence: "valid" }),
      report({ outcome: "completed" }),
      ready,
    ],
    cancel_local_eval: [null],
  });
  invokeHandler = async (command, args) =>
    command === "local_eval_terms" ? terms(args) : renewed(command, args);
  await userEvent.click(accept);
  await waitFor(() => expect(started).toEqual([startableUrls]));
  expect(renewals()).toEqual([null, requiredTerms.version]);
}, 20_000);

test("an ended licence that could not be renewed says so, and Retry renews again", async () => {
  invokeHandler = answers({
    run_local_eval: [report({ readiness: "stopped", licence: "expired" })],
    renew_local_eval: [new Error("timeout")],
  });
  const started: Startable[] = [];
  const screen = view({
    stack: "local-abc123",
    connected: true,
    onStart: async (startable) => {
      started.push(startable);
      return "started";
    },
  });
  const retry = await screen.findByRole("button", { name: "Retry" });
  expect(renewals()).toEqual([null]);
  invokeHandler = answers({
    run_local_eval: [
      report({ readiness: "stopped", licence: "expired" }),
      ready,
    ],
    renew_local_eval: [report({ stack: report().stack })],
  });
  await userEvent.click(retry);
  await waitFor(() => expect(started).toEqual([startableUrls]));
  expect(renewals()).toEqual([null, null]);
});

/**
 * A Mac on 1.2.23, 16 Dec: the licence ended, and after Accept and renew the licence service refused
 * it ("The previous local evaluation license could not be verified."). The CopilotKit sign-in had
 * been moved to another organization in a terminal. The window said "OpenBot couldn't renew it.
 * Retry." and Retry sent the same licence and the same sign-in, for four days. Now the refusal
 * names the licence's organization, and signing in to it renews.
 */
test("a renewal refused for another organization's sign-in offers the sign-in to the licence's organization, which renews", async () => {
  const ended = report({ readiness: "stopped", licence: "expired" });
  invokeHandler = answers({
    run_local_eval: [ended],
    renew_local_eval: [blockedOnTerms],
    local_eval_terms: [requiredTerms],
    cancel_local_eval: [null],
  });
  const started: Startable[] = [];
  const screen = view({
    stack: "local-abc123",
    connected: true,
    onStart: async (startable) => {
      started.push(startable);
      return "started";
    },
  });
  const accept = await screen.findByRole("button", {
    name: "Accept and renew",
  });
  invokeHandler = answers({
    run_local_eval: [ended],
    renew_local_eval: [
      report({
        outcome: "failed",
        stack: null,
        reason: "licence-unverified",
        licenceOrganization: "Globex",
        signedInOrganization: "Acme",
      }),
    ],
    cancel_local_eval: [null],
  });
  await userEvent.click(accept);
  const signIn = await screen.findByRole("button", {
    name: "Sign in to Globex",
  });
  // The one way on: no Retry, which would only be refused again.
  expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();
  expect(screen.getByText(/signed in to Acme/)).toBeTruthy();

  invokeHandler = answers({
    sign_in_to_copilotkit: [{ signedIn: true }],
    run_local_eval: [
      ended,
      report({ readiness: "stopped", licence: "valid" }),
      report({ outcome: "completed" }),
      ready,
    ],
    renew_local_eval: [report({ stack: report().stack })],
    cancel_local_eval: [null],
  });
  await userEvent.click(signIn);
  await userEvent.click(
    await screen.findByRole("button", { name: "Sign out and continue" }),
  );
  await waitFor(() => expect(started).toEqual([startableUrls]));
  expect(
    invokeCalls.find((call) => call.command === "sign_in_to_copilotkit")?.args,
  ).toMatchObject({ switchAccount: true });
  // Renewed with the acceptance the person gave, after the sign-in.
  expect(renewals()).toEqual([
    null,
    requiredTerms.version,
    requiredTerms.version,
  ]);
});

/**
 * The same, found before anything is sent: the shell compares the licence's organization with the
 * sign-in's and doesn't send a renewal that would be refused (`local_eval::renew_checked`). The
 * window shows the same one step.
 */
test("a licence for another organization than the sign-in is said before renewing, with the sign-in to it", async () => {
  invokeHandler = answers({
    run_local_eval: [report({ readiness: "stopped", licence: "expired" })],
    renew_local_eval: [
      report({
        outcome: "blocked",
        stack: null,
        reason: "other-organization",
        licenceOrganization: "Globex",
        signedInOrganization: "Acme",
      }),
    ],
  });
  const screen = view({
    stack: "local-abc123",
    connected: true,
    onStart: async () => "started",
  });
  expect(
    await screen.findByRole("button", { name: "Sign in to Globex" }),
  ).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();
});

/**
 * Refused with the sign-in in the licence's own organization (or one OpenBot couldn't name): no
 * step in OpenBot can change the answer, so the window says to get help, with the logs, and offers
 * no Retry that would only be refused again.
 */
test("a renewal refused in the licence's own organization says to get help, with no Retry", async () => {
  for (const names of [
    { licenceOrganization: "Acme", signedInOrganization: "Acme" },
    {},
  ]) {
    invokeHandler = answers({
      run_local_eval: [report({ readiness: "stopped", licence: "expired" })],
      renew_local_eval: [
        report({
          outcome: "failed",
          stack: null,
          reason: "licence-unverified",
          ...names,
        }),
      ],
    });
    const screen = view({
      stack: "local-abc123",
      connected: true,
      onStart: async () => "started",
    });
    expect(
      await screen.findByRole("link", { name: "Get setup help" }),
    ).toBeTruthy();
    expect(screen.getByRole("button", { name: "Copy logs" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();
    expect(screen.queryByRole("button", { name: /^Sign in/ })).toBeNull();
    cleanup();
    invokeCalls = [];
  }
});

/**
 * Renewing before the licence ends, the way a signed-in app refreshes its access before it lapses:
 * from 14 days out OpenBot asks for a new licence on its own at each start. Where CopilotKit asks
 * for the agreement first, OpenBot still starts, and its page asks the person (the banner).
 */
test("a licence ending within 14 days is renewed on its own, and never holds up the start", async () => {
  const { setSystemTime } = await import("bun:test");
  const now = Date.parse("2026-12-01T12:00:00.000Z");
  setSystemTime(new Date(now));
  try {
    for (const [daysLeft, renewal, renewed] of [
      // Out of the window: nothing is asked.
      [20, null, false],
      // In it: renewed with no agreement, where CopilotKit asks for none.
      [10, report({ stack: report().stack }), true],
      // In it, and CopilotKit asks for the agreement: OpenBot starts anyway.
      [3, blockedOnTerms, true],
    ] as const) {
      const ending = report({
        readiness: "ready",
        licence: "valid",
        licenceExpiresAt: new Date(now + daysLeft * DAY_MS).toISOString(),
      });
      invokeHandler = answers({
        run_local_eval: [ending],
        ...(renewal ? { renew_local_eval: [renewal] } : {}),
      });
      const started: Startable[] = [];
      view({
        stack: "local-abc123",
        connected: true,
        onStart: async (startable) => {
          started.push(startable);
          return "started";
        },
      });
      await waitFor(() => expect(started).toEqual([startableUrls]));
      expect(renewals()).toEqual(renewed ? [null] : []);
      cleanup();
      invokeCalls = [];
    }
  } finally {
    setSystemTime();
  }
});

test("polling is bounded, and says so when Intelligence never became ready", async () => {
  invokeHandler = answers({ run_local_eval: [starting] });
  const screen = view({
    stack: "local-abc123",
    connected: true,
    pollDelays: [0, 0],
  });
  await screen.findByText(
    "OpenBot didn't get ready in time. Retry to check again.",
  );
  expect(statusCalls()).toHaveLength(3);
  expect(screen.getByRole("button", { name: "Retry" })).toBeTruthy();
  // The log says why the wait ended, with how long it took and what the back end last said
  // (`back_end_wait_ended`): a five-minute wait on Windows had left no line at all.
  expect(
    invokeCalls.filter((call) => call.command === "back_end_wait_ended"),
  ).toEqual([
    {
      command: "back_end_wait_ended",
      args: { why: "OpenBot didn't get ready in time. Retry to check again." },
    },
  ]);
});

/**
 * Found in a dogfooding report on a Mac (Desktop 1.1.2): the container engine stalled for a few
 * minutes, the CLI took 115 seconds to list the backend's services, and the one status call ran out
 * at its 120-second limit. The window stopped at that first check and said "OpenBot took too long
 * to set up", the sentence for a setup that ran 30 minutes. Retry, once the engine was back,
 * answered at once. A status call that runs out of time is asked again on the wait's schedule.
 */
test("a status call that runs out of time is asked again, and the backend that answers next starts OpenBot", async () => {
  const answers = ["timeout", "timeout", ready];
  invokeHandler = async (command) => {
    if (command !== "run_local_eval") throw new Error(`unexpected ${command}`);
    const next = answers.shift() ?? ready;
    if (next === "timeout") throw "timeout";
    return next;
  };
  const started: Startable[] = [];
  view({
    stack: "local-abc123",
    connected: true,
    pollDelays: [0, 0, 0],
    onStart: async (startable) => {
      started.push(startable);
      return "started";
    },
  });
  await waitFor(() => expect(started).toEqual([startableUrls]));
  expect(statusCalls()).toHaveLength(3);
  expect(document.body.textContent).not.toContain(
    "OpenBot took too long to set up",
  );
});

/**
 * Found on the Windows pass of the fix above: after the backend's CPU was held back for four and a
 * half minutes, its first answer once it caught up was degraded, its checks still failing, and the
 * wait ended at once with "OpenBot is running but not working properly". Coming back from a slow
 * spell, degraded is waited on like a backend still starting.
 */
test("a degraded answer after a status call ran out of time is waited on, and the ready one after it starts OpenBot", async () => {
  const answers: unknown[] = [
    "timeout",
    report({ readiness: "degraded", licence: "valid", checksPassed: false }),
    ready,
  ];
  invokeHandler = async (command) => {
    if (command !== "run_local_eval") throw new Error(`unexpected ${command}`);
    const next = answers.shift() ?? ready;
    if (next === "timeout") throw "timeout";
    return next;
  };
  const started: Startable[] = [];
  view({
    stack: "local-abc123",
    connected: true,
    pollDelays: [0, 0, 0],
    onStart: async (startable) => {
      started.push(startable);
      return "started";
    },
  });
  await waitFor(() => expect(started).toEqual([startableUrls]));
  expect(statusCalls()).toHaveLength(3);
  expect(document.body.textContent).not.toContain(
    "OpenBot is running but not working properly",
  );
});

test("a backend that never answers a status call says so, and Retry checks again", async () => {
  invokeHandler = async (command) => {
    if (command === "run_local_eval") throw "timeout";
    if (command === "back_end_wait_ended") return null;
    throw new Error(`unexpected ${command}`);
  };
  const screen = view({
    stack: "local-abc123",
    connected: true,
    pollDelays: [0, 0],
  });
  await screen.findByText(
    "OpenBot's services didn't answer in time. Retry to check again.",
  );
  expect(statusCalls()).toHaveLength(3);
  expect(document.body.textContent).not.toContain(
    "OpenBot took too long to set up",
  );
  expect(screen.getByRole("button", { name: "Retry" })).toBeTruthy();
});

/**
 * Found in a dogfooding report on a Mac, Podman: the server stopped mid-use and the window went
 * back to setup. On Retry the back end said `degraded`, its checks failing, with six of eight
 * services ready and the other two running but not ready yet. The window gave up on that first
 * answer ("after 0.0s and 1 checks"), though the services were on their way up.
 */
const NOT_WORKING =
  "OpenBot is running but not working properly. Retry to start it again.";
function servicesComingUp(): LocalReport {
  const base = report({
    readiness: "degraded",
    licence: "valid",
    checksPassed: false,
  });
  return {
    ...base,
    stack: base.stack && {
      ...base.stack,
      observed: {
        running: true,
        services: [
          { name: "cpki-app-api-6d9f", phase: "Running", ready: true },
          { name: "cpki-gateway-7c4b", phase: "Running", ready: true },
          { name: "cpki-learning-agent-756b", phase: "Running", ready: false },
          {
            name: "cpki-local-object-storage-0",
            phase: "Running",
            ready: false,
          },
        ],
      },
    },
  };
}

test("Retry waits for a back end whose services are still coming up, and opens OpenBot once it is ready", async () => {
  invokeHandler = answers({
    run_local_eval: [servicesComingUp(), servicesComingUp(), ready],
  });
  const started: Startable[] = [];
  const screen = view({
    stack: "local-abc123",
    connected: true,
    onStart: async (startable) => {
      started.push(startable);
      return "started";
    },
  });
  await waitFor(() => expect(started).toEqual([startableUrls]));
  expect(statusCalls()).toHaveLength(3);
  expect(screen.queryByText(NOT_WORKING)).toBeNull();
  expect(
    invokeCalls.filter((call) => call.command === "back_end_wait_ended"),
  ).toEqual([]);
});

test("a back end whose services never come up is waited on for the limit, then says Retry", async () => {
  invokeHandler = answers({ run_local_eval: [servicesComingUp()] });
  const screen = view({
    stack: "local-abc123",
    connected: true,
    pollDelays: [0, 0],
  });
  await screen.findByText(NOT_WORKING);
  expect(statusCalls()).toHaveLength(3);
  expect(screen.getByRole("button", { name: "Retry" })).toBeTruthy();
  // The log says how long it waited and what the back end last said (`back_end_wait_ended`).
  expect(
    invokeCalls.filter((call) => call.command === "back_end_wait_ended"),
  ).toEqual([{ command: "back_end_wait_ended", args: { why: NOT_WORKING } }]);
});

test("services coming up behind a short disk or an update on record still stop at the first answer", async () => {
  const coming = servicesComingUp();
  const shortDisk: LocalReport = {
    ...coming,
    shortfall: {
      podman: true,
      cpu: false,
      memory: false,
      disk: false,
      recovering: true,
      wsl: true,
      drive: "C:",
    },
  };
  const onRecord: LocalReport = {
    ...coming,
    stack: coming.stack && {
      ...coming.stack,
      updateInProgress: true,
      unfinishedUpdate: {
        to: "0.16.0-rc.13",
        prepared: false,
        stoppedDownloading: false,
        failedStep: "dependencies-install",
      },
    },
  };
  for (const [answer, said] of [
    [
      shortDisk,
      "OpenBot is recovering from low disk space. Wait a few minutes, then Retry.",
    ],
    [onRecord, NOT_WORKING],
  ] as const) {
    invokeHandler = answers({ run_local_eval: [answer] });
    const screen = view({ stack: "local-abc123", connected: true });
    await screen.findByRole("button", { name: "Retry" });
    expect(row(screen, WAIT).textContent).toContain(said);
    expect(statusCalls()).toHaveLength(1);
    cleanup();
    invokeCalls = [];
  }
});

test("Cancel stops the running CLI call by its own attempt, and Retry resumes there", async () => {
  const pending = deferred<LocalReport>();
  invokeHandler = async (command) => {
    if (command === "set_up_local_eval") return pending.promise;
    if (command === "cancel_local_eval") {
      pending.reject("cancelled");
      return null;
    }
    throw new Error(`unexpected ${command}`);
  };
  const screen = view();
  await userEvent.click(await screen.findByRole("button", { name: "Cancel" }));
  const setup = invokeCalls.find(
    (call) => call.command === "set_up_local_eval",
  );
  expect(
    invokeCalls.find((call) => call.command === "cancel_local_eval")?.args,
  ).toEqual({
    attempt: (setup?.args as { attempt: string } | undefined)?.attempt,
  });
  await waitFor(() =>
    expect(row(screen, SETUP).textContent).toContain(
      "Stopped at your request before it finished.",
    ),
  );
  invokeHandler = answers({ set_up_local_eval: [blockedOnTerms] });
  await userEvent.click(screen.getByRole("button", { name: "Retry" }));
  await waitFor(() =>
    expect(commands().filter((c) => c === "set_up_local_eval")).toHaveLength(2),
  );
});

test("polling stops when cancelled", async () => {
  invokeHandler = async (command) => {
    if (command === "run_local_eval") return starting;
    throw new Error(`unexpected ${command}`);
  };
  const screen = view({
    stack: "local-abc123",
    connected: true,
    pollDelays: [60_000],
  });
  await waitFor(() => expect(statusCalls()).toHaveLength(1));
  await userEvent.click(await screen.findByRole("button", { name: "Cancel" }));
  await screen.findByRole("button", { name: "Retry" });
  expect(statusCalls()).toHaveLength(1);
  expect(screen.queryByRole("button", { name: "Cancel" })).toBeNull();
});

/*
 * Closing the window halts the setup and asks the CLI to stop, but the call it made settles only once the CLI has. The
 * download it followed was asked about every second until then, from a window no longer there: in App.test.tsx those
 * asks landed in later tests, one of which counts every call the window makes while it quits.
 */
test("a closed window stops asking how far the download has got, before the CLI call it followed has settled", async () => {
  invokeHandler = async (command) => {
    if (command === "set_up_local_eval") return new Promise(() => {});
    if (command === "cancel_local_eval") return null;
    if (command === "local_eval_download") return null;
    throw new Error(`unexpected ${command}`);
  };
  const screen = view();
  const asked = () =>
    invokeCalls.filter((call) => call.command === "local_eval_download").length;
  await waitFor(() => expect(asked()).toBe(1));
  screen.unmount();
  expect(
    invokeCalls.filter((call) => call.command === "cancel_local_eval"),
  ).toHaveLength(1);
  // Past the next ask (DOWNLOAD_EVERY_MS, one second): none comes.
  await new Promise((resolve) => setTimeout(resolve, 1_300));
  expect(asked()).toBe(1);
});

test("a stopped stack is started, then polled", async () => {
  const stopped = report({ readiness: "stopped", licence: "valid" });
  invokeHandler = async (command, args) => {
    const action = (args as { action?: string }).action;
    if (command === "run_local_eval" && action === "start") return report();
    if (command === "run_local_eval") {
      return invokeCalls.some(
        (call) => (call.args as { action?: string }).action === "start",
      )
        ? ready
        : stopped;
    }
    throw new Error(`unexpected ${command}`);
  };
  const started: Startable[] = [];
  view({
    stack: "local-abc123",
    connected: true,
    onStart: async (startable) => {
      started.push(startable);
      return "started";
    },
  });
  await waitFor(() => expect(started).toEqual([startableUrls]));
  expect(commands()).toEqual([
    "run_local_eval:status",
    "run_local_eval:start",
    "run_local_eval:status",
  ]);
});

/**
 * 1.0.0 on Windows: a used install relaunched with its back end's disk nearly full said only "The
 * back end stopped with an error partway through." The start the window runs on a stopped stack now
 * comes back from `local_eval::checked_call` naming the disk, as `local_eval.rs` reports it.
 */
test("a relaunch whose start fails on a nearly full disk names the disk on its row, with Retry", async () => {
  const stopped = report({ readiness: "stopped", licence: "valid" });
  invokeHandler = async (command, args) => {
    const action = (args as { action?: string }).action;
    if (command === "run_local_eval" && action === "start") {
      return report({
        outcome: "failed",
        stack: null,
        reason: "resources-short",
        shortfall: {
          podman: true,
          cpu: false,
          memory: false,
          disk: true,
          diskGb: "30.5",
          nearlyFull: true,
          diskSizeGb: "1006.8",
          wsl: true,
          drive: "C:",
        },
      });
    }
    if (command === "run_local_eval") return stopped;
    throw new Error(`unexpected ${command}`);
  };
  const screen = view({ stack: "local-abc123", connected: true });
  await screen.findByRole("button", { name: "Retry" });
  const waiting = row(screen, WAIT).textContent;
  expect(waiting).toContain(
    "OpenBot is nearly out of disk space. It has 30.5 GB free of 1006.8 GB. Free up space on drive C:, then Retry.",
  );
  expect(waiting).not.toContain("partway through");
  expect(commands()).toEqual(["run_local_eval:status", "run_local_eval:start"]);
});

/**
 * Windows, after space was freed: Retry reads the status of the back end the failed start left
 * running, which says `degraded`, and the row said only "OpenBot is running but not working properly. Retry to start it again."
 * while k3s still reported low disk. `local_eval::checked_when_unhealthy` now says why.
 */
test("a backend running but not healthy after low disk says it is recovering, and Retry asks again", async () => {
  const recovering = report({
    readiness: "degraded",
    licence: "valid",
    shortfall: {
      podman: true,
      cpu: false,
      memory: false,
      disk: false,
      recovering: true,
      wsl: true,
      drive: "C:",
    },
  });
  invokeHandler = answers({ run_local_eval: [recovering, ready] });
  const started: Startable[] = [];
  const screen = view({
    stack: "local-abc123",
    connected: true,
    onStart: async (startable) => {
      started.push(startable);
      return "started";
    },
  });
  const retry = await screen.findByRole("button", { name: "Retry" });
  const waiting = row(screen, WAIT).textContent;
  expect(waiting).toContain(
    "OpenBot is recovering from low disk space. Wait a few minutes, then Retry.",
  );
  expect(waiting).not.toContain("running but not healthy");
  await userEvent.click(retry);
  await waitFor(() => expect(started).toEqual([startableUrls]));
  expect(commands()).toEqual([
    "run_local_eval:status",
    "run_local_eval:status",
  ]);
});

test("a start that fails stops at its row, and Retry starts again without asking the CLI", async () => {
  invokeHandler = answers({ run_local_eval: [ready] });
  let starts = 0;
  const screen = view({
    stack: "local-abc123",
    connected: true,
    onStart: async () => (++starts > 1 ? "started" : "failed"),
  });
  await waitFor(() =>
    expect(row(screen, START).textContent).toContain("OpenBot did not start."),
  );
  await userEvent.click(screen.getByRole("button", { name: "Retry" }));
  await waitFor(() => expect(starts).toBe(2));
  expect(statusCalls()).toHaveLength(1);
});

/**
 * OpenBot itself failing to start is not Intelligence stopping. After a refused Start the AI screen
 * said "Intelligence stopped" over a stack the CLI reported ready and licensed.
 */
test("a start that fails says OpenBot did not start, not that Intelligence stopped", async () => {
  invokeHandler = answers({ run_local_eval: [ready] });
  const screen = view({
    stack: "local-abc123",
    connected: true,
    status: true,
    onStart: async () => "failed",
  });
  const card = await screen.findByRole("alert", { name: "OpenBot" });
  expect(card.textContent).toContain("OpenBot did not start");
  expect(card.textContent).toContain("Everything else is ready");
  expect(card.textContent).not.toContain("Setup stopped");
  expect(within(card).getByRole("button", { name: "Retry" })).toBeTruthy();
});

/**
 * A Start the window put off until OpenBot is installed again is not one that failed. Saying "OpenBot
 * did not start" over it sent a person who had changed nothing to look for a problem.
 */
test("a start that is put off says nothing, and starts on the next go-ahead", async () => {
  invokeHandler = answers({ run_local_eval: [ready, ready] });
  let starts = 0;
  let sequence!: ReturnType<typeof useLocalSequence>;
  function Window() {
    sequence = useLocalSequence({
      root: "/tmp/openbot",
      stack: "local-abc123",
      connected: true,
      onStart: async () => (++starts > 1 ? "started" : "deferred"),
      pollDelays: [0, 0, 0],
    });
    return (
      <>
        <LocalStatus sequence={sequence} />
        <LocalIntelligence sequence={sequence} />
      </>
    );
  }
  const screen = render(<Window />);
  sequence.start();
  await waitFor(() => expect(starts).toBe(1));
  await waitFor(() => expect(sequence.running).toBe(false));
  expect(screen.queryByRole("alert")).toBeNull();
  expect(screen.queryByText(/did not start/)).toBeNull();
  expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();
  sequence.start();
  await waitFor(() => expect(starts).toBe(2));
  expect(screen.queryByRole("alert")).toBeNull();
});

test("without auto, nothing runs until Start OpenBot is chosen", async () => {
  invokeHandler = answers({ run_local_eval: [ready] });
  const started: Startable[] = [];
  const screen = view({
    stack: "local-abc123",
    connected: true,
    auto: false,
    onStart: async (startable) => {
      started.push(startable);
      return "started";
    },
  });
  await new Promise((resolve) => setTimeout(resolve, 10));
  expect(invokeCalls).toEqual([]);
  await userEvent.click(screen.getByRole("button", { name: "Start OpenBot" }));
  await waitFor(() => expect(started).toEqual([startableUrls]));
});

test("prepare runs to ready and waits for the go-ahead, which starts at once", async () => {
  invokeHandler = answers({
    set_up_local_eval: [report()],
    connect_local_eval: [connection()],
    run_local_eval: [ready],
  });
  const started: Startable[] = [];
  const screen = view({
    prepare: true,
    onStart: async (startable) => {
      started.push(startable);
      return "started";
    },
  });
  await waitFor(() =>
    expect(row(screen, WAIT).textContent).toContain("Complete"),
  );
  expect(screen.queryByRole("alert", { name: "Setup" })).toBeNull();
  expect(screen.queryByRole("listitem", { name: START })).toBeNull();
  expect(started).toEqual([]);
  // No Start OpenBot once it has run: the go-ahead comes from the screen in front.
  expect(screen.queryByRole("button")).toBeNull();
  cleanup();
  invokeCalls = [];
});

test("the screen in front hears nothing while Intelligence works, and a stop interrupts it", async () => {
  invokeHandler = answers({
    set_up_local_eval: [new Promise(() => {})],
    cancel_local_eval: [null],
  });
  const working = view({ prepare: true, offerStart: false });
  await waitFor(() =>
    expect(row(working, SETUP).textContent).toContain("Step 1 of 4"),
  );
  expect(working.queryByRole("alert", { name: "Setup" })).toBeNull();
  expect(row(working, SETUP).parentElement?.className).toBe("steps");
  expect(working.queryByRole("region", { name: "How far along" })).toBeNull();
  cleanup();
  invokeCalls = [];

  invokeHandler = answers({
    set_up_local_eval: [
      report({ outcome: "blocked", stack: null, reason: "port-unavailable" }),
    ],
    cancel_local_eval: [null],
  });
  const failed = view({ prepare: true });
  const stopped = await failed.findByRole("alert", { name: "Setup" });
  expect(stopped.textContent).toContain("Setup stopped");
  expect(stopped.textContent).toContain(
    "Another app is using a network port OpenBot needs. Quit that app, then Retry.",
  );
  expect(within(stopped).getByRole("button", { name: "Retry" })).toBeTruthy();
  // The logs to paste into an AI assistant, beside the card that says it stopped.
  expect(
    within(stopped).getByRole("button", { name: "Copy logs" }),
  ).toBeTruthy();
  expect(
    within(stopped).getByRole("button", { name: "Save to a file" }),
  ).toBeTruthy();
  cleanup();
  invokeCalls = [];

  invokeHandler = answers({
    set_up_local_eval: [blockedOnTerms],
    local_eval_terms: [requiredTerms],
    cancel_local_eval: [null],
  });
  const waiting = view({ prepare: true });
  const needs = await waiting.findByRole("alert", { name: "Setup" });
  expect(needs.textContent).toContain("Setup needs you");
  expect(
    await within(needs).findByRole("button", { name: "Accept" }),
  ).toBeTruthy();
});

test("the running screen offers no way to the hosted service", async () => {
  invokeHandler = answers({ set_up_local_eval: [blockedOnTerms] });
  const screen = view();
  await screen.findByRole("button", { name: "Retry" });
  expect(screen.queryByRole("button", { name: /hosted/ })).toBeNull();
});

test("failures arrive as categories, and a stack that could not be recorded as a problem", async () => {
  invokeHandler = async () => {
    throw "timeout";
  };
  const screen = view();
  await waitFor(() =>
    expect(row(screen, SETUP).textContent).toContain(
      "OpenBot took too long to set up",
    ),
  );
  invokeHandler = async () => {
    throw {
      said: "OpenBot could not save its local evaluation progress.",
      detail: "synthetic",
    };
  };
  await userEvent.click(screen.getByRole("button", { name: "Retry" }));
  expect((await screen.findByRole("alert")).textContent).toContain(
    "OpenBot could not save its local evaluation progress.",
  );
});

test("an answer OpenBot does not recognise is never echoed", async () => {
  invokeHandler = async () => {
    throw "synthetic-secret-marker";
  };
  const screen = view();
  await screen.findByRole("alert");
  expect(document.body.textContent).not.toContain("synthetic-secret-marker");
});

/**
 * On the Install screen the card follows the install's own rows, and it sat on them with no gap,
 * its border against theirs. Whatever comes before it, it stands apart.
 */
test("the card stands apart from the install rows above it", () => {
  const styles = readFileSync(join(import.meta.dir, "styles.css"), "utf8");
  const rule =
    styles.match(/\.steps\s*\+\s*\.local-alert\s*\{([^}]*)\}/)?.[1] ?? "";
  const gap = Number(rule.match(/margin-top:\s*(\d+)px/)?.[1] ?? 0);
  expect(gap).toBeGreaterThanOrEqual(12);
});
