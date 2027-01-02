import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  mock,
  setSystemTime,
  test,
} from "bun:test";
import { readFileSync } from "node:fs";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { act, cleanup, render, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { StrictMode } from "react";
import { DOESNT_UPDATE_ITSELF } from "../../shared/desktop-updates";
import { BUSINESS_FEATURE_GROUPS } from "../../shared/openbot-for-business";
import { DEFAULT_HARNESS } from "./harness";

type Invoke = (command: string, args?: unknown) => Promise<unknown>;
type ProgressEvent = {
  step: string;
  ok: boolean;
  detail: string;
  running?: boolean;
  elsewhere?: boolean;
  asks?: boolean;
  beforePrompt?: boolean;
  updating?: boolean;
  downloadBytes?: number;
  downloads?: {
    done: number;
    total: number;
    bytes: number;
    size?: number;
    bytesPerSecond?: number;
  };
};
type Deferred<T> = {
  promise: Promise<T>;
  resolve: (value: T) => void;
  reject: (error: unknown) => void;
};

let invokeCalls: Array<{ command: string; args?: unknown }> = [];
/** What `move_waiting_now` answers: a move that waits for the person, or none. */
let waitingNow: unknown = null;
/** What `move_kept_now` answers: whether the earlier OpenBot kept here is open for a look. */
let keptNow = false;
/** What `scv1_moved_to_cloud` answers: said in place of the earlier OpenBot's offer, or nothing. */
let movedNow: string | null = null;
let invokeHandler: Invoke = async () => {
  throw new Error("invoke handler was not installed");
};
const progressListeners = new Set<
  (event: { payload: ProgressEvent }) => void
>();
type QuitEvent = { seq: number; steps: ProgressEvent[] };
const quitListeners = new Set<(event: { payload: QuitEvent }) => void>();
/** The window's ear for "Windows is busy installing an update" (`setup:windows-busy`). */
const windowsBusyListeners = new Set<() => void>();
/** The window's ear for Start chosen in the Status window (`setup:start`). */
const startAskedListeners = new Set<() => void>();
/** The window's ear for what an interrupted update left of the data (`update:data-kept`). */
const dataKeptListeners = new Set<(event: { payload: string }) => void>();

/** What `local_eval_steps` answers for the CLI call running now: the steps it has finished. */
let localSteps: unknown = null;
/** What the window told the log as each `run_local_eval` answer reached it. */
const answerNotes: unknown[] = [];

mock.module("@tauri-apps/api/core", () => ({
  invoke: (command: string, args?: unknown) => {
    // These setup fixtures model the existing container-backed app.
    if (command === "native_operator_license_status")
      return Promise.resolve(null);
    // Asked every second while a CLI call runs: not a step of the sequence.
    if (command === "local_eval_steps") return Promise.resolve(localSteps);
    // Asked at a connected launch: a move that waits for the person (`waitingNow`), or none.
    if (command === "move_waiting_now")
      return typeof waitingNow === "function"
        ? Promise.resolve().then(waitingNow as () => unknown)
        : Promise.resolve(waitingNow);
    // Asked at a connected launch: the earlier OpenBot kept here after its move (`keptNow`), or none.
    if (command === "move_kept_now") return Promise.resolve(keptNow);
    // Asked with the earlier OpenBot's offer: why none is made (`movedNow`), or nothing to say.
    if (command === "scv1_moved_to_cloud") return Promise.resolve(movedNow);
    // What the window tells the log when an answer reaches it: not a step either.
    if (command === "local_eval_answer_landed") {
      answerNotes.push(args);
      return Promise.resolve(null);
    }
    invokeCalls.push({ command, args });
    return invokeHandler(command, args);
  },
}));

mock.module("@tauri-apps/api/event", () => ({
  listen: async (
    name: string,
    listener: (event: { payload: ProgressEvent }) => void,
  ) => {
    if (name === "setup:progress") progressListeners.add(listener);
    const quit = listener as unknown as (event: { payload: QuitEvent }) => void;
    if (name === "quit:progress") quitListeners.add(quit);
    const windowsBusy = listener as unknown as () => void;
    if (name === "setup:windows-busy") windowsBusyListeners.add(windowsBusy);
    if (name === "setup:start") startAskedListeners.add(windowsBusy);
    const dataKept = listener as unknown as (event: {
      payload: string;
    }) => void;
    if (name === "update:data-kept") dataKeptListeners.add(dataKept);
    return () => {
      progressListeners.delete(listener);
      quitListeners.delete(quit);
      windowsBusyListeners.delete(windowsBusy);
      startAskedListeners.delete(windowsBusy);
      dataKeptListeners.delete(dataKept);
    };
  },
}));

mock.module("./Mark", () => ({
  Mark: ({ name }: { name: string }) => <span>{name}</span>,
  // The mark a "Sign in with" button carries, by the id it was given. The real one draws that
  // vendored file, which needs Vite's glob.
  ButtonMark: ({ id }: { id: string | null }) =>
    id ? <img alt="" data-mark={id} /> : null,
  // A cloud's mark, named, as OpenBot for Business's Self-Hosted row lists them.
  MarkImage: ({ id, name }: { id: string; name: string }) => (
    <img alt={name} data-mark={id} />
  ),
}));

// Load after the Mark mock: BusinessBooker uses marks that Vite loads with import.meta.glob.
const { forgetBusinessOpened } = await import("./BusinessBooker");
const { App } = await import("./App");
const { DATABASE_CRASHING_HEADING, databaseCrashingSaid } = await import(
  "./Problem"
);
// No page replaces this one here, so the running screen comes once the window was sent to OpenBot.
// The test of the handover itself holds it as the app does.
const { handover } = await import("./handover");
const HANDOVER_HOLD_MS = handover.holdMs;
handover.holdMs = 0;
// Setup's fade before `show_openbot` (`leaveFor`): off here but in the test of the fade itself.
const HANDOVER_FADE_MS = handover.fadeMs;
handover.fadeMs = 0;
const { ShuttingDownWindow, isShuttingDownPage } = await import(
  "./ShuttingDown"
);

/*
 * The booking calendar's frame is never fetched from Calendly: a test of the window goes nowhere on
 * the web. Its frame gets an empty page, which says nothing, as a calendar that has not loaded yet.
 */
beforeAll(() =>
  GlobalRegistrator.register({
    settings: {
      fetch: {
        interceptor: {
          beforeAsyncRequest: async ({ request, window }) =>
            new URL(request.url).hostname === "calendly.com"
              ? new window.Response("<!doctype html><title></title>", {
                  headers: { "content-type": "text/html" },
                })
              : undefined,
        },
      },
    },
  }),
);
afterEach(() => {
  // Unmounting can still call (a running local step is cancelled), so clear the record after it.
  cleanup();
  // A new window: no OpenBot for Business booker has come on screen in it yet.
  forgetBusinessOpened();
  setSystemTime();
  pinnedAt = null;
  // What the window keeps between launches (`thisComputer.ts`) is one test's own.
  localStorage.clear();
  invokeCalls = [];
  waitingNow = null;
  keptNow = false;
  movedNow = null;
  localSteps = null;
  progressListeners.clear();
  quitListeners.clear();
  windowsBusyListeners.clear();
  startAskedListeners.clear();
});
afterAll(() => GlobalRegistrator.unregister());

async function renderApp(strictMode = false) {
  let view!: ReturnType<typeof render>;

  await act(async () => {
    view = render(
      strictMode ? (
        <StrictMode>
          <App />
        </StrictMode>
      ) : (
        <App />
      ),
    );
  });

  return view;
}

function setupEvents() {
  return invokeCalls
    .filter((call) => call.command === "record_setup_event")
    .map((call) => call.args);
}

/**
 * The first screen's connections to an OpenBot elsewhere, as counted: screen and outcome, whether
 * a time came with them (how long varies from run to run), and why a `failed` failed, from the
 * closed list. Nothing else may ride along.
 */
function connectEvents() {
  return setupEvents()
    .map(
      (call) =>
        (call as { event: Record<string, unknown> }).event as {
          kind: string;
          screen?: string;
          outcome?: string;
          duration_ms?: unknown;
          reason?: string;
        },
    )
    .filter((event) => event.kind === "openbot_connect")
    .map(({ screen, outcome, duration_ms, reason, ...rest }) => {
      expect(rest).toEqual({ kind: "openbot_connect" });
      if (duration_ms !== undefined) {
        expect(Number.isInteger(duration_ms) && Number(duration_ms) >= 0).toBe(
          true,
        );
      }
      // Why is said for `failed` only.
      expect(reason === undefined).toBe(outcome !== "failed");
      return {
        screen,
        outcome,
        timed: duration_ms !== undefined,
        ...(reason === undefined ? {} : { reason }),
      };
    });
}

/** Install on the first screen, past the account step, to the AI provider screen. */
async function reachAi(view: Awaited<ReturnType<typeof renderApp>>) {
  await installLocal(view);
  await view.findByRole("heading", { name: "Connect your AI" });
}

function installationCalls() {
  return invokeCalls.filter((call) =>
    ["prepare_installation", "prepare_engine"].includes(call.command),
  );
}

async function beginPendingInstallation() {
  setupRootConfiguration("/tmp/install-progress", async () =>
    emptyConfiguration(),
  );
  let preparation = deferred<void>();
  withLocalCli({
    prepare_installation: () => preparation.promise,
    set_up_local_eval: () => new Promise(() => {}),
  });
  const view = await renderApp();
  await installLocal(view);
  await view.findByRole("heading", { name: "Installing OpenBot" });
  return {
    view,
    preparation,
    retry: async () => {
      preparation = deferred<void>();
      await userEvent.click(
        view.getByRole("button", { name: "Retry installation" }),
      );
      return preparation;
    },
  };
}

async function emitQuit(payload: QuitEvent) {
  await act(async () => {
    for (const listener of quitListeners) listener({ payload });
  });
}

/**
 * One column, as every setup screen: the heading, its lede and rows in one sheet. Beside it at most
 * the setup sidebar, before it (`main > .rail + .sheet`): anything else in the window's grid would
 * get its own row or column and spread the screen apart.
 */
function expectStandardSheet(heading: HTMLElement) {
  const sheet = heading.closest(".sheet");
  expect(sheet).not.toBeNull();
  expect(sheet?.classList.contains("connection-sheet")).toBe(true);
  expect(sheet?.parentElement?.tagName).toBe("MAIN");
  const beside = [...(sheet?.parentElement?.children ?? [])].filter(
    (child) => child !== sheet,
  );
  expect(beside.every((child) => child.matches("aside.rail"))).toBe(true);
  expect(beside.length).toBeLessThanOrEqual(1);
  if (beside[0]) expect(beside[0].nextElementSibling).toBe(sheet);
  expect(sheet?.querySelector(".lede, [role=status]")).not.toBeNull();
}

/**
 * A restart that runs: its one heading, the task, is in the sidebar over its stages, beside the
 * inset page that holds what is happening now.
 */
function expectRestartRail(heading: HTMLElement): HTMLElement {
  const rail = heading.closest("aside.rail.update-history");
  expect(rail).not.toBeNull();
  expect(rail?.parentElement?.tagName).toBe("MAIN");
  expect(rail?.parentElement?.classList.contains("with-progress-rail")).toBe(
    true,
  );
  const sheet = rail?.nextElementSibling as HTMLElement;
  expect(sheet?.matches(".sheet.connection-sheet.restart-layout")).toBe(true);
  expect(sheet?.querySelector("h1")).toBeNull();
  expect(rail?.parentElement?.children).toHaveLength(2);
  return sheet;
}

/** Shutdown's one heading is in the progress sidebar, beside the current task's inset pane. */
function expectShutdownSheet(heading: HTMLElement) {
  const rail = heading.closest("aside.rail.quit-rail");
  expect(rail).not.toBeNull();
  expect(rail?.parentElement?.tagName).toBe("MAIN");
  expect(rail?.parentElement?.classList.contains("with-progress-rail")).toBe(
    true,
  );
  const sheet = rail?.nextElementSibling;
  expect(sheet?.matches(".sheet.connection-sheet.quit-layout")).toBe(true);
  expect(sheet?.querySelector("h1")).toBeNull();
  expect(sheet?.querySelector(".quit-current")).not.toBeNull();
  expect(rail?.parentElement?.children).toHaveLength(2);
}

const running = (step: string) => ({
  step,
  ok: true,
  detail: "",
  running: true,
});
const complete = (step: string) => ({
  step,
  ok: true,
  detail: "",
  running: false,
});
const failed = (step: string) => ({
  step,
  ok: false,
  detail: "",
  running: false,
});

/**
 * The background install's row, on a screen that asks for something else meanwhile: what it says,
 * how far along it is, and whether it is working (marked as the one it is on) or waiting for the
 * person. It is at the sidebar's foot, never in the step, and it never spins: the step's own wait
 * is the one spinner on the screen.
 */
function expectBehind(
  view: ReturnType<typeof render>,
  at: number,
  said: string,
  { waiting = false }: { waiting?: boolean } = {},
) {
  const row = view.getByRole("listitem", {
    name: "Preparing OpenBot",
  });
  expect(row.closest("aside.rail > .rail-foot")).not.toBeNull();
  expect(row.closest(".sheet")).toBeNull();
  expect(row.querySelector(".detail")?.textContent).toBe(said);
  expect(row.querySelector(".step-status")?.textContent).toContain(
    `Step ${at} of 4`,
  );
  expect(row.querySelector(".step-spinner")).toBeNull();
  expect(row.querySelector(".step-current") !== null).toBe(!waiting);
  expect(row.textContent?.includes("Waiting for you")).toBe(waiting);
}

/** What the Start screen's journey says is happening now, with its spinner (`StartJourney`). */
function expectJourney(view: ReturnType<typeof render>, said: string) {
  const journey = view.getByRole("region", { name: "How far along" });
  expect(journey.querySelector(".journey-said")?.textContent).toBe(said);
  expect(journey.querySelector(".step-spinner")).not.toBeNull();
  expect(journey.querySelector("progress")).not.toBeNull();
}

/** Only work already finished belongs below the current Start journey. */
function expectCompletedMilestones(
  view: ReturnType<typeof render>,
  names: string[],
) {
  const local = within(localRegion(view));
  // A restart's stages are in its sidebar, the current one among them, and the page has none.
  const rail = view.container.querySelector<HTMLElement>(
    "main > aside.update-history",
  );
  if (rail) expect(local.queryAllByRole("listitem")).toEqual([]);
  const rows = rail
    ? within(rail)
        .queryAllByRole("listitem")
        .filter((row) => within(row).queryByText("Complete"))
    : local.queryAllByRole("listitem");
  expect(rows.map((row) => row.getAttribute("aria-label"))).toEqual(names);
  for (const row of rows)
    expect(within(row).getByText("Complete")).toBeTruthy();
}

/** The page's part about OpenBot on this computer: its rows, not the sidebar's stages. */
function localRegion(view: ReturnType<typeof render>) {
  return view.getByRole("region", { name: "OpenBot on this computer" });
}

/** A status line that is still working: its words, with the setup rows' spinner beside them. */
function expectWorking(view: ReturnType<typeof render>, said: string) {
  const status = view
    .getAllByRole("status")
    .find((line) => line.textContent === said);
  expect(status?.textContent).toBe(said);
  expect(status?.querySelector(".step-spinner")).not.toBeNull();
}

function rowStatus(view: ReturnType<typeof render>, name: string) {
  return within(view.getByRole("listitem", { name }));
}

async function emitDataKept(payload: string) {
  await act(async () => {
    for (const listener of dataKeptListeners) listener({ payload });
  });
}

async function emitProgress(payload: ProgressEvent) {
  await act(async () => {
    for (const listener of progressListeners) listener({ payload });
  });
}

/** Where a test that times its downloads pins the clock, before the window reads it at all. */
const CLOCK_START = Date.UTC(2026, 11, 10, 12);
/** The time the test has pinned, or null while the clock is the real one. */
let pinnedAt: number | null = null;

/** Freezes the clock at `CLOCK_START`, so every time the window reads is one the test set. */
function pinClock() {
  pinnedAt = CLOCK_START;
  setSystemTime(pinnedAt);
}

/**
 * A download's report again, once it has run long enough for its speed to say a time from: a
 * row says no time left before 3 seconds and 5 MB (`STEADY_SECONDS`, `STEADY_BYTES`). The clock
 * moves on from the time the test pinned, never from a real reading.
 */
async function steadied(payload: ProgressEvent) {
  if (pinnedAt === null)
    throw new Error("pinClock() before the window reads the clock");
  pinnedAt += 3_500;
  setSystemTime(pinnedAt);
  await emitProgress(payload);
}

test("approved install layout keeps focused progress in the body and recovery actions in the footer", async () => {
  const { view, preparation, retry } = await beginPendingInstallation();
  const heading = view.getByRole("heading", { name: "Installing OpenBot" });
  const sheet = heading.closest<HTMLElement>(".sheet");
  expect(sheet?.matches(".setup-layout.install-layout")).toBe(true);
  expect(heading.parentElement?.matches(".setup-header-block")).toBe(true);
  expect(heading.parentElement?.parentElement).toBe(sheet);
  const body = sheet?.querySelector(":scope > .setup-body");
  const content = body?.querySelector(":scope > .setup-content");
  const progress = content?.querySelector(".setup-progress-focus");
  expect(progress).toBeTruthy();
  expect(view.queryByRole("button", { name: "Cancel" })).toBeNull();
  await emitProgress({
    step: "engine",
    ok: true,
    detail: "Docker is answering.",
  });
  await emitProgress({
    step: "images",
    ok: true,
    running: true,
    detail: "Downloading local software.",
    downloads: { done: 1, total: 5, bytes: 1_200_000_000, size: 3_400_000_000 },
  });
  expect(progress?.firstElementChild?.getAttribute("aria-label")).toBe(
    "Downloading OpenBot",
  );
  expect(progress?.textContent).toContain("1.2 GB of 3.4 GB");
  expect(progress?.textContent).toContain("Preparing this computer");
  await act(async () =>
    preparation.reject({ said: "The download was interrupted." }),
  );
  expect(content?.contains(view.getByRole("alert"))).toBe(true);
  const footer = sheet?.querySelector(":scope > .setup-footer");
  expect(footer?.contains(view.getByRole("button", { name: "Back" }))).toBe(
    true,
  );
  expect(
    footer?.contains(view.getByRole("button", { name: "Retry installation" })),
  ).toBe(true);
  const next = await retry();
  expect(view.queryByRole("alert")).toBeNull();
  await act(async () => next.resolve());
  await view.findByRole("heading", { name: "Connect your AI" });
});

/*
 * The install's rows say their time so far, counted from when the install began. Windows F showed
 * a row with neither a time so far nor a time left, under a full bar, and it looked stuck.
 */
test("installation shows its active stage immediately, with its time so far", async () => {
  const { view, preparation } = await beginPendingInstallation();
  const preparing = within(
    view.getByRole("listitem", { name: "Preparing this computer" }),
  );
  expect(
    preparing.getByText("Checking the software OpenBot needs."),
  ).toBeTruthy();
  // Running, it says how far along the install is: the first of its four parts.
  expect(preparing.getByText("Step 1 of 4")).toBeTruthy();
  expect(preparing.queryByText("✓")).toBeNull();
  expect(preparing.getByText(/· \d+s elapsed/)).toBeTruthy();
  await act(async () => preparation.resolve());
  // Installed: on to the AI provider screen. The install's rows are done; what is left, setting
  // up the rest of OpenBot, is said on one row under the choice.
  await view.findByRole("heading", { name: "Connect your AI" });
  expect(
    view.queryByRole("listitem", { name: "Preparing this computer" }),
  ).toBeNull();
  expect(
    view.queryByRole("listitem", { name: "Downloading OpenBot" }),
  ).toBeNull();
  expectBehind(
    view,
    3,
    "Setting up OpenBot on this computer. This takes a few minutes the first time.",
  );
});

/*
 * The rest of OpenBot downloads alongside OpenBot's own download, once the software OpenBot runs on
 * answers. On a live Windows run the Install step showed both at once, "Downloading OpenBot ·
 * Step 2 of 4" and "Downloading the rest of OpenBot · Step 3 of 4", each with its spinner, which
 * read as two steps at the same time. The step says one step at a time: the third once the
 * second is done, with as much of its download as has come in meanwhile.
 */
test("the Install step shows one step in progress at a time while both downloads run", async () => {
  setupRootConfiguration("/tmp/one-step", async () => emptyConfiguration());
  const preparation = deferred<void>();
  withLocalCli({
    prepare_installation: () => preparation.promise,
    set_up_local_eval: () => new Promise(() => {}),
    local_eval_download: () => ({ done: 400_000_000, total: 1_600_000_000 }),
  });
  const view = await renderApp();
  await installLocal(view);
  await view.findByRole("heading", { name: "Installing OpenBot" });
  await emitProgress({
    step: "engine",
    ok: true,
    running: false,
    detail: "The software OpenBot runs on is ready.",
  });
  await emitProgress({
    step: "images",
    ok: true,
    running: true,
    detail: "Downloading local software.",
    downloads: {
      done: 1,
      total: 5,
      bytes: 1_200_000_000,
      size: 3_400_000_000,
      bytesPerSecond: 9_000_000,
    },
  });
  // The rest of OpenBot is downloading too, and the window has heard how far it has got.
  await waitFor(() =>
    expect(
      invokeCalls.some((call) => call.command === "local_eval_download"),
    ).toBe(true),
  );
  await act(async () => new Promise((resolve) => setTimeout(resolve, 100)));
  const inProgress = () =>
    [...view.container.querySelectorAll(".step")]
      .filter((row) => row.querySelector(".mark.active"))
      .map(
        (row) =>
          `${row.getAttribute("aria-label")} | ${row.querySelector(".step-status")?.textContent?.replace(/ · [\dms ]+ elapsed$/, "")}`,
      );
  expect(inProgress()).toEqual(["Downloading OpenBot | Step 2 of 4"]);
  expect(view.container.textContent).not.toContain("Step 3 of 4");
  // Step 2 done: the third step is the one in progress, its download as far as it has got.
  await act(async () => preparation.resolve());
  await view.findByRole("heading", { name: "Connect your AI" });
  expect(inProgress()).toEqual(["Preparing OpenBot | Step 3 of 4"]);
  expect(view.container.textContent).toContain("400.0 MB of 1.6 GB");
});

test("a setup failure only a Windows restart fixes offers the restart, not Try again", async () => {
  const { view, preparation } = await beginPendingInstallation();
  await act(async () =>
    preparation.reject({
      said: "Windows needs to restart to finish setting up the software OpenBot runs on. Restart Windows, then open OpenBot again.",
      detail:
        "user-mode networking is not working in the openbot VM: host.containers.internal did not resolve in the openbot VM within 30s: podman machine ssh openbot timeout 3 getent ahostsv4 host.containers.internal exited with status 124",
      restart_windows: true,
    }),
  );
  expect(
    await view.findByRole("heading", { name: "Restart Windows to finish" }),
  ).toBeTruthy();
  expect(view.container.textContent).toContain(
    "Windows needs to restart to finish setting up the software OpenBot runs on.",
  );
  expect(view.container.textContent).not.toContain(
    "Windows Subsystem for Linux is set up.",
  );
  expect(view.queryByRole("button", { name: /Try again|Retry/ })).toBeNull();
  await userEvent.click(view.getByRole("button", { name: "Restart now" }));
  expect(invokeCalls.some((call) => call.command === "windows_restart")).toBe(
    true,
  );
});

test("installation failure stops active indicators and retry begins fresh", async () => {
  const { view, preparation, retry } = await beginPendingInstallation();
  await emitProgress({
    step: "engine",
    ok: true,
    running: false,
    detail: "Docker is answering.",
  });
  await emitProgress({
    step: "dependencies",
    ok: true,
    running: true,
    detail: "Installing the local runtime.",
  });
  await act(async () =>
    preparation.reject({ said: "The download was interrupted." }),
  );
  const installing = within(
    view.getByRole("listitem", { name: "Downloading OpenBot" }),
  );
  expect(installing.getByText("Failed")).toBeTruthy();
  expect(installing.getByText("✗")).toBeTruthy();
  expect(view.getByRole("alert").textContent).toContain(
    "The download was interrupted.",
  );
  expect(view.queryByText(/In progress|Step \d of \d/) === null).toBe(true);
  expect(view.queryByText(/elapsed/)).toBeNull();
  expect(
    within(
      view.getByRole("listitem", { name: "Preparing this computer" }),
    ).getByText("Complete"),
  ).toBeTruthy();
  // Nothing goes on to the AI step while the install has failed.
  expect(view.queryByRole("heading", { name: "Connect your AI" })).toBeNull();
  const secondAttempt = await retry();
  expect(view.queryByText("Failed")).toBeNull();
  expect(view.getByText("Step 1 of 4")).toBeTruthy();
  expect(view.queryByRole("alert")).toBeNull();
  await act(async () => secondAttempt.resolve());
  await view.findByRole("heading", { name: "Connect your AI" });
  expect(
    installationCalls().filter(
      (call) => call.command === "prepare_installation",
    ),
  ).toHaveLength(2);
});

const localListing = { outcome: "completed", stacks: [], reason: null };

function localStatus(readiness: string, licence: string) {
  return {
    outcome: "completed",
    stack: {
      id: "local-abc123",
      installedRelease: "0.15.0",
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
    readiness,
    licence,
    licenceExpiresAt: null,
    checksPassed: false,
  };
}

const localConnection = {
  outcome: "completed",
  stack: localStatus("unknown", "unknown").stack,
  reason: null,
  conflicted: false,
};

/** Local Intelligence that sets up, connects and reports ready and valid straight away. */
function readyLocal() {
  return {
    set_up_local_eval: localStatus("ready", "valid"),
    connect_local_eval: localConnection,
    run_local_eval: localStatus("ready", "valid"),
  };
}

/** The local stack's own addresses, as `localStatus` reports them. */
const LOCAL_ADDRESSES = {
  apiUrl: "http://localhost:64770",
  gatewayWsUrl: "ws://localhost:64772",
};

/** This build has a CLI; each local command answers from `local`. */
/** The agreement as the CLI reports it for a person who has already accepted it. */
const ACCEPTED_TERMS = {
  status: "required",
  accepted: true,
  version: "developer-edition-2026-10-01-web",
  url: "https://copilotkit.ai/legal/developer-edition",
  organizationName: "Acme",
};

function withLocalCli(local: Record<string, unknown>) {
  const previous = invokeHandler;
  invokeHandler = async (command, args) => {
    if (command === "list_local_eval") return localListing;
    if (command === "cancel_local_eval") return null;
    if (command === "show_openbot") return null;
    // Signed in and agreed already, unless a test says otherwise: the account step passes. The
    // CLI's `login` answers at once for a sign-in it already has, and opens no browser.
    if (
      command === "sign_in_to_copilotkit" &&
      !("sign_in_to_copilotkit" in local)
    )
      return { signedIn: true };
    if (command === "local_eval_terms" && !("local_eval_terms" in local))
      return ACCEPTED_TERMS;
    // Apps connect once signed in, unless a test says otherwise.
    if (
      command === "connect_copilotkit_apps" &&
      !("connect_copilotkit_apps" in local)
    )
      return null;
    if (command in local) {
      const answer = local[command];
      return typeof answer === "function" ? answer(args) : answer;
    }
    return previous(command, args);
  };
}

function localSequence() {
  return invokeCalls
    .map((call) => call.command)
    .filter((command) =>
      [
        "set_up_local_eval",
        "connect_local_eval",
        "run_local_eval",
        "start_stack",
        "show_openbot",
      ].includes(command),
    );
}

/** Commands that set up, connect or run local Intelligence, or stop a call. */
function localCliCalls() {
  return invokeCalls.filter((call) =>
    [
      "set_up_local_eval",
      "connect_local_eval",
      "run_local_eval",
      "cancel_local_eval",
    ].includes(call.command),
  );
}

/** A first run hands over the moment Start succeeds: OpenBot opens, and nothing is asked first. */
async function expectHandover(timeout?: number) {
  await waitFor(
    () =>
      expect(invokeCalls.some((call) => call.command === "show_openbot")).toBe(
        true,
      ),
    { timeout },
  );
  expect(invokeCalls.some((call) => call.command === "ask_the_bot")).toBe(
    false,
  );
}

/**
 * A first run's Finishing setup, once OpenBot is up: it stays, saying OpenBot is ready, and the
 * window hands over only on Open OpenBot.
 */
async function openFromFinishing(
  view: Awaited<ReturnType<typeof renderApp>>,
  timeout?: number,
) {
  const open = await view.findByRole(
    "button",
    { name: "Open OpenBot" },
    { timeout },
  );
  expect(invokeCalls.some((call) => call.command === "show_openbot")).toBe(
    false,
  );
  expect(view.getByRole("heading", { name: "Finishing setup" })).toBeTruthy();
  await userEvent.click(open);
  await expectHandover();
}

/** The first screen's Install, which with a CLI installs OpenBot and local Intelligence. */
async function installLocal(view: Awaited<ReturnType<typeof renderApp>>) {
  await userEvent.click(view.getByRole("button", { name: "Install" }));
  // Install first looks at what this computer needs, where nothing has yet: let that answer.
  await act(async () => new Promise((resolve) => setTimeout(resolve, 0)));
}

/** Words about the software underneath, which no local screen says. */
// Docker is not here: Docker Desktop is an app a person may already have, and its prompts and
// agreements show windows of its own, so a screen names it when it waits on one. See
// `plainInstallSteps`. Podman is: OpenBot installs it, and a person reads "the software OpenBot
// runs on" instead. The log names it.
const JARGON = [
  /\bCLI\b/,
  /Container engine/i,
  /Engine machine/i,
  /k3d/i,
  /k3s/i,
  /\bHelm\b/,
  /Podman/,
  /\bWSL\b/,
  /Windows Subsystem for Linux/,
  /Intelligence/,
];

function expectPlain(view: Awaited<ReturnType<typeof renderApp>>) {
  const text = view.container.textContent ?? "";
  for (const word of JARGON) expect(text).not.toMatch(word);
}

/** The section the screen is in, as the section list marks it. */
function stepLabel(view: Awaited<ReturnType<typeof renderApp>>) {
  return view.container.querySelector('[aria-current="step"]')?.textContent;
}

function buttons(view: Awaited<ReturnType<typeof renderApp>>) {
  return view
    .getAllByRole("button")
    .map((button) => button.textContent)
    .sort();
}

async function chooseOpenAi(view: Awaited<ReturnType<typeof renderApp>>) {
  await userEvent.click(await view.findByRole("radio", { name: /OpenAI/ }));
  await userEvent.type(view.getByLabelText("OpenAI API key"), "model-test-key");
  await userEvent.click(view.getByRole("button", { name: "Continue" }));
}

/*
 * The ways to run OpenBot, as they are sold: OpenBot (Self-Contained) on this computer, and OpenBot
 * for Business, whose two ways to run (Cloud, and Self-Hosted on a company's own cloud or on-prem)
 * both book a call. Before, Self-hosted meant this computer and OpenBot Cloud was a greyed tile of
 * its own beside OpenBot for Business.
 */
test("the first screen offers OpenBot (Self-Contained), then OpenBot for Business with Cloud and Self-Hosted, and says what this computer needs and why", async () => {
  setupRootConfiguration("/tmp/local-eval-welcome", async () =>
    emptyConfiguration(),
  );
  withLocalCli({ "plugin:opener|open_url": null });
  const view = await renderApp();
  expect(view.getByRole("heading", { name: "Set up OpenBot" })).toBeTruthy();
  const radios = view.getAllByRole("radio") as HTMLInputElement[];
  expect(radios.map((radio) => radio.closest("label")?.textContent)).toEqual([
    "OpenBot (Self-Contained)Everything runs on this computer, for trying it or personal use.",
    "CloudWe run it for you.",
    "Self-HostedYour own cloud or on-prem.",
  ]);
  expect(radios.map((radio) => [radio.checked, radio.disabled])).toEqual([
    [true, false],
    [false, false],
    [false, false],
  ]);
  // Cloud and Self-Hosted are OpenBot for Business's, in one group that says it books a call.
  const business = view.getByRole("group", { name: "OpenBot for Business" });
  expect(business.textContent).toContain(
    "For your whole team. Book a demo to see it.",
  );
  expect(
    [...business.querySelectorAll('input[type="radio"]')].map(
      (radio) => (radio as HTMLInputElement).value,
    ),
  ).toEqual(["business-cloud", "business-own-cloud"]);
  // Self-Hosted names the clouds it runs on by their marks.
  expect(
    [
      ...(radios[2]?.closest("label")?.querySelectorAll("img[data-mark]") ??
        []),
    ].map((mark) => [mark.getAttribute("data-mark"), mark.getAttribute("alt")]),
  ).toEqual([
    ["aws", "AWS"],
    ["azure", "Azure"],
    ["google-cloud", "Google Cloud"],
    ["kubernetes", "Kubernetes"],
  ]);
  // No OpenBot Cloud of its own: it is part of OpenBot for Business.
  expect(view.queryByText("OpenBot Cloud")).toBeNull();
  expect(view.queryByText("Coming soon.")).toBeNull();
  // "Self-hosted" is OpenBot for Business's word for a company's own cloud, and nothing else's.
  expect(view.container.textContent?.match(/self-hosted/gi)).toEqual([
    "Self-Hosted",
  ]);
  // What Self-Contained asks of this computer, and why: every part of OpenBot runs on it.
  expect(
    view.getByRole("heading", { name: "What this computer needs" }),
  ).toBeTruthy();
  expect(
    [...view.container.querySelectorAll(".lede")].map((p) => p.textContent),
  ).toEqual([
    "Every part of OpenBot runs on this computer: the app, its server and database, your Bots' memory, and a computer for each Bot to work on.",
    "Setup takes 1 to 10 minutes, depending on your internet speed. Next, your browser opens so you can sign in and get a free license key.",
  ]);
  expect(
    view.queryByRole("heading", { name: "Get your free license key" }),
  ).toBeNull();
  expect(
    [...view.container.querySelectorAll(".needs-list li")].map(
      (item) => item.textContent,
    ),
  ).toEqual([
    "A Mac or a 64-bit Windows PC",
    "16 GB of memory or more",
    "4 CPU cores or more",
    "20 GB of free disk space",
  ]);
  // Connecting to a company's own OpenBot is a link under the rows, not one of them. No booking
  // link of its own: OpenBot for Business is the booking.
  const connect = view.getByRole("button", { name: "Connect to it" });
  expect(connect.parentElement?.textContent).toBe(
    "Already have OpenBot at work? Connect to it.",
  );
  expect(connect.closest("label")).toBeNull();
  expect(view.queryByRole("link", { name: "Book a demo" })).toBeNull();
  expect(view.queryByText(/No OpenBot at your company yet/)).toBeNull();
  expect(buttons(view)).toEqual(["Connect to it", "Install"]);
  expectPlain(view);
  expect(localCliCalls()).toEqual([]);
});

/*
 * OpenBot for Business books a call. Each way picked is its own page: what that way means (the
 * clouds' marks for Self-Hosted only), the booking calendar right on the page, and what it adds in
 * its three groups. Never an address to type. (Dogfooding, Dec 28: the page was a wall of text,
 * with the calendar one click away behind Book a demo.)
 */
test("picking OpenBot for Business shows its way, the calendar on the page and what it adds", async () => {
  setupRootConfiguration("/tmp/business-booker", async () =>
    emptyConfiguration(),
  );
  withLocalCli({
    connection: THIS_COMPUTER,
    record_setup_event: null,
    "plugin:opener|open_url": null,
  });
  const view = await renderApp();
  // Nothing goes to Calendly before OpenBot for Business is picked.
  expect(view.queryByTitle("Booking calendar")).toBeNull();
  const business = view.getByRole("radio", {
    name: /^Cloud/,
  }) as HTMLInputElement;
  await userEvent.click(business);
  expect(business.checked).toBe(true);
  expect(
    view.getByRole("radio", { name: /^OpenBot \(Self-Contained\)/ }),
  ).toHaveProperty("checked", false);
  // No address and no Connect: that is the link under the rows.
  expect(view.queryByLabelText("Your company's OpenBot address")).toBeNull();
  expect(view.queryByRole("button", { name: "Connect" })).toBeNull();
  expect(view.queryByRole("button", { name: "Install" })).toBeNull();
  expect(
    view.queryByRole("heading", { name: "What this computer needs" }),
  ).toBeNull();
  const page = () => document.querySelector(".sheet") as HTMLElement;
  // Cloud's way: we run it, and no clouds' marks on the page.
  expect(
    view.getByText("We run OpenBot for you on OpenBot Cloud."),
  ).toBeTruthy();
  expect(page().querySelectorAll(".cloud-mark")).toHaveLength(0);
  // The calendar, with no click: OpenBot for Business's Calendly event, as an inline embed.
  expect(view.queryByRole("button", { name: "Book a demo" })).toBeNull();
  const calendar = view.getByTitle("Booking calendar") as HTMLIFrameElement;
  const src = new URL(calendar.getAttribute("src") ?? "");
  expect(`${src.origin}${src.pathname}`).toBe(
    "https://calendly.com/d/dwfr-k64-8d2/openbot-for-business",
  );
  expect(src.searchParams.get("embed_type")).toBe("Inline");
  expect(src.searchParams.get("embed_domain")).toBe(window.location.host);
  expect(view.getByText("Loading available times…")).toBeTruthy();
  expect(calendar.closest(".business-calendar")).not.toBeNull();
  // Tagged as booked from inside the app, on the first screen, which Calendly keeps on the booking.
  expect(src.searchParams.get("utm_source")).toBe("openbot_app");
  expect(src.searchParams.get("utm_medium")).toBe("in_app");
  expect(src.searchParams.get("utm_content")).toBe("welcome");
  // What it adds, in the app's words: its three groups, each summed up in a sentence, under the
  // calendar. Not every feature: that list is the move screen's.
  const rows = view.getAllByRole("heading", { level: 3 });
  expect(rows.map((h) => h.textContent)).toEqual([
    "For your whole organization",
    "Where your Bots work",
    "In control",
  ]);
  for (const row of rows)
    expect(
      calendar.compareDocumentPosition(row) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  for (const group of BUSINESS_FEATURE_GROUPS) {
    expect(view.getByText(group.summary)).toBeTruthy();
  }
  expect(view.queryByRole("list", { name: "Everything it adds" })).toBeNull();
  // Counted as opened from the first screen: by its place, and nothing else.
  expect(
    setupEvents().filter((event) =>
      String((event as { event?: { kind?: string } }).event?.kind).startsWith(
        "business_",
      ),
    ),
  ).toEqual([{ event: { kind: "business_opened", place: "welcome" } }]);
  // Calendly says it is there: the spinner goes.
  await act(async () => {
    window.dispatchEvent(
      new MessageEvent("message", {
        origin: "https://calendly.com",
        source: calendar.contentWindow,
        data: { event: "calendly.page_height", payload: { height: "640px" } },
      }),
    );
  });
  expect(view.queryByText("Loading available times…")).toBeNull();
  expectPlain(view);
  // Self-Hosted: a company's own cloud or on-prem, with the clouds' marks, and its own calendar.
  const ownCloud = view.getByRole("radio", {
    name: /^Self-Hosted/,
  }) as HTMLInputElement;
  await userEvent.click(ownCloud);
  expect([business.checked, ownCloud.checked]).toEqual([false, true]);
  expect(
    view.getByText("Run it in your own VPC on AWS, Azure or GCP, or on-prem."),
  ).toBeTruthy();
  expect(
    view.queryByText("We run OpenBot for you on OpenBot Cloud."),
  ).toBeNull();
  expect(page().querySelectorAll(".cloud-mark")).toHaveLength(4);
  expect(view.getByTitle("Booking calendar")).toBeTruthy();
  // Self-Contained again: its needs and Install, as before, and no calendar.
  await userEvent.click(
    view.getByRole("radio", { name: /^OpenBot \(Self-Contained\)/ }),
  );
  expect(buttons(view)).toEqual(["Connect to it", "Install"]);
  expect(view.queryByTitle("Booking calendar")).toBeNull();
  expect(localCliCalls()).toEqual([]);
});

/*
 * A call booked on the first screen used to say nothing: the booker didn't listen for Calendly's
 * booking at all. It is counted from its place, once for the opening however often
 * OpenBot for Business is picked again, and only for a booking Calendly itself says, from its own
 * origin and this frame. The once is per page of the setup window: coming back to setup from OpenBot
 * loads it again.
 */
test("a call booked on the first screen is counted as booked from there, and opening it again is not counted again", async () => {
  setupRootConfiguration("/tmp/business-booker-booked", async () =>
    emptyConfiguration(),
  );
  withLocalCli({
    connection: THIS_COMPUTER,
    record_setup_event: null,
  });
  const view = await renderApp();
  const business = () => view.getByRole("radio", { name: /^Cloud/ });
  const businessEvents = () =>
    setupEvents().filter((event) =>
      String((event as { event?: { kind?: string } }).event?.kind).startsWith(
        "business_",
      ),
    );
  await userEvent.click(business());
  const calendar = view.getByTitle("Booking calendar") as HTMLIFrameElement;
  const scheduled = (origin: string) =>
    act(async () => {
      window.dispatchEvent(
        new MessageEvent("message", {
          origin,
          source: calendar.contentWindow,
          data: { event: "calendly.event_scheduled", payload: {} },
        }),
      );
    });

  await scheduled("https://example.com");
  // Calendly's origin, but not this calendar's frame: not a booking either.
  await act(async () => {
    window.dispatchEvent(
      new MessageEvent("message", {
        origin: "https://calendly.com",
        source: window,
        data: { event: "calendly.event_scheduled", payload: {} },
      }),
    );
  });
  expect(businessEvents()).toEqual([
    { event: { kind: "business_opened", place: "welcome" } },
  ]);
  await scheduled("https://calendly.com");
  expect(businessEvents()).toEqual([
    { event: { kind: "business_opened", place: "welcome" } },
    { event: { kind: "business_booked", place: "welcome" } },
  ]);

  // Away and back: the same launch, so the opening is not said twice.
  await userEvent.click(
    view.getByRole("radio", { name: /^OpenBot \(Self-Contained\)/ }),
  );
  await userEvent.click(business());
  expect(view.getByTitle("Booking calendar")).toBeTruthy();
  expect(businessEvents()).toEqual([
    { event: { kind: "business_opened", place: "welcome" } },
    { event: { kind: "business_booked", place: "welcome" } },
  ]);
});

test("a calendar that can't load gives way to Book a demo, which opens the OpenBot for Business page in the browser", async () => {
  setupRootConfiguration("/tmp/business-booker-blocked", async () =>
    emptyConfiguration(),
  );
  withLocalCli({
    connection: THIS_COMPUTER,
    record_setup_event: null,
    "plugin:opener|open_url": null,
  });
  const view = await renderApp();
  await userEvent.click(view.getByRole("radio", { name: /^Cloud/ }));
  const calendar = view.getByTitle("Booking calendar");
  const surface = calendar.closest(".setup-booking-surface");
  expect(surface).not.toBeNull();
  // Blocked: the frame errors.
  await act(async () => {
    view.getByTitle("Booking calendar").dispatchEvent(new Event("error"));
  });
  expect(view.queryByTitle("Booking calendar")).toBeNull();
  expect(
    view.getByText(
      "Couldn't load the calendar. Book a demo opens it in your browser.",
    ),
  ).toBeTruthy();
  const demo = view.getByRole("link", { name: "Book a demo" });
  expect(demo.closest(".setup-booking-surface")).toBe(surface);
  expect(demo.getAttribute("href")).toBe("https://open.bot/business");
  await userEvent.click(demo);
  expect(invokeCalls).toContainEqual({
    command: "plugin:opener|open_url",
    args: { url: "https://open.bot/business" },
  });
  // Opening it leaves the screen where it was.
  expect(view.getByRole("radio", { name: /^Cloud/ })).toHaveProperty(
    "checked",
    true,
  );
  expect(localCliCalls()).toEqual([]);
});

test("offline, OpenBot for Business offers Book a demo in the browser straight away", async () => {
  setupRootConfiguration("/tmp/business-booker-offline", async () =>
    emptyConfiguration(),
  );
  withLocalCli({
    connection: THIS_COMPUTER,
    record_setup_event: null,
    "plugin:opener|open_url": null,
  });
  const view = await renderApp();
  // Offline, on this window's navigator only; the prototype's answer comes back after.
  Object.defineProperty(navigator, "onLine", {
    configurable: true,
    get: () => false,
  });
  try {
    await userEvent.click(view.getByRole("radio", { name: /^Cloud/ }));
    expect(view.queryByTitle("Booking calendar")).toBeNull();
    expect(
      view.getByRole("link", { name: "Book a demo" }).getAttribute("href"),
    ).toBe("https://open.bot/business");
  } finally {
    delete (navigator as { onLine?: boolean }).onLine;
  }
});

/*
 * An OpenBot that runs elsewhere. The shell's commands, what they answer and the sentence for each
 * thing that can go wrong are faked here exactly as the shell gives them: the window shows the
 * sentence as given, and reads only its `kind` to choose what to offer.
 */
const ELSEWHERE = "https://openbot.example.com";
const THIS_COMPUTER = { mode: "local", address: null, signedIn: false };

const CONNECT_PROBLEMS: Array<{
  kind: string;
  said: string;
  at: "check" | "connect";
  offer:
    | "field"
    | "Try again"
    | "Sign in again"
    | "Open in browser"
    | "Update and restart";
}> = [
  {
    kind: "address-invalid",
    at: "check",
    offer: "field",
    said: "That isn't an address OpenBot can connect to. Use one that starts with https://, such as https://openbot.example.com.",
  },
  {
    kind: "unreachable",
    at: "check",
    offer: "Try again",
    said: "OpenBot couldn't reach openbot.example.com. Check the address and your network, then try again.",
  },
  {
    kind: "not-openbot",
    at: "check",
    offer: "field",
    said: "There's no OpenBot at openbot.example.com. Check the address with whoever runs your OpenBot.",
  },
  {
    kind: "single-person",
    at: "check",
    offer: "field",
    said: "The OpenBot at openbot.example.com is set up for one person on its own computer, so the app can't connect to it.",
  },
  {
    kind: "too-old",
    at: "check",
    offer: "Open in browser",
    said: "The OpenBot at openbot.example.com is on a release this app can't connect to yet. Ask whoever runs it to update OpenBot, or open it in your browser.",
  },
  {
    kind: "app-too-old",
    at: "check",
    offer: "Update and restart",
    said: "The OpenBot at openbot.example.com needs a newer version of this app. Update OpenBot, then connect again.",
  },
  {
    kind: "app-too-old-security",
    at: "check",
    offer: "Update and restart",
    said: "This version of OpenBot has a security problem. Update to keep using it.",
  },
  {
    kind: "sign-in-cancelled",
    at: "connect",
    offer: "Sign in again",
    said: "Sign-in didn't finish. Try again when you're ready.",
  },
  {
    kind: "sign-in-failed",
    at: "connect",
    offer: "Sign in again",
    said: "OpenBot couldn't sign you in at openbot.example.com. Try again, or ask whoever runs your OpenBot.",
  },
  // The window's own sign-in, whose page couldn't trade the browser's code for its session: a new
  // sign-in gets a new code.
  {
    kind: "sign-in-expired",
    at: "connect",
    offer: "Sign in again",
    said: "Your sign-in at openbot.example.com didn't go through. Sign in again to keep going.",
  },
  {
    kind: "access-refused",
    at: "connect",
    offer: "Sign in again",
    said: "You signed in, but the OpenBot at openbot.example.com didn't let this app in. Ask whoever runs it to give you access, then sign in again.",
  },
  {
    kind: "session-ended",
    at: "connect",
    offer: "Sign in again",
    said: "The OpenBot at openbot.example.com ended your sign-in. You may have signed out somewhere else, or an admin changed your access. Sign in again to keep going.",
  },
  {
    kind: "credential-store",
    at: "connect",
    offer: "Try again",
    said: "OpenBot couldn't save your sign-in on this computer. Unlock your keychain, then try again.",
  },
];

/** A first run on which the person connects to their company's OpenBot: the connect screen. */
async function chooseConnect(shell: Record<string, unknown> = {}) {
  setupRootConfiguration("/tmp/connect-elsewhere", async () =>
    emptyConfiguration(),
  );
  withLocalCli({
    connection: THIS_COMPUTER,
    record_setup_event: null,
    "plugin:opener|open_url": null,
    ...shell,
  });
  const view = await renderApp();
  await userEvent.click(view.getByRole("button", { name: "Connect to it" }));
  return view;
}

/** What the window asked the shell for, in order, leaving out what it counts for usage data. */
function asked(from = 0) {
  return invokeCalls
    .slice(from)
    .filter((call) => call.command !== "record_setup_event");
}

/**
 * The shell of an app whose saved choice is an OpenBot that runs elsewhere. It answers `answers`,
 * and anything else the window asks for, which is every command of an install on this computer, is
 * a stray: the test fails on one.
 */
function connectedShell(answers: Record<string, unknown>) {
  const strays: string[] = [];
  invokeHandler = async (command, args) => {
    if (command in answers) {
      const answer = answers[command];
      return typeof answer === "function" ? answer(args) : answer;
    }
    if (command === "record_setup_event") return null;
    strays.push(command);
    throw new Error(`a connected app asked for ${command}`);
  };
  return strays;
}

test("Connect to it asks for an address in place of Install, and going back brings Install back", async () => {
  const view = await chooseConnect();
  const business = view.getByRole("radio", {
    name: /^Cloud/,
  }) as HTMLInputElement;
  const self = view.getByRole("radio", {
    name: /^OpenBot \(Self-Contained\)/,
  }) as HTMLInputElement;
  // None of the choices: this app connects to an OpenBot that already runs.
  expect(
    (view.getAllByRole("radio") as HTMLInputElement[]).map(
      (radio) => radio.checked,
    ),
  ).toEqual([false, false, false]);
  expect(self.checked).toBe(false);
  const field = view.getByLabelText(
    "Your company's OpenBot address",
  ) as HTMLInputElement;
  // The link brought the person to the field.
  expect(document.activeElement).toBe(field);
  expect(field.placeholder).toBe("https://openbot.example.com");
  expect(field.value).toBe("");
  expect(
    view.getByText(
      "You'll sign in to it in your browser, then come straight back here.",
    ),
  ).toBeTruthy();
  // What Self-Contained asks of this computer, and its Install, are not this choice's.
  expect(buttons(view)).toEqual(["Back", "Connect"]);
  expect(
    view.queryByRole("heading", { name: "What this computer needs" }),
  ).toBeNull();
  expect(view.queryByText(/Setup takes/)).toBeNull();
  // Nothing to connect to until an address is typed.
  expect(view.getByRole("button", { name: "Connect" })).toHaveProperty(
    "disabled",
    true,
  );
  // The link that led here is gone from the sidebar while its form shows, and the page is named
  // for the question it answered.
  expect(view.queryByRole("button", { name: "Connect to it" })).toBeNull();
  expect(
    within(view.getByRole("complementary")).queryByText(
      /Already have OpenBot at work/,
    ),
  ).toBeNull();
  expect(
    view
      .getByRole("heading", { name: "Already have OpenBot at work?" })
      .closest(".sheet"),
  ).not.toBeNull();
  expectPlain(view);
  // Back, by the control that says so, and by the rows themselves.
  await userEvent.type(field, "openbot.example.com");
  await userEvent.click(view.getByRole("button", { name: "Back" }));
  expect(buttons(view)).toEqual(["Connect to it", "Install"]);
  await userEvent.click(view.getByRole("button", { name: "Connect to it" }));
  // What was typed is still there.
  expect(
    (view.getByLabelText("Your company's OpenBot address") as HTMLInputElement)
      .value,
  ).toBe("openbot.example.com");
  // OpenBot for Business from here is its page, and Connect to it goes back to the address.
  await userEvent.click(business);
  expect(view.getByTitle("Booking calendar")).toBeTruthy();
  expect(view.queryByLabelText("Your company's OpenBot address")).toBeNull();
  await userEvent.click(view.getByRole("button", { name: "Connect to it" }));
  expect(
    (view.getByLabelText("Your company's OpenBot address") as HTMLInputElement)
      .value,
  ).toBe("openbot.example.com");
  await userEvent.click(
    view.getByRole("radio", { name: /^OpenBot \(Self-Contained\)/ }),
  );
  expect(buttons(view)).toEqual(["Connect to it", "Install"]);
  expect(
    view.getByRole("heading", { name: "What this computer needs" }),
  ).toBeTruthy();
  // The saved choice was this computer all along: there was nothing to switch back from.
  expect(asked().map((call) => call.command)).not.toContain(
    "use_this_computer",
  );
});

test("a good address signs in through the browser, and nothing on this computer is asked for", async () => {
  const signIn = deferred<null>();
  const view = await chooseConnect({
    check_openbot_address: { address: ELSEWHERE },
    connect_to_openbot: () => signIn.promise,
  });
  const from = invokeCalls.length;
  const field = view.getByLabelText(
    "Your company's OpenBot address",
  ) as HTMLInputElement;
  // No scheme: the shell takes it as https, and the window does not refuse it first.
  await userEvent.type(field, "openbot.example.com{Enter}");
  expect(
    await view.findByText("Finish signing in in your browser."),
  ).toBeTruthy();
  // The address as the shell understood it, and Cancel as the only control while it waits.
  expect(field.value).toBe(ELSEWHERE);
  expect(buttons(view)).toEqual(["Cancel"]);
  await act(async () => signIn.resolve(null));
  expect(view.getByText("Opening OpenBot…")).toBeTruthy();
  expect(view.queryAllByRole("button")).toEqual([]);
  expect(view.queryByRole("alert")).toBeNull();
  expect(asked(from)).toEqual([
    {
      command: "check_openbot_address",
      args: { address: "openbot.example.com" },
    },
    {
      command: "connect_to_openbot",
      args: {
        address: ELSEWHERE,
        screen: "connect_openbot",
        waitedMs: expect.any(Number),
      },
    },
  ]);
  // The screen is counted, and the address never is.
  expect(setupEvents()).toContainEqual({
    event: { kind: "step_viewed", step: "connect_openbot" },
  });
  // Started when Connect was pressed. Completed is the shell's to count, from the screen and the
  // time it was handed above: this page has gone to OpenBot by the time the shell answers.
  expect(connectEvents()).toEqual([
    { screen: "connect_openbot", outcome: "started", timed: false },
  ]);
  expect(JSON.stringify(setupEvents())).not.toContain("openbot.example.com");
});

for (const { kind, said, at, offer } of CONNECT_PROBLEMS) {
  test(`${kind}: the screen says the shell's sentence and offers ${offer === "field" ? "the field to fix" : offer}`, async () => {
    let checks = 0;
    let signIns = 0;
    const view = await chooseConnect({
      check_openbot_address: () => {
        checks += 1;
        if (at === "check") throw { said, kind };
        return { address: ELSEWHERE };
      },
      connect_to_openbot: () => {
        signIns += 1;
        throw { said, kind };
      },
      "plugin:opener|open_url": null,
      // This app's own update, as the shell offers it.
      app_update_offer: {
        version: null,
        current: "1.1.0",
        installing: null,
        updatesItself: true,
      },
      check_app_update: {
        found: "available",
        version: "1.2.0",
        current: "1.1.0",
      },
      install_app_update: () => new Promise(() => {}),
    });
    const field = view.getByLabelText(
      "Your company's OpenBot address",
    ) as HTMLInputElement;
    await userEvent.type(field, `${ELSEWHERE}{Enter}`);
    const alert = await view.findByRole("alert");
    expect(alert.textContent).toContain(said);
    // The address is still there, to fix or to try again with.
    expect(field.value).toBe(ELSEWHERE);
    if (offer === "field") {
      expect(alert.textContent).toBe(said);
      expect(document.activeElement).toBe(field);
      expect(field.getAttribute("aria-invalid")).toBe("true");
      expect(buttons(view)).toEqual(["Back", "Connect"]);
      // A sentence about the address goes once the address changes.
      await userEvent.type(field, "x");
      expect(view.queryByRole("alert")).toBeNull();
      expect(field.getAttribute("aria-invalid")).toBeNull();
      return;
    }
    // A connection that didn't work is not a failed install: a calm notice with the sentence,
    // not the failure card with its heading and troubleshooting logs.
    expect(alert.classList.contains("blocker")).toBe(false);
    expect(view.queryByText("That didn’t finish")).toBeNull();
    expect(view.queryByRole("button", { name: "Copy logs" })).toBeNull();
    expect(view.queryByRole("link", { name: "Get setup help" })).toBeNull();
    if (offer === "Open in browser") {
      const link = view.getByRole("link", { name: "Open in browser" });
      expect(link.getAttribute("href")).toBe(ELSEWHERE);
      await userEvent.click(link);
      expect(invokeCalls).toContainEqual({
        command: "plugin:opener|open_url",
        args: { url: ELSEWHERE },
      });
      expect(view.getByRole("button", { name: "Connect" })).toBeTruthy();
    } else if (offer === "Update and restart") {
      // This app is what is too old: the way on is its own update, not another try.
      expect(alert.textContent).toBe(said);
      expect(view.queryByRole("button", { name: "Connect" })).toBeNull();
      const update = view.getByRole("button", { name: offer });
      await waitFor(() => expect(update).toHaveProperty("disabled", false));
      await userEvent.click(update);
      await waitFor(() =>
        expect(invokeCalls.map((call) => call.command)).toContain(
          "install_app_update",
        ),
      );
      expect(checks).toBe(1);
      // Another address is another OpenBot: Connect is back once it changes.
      await userEvent.type(field, "x");
      expect(view.getByRole("button", { name: "Connect" })).toBeTruthy();
    } else {
      // One way on, and it says what it does.
      expect(alert.textContent).toBe(said);
      expect(view.queryByRole("button", { name: "Connect" })).toBeNull();
      await userEvent.click(view.getByRole("button", { name: offer }));
      await waitFor(() => expect(at === "check" ? checks : signIns).toBe(2));
    }
  });
}

/*
 * On a build that never updates itself, the line that says so is part of the notice, as on the
 * screen for the OpenBot on this computer. Seen on a Mac: it sat under the notice in body type, a
 * second message about the same thing.
 */
test("an OpenBot this build is too old for says in its notice that this build doesn't update itself", async () => {
  const said =
    "The OpenBot at openbot.example.com needs a newer version of this app. Update OpenBot, then connect again.";
  const view = await chooseConnect({
    check_openbot_address: () => {
      throw { said, kind: "app-too-old" };
    },
    app_update_offer: {
      version: null,
      current: "1.1.0",
      installing: null,
      updatesItself: false,
    },
  });
  const field = view.getByLabelText(
    "Your company's OpenBot address",
  ) as HTMLInputElement;
  await userEvent.type(field, `${ELSEWHERE}{Enter}`);
  const line = await view.findByText(DOESNT_UPDATE_ITSELF);
  const notice = view.getByRole("alert");
  expect(notice.textContent).toContain(said);
  expect(notice.contains(line)).toBe(true);
  expect(view.queryByRole("button", { name: "Update and restart" })).toBeNull();
  expect(view.queryByRole("button", { name: "Connect" })).toBeNull();
});

test("Cancel while the browser is waited on stops the sign-in and gives the form back", async () => {
  const signIn = deferred<null>();
  const view = await chooseConnect({
    check_openbot_address: { address: ELSEWHERE },
    connect_to_openbot: () => signIn.promise,
    cancel_connect: null,
  });
  const field = view.getByLabelText(
    "Your company's OpenBot address",
  ) as HTMLInputElement;
  await userEvent.type(field, `${ELSEWHERE}{Enter}`);
  await view.findByText("Finish signing in in your browser.");
  await userEvent.click(view.getByRole("button", { name: "Cancel" }));
  expect(
    invokeCalls.filter((call) => call.command === "cancel_connect"),
  ).toHaveLength(1);
  expect(view.queryByText("Finish signing in in your browser.")).toBeNull();
  expect(view.getByRole("button", { name: "Connect" })).toHaveProperty(
    "disabled",
    false,
  );
  expect(field.value).toBe(ELSEWHERE);
  // The shell then ends the sign-in it was asked to stop. The person chose that: nothing is
  // announced, and the field is where they are.
  await act(async () =>
    signIn.reject({
      said: "Sign-in didn't finish. Try again when you're ready.",
      kind: "sign-in-cancelled",
    }),
  );
  expect(view.queryByRole("alert")).toBeNull();
  expect(document.activeElement).toBe(field);
});

test("Cloud startup keeps one sidebar and inset pane while checking and opening", async () => {
  const connection = deferred<{
    mode: string;
    address: string;
    signedIn: boolean;
  }>();
  const opening = deferred<void>();
  const strays = connectedShell({
    connection: connection.promise,
    scv1_found: false,
    show_connected: opening.promise,
  });
  const view = await renderApp();
  const status = view.getByRole("status");
  expect(status.textContent).toBe("Checking your saved setup…");
  const pane = status.closest(".sheet.launch-layout");
  expect(pane).not.toBeNull();
  const sidebar = pane?.previousElementSibling;
  expect(sidebar?.matches("aside.rail")).toBe(true);
  expect(sidebar?.querySelector("h1")?.textContent).toBe(
    "Getting OpenBot ready",
  );
  expect(pane?.closest("main")?.children).toHaveLength(2);
  await act(async () =>
    connection.resolve({
      mode: "connected",
      address: "https://api.open.bot",
      signedIn: true,
    }),
  );
  expect(view.getByRole("status").textContent).toBe("Opening OpenBot…");
  expect(view.getByRole("status").closest(".sheet")).toBe(pane);
  expect(view.queryAllByRole("button")).toEqual([]);
  expect(strays).toEqual([]);
  await act(async () => opening.resolve());
});

test("a launch that is connected and signed in opens OpenBot and asks nothing of this computer", async () => {
  const strays = connectedShell({
    connection: { mode: "connected", address: ELSEWHERE, signedIn: true },
    scv1_found: false,
    show_connected: null,
  });
  // The development double mount included: OpenBot is opened once.
  const view = await renderApp(true);
  expect(invokeCalls.map((call) => call.command)).toEqual([
    "connection",
    "scv1_found",
    "show_connected",
  ]);
  expect(view.getByRole("status").textContent).toBe("Opening OpenBot…");
  expect(view.queryAllByRole("button")).toEqual([]);
  expect(strays).toEqual([]);
});

test("on OpenBot Cloud with the earlier OpenBot kept here, a launch opens OpenBot Cloud directly: Open and Remove are in Settings", async () => {
  keptNow = false;
  const strays = connectedShell({
    connection: { mode: "connected", address: ELSEWHERE, signedIn: true },
    scv1_found: false,
    show_connected: null,
  });
  const view = await renderApp();
  await view.findByText("Opening OpenBot…");
  expect(
    view.queryByRole("heading", { name: "Your earlier OpenBot" }),
  ).toBeNull();
  expect(asked().map((call) => call.command)).toEqual([
    "connection",
    "scv1_found",
    "show_connected",
  ]);
  expect(strays).toEqual([]);
});

test("Open earlier OpenBot in Settings reopens the window on it: the launch starts the earlier OpenBot, and opens nothing of OpenBot Cloud", async () => {
  keptNow = true;
  const strays = connectedShell({
    connection: { mode: "connected", address: ELSEWHERE, signedIn: true },
    scv1_found: false,
    show_connected: null,
  });
  const view = await renderApp();
  // OpenBot on this computer's own launch: it asks this computer's commands.
  await waitFor(() => expect(strays.length).toBeGreaterThan(0));
  expect(
    view.queryByRole("heading", { name: "Your earlier OpenBot" }),
  ).toBeNull();
  expect(view.queryByRole("button", { name: "Open OpenBot Cloud" })).toBeNull();
  expect(asked().map((call) => call.command)).not.toContain("show_connected");
});

test("signed out, the first screen says why the earlier OpenBot isn't offered: moved to OpenBot Cloud, or its record unreadable", async () => {
  for (const said of [
    "Your earlier OpenBot already moved to OpenBot Cloud.",
    "OpenBot couldn't read the record of an earlier move, so it won't bring your earlier OpenBot over. Nothing was changed. If you never moved it to OpenBot Cloud, contact support and we'll help you move it.",
  ]) {
    movedNow = said;
    connectedShell({
      connection: { mode: "connected", address: ELSEWHERE, signedIn: false },
      take_connection_notice: null,
      scv1_found: false,
    });
    const view = await renderApp();
    expect(await view.findByText(said)).toBeTruthy();
    view.unmount();
  }
});

test("a launch after a restart opens on the move that waits for the person, and finishing it opens OpenBot", async () => {
  waitingNow = {
    notes: [
      {
        text: "Copy what you want to keep from your earlier OpenBot before you remove it.",
        items: ["Bot Planner: may have changed on your earlier OpenBot"],
        actFirst: true,
      },
    ],
    key: "k1",
  };
  const strays = connectedShell({
    connection: { mode: "connected", address: ELSEWHERE, signedIn: true },
    scv1_found: false,
    move_earlier_text: [[{ text: "instructions: Plan my week." }]],
    move_confirm: null,
    move_finish: { notes: [], leftBehind: [], removed: true, toConfirm: null },
    show_connected: null,
  });
  const view = await renderApp();
  expect(
    await view.findByRole("heading", {
      name: "Before your earlier OpenBot is removed",
    }),
  ).toBeTruthy();
  expect(
    view.getByText("Bot Planner: may have changed on your earlier OpenBot"),
  ).toBeTruthy();
  // What it held is on the screen, with the earlier OpenBot still stopped.
  expect(await view.findByText("instructions: Plan my week.")).toBeTruthy();
  expect(invokeCalls.map((call) => call.command)).not.toContain(
    "show_connected",
  );
  await userEvent.click(
    view.getByRole("button", { name: "Remove earlier OpenBot" }),
  );
  await view.findByText("Opening OpenBot…");
  expect(invokeCalls.map((call) => call.command)).toEqual([
    "connection",
    "scv1_found",
    // The earlier OpenBot's text, read from what the move kept: never by starting it.
    "move_earlier_text",
    "move_confirm",
    "move_finish",
    "show_connected",
  ]);
  expect(strays).toEqual([]);
});

test("a launch that finishes the waiting move says what couldn't be removed before it opens OpenBot", async () => {
  waitingNow = { notes: [], key: "k1" };
  const left = "Couldn't remove all of OpenBot's files.";
  const strays = connectedShell({
    connection: { mode: "connected", address: ELSEWHERE, signedIn: true },
    scv1_found: false,
    move_earlier_text: [],
    move_confirm: null,
    move_finish: {
      notes: [],
      leftBehind: [left],
      removed: true,
      toConfirm: null,
    },
    show_connected: null,
  });
  const view = await renderApp();
  await userEvent.click(
    await view.findByRole("button", { name: "Remove earlier OpenBot" }),
  );
  // Said where the in-flow finish says it, and nothing opens over it.
  const notice = await view.findByText(left);
  expect(notice.closest(".move-notice")?.getAttribute("role")).toBe("status");
  expect(asked().map((call) => call.command)).not.toContain("show_connected");
  await userEvent.click(view.getByRole("button", { name: "Open OpenBot" }));
  await view.findByText("Opening OpenBot…");
  expect(asked().map((call) => call.command)).toEqual([
    "connection",
    "scv1_found",
    "move_earlier_text",
    "move_confirm",
    "move_finish",
    "show_connected",
  ]);
  expect(strays).toEqual([]);
});

test("a launch on this computer after a move cut off at its last check opens on the move, and finishing it opens OpenBot Cloud", async () => {
  // Closed between the matching check and the answer to `confirmed`: the app is still on this
  // computer, and the record holds the move.
  waitingNow = { notes: [], key: "k1", checked: false, confirmNeeded: false };
  let moved = false;
  const strays = connectedShell({
    connection: () =>
      moved
        ? { mode: "connected", address: ELSEWHERE, signedIn: true }
        : THIS_COMPUTER,
    scv1_found: false,
    move_earlier_text: [],
    move_finish: () => {
      moved = true;
      return { notes: [], leftBehind: [], removed: true, toConfirm: null };
    },
    show_connected: null,
  });
  const view = await renderApp();
  await userEvent.click(
    await view.findByRole("button", { name: "Check again" }),
  );
  await view.findByText("Opening OpenBot…");
  expect(invokeCalls.map((call) => call.command)).toEqual([
    "connection",
    "move_earlier_text",
    "move_finish",
    "connection",
    "show_connected",
  ]);
  expect(strays).toEqual([]);
});

test("a launch on this computer after a move whose finish ended with nothing sent says so, opens nothing elsewhere, and goes back to OpenBot here", async () => {
  waitingNow = { notes: [], key: "k1", checked: false, confirmNeeded: false };
  // The check answered matches:false: the record is taken off (`NothingReleased`).
  const said =
    "The move to OpenBot Cloud didn't finish, and nothing changed: start OpenBot on this computer as before, and try the move again later.";
  setupRootConfiguration("/tmp/move-ended", async () => emptyConfiguration());
  withLocalCli({
    connection: THIS_COMPUTER,
    record_setup_event: null,
    move_finish: () => {
      waitingNow = null;
      throw { said };
    },
  });
  const view = await renderApp();
  await userEvent.click(
    await view.findByRole("button", { name: "Check again" }),
  );
  await view.findByText(said);
  expect(view.queryByRole("button", { name: "Check again" })).toBeNull();
  expect(view.queryByText("Opening OpenBot…")).toBeNull();
  await userEvent.click(
    view.getByRole("button", { name: "Use OpenBot on this computer" }),
  );
  await view.findByRole("radio", { name: /^OpenBot \(Self-Contained\)/ });
  const commands = invokeCalls.map((call) => call.command);
  expect(commands.filter((command) => command === "move_finish")).toHaveLength(
    1,
  );
  expect(commands).not.toContain("show_connected");
});

test("a launch after a move whose last check got no answer offers OpenBot on this computer again, and a refusal says why", async () => {
  waitingNow = {
    notes: [],
    key: "k1",
    checked: false,
    confirmNeeded: false,
    wayBack: true,
  };
  const said = "Your routines may already run in OpenBot Cloud.";
  const tries = [
    () => {
      throw { said };
    },
    () => null,
  ];
  const strays = connectedShell({
    connection: THIS_COMPUTER,
    scv1_found: false,
    move_earlier_text: [],
    move_give_up: () => tries.shift()?.(),
  });
  const view = await renderApp();
  expect(await view.findByRole("button", { name: "Check again" })).toBeTruthy();
  const back = view.getByRole("button", {
    name: "Use OpenBot on this computer again",
  });
  await userEvent.click(back);
  await view.findByText(said);
  // Given up on the second try: the shell takes the window on from here.
  await userEvent.click(back);
  await waitFor(() =>
    expect(
      invokeCalls
        .filter((call) => call.command === "move_give_up")
        .map((call) => call.args),
    ).toEqual([{ key: "k1" }, { key: "k1" }]),
  );
  const commands = invokeCalls.map((call) => call.command);
  expect(commands).not.toContain("move_finish");
  expect(commands).not.toContain("show_connected");
  expect(strays).toEqual([]);
});

test("a launch after a move whose routines may already run in OpenBot Cloud offers no way back", async () => {
  waitingNow = {
    notes: [],
    key: "k1",
    checked: false,
    confirmNeeded: false,
    wayBack: false,
    noWayBack: "OpenBot on this computer is stopped.",
  };
  connectedShell({
    connection: THIS_COMPUTER,
    scv1_found: false,
    move_earlier_text: [],
  });
  const view = await renderApp();
  await view.findByText("OpenBot on this computer is stopped.");
  expect(view.getByRole("button", { name: "Check again" })).toBeTruthy();
  expect(
    view.queryByRole("button", { name: "Use OpenBot on this computer again" }),
  ).toBeNull();
});

test("a launch after the sign-in ended says so once, with the address filled in and Sign in again", async () => {
  const said =
    "The OpenBot at openbot.example.com ended your sign-in. You may have signed out somewhere else, or an admin changed your access. Sign in again to keep going.";
  let notices = 0;
  const strays = connectedShell({
    connection: { mode: "connected", address: ELSEWHERE, signedIn: false },
    scv1_found: false,
    // Answered once, as the shell does.
    take_connection_notice: () => {
      notices += 1;
      return notices === 1 ? { kind: "session-ended", message: said } : null;
    },
    check_openbot_address: { address: ELSEWHERE },
    connect_to_openbot: () => new Promise(() => {}),
  });
  const view = await renderApp(true);
  expect(view.getByRole("heading", { name: "Set up OpenBot" })).toBeTruthy();
  // The connect form, which is none of the three rows: OpenBot for Business books a call.
  expect(view.getByRole("radio", { name: /^Cloud/ })).toHaveProperty(
    "checked",
    false,
  );
  expect(
    view.getByRole("radio", { name: /^OpenBot \(Self-Contained\)/ }),
  ).toHaveProperty("checked", false);
  expect(
    (view.getByLabelText("Your company's OpenBot address") as HTMLInputElement)
      .value,
  ).toBe(ELSEWHERE);
  expect(view.getByRole("alert").textContent).toBe(said);
  expect(notices).toBe(1);
  expect(view.queryByRole("button", { name: "Install" })).toBeNull();
  expect(view.queryByRole("button", { name: "Connect" })).toBeNull();
  await userEvent.click(view.getByRole("button", { name: "Sign in again" }));
  await view.findByText("Finish signing in in your browser.");
  expect(view.queryByRole("alert")).toBeNull();
  expect(asked().map((call) => call.command)).toEqual([
    "connection",
    "take_connection_notice",
    "scv1_found",
    "check_openbot_address",
    "connect_to_openbot",
  ]);
  // Sign in again is a new go at connecting: started, and still waiting on the browser.
  expect(setupEvents()).toEqual([
    { event: { kind: "step_viewed", step: "connect_openbot" } },
    {
      event: {
        kind: "openbot_connect",
        screen: "connect_openbot",
        outcome: "started",
      },
    },
  ]);
  expect(strays).toEqual([]);
});

/*
 * OpenBot Cloud is on only in a build that sets VITE_OPENBOT_CLOUD_ENABLED=true. Off, which is every
 * build until Cloud is open to everybody, the first screen is the one above: OpenBot
 * (Self-Contained), OpenBot for Business with Cloud and Self-Hosted that book a call, and connecting
 * to an address. A connection saved to Cloud's own address is then any connection: the address
 * form, filled in. Before the switch, every build offered Sign in to OpenBot Cloud.
 */
const CLOUD = "https://api.open.bot";
/** Where people use OpenBot Cloud in a browser: what the window names and opens. */
const CLOUD_WEB = "https://my.open.bot";

test("with OpenBot Cloud off, a launch whose sign-in to Cloud's address ended opens on the address form, not on Cloud", async () => {
  expect(process.env.VITE_OPENBOT_CLOUD_ENABLED).toBeUndefined();
  const said =
    "The OpenBot at api.open.bot ended your sign-in. You may have signed out somewhere else, or an admin changed your access. Sign in again to keep going.";
  let notices = 0;
  const strays = connectedShell({
    connection: { mode: "connected", address: CLOUD, signedIn: false },
    scv1_found: false,
    take_connection_notice: () => {
      notices += 1;
      return notices === 1 ? { kind: "session-ended", message: said } : null;
    },
  });
  const view = await renderApp(true);
  expect(view.queryByRole("radio", { name: /^OpenBot Cloud/ })).toBeNull();
  expect(
    view.queryByRole("button", { name: "Sign in to OpenBot Cloud" }),
  ).toBeNull();
  expect(
    (view.getByLabelText("Your company's OpenBot address") as HTMLInputElement)
      .value,
  ).toBe(CLOUD);
  expect(view.getByRole("alert").textContent).toBe(said);
  expect(view.getByRole("button", { name: "Sign in again" })).toBeTruthy();
  expect(strays).toEqual([]);
});

describe("with OpenBot Cloud on in this build (VITE_OPENBOT_CLOUD_ENABLED=true)", () => {
  let before: string | undefined;
  beforeEach(() => {
    before = process.env.VITE_OPENBOT_CLOUD_ENABLED;
    process.env.VITE_OPENBOT_CLOUD_ENABLED = "true";
  });
  afterEach(() => {
    if (before === undefined) delete process.env.VITE_OPENBOT_CLOUD_ENABLED;
    else process.env.VITE_OPENBOT_CLOUD_ENABLED = before;
  });

  /*
   * The ways to run OpenBot, as they are sold with Cloud on, in the order a person reads them and a
   * keyboard or a screen reader meets them. The screen steers to OpenBot Cloud, first and picked,
   * which this app signs in to, and OpenBot for Business, a company's own cloud or on-prem, which
   * books a demo, with the link to connect to a company's own OpenBot. OpenBot (Self-Contained) is a
   * third native radio choice, alongside Cloud and Business.
   */
  test("the first screen opens on OpenBot Cloud, then OpenBot for Business and its link, with OpenBot (Self-Contained) the third hosting choice", async () => {
    setupRootConfiguration("/tmp/local-eval-welcome-cloud", async () =>
      emptyConfiguration(),
    );
    withLocalCli({
      connection: THIS_COMPUTER,
      record_setup_event: null,
      "plugin:opener|open_url": null,
    });
    const view = await renderApp();
    const radios = view.getAllByRole("radio") as HTMLInputElement[];
    expect(radios.map((radio) => radio.closest("label")?.textContent)).toEqual([
      "OpenBot CloudYour Bots run in our cloud. Free usage-based trial.",
      "OpenBot for BusinessYour own cloud or on-prem. Book a demo.",
      "OpenBot (Self-Contained)Everything runs on this computer, for trying it or personal use.",
    ]);
    expect(radios.map((radio) => [radio.value, radio.checked])).toEqual([
      ["cloud", true],
      ["business", false],
      ["this-computer", false],
    ]);
    // The order a keyboard and a screen reader meet them: down the sidebar, Cloud, Business, and
    // at its foot the way to Self-Contained and the link; then the page, Cloud's sign-in.
    const order = () =>
      [...view.container.querySelectorAll("input[type=radio], button")].map(
        (control) =>
          control instanceof HTMLInputElement
            ? control.value
            : control.textContent,
      );
    expect(order()).toEqual([
      "cloud",
      "business",
      "this-computer",
      "Connect to it",
      "Sign in to OpenBot Cloud",
    ]);
    // All three hosting choices remain in the same keyboard-accessible group.
    expect(radios[2].closest("fieldset.hosting")).not.toBeNull();
    // The page is the picked choice, under its own name.
    expect(
      view.getByRole("heading", { name: "OpenBot Cloud" }).closest(".sheet"),
    ).not.toBeNull();
    // Cloud's sign-in is what the screen opens on: nothing to type.
    expect(
      view.getByText(
        "This app connects to OpenBot Cloud, where your Bots run. Your account, Bots and conversations are the same here and at my.open.bot.",
      ),
    ).toBeTruthy();
    expect(view.queryByLabelText("Your company's OpenBot address")).toBeNull();
    expect(
      view.queryByRole("heading", { name: "What this computer needs" }),
    ).toBeNull();
    // OpenBot for Business is one row, not a group of two, and names its clouds by their marks.
    expect(
      view.queryByRole("group", { name: "OpenBot for Business" }),
    ).toBeNull();
    expect(
      [
        ...(radios[1]?.closest("label")?.querySelectorAll("img[data-mark]") ??
          []),
      ].map((mark) => mark.getAttribute("data-mark")),
    ).toEqual(["aws", "azure", "google-cloud", "kubernetes"]);
    // OpenBot for Business books a demo, and Self-Contained's line stays at the sidebar's foot.
    // Its one row is a company's own cloud or on-prem: the page says so, with the clouds' marks.
    await userEvent.click(radios[1] as HTMLInputElement);
    expect(radios[1]?.checked).toBe(true);
    expect(
      view.getByText(
        "Run it in your own VPC on AWS, Azure or GCP, or on-prem.",
      ),
    ).toBeTruthy();
    expect(document.querySelectorAll(".sheet .cloud-mark")).toHaveLength(4);
    expect(view.queryByLabelText("Your company's OpenBot address")).toBeNull();
    expect(
      view.queryByRole("button", { name: "Sign in to OpenBot Cloud" }),
    ).toBeNull();
    expect(radios[2]?.closest("fieldset.hosting")).not.toBeNull();
    // The calendar is on the page, with no click.
    expect(view.queryByRole("button", { name: "Book a demo" })).toBeNull();
    expect(view.getByTitle("Booking calendar")).toBeTruthy();
    // Connect to it, under OpenBot for Business: the address, who has it, and Connect, no row
    // picked.
    await userEvent.click(view.getByRole("button", { name: "Connect to it" }));
    const field = view.getByLabelText("Your company's OpenBot address");
    expect(document.activeElement).toBe(field);
    expect(field.getAttribute("aria-describedby")?.split(" ").length).toBe(2);
    expect(radios.map((radio) => radio.checked)).toEqual([false, false, false]);
    expect(view.queryByTitle("Booking calendar")).toBeNull();
    expect(
      view.getByText(
        "Ask your IT team or whoever set up OpenBot at your company for this address.",
      ),
    ).toBeTruthy();
    expect(
      view.getByText(
        "You'll sign in to it in your browser, then come straight back here.",
      ),
    ).toBeTruthy();
    // Back: the choices again, as the screen opened, on OpenBot Cloud, never on Self-Contained.
    // Every choice is this app on this computer, so it is Back, not "use OpenBot on this computer".
    expect(view.queryByText(/on this computer instead/)).toBeNull();
    await userEvent.click(view.getByRole("button", { name: "Back" }));
    expect(radios.map((radio) => radio.checked)).toEqual([true, false, false]);
    expect(view.queryByLabelText("Your company's OpenBot address")).toBeNull();
    expect(buttons(view)).toEqual([
      "Connect to it",
      "Sign in to OpenBot Cloud",
    ]);
    expectPlain(view);
    expect(localCliCalls()).toEqual([]);
  });

  /*
   * Self-Contained is the third choice. Selecting it shows local requirements; Install sets it up.
   */
  test("OpenBot (Self-Contained), chosen in the sidebar, shows what this computer needs and Install, which sets it up", async () => {
    setupRootConfiguration("/tmp/cloud-self-contained", async () =>
      emptyConfiguration(),
    );
    withLocalCli({
      connection: THIS_COMPUTER,
      record_setup_event: null,
      "plugin:opener|open_url": null,
      ...readyLocal(),
    });
    const view = await renderApp();
    await userEvent.click(
      view.getByRole("radio", { name: /^OpenBot \(Self-Contained\)/ }),
    );
    expect(
      (view.getAllByRole("radio") as HTMLInputElement[]).map(
        (radio) => radio.checked,
      ),
    ).toEqual([false, false, true]);
    const page = view
      .getByRole("heading", { name: "OpenBot (Self-Contained)" })
      .closest(".sheet") as HTMLElement;
    expect(page).not.toBeNull();
    expect(
      within(page).getByRole("heading", { name: "What this computer needs" }),
    ).toBeTruthy();
    expect(
      [...page.querySelectorAll(".needs-list li")].map(
        (item) => item.textContent,
      ),
    ).toEqual([
      "A Mac or a 64-bit Windows PC",
      "16 GB of memory or more",
      "4 CPU cores or more",
      "20 GB of free disk space",
    ]);
    expect(page.textContent).toContain(
      "Setup takes 1 to 10 minutes, depending on your internet speed.",
    );
    expect(page.textContent).toContain(
      "Next, your browser opens so you can sign in and get a free license key.",
    );
    expect(
      view.queryByRole("heading", { name: "Get your free license key" }),
    ).toBeNull();
    expect(buttons(view)).toEqual(["Connect to it", "Install"]);
    expect(localCliCalls()).toEqual([]);
    // Cloud again closes it.
    await userEvent.click(view.getByRole("radio", { name: /^OpenBot Cloud/ }));
    expect(
      view.queryByRole("heading", { name: "What this computer needs" }),
    ).toBeNull();
    await userEvent.click(
      view.getByRole("radio", { name: /^OpenBot \(Self-Contained\)/ }),
    );
    // Not chosen until Install: looking at it is not an answer.
    expect(
      invokeCalls.filter((call) => call.command === "keep_self_contained"),
    ).toEqual([]);
    await installLocal(view);
    await view.findByRole("heading", { name: "Connect your AI" });
    // Chosen on the first screen in this version: the move to OpenBot Cloud is never offered.
    expect(
      invokeCalls.filter((call) => call.command === "keep_self_contained"),
    ).toHaveLength(1);
    // Nothing of OpenBot Cloud was asked for.
    expect(
      invokeCalls.some((call) =>
        ["check_openbot_address", "connect_to_openbot"].includes(call.command),
      ),
    ).toBe(false);
  });

  /*
   * Self-Contained is never picked to begin with: a relaunch that finds OpenBot installed here still
   * opens on OpenBot Cloud, and Self-Contained is its line at the foot.
   */
  test("a relaunch that finds OpenBot on this computer still opens on OpenBot Cloud", async () => {
    setupRootConfiguration("/tmp/cloud-installed-here", async () =>
      previouslyHostedConfiguration(DEFAULT_HARNESS),
    );
    withLocalCli({ ...readyLocal(), record_setup_event: null });
    const view = await renderApp();
    await view.findByRole("heading", { name: "Set up OpenBot" });
    expect(
      (view.getAllByRole("radio") as HTMLInputElement[]).map((radio) => [
        radio.value,
        radio.checked,
      ]),
    ).toEqual([
      ["cloud", true],
      ["business", false],
      ["this-computer", false],
    ]);
    expect(buttons(view)).toEqual([
      "Connect to it",
      "Sign in to OpenBot Cloud",
    ]);
  });

  /*
   * OpenBot Cloud: the OpenBot we run, at an address built into the app. Picked, it offers Sign in
   * to OpenBot Cloud and nothing to type. The sign-in is the shell's, as for any OpenBot that runs
   * elsewhere: the address checked, then the browser, then OpenBot Cloud in this window.
   */
  test("OpenBot Cloud signs in at its built-in address with nothing to type, and Cancel stops the sign-in", async () => {
    setupRootConfiguration("/tmp/cloud-sign-in", async () =>
      emptyConfiguration(),
    );
    withLocalCli({
      connection: THIS_COMPUTER,
      record_setup_event: null,
      "plugin:opener|open_url": null,
      check_openbot_address: (args: { address: string }) => ({
        address: args.address,
      }),
      connect_to_openbot: () => new Promise(() => {}),
      cancel_connect: null,
    });
    const view = await renderApp();
    const cloud = view.getByRole("radio", {
      name: /^OpenBot Cloud/,
    }) as HTMLInputElement;
    // Picked to begin with. Away and back, as a person who looked at another choice does.
    expect(cloud.checked).toBe(true);
    await userEvent.click(
      view.getByRole("radio", { name: /^OpenBot for Business/ }),
    );
    await userEvent.click(cloud);
    expect(cloud.checked).toBe(true);
    // Nothing to type, nothing to install, no calendar: its sign-in.
    expect(view.queryByLabelText("Your company's OpenBot address")).toBeNull();
    expect(view.queryByTitle("Booking calendar")).toBeNull();
    expect(
      view.queryByRole("heading", { name: "What this computer needs" }),
    ).toBeNull();
    expect(
      view.getByText(
        "This app connects to OpenBot Cloud, where your Bots run. Your account, Bots and conversations are the same here and at my.open.bot.",
      ),
    ).toBeTruthy();
    expect(
      view.getByText(
        "You'll sign in or create an account in your browser, then come straight back here.",
      ),
    ).toBeTruthy();
    const signIn = view.getByRole("button", {
      name: "Sign in to OpenBot Cloud",
    });
    // Picked just now: Enter signs in.
    expect(document.activeElement).toBe(signIn);
    expect(buttons(view)).toEqual([
      "Connect to it",
      "Sign in to OpenBot Cloud",
    ]);
    expectPlain(view);

    const from = invokeCalls.length;
    await userEvent.click(signIn);
    await view.findByText("Finish signing in in your browser.");
    expect(asked(from)).toEqual([
      { command: "check_openbot_address", args: { address: CLOUD } },
      {
        command: "connect_to_openbot",
        args: { address: CLOUD, screen: "cloud", waitedMs: expect.any(Number) },
      },
    ]);
    // While the browser is waited on, Cancel is the way out: the rows and the links hold still.
    expect(
      (view.getAllByRole("radio") as HTMLInputElement[]).map(
        (radio) => radio.disabled,
      ),
    ).toEqual([true, true, true]);
    expect(buttons(view)).toEqual(["Cancel", "Connect to it"]);
    expect(
      view.getByRole("radio", { name: /^OpenBot \(Self-Contained\)/ }),
    ).toHaveProperty("disabled", true);
    await userEvent.click(view.getByRole("button", { name: "Cancel" }));
    expect(asked(from).map((call) => call.command)).toEqual([
      "check_openbot_address",
      "connect_to_openbot",
      "cancel_connect",
    ]);
    expect(
      view.getByRole("button", { name: "Sign in to OpenBot Cloud" }),
    ).toBeTruthy();
    // Nothing about this computer was set up or downloaded.
    expect(localCliCalls()).toEqual([]);
  });

  test("OpenBot Cloud that can't be reached says so, and Try again signs in again", async () => {
    setupRootConfiguration("/tmp/cloud-unreachable", async () =>
      emptyConfiguration(),
    );
    const said =
      "OpenBot couldn't reach api.open.bot. Check the address and your network, then try again.";
    let checks = 0;
    withLocalCli({
      connection: THIS_COMPUTER,
      record_setup_event: null,
      check_openbot_address: (args: { address: string }) => {
        checks += 1;
        if (checks === 1) throw { said, kind: "unreachable" };
        return { address: args.address };
      },
      connect_to_openbot: null,
    });
    const view = await renderApp();
    await userEvent.click(view.getByRole("radio", { name: /^OpenBot Cloud/ }));
    await userEvent.click(
      view.getByRole("button", { name: "Sign in to OpenBot Cloud" }),
    );
    expect((await view.findByRole("alert")).textContent).toBe(said);
    const again = view.getByRole("button", { name: "Try again" });
    expect(document.activeElement).toBe(again);
    await userEvent.click(again);
    // Signed in: the shell is showing OpenBot Cloud in this window.
    await view.findByText("Opening OpenBot…");
    expect(view.queryByRole("alert")).toBeNull();
    expect(checks).toBe(2);
  });

  /*
   * Signing in to OpenBot Cloud from the first screen used to say nothing. Each go says it started
   * when Sign in is pressed, then how it ended, by the screen and nothing else: never the address
   * or the sentence about what went wrong.
   */
  test("signing in to OpenBot Cloud is counted from the first screen: started, then failed, completed or cancelled", async () => {
    setupRootConfiguration("/tmp/cloud-sign-in-counted", async () =>
      emptyConfiguration(),
    );
    const said =
      "OpenBot couldn't reach api.open.bot. Check the address and your network, then try again.";
    let checks = 0;
    const signIn = deferred<null>();
    withLocalCli({
      connection: THIS_COMPUTER,
      record_setup_event: null,
      check_openbot_address: (args: { address: string }) => {
        checks += 1;
        if (checks === 1) throw { said, kind: "unreachable" };
        return { address: args.address };
      },
      connect_to_openbot: () => signIn.promise,
    });
    const view = await renderApp();
    await userEvent.click(
      view.getByRole("button", { name: "Sign in to OpenBot Cloud" }),
    );
    expect((await view.findByRole("alert")).textContent).toBe(said);
    expect(connectEvents()).toEqual([
      { screen: "cloud", outcome: "started", timed: false },
      {
        screen: "cloud",
        outcome: "failed",
        timed: true,
        reason: "unreachable",
      },
    ]);
    await userEvent.click(view.getByRole("button", { name: "Try again" }));
    await view.findByText("Finish signing in in your browser.");
    await act(async () => signIn.resolve(null));
    await view.findByText("Opening OpenBot…");
    // Completed is the shell's to count: it is told which screen asked, and nothing else.
    expect(connectEvents()).toEqual([
      { screen: "cloud", outcome: "started", timed: false },
      {
        screen: "cloud",
        outcome: "failed",
        timed: true,
        reason: "unreachable",
      },
      { screen: "cloud", outcome: "started", timed: false },
    ]);
    const signIns = invokeCalls.filter(
      (call) => call.command === "connect_to_openbot",
    );
    expect(signIns.map((call) => call.args)).toEqual([
      {
        address: "https://api.open.bot",
        screen: "cloud",
        waitedMs: expect.any(Number),
      },
    ]);
    expect(JSON.stringify(setupEvents())).not.toContain("open.bot");
    expect(JSON.stringify(setupEvents())).not.toContain("couldn't reach");
  });

  test("a Cloud sign-in cancelled from the first screen is counted once as cancelled, and its end afterwards says nothing", async () => {
    setupRootConfiguration("/tmp/cloud-sign-in-cancelled", async () =>
      emptyConfiguration(),
    );
    const signIn = deferred<null>();
    withLocalCli({
      connection: THIS_COMPUTER,
      record_setup_event: null,
      check_openbot_address: (args: { address: string }) => ({
        address: args.address,
      }),
      connect_to_openbot: () => signIn.promise,
      cancel_connect: null,
    });
    const view = await renderApp();
    await userEvent.click(
      view.getByRole("button", { name: "Sign in to OpenBot Cloud" }),
    );
    await view.findByText("Finish signing in in your browser.");
    await userEvent.click(view.getByRole("button", { name: "Cancel" }));
    // The browser's sign-in ends later, as the shell stops it: that go was cancelled already.
    await act(async () =>
      signIn.reject({ said: "Cancelled.", kind: "sign-in-cancelled" }),
    );
    expect(connectEvents()).toEqual([
      { screen: "cloud", outcome: "started", timed: false },
      { screen: "cloud", outcome: "cancelled", timed: true },
    ]);
  });

  test("a Cloud sign-in left behind when the screen goes says only that it started", async () => {
    setupRootConfiguration("/tmp/cloud-sign-in-left", async () =>
      emptyConfiguration(),
    );
    const signIn = deferred<null>();
    withLocalCli({
      connection: THIS_COMPUTER,
      record_setup_event: null,
      check_openbot_address: (args: { address: string }) => ({
        address: args.address,
      }),
      connect_to_openbot: () => signIn.promise,
      cancel_connect: null,
    });
    const view = await renderApp();
    await userEvent.click(
      view.getByRole("button", { name: "Sign in to OpenBot Cloud" }),
    );
    await view.findByText("Finish signing in in your browser.");
    view.unmount();
    await act(async () =>
      signIn.reject({ said: "Cancelled.", kind: "sign-in-cancelled" }),
    );
    expect(invokeCalls.map((call) => call.command)).toContain("cancel_connect");
    expect(connectEvents()).toEqual([
      { screen: "cloud", outcome: "started", timed: false },
    ]);
  });

  test("a build pointed at another OpenBot Cloud signs in there", async () => {
    const url = process.env.VITE_OPENBOT_CLOUD_URL;
    process.env.VITE_OPENBOT_CLOUD_URL = " https://cloud-test.example.com/ ";
    try {
      setupRootConfiguration("/tmp/cloud-elsewhere", async () =>
        emptyConfiguration(),
      );
      withLocalCli({
        connection: THIS_COMPUTER,
        record_setup_event: null,
        check_openbot_address: (args: { address: string }) => ({
          address: args.address,
        }),
        connect_to_openbot: () => new Promise(() => {}),
      });
      const view = await renderApp();
      await userEvent.click(
        view.getByRole("radio", { name: /^OpenBot Cloud/ }),
      );
      expect(
        view.getByText(/the same here and at cloud-test\.example\.com\./),
      ).toBeTruthy();
      const from = invokeCalls.length;
      await userEvent.click(
        view.getByRole("button", { name: "Sign in to OpenBot Cloud" }),
      );
      await view.findByText("Finish signing in in your browser.");
      expect(asked(from)[0]).toEqual({
        command: "check_openbot_address",
        args: { address: "https://cloud-test.example.com" },
      });
    } finally {
      if (url === undefined) delete process.env.VITE_OPENBOT_CLOUD_URL;
      else process.env.VITE_OPENBOT_CLOUD_URL = url;
    }
  });

  test("OpenBot Cloud on a release this app can't connect to offers it in the browser, where people use it", async () => {
    setupRootConfiguration("/tmp/cloud-too-old", async () =>
      emptyConfiguration(),
    );
    const said =
      "The OpenBot at api.open.bot is on a release this app can't connect to yet. Ask whoever runs it to update OpenBot, or open it in your browser.";
    withLocalCli({
      connection: THIS_COMPUTER,
      record_setup_event: null,
      "plugin:opener|open_url": null,
      check_openbot_address: () => {
        throw { said, kind: "too-old" };
      },
    });
    const view = await renderApp();
    await userEvent.click(view.getByRole("radio", { name: /^OpenBot Cloud/ }));
    const from = invokeCalls.length;
    await userEvent.click(
      view.getByRole("button", { name: "Sign in to OpenBot Cloud" }),
    );
    expect((await view.findByRole("alert")).textContent).toBe(said);
    // This app asked the address for programs; the person is sent to the one for people.
    expect(asked(from)[0]).toEqual({
      command: "check_openbot_address",
      args: { address: CLOUD },
    });
    const link = view.getByRole("link", { name: "Open in browser" });
    expect(link.getAttribute("href")).toBe(CLOUD_WEB);
    await userEvent.click(link);
    expect(invokeCalls).toContainEqual({
      command: "plugin:opener|open_url",
      args: { url: CLOUD_WEB },
    });
  });

  test("a build that names both of its OpenBot Cloud's addresses connects to one and shows the other", async () => {
    const before = {
      api: process.env.VITE_OPENBOT_CLOUD_URL,
      web: process.env.VITE_OPENBOT_CLOUD_WEB_URL,
    };
    process.env.VITE_OPENBOT_CLOUD_URL = "https://api.cloud-test.example.com";
    process.env.VITE_OPENBOT_CLOUD_WEB_URL =
      "https://my.cloud-test.example.com/";
    try {
      setupRootConfiguration("/tmp/cloud-two-addresses", async () =>
        emptyConfiguration(),
      );
      withLocalCli({
        connection: THIS_COMPUTER,
        record_setup_event: null,
        check_openbot_address: (args: { address: string }) => ({
          address: args.address,
        }),
        connect_to_openbot: () => new Promise(() => {}),
      });
      const view = await renderApp();
      await userEvent.click(
        view.getByRole("radio", { name: /^OpenBot Cloud/ }),
      );
      expect(
        view.getByText(/the same here and at my\.cloud-test\.example\.com\./),
      ).toBeTruthy();
      const from = invokeCalls.length;
      await userEvent.click(
        view.getByRole("button", { name: "Sign in to OpenBot Cloud" }),
      );
      await view.findByText("Finish signing in in your browser.");
      expect(asked(from)).toEqual([
        {
          command: "check_openbot_address",
          args: { address: "https://api.cloud-test.example.com" },
        },
        {
          command: "connect_to_openbot",
          args: {
            address: "https://api.cloud-test.example.com",
            screen: "cloud",
            waitedMs: expect.any(Number),
          },
        },
      ]);
    } finally {
      for (const [name, value] of [
        ["VITE_OPENBOT_CLOUD_URL", before.api],
        ["VITE_OPENBOT_CLOUD_WEB_URL", before.web],
      ] as const) {
        if (value === undefined) delete process.env[name];
        else process.env[name] = value;
      }
    }
  });

  test("a launch whose OpenBot Cloud sign-in ended opens on OpenBot Cloud, with Sign in again", async () => {
    const said =
      "The OpenBot at api.open.bot ended your sign-in. You may have signed out somewhere else, or an admin changed your access. Sign in again to keep going.";
    let notices = 0;
    const strays = connectedShell({
      connection: { mode: "connected", address: CLOUD, signedIn: false },
      scv1_found: false,
      take_connection_notice: () => {
        notices += 1;
        return notices === 1 ? { kind: "session-ended", message: said } : null;
      },
      check_openbot_address: { address: CLOUD },
      connect_to_openbot: () => new Promise(() => {}),
    });
    const view = await renderApp(true);
    expect(view.getByRole("radio", { name: /^OpenBot Cloud/ })).toHaveProperty(
      "checked",
      true,
    );
    // Nothing to type: the address is Cloud's.
    expect(view.queryByLabelText("Your company's OpenBot address")).toBeNull();
    expect(view.getByRole("alert").textContent).toBe(said);
    await userEvent.click(view.getByRole("button", { name: "Sign in again" }));
    await view.findByText("Finish signing in in your browser.");
    expect(view.queryByRole("alert")).toBeNull();
    expect(asked().map((call) => call.command)).toEqual([
      "connection",
      "take_connection_notice",
      "scv1_found",
      "check_openbot_address",
      "connect_to_openbot",
    ]);
    expect(strays).toEqual([]);
  });

  test("a signed-out launch on OpenBot Cloud asks about the waiting move before any sign-in, and signing in confirms nothing", async () => {
    // The move's last check got no answer: the app is on OpenBot Cloud, signed out, and the
    // earlier OpenBot is stopped until the person confirms. Its routines run nowhere meanwhile.
    waitingNow = { notes: [], key: "k1", checked: false };
    const notes = [
      {
        text: "Copy what you want to keep from your earlier OpenBot before you remove it.",
        items: ["Bot Planner: may have changed on your earlier OpenBot"],
        actFirst: true,
      },
    ];
    let finishes = 0;
    const strays = connectedShell({
      connection: { mode: "connected", address: CLOUD, signedIn: false },
      scv1_found: false,
      move_earlier_text: [],
      move_confirm: null,
      // The first finish signs in (the shell's own browser sign-in) and asks the person; only the
      // finish after their confirmation removes anything.
      move_finish: () => {
        finishes += 1;
        return finishes === 1
          ? {
              notes: [],
              leftBehind: [],
              removed: false,
              toConfirm: { notes, key: "k1" },
            }
          : { notes: [], leftBehind: [], removed: true, toConfirm: null };
      },
      show_connected: null,
    });
    const view = await renderApp();
    expect(
      await view.findByRole("heading", {
        name: "Before your earlier OpenBot is removed",
      }),
    ).toBeTruthy();
    // The sign-in screen isn't offered over the waiting move.
    expect(view.queryByRole("radio", { name: /^OpenBot Cloud/ })).toBeNull();
    await userEvent.click(view.getByRole("button", { name: "Check again" }));
    // Signed in by that finish, the move asks again: nothing confirmed, nothing removed or opened.
    await view.findByRole("button", { name: "Remove earlier OpenBot" });
    expect(
      view.getByRole("region", { name: notes[0].text }).textContent,
    ).toContain("Bot Planner: may have changed on your earlier OpenBot");
    expect(asked().map((call) => call.command)).toEqual([
      "connection",
      "move_earlier_text",
      "move_finish",
    ]);
    // No earlier text was kept for the item: Remove goes without it once the person says so.
    await userEvent.click(
      view.getByRole("checkbox", {
        name: "Remove it without the things listed above. They can't be recovered.",
      }),
    );
    await userEvent.click(
      view.getByRole("button", { name: "Remove earlier OpenBot" }),
    );
    await view.findByText("Opening OpenBot…");
    expect(asked().map((call) => call.command)).toEqual([
      "connection",
      "move_earlier_text",
      "move_finish",
      "move_confirm",
      "move_finish",
      "show_connected",
    ]);
    expect(strays).toEqual([]);
  });

  test("a signed-out launch whose move record can't be read offers no sign-in past it: the check signs in, then asks", async () => {
    // The record can't be read (`RECORD_UNREADABLE`): never taken as no move. Signed in from the
    // sign-in screen, the shell would open OpenBot Cloud with no ask after it.
    waitingNow = () => {
      throw { said: "OpenBot couldn't read the record of your move." };
    };
    const strays = connectedShell({
      connection: { mode: "connected", address: CLOUD, signedIn: false },
      scv1_found: false,
      move_earlier_text: [],
      // Signed in by the finish, the move is asked: nothing confirmed, nothing opened.
      move_finish: {
        notes: [],
        leftBehind: [],
        removed: false,
        toConfirm: { notes: [], key: "k1" },
      },
    });
    const view = await renderApp();
    await userEvent.click(
      await view.findByRole("button", { name: "Check again" }),
    );
    expect(view.queryByRole("radio", { name: /^OpenBot Cloud/ })).toBeNull();
    await view.findByRole("button", { name: "Remove earlier OpenBot" });
    expect(asked().map((call) => call.command)).toEqual([
      "connection",
      "move_earlier_text",
      "move_finish",
      "move_earlier_text",
    ]);
    expect(strays).toEqual([]);
  });

  test("signed out, a move record the check can't read either opens the sign-in, with Sign in again", async () => {
    // The shell's answer when the record can't be read and the app isn't signed in
    // (`SIGN_IN_TO_FINISH`): the sign-in screen is the way on, never Check again alone.
    const said =
      "OpenBot couldn't read its record of your move, so it removed nothing. Sign in to OpenBot Cloud to go on.";
    waitingNow = () => {
      throw { said: "OpenBot couldn't read the record of your move." };
    };
    const strays = connectedShell({
      connection: { mode: "connected", address: CLOUD, signedIn: false },
      scv1_found: false,
      move_earlier_text: [],
      move_finish: () => {
        throw { said, kind: "session-ended" };
      },
      check_openbot_address: { address: CLOUD },
      connect_to_openbot: () => new Promise(() => {}),
    });
    const view = await renderApp();
    await userEvent.click(
      await view.findByRole("button", { name: "Check again" }),
    );
    expect(
      await view.findByRole("radio", { name: /^OpenBot Cloud/ }),
    ).toHaveProperty("checked", true);
    expect(view.getByRole("alert").textContent).toBe(said);
    await userEvent.click(view.getByRole("button", { name: "Sign in again" }));
    await view.findByText("Finish signing in in your browser.");
    expect(strays).toEqual([]);
  });
});

test("asked from Settings to choose where OpenBot runs, the first screen opens on the connect choice with the address and no failure", async () => {
  setupRootConfiguration("/tmp/choose-again", async () => emptyConfiguration());
  withLocalCli({
    connection: { mode: "connected", address: ELSEWHERE, signedIn: false },
    take_connection_notice: { kind: "choose", message: null },
    scv1_found: false,
    use_this_computer: null,
    record_setup_event: null,
  });
  const view = await renderApp();
  expect(view.getByRole("heading", { name: "Set up OpenBot" })).toBeTruthy();
  expect(view.getByRole("radio", { name: /^Cloud/ })).toHaveProperty(
    "checked",
    false,
  );
  expect(
    (view.getByLabelText("Your company's OpenBot address") as HTMLInputElement)
      .value,
  ).toBe(ELSEWHERE);
  expect(view.queryByRole("alert")).toBeNull();
  expect(buttons(view)).toEqual(["Back", "Connect"]);
  // Nothing of an install on this computer has been asked for yet: only whether an earlier
  // OpenBot is here, read only.
  expect(asked().map((call) => call.command)).toEqual([
    "connection",
    "take_connection_notice",
    "scv1_found",
  ]);
  // The first screen shown again is counted once, as a Sign in again is.
  expect(setupEvents()).toEqual([
    { event: { kind: "step_viewed", step: "connect_openbot" } },
  ]);
  // A radio only picks (WAI-ARIA's radio group): picking Self-Contained switches nothing, signs
  // nothing out and counts nothing until its Continue. Before, the one click did all three.
  const selfContained = view.getByRole("radio", {
    name: /^OpenBot \(Self-Contained\)/,
  });
  await userEvent.click(selfContained);
  expect(selfContained).toHaveProperty("checked", true);
  await new Promise((resolve) => setTimeout(resolve, 30));
  // Only read, for what this computer needs: whether its setup would be native Mac's.
  expect(asked().map((call) => call.command)).toEqual([
    "connection",
    "take_connection_notice",
    "scv1_found",
    "selected_root",
    "default_root",
    "already_configured",
  ]);
  expect(setupEvents()).toEqual([
    { event: { kind: "step_viewed", step: "connect_openbot" } },
  ]);
  // Continue switches the saved choice, then setup carries on as it does today.
  await userEvent.click(view.getByRole("button", { name: "Continue" }));
  await view.findByRole("button", { name: "Install" });
  const commands = asked().map((call) => call.command);
  expect(commands.indexOf("use_this_computer")).toBe(6);
  expect(commands.lastIndexOf("already_configured")).toBeGreaterThan(6);
  // The window then says the first screen of the setup this computer starts, as the shell's own
  // IPC test of `use_this_computer` takes it to.
  expect(setupEvents()).toEqual([
    { event: { kind: "step_viewed", step: "connect_openbot" } },
    { event: { kind: "step_viewed", step: "welcome" } },
  ]);
});

/**
 * Going back to this computer signs out of the company's OpenBot first, which waits on that
 * OpenBot. Before, the screen held still meanwhile, every control greyed out and nothing said.
 */
test("going back to this computer from a saved connection says Signing out… until it has", async () => {
  setupRootConfiguration("/tmp/choose-again-held", async () =>
    emptyConfiguration(),
  );
  let signedOut!: () => void;
  withLocalCli({
    connection: { mode: "connected", address: ELSEWHERE, signedIn: false },
    take_connection_notice: { kind: "choose", message: null },
    use_this_computer: () =>
      new Promise<null>((resolve) => {
        signedOut = () => resolve(null);
      }),
    record_setup_event: null,
  });
  const view = await renderApp();
  await userEvent.click(
    view.getByRole("radio", { name: /^OpenBot \(Self-Contained\)/ }),
  );
  await userEvent.click(view.getByRole("button", { name: "Continue" }));
  expect(await view.findByText("Signing out…")).toBeTruthy();
  expect(view.getByRole("button", { name: "Continue" })).toHaveProperty(
    "disabled",
    true,
  );
  await act(async () => signedOut());
  await view.findByRole("button", { name: "Install" });
  expect(view.queryByText("Signing out…")).toBeNull();
});

/*
 * Settings' choice of where OpenBot runs, for a person who already runs it on this computer: the
 * shell stops OpenBot, puts setup back and says `choose` once. The first screen shows in place of
 * the start that a relaunch does by itself, and nothing starts until the person continues.
 */
test("asked from Settings on an install on this computer, the first screen shows the choice and starts nothing until Continue, which starts it as a relaunch does", async () => {
  setupConnectedLocalStack(
    "/tmp/choose-on-this-computer",
    localStatus("ready", "valid"),
  );
  let notices = 0;
  withLocalCli({
    connection: { mode: "local", address: ELSEWHERE, signedIn: false },
    take_connection_notice: () => {
      notices += 1;
      return notices === 1 ? { kind: "choose", message: null } : null;
    },
    record_setup_event: null,
  });
  const view = await renderApp();
  expect(
    await view.findByRole("heading", { name: "Set up OpenBot" }),
  ).toBeTruthy();
  expect(
    view.getByRole("radio", { name: /^OpenBot \(Self-Contained\)/ }),
  ).toHaveProperty("checked", true);
  // OpenBot is already installed here: the way on is Continue, not Install.
  expect(buttons(view)).toEqual(["Connect to it", "Continue"]);
  expect(view.queryByText(/Setup takes/)).toBeNull();
  await new Promise((resolve) => setTimeout(resolve, 30));
  const started = () =>
    invokeCalls
      .map((call) => call.command)
      .filter((command) =>
        [
          "run_local_eval",
          "set_up_local_eval",
          "connect_local_eval",
          "start_stack",
          "show_openbot",
          "prepare_installation",
          "start_early_downloads",
          "use_this_computer",
        ].includes(command),
      );
  expect(started()).toEqual([]);
  // The other choice, with the address connected to before, and back.
  await userEvent.click(view.getByRole("button", { name: "Connect to it" }));
  expect(
    (view.getByLabelText("Your company's OpenBot address") as HTMLInputElement)
      .value,
  ).toBe(ELSEWHERE);
  await userEvent.click(
    view.getByRole("radio", { name: /^OpenBot \(Self-Contained\)/ }),
  );
  expect(started()).toEqual([]);
  // Continue: today's relaunch, which starts the saved installation and opens OpenBot.
  await userEvent.click(view.getByRole("button", { name: "Continue" }));
  await view.findByRole("heading", { name: "OpenBot is running" });
  expect(started()).toEqual(["run_local_eval", "start_stack", "show_openbot"]);
  expect(getStartStackPayload()).toMatchObject({
    root: "/tmp/choose-on-this-computer",
    ...LOCAL_ADDRESSES,
  });
});

const UNREACHABLE = {
  said: "OpenBot couldn't reach openbot.example.com. Check the address and your network, then try again.",
  kind: "unreachable",
};
const RECONNECTING =
  "You're offline, or openbot.example.com isn't answering. OpenBot will reconnect by itself.";

/*
 * Offline at launch, with a saved sign-in: the sign-in is still there, so the window never shows
 * the first screen as if it were signed out. It stays on opening, says why, and opens OpenBot by
 * itself once it answers. Before, it dropped to the connect screen with an error.
 */
test("a launch offline with a saved sign-in stays opening, says it is reconnecting, and opens OpenBot once it answers", async () => {
  let shows = 0;
  const strays = connectedShell({
    connection: { mode: "connected", address: ELSEWHERE, signedIn: true },
    scv1_found: false,
    show_connected: () => {
      shows += 1;
      if (shows <= 2) throw UNREACHABLE;
      return null;
    },
  });
  const view = await renderApp();
  expect((await view.findByRole("status")).textContent).toBe(RECONNECTING);
  // Not the first screen: no address to type, no Sign in again, no error.
  expect(view.queryByLabelText("Your company's OpenBot address")).toBeNull();
  expect(view.queryByRole("button", { name: "Sign in again" })).toBeNull();
  expect(view.queryByRole("alert")).toBeNull();
  expect(view.getByRole("button", { name: "Stop reconnecting" })).toBeTruthy();
  // Back on a network: at once, without waiting out the backoff. Still unreachable, still waiting.
  await act(async () => window.dispatchEvent(new Event("online")));
  await waitFor(() => expect(shows).toBe(2));
  expect(view.getByRole("status").textContent).toBe(RECONNECTING);
  // The next go, at the end of its wait, opens OpenBot: the shell takes the window there.
  await waitFor(() => expect(shows).toBe(3), { timeout: 6_000 });
  expect(view.queryByLabelText("Your company's OpenBot address")).toBeNull();
  expect(asked().map((call) => call.command)).toEqual([
    "connection",
    "scv1_found",
    "show_connected",
    "show_connected",
    "show_connected",
  ]);
  expect(connectEvents()).toEqual([]);
  expect(strays).toEqual([]);
}, 10_000);

/*
 * The ways on the first screen offers stay one press away: Stop reconnecting ends the waiting and
 * shows it, with why and Try again, which opens OpenBot with the sign-in this computer has.
 */
test("Stop reconnecting shows the connect screen with why, and Try again opens it without signing in again", async () => {
  let shows = 0;
  const strays = connectedShell({
    connection: { mode: "connected", address: ELSEWHERE, signedIn: true },
    scv1_found: false,
    show_connected: () => {
      shows += 1;
      if (shows === 1) throw UNREACHABLE;
      return new Promise(() => {});
    },
  });
  const view = await renderApp();
  await view.findByText(RECONNECTING);
  await userEvent.click(
    view.getByRole("button", { name: "Stop reconnecting" }),
  );
  const said = UNREACHABLE.said;
  expect((await view.findByRole("alert")).textContent).toContain(said);
  expect(
    (view.getByLabelText("Your company's OpenBot address") as HTMLInputElement)
      .value,
  ).toBe(ELSEWHERE);
  await userEvent.click(view.getByRole("button", { name: "Try again" }));
  await view.findByText("Opening OpenBot…");
  expect(asked().map((call) => call.command)).toEqual([
    "connection",
    "scv1_found",
    "show_connected",
    "show_connected",
  ]);
  // The connect screen it said why on is counted once, as a Sign in again is.
  expect(setupEvents()).toEqual([
    { event: { kind: "step_viewed", step: "connect_openbot" } },
  ]);
  // Opened with the sign-in this computer had: not a go at connecting, so nothing is counted.
  expect(connectEvents()).toEqual([]);
  expect(strays).toEqual([]);
});

test("Back from a saved connection switches it back to this computer, and setup carries on as a first run", async () => {
  setupRootConfiguration("/tmp/back-to-this-computer", async () =>
    emptyConfiguration(),
  );
  withLocalCli({
    connection: { mode: "connected", address: ELSEWHERE, signedIn: false },
    take_connection_notice: null,
    scv1_found: false,
    use_this_computer: null,
    record_setup_event: null,
  });
  const view = await renderApp();
  // Connected: nothing of an install on this computer has been asked for, only whether an earlier
  // OpenBot is here, read only.
  expect(asked().map((call) => call.command)).toEqual([
    "connection",
    "take_connection_notice",
    "scv1_found",
  ]);
  await userEvent.click(view.getByRole("button", { name: "Back" }));
  await view.findByRole("button", { name: "Install" });
  const commands = asked().map((call) => call.command);
  expect(commands.indexOf("use_this_computer")).toBe(3);
  expect(commands.indexOf("default_root")).toBeGreaterThan(3);
  expect(
    view.getByRole("radio", { name: /^OpenBot \(Self-Contained\)/ }),
  ).toHaveProperty("checked", true);
  expect(
    view.getByRole("heading", { name: "What this computer needs" }),
  ).toBeTruthy();
  // The address is still there for somebody who changes their mind.
  await userEvent.click(view.getByRole("button", { name: "Connect to it" }));
  expect(
    (view.getByLabelText("Your company's OpenBot address") as HTMLInputElement)
      .value,
  ).toBe(ELSEWHERE);
});

test("a person who went back to this computer finds the address they connected to if they pick connect again", async () => {
  const view = await chooseConnect({
    connection: { mode: "local", address: ELSEWHERE, signedIn: false },
  });
  expect(
    (view.getByLabelText("Your company's OpenBot address") as HTMLInputElement)
      .value,
  ).toBe(ELSEWHERE);
});

test("the first screen says nothing about usage data: that is the last screen's choice", async () => {
  setupRootConfiguration("/tmp/local-eval-welcome-usage", async () =>
    emptyConfiguration(),
  );
  withLocalCli({});
  const view = await renderApp();
  await view.findByRole("heading", { name: "Set up OpenBot" });
  expect(view.queryByText(/usage/i)).toBeNull();
  expect(view.queryByRole("checkbox")).toBeNull();
  expect(view.queryByRole("link", { name: "What OpenBot sends" })).toBeNull();
});

test("Install prepares the default Bot in the default folder, with no Bot or folder screen", async () => {
  pinClock();
  setupRootConfiguration("/tmp/local-eval-install", async () =>
    emptyConfiguration(),
  );
  const preparation = deferred<void>();
  withLocalCli({ prepare_installation: () => preparation.promise });
  const view = await renderApp();
  await installLocal(view);
  expect(installationCalls()).toEqual([
    {
      command: "prepare_installation",
      args: {
        root: "/tmp/local-eval-install",
        harness: { id: DEFAULT_HARNESS },
      },
    },
  ]);
  expect(
    view.getByRole("heading", { name: "Installing OpenBot" }),
  ).toBeTruthy();
  expect(stepLabel(view)).toBe("Install");
  // Names every part it installs, so a large download is expected.
  expect(
    view.getByText(
      /installs OpenBot on this computer: the app, its database, your Bots/,
    ),
  ).toBeTruthy();
  expect(view.queryByLabelText("Where OpenBot lives")).toBeNull();
  expect(view.queryByText(/Pick a Bot|Which Bot/i)).toBeNull();
  expect(invokeCalls.some((call) => call.command === "harnesses")).toBe(false);
  // Nothing to press, and no way out while it installs.
  expect(view.queryAllByRole("button")).toEqual([]);
  // Intelligence waits for the engine the install starts: nothing local runs yet.
  expect(localCliCalls()).toEqual([]);
  // Native rows are summarised in plain words, with what the computer is doing now.
  await emitProgress({
    step: "install-engine",
    ok: true,
    running: true,
    detail: "Downloading Docker Desktop.",
    downloadBytes: 48_000_000,
  });
  const preparing = within(
    view.getByRole("listitem", { name: "Preparing this computer" }),
  );
  expect(preparing.getByText(/Downloading Docker Desktop\./)).toBeTruthy();
  expect(preparing.getByText(/48\.0 MB downloaded/)).toBeTruthy();
  await emitProgress({
    step: "install-engine",
    ok: true,
    running: true,
    detail:
      "Starting Docker Desktop. Accept its terms in its own window when it asks.",
  });
  expect(
    preparing.getByText(/Accept its terms in its own window/),
  ).toBeTruthy();
  expect(preparing.queryByText(/downloaded/)).toBeNull();
  await emitProgress({
    step: "install-engine",
    ok: true,
    detail: "Docker Desktop 4.96.3 installed and running.",
  });
  await emitProgress({
    step: "engine",
    ok: true,
    detail: "The software OpenBot runs on is ready.",
  });
  await emitProgress({
    step: "create-machine",
    ok: true,
    detail: "openbot created.",
  });
  await emitProgress({
    step: "images",
    ok: true,
    running: true,
    detail: "Checking which local software to download.",
  });
  const checking = rowStatus(view, "Downloading OpenBot");
  expect(
    checking.getByText("Checking which local software to download."),
  ).toBeTruthy();
  expect(checking.queryByRole("progressbar")).toBeNull();
  await emitProgress({
    step: "images",
    ok: true,
    running: true,
    detail: "Downloading local software (2/4).",
    downloadBytes: 2_400_000,
  });
  expect(
    within(
      view.getByRole("listitem", { name: "Preparing this computer" }),
    ).getByText("Complete"),
  ).toBeTruthy();
  const installing = within(
    view.getByRole("listitem", { name: "Downloading OpenBot" }),
  );
  expect(installing.getByText("Step 2 of 4")).toBeTruthy();
  expect(installing.queryByText(/Downloading local software/)).toBeNull();
  expect(installing.queryByRole("progressbar")).toBeNull();
  const pulling: ProgressEvent = {
    step: "images",
    ok: true,
    running: true,
    detail: "Downloading local software.",
    downloadBytes: 52_000_000,
    downloads: {
      done: 2,
      total: 7,
      bytes: 52_000_000,
      size: 1_300_000_000,
      bytesPerSecond: 3_000_000,
    },
  };
  await emitProgress(pulling);
  // No time left before its speed is steady: Windows F said "About 164011 minutes left".
  expect(installing.queryByText(/left\.$/)).toBeNull();
  await steadied(pulling);
  expect(
    installing.queryByText("Checking which local software to download."),
  ).toBeNull();
  expect(
    installing.getByText("52.0 MB of 1.3 GB · 5 of 7 parts left"),
  ).toBeTruthy();
  // One bar for the bytes and the parts unpacking after them: the bytes most of it.
  const bar = installing.getByRole("progressbar");
  expect(bar.getAttribute("max")).toBe("1");
  expect(Number(bar.getAttribute("value"))).toBeCloseTo(
    0.8 * (52 / 1300) + 0.2 * (2 / 7),
    3,
  );
  // What it is doing and the time left from its speed, with the time so far beside the step.
  expect(installing.getByText(/^About \d+ minutes left\.$/)).toBeTruthy();
  expect(installing.getByText(/elapsed/)).toBeTruthy();
  expectPlain(view);
  expect(
    setupEvents().filter(
      (event) =>
        (event as { event: { kind: string } }).event.kind === "harness_chosen",
    ),
  ).toEqual([{ event: { kind: "harness_chosen", harness: "langgraph_ts" } }]);
  // Once the engine answers, Intelligence sets itself up alongside the install, once.
  await waitFor(() =>
    expect(
      localCliCalls().filter((call) => call.command === "set_up_local_eval"),
    ).toEqual([
      expect.objectContaining({
        args: expect.objectContaining({ root: "/tmp/local-eval-install" }),
      }),
    ]),
  );
});

test("a signed-out first run signs in and accepts the agreement as its own step, before choosing an AI", async () => {
  setupRootConfiguration("/tmp/local-eval-account", async () =>
    emptyConfiguration(),
  );
  const browser = deferred<{ signedIn: boolean }>();
  withLocalCli({
    local_eval_terms: () => ({ ...ACCEPTED_TERMS, accepted: false }),
    // The CLI opens the browser and waits for the person to approve there.
    sign_in_to_copilotkit: () => browser.promise,
    copilotkit_sign_in_page: () => ({
      url: "https://dashboard.copilotkit.ai/cli-auth/device?user_code=WXYZ-2345",
      userCode: "WXYZ-2345",
    }),
    set_up_local_eval: localStatus("starting", "valid"),
    connect_local_eval: localConnection,
    run_local_eval: localStatus("ready", "valid"),
  });
  const view = await renderApp();
  await installLocal(view);
  // The first step. OpenBot needs no account, so it installs behind it, exactly once; nothing
  // of Intelligence's runs before the agreement. The browser sign-in starts without a click.
  await view.findByRole("heading", { name: "Get your free license key" });
  await view.findByText("Finish signing in to OpenBot in your browser…");
  expect(
    view.getByText(
      /OpenBot keeps your conversations and files on this computer/,
    ),
  ).toBeTruthy();
  expect(stepLabel(view)).toBe("Account");
  await waitFor(() =>
    expect(installationCalls().map((call) => call.command)).toEqual([
      "prepare_installation",
    ]),
  );
  expect(localSequence()).toEqual([]);
  await act(async () => browser.resolve({ signedIn: true }));
  await view.findByRole("heading", { name: "Accept the license agreement" });
  expect(
    view.getByText(
      "To run OpenBot on this computer, accept the OpenBot by CopilotKit license agreement.",
    ),
  ).toBeTruthy();
  expect(
    view.getByRole("link", { name: "Read the license agreement" }),
  ).toBeTruthy();
  // The agreement's version and the organization are the log's, not the screen's.
  expect(document.body.textContent).not.toMatch(/developer-edition|Acme/);
  // Nothing licensed runs before Accept.
  expect(localSequence()).toEqual([]);
  await userEvent.click(view.getByRole("button", { name: "Accept" }));
  await view.findByRole("heading", { name: "Connect your AI" });
  expect(stepLabel(view)).toBe("AI");
  expect(view.queryByText(/Sign in to finish setting up OpenBot/)).toBeNull();
  // Signed in, this installation's apps were connected before moving on.
  expect(
    invokeCalls
      .filter((call) => call.command === "connect_copilotkit_apps")
      .map((call) => call.args),
  ).toEqual([{ attempt: expect.any(String), root: "/tmp/local-eval-account" }]);
  // Leaving the account step does not install a second time.
  expect(
    installationCalls().filter(
      (call) => call.command === "prepare_installation",
    ),
  ).toHaveLength(1);
  await waitFor(() => expect(localSequence()).toContain("set_up_local_eval"));
  expect(
    invokeCalls.find((call) => call.command === "set_up_local_eval")?.args,
  ).toMatchObject({
    root: "/tmp/local-eval-account",
    acceptedEulaVersion: "developer-edition-2026-10-01-web",
  });
  expectPlain(view);
});

/**
 * A new Mac sat on "Checking your OpenBot account…" for the whole of Podman's install, and no
 * browser opened: the check ran the CLI's `onboard local-terms`, which checks the engine first. The
 * CLI's `login` needs no engine. So the sign-in starts the moment the step opens, and the engine is
 * waited for only after it, for the agreement.
 */
test("the account step opens the CopilotKit sign-in at once, without waiting for the engine Install is setting up", async () => {
  setupRootConfiguration("/tmp/local-eval-sign-in-first", async () =>
    emptyConfiguration(),
  );
  const browser = deferred<{ signedIn: boolean }>();
  withLocalCli({
    // Install is still putting Podman in: no engine answers, for as long as this test runs.
    prepare_installation: () => new Promise(() => {}),
    local_eval_terms: () => ({ status: "engine-not-ready" }),
    sign_in_to_copilotkit: () => browser.promise,
    copilotkit_sign_in_page: () => ({
      url: "https://dashboard.copilotkit.ai/cli-auth/device?user_code=WXYZ-2345",
      userCode: "WXYZ-2345",
    }),
  });
  const view = await renderApp();
  await installLocal(view);
  await emitProgress({
    step: "install-engine",
    ok: true,
    running: true,
    detail: DOWNLOADING_SOFTWARE,
  });

  // The browser sign-in, first, with nothing asked of the engine before it. Under it, what is
  // installing meanwhile.
  await view.findByText("Finish signing in to OpenBot in your browser…");
  expect(view.getByText("WXYZ-2345")).toBeTruthy();
  expectBehind(view, 1, DOWNLOADING_SOFTWARE);
  const accountCalls = () =>
    invokeCalls
      .map((call) => call.command)
      .filter((command) =>
        ["sign_in_to_copilotkit", "local_eval_terms"].includes(command),
      );
  expect(accountCalls()).toEqual(["sign_in_to_copilotkit"]);

  // Signed in, the agreement waits for the engine, and the step says what it waits on.
  await act(async () => browser.resolve({ signedIn: true }));
  await view.findByRole("heading", { name: "Setting up this computer" });
  expect(
    view.getByText(
      "You're signed in. OpenBot is setting up the software it runs on. The license agreement comes next.",
    ),
  ).toBeTruthy();
  expectBehind(view, 1, DOWNLOADING_SOFTWARE);
  expect(accountCalls()[0]).toBe("sign_in_to_copilotkit");
  expect(accountCalls()).toContain("local_eval_terms");
});

// What Install says as it downloads the software OpenBot runs on, before macOS asks for the
// password, while the prompt is up, and after a prompt the person closed
// (`install::podman_downloading`, `podman_before_prompt`, `podman_install_said`, `podman_declined`).
const DOWNLOADING_SOFTWARE = "Downloading the software OpenBot runs on.";
const PODMAN_BEFORE_PROMPT =
  "OpenBot needs to install the software it runs on. Choose Continue, then enter your Mac password when your Mac asks for it.";
const PODMAN_PROMPTING =
  "Your Mac will ask for your password so OpenBot can install what it needs to run.";
const PODMAN_DECLINED =
  "OpenBot needs your password to install what it needs to run. Choose Try again when you're ready.";

/**
 * The 1.2.0 Mac run: Podman's package was in while the person signed in, Install said "Your Mac
 * will ask for your password..." on OpenBot's window, which sat behind the browser, and 2.5 s later
 * macOS's prompt came up over the browser's sign-in page. The person met a bare password request.
 * macOS's prompt comes from the system and comes up over every window, so a line and a pause cannot
 * make sure the person read why. Install now waits for Continue (`install::install_with_password`):
 * the Account step says what comes next and why in a card, and only Continue lets the prompt come.
 * A prompt closed without a password is said plainly, with Try again, and Install asks again.
 */
test("macOS's password prompt waits for Continue in the window, and a closed one is asked again", async () => {
  setupRootConfiguration("/tmp/local-eval-podman-continue", async () =>
    emptyConfiguration(),
  );
  const browser = deferred<{ signedIn: boolean }>();
  withLocalCli({
    prepare_installation: () => new Promise(() => {}),
    local_eval_terms: () => ({ status: "engine-not-ready" }),
    sign_in_to_copilotkit: () => browser.promise,
    copilotkit_sign_in_page: () => null,
    allow_podman_install: () => true,
  });
  const view = await renderApp();
  await installLocal(view);
  await view.findByText("Checking your OpenBot account…");
  const allowed = () =>
    invokeCalls.filter((call) => call.command === "allow_podman_install");

  // Downloaded while the person signs in. Then Install waits for Continue: the card says what comes
  // next and why, on the step the person is on, and the background row says what it waits for.
  await emitProgress({
    step: "install-engine",
    ok: true,
    running: true,
    detail: DOWNLOADING_SOFTWARE,
  });
  await emitProgress({
    step: "install-engine",
    ok: true,
    running: true,
    asks: true,
    beforePrompt: true,
    detail: PODMAN_BEFORE_PROMPT,
  });
  const before = await view.findByRole("region", {
    name: "Your Mac will ask for your password",
  });
  expect(before.textContent).toContain(PODMAN_BEFORE_PROMPT);
  expect(view.queryByRole("button", { name: "Try again" })).toBeNull();
  expect(view.queryByRole("alert")).toBeNull();
  expectBehind(view, 1, "Waiting for you to choose Continue.", {
    waiting: true,
  });
  // Still there once signed in, and nothing lets the prompt come but Continue.
  await act(async () => browser.resolve({ signedIn: true }));
  await view.findByRole("heading", { name: "Setting up this computer" });
  expect(
    view.getByRole("region", { name: "Your Mac will ask for your password" }),
  ).toBeTruthy();
  expect(allowed()).toHaveLength(0);
  await userEvent.click(view.getByRole("button", { name: "Continue" }));
  expect(allowed()).toHaveLength(1);

  // The prompt is up: the card goes, and the row says what the prompt is for.
  await emitProgress({
    step: "install-engine",
    ok: true,
    running: true,
    elsewhere: true,
    detail: PODMAN_PROMPTING,
  });
  expect(
    view.queryByRole("region", { name: "Your Mac will ask for your password" }),
  ).toBeNull();
  expectBehind(view, 1, PODMAN_PROMPTING);

  // The person closed the prompt: said plainly, not as a failure, with Try again.
  await emitProgress({
    step: "install-engine",
    ok: true,
    running: true,
    asks: true,
    detail: PODMAN_DECLINED,
  });
  const card = await view.findByRole("region", {
    name: "Your password is needed",
  });
  expect(card.textContent).toContain(PODMAN_DECLINED);
  expect(view.queryByRole("alert")).toBeNull();
  expect(view.queryByRole("button", { name: "Continue" })).toBeNull();
  await userEvent.click(view.getByRole("button", { name: "Try again" }));
  expect(allowed()).toHaveLength(2);

  // Asked again: the card goes, and the line about the prompt is back.
  await emitProgress({
    step: "install-engine",
    ok: true,
    running: true,
    elsewhere: true,
    detail: PODMAN_PROMPTING,
  });
  expect(
    view.queryByRole("region", { name: "Your password is needed" }),
  ).toBeNull();
  expectBehind(view, 1, PODMAN_PROMPTING);
});

// What the Docker Desktop update says after the person closed the system's prompt
// (`docker_desktop_update::declined_line`).
const DOCKER_UPDATE_DECLINED =
  "OpenBot needs your approval to update Docker. Choose Try again when you're ready.";

/**
 * On Windows the Docker Desktop update asks through Windows' approval prompt, not for a password.
 * A closed one was headed "Your password is needed" and its row said "Waiting for your password.",
 * which Windows never asked for. Both now say approval.
 */
test("a closed approval prompt on Windows asks for approval, not a password", async () => {
  Object.defineProperty(navigator, "userAgent", {
    configurable: true,
    value:
      "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 Edg/131.0.0.0",
  });
  try {
    setupRootConfiguration("/tmp/local-eval-docker-update-approval", async () =>
      emptyConfiguration(),
    );
    const browser = deferred<{ signedIn: boolean }>();
    withLocalCli({
      prepare_installation: () => new Promise(() => {}),
      local_eval_terms: () => ({ status: "engine-not-ready" }),
      sign_in_to_copilotkit: () => browser.promise,
      copilotkit_sign_in_page: () => null,
      allow_podman_install: () => true,
    });
    const view = await renderApp();
    await installLocal(view);
    await view.findByText("Checking your OpenBot account…");
    await emitProgress({
      step: "engine",
      ok: true,
      running: true,
      asks: true,
      detail: DOCKER_UPDATE_DECLINED,
    });
    const card = await view.findByRole("region", {
      name: "Your approval is needed",
    });
    expect(card.textContent).toContain(DOCKER_UPDATE_DECLINED);
    expect(
      view.queryByRole("region", { name: "Your password is needed" }),
    ).toBeNull();
    expectBehind(view, 1, "Waiting for your approval.", { waiting: true });
    expect(view.getByRole("button", { name: "Try again" })).toBeTruthy();
  } finally {
    delete (navigator as { userAgent?: string }).userAgent;
  }
});

// What Install says on a Mac whose own Podman OpenBot can't use (`own_machine::PAUSE_OFFER`).
const PAUSE_OFFER =
  "Your Podman is set up in a way OpenBot can't use. OpenBot will use its own, and pause yours while OpenBot is running. Yours starts again when you quit OpenBot.";

/**
 * David's decision for 1.0.2: on a Mac, where Podman runs one machine at a time, OpenBot says it
 * needs its own and offers to pause the person's while it runs. Pausing theirs is their choice:
 * the card says so with one button, and nothing is paused until it is pressed. The password card is
 * not shown for it, and the background row says what it waits for.
 */
test("a Mac whose own Podman OpenBot can't use is offered a pause, and nothing is paused until the person says yes", async () => {
  setupRootConfiguration("/tmp/local-eval-pause-podman", async () =>
    emptyConfiguration(),
  );
  const browser = deferred<{ signedIn: boolean }>();
  withLocalCli({
    prepare_installation: () => new Promise(() => {}),
    local_eval_terms: () => ({ status: "engine-not-ready" }),
    sign_in_to_copilotkit: () => browser.promise,
    copilotkit_sign_in_page: () => null,
    allow_pause_podman: () => true,
  });
  const view = await renderApp();
  await installLocal(view);
  await view.findByText("Checking your OpenBot account…");
  await emitProgress({
    step: "pause-podman",
    ok: true,
    running: true,
    asks: true,
    detail: PAUSE_OFFER,
  });
  // Said before and after signing in, on whichever part of the step the person is on.
  const offered = () =>
    view.findByRole("region", { name: "OpenBot needs its own Podman" });
  expect((await offered()).textContent).toContain(PAUSE_OFFER);
  expectBehind(view, 1, "Waiting for you to pause your Podman.", {
    waiting: true,
  });
  await act(async () => browser.resolve({ signedIn: true }));
  await view.findByRole("heading", { name: "Setting up this computer" });
  const card = await offered();
  expect(card.textContent).toContain(PAUSE_OFFER);
  expect(
    view.queryByRole("region", { name: "Your password is needed" }),
  ).toBeNull();
  expect(view.queryByRole("alert")).toBeNull();
  const paused = () =>
    invokeCalls.filter((call) => call.command === "allow_pause_podman");
  expect(paused()).toHaveLength(0);

  await userEvent.click(view.getByRole("button", { name: "Pause my Podman" }));
  expect(paused()).toHaveLength(1);

  // Paused: the card goes, and the row says so.
  await emitProgress({
    step: "pause-podman",
    ok: true,
    running: false,
    detail: "Your Podman is paused while OpenBot runs.",
  });
  expect(
    view.queryByRole("region", { name: "OpenBot needs its own Podman" }),
  ).toBeNull();
});

test("the account step waits for a container engine Install is still setting up, rather than failing", async () => {
  // A new Windows computer installs Podman while the person signs in, and until an engine answers
  // the CLI says nothing about the account ("engine-not-ready"). That was shown as "Couldn't check
  // your CopilotKit account", and Try again failed the same way until Podman was up.
  setupRootConfiguration("/tmp/local-eval-engine-wait", async () =>
    emptyConfiguration(),
  );
  let asked = 0;
  withLocalCli({
    local_eval_terms: () => {
      asked += 1;
      return asked === 1
        ? { status: "engine-not-ready" }
        : { status: "signed-out" };
    },
  });
  const view = await renderApp();
  await installLocal(view);
  await view.findByRole(
    "button",
    { name: "Sign in for a free local license key" },
    { timeout: 6000 },
  );
  expect(asked).toBe(2);
  expect(view.queryByText(/Couldn.t check your OpenBot account/)).toBeNull();
}, 15000);

/*
 * A live Windows run: the install behind the account step updated the person's Podman, and its
 * machine stopped answering. The step showed the failure with nothing to press, and once signed in
 * it said "Preparing this computer…" under it forever, waiting for an engine nothing was bringing
 * up. Try again runs the install again, its engine check and its restart included.
 */
test("an install that failed behind the account step offers Try again, which runs it again", async () => {
  setupRootConfiguration("/tmp/account-install-retry", async () =>
    emptyConfiguration(),
  );
  let preparation = deferred<void>();
  let engineAnswers = false;
  withLocalCli({
    prepare_installation: () => preparation.promise,
    local_eval_terms: () =>
      engineAnswers ? ACCEPTED_TERMS : { status: "engine-not-ready" },
  });
  const view = await renderApp();
  await installLocal(view);
  await view.findByRole("heading", { name: "Setting up this computer" });

  await act(async () =>
    preparation.reject({
      said: "OpenBot updated Podman, but Podman isn't answering. Try again.",
      detail:
        "npipe:////./pipe/podman-machine-default: The system cannot find the file specified. (os error 2)",
    }),
  );
  const card = await view.findByRole("alert");
  expect(card.textContent).toContain("Podman isn't answering");
  // Nothing says the engine is still coming while the install that brings it has stopped.
  expect(view.queryByText("Preparing this computer…")).toBeNull();
  expect(
    installationCalls().filter(
      (call) => call.command === "prepare_installation",
    ),
  ).toHaveLength(1);

  preparation = deferred<void>();
  await userEvent.click(
    within(card).getByRole("button", { name: "Try again" }),
  );
  expect(
    installationCalls().filter(
      (call) => call.command === "prepare_installation",
    ),
  ).toHaveLength(2);
  expect(view.queryByRole("alert")).toBeNull();

  // This time the engine answers, and setup goes on from the account step by itself.
  engineAnswers = true;
  await act(async () => preparation.resolve());
  await view.findByRole(
    "heading",
    { name: "Connect your AI" },
    { timeout: 6000 },
  );
}, 15000);

/**
 * What `local_eval_terms` answered on a Windows tester's Docker Desktop 4.31.1, whose engine
 * (26.1.4) reports its OperatingSystem as "Docker Desktop (containerized)": the CLI's sentence, in
 * the shape `local_eval.rs` gives the window (as `local-eval-terms-orbstack.json`).
 */
const OLD_DOCKER_DESKTOP_REFUSED = {
  status: "blocked",
  reason: "unsupported-engine",
  said: "Docker Desktop or rootful Podman is required on Windows. This machine runs Docker Desktop (containerized).",
  switchEngine: true,
};
const DOCKER_UPDATING =
  "The Docker Desktop on this computer is too old for OpenBot, so OpenBot is updating it. About 9 minutes left.";

/*
 * The same tester: the account's licence check ran while Install was updating that Docker Desktop,
 * and the step said "Switch to Docker Desktop or Podman" on a computer running Docker Desktop.
 * Under it the update's failure card had a second Try again. Until Install has the engine new
 * enough, a refusal of it waits for Install, and the step says what Install is doing.
 */
test("an old engine refused while Install updates it shows the update, and one Try again", async () => {
  setupRootConfiguration("/tmp/account-old-docker", async () =>
    emptyConfiguration(),
  );
  let preparation = deferred<void>();
  let updated = false;
  withLocalCli({
    prepare_installation: () => preparation.promise,
    local_eval_terms: () =>
      updated ? ACCEPTED_TERMS : OLD_DOCKER_DESKTOP_REFUSED,
  });
  const view = await renderApp();
  await installLocal(view);
  await emitProgress({
    step: "engine",
    ok: true,
    running: true,
    updating: true,
    detail: DOCKER_UPDATING,
  });
  await view.findByRole("heading", { name: "Setting up this computer" });
  const askedBeforeTheUpdate = invokeCalls.filter(
    (call) => call.command === "local_eval_terms",
  ).length;
  expectBehind(view, 1, DOCKER_UPDATING);
  expect(
    view.queryByRole("heading", { name: "Switch to Docker Desktop or Podman" }),
  ).toBeNull();
  expect(view.queryByText("docker context use desktop-linux")).toBeNull();
  // Not asked at all while the update runs: the old engine would only refuse it. On the tester's
  // computer it answered "(containerized)" fourteen times in forty seconds.
  await act(async () => new Promise((settle) => setTimeout(settle, 2500)));
  expect(askedBeforeTheUpdate).toBeLessThanOrEqual(1);
  expect(
    invokeCalls.filter((call) => call.command === "local_eval_terms"),
  ).toHaveLength(askedBeforeTheUpdate);
  expect(
    view.queryByRole("heading", { name: "Switch to Docker Desktop or Podman" }),
  ).toBeNull();

  // The update stops: one card, one Try again, which runs the install and the check again.
  await act(async () =>
    preparation.reject({
      said: "The Docker update OpenBot downloaded could not be checked, so it has not been run. Try again.",
    }),
  );
  await view.findByRole("alert");
  expect(view.getAllByRole("button", { name: "Try again" })).toHaveLength(1);
  expect(
    view.queryByRole("heading", { name: "Switch to Docker Desktop or Podman" }),
  ).toBeNull();
  preparation = deferred<void>();
  await userEvent.click(view.getByRole("button", { name: "Try again" }));
  expect(
    installationCalls().filter(
      (call) => call.command === "prepare_installation",
    ),
  ).toHaveLength(2);

  // Updated this time: Docker Desktop 4.98 is not "containerized", and the account goes on.
  updated = true;
  await emitProgress({
    step: "engine",
    ok: true,
    running: false,
    detail: "OpenBot updated Docker.",
  });
  await act(async () => preparation.resolve());
  await view.findByRole(
    "heading",
    { name: "Connect your AI" },
    { timeout: 6000 },
  );
}, 20000);

// What the native side says as it opens Docker Desktop: `docker_desktop::HAND_OFF`.
const DOCKER_HAND_OFF =
  "Docker Desktop is starting in its own window. If it asks you to accept its terms or sign in, do that there. OpenBot comes back when Docker is ready.";

function broughtToFront() {
  return invokeCalls.filter((call) => call.command === "bring_setup_to_front");
}

test("the account step says Docker Desktop is starting while Install waits on it, until Docker answers", async () => {
  // Dogfooding 0.3.3: Install opened Docker Desktop, whose window came to the front. OpenBot's,
  // behind it on the account step, said only "Checking your OpenBot account…" for minutes.
  setupRootConfiguration("/tmp/hand-off-docker", async () =>
    emptyConfiguration(),
  );
  withLocalCli({
    prepare_installation: () => new Promise(() => {}),
    // The account check waits on the engine Install is bringing up.
    local_eval_terms: () => ({ status: "engine-not-ready" }),
  });
  const view = await renderApp();
  await installLocal(view);
  await view.findByRole("heading", { name: "Setting up this computer" });

  await emitProgress({
    step: "install-engine",
    ok: true,
    running: true,
    elsewhere: true,
    detail: DOCKER_HAND_OFF,
  });
  expectBehind(view, 1, DOCKER_HAND_OFF);
  // One line, saying what the wait is for.
  expect(view.queryByText("Checking your OpenBot account…")).toBeNull();
  expect(view.getAllByText(DOCKER_HAND_OFF)).toHaveLength(1);

  // Docker answers: the line goes. Until the account check hears the engine, the step says what
  // Install is doing, as Install's own row does.
  await emitProgress({
    step: "install-engine",
    ok: true,
    running: false,
    detail: "Docker Desktop is running.",
  });
  expect(view.queryByText(DOCKER_HAND_OFF)).toBeNull();
  expectBehind(view, 1, "Checking the software OpenBot needs.");
});

/**
 * The line about the install behind the account step stays whatever the step shows: signing in,
 * waiting for the engine, the agreement. A person on any of them knows OpenBot is still installing.
 */
test("the install behind the account step is said on every part of it, signing in included", async () => {
  setupRootConfiguration("/tmp/hand-off-none", async () =>
    emptyConfiguration(),
  );
  let engineAnswers = false;
  withLocalCli({
    prepare_installation: () => new Promise(() => {}),
    local_eval_terms: () =>
      engineAnswers ? { status: "signed-out" } : { status: "engine-not-ready" },
  });
  const view = await renderApp();
  await installLocal(view);
  await view.findByRole("heading", { name: "Setting up this computer" });
  await emitProgress({
    step: "install-engine",
    ok: true,
    running: true,
    detail: "Installing the software OpenBot runs on.",
  });
  // What the account check waits on, in Install's own words, said once.
  expectBehind(view, 1, "Installing the software OpenBot runs on.");
  expect(view.queryByText("Checking your OpenBot account…")).toBeNull();
  expect(view.queryAllByRole("status")).toHaveLength(0);

  // Signed out, the step is about signing in, and the install behind it is still said.
  engineAnswers = true;
  await view.findByRole(
    "button",
    { name: "Sign in for a free local license key" },
    { timeout: 5000 },
  );
  expectBehind(view, 1, "Installing the software OpenBot runs on.");
}, 15000);

/*
 * A tester waited minutes on the first setup step and could not tell whether it was stuck: the
 * screen read "Preparing the engine machine", "Installing Podman", "Waiting for the back end",
 * "Updating the back end to 0.16.0-rc.10". The product's rule: the log keeps the technical parts,
 * and the screen says what OpenBot is doing in plain words.
 *
 * These walk setup as a person meets it, with the native side's lines word for word as it sends
 * them, and read every screen. The log side is `install::tests::every_line_shown_while_preparing_
 * this_computer_is_plain_and_the_log_keeps_the_detail`: each of these lines is logged with the
 * technical words beside it, and the back end's releases by `log_update_due`.
 */

/** Words a person setting OpenBot up doesn't know, the back end's versions, and CopilotKit alone. */
const TECHNICAL = [
  /Podman/i,
  /\bWSL\b/,
  /Windows Subsystem for Linux/i,
  /engine machine/i,
  /\bengine\b/i,
  /\bk3[sd]\b/i,
  /\bHelm\b/,
  /\bkubectl\b/i,
  /\bback ?end\b/i,
  /Intelligence/,
  /\bCLI\b/,
  /\bCompose\b/,
  /0\.16\.0/,
  // The company alone. It is named only as OpenBot by CopilotKit, which the Account step's header
  // reads as "OpenBot™by CopilotKit" here: two spans, set apart by the stylesheet, the first with
  // its trademark sign.
  /(?<!OpenBot™?\s*by\s+)CopilotKit/,
];

/** The native side's lines while it prepares this computer (`engine.rs`, `install.rs`). */
const NATIVE = {
  checking: "Checking the software OpenBot needs.",
  looking: "Looking for the software OpenBot runs on.",
  downloading: DOWNLOADING_SOFTWARE,
  declined: PODMAN_DECLINED,
  beforePrompt: PODMAN_BEFORE_PROMPT,
  prompting: PODMAN_PROMPTING,
  installingWindows: "Installing the software OpenBot runs on.",
  // The row of a finished install keeps Install's own words: never shown, and checked here.
  installed: "Podman 5.6.2 and Compose 2.40.3 installed.",
  preparingMac:
    "Preparing this computer to run OpenBot. This takes a few minutes the first time.",
  preparingWindows:
    "Preparing this computer to run OpenBot. If a window asks to install a Windows feature OpenBot needs, allow it. Windows then asks for your approval and a restart.",
  starting: "Starting the software OpenBot runs on.",
  answering: "Checking that the software OpenBot runs on is ready.",
  ready: "The software OpenBot runs on is ready.",
  version: "Checking which version of OpenBot to download.",
  images: "Checking which local software to download.",
};

type Beat = { beat: string; text: string; behind: string | null };

/** The background install's row as a person reads it, less its ticking time: status | line. */
function behindNow(view: ReturnType<typeof render>): string | null {
  const row = view.queryByRole("listitem", {
    name: "Preparing OpenBot",
  });
  if (!row) return null;
  const status = row
    .querySelector(".step-status")
    ?.textContent?.replace(/ · [\dms ]+ elapsed$/, "");
  return `${status} | ${row.querySelector(".detail")?.textContent ?? ""}`;
}

function technicalOn(beats: Beat[]) {
  return beats.flatMap(({ beat, text }) =>
    TECHNICAL.filter((word) => word.test(text)).map(
      (word) => `${beat}: ${text.match(word)?.[0]}`,
    ),
  );
}

/** What each part of a first run said, from the first screen to OpenBot opening. */
async function walkFirstRun(platform: "macOS" | "Windows"): Promise<Beat[]> {
  pinClock();
  setupRootConfiguration(`/tmp/plain-walk-${platform}`, async () =>
    emptyConfiguration(),
  );
  const preparation = deferred<void>();
  const browser = deferred<{ signedIn: boolean }>();
  const setUp = deferred<unknown>();
  let engineAnswers = false;
  withLocalCli({
    prepare_installation: () => preparation.promise,
    sign_in_to_copilotkit: () => browser.promise,
    copilotkit_sign_in_page: () => ({
      url: "https://dashboard.copilotkit.ai/cli-auth/device?user_code=WXYZ-2345",
      userCode: "WXYZ-2345",
    }),
    local_eval_terms: () =>
      engineAnswers
        ? { ...ACCEPTED_TERMS, accepted: false }
        : { status: "engine-not-ready" },
    allow_podman_install: () => true,
    set_up_local_eval: () => setUp.promise,
    local_eval_download: () => ({ done: 400_000_000, total: 1_600_000_000 }),
    connect_local_eval: localConnection,
    run_local_eval: localStatus("ready", "valid"),
  });
  const beats: Beat[] = [];
  const view = await renderApp();
  const seen = (beat: string) =>
    beats.push({
      beat,
      text: view.container.textContent ?? "",
      behind: behindNow(view),
    });
  const running = (step: string, detail: string, more = {}) =>
    emitProgress({ step, ok: true, running: true, detail, ...more });
  const done = (step: string, detail: string) =>
    emitProgress({ step, ok: true, running: false, detail });
  seen("welcome");

  await installLocal(view);
  await view.findByText("Finish signing in to OpenBot in your browser…");
  seen("signing in");
  await running("install-engine", NATIVE.looking);
  seen("signing in, looking");
  await running("install-engine", NATIVE.downloading);
  seen("signing in, downloading");
  if (platform === "macOS") {
    // Said before macOS asks for the password, with Continue, which lets the prompt come.
    await running("install-engine", NATIVE.beforePrompt, {
      asks: true,
      beforePrompt: true,
    });
    seen("signing in, before the password prompt");
    await act(async () => browser.resolve({ signedIn: true }));
    await view.findByRole("heading", { name: "Setting up this computer" });
    seen("signed in, before the password prompt");
    await userEvent.click(view.getByRole("button", { name: "Continue" }));
    await running("install-engine", NATIVE.prompting, { elsewhere: true });
    seen("password prompt");
    // Closed without a password: said, with Try again, and asked again.
    await running("install-engine", NATIVE.declined, { asks: true });
    seen("password prompt closed");
    await running("install-engine", NATIVE.prompting, { elsewhere: true });
  } else {
    await running("install-engine", NATIVE.installingWindows);
    seen("signing in, installing");
    await act(async () => browser.resolve({ signedIn: true }));
  }
  await done("install-engine", NATIVE.installed);
  await running(
    "create-machine",
    platform === "macOS" ? NATIVE.preparingMac : NATIVE.preparingWindows,
    { elsewhere: platform === "Windows" },
  );
  seen("preparing this computer");
  await done("create-machine", "openbot created.");
  await running("start-machine", NATIVE.starting);
  seen("starting the software");
  await done("start-machine", "openbot started.");
  await running("health-gate", NATIVE.answering);
  seen("checking the software");
  await done("health-gate", "The engine answers.");
  await done("engine", NATIVE.ready);
  engineAnswers = true;
  await running("deployment", NATIVE.version);
  seen("checking the version");
  await done("deployment", "v0.3.4 in /tmp/plain-walk");
  await running("images", NATIVE.images);
  seen("checking what to download");
  const downloading: ProgressEvent = {
    step: "images",
    ok: true,
    running: true,
    detail: "Downloading local software.",
    downloadBytes: 1_200_000_000,
    downloads: {
      done: 1,
      total: 5,
      bytes: 1_200_000_000,
      size: 3_400_000_000,
      bytesPerSecond: 9_000_000,
    },
  };
  await emitProgress(downloading);
  await steadied(downloading);
  seen("downloading");

  // The agreement, once the software it is checked on answers.
  await view.findByRole("button", { name: "Accept" }, { timeout: 5000 });
  seen("agreement");
  await userEvent.click(view.getByRole("button", { name: "Accept" }));
  await view.findByRole("heading", { name: "Installing OpenBot" });
  const installing: ProgressEvent = {
    step: "images",
    ok: true,
    running: true,
    detail: "Downloading local software.",
    downloadBytes: 3_000_000_000,
    downloads: {
      done: 4,
      total: 5,
      bytes: 3_000_000_000,
      size: 3_400_000_000,
      bytesPerSecond: 9_000_000,
    },
  };
  await emitProgress(installing);
  await steadied(installing);
  seen("install");

  await act(async () => preparation.resolve());
  await view.findByRole("heading", { name: "Connect your AI" });
  await waitFor(() => expect(localSequence()).toContain("set_up_local_eval"));
  await waitFor(
    () => expect(view.container.textContent).toContain("of 1.6 GB"),
    { timeout: 3000 },
  );
  seen("AI, downloading the rest");
  await act(async () => setUp.resolve(localStatus("starting", "valid")));
  await waitFor(() => expect(localSequence()).toContain("run_local_eval"));
  await act(async () => new Promise((resolve) => setTimeout(resolve, 50)));
  seen("AI, installed");

  await chooseOpenAi(view);
  await openFromFinishing(view);
  seen("start");
  return beats;
}

for (const platform of ["macOS", "Windows"] as const) {
  test(`a first run on ${platform} says every line in plain words, and what is installing behind every screen`, async () => {
    const beats = await walkFirstRun(platform);

    // No technical word on any screen, at any point.
    expect(technicalOn(beats)).toEqual([]);

    // Behind the account and AI steps: one line, in plain words, saying what is installing and
    // how far along it is. It changes as the install moves on.
    const behind = Object.fromEntries(
      beats.map(({ beat, behind }) => [beat, behind]),
    );
    const mac = platform === "macOS";
    expect(behind).toEqual({
      welcome: null,
      "signing in": `Step 1 of 4 | ${NATIVE.checking}`,
      "signing in, looking": `Step 1 of 4 | ${NATIVE.looking}`,
      "signing in, downloading": `Step 1 of 4 | ${NATIVE.downloading}`,
      ...(mac
        ? {
            "signing in, before the password prompt":
              "Step 1 of 4 · Waiting for you | Waiting for you to choose Continue.",
            "signed in, before the password prompt":
              "Step 1 of 4 · Waiting for you | Waiting for you to choose Continue.",
            "password prompt": `Step 1 of 4 | ${NATIVE.prompting}`,
            "password prompt closed":
              "Step 1 of 4 · Waiting for you | Waiting for your password.",
            "preparing this computer": `Step 1 of 4 | ${NATIVE.preparingMac}`,
          }
        : {
            "signing in, installing": `Step 1 of 4 | ${NATIVE.installingWindows}`,
            "preparing this computer": `Step 1 of 4 | ${NATIVE.preparingWindows}`,
          }),
      "starting the software": `Step 1 of 4 | ${NATIVE.starting}`,
      "checking the software": `Step 1 of 4 | ${NATIVE.answering}`,
      "checking the version": `Step 2 of 4 | ${NATIVE.version}`,
      "checking what to download": `Step 2 of 4 | ${NATIVE.images}`,
      downloading: "Step 2 of 4 | Downloading OpenBot. About 4 minutes left.",
      agreement: "Step 2 of 4 | Downloading OpenBot. About 4 minutes left.",
      // The install is the screen itself here: its own rows say it.
      install: null,
      "AI, downloading the rest":
        "Step 3 of 4 | Downloading the rest of OpenBot.",
      "AI, installed": null,
      start: null,
    });
    // Once everything is installed, the AI step says so, and what comes next.
    const installed = beats.find(({ beat }) => beat === "AI, installed");
    expect(installed?.text).toContain(
      "OpenBot is installedCompleteOpenBot starts as soon as you connect your AI.",
    );
    // The Install step's own rows say how far along, the time so far and the time left. Its row
    // is not named as the heading above it is: on Windows F both said "Installing OpenBot".
    const install = beats.find(({ beat }) => beat === "install");
    expect(install?.text).toMatch(
      /Downloading OpenBotStep 2 of 4 · \d+s elapsedLess than a minute left\./,
    );
    expect(install?.text).not.toContain("Installing OpenBotStep");
  });
}

/**
 * Every day: a start after a restart wakes the software OpenBot runs on, and a start after an app
 * update updates what runs behind OpenBot. "Waiting for the back end" and "Updating the back end to
 * 0.16.0-rc.9" are now "Getting OpenBot ready" and "Updating OpenBot", with how far along.
 */
test("a start that wakes the computer's software and updates OpenBot says it in plain words", async () => {
  const after = pinnedCli.updateDidNotFinish;
  const before = {
    ...after,
    readiness: "ready",
    stack: {
      ...after.stack,
      step: "ready",
      hasFailedStep: false,
      updateInProgress: false,
      unfinishedUpdate: null,
    },
  };
  setupConnectedLocalStack("/tmp/plain-walk-start", before);
  const wake = deferred<unknown>();
  const update = deferred<unknown>();
  let asked = 0;
  let downloading = false;
  withLocalCli({
    wake_engine: () => wake.promise,
    local_eval_download: () =>
      downloading ? { done: 300_000_000, total: 900_000_000 } : null,
    run_local_eval: (args: { action: string }) => {
      if (args.action === "update") return update.promise;
      asked += 1;
      return asked === 1 ? before : after;
    },
  });
  const beats: Beat[] = [];
  const view = await renderApp();
  const seen = (beat: string) => {
    if (beat !== "running on the version it had") {
      expect(
        within(localRegion(view)).queryByRole("listitem", {
          name: "Getting OpenBot ready",
        }),
      ).toBeNull();
      expectCompletedMilestones(view, [
        "Setting up OpenBot",
        "Connecting OpenBot",
      ]);
      expect(view.getAllByRole("progressbar")).toHaveLength(1);
      expect(view.container.querySelectorAll(".step-spinner")).toHaveLength(1);
    }
    beats.push({
      beat,
      text: view.container.textContent ?? "",
      behind: behindNow(view),
    });
    // The page beside the sidebar, whose stages count steps of their own.
    pages[beat] =
      view.container.querySelector("main > .sheet")?.textContent ?? "";
  };
  const pages: Record<string, string> = {};
  await view.findByRole("heading", { name: "Starting OpenBot" });
  await emitProgress({
    step: "start-machine",
    ok: true,
    running: true,
    detail: NATIVE.starting,
  });
  seen("waking the software");
  await emitProgress({
    step: "start-machine",
    ok: true,
    running: false,
    detail: "openbot started.",
  });
  await act(async () => wake.resolve(null));
  await waitFor(() => expect(localActions()).toContain("update"));
  seen("updating");
  downloading = true;
  await waitFor(
    () => expect(view.container.textContent).toContain("of 900.0 MB"),
    { timeout: 3000 },
  );
  seen("downloading the update");
  await act(async () => update.resolve(updateFailed));
  await view.findByRole("heading", { name: "OpenBot is running" });
  seen("running on the version it had");

  // No technical word, and no version of what runs behind OpenBot, at any point.
  expect(technicalOn(beats)).toEqual([]);

  // What each part said instead: the row that waits says how far along, and what it is doing.
  const said = Object.fromEntries(beats.map(({ beat, text }) => [beat, text]));
  // One journey over the whole Start: what is happening now, the time left, then the rows.
  expect(said["waking the software"]).toContain(
    "Starting the software OpenBot runs onAbout a minute left · 0s so far",
  );
  // The journey owns the current operation, without a duplicate row or step count in the page.
  expect(said["waking the software"]).not.toContain("In progress");
  for (const beat of [
    "waking the software",
    "updating",
    "downloading the update",
  ])
    expect(pages[beat]).not.toMatch(/Step \d of \d/);
  expect(said.updating).toContain(
    "Getting the update readyAbout 2 minutes left",
  );
  expect(said.updating).toContain(
    "Updating OpenBot. Your Bots and data stay as they are.",
  );
  // The download is the journey's: its measure is beside the time left, said only once.
  // The update's data reassurance stays visible below it.
  expect(said["downloading the update"]).toMatch(
    /Downloading the update · 300\.0 MB of 900\.0 MB(About \d+ minutes|About a minute|Less than a minute) left · \d+s so far/,
  );
  expect(said["downloading the update"].match(/MB of/g)).toHaveLength(1);
  expect(said["downloading the update"]).toContain(
    "Updating OpenBot. Your Bots and data stay as they are.",
  );
  expect(said["running on the version it had"]).toContain(KEPT_RELEASE);
});

/*
 * When setup stops: every failure screen says what happened and what to do, in plain words. The
 * engine's output and the CLI's words are behind "Technical details" and in the logs a person
 * copies, never the headline. A product is named only where the person acts in it: Docker Desktop,
 * a Podman command they run.
 */

/** A failure's headline as the native side now sends it (`acquire.rs`, `problem.rs`). */
const NATIVE_FAILURE = {
  machine: "OpenBot couldn't prepare this computer to run it. Try again.",
  unreachable:
    "OpenBot can't reach the software it runs on. If you use Docker Desktop, open it and wait for it to start. Then try again.",
  lastQuit:
    "When OpenBot last quit, some of its services didn't stop. They may still be running. Stopping OpenBot again asks them to stop.",
};

/** What a person reads on a failure screen: not the technical details or the logs' own controls. */
function readable(view: ReturnType<typeof render>): string {
  const copy = view.container.cloneNode(true) as HTMLElement;
  for (const hidden of copy.querySelectorAll(".detail-of, .troubleshooting"))
    hidden.remove();
  return copy.textContent ?? "";
}

/** Where the person acts in Podman: switching to it, or a command they run in it. */
const ACTS_IN_PODMAN =
  /Docker Desktop or Podman|To use Podman instead|start Podman|Stop your Podman machine|run podman machine set(?: --[a-z-]+(?: \d+)?)+|your Podman machine/g;

const FAILURE_TECHNICAL = [
  ...TECHNICAL,
  /\bcontainers?\b/i,
  /\brootful\b/i,
  /\bcluster\b/i,
];

function failureTechnical(beats: Beat[]) {
  return beats.flatMap(({ beat, text }) => {
    const left = text.replace(ACTS_IN_PODMAN, "");
    return FAILURE_TECHNICAL.filter((word) => word.test(left)).map(
      (word) => `${beat}: ${left.match(word)?.[0]}`,
    );
  });
}

/** The AI step with setup stopped behind it, on `answer` from the CLI's setup. */
async function stoppedBehindAi(answer: () => unknown): Promise<string> {
  setupRootConfiguration("/tmp/plain-failure", async () =>
    emptyConfiguration(),
  );
  withLocalCli({ set_up_local_eval: answer });
  const view = await renderApp();
  await installLocal(view);
  await view.findByRole("heading", { name: "Connect your AI" });
  await view.findByRole("alert", undefined, { timeout: 3000 });
  const text = readable(view);
  cleanup();
  invokeCalls = [];
  return text;
}

test("every failure screen says what happened and what to do, in plain words", async () => {
  const beats: Beat[] = [];
  const seen = (beat: string, text: string) =>
    beats.push({ beat, text, behind: null });
  const blocked =
    (reason: string, more: Record<string, unknown> = {}) =>
    () => ({
      ...localStatus("unknown", "unknown"),
      outcome: "blocked",
      stack: null,
      reason,
      ...more,
    });

  // Setup stopping behind the AI step, for what stops it most.
  for (const reason of [
    "docker-unavailable",
    "port-unavailable",
    "local-command-failed",
    "local-command-busy",
    "unsupported-engine",
    "confirmation-required",
  ])
    seen(`AI step, ${reason}`, await stoppedBehindAi(blocked(reason)));
  seen(
    "AI step, out of disk on Windows",
    await stoppedBehindAi(
      blocked("resources-short", {
        shortfall: {
          podman: true,
          cpu: false,
          memory: false,
          disk: true,
          diskGb: "30",
          wsl: true,
          drive: "C:",
        },
      }),
    ),
  );
  seen(
    "AI step, short of memory in Podman",
    await stoppedBehindAi(
      blocked("resources-short", {
        shortfall: { podman: true, cpu: false, memory: true, disk: false },
      }),
    ),
  );
  for (const category of ["timeout", "unexpected-exit", "unverified", "spawn"])
    seen(
      `AI step, ${category}`,
      await stoppedBehindAi(() => {
        throw category;
      }),
    );

  // The account step, refused the software this computer runs things on.
  {
    setupRootConfiguration("/tmp/plain-refused", async () =>
      emptyConfiguration(),
    );
    withLocalCli({
      local_eval_terms: () => ({
        status: "blocked",
        reason: "unsupported-engine",
        switchEngine: true,
        said: "Docker Desktop or rootful Podman is required on macOS. This machine runs OrbStack.",
      }),
    });
    const view = await renderApp();
    await installLocal(view);
    // OrbStack's Docker answers and is new enough: Install has settled the engine, so a refusal
    // of it is the person's to act on (until then the step waits for Install).
    await emitProgress({
      step: "engine",
      ok: true,
      running: false,
      detail: "Docker is answering.",
    });
    await view.findByRole(
      "heading",
      { name: "Switch to Docker Desktop or Podman" },
      { timeout: 6000 },
    );
    seen("account, refused", readable(view));
    cleanup();
    invokeCalls = [];
  }

  // Install failing while it prepares this computer, with the engine's own words behind it.
  {
    const { view, preparation } = await beginPendingInstallation();
    await act(async () =>
      preparation.reject({
        said: NATIVE_FAILURE.machine,
        detail: "Error: podman machine init openbot: exit status 125",
      }),
    );
    await view.findByRole("button", { name: "Retry installation" });
    seen("install, failed", readable(view));
    expect(view.container.textContent).toContain("exit status 125");
    cleanup();
    invokeCalls = [];
  }

  // Start failing, and the notice a start shows after a quit that left something running.
  {
    setupConnectedLocalStack(
      "/tmp/plain-start-failed",
      localStatus("ready", "valid"),
    );
    const previous = invokeHandler;
    invokeHandler = async (command, args) => {
      if (command === "start_stack")
        throw {
          said: NATIVE_FAILURE.unreachable,
          detail: "dial unix /var/run/docker.sock: connect: connection refused",
        };
      if (command === "last_local_eval_stop_failure")
        return {
          said: NATIVE_FAILURE.lastQuit,
          detail: "the backend stack did not stop when OpenBot last quit",
        };
      return previous(command, args);
    };
    const view = await renderApp();
    await waitFor(() =>
      expect(view.container.textContent).toContain(
        "can't reach the software it runs on",
      ),
    );
    seen("start, failed", readable(view));
  }

  expect(failureTechnical(beats)).toEqual([]);
  // Each says what to do: retry, a setting, a command, or who to ask.
  for (const { beat, text } of beats)
    expect({
      beat,
      next: /Retry|Try again|try again|Repair|Start OpenBot|Free up|Quit|Open Docker Desktop|Stop your Podman machine|Wait|update|copy the logs|Copy the logs/.test(
        text,
      ),
    }).toEqual({ beat, next: true });
});

test("a finished install brings the window to the front for the next step", async () => {
  const { view, preparation } = await beginPendingInstallation();
  // Nothing is the person's while it installs: the window stays where they left it.
  expect(broughtToFront()).toHaveLength(0);
  await act(async () => preparation.resolve());
  await view.findByRole("heading", { name: "Connect your AI" });
  expect(broughtToFront()).toHaveLength(1);
});

test("a failed install brings the window to the front with its failure", async () => {
  const { view, preparation } = await beginPendingInstallation();
  expect(broughtToFront()).toHaveLength(0);
  await act(async () =>
    preparation.reject({ said: "The download was interrupted." }),
  );
  await view.findByRole("button", { name: "Retry installation" });
  expect(broughtToFront()).toHaveLength(1);
});

const APPS_UNAVAILABLE = {
  said: "OpenBot couldn't set up your connectors. Check your connection, then choose Set up connectors. If it keeps happening, ask an admin.",
};

test("apps that could not be connected at sign-in say so, and Set up connectors tries again", async () => {
  setupRootConfiguration("/tmp/local-eval-apps-retry", async () =>
    emptyConfiguration(),
  );
  let attempts = 0;
  withLocalCli({
    connect_copilotkit_apps: () => {
      attempts += 1;
      if (attempts === 1) throw APPS_UNAVAILABLE;
      return null;
    },
    set_up_local_eval: localStatus("starting", "valid"),
    connect_local_eval: localConnection,
    run_local_eval: localStatus("ready", "valid"),
  });
  const view = await renderApp();
  await installLocal(view);
  await view.findByText(APPS_UNAVAILABLE.said);
  expect(stepLabel(view)).toBe("Account");
  expect(
    view.getByRole("heading", { name: "Set up your connectors" }),
  ).toBeTruthy();
  expect(
    view.getByText(
      "You can continue without them. OpenBot tries again each time it starts.",
    ),
  ).toBeTruthy();
  // Intelligence waits for the account step, and nothing of the key reaches the window.
  expect(localSequence()).toEqual([]);
  await userEvent.click(
    view.getByRole("button", { name: "Set up connectors" }),
  );
  await view.findByRole("heading", { name: "Connect your AI" });
  expect(attempts).toBe(2);
  await waitFor(() => expect(localSequence()).toContain("set_up_local_eval"));
  expectPlain(view);
});

test("Continue goes on without apps when they could not be connected", async () => {
  setupRootConfiguration("/tmp/local-eval-apps-skip", async () =>
    emptyConfiguration(),
  );
  withLocalCli({
    connect_copilotkit_apps: () => {
      throw APPS_UNAVAILABLE;
    },
    set_up_local_eval: localStatus("starting", "valid"),
    connect_local_eval: localConnection,
    run_local_eval: localStatus("ready", "valid"),
  });
  const view = await renderApp();
  await installLocal(view);
  await view.findByText(APPS_UNAVAILABLE.said);
  await userEvent.click(view.getByRole("button", { name: "Continue" }));
  await view.findByRole("heading", { name: "Connect your AI" });
  await waitFor(() => expect(localSequence()).toContain("set_up_local_eval"));
  expect(
    invokeCalls.find((call) => call.command === "set_up_local_eval")?.args,
  ).toMatchObject({ acceptedEulaVersion: null });
});

test("a first run already signed in with the agreement accepted passes the account step by itself", async () => {
  setupRootConfiguration("/tmp/local-eval-account-done", async () =>
    emptyConfiguration(),
  );
  withLocalCli({
    set_up_local_eval: localStatus("starting", "valid"),
    connect_local_eval: localConnection,
    run_local_eval: localStatus("ready", "valid"),
  });
  const view = await renderApp();
  await installLocal(view);
  await view.findByRole("heading", { name: "Connect your AI" });
  // The CLI's sign-in answered at once from the sign-in it had: asked once, and nothing clicked.
  expect(
    invokeCalls.filter((call) => call.command === "sign_in_to_copilotkit"),
  ).toHaveLength(1);
  await waitFor(() => expect(localSequence()).toContain("set_up_local_eval"));
  expect(
    invokeCalls.find((call) => call.command === "set_up_local_eval")?.args,
  ).toMatchObject({ acceptedEulaVersion: null });
});

test("the local sequence starts when installation completes and survives the provider screen", async () => {
  setupRootConfiguration("/tmp/local-eval-overlap", async () =>
    emptyConfiguration(),
  );
  const preparation = deferred<void>();
  const setUp = deferred<unknown>();
  withLocalCli({
    prepare_installation: () => preparation.promise,
    set_up_local_eval: () => setUp.promise,
    connect_local_eval: () => new Promise(() => {}),
  });
  const view = await renderApp();
  await installLocal(view);
  await new Promise((resolve) => setTimeout(resolve, 20));
  expect(localCliCalls()).toEqual([]);
  await act(async () => preparation.resolve());
  await view.findByRole("heading", { name: "Connect your AI" });
  expect(stepLabel(view)).toBe("AI");
  await waitFor(() => expect(localSequence()).toEqual(["set_up_local_eval"]));
  expect(
    invokeCalls.find((call) => call.command === "set_up_local_eval")?.args,
  ).toMatchObject({ root: "/tmp/local-eval-overlap" });
  // Working behind this screen is said on one row, how far along included. Its own rows wait for
  // their step.
  expectBehind(
    view,
    3,
    "Setting up OpenBot on this computer. This takes a few minutes the first time.",
  );
  expect(
    view.queryByRole("listitem", { name: "Setting up OpenBot" }),
  ).toBeNull();
  expect(view.queryByRole("alert", { name: "Setup" })).toBeNull();
  // A local first run has nothing behind this screen to go back to.
  expect(view.queryByRole("button", { name: "Back" })).toBeNull();
  await userEvent.click(await view.findByRole("radio", { name: /OpenAI/ }));
  await act(async () => setUp.resolve(localStatus("starting", "valid")));
  await waitFor(() =>
    expect(localSequence()).toEqual([
      "set_up_local_eval",
      "connect_local_eval",
    ]),
  );
  expect(view.queryByText(/Connecting OpenBot/)).toBeNull();
  expectBehind(
    view,
    3,
    "Setting up OpenBot on this computer. This takes a few minutes the first time.",
  );
  expect(invokeCalls.some((call) => call.command === "cancel_local_eval")).toBe(
    false,
  );
  expectPlain(view);
});

test("Continue during setup shows Finishing setup, which starts OpenBot and opens it on Open OpenBot", async () => {
  setupRootConfiguration("/tmp/local-eval-auto", async () =>
    emptyConfiguration(),
  );
  const setUp = deferred<unknown>();
  withLocalCli({
    set_up_local_eval: () => setUp.promise,
    connect_local_eval: localConnection,
    run_local_eval: localStatus("ready", "valid"),
  });
  const view = await renderApp();
  await installLocal(view);
  await chooseOpenAi(view);
  await view.findByRole("heading", { name: "Finishing setup" });
  expect(stepLabel(view)).toBe("Start");
  // The journey owns the current setup operation; no work has finished yet.
  expect(
    view.queryByRole("listitem", { name: "Setting up OpenBot" }),
  ).toBeNull();
  expectCompletedMilestones(view, []);
  expectJourney(view, "Checking this computer");
  expect(view.getAllByRole("progressbar")).toHaveLength(1);
  const journey = view.getByRole("region", { name: "How far along" });
  expect(
    [...view.container.querySelectorAll(".step-spinner")].map((spinner) =>
      journey.contains(spinner),
    ),
  ).toEqual([true]);
  // Its sections are in the sidebar beside the page, not in it.
  const sections = view.getByRole("list", { name: "Setup" });
  expect(sections.closest("aside.rail")).not.toBeNull();
  expect(sections.closest(".sheet")).toBeNull();
  expectPlain(view);
  await act(async () => setUp.resolve(localStatus("starting", "valid")));
  await openFromFinishing(view);
  expect(localSequence()).toEqual([
    "set_up_local_eval",
    "connect_local_eval",
    "run_local_eval",
    "start_stack",
    "show_openbot",
  ]);
  expect(
    invokeCalls.find((call) => call.command === "run_local_eval")?.args,
  ).toMatchObject({ action: "status", stack: "local-abc123" });
  // The local stack's own addresses, and no key from the window: Start takes the vaulted one.
  expect(getStartStackPayload()).toMatchObject({
    root: "/tmp/local-eval-auto",
    ...LOCAL_ADDRESSES,
  });
  expect(getStartStackPayload()).not.toHaveProperty("apiKey");
  expect(getStartStackPayload()).not.toHaveProperty("organizationAuthUrl");
  expectPlain(view);
  expect(
    invokeCalls.filter((call) => call.command === "start_stack"),
  ).toHaveLength(1);
});

/*
 * The usage-data choice is the last thing setup asks, as a small checkbox, and it is Settings' own
 * setting: the same `usage_data` and `set_usage_data` that Settings > General > Privacy > Share
 * usage data asks. Checked by default, as sharing always was; unchecked turns usage data off there
 * too.
 */
test("Finishing setup has a usage-data checkbox, checked by default, that turns Settings' usage data off", async () => {
  setupRootConfiguration("/tmp/local-eval-usage-checkbox", async () =>
    emptyConfiguration(),
  );
  // The desktop's setting, as `usage_data.rs` keeps it: shared until it is turned off.
  let shared = true;
  const setUp = deferred<unknown>();
  withLocalCli({
    set_up_local_eval: () => setUp.promise,
    connect_local_eval: () => new Promise(() => {}),
    "plugin:openbot-desktop|usage_data": () => ({
      shared,
      offByEnvironment: false,
    }),
    "plugin:openbot-desktop|set_usage_data": (args: { share: boolean }) => {
      shared = args.share;
      return { shared, offByEnvironment: false };
    },
  });
  const view = await renderApp();
  // Not before the last screen.
  expect(view.queryByRole("checkbox")).toBeNull();
  await installLocal(view);
  await chooseOpenAi(view);
  await view.findByRole("heading", { name: "Finishing setup" });
  const box = (await view.findByRole("checkbox", {
    name: /^Help make OpenBot better by sharing diagnostics/,
  })) as HTMLInputElement;
  const sheet = view.container.querySelector<HTMLElement>(
    ".sheet.setup-layout.finishing-layout",
  );
  expect(sheet).not.toBeNull();
  expect(sheet?.classList.contains("returning-layout")).toBe(false);
  const header = sheet?.querySelector<HTMLElement>(
    ":scope > .setup-header-block",
  );
  const body = sheet?.querySelector<HTMLElement>(":scope > .setup-body");
  const content = body?.querySelector<HTMLElement>(":scope > .setup-content");
  const footer = sheet?.querySelector<HTMLElement>(":scope > .setup-footer");
  expect(
    header?.contains(view.getByRole("heading", { name: "Finishing setup" })),
  ).toBe(true);
  expect(
    content?.contains(view.getByRole("region", { name: "How far along" })),
  ).toBe(true);
  expect(footer?.contains(box)).toBe(true);
  expect(body?.contains(box)).toBe(false);
  expect([...sheet!.children]).toEqual([header!, body!, footer!]);
  expect(box.checked).toBe(true);
  expect(box.labels?.[0]?.textContent).toBe(
    "Help make OpenBot better by sharing diagnostics like errors, hangs, updates and available memory, never any content. OpenBot is built to respect your privacy.",
  );
  expect(
    view.getByRole("link", { name: "What OpenBot sends" }).getAttribute("href"),
  ).toBe(
    "https://github.com/CopilotKit/OpenBot/blob/main/desktop/TELEMETRY.md",
  );
  // Never called anonymous: once signed in, it is joined to the account.
  expect(view.container.textContent).not.toMatch(/anonymi[sz]ed|anonymous/i);

  await userEvent.click(box);
  await waitFor(() => expect(box.checked).toBe(false));
  expect(shared).toBe(false);
  const reads = invokeCalls.filter(
    (call) => call.command === "plugin:openbot-desktop|usage_data",
  ).length;
  // Completing setup adds a milestone without replacing the choice or rereading its setting.
  await act(async () => setUp.resolve(localStatus("starting", "valid")));
  await waitFor(() => expectCompletedMilestones(view, ["Setting up OpenBot"]));
  expect(view.getByRole("checkbox") as HTMLInputElement).toBe(box);
  expect(box.checked).toBe(false);
  expect(
    invokeCalls.filter(
      (call) => call.command === "plugin:openbot-desktop|usage_data",
    ),
  ).toHaveLength(reads);
  expect(footer?.contains(box)).toBe(true);
  expect(
    invokeCalls.filter(
      (call) => call.command === "plugin:openbot-desktop|set_usage_data",
    ),
  ).toEqual([
    {
      command: "plugin:openbot-desktop|set_usage_data",
      args: { share: false },
    },
  ]);
});

/*
 * Seen on a clean Mac's first install: Finishing setup, which holds the usage-data checkbox, was on
 * screen for about 10 seconds before OpenBot opened by itself, too short to read the choice or
 * untick it. It stays now, saying OpenBot is ready, until the person presses Open OpenBot, and the
 * choice in effect is the one the box shows then.
 */
test("Finishing setup stays once OpenBot is up, and opens it only on Open OpenBot, with the usage-data choice unticked first kept off", async () => {
  setupRootConfiguration("/tmp/local-eval-open-when-ready", async () =>
    emptyConfiguration(),
  );
  let shared = true;
  const setUp = deferred<unknown>();
  withLocalCli({
    set_up_local_eval: () => setUp.promise,
    connect_local_eval: localConnection,
    run_local_eval: localStatus("ready", "valid"),
    "plugin:openbot-desktop|usage_data": () => ({
      shared,
      offByEnvironment: false,
    }),
    "plugin:openbot-desktop|set_usage_data": (args: { share: boolean }) => {
      shared = args.share;
      return { shared, offByEnvironment: false };
    },
  });
  const view = await renderApp();
  await installLocal(view);
  await chooseOpenAi(view);
  await view.findByRole("heading", { name: "Finishing setup" });
  // While the work runs it says it is setting up, and no longer that OpenBot starts by itself.
  expect(view.container.querySelector(".lede")?.textContent).toBe(
    "OpenBot is setting up on this computer. This can take a few minutes.",
  );
  expect(view.queryByRole("button", { name: "Open OpenBot" })).toBeNull();
  await act(async () => setUp.resolve(localStatus("starting", "valid")));
  await view.findByRole("button", { name: "Open OpenBot" });
  await waitFor(() =>
    expect(localSequence()).toEqual([
      "set_up_local_eval",
      "connect_local_eval",
      "run_local_eval",
      "start_stack",
    ]),
  );
  // Given time, it still waits: the screen, its choice and its steps, all done.
  await act(async () => new Promise((resolve) => setTimeout(resolve, 300)));
  expect(invokeCalls.some((call) => call.command === "show_openbot")).toBe(
    false,
  );
  expect(view.getByRole("heading", { name: "Finishing setup" })).toBeTruthy();
  expect(
    view.queryByRole("heading", { name: "OpenBot is running" }),
  ).toBeNull();
  expect(view.container.querySelector(".lede")?.textContent).toBe(
    "OpenBot is ready on this computer.",
  );
  expect(view.queryByRole("progressbar")).toBeNull();
  expect(view.container.querySelector(".step-spinner")).toBeNull();
  expect(view.queryByText(/You can't cancel this last step/)).toBeNull();
  expect(buttons(view)).toEqual(["Open OpenBot"]);
  const box = view.getByRole("checkbox", {
    name: /^Help make OpenBot better by sharing diagnostics/,
  }) as HTMLInputElement;
  const footer = view.container.querySelector<HTMLElement>(
    ".finishing-layout > .setup-footer",
  );
  // The choice comes first, then the button: read before OpenBot opens.
  const open = view.getByRole("button", { name: "Open OpenBot" });
  expect(footer?.contains(box)).toBe(true);
  expect(footer?.contains(open)).toBe(true);
  expect(
    box.compareDocumentPosition(open) & Node.DOCUMENT_POSITION_FOLLOWING,
  ).toBeTruthy();
  expect(box.checked).toBe(true);
  expectPlain(view);

  // Unticked on this screen, then Open OpenBot: off is what is kept.
  await userEvent.click(box);
  await waitFor(() => expect(box.checked).toBe(false));
  await userEvent.click(open);
  await expectHandover();
  expect(shared).toBe(false);
  const commands = invokeCalls.map((call) => call.command);
  expect(
    commands.lastIndexOf("plugin:openbot-desktop|set_usage_data"),
  ).toBeLessThan(commands.indexOf("show_openbot"));
  expect(
    invokeCalls.filter(
      (call) => call.command === "plugin:openbot-desktop|set_usage_data",
    ),
  ).toEqual([
    {
      command: "plugin:openbot-desktop|set_usage_data",
      args: { share: false },
    },
  ]);
  expect(
    invokeCalls.filter((call) => call.command === "start_stack"),
  ).toHaveLength(1);
});

function intelligenceCalls() {
  return invokeCalls.filter((call) =>
    ["offer_local_intelligence", "open_local_intelligence"].includes(
      call.command,
    ),
  );
}

test("a first local run offers the backend dashboard to the app page and opens OpenBot", async () => {
  setupRootConfiguration("/tmp/local-eval-view", async () =>
    emptyConfiguration(),
  );
  withLocalCli({
    set_up_local_eval: localStatus("starting", "valid"),
    connect_local_eval: localConnection,
    run_local_eval: localStatus("ready", "valid"),
    offer_local_intelligence: null,
  });
  const view = await renderApp();
  await installLocal(view);
  await chooseOpenAi(view);
  await openFromFinishing(view);
  // The app page may offer the dashboard once local mode has a recorded stack.
  expect(intelligenceCalls()).toEqual([
    {
      command: "offer_local_intelligence",
      args: { root: "/tmp/local-eval-view", offered: true },
    },
  ]);
});

test("Continue after Intelligence is already ready starts OpenBot with the AI just chosen", async () => {
  setupRootConfiguration("/tmp/local-eval-ready-first", async () =>
    emptyConfiguration(),
  );
  withLocalCli({
    set_up_local_eval: localStatus("starting", "valid"),
    connect_local_eval: localConnection,
    run_local_eval: localStatus("ready", "valid"),
  });
  const view = await renderApp();
  await installLocal(view);
  await view.findByRole("heading", { name: "Connect your AI" });
  // Intelligence finishes while the person is still choosing.
  await waitFor(() =>
    expect(localSequence()).toEqual([
      "set_up_local_eval",
      "connect_local_eval",
      "run_local_eval",
    ]),
  );
  await act(async () => new Promise((resolve) => setTimeout(resolve, 100)));
  await chooseOpenAi(view);
  await openFromFinishing(view);
  expect(getStartStackPayload()).toMatchObject({
    model: { provider: "openai", login: "api-key", apiKey: "model-test-key" },
  });
});

test("a Claude plan signed in on the provider screen reaches Start with its token", async () => {
  setupRootConfiguration("/tmp/local-eval-plan", async () =>
    emptyConfiguration(),
  );
  // The browser comes back to Desktop when the person approves: held until the test says so.
  let approve: (token: string) => void = () => {};
  const approved = new Promise<string>((resolve) => {
    approve = resolve;
  });
  withLocalCli({
    providers: [
      {
        id: "anthropic",
        name: "Anthropic",
        summary: "Sign in with a Claude plan.",
        logins: ["plan", "api-key"],
        mark: null,
        caution: null,
      },
    ],
    begin_claude_sign_in: "https://claude.example/authorize",
    finish_claude_sign_in: () => approved,
    set_up_local_eval: localStatus("starting", "valid"),
    connect_local_eval: localConnection,
    run_local_eval: localStatus("ready", "valid"),
  });
  const view = await renderApp();
  await installLocal(view);
  await userEvent.click(await view.findByRole("radio", { name: /Anthropic/ }));
  await userEvent.click(
    await view.findByRole("button", { name: "Sign in with Anthropic" }),
  );
  await view.findByText("Open the sign-in page");
  // Nothing to paste: Claude's sign-in finishes on its own.
  expect(view.queryByLabelText("Code from your browser")).toBeNull();
  // Intelligence is ready and waiting before the sign-in finishes, as on a real machine. The
  // finished sign-in then moves on by itself, from an effect rather than a click, and Start must
  // still get the model it chose (it once got null: Start ran before the choice had rendered).
  await waitFor(() => expect(localSequence()).toContain("run_local_eval"));
  await act(async () => new Promise((resolve) => setTimeout(resolve, 100)));
  await act(async () => approve("synthetic-plan-token"));
  // A tick for a second, then on by itself. (The install's row under it has a tick of its own.)
  await waitFor(() =>
    expect(
      view
        .getAllByText(/✓/)
        .map((tick) => tick.closest("p")?.textContent ?? ""),
    ).toContainEqual(expect.stringContaining("Signed in to Anthropic.")),
  );
  await openFromFinishing(view, 4000);
  expect(getStartStackPayload()).toMatchObject({
    model: {
      provider: "anthropic",
      login: "plan",
      token: "synthetic-plan-token",
    },
  });
});

test("a development double mount runs each local step and opens OpenBot once", async () => {
  setupRootConfiguration("/tmp/local-eval-strict", async () =>
    emptyConfiguration(),
  );
  withLocalCli({
    set_up_local_eval: localStatus("starting", "valid"),
    connect_local_eval: localConnection,
    run_local_eval: localStatus("ready", "valid"),
  });
  const view = await renderApp(true);
  await installLocal(view);
  await chooseOpenAi(view);
  await openFromFinishing(view);
  expect(localSequence()).toEqual([
    "set_up_local_eval",
    "connect_local_eval",
    "run_local_eval",
    "start_stack",
    "show_openbot",
  ]);
});

test("Continue after Intelligence is ready starts OpenBot with the chosen model", async () => {
  setupRootConfiguration("/tmp/local-eval-ready-first", async () =>
    emptyConfiguration(),
  );
  withLocalCli({
    set_up_local_eval: localStatus("ready", "valid"),
    connect_local_eval: localConnection,
    run_local_eval: localStatus("ready", "valid"),
  });
  const view = await renderApp();
  await installLocal(view);
  await view.findByRole("heading", { name: "Connect your AI" });
  await waitFor(() => expect(localSequence()).toContain("run_local_eval"));
  expect(view.queryByRole("alert", { name: "Setup" })).toBeNull();
  expect(localSequence()).not.toContain("start_stack");
  await chooseOpenAi(view);
  await openFromFinishing(view);
  expect(getStartStackPayload()).toMatchObject({
    model: { provider: "openai" },
  });
});

test("while a CLI step runs only Cancel is offered, and Cancel stops the call and says so", async () => {
  setupRootConfiguration("/tmp/local-eval-cancel", async () =>
    emptyConfiguration(),
  );
  const pending = deferred<unknown>();
  withLocalCli({
    set_up_local_eval: () => pending.promise,
    cancel_local_eval: () => {
      pending.reject("cancelled");
      return null;
    },
  });
  const view = await renderApp();
  await installLocal(view);
  await chooseOpenAi(view);
  await view.findByRole("heading", { name: "Finishing setup" });
  expect(buttons(view)).toEqual(["Cancel"]);
  expect(view.queryByText("Installation options")).toBeNull();
  await userEvent.click(view.getByRole("button", { name: "Cancel" }));
  const setup = invokeCalls.find(
    (call) => call.command === "set_up_local_eval",
  );
  expect(
    invokeCalls.find((call) => call.command === "cancel_local_eval")?.args,
  ).toEqual({
    attempt: (setup?.args as { attempt: string } | undefined)?.attempt,
  });
  const row = view.getByRole("listitem", { name: "Setting up OpenBot" });
  await waitFor(() =>
    expect(row.textContent).toContain(
      "Stopped at your request before it finished.",
    ),
  );
  // Once nothing runs, leaving is offered.
  expect(buttons(view)).toEqual(["Back", "Retry"]);
  await userEvent.click(view.getByRole("button", { name: "Back" }));
  await view.findByRole("heading", { name: "Connect your AI" });
  expect(
    invokeCalls.filter((call) => call.command === "set_up_local_eval"),
  ).toHaveLength(1);
});

test("a blocked setup stops at its row in plain words and Retry resumes there", async () => {
  setupRootConfiguration("/tmp/local-eval-blocked", async () =>
    emptyConfiguration(),
  );
  let setups = 0;
  withLocalCli({
    set_up_local_eval: () =>
      ++setups === 1
        ? {
            ...localStatus("unknown", "unknown"),
            outcome: "blocked",
            stack: null,
            reason: "docker-unavailable",
          }
        : localStatus("starting", "valid"),
    connect_local_eval: localConnection,
    run_local_eval: localStatus("ready", "valid"),
  });
  const view = await renderApp();
  await installLocal(view);
  await view.findByRole("heading", { name: "Connect your AI" });
  // A stop interrupts the screen in front at once, in a card with its reason and Retry.
  const alert = await view.findByRole("alert", { name: "Setup" });
  expect(alert.textContent).toContain("Setup stopped");
  expect(alert.textContent).toContain(
    "OpenBot can't reach the software it runs on. Retry to start it again.",
  );
  await chooseOpenAi(view);
  await view.findByRole("heading", { name: "Finishing setup" });
  // Continue does not retry a blocked step: Retry does.
  expect(setups).toBe(1);
  const row = view.getByRole("listitem", { name: "Setting up OpenBot" });
  expect(row.textContent).toContain(
    "OpenBot can't reach the software it runs on. Retry to start it again.",
  );
  expectPlain(view);
  expect(invokeCalls.some((call) => call.command === "start_stack")).toBe(
    false,
  );
  await userEvent.click(view.getByRole("button", { name: "Retry" }));
  await openFromFinishing(view);
  expect(setups).toBe(2);
});

test("a recorded, connected stack that never launched starts by itself and opens OpenBot on Open OpenBot", async () => {
  setupRootConfiguration("/tmp/local-eval-recorded", async () => ({
    ...savedOpenAiConfiguration(),
    saved: { ...savedOpenAiConfiguration().saved, model: "open-ai-api-key" },
    installation: { harness: { id: "mastra" } },
    localEval: {
      stack: "local-abc123",
      ownership: "created",
      phase: "installed",
      connected: true,
    },
  }));
  withLocalCli({
    run_local_eval: localStatus("ready", "valid"),
  });
  const view = await renderApp();
  // Never launched, so this is a first run: Finishing setup waits for Open OpenBot.
  await openFromFinishing(view);
  expect(localSequence()).toEqual([
    "run_local_eval",
    "start_stack",
    "show_openbot",
  ]);
});

test("relaunch says it is starting while it starts, and never offers a CopilotKit connection", async () => {
  setupConnectedLocalStack(
    "/tmp/local-eval-relaunch-heading",
    localStatus("ready", "valid"),
  );
  const status = deferred<unknown>();
  const previous = invokeHandler;
  invokeHandler = async (command, args) =>
    command === "run_local_eval" ? status.promise : previous(command, args);
  const view = await renderApp();
  await view.findByRole("heading", { name: "Starting OpenBot" });
  expect(
    view.queryByRole("heading", { name: "OpenBot is stopped" }),
  ).toBeNull();
  expect(buttons(view)).toEqual(["Cancel"]);
  expectPlain(view);
  await act(async () => status.resolve(localStatus("ready", "valid")));
  await view.findByRole("heading", { name: "OpenBot is running" });
  await userEvent.click(view.getByRole("button", { name: "Stop OpenBot" }));
  await view.findByRole("heading", { name: "OpenBot is stopped" });
  expect(
    view.queryByRole("button", { name: "Change CopilotKit connection" }),
  ).toBeNull();
  expect(
    view.getByRole("button", { name: "Change AI connection" }),
  ).toBeTruthy();
  expectPlain(view);
});

/*
 * Seen on a Mac at Gate A: the stopped screen's sidebar said "Starting OpenBot" beside a page that
 * said "OpenBot is stopped". The sidebar's title and the page's heading read one state.
 */
test("the sidebar and the page say the same thing, while OpenBot starts and once it is stopped", async () => {
  setupConnectedLocalStack(
    "/tmp/local-eval-sidebar-agrees",
    localStatus("ready", "valid"),
  );
  const status = deferred<unknown>();
  const previous = invokeHandler;
  invokeHandler = async (command, args) =>
    command === "run_local_eval" ? status.promise : previous(command, args);
  const view = await renderApp();
  const sidebar = () =>
    view
      .getByRole("complementary", { name: "OpenBot progress" })
      .querySelector(".rail-title")?.textContent;
  await view.findByRole("heading", { name: "Starting OpenBot" });
  expect(sidebar()).toBe("Starting OpenBot");
  await act(async () => status.resolve(localStatus("ready", "valid")));
  await view.findByRole("heading", { name: "OpenBot is running" });
  await userEvent.click(view.getByRole("button", { name: "Stop OpenBot" }));
  await view.findByRole("heading", { name: "OpenBot is stopped" });
  expect(sidebar()).toBe("OpenBot is stopped");
});

/*
 * The bug, on a signed 0.3.2 on Windows: the stopped window's update check asked an old mechanism
 * release builds do not carry (`check_shell_update`), and said "Signed desktop shell updates are
 * not configured. This build does not include the optional updater feature." Both commands answer
 * here as a release build answered them, so only the one the window asks decides what it says.
 */
test("the stopped window's update check asks the update feed and says this version is up to date", async () => {
  setupConnectedLocalStack(
    "/tmp/check-for-updates",
    localStatus("ready", "valid"),
  );
  const previous = invokeHandler;
  invokeHandler = async (command, args) => {
    if (command === "app_update_offer")
      return {
        version: null,
        current: "0.3.2",
        installing: null,
        updatesItself: true,
      };
    if (command === "check_app_update")
      return { found: "upToDate", current: "0.3.2" };
    if (command === "check_shell_update")
      return {
        configured: false,
        available: false,
        version: null,
        detail:
          "Signed desktop shell updates are not configured. This build does not include the optional updater feature.",
      };
    return previous(command, args);
  };
  const view = await renderApp();
  await view.findByRole("heading", { name: "OpenBot is running" });
  await userEvent.click(view.getByRole("button", { name: "Stop OpenBot" }));
  await view.findByRole("heading", { name: "OpenBot is stopped" });
  await userEvent.click(view.getByRole("button", { name: /^Check/ }));
  await waitFor(() =>
    expect(view.getByText("OpenBot 0.3.2 is up to date.")).toBeTruthy(),
  );
  expect(view.queryByText(/not configured/)).toBeNull();
  expect(view.getByText(/^OpenBot updates itself/)).toBeTruthy();
  expect(
    invokeCalls.filter(
      (call) =>
        call.command.includes("update") && call.command !== "app_update_offer",
    ),
  ).toEqual([{ command: "check_app_update", args: undefined }]);
});

/*
 * The bug, on an internal build on Windows: the stopped window's Updates section opened with
 * "OpenBot updates itself with signed updates from its publisher", and Check for updates then said
 * "This version of OpenBot doesn't update itself" in the same box. A build that never updates
 * itself now says so up front, with no promise and nothing to check.
 */
test("the stopped window on a build that never updates itself says so and promises no updates", async () => {
  setupConnectedLocalStack(
    "/tmp/check-for-updates-internal",
    localStatus("ready", "valid"),
  );
  const previous = invokeHandler;
  invokeHandler = async (command, args) => {
    if (command === "app_update_offer")
      return {
        version: null,
        current: "0.3.2-internal.731.gabc1234",
        installing: null,
        updatesItself: false,
      };
    if (command === "check_app_update")
      return { found: "notOffered", current: "0.3.2-internal.731.gabc1234" };
    return previous(command, args);
  };
  const view = await renderApp();
  await view.findByRole("heading", { name: "OpenBot is running" });
  await userEvent.click(view.getByRole("button", { name: "Stop OpenBot" }));
  await view.findByRole("heading", { name: "OpenBot is stopped" });
  await view.findByText(
    "This version of OpenBot doesn't update itself. Install a released version of OpenBot to get updates.",
  );
  expect(view.queryByText(/updates itself with|signed updates/)).toBeNull();
  expect(view.queryByRole("button", { name: /^Check/ })).toBeNull();
  expect(
    invokeCalls.filter((call) => call.command === "check_app_update"),
  ).toEqual([]);
});

test("Quit shows Shutting down with each part's row as it starts and ends", async () => {
  setupConnectedLocalStack(
    "/tmp/local-eval-quit-screen",
    localStatus("ready", "valid"),
  );
  const view = await renderApp();
  await view.findByRole("heading", { name: "OpenBot is running" });
  // `findByRole` resolves as soon as the heading commits, before React flushes passive effects
  // from the same render (including `CheckForUpdates`'s mount `app_update_offer` call). Drain
  // them before snapshotting `callsBefore` so the running screen's own mount call is never
  // counted as a call made while quitting.
  await act(async () => {});
  const callsBefore = invokeCalls.length;

  await emitQuit({ seq: 2, steps: [running("stop-openbot")] });
  const heading = view.getByRole("heading", { name: "Shutting down OpenBot" });
  expectShutdownSheet(heading);
  expect(
    rowStatus(view, "Stopping OpenBot").getByText("In progress"),
  ).toBeTruthy();
  expect(
    view.queryByRole("listitem", { name: "Stopping OpenBot's services" }),
  ).toBeNull();
  // Nothing to press: the app exits by itself.
  expect(view.queryAllByRole("button")).toHaveLength(0);

  await emitQuit({
    seq: 4,
    steps: [complete("stop-openbot"), running("stop-intelligence")],
  });
  expect(
    rowStatus(view, "Stopping OpenBot").getByText("Complete"),
  ).toBeTruthy();
  expect(
    rowStatus(view, "Stopping OpenBot's services").getByText("In progress"),
  ).toBeTruthy();
  // An older copy arriving late never undoes a newer one.
  await emitQuit({ seq: 3, steps: [complete("stop-openbot")] });
  expect(
    rowStatus(view, "Stopping OpenBot's services").getByText("In progress"),
  ).toBeTruthy();

  await emitQuit({
    seq: 5,
    steps: [complete("stop-openbot"), failed("stop-intelligence")],
  });
  expect(
    rowStatus(view, "Stopping OpenBot's services").getByText("Failed"),
  ).toBeTruthy();
  expect(view.getByRole("status").textContent).toBe(
    "Part of it couldn't be stopped. OpenBot will tell you what happened the next time it opens.",
  );
  // The window only shows; it never asks anything of the native side while it quits.
  expect(invokeCalls.slice(callsBefore)).toEqual([]);
});

test("a window sent to the Shutting down page catches up, then follows the rows", async () => {
  expect(isShuttingDownPage("#shutting-down")).toBe(true);
  expect(isShuttingDownPage("")).toBe(false);
  invokeHandler = async (command) => {
    if (command === "quit_status")
      return {
        seq: 3,
        steps: [complete("stop-openbot"), running("stop-intelligence")],
      };
    throw new Error(`unexpected ${command}`);
  };
  let view!: ReturnType<typeof render>;
  await act(async () => {
    view = render(<ShuttingDownWindow />);
  });
  const heading = await view.findByRole("heading", {
    name: "Shutting down OpenBot",
  });
  expectShutdownSheet(heading);
  await waitFor(() =>
    expect(
      rowStatus(view, "Stopping OpenBot").getByText("Complete"),
    ).toBeTruthy(),
  );
  expect(view.getByRole("status").textContent).toBe(
    "OpenBot is stopping everything it runs on this computer. Then it closes.",
  );
  await emitQuit({
    seq: 4,
    steps: [complete("stop-openbot"), complete("stop-intelligence")],
  });
  expect(
    rowStatus(view, "Stopping OpenBot's services").getByText("Complete"),
  ).toBeTruthy();
  // Only the catch-up call; nothing that starts or stops anything.
  expect(invokeCalls.map((call) => call.command)).toEqual(["quit_status"]);
});

test("Stop OpenBot and Show OpenBot say what they are doing at once", async () => {
  setupConnectedLocalStack(
    "/tmp/local-eval-stop-status",
    localStatus("ready", "valid"),
  );
  const stopping = deferred<null>();
  const showing = deferred<null>();
  const previous = invokeHandler;
  let shows = 0;
  invokeHandler = async (command, args) => {
    if (command === "stop_stack") return stopping.promise;
    // The first show is the relaunch's own handover.
    if (command === "show_openbot" && shows++ > 0) return showing.promise;
    return previous(command, args);
  };
  const view = await renderApp();
  await view.findByRole("heading", { name: "OpenBot is running" });

  await userEvent.click(view.getByRole("button", { name: "Show OpenBot" }));
  expectWorking(view, "Loading OpenBot…");
  await act(async () => showing.resolve(null));
  expect(view.queryByText("Loading OpenBot…")).toBeNull();

  await userEvent.click(view.getByRole("button", { name: "Stop OpenBot" }));
  expectWorking(view, "Stopping OpenBot…");
  expect(view.getByRole("button", { name: "Stop OpenBot" })).toHaveProperty(
    "disabled",
    true,
  );
  await act(async () => stopping.resolve(null));
  await view.findByRole("heading", { name: "OpenBot is stopped" });
  expect(view.queryByText("Stopping OpenBot…")).toBeNull();
});

test("relaunch's Starting screen names its task in the sidebar, and Stopped and Opening keep one column", async () => {
  setupConnectedLocalStack(
    "/tmp/local-eval-relaunch-layout",
    localStatus("ready", "valid"),
  );
  const status = deferred<unknown>();
  const previous = invokeHandler;
  invokeHandler = async (command, args) =>
    command === "run_local_eval" ? status.promise : previous(command, args);
  const view = await renderApp();
  const starting = await view.findByRole("heading", {
    name: "Starting OpenBot",
  });
  const sheet = expectRestartRail(starting);
  expect(
    await within(starting.closest("aside") as HTMLElement).findByRole("list", {
      name: "Stages",
    }),
  ).toBeTruthy();
  expect(within(sheet).getByRole("button", { name: "Cancel" })).toBeTruthy();
  await act(async () => status.resolve(localStatus("ready", "valid")));
  await view.findByRole("heading", { name: "OpenBot is running" });
  await userEvent.click(view.getByRole("button", { name: "Stop OpenBot" }));
  expectStandardSheet(
    await view.findByRole("heading", { name: "OpenBot is stopped" }),
  );
  cleanup();

  const reopened = "/tmp/reopen-layout";
  const configuration = deferred<ReturnType<typeof savedOpenAiConfiguration>>();
  setupRootConfiguration(reopened, async () => configuration.promise);
  const reopening = invokeHandler;
  invokeHandler = async (command, args) =>
    command === "selected_root" ? reopened : reopening(command, args);
  const opening = await renderApp();
  expectStandardSheet(
    opening.getByRole("heading", { name: "Getting OpenBot ready" }),
  );
  await act(async () => configuration.resolve(savedOpenAiConfiguration()));
});

function setupConnectedLocalStack(
  root: string,
  status: unknown,
  overrides: Record<string, unknown> = {},
) {
  setupRootConfiguration(root, async () => ({
    ...savedOpenAiConfiguration(),
    saved: { ...savedOpenAiConfiguration().saved, model: "open-ai-api-key" },
    launch: { harness: { id: "mastra" } },
    localEval: {
      stack: "local-abc123",
      ownership: "created",
      phase: "installed",
      connected: true,
    },
    ...overrides,
  }));
  withLocalCli({
    set_up_local_eval: status,
    connect_local_eval: localConnection,
    run_local_eval: status,
    stop_stack: null,
  });
}

test("relaunch starts a connected local stack that reports ready and valid", async () => {
  setupConnectedLocalStack(
    "/tmp/local-eval-ready",
    localStatus("ready", "valid"),
  );
  const view = await renderApp();
  await view.findByRole("heading", { name: "OpenBot is running" });
  // A recorded, connected stack goes straight to waiting.
  expect(localSequence()).toEqual([
    "run_local_eval",
    "start_stack",
    "show_openbot",
  ]);
  expect(getStartStackPayload()).toMatchObject({
    root: "/tmp/local-eval-ready",
    ...LOCAL_ADDRESSES,
  });
  expect(getStartStackPayload()).not.toHaveProperty("apiKey");
  // Stopped by choice: nothing starts again on its own in this session.
  await userEvent.click(view.getByRole("button", { name: "Stop OpenBot" }));
  await view.findByRole("heading", { name: "OpenBot is stopped" });
  await new Promise((resolve) => setTimeout(resolve, 20));
  expect(
    invokeCalls.filter((call) => call.command === "start_stack"),
  ).toHaveLength(1);
  expect(view.getByRole("button", { name: "Start OpenBot" })).toBeTruthy();
});

/**
 * A compatible endpoint last set in OpenBot's Settings: the server keeps its address and key, so
 * Desktop has a model and no address. Seen on Windows: reopening asked Start for the endpoint as an
 * unsaved one with no address, and it failed with "Enter a valid http:// or https:// address for
 * your model endpoint." It is resumed as the saved endpoint the server keeps.
 */
test("relaunch resumes a compatible endpoint set in OpenBot's Settings", async () => {
  setupConnectedLocalStack(
    "/tmp/local-eval-settings-endpoint",
    localStatus("ready", "valid"),
    {
      values: { BOT_MODEL: "gpt-4o" },
      saved: {
        model: "compatible-endpoint",
        modelApiKeys: { compatible: true },
        modelSessions: {},
      },
    },
  );
  const view = await renderApp();
  await view.findByRole("heading", { name: "OpenBot is running" });
  expect(localSequence()).toEqual([
    "run_local_eval",
    "start_stack",
    "show_openbot",
  ]);
  expect(getStartStackPayload().model).toEqual({
    provider: "openai-compatible",
    login: "endpoint",
    model: "gpt-4o",
    saved: true,
  });
});

const DOCKER_DID_NOT_START = {
  said: "Docker Desktop didn't start. Open it and finish anything it shows, then try again.",
};

/**
 * The engine as the CLI sees it: stopped until `wake_engine` opens Docker Desktop. Each wake
 * waits on `docker.wake`, which the test settles with nothing (Docker answers) or a `Problem`.
 * The native side's progress lines are emitted by the test, as `docker_desktop::start` says them.
 */
function withDockerQuit() {
  const docker = {
    running: false,
    wakes: 0,
    wake: deferred<unknown>(),
  };
  const previous = invokeHandler;
  invokeHandler = async (command, args) => {
    if (command === "wake_engine") {
      docker.wakes += 1;
      const refused = await docker.wake.promise;
      if (refused) throw refused;
      docker.running = true;
      return null;
    }
    if (
      ["set_up_local_eval", "connect_local_eval", "run_local_eval"].includes(
        command,
      ) &&
      !docker.running
    ) {
      return {
        ...localStatus("unknown", "unknown"),
        outcome: "blocked",
        stack: null,
        reason: "docker-unavailable",
      };
    }
    return previous(command, args);
  };
  return docker;
}

/**
 * The Starting screen says why there is a wait: everything OpenBot needs runs on this computer. In
 * setup's plain words, so never "backend" (`TECHNICAL`), and with no time of its own: the card
 * under it says how long is left.
 */
test("the Starting screen says everything OpenBot needs runs on this computer", async () => {
  setupConnectedLocalStack(
    "/tmp/local-eval-starting-words",
    localStatus("ready", "valid"),
  );
  // Docker Desktop quit holds the start on the Starting screen until it answers.
  const docker = withDockerQuit();
  const view = await renderApp();
  await view.findByRole("heading", { name: "Starting OpenBot" });
  expect(
    view.getByText(
      "Everything OpenBot needs runs on your computer. OpenBot opens by itself when it's ready.",
    ),
  ).toBeTruthy();
  expect(view.container.textContent).not.toMatch(/\bback ?end\b/i);
  await emitDockerSettled(true, "Docker Desktop is running.");
  await act(async () => docker.wake.resolve(null));
  await view.findByRole("heading", { name: "OpenBot is running" });
});

test("relaunch with Docker Desktop quit opens it, says so, and starts once it answers", async () => {
  // Live Mac check of #1295: after a reboot Docker Desktop was not running. The relaunch went
  // straight to the CLI, which answered "docker-unavailable", and stopped at "Waiting for the back
  // end" without ever opening Docker. Start, which opens it, was never reached.
  setupConnectedLocalStack(
    "/tmp/local-eval-docker-quit",
    localStatus("ready", "valid"),
  );
  const docker = withDockerQuit();
  const view = await renderApp();
  // Docker is opened first, before any CLI call, and the screen says what to do.
  await waitFor(() => expect(docker.wakes).toBe(1));
  await view.findByRole("heading", { name: "Starting OpenBot" });
  await emitDockerHandOff();
  expectJourney(view, DOCKER_HAND_OFF);
  // The hand-off is the journey's current operation; the stages are the sidebar's.
  expect(
    within(localRegion(view)).queryByRole("listitem", {
      name: "Getting OpenBot ready",
    }),
  ).toBeNull();
  expectCompletedMilestones(view, ["Setting up OpenBot", "Connecting OpenBot"]);
  expect(view.getAllByRole("progressbar")).toHaveLength(1);
  expect(view.container.querySelectorAll(".step-spinner")).toHaveLength(1);
  expect(localSequence()).toEqual([]);
  // Docker answers: the hand-off goes, and the back end and OpenBot start.
  await emitDockerSettled(true, "Docker Desktop is running.");
  await act(async () => docker.wake.resolve(null));
  await view.findByRole("heading", { name: "OpenBot is running" });
  expect(view.queryByText(DOCKER_HAND_OFF)).toBeNull();
  expect(localSequence()).toEqual([
    "run_local_eval",
    "start_stack",
    "show_openbot",
  ]);
  expect(
    view.queryByText(
      "OpenBot can't reach the software it runs on. Retry to start it again.",
    ),
  ).toBeNull();
});

test("relaunch with the engine machine stopped says it is starting it, in plain words", async () => {
  // Seen on Windows: Podman's machine was stopped, and for the ten seconds it took to start the
  // screen said only "Waiting for the back end", while the log said "Starting the engine machine".
  // The screen says it plainly now (`engine::starting_machine_line`); the log keeps the machine.
  setupConnectedLocalStack(
    "/tmp/local-eval-machine-stopped",
    localStatus("ready", "valid"),
  );
  const machine = deferred<unknown>();
  const previous = invokeHandler;
  invokeHandler = async (command, args) =>
    command === "wake_engine" ? machine.promise : previous(command, args);
  const view = await renderApp();
  await view.findByRole("heading", { name: "Starting OpenBot" });
  // As `wake_installation_engine` reports it, before the machine answers.
  await emitProgress({
    step: "start-machine",
    ok: true,
    running: true,
    detail: "Starting the software OpenBot runs on.",
  });
  // Said as the journey's other lines are: a phrase, with no full stop.
  expectJourney(view, "Starting the software OpenBot runs on");
  await emitProgress({
    step: "start-machine",
    ok: true,
    running: false,
    detail: "The engine machine is running.",
  });
  expect(view.queryByText("Starting the software OpenBot runs on.")).toBeNull();
  await act(async () => machine.resolve(null));
  await view.findByRole("heading", { name: "OpenBot is running" });
});

test("relaunch while OpenBot sets its machine's network up again says so, before the backend starts", async () => {
  // A live Windows run: for two minutes the screen said only "Checking OpenBot's settings" while
  // OpenBot set its machine's network up again, and it did that after the backend had started.
  // The wake does it now, before any CLI call, and says so on the journey.
  setupConnectedLocalStack(
    "/tmp/local-eval-machine-network",
    localStatus("ready", "valid"),
  );
  const machine = deferred<unknown>();
  const previous = invokeHandler;
  invokeHandler = async (command, args) =>
    command === "wake_engine" ? machine.promise : previous(command, args);
  const view = await renderApp();
  await view.findByRole("heading", { name: "Starting OpenBot" });
  // As `machine_before_back_end` reports it, once the network has not answered at once.
  await emitProgress({
    step: "start-machine",
    ok: true,
    running: true,
    detail:
      "Reconnecting OpenBot to the internet. This can take a minute or two.",
  });
  expectJourney(
    view,
    "Reconnecting OpenBot to the internet. This can take a minute or two.",
  );
  expect(localSequence()).toEqual([]);
  await emitProgress({
    step: "start-machine",
    ok: true,
    running: false,
    detail: "The software OpenBot runs on is ready.",
  });
  await act(async () => machine.resolve(null));
  await view.findByRole("heading", { name: "OpenBot is running" });
  expect(localSequence()[0]).toBe("run_local_eval");
});

test("relaunch whose machine's network only a Windows restart fixes offers the restart", async () => {
  setupConnectedLocalStack(
    "/tmp/local-eval-machine-network-down",
    localStatus("ready", "valid"),
  );
  const previous = invokeHandler;
  invokeHandler = async (command, args) => {
    if (command === "wake_engine") {
      throw {
        said: "Windows needs to restart to finish setting up the software OpenBot runs on. Restart Windows, then open OpenBot again.",
        detail:
          "user-mode networking is not working in the openbot VM: host.containers.internal did not resolve in the openbot VM within 30s: podman machine ssh openbot timeout 3 getent ahostsv4 host.containers.internal exited with status 124",
        restart_windows: true,
      };
    }
    return previous(command, args);
  };
  const view = await renderApp();
  expect(
    await view.findByRole("heading", { name: "Restart Windows to finish" }),
  ).toBeTruthy();
  expect(view.container.textContent).toContain(
    "Windows needs to restart to finish setting up the software OpenBot runs on.",
  );
  expect(localSequence()).toEqual([]);
});

test("the running screen shows none of Start's own steps, and names the system tray on Windows", async () => {
  // Seen on Windows: "OpenBot is running" flashed "settings written, credentials stored" and
  // "containers up" for the moment before OpenBot opened, and sent the person to "the menu bar",
  // which Windows does not have.
  Object.defineProperty(navigator, "userAgent", {
    configurable: true,
    value:
      "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 Edg/131.0.0.0",
  });
  try {
    setupConnectedLocalStack(
      "/tmp/local-eval-running-words",
      localStatus("ready", "valid"),
    );
    const started = deferred<unknown>();
    const previous = invokeHandler;
    invokeHandler = async (command, args) =>
      command === "start_stack"
        ? started.promise.then(() => previous(command, args))
        : previous(command, args);
    const view = await renderApp();
    await waitFor(() => expect(localSequence()).toContain("start_stack"));
    // What the native side reports as it starts OpenBot.
    for (const progress of [
      { step: "env", ok: true, detail: "Your settings are saved." },
      {
        step: "services",
        ok: true,
        running: true,
        detail: "Starting OpenBot's services.",
      },
      { step: "services", ok: true, detail: "OpenBot's services are running." },
      { step: "answering", ok: true, detail: "OpenBot is ready." },
    ])
      await emitProgress(progress);
    await act(async () => started.resolve(null));
    await view.findByRole("heading", { name: "OpenBot is running" });
    const screen = document.body.textContent ?? "";
    expect(view.queryByRole("list", { name: "Setup progress" })).toBeNull();
    for (const internal of [
      "settings written",
      "credentials stored",
      "containers up",
      "menu bar",
    ])
      expect(screen).not.toContain(internal);
    expect(
      view.getByText(
        "OpenBot is open in this window. You can also show it or stop it from its icon in the system tray.",
      ),
    ).toBeTruthy();
  } finally {
    delete (navigator as { userAgent?: string }).userAgent;
  }
});

/*
 * Seen on Windows: with Start's rows gone from the running screen, the card opened on a divider
 * and "Updates", with nothing above the line, and "OpenBot is running" under them. The heading
 * comes first; Updates sits under the buttons, as on the stopped screen.
 */
test("the running screen opens on its heading, with Updates under the buttons, with and without a failure", async () => {
  setupConnectedLocalStack(
    "/tmp/local-eval-running-order",
    localStatus("ready", "valid"),
  );
  let showFails = false;
  const previous = invokeHandler;
  invokeHandler = async (command, args) => {
    if (command === "show_openbot" && showFails)
      throw "OpenBot is not answering on port 3010 yet, so there is nothing to show.";
    return previous(command, args);
  };
  const view = await renderApp();
  await waitFor(() => expect(localSequence()).toContain("start_stack"));
  await emitProgress({ step: "env", ok: true, detail: "Saved." });
  await emitProgress({
    step: "services",
    ok: true,
    running: true,
    detail: "Starting OpenBot's services.",
  });

  /** The card's own children in order, by what each one is. */
  const order = (sheet: Element) =>
    [...sheet.children].map((child) =>
      child.tagName === "H1"
        ? "heading"
        : child.tagName === "DETAILS"
          ? `details:${child.querySelector("summary")?.textContent}`
          : child.getAttribute("aria-label") === "Setup progress"
            ? "rows"
            : child.classList.contains("row")
              ? "buttons"
              : child.tagName.toLowerCase(),
    );

  const heading = await view.findByRole("heading", {
    name: "OpenBot is running",
  });
  const sheet = heading.closest(".sheet") as HTMLElement;
  expect(
    sheet.querySelector(":scope > .setup-header-block")?.contains(heading),
  ).toBe(true);
  expect(order(sheet.querySelector(".setup-content")!)).toEqual([
    "p",
    "details:Updates",
  ]);
  expect(order(sheet.querySelector(":scope > .setup-footer")!)).toEqual([
    "buttons",
  ]);
  expect(view.queryByRole("list", { name: "Setup progress" })).toBeNull();

  showFails = true;
  await userEvent.click(view.getByRole("button", { name: "Show OpenBot" }));
  const stopped = await view.findByRole("heading", { name: "OpenBot stopped" });
  const failedSheet = stopped.closest(".sheet") as HTMLElement;
  // The rows still show where it stopped, between the heading and the buttons.
  const rows = view.getByRole("list", { name: "Setup progress" });
  expect(within(rows).getAllByRole("listitem").length).toBeGreaterThan(0);
  expect(
    failedSheet
      .querySelector(":scope > .setup-header-block")
      ?.contains(stopped),
  ).toBe(true);
  expect(failedSheet.querySelector(".setup-content")?.contains(rows)).toBe(
    true,
  );
  expect(order(failedSheet.querySelector(":scope > .setup-footer")!)).toEqual([
    "buttons",
  ]);
  expect(view.getByRole("alert").textContent).toContain(
    "OpenBot is not answering on port 3010 yet",
  );
});

/*
 * Asked by Dusty: the switch from setup to OpenBot was a hard cut. Setup now fades out to the
 * window's ground and only then asks the shell to show OpenBot; a show that fails brings setup back
 * at once, with the failure on it, as before.
 */
test("Show OpenBot fades setup out first, and a failed show brings it back at once with the failure", async () => {
  setupConnectedLocalStack(
    "/tmp/local-eval-handover-fade",
    localStatus("ready", "valid"),
  );
  let showFails = false;
  const asked: Array<{ mark: string | undefined; after: number }> = [];
  let clicked = 0;
  const previous = invokeHandler;
  invokeHandler = async (command, args) => {
    if (command === "show_openbot" && clicked > 0) {
      asked.push({
        mark: document.documentElement.dataset.handover,
        after: performance.now() - clicked,
      });
      if (showFails)
        throw "OpenBot is not answering on port 3010 yet, so there is nothing to show.";
      return null;
    }
    return previous(command, args);
  };
  const view = await renderApp();
  await waitFor(() => expect(localSequence()).toContain("start_stack"));
  await emitProgress({ step: "env", ok: true, detail: "Saved." });
  await view.findByRole("heading", { name: "OpenBot is running" });
  handover.fadeMs = HANDOVER_FADE_MS;
  try {
    clicked = performance.now();
    await userEvent.click(view.getByRole("button", { name: "Show OpenBot" }));
    // Fading, and the shell not asked yet.
    expect(document.documentElement.dataset.handover).toBe("leaving");
    expect(asked).toEqual([]);
    await waitFor(() => expect(asked).toHaveLength(1));
    expect(asked[0].mark).toBe("leaving");
    expect(asked[0].after).toBeGreaterThanOrEqual(HANDOVER_FADE_MS - 10);
    // Sent: setup stays faded for OpenBot's page to replace it.
    expect(document.documentElement.dataset.handover).toBe("leaving");

    showFails = true;
    clicked = performance.now();
    await userEvent.click(view.getByRole("button", { name: "Show OpenBot" }));
    await view.findByRole("heading", { name: "OpenBot stopped" });
    expect(asked).toHaveLength(2);
    expect(asked[1].mark).toBe("leaving");
    expect(asked[1].after).toBeGreaterThanOrEqual(HANDOVER_FADE_MS - 10);
    // Back at once, the failure said on it.
    expect(document.documentElement.dataset.handover).toBeUndefined();
    expect(view.getByRole("alert").textContent).toContain(
      "OpenBot is not answering on port 3010 yet",
    );
  } finally {
    handover.fadeMs = 0;
    delete document.documentElement.dataset.handover;
  }
});

/*
 * The OpenBot on this computer started, and needs a newer version of this app (its admin's minimum,
 * or only a newer API). The window does not open it, and does not say it stopped or failed: it says
 * "Update OpenBot" with the shell's sentence and Update and restart. Stop is still there.
 */
test("an OpenBot on this computer that needs a newer app says Update OpenBot, not that it stopped", async () => {
  setupConnectedLocalStack(
    "/tmp/local-eval-app-too-old",
    localStatus("ready", "valid"),
  );
  const said =
    "The OpenBot on this computer needs a newer version of this app. Update OpenBot to keep going.";
  const previous = invokeHandler;
  invokeHandler = async (command, args) => {
    if (command === "show_openbot")
      throw {
        said,
        detail:
          "the deployment's minimumClients.desktop is 1.2.0; this app is desktop/1.1.0 and speaks v2",
        kind: "app-too-old",
      };
    if (command === "app_update_offer")
      return {
        version: null,
        current: "1.1.0",
        installing: null,
        updatesItself: true,
      };
    return previous(command, args);
  };
  const view = await renderApp();
  await waitFor(() => expect(localSequence()).toContain("start_stack"));
  const heading = await view.findByRole("heading", {
    level: 1,
    name: "Update OpenBot",
  });
  expect(view.queryByRole("heading", { name: "OpenBot stopped" })).toBeNull();
  expect(view.queryByText("That didn’t finish")).toBeNull();
  expect(view.queryByRole("list", { name: "Setup progress" })).toBeNull();
  const card = view.getByRole("alert");
  expect(card.textContent).toContain(said);
  // One heading says it: the card under it does not say it again.
  expect(within(card).queryByRole("heading")).toBeNull();
  expect(heading.closest(".sheet")?.contains(card)).toBe(true);
  expect(view.getByRole("button", { name: "Update and restart" })).toBeTruthy();
  expect(view.getByRole("button", { name: "Stop OpenBot" })).toBeTruthy();
});

// The same, for a minimum raised because of a security problem: the security sentence is the heading,
// in place of Update OpenBot, and the card under it offers the update without saying it again.
test("an OpenBot on this computer that raised this app's minimum for a security problem says so as the heading", async () => {
  setupConnectedLocalStack(
    "/tmp/local-eval-app-too-old-security",
    localStatus("ready", "valid"),
  );
  const said =
    "This version of OpenBot has a security problem. Update to keep using it.";
  const previous = invokeHandler;
  invokeHandler = async (command, args) => {
    if (command === "show_openbot")
      throw {
        said,
        detail:
          "the deployment's minimumClients.desktop is 1.2.0, raised for a security problem (securityMinimumClients); this app is desktop/1.1.0 and speaks v2",
        kind: "app-too-old-security",
      };
    if (command === "app_update_offer")
      return {
        version: null,
        current: "1.1.0",
        installing: null,
        updatesItself: true,
      };
    return previous(command, args);
  };
  const view = await renderApp();
  await waitFor(() => expect(localSequence()).toContain("start_stack"));
  await view.findByRole("heading", { level: 1, name: said });
  expect(view.queryByRole("heading", { name: "Update OpenBot" })).toBeNull();
  expect(view.queryByRole("heading", { name: "OpenBot stopped" })).toBeNull();
  expect(view.getAllByText(said)).toHaveLength(1);
  expect(view.getByRole("button", { name: "Update and restart" })).toBeTruthy();
  expect(view.getByRole("button", { name: "Stop OpenBot" })).toBeTruthy();
});

/*
 * The release laid out on this computer needs a launcher contract newer than this app speaks (a
 * newer app laid it out, and this one is older): Start does not start it
 * (`deployment_release::start_problem`). The window says "Update OpenBot" with the same sentence and
 * Update and restart, not that OpenBot stopped or that setup failed, and Update and restart installs
 * this app's update.
 */
test("a release that needs a newer app is not started, and the window says Update OpenBot with its update", async () => {
  setupConnectedLocalStack(
    "/tmp/local-eval-launcher-ahead",
    localStatus("ready", "valid"),
  );
  const said =
    "The OpenBot on this computer needs a newer version of this app. Update OpenBot to keep going.";
  const previous = invokeHandler;
  invokeHandler = async (command, args) => {
    if (command === "start_stack")
      throw {
        said,
        detail:
          "OpenBot v1.3.0 needs launcherApi 2; this app is v1.1.1 and speaks launcherApi 1",
        kind: "app-too-old",
      };
    if (command === "app_update_offer")
      return {
        version: null,
        current: "1.1.1",
        installing: null,
        updatesItself: true,
      };
    if (command === "check_app_update")
      return { found: "available", version: "1.3.0", current: "1.1.1" };
    if (command === "install_app_update") return new Promise(() => {});
    return previous(command, args);
  };
  const view = await renderApp();
  await waitFor(() => expect(localSequence()).toContain("start_stack"));
  const heading = await view.findByRole("heading", {
    level: 1,
    name: "Update OpenBot",
  });
  expect(view.queryByRole("heading", { name: "OpenBot stopped" })).toBeNull();
  expect(view.queryByText("That didn’t finish")).toBeNull();
  expect(view.queryByRole("list", { name: "Setup progress" })).toBeNull();
  const card = view.getByRole("alert");
  expect(card.textContent).toContain(said);
  expect(within(card).queryByRole("heading")).toBeNull();
  expect(heading.closest(".sheet")?.contains(card)).toBe(true);
  // Nothing was shown: the release that needs a newer app is not opened.
  expect(localSequence()).not.toContain("show_openbot");
  const update = view.getByRole("button", { name: "Update and restart" });
  await waitFor(() => expect(update).toHaveProperty("disabled", false));
  await userEvent.click(update);
  await waitFor(() =>
    expect(invokeCalls.map((call) => call.command)).toContain(
      "install_app_update",
    ),
  );
});

/*
 * The same OpenBot, found already running by a launch that did not start it: the app was quit or
 * killed and opened again while OpenBot kept running. Seen on a Mac and on Windows: the window said
 * "OpenBot is stopped" with Start OpenBot, the Update OpenBot card under it, while the server was up
 * and answering. It is the screen Start shows when it finds the same: Update OpenBot, running, with
 * Show OpenBot and Stop OpenBot, and nothing starts.
 */
test("a launch that finds this computer's OpenBot running and needing a newer app says Update OpenBot, never that it stopped", async () => {
  setupConnectedLocalStack(
    "/tmp/local-eval-app-too-old-found-running",
    localStatus("ready", "valid"),
  );
  const said =
    "The OpenBot on this computer needs a newer version of this app. Update OpenBot to keep going.";
  const previous = invokeHandler;
  invokeHandler = async (command, args) => {
    if (command === "already_running") return true;
    if (command === "show_openbot")
      throw {
        said,
        detail:
          "the deployment's minimumClients.desktop is 1.2.0; this app is desktop/1.1.0 and speaks v2",
        kind: "app-too-old",
      };
    if (command === "app_update_offer")
      return {
        version: null,
        current: "1.1.0",
        installing: null,
        updatesItself: true,
      };
    return previous(command, args);
  };
  const view = await renderApp();
  await view.findByRole("heading", { level: 1, name: "Update OpenBot" });
  const card = view.getByRole("alert");
  expect(card.textContent).toContain(said);
  expect(within(card).queryByRole("heading")).toBeNull();
  expect(view.queryByText("OpenBot is stopped")).toBeNull();
  expect(view.queryByRole("button", { name: "Start OpenBot" })).toBeNull();
  expect(view.getByRole("button", { name: "Update and restart" })).toBeTruthy();
  expect(view.getByRole("button", { name: "Show OpenBot" })).toBeTruthy();
  expect(view.getByRole("button", { name: "Stop OpenBot" })).toBeTruthy();
  // Running already: nothing is started again.
  expect(localSequence()).toEqual(["show_openbot"]);
});

test("relaunch says when Docker Desktop did not start, and Retry opens it again", async () => {
  setupConnectedLocalStack(
    "/tmp/local-eval-docker-never",
    localStatus("ready", "valid"),
  );
  const docker = withDockerQuit();
  const view = await renderApp();
  await waitFor(() => expect(docker.wakes).toBe(1));
  await emitDockerHandOff();
  await emitDockerSettled(false, DOCKER_DID_NOT_START.said);
  await act(async () => docker.wake.resolve(DOCKER_DID_NOT_START));
  await view.findByText(DOCKER_DID_NOT_START.said);
  expect(view.queryByText(DOCKER_HAND_OFF)).toBeNull();
  expect(localSequence()).toEqual([]);
  // Retry opens Docker Desktop again, and this time it answers.
  docker.wake = deferred<unknown>();
  await userEvent.click(view.getByRole("button", { name: "Retry" }));
  await waitFor(() => expect(docker.wakes).toBe(2));
  await act(async () => docker.wake.resolve(null));
  await view.findByRole("heading", { name: "OpenBot is running" });
});

/** What `docker_desktop::start` says as it opens Docker Desktop. */
async function emitDockerHandOff() {
  await emitProgress({
    step: "engine",
    ok: true,
    running: true,
    elsewhere: true,
    detail: DOCKER_HAND_OFF,
  });
}

/** The engine row ending once Docker answers or is given up on. */
async function emitDockerSettled(ok: boolean, detail: string) {
  await emitProgress({ step: "engine", ok, running: false, detail });
}

/** Start finds the installation on an older release than this app, and `upgrade_and_start` answers. */
function withOlderDeployment(outcome: unknown) {
  const previous = invokeHandler;
  invokeHandler = async (command, args) => {
    if (command === "upgrade_due") return { from: "v0.3.0", to: "v0.3.1" };
    if (command === "upgrade_and_start")
      return typeof outcome === "function" ? outcome() : outcome;
    return previous(command, args);
  };
}

test("relaunch upgrades an older installation to this app's release as part of Start, then opens OpenBot", async () => {
  setupConnectedLocalStack(
    "/tmp/local-eval-older-release",
    localStatus("ready", "valid"),
  );
  const moving = deferred<unknown>();
  withOlderDeployment(() => moving.promise);
  const view = await renderApp();
  await waitFor(() =>
    expect(
      invokeCalls.some((call) => call.command === "upgrade_and_start"),
    ).toBe(true),
  );
  const sheet = view.container.querySelector<HTMLElement>(
    ".sheet.setup-layout.update-layout",
  );
  expect(sheet).not.toBeNull();
  const rail = view.getByRole("complementary", { name: "Update progress" });
  const header = rail.querySelector<HTMLElement>("header");
  const body = sheet?.querySelector<HTMLElement>(":scope > .setup-body");
  const content = body?.querySelector<HTMLElement>(":scope > .setup-content");
  expect(
    header?.contains(
      view.getByRole("heading", {
        name: "Updating OpenBot",
      }),
    ),
  ).toBe(true);
  expect(
    content?.contains(view.getByRole("region", { name: "How far along" })),
  ).toBe(true);
  // Returning installs keep their existing consent and do not ask again.
  expect(view.queryByRole("checkbox")).toBeNull();
  // Said while the upgrade runs, which can take minutes.
  const said = "Your Bots, sign-ins and data stay as they are.";
  await emitProgress({
    step: "release",
    ok: true,
    running: true,
    detail: said,
  });
  // Headed as the update it is: "Starting OpenBot" read as if nothing were being updated.
  expect(view.getByRole("heading", { name: "Updating OpenBot" })).toBeTruthy();
  expect(view.queryByRole("heading", { name: "Starting OpenBot" })).toBeNull();
  expect(view.getByText(said)).toBeTruthy();
  expect(rail.querySelector<HTMLElement>("header")).toBe(header!);
  expect(content?.contains(view.getByText(said))).toBe(true);
  expect(
    view.queryByRole("region", { name: "Everything runs on this computer" }),
  ).toBeNull();
  expect(rail.contains(view.getByRole("list", { name: "Update stages" }))).toBe(
    true,
  );
  expect(sheet?.querySelector("h1, .setup-timeline")).toBeNull();

  await act(async () =>
    moving.resolve({ from: "v0.3.0", to: "v0.3.1", moved: true }),
  );
  await view.findByRole("heading", { name: "OpenBot is running" });
  // An update over an installation finishes by itself: only a first run waits for Open OpenBot.
  await expectHandover();
  expect(view.queryByRole("button", { name: "Open OpenBot" })).toBeNull();
  const sequence = invokeCalls
    .map((call) => call.command)
    .filter((command) =>
      [
        "run_local_eval",
        "upgrade_due",
        "upgrade_and_start",
        "start_stack",
        "show_openbot",
      ].includes(command),
    );
  // The upgrade is the Start: nothing starts the older release first.
  expect(sequence).toEqual([
    "run_local_eval",
    "upgrade_due",
    "upgrade_and_start",
    "show_openbot",
  ]);
  expect(
    invokeCalls.find((call) => call.command === "upgrade_and_start")?.args,
  ).toMatchObject({
    root: "/tmp/local-eval-older-release",
    ...LOCAL_ADDRESSES,
  });
});

/*
 * Windows restarted in the middle of an update, and the window came back as a first run: "Set up
 * OpenBot", "Finishing setup", and a wait for Open OpenBot. What the shell answers at each cut is
 * main.rs's `an_update_cut_at_any_step_reopens_as_the_installation_it_is`.
 */
test("an interrupted update says so, says what was checked of the data, and opens by itself", async () => {
  setupConnectedLocalStack(
    "/tmp/local-eval-interrupted",
    localStatus("ready", "valid"),
    // Cut while the new release was laid out: its own install record isn't there yet.
    { installation: null, interruptedUpdate: true },
  );
  const moving = deferred<unknown>();
  withOlderDeployment(() => moving.promise);
  const view = await renderApp();
  await waitFor(() =>
    expect(
      invokeCalls.some((call) => call.command === "upgrade_and_start"),
    ).toBe(true),
  );
  expect(view.getByRole("heading", { name: "Updating OpenBot" })).toBeTruthy();
  expect(view.getByText(/^Your last update was interrupted\./)).toBeTruthy();
  expect(view.queryByRole("heading", { name: "Finishing setup" })).toBeNull();
  expect(view.queryByRole("button", { name: "Open OpenBot" })).toBeNull();
  // Nothing is claimed of the data until the shell has put it back and checked.
  expect(view.queryByText(/lost|stay as they are|as they were/)).toBeNull();
  await emitDataKept("as-before");
  expect(
    view.getByText(
      "Your Bots, sign-ins and data are as they were before the update.",
    ),
  ).toBeTruthy();
  expect(view.queryByText(/Nothing was lost/)).toBeNull();
  await emitDataKept("nothing-lost");
  expect(view.getByText(/^Nothing was lost\./)).toBeTruthy();

  await act(async () =>
    moving.resolve({ from: "v0.3.0", to: "v0.3.1", moved: true }),
  );
  await expectHandover();
  expect(view.queryByRole("button", { name: "Open OpenBot" })).toBeNull();
});

/** The commands that start or update OpenBot or its backend on this computer. */
const STARTS_OR_UPDATES = [
  "wake_engine",
  "run_local_eval",
  "set_up_local_eval",
  "connect_local_eval",
  "upgrade_and_start",
  "start_stack",
];

function startsOrUpdates() {
  return invokeCalls
    .map((call) => call.command)
    .filter((command) => STARTS_OR_UPDATES.includes(command));
}

/** The move to OpenBot Cloud due at this launch, as the shell answers it after the update. */
function withMoveDue() {
  const preview = deferred<unknown>();
  const previous = invokeHandler;
  invokeHandler = async (command, args) => {
    if (command === "move_offer")
      return { due: true, fromSettings: false, footprintBytes: 20_200_000_000 };
    if (command === "move_preview") return preview.promise;
    if (command === "keep_self_contained") return null;
    // In one organization on OpenBot Cloud: the move goes straight on into it.
    if (command === "move_destinations")
      return [
        {
          id: "org_mine",
          name: "Sam's organization",
          personal: true,
          canMoveIn: true,
        },
      ];
    if (command === "move_to_cloud")
      return {
        removedBytes: 20_200_000_000,
        diskGainedBytes: 20_100_000_000,
        apps: [],
        notes: [],
        leftBehind: [],
      };
    return previous(command, args);
  };
  return preview;
}

/*
 * A dogfooding report on 1.2.0-rc.1: installed over OpenBot (Self-Contained), the window spent about
 * three minutes on "Updating OpenBot" before it asked "Move to OpenBot Cloud?".
 * OpenBot Cloud is the default, so the question comes first now, before anything starts or updates.
 */
describe("the move to OpenBot Cloud, due at a launch that would update OpenBot", () => {
  test("asks before any update or start", async () => {
    setupConnectedLocalStack(
      "/tmp/local-eval-move-first",
      localStatus("ready", "valid"),
    );
    withOlderDeployment(() => new Promise(() => {}));
    withMoveDue();
    const view = await renderApp();
    await view.findByRole("heading", { name: "Move to OpenBot Cloud?" });
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(startsOrUpdates()).toEqual([]);
    expect(
      view.queryByRole("heading", {
        name: "Updating OpenBot",
      }),
    ).toBeNull();
  });

  test("OpenBot Cloud: OpenBot updates and starts under the move's screen, which fills in and moves", async () => {
    setupConnectedLocalStack(
      "/tmp/local-eval-move-cloud",
      localStatus("ready", "valid"),
    );
    const updating = deferred<unknown>();
    withOlderDeployment(() => updating.promise);
    const preview = withMoveDue();
    const view = await renderApp();
    await view.findByRole("heading", { name: "Move to OpenBot Cloud?" });
    await userEvent.click(view.getByRole("button", { name: "Continue" }));
    // The confirm screen, saying it is getting ready while OpenBot updates and starts behind it.
    await view.findByRole("heading", { name: "Move to OpenBot Cloud" });
    expect(
      view.getByText(
        "Getting your Bots ready to move. This can take a few minutes.",
      ),
    ).toBeTruthy();
    await waitFor(() =>
      expect(startsOrUpdates()).toContain("upgrade_and_start"),
    );
    await emitProgress({
      step: "release",
      ok: true,
      running: true,
      detail:
        "Updating OpenBot. Your Bots, sign-ins and data stay as they are.",
    });
    expect(
      view.queryByRole("heading", {
        name: "Updating OpenBot",
      }),
    ).toBeNull();
    expect(
      view.getByRole("button", { name: "Move to OpenBot Cloud" }),
    ).toHaveProperty("disabled", true);
    // What moves is read only once OpenBot is up.
    expect(invokeCalls.some((call) => call.command === "move_preview")).toBe(
      false,
    );
    await act(async () =>
      updating.resolve({ from: "v0.3.0", to: "v0.3.1", moved: true }),
    );
    await waitFor(() =>
      expect(invokeCalls.some((call) => call.command === "move_preview")).toBe(
        true,
      ),
    );
    await act(async () =>
      preview.resolve({
        counts: [{ kind: "bots", count: 3 }],
        apps: [],
        footprintBytes: 20_200_000_000,
        modelKeysAvailable: false,
      }),
    );
    await view.findByText("3 Bots");
    // The window stays on the move: OpenBot is not shown over it.
    expect(invokeCalls.some((call) => call.command === "show_openbot")).toBe(
      false,
    );
    await userEvent.click(
      view.getByRole("button", { name: "Move to OpenBot Cloud" }),
    );
    await view.findByRole("heading", { name: "You're on OpenBot Cloud" });
    expect(
      invokeCalls.some((call) => call.command === "keep_self_contained"),
    ).toBe(false);
  });

  /*
   * FOUND IN A MAC UPGRADE CHECK of 1.2: "Move to OpenBot Cloud?" said the move removes about
   * 23.1 GB, and the next screen 26.6 GB, measured after the update the start for the move ran had
   * added the new release's files. One figure now: the choice says none, since the update is still
   * to come, and the next screen says the one measured from the updated OpenBot, and no other.
   */
  test("offered before the update, the choice and the next screen never say two sizes", async () => {
    setupConnectedLocalStack(
      "/tmp/local-eval-move-one-size",
      localStatus("ready", "valid"),
    );
    const updating = deferred<unknown>();
    withOlderDeployment(() => updating.promise);
    const preview = withMoveDue();
    const due = invokeHandler;
    invokeHandler = async (command, args) => {
      if (command === "move_offer")
        return {
          due: true,
          fromSettings: false,
          footprintBytes: 23_100_000_000,
        };
      if (command === "move_footprint") return 23_100_000_000;
      return due(command, args);
    };
    const view = await renderApp();
    await view.findByRole("heading", { name: "Move to OpenBot Cloud?" });
    const cloud = view.getByRole("radio", { name: /^OpenBot Cloud/ });
    const choice = cloud.closest("label")?.textContent ?? "";
    expect(choice).toContain(
      "Your Bots, conversations, memory, skills, routines and files move to your OpenBot Cloud account.",
    );
    expect(choice).not.toMatch(/GB/);
    await userEvent.click(view.getByRole("button", { name: "Continue" }));
    await view.findByRole("heading", { name: "Move to OpenBot Cloud" });
    // While OpenBot updates and starts, no figure yet.
    await view.findByText(
      "Getting your Bots ready to move. This can take a few minutes.",
    );
    expect(document.body.textContent).not.toMatch(/GB/);
    await act(async () =>
      updating.resolve({ from: "v0.3.0", to: "v0.3.1", moved: true }),
    );
    await waitFor(() =>
      expect(invokeCalls.some((call) => call.command === "move_preview")).toBe(
        true,
      ),
    );
    await act(async () =>
      preview.resolve({
        counts: [{ kind: "bots", count: 3 }],
        apps: [],
        footprintBytes: 26_600_000_000,
        modelKeysAvailable: false,
      }),
    );
    await view.findByText("3 Bots");
    expect(
      view.getByText(
        /Removes about 26\.6 GB of OpenBot files\. Nothing is removed/,
      ),
    ).toBeTruthy();
    expect(document.body.textContent).not.toContain("23.1 GB");
  });

  test("Keep: OpenBot updates and opens as it always has", async () => {
    setupConnectedLocalStack(
      "/tmp/local-eval-move-keep",
      localStatus("ready", "valid"),
    );
    const updating = deferred<unknown>();
    withOlderDeployment(() => updating.promise);
    withMoveDue();
    const view = await renderApp();
    await view.findByRole("heading", { name: "Move to OpenBot Cloud?" });
    expect(startsOrUpdates()).toEqual([]);
    await userEvent.click(view.getByRole("radio", { name: /Self-Contained/ }));
    await userEvent.click(
      view.getByRole("button", { name: "Keep OpenBot on this computer" }),
    );
    await waitFor(() =>
      expect(startsOrUpdates()).toContain("upgrade_and_start"),
    );
    expect(
      invokeCalls.some((call) => call.command === "keep_self_contained"),
    ).toBe(true);
    await emitProgress({
      step: "release",
      ok: true,
      running: true,
      detail:
        "Updating OpenBot. Your Bots, sign-ins and data stay as they are.",
    });
    expect(
      view.getByRole("heading", { name: "Updating OpenBot" }),
    ).toBeTruthy();
    await act(async () =>
      updating.resolve({ from: "v0.3.0", to: "v0.3.1", moved: true }),
    );
    await expectHandover();
    expect(invokeCalls.some((call) => call.command === "move_preview")).toBe(
      false,
    );
  });

  test("a start for the move that fails is said there, and Keep carries on here", async () => {
    setupConnectedLocalStack(
      "/tmp/local-eval-move-fails",
      localStatus("ready", "valid"),
    );
    let attempts = 0;
    withOlderDeployment(() => {
      attempts += 1;
      if (attempts === 1)
        throw { said: "OpenBot couldn't update. Try again in a moment." };
      return new Promise(() => {});
    });
    withMoveDue();
    const view = await renderApp();
    await view.findByRole("heading", { name: "Move to OpenBot Cloud?" });
    await userEvent.click(view.getByRole("button", { name: "Continue" }));
    await view.findByText("OpenBot couldn't update. Try again in a moment.");
    expect(
      view.getByRole("heading", { name: "Move to OpenBot Cloud" }),
    ).toBeTruthy();
    await userEvent.click(
      view.getByRole("button", { name: "Keep OpenBot on this computer" }),
    );
    // Back to this computer's own screens, with the failure and Start's way on, as today.
    await view.findByText("OpenBot couldn't update. Try again in a moment.");
    expect(
      view.queryByRole("heading", { name: "Move to OpenBot Cloud" }),
    ).toBeNull();
  });

  /*
   * FOUND ON 1.2.0-rc.2: the move failed its last check, the person kept OpenBot here, and the next
   * release never asked again. The shell keeps a Keep that followed a failed move, and says the move
   * is due at the first launch of another release (main.rs,
   * `a_keep_after_a_failed_move_is_offered_again_after_an_update`). The window asks it then as it
   * asked the first time, before anything starts.
   */
  test("a Keep after a failed move: the launch after the update asks again", async () => {
    // One release: the move fails its check, and the person keeps OpenBot here.
    setupConnectedLocalStack(
      "/tmp/local-eval-move-again",
      localStatus("ready", "valid"),
    );
    withOlderDeployment({ from: "v0.3.0", to: "v0.3.1", moved: true });
    const preview = withMoveDue();
    const due = invokeHandler;
    invokeHandler = async (command, args) => {
      if (command === "move_to_cloud")
        throw {
          said: "Some of your things didn't arrive in OpenBot Cloud, so OpenBot stays on this computer. Try again.",
          detail: "OpenBot Cloud's check didn't match; messages: 1331 of 1369",
          kind: "move-mismatch",
        };
      return due(command, args);
    };
    const first = await renderApp();
    await first.findByRole("heading", { name: "Move to OpenBot Cloud?" });
    await userEvent.click(first.getByRole("button", { name: "Continue" }));
    await act(async () =>
      preview.resolve({
        counts: [{ kind: "bots", count: 3 }],
        apps: [],
        footprintBytes: 20_200_000_000,
        modelKeysAvailable: false,
      }),
    );
    await first.findByText("3 Bots");
    await userEvent.click(
      first.getByRole("button", { name: "Move to OpenBot Cloud" }),
    );
    await first.findByRole("heading", { name: "Not everything arrived" });
    await userEvent.click(
      first.getByRole("button", { name: "Keep OpenBot on this computer" }),
    );
    await waitFor(() =>
      expect(
        invokeCalls.some((call) => call.command === "keep_self_contained"),
      ).toBe(true),
    );
    const commands = invokeCalls.map((call) => call.command);
    expect(commands.indexOf("move_to_cloud")).toBeLessThan(
      commands.indexOf("keep_self_contained"),
    );
    first.unmount();
    invokeCalls = [];

    // The next release's first launch: the shell says the move is due again.
    setupConnectedLocalStack(
      "/tmp/local-eval-move-again",
      localStatus("ready", "valid"),
    );
    withOlderDeployment(() => new Promise(() => {}));
    withMoveDue();
    const next = await renderApp();
    await next.findByRole("heading", { name: "Move to OpenBot Cloud?" });
    expect(startsOrUpdates()).toEqual([]);
    expect(
      invokeCalls.some((call) => call.command === "keep_self_contained"),
    ).toBe(false);
  });
});

/*
 * The selected Progress rail keeps identity, update heading and native history in the full
 * sidebar. Only the current operation and its assurances belong on the right.
 */
test("updating OpenBot uses its full progress sidebar and one current operation", async () => {
  setupConnectedLocalStack(
    "/tmp/local-eval-self-contained",
    localStatus("ready", "valid"),
  );
  const moving = deferred<unknown>();
  withOlderDeployment(() => moving.promise);
  const view = await renderApp();
  await waitFor(() =>
    expect(
      invokeCalls.some((call) => call.command === "upgrade_and_start"),
    ).toBe(true),
  );
  await emitProgress({
    step: "release",
    ok: true,
    running: true,
    detail: "Downloading the update.",
  });
  expect(
    view.getByRole("heading", {
      level: 1,
      name: "Updating OpenBot",
    }),
  ).toBeTruthy();
  expect(view.queryByRole("complementary", { name: /^Setup$/ })).toBeNull();
  const reassurance = view.getByText(
    "Your Bots, sign-ins and data stay as they are.",
  );
  const journey = view.getByRole("region", { name: "How far along" });
  expect(
    journey.compareDocumentPosition(reassurance) &
      Node.DOCUMENT_POSITION_FOLLOWING,
  ).toBeTruthy();
  expect(
    view.queryByRole("region", { name: "Everything runs on this computer" }),
  ).toBeNull();
  const rail = view.getByRole("complementary", { name: "Update progress" });
  expect(
    rail.contains(view.getByRole("heading", { name: "Updating OpenBot" })),
  ).toBe(true);
  expect(rail.contains(view.getByRole("list", { name: "Update stages" }))).toBe(
    true,
  );
  expect(view.getAllByRole("heading", { level: 1 })).toHaveLength(1);
  expect(
    view.container.querySelector(".update-layout h1, .setup-timeline"),
  ).toBeNull();
  // The update carries on, on the same screen, and opens OpenBot when it is done.
  expect(view.getByRole("heading", { name: "Updating OpenBot" })).toBeTruthy();
  await act(async () =>
    moving.resolve({ from: "v0.3.0", to: "v0.3.1", moved: true }),
  );
  await view.findByRole("heading", { name: "OpenBot is running" });
});

/*
 * Found on Windows I: after an update, "OpenBot is running" with Show OpenBot and Stop OpenBot
 * showed for about five seconds before OpenBot's home came up. The window had said running before
 * it asked to show OpenBot, and the setup page stays on screen until OpenBot's own page replaces it.
 * Start now goes straight from Starting to OpenBot, after an update as after any Start: the running
 * screen never renders while the window becomes OpenBot.
 */
test("Start goes straight from Starting to OpenBot, after an update as after any Start, with no running screen between", async () => {
  handover.holdMs = HANDOVER_HOLD_MS;
  try {
    await handsOverWithoutRunning();
  } finally {
    handover.holdMs = 0;
  }
});

async function handsOverWithoutRunning() {
  for (const updates of [true, false]) {
    setupConnectedLocalStack(
      updates ? "/tmp/handover-after-update" : "/tmp/handover-plain-start",
      localStatus("ready", "valid"),
    );
    const moving = deferred<unknown>();
    if (updates) withOlderDeployment(() => moving.promise);
    const showing = deferred<null>();
    const previous = invokeHandler;
    invokeHandler = async (command, args) =>
      command === "show_openbot" ? showing.promise : previous(command, args);
    const headings: string[] = [];
    const seen = new MutationObserver(() => {
      for (const heading of document.querySelectorAll("h1")) {
        const said = heading.textContent ?? "";
        if (headings.at(-1) !== said) headings.push(said);
      }
    });
    seen.observe(document.body, {
      childList: true,
      subtree: true,
      characterData: true,
    });
    const view = await renderApp();
    if (updates) {
      await waitFor(() =>
        expect(
          invokeCalls.some((call) => call.command === "upgrade_and_start"),
        ).toBe(true),
      );
      await act(async () =>
        moving.resolve({ from: "v0.3.0", to: "v0.3.1", moved: true }),
      );
    }
    await expectHandover();
    // While the window is asked to show OpenBot, and after it answered and OpenBot's page loads.
    await act(async () => new Promise((resolve) => setTimeout(resolve, 200)));
    const heading = updates ? "Updating OpenBot" : "Starting OpenBot";
    expect(view.getByRole("heading", { name: heading })).toBeTruthy();
    // Why the screen is there is said while it updates OpenBot, and not on a plain Start.
    expect(
      view.queryByRole("region", {
        name: "Everything runs on this computer",
      }) !== null,
    ).toBe(false);
    await act(async () => showing.resolve(null));
    await act(async () => new Promise((resolve) => setTimeout(resolve, 200)));
    expect(view.getByRole("heading", { name: heading })).toBeTruthy();
    expect(view.queryByRole("button", { name: "Stop OpenBot" })).toBeNull();
    expect(
      view.queryByRole("button", { name: "Change AI connection" }),
    ).toBeNull();
    seen.disconnect();
    expect(headings).not.toContain("OpenBot is running");
    expect(headings).not.toContain("OpenBot is stopped");
    expect(
      invokeCalls.filter((call) => call.command === "show_openbot"),
    ).toHaveLength(1);
    cleanup();
    invokeCalls = [];
  }
}

/*
 * Start updating OpenBot itself, in the Start journey: what the update is doing now, said from the
 * step running now (`upgrade::now_said`), on the one bar that covers every row. The install and the
 * start report rows of their own as well, and those never take the line over. On Windows the line
 * said "Stopping OpenBot." through a whole start, under a list where every step but the last was
 * complete; later a second row under the journey carried a bar of its own and said the same thing.
 */
test("the journey says the update step running now, never one that finished, on its one bar", async () => {
  setupConnectedLocalStack(
    "/tmp/local-eval-upgrade-steps",
    localStatus("ready", "valid"),
  );
  const moving = deferred<unknown>();
  withOlderDeployment(() => moving.promise);
  const view = await renderApp();
  await waitFor(() =>
    expect(
      invokeCalls.some((call) => call.command === "upgrade_and_start"),
    ).toBe(true),
  );
  const journey = () => view.getByRole("region", { name: "How far along" });
  const release = (detail: string) => ({
    step: "release",
    ok: true,
    running: true,
    detail,
  });
  // What `upgrade_and_start` reports, in order: the release row as each step begins, and the
  // install's and the start's own rows between them. Then what the journey says meanwhile, and the
  // measure under its bar while a download runs.
  const upgrade: [ProgressEvent[], string, string?][] = [
    [
      [
        release(
          "Updating OpenBot. Your Bots, sign-ins and data stay as they are.",
        ),
      ],
      "Getting the update ready",
    ],
    [[release("Stopping OpenBot.")], "Getting the update ready"],
    [[release("Backing up your data.")], "Getting the update ready"],
    [[release("Downloading the update.")], "Downloading the update"],
    [
      [
        release("Installing the update."),
        {
          step: "engine",
          ok: true,
          running: true,
          detail: "Checking the software OpenBot needs.",
        },
        {
          step: "engine",
          ok: true,
          running: false,
          detail: "Docker is answering.",
        },
        {
          step: "images",
          ok: true,
          running: true,
          detail: "Downloading local software.",
          downloads: {
            done: 2,
            total: 5,
            bytes: 600_000_000,
            size: 1_200_000_000,
          },
        },
      ],
      "Downloading the update",
      " · 600.0 MB of 1.2 GB",
    ],
    [
      [
        { step: "images", ok: true, running: false, detail: "Downloaded." },
        {
          step: "installation",
          ok: true,
          running: false,
          detail: "Installed.",
        },
      ],
      "Installing the update",
    ],
    [
      [
        release("Starting OpenBot."),
        {
          step: "services",
          ok: true,
          running: true,
          detail: "starting installed containers",
        },
        { step: "services", ok: true, running: false, detail: "containers up" },
        {
          step: "answering",
          ok: true,
          running: true,
          detail: "Waiting for OpenBot to answer.",
        },
      ],
      "Starting the updated OpenBot",
    ],
  ];
  let fraction = 0;
  for (const [events, said, bytes] of upgrade) {
    for (const event of events) await emitProgress(event);
    expect(
      view.getByRole("heading", { name: "Updating OpenBot" }),
    ).toBeTruthy();
    // A download's measure is said with the download it counts, never as the bar's own caption: on
    // Windows K the time line read "About 2 minutes left · 304.0 MB of 317.0 MB" beside a bar a
    // third full, which counts the whole Start, as the time left does.
    expect(journey().querySelector(".journey-said")?.textContent).toBe(
      `${said}${bytes ?? ""}`,
    );
    expect(
      journey().querySelector(".journey-said .journey-bytes")?.textContent ??
        null,
    ).toBe(bytes ?? null);
    expect(journey().querySelector(".journey-time")?.textContent).not.toMatch(
      /\d B\b|[KMG]B\b/,
    );
    // One bar on the screen, the journey's, and it only moves forward.
    const bars = view.getAllByRole("progressbar");
    expect(bars).toHaveLength(1);
    const value = Number(bars[0]?.getAttribute("value"));
    expect(value).toBeGreaterThanOrEqual(fraction);
    fraction = value;
    // The journey owns the update; its reassurance stays visible without a duplicate current row.
    expect(view.queryByRole("list", { name: "Update progress" })).toBeNull();
    expect(
      view.getByText("Your Bots, sign-ins and data stay as they are."),
    ).toBeTruthy();
    const stages = [
      ...view.container.querySelectorAll(".update-history .steps > .step"),
    ];
    expect(stages.map((row) => row.getAttribute("aria-label"))).toEqual([
      "Setting up OpenBot",
      "Connecting OpenBot",
      "Getting OpenBot ready",
      "Opening OpenBot",
    ]);
    expect(
      stages.slice(0, 3).every((row) => row.textContent?.includes("Complete")),
    ).toBe(true);
    expect(view.container.querySelectorAll(".step-spinner")).toHaveLength(1);
  }
  // Nothing an earlier step said is left on the screen.
  for (const finished of [
    "Stopping OpenBot.",
    "Backing up your data.",
    "Downloading the update.",
    "Installing the update.",
  ])
    expect(view.queryByText(finished)).toBeNull();
  await act(async () =>
    moving.resolve({ from: "v0.3.0", to: "v0.3.1", moved: true }),
  );
  await view.findByRole("heading", { name: "OpenBot is running" });
  expect(view.queryByText("Starting OpenBot.")).toBeNull();
});

test("an upgrade that could not put the previous version back is retried from the Retry its sentence names", async () => {
  setupConnectedLocalStack(
    "/tmp/local-eval-upgrade-stuck",
    localStatus("ready", "valid"),
  );
  const said =
    "OpenBot couldn't update to v0.3.1 or put v0.3.0 back. Choose Retry to try putting it back again.";
  let attempts = 0;
  withOlderDeployment(() => {
    attempts += 1;
    if (attempts === 1)
      throw {
        said,
        detail: "the database backup could not be restored",
      };
    // The second Start puts the previous version back, tries the update again, and keeps v0.3.0.
    return {
      from: "v0.3.0",
      to: "v0.3.1",
      moved: false,
      notice: {
        said: "OpenBot couldn't update to v0.3.1, so it's still on v0.3.0, with your data as it was.",
      },
    };
  });
  const view = await renderApp();
  await view.findByText(said);
  // The button the sentence names is the one on this screen, and there is no Start to choose.
  expect(view.queryByRole("button", { name: /^Start/ })).toBeNull();
  await userEvent.click(view.getByRole("button", { name: "Retry" }));
  await view.findByText(
    "OpenBot couldn't update to v0.3.1, so it's still on v0.3.0, with your data as it was.",
  );
  expect(
    invokeCalls.filter((call) => call.command === "upgrade_and_start"),
  ).toHaveLength(2);
  // Each Retry asks first, and an interrupted upgrade is always due: Start never runs around it.
  expect(invokeCalls.some((call) => call.command === "start_stack")).toBe(
    false,
  );
});

test("an upgrade that did not finish says so on the running screen before handing over", async () => {
  setupConnectedLocalStack(
    "/tmp/local-eval-move-undone",
    localStatus("ready", "valid"),
  );
  const said =
    "OpenBot couldn't update to v0.3.1, so it's still on v0.3.0, with your data as it was.";
  withOlderDeployment({
    from: "v0.3.0",
    to: "v0.3.1",
    moved: false,
    notice: { said, detail: "The image for v0.3.1 could not be pulled." },
  });
  const view = await renderApp();
  await view.findByText(said);
  expect(
    view.getByRole("heading", { name: "OpenBot is running" }),
  ).toBeTruthy();
  expect(view.getByText("Technical details")).toBeTruthy();
  expect(invokeCalls.some((call) => call.command === "start_stack")).toBe(
    false,
  );
  // The release it had is running; the person opens it when they have read why.
  expect(invokeCalls.some((call) => call.command === "show_openbot")).toBe(
    false,
  );
  await userEvent.click(view.getByRole("button", { name: "Show OpenBot" }));
  await waitFor(() =>
    expect(invokeCalls.some((call) => call.command === "show_openbot")).toBe(
      true,
    ),
  );
});

test("Retry after a refused start shows no refusal while the new start runs", async () => {
  // Windows under Podman: Retry after the setting was put right kept "That didn't finish" and the
  // old sentence under Starting OpenBot for the 20 seconds the new start took, until OpenBot opened.
  setupConnectedLocalStack(
    "/tmp/retry-clears-refusal",
    localStatus("ready", "valid"),
  );
  const said =
    "SMTP_HOST is set but MAIL_FROM is not. Set MAIL_FROM to the address OpenBot sends email from, such as OpenBot <openbot@example.com>.";
  let starts = 0;
  let answer: () => void = () => {};
  const previous = invokeHandler;
  invokeHandler = async (command, args) => {
    if (command === "start_stack") {
      starts += 1;
      if (starts === 1)
        throw { said, detail: "the server exited 78 (EX_CONFIG)" };
      await new Promise<void>((resolve) => {
        answer = resolve;
      });
      return null;
    }
    return previous(command, args);
  };
  const view = await renderApp();
  await view.findByText(said);

  await userEvent.click(view.getByRole("button", { name: "Retry" }));
  await waitFor(() => expect(starts).toBe(2));
  expect(view.queryByText(said)).toBeNull();
  expect(view.queryByText("That didn't finish")).toBeNull();

  answer();
  await waitFor(() =>
    expect(invokeCalls).toContainEqual({ command: "show_openbot" }),
  );
});

/** The one screen's buttons by name, and how many of each. */
function counted(view: ReturnType<typeof render>, ...names: string[]) {
  return Object.fromEntries(
    names.map((name) => [name, view.queryAllByRole("button", { name }).length]),
  );
}

/** The page's rows that say they failed, not the sidebar's stages. */
function failedOnPage(view: ReturnType<typeof render>) {
  return [...view.container.querySelectorAll("main > .sheet .step-status.bad")]
    .length;
}

/*
 * A Mac whose own database kept crashing, after #3960 held its update back: the window said
 * "OpenBot is stopped / ready to reopen" over a Failed row with a Retry and the logs of its own, then
 * a card with the logs again, and Repair installation beside Repair database. Now it is a screen of
 * its own: what is wrong, what Repair does, Repair as the one action, the logs once. Repaired, it
 * starts again, which runs the update it held back.
 */
test("a database that keeps crashing has a screen of its own, with Repair its one action, which then updates", async () => {
  setupConnectedLocalStack(
    "/tmp/database-crashing-screen",
    localStatus("ready", "valid"),
  );
  let repaired = false;
  withOlderDeployment(() => {
    if (!repaired)
      throw {
        said: "OpenBot's database keeps crashing, so OpenBot didn't update and nothing was changed.",
        detail:
          "database health: killed (3 crash restarts in the window, last signal 9, 0 container restarts)",
        repair_database: true,
        out_of_memory: true,
      };
    return { from: "v0.3.0", to: "v0.3.1", moved: true };
  });
  const previous = invokeHandler;
  invokeHandler = async (command, args) => {
    if (command === "repair_database") {
      repaired = true;
      return "OpenBot's database is repaired. Your backup is in your OpenBot folder.";
    }
    return previous(command, args);
  };
  const view = await renderApp();
  await view.findByRole("button", { name: "Repair database" });
  expect(
    view.getByRole("heading", { level: 1, name: DATABASE_CRASHING_HEADING }),
  ).toBeTruthy();
  expect(
    counted(
      view,
      "Repair database",
      "Retry",
      "Try again",
      "Repair installation",
      "Copy logs",
      "Save to a file",
    ),
  ).toEqual({
    "Repair database": 1,
    Retry: 0,
    "Try again": 0,
    "Repair installation": 0,
    "Copy logs": 1,
    "Save to a file": 1,
  });
  // No card that says something didn't finish, and no Failed row: on the page or in the sidebar,
  // whose stage waits on the person.
  expect(view.queryAllByRole("alert")).toHaveLength(0);
  expect(failedOnPage(view)).toBe(0);
  const sidebar = view.getByRole("complementary", { name: "OpenBot progress" });
  expect(sidebar.querySelectorAll(".step-status.bad")).toHaveLength(0);
  // Memory is read from the marker, not the sentence: the line under the heading says it.
  expect(view.container.querySelector("main .lede")?.textContent).toBe(
    databaseCrashingSaid({ said: "", out_of_memory: true }),
  );

  await userEvent.click(view.getByRole("button", { name: "Repair database" }));
  await expectHandover();
  expect(
    invokeCalls
      .map((call) => call.command)
      .filter((command) =>
        ["repair_database", "upgrade_and_start", "start_stack"].includes(
          command,
        ),
      ),
  ).toEqual(["upgrade_and_start", "repair_database", "upgrade_and_start"]);
});

/*
 * Every failed Start on the returning screen, not only the database's: the reason was said twice,
 * once as a row that said "OpenBot did not start." with a Retry and the logs, again in a card with
 * the logs a second time, under "ready to reopen" and a sidebar that said something else. Now the
 * card is the page, with one Retry and the logs once, and the sidebar and heading say it didn't
 * start.
 */
test("a failed Start on the returning screen says why once, with one Retry and the logs once", async () => {
  setupConnectedLocalStack(
    "/tmp/failed-start-once",
    localStatus("ready", "valid"),
  );
  const said =
    "Something else on this computer is using a port OpenBot needs. Close it, or restart the computer, and try again.";
  let starts = 0;
  const previous = invokeHandler;
  invokeHandler = async (command, args) => {
    if (command === "start_stack" && starts++ === 0)
      throw {
        said,
        detail: "Bind for 0.0.0.0:3010 failed: port is already allocated",
      };
    return previous(command, args);
  };
  const view = await renderApp();
  await view.findByText(said);
  expect(view.getAllByRole("alert")).toHaveLength(1);
  expect(
    counted(view, "Retry", "Try again", "Copy logs", "Save to a file"),
  ).toEqual({ Retry: 1, "Try again": 0, "Copy logs": 1, "Save to a file": 1 });
  // No row on the page beside the card: the sidebar names the stage that failed.
  expect(failedOnPage(view)).toBe(0);
  expect(view.container.querySelectorAll("main > .sheet .step")).toHaveLength(
    0,
  );
  const sidebar = view.getByRole("complementary", { name: "OpenBot progress" });
  expect(sidebar.querySelectorAll(".step-status.bad")).toHaveLength(1);
  expect(sidebar.querySelector(".rail-title")?.textContent).toBe(
    view.getByRole("heading", { level: 1 }).textContent,
  );
  expect(view.container.querySelector("main .lede")).toBeNull();

  await userEvent.click(view.getByRole("button", { name: "Retry" }));
  await expectHandover();
  expect(starts).toBe(2);
});

test("relaunch never starts a local stack that is not exactly ready and valid", async () => {
  for (const [readiness, licence, said] of [
    [
      "unknown",
      "unknown",
      "OpenBot started, and hasn't said yet whether it's ready.",
    ],
    ["ready", "invalid", "The evaluation license is not valid."],
    [
      "degraded",
      "valid",
      "OpenBot is running but not working properly. Retry to start it again.",
    ],
  ]) {
    setupConnectedLocalStack(
      `/tmp/local-eval-${readiness}-${licence}`,
      localStatus(readiness, licence),
    );
    const view = await renderApp();
    await view.findByText(said);
    expect(view.getByRole("button", { name: "Retry" })).toBeTruthy();
    expect(invokeCalls.some((call) => call.command === "start_stack")).toBe(
      false,
    );
    cleanup();
    invokeCalls = [];
  }
});

/**
 * A dogfooding Mac, 30 days after setup, on 1.2.7 and again on 1.2.18: "OpenBot is stopped. Getting
 * OpenBot ready: Failed. The evaluation licence has expired." Retry read the same licence forever,
 * and nothing said what to do. The relaunch now renews it, asking the person for the agreement
 * CopilotKit wants for each renewal, and OpenBot starts.
 */
test("relaunch with an ended licence renews it once the person accepts, and starts", async () => {
  let renewed = false;
  const renewals: unknown[] = [];
  setupConnectedLocalStack(
    "/tmp/local-eval-licence-ended",
    localStatus("stopped", "expired"),
  );
  withLocalCli({
    local_eval_terms: {
      status: "required",
      accepted: false,
      version: "developer-edition-2026-10-01-web",
      url: "https://copilotkit.ai/legal/developer-edition",
      organizationName: "Acme",
    },
    renew_local_eval: (args: { acceptedEulaVersion: string | null }) => {
      renewals.push(args.acceptedEulaVersion);
      if (args.acceptedEulaVersion === null)
        return {
          ...localStatus("unknown", "unknown"),
          outcome: "blocked",
          stack: null,
          reason: "eula-acceptance-required",
        };
      renewed = true;
      return localStatus("unknown", "unknown");
    },
    run_local_eval: () =>
      !renewed
        ? localStatus("stopped", "expired")
        : localStatus("ready", "valid"),
  });
  const view = await renderApp();
  const accept = await view.findByRole("button", { name: "Accept and renew" });
  expect(renewals).toEqual([null]);
  expect(invokeCalls.some((call) => call.command === "start_stack")).toBe(
    false,
  );
  await userEvent.click(accept);
  await waitFor(() =>
    expect(invokeCalls.some((call) => call.command === "start_stack")).toBe(
      true,
    ),
  );
  expect(renewals).toEqual([null, "developer-edition-2026-10-01-web"]);
});

/**
 * What `run_local_eval` answers for `status` from the CLI this app pins, for a back end whose
 * update to 0.16.0-rc.9 stopped at the image download. `local_eval_ipc_tests.rs` runs the real CLI
 * over that record and checks its answers are these, so the window is tested against what the CLI
 * really says.
 */
const pinnedCli = JSON.parse(
  readFileSync(
    new URL(
      "../src-tauri/test-fixtures/local-eval/update-did-not-finish.json",
      import.meta.url,
    ),
    "utf8",
  ),
);
const KEPT_RELEASE =
  "The OpenBot update didn't finish downloading, so OpenBot is running the version it had. It tries again the next time it starts.";

/** `local update` as the CLI answers when it stops at the image download again. */
const updateFailed = {
  ...localStatus("unknown", "unknown"),
  outcome: "failed",
  stack: null,
  reason: "local-command-failed",
};

/** A connected stack whose `status` answers come from `statuses`, in turn, and whose update fails. */
function withUnfinishedUpdate(root: string, statuses: unknown[]) {
  setupConnectedLocalStack(root, statuses[0]);
  let asked = 0;
  withLocalCli({
    run_local_eval: (args: { action: string }) => {
      if (args.action === "update") return updateFailed;
      if (args.action !== "status")
        throw new Error(`unexpected ${args.action}`);
      asked += 1;
      return statuses[Math.min(asked, statuses.length) - 1];
    },
  });
}

function localActions() {
  return invokeCalls
    .filter((call) => call.command === "run_local_eval")
    .map((call) => (call.args as { action: string }).action);
}

/** OpenBot started on the back end's own addresses, said why on the running screen, and waits. */
async function startedOnKeptRelease(
  view: Awaited<ReturnType<typeof renderApp>>,
) {
  // Information, not a failure: said as a status, with no alert and no setup help beside it.
  expect((await view.findByRole("status")).textContent).toBe(KEPT_RELEASE);
  expect(view.queryByRole("alert")).toBeNull();
  expect(view.queryByRole("link", { name: "Get setup help" })).toBeNull();
  expect(
    view.getByRole("heading", { name: "OpenBot is running" }),
  ).toBeTruthy();
  expect(
    view.queryByText(
      "OpenBot is running but not working properly. Retry to start it again.",
    ),
  ).toBeNull();
  expect(
    view.queryByRole("heading", { name: "OpenBot is stopped" }),
  ).toBeNull();
  expect(getStartStackPayload()).toMatchObject({
    apiUrl: "http://localhost:18082",
    gatewayWsUrl: "ws://localhost:14401",
  });
  // The person reads the notice, then opens OpenBot on the release it has.
  expect(invokeCalls.some((call) => call.command === "show_openbot")).toBe(
    false,
  );
  await userEvent.click(view.getByRole("button", { name: "Show OpenBot" }));
  await waitFor(() =>
    expect(invokeCalls.some((call) => call.command === "show_openbot")).toBe(
      true,
    ),
  );
}

/**
 * Found on 0.3.3 on a slow connection. Start began updating the back end from 0.16.0-rc.5 to
 * 0.16.0-rc.9; the CLI stopped downloading one image at its own limit and kept the update on
 * record. Nothing in the cluster had changed and every check passed, but the CLI said `degraded`,
 * and the window said "OpenBot is running but not working properly. Retry to start it again." and stopped OpenBot.
 */
test("an update that did not finish opens OpenBot on the release the backend runs, and says so", async () => {
  const after = pinnedCli.updateDidNotFinish;
  // The same stack before the update: ready on rc.5, with rc.9 to install.
  const before = {
    ...after,
    readiness: "ready",
    stack: {
      ...after.stack,
      step: "ready",
      hasFailedStep: false,
      updateInProgress: false,
      unfinishedUpdate: null,
    },
  };
  withUnfinishedUpdate("/tmp/local-eval-update-did-not-finish", [
    before,
    after,
  ]);
  const view = await renderApp();
  await startedOnKeptRelease(view);
  expect(localActions()).toEqual(["status", "update", "status"]);
});

test("the next Start tries the update again on a backend that is still running", async () => {
  withUnfinishedUpdate("/tmp/local-eval-update-again-running", [
    pinnedCli.updateDidNotFinish,
  ]);
  const view = await renderApp();
  await startedOnKeptRelease(view);
  expect(localActions()).toEqual(["status", "update", "status"]);
});

/**
 * Quit stops the back end. With the update on record, the CLI refuses `local start`
 * (`update_recovery_required`) and names `local update`, which starts the stack itself.
 */
test("the next Start after Quit tries the update again, and never asks the CLI to start", async () => {
  withUnfinishedUpdate("/tmp/local-eval-update-again-stopped", [
    pinnedCli.stoppedByQuit,
    pinnedCli.updateDidNotFinish,
  ]);
  const view = await renderApp();
  await startedOnKeptRelease(view);
  expect(localActions()).toEqual(["status", "update", "status"]);
});

/**
 * With the update on record the CLI refuses `local start`, so the update is tried again, once.
 * When it stops again the check still fails, and that is not the release the stack had running.
 */
test("a backend whose check fails is still not healthy, with an update on record or not", async () => {
  withUnfinishedUpdate("/tmp/local-eval-update-check-fails", [
    pinnedCli.apiCheckFails,
  ]);
  const view = await renderApp();
  await view.findByText(
    "OpenBot is running but not working properly. Retry to start it again.",
  );
  expect(
    view.getByRole("heading", { name: "OpenBot is stopped" }),
  ).toBeTruthy();
  expect(view.getByRole("button", { name: "Retry" })).toBeTruthy();
  expect(view.queryByText(KEPT_RELEASE)).toBeNull();
  expect(localActions()).toEqual(["status", "update", "status"]);
  expect(invokeCalls.some((call) => call.command === "start_stack")).toBe(
    false,
  );
});

test("relaunch waits for Start when auto-start is off, interrupted, or the stack is not connected", async () => {
  for (const [name, overrides, failure] of [
    ["auto-start-off", { autoStart: false }, null],
    [
      "not-connected",
      {
        localEval: {
          stack: "local-abc123",
          ownership: "created",
          phase: "installed",
        },
      },
      null,
    ],
    ["interrupted", {}, { said: "OpenBot stopped unexpectedly." }],
  ] as const) {
    setupConnectedLocalStack(
      `/tmp/local-eval-${name}`,
      localStatus("ready", "valid"),
      overrides,
    );
    if (failure) {
      const previous = invokeHandler;
      invokeHandler = async (command, args) =>
        command === "last_failure" ? failure : previous(command, args);
    }
    const view = await renderApp();
    await view.findByRole("heading", { name: "OpenBot is stopped" });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(localSequence()).toEqual([]);
    await userEvent.click(view.getByRole("button", { name: "Start OpenBot" }));
    await waitFor(() => expect(localSequence()).toContain("start_stack"));
    cleanup();
    invokeCalls = [];
  }
});

test("Back from a stopped Finishing setup keeps the AI already chosen", async () => {
  setupRootConfiguration("/tmp/back-preserves-setup", async () =>
    emptyConfiguration(),
  );
  withLocalCli({
    set_up_local_eval: {
      ...localStatus("unknown", "unknown"),
      outcome: "blocked",
      stack: null,
      reason: "docker-unavailable",
    },
  });
  const view = await renderApp();
  await installLocal(view);
  await chooseOpenAi(view);
  await view.findByRole("heading", { name: "Finishing setup" });
  await userEvent.click(await view.findByRole("button", { name: "Back" }));
  expect(view.getByRole("heading", { name: "Connect your AI" })).toBeTruthy();
  expect(view.getByRole("radio", { name: /OpenAI/ })).toHaveProperty(
    "checked",
    true,
  );
  expect(view.getByLabelText("OpenAI API key")).toHaveProperty(
    "value",
    "model-test-key",
  );
  expect(installationCalls()).toHaveLength(1);
  expect(invokeCalls.some((call) => call.command === "start_stack")).toBe(
    false,
  );
});

test("a provider sign-in can be tried again on the AI step without installing again", async () => {
  setupRootConfiguration("/tmp/provider-retry", async () =>
    emptyConfiguration(),
  );
  let signIns = 0;
  withLocalCli({
    ...readyLocal(),
    providers: [
      {
        id: "openai",
        name: "OpenAI",
        summary: "Use OpenAI",
        logins: ["plan"],
        mark: null,
        caution: null,
      },
    ],
    begin_chatgpt_sign_in: () => {
      if (++signIns === 1) throw { said: "Sign-in was interrupted." };
      return "https://sign-in.example";
    },
    finish_chatgpt_sign_in: "synthetic-token",
  });
  const view = await renderApp();
  await reachAi(view);
  await userEvent.click(await view.findByRole("radio", { name: /OpenAI/ }));
  await userEvent.click(
    view.getByRole("button", { name: "Sign in with OpenAI" }),
  );
  await view.findByText("Sign-in was interrupted.");
  await userEvent.click(
    view.getByRole("button", { name: "Sign in with OpenAI" }),
  );
  // Signed in, so on by itself after a second showing the tick, and OpenBot opens once started.
  await openFromFinishing(view, 4000);
  expect(signIns).toBe(2);
  expect(installationCalls()).toHaveLength(1);
  expect(getStartStackPayload().model).toMatchObject({
    provider: "openai",
    login: "plan",
    token: "synthetic-token",
  });
});

test("a failed automatic reopen offers recovery without retrying or installing", async () => {
  setupConnectedLocalStack(
    "/tmp/reopen-failure",
    localStatus("ready", "valid"),
  );
  const previous = invokeHandler;
  invokeHandler = async (command, args) => {
    if (command === "start_stack")
      throw { said: "Return to Install and try again." };
    return previous(command, args);
  };
  const view = await renderApp();
  expect((await view.findByRole("alert")).textContent).toContain(
    "Return to Install and try again.",
  );
  expect(
    invokeCalls.filter((call) => call.command === "start_stack"),
  ).toHaveLength(1);
  expect(installationCalls()).toHaveLength(0);
  expect(view.getByRole("button", { name: "Retry" })).toHaveProperty(
    "disabled",
    false,
  );
  await userEvent.click(
    view.getByRole("button", { name: "Change installation" }),
  );
  expect(view.getByRole("button", { name: "Install OpenBot" })).toBeTruthy();
});

test("menu Stop retains the installed root for explicit Start without the wizard", async () => {
  const root = "/tmp/menu-stopped-installation";
  setupConnectedLocalStack(root, localStatus("ready", "valid"), {
    autoStart: false,
  });
  const view = await renderApp();
  await view.findByRole("heading", { name: "OpenBot is stopped" });
  expect(invokeCalls.some((call) => call.command === "start_stack")).toBe(
    false,
  );
  await userEvent.click(view.getByRole("button", { name: "Start OpenBot" }));
  await waitFor(() =>
    expect(invokeCalls).toContainEqual({ command: "show_openbot" }),
  );
  expect(getStartStackPayload()).toMatchObject({
    root,
    harness: { id: "mastra" },
  });
  expect(installationCalls()).toHaveLength(0);
});

/**
 * Start in the Status window, after Stop: this window's own Start OpenBot, run here. Before, the
 * Status window offered no Start for the app, and its services' Start brought up the services only,
 * leaving OpenBot stopped until Start OpenBot here. Asked while this page loads (Stop sends the
 * window back to setup), the page takes it once the saved setup is read; asked once the stopped
 * screen shows, the native side says so (`setup:start`). Either way, once.
 */
test("Start from the Status window after Stop starts OpenBot as Start OpenBot does", async () => {
  for (const asked of ["while loading", "on the stopped screen"] as const) {
    const root = "/tmp/status-window-start";
    setupConnectedLocalStack(root, localStatus("ready", "valid"), {
      autoStart: false,
    });
    let pending = asked === "while loading";
    const previous = invokeHandler;
    invokeHandler = async (command, args) => {
      if (command === "take_start_asked") {
        const taken = pending;
        pending = false;
        return taken;
      }
      return previous(command, args);
    };
    const view = await renderApp();
    if (asked === "on the stopped screen") {
      await view.findByRole("heading", { name: "OpenBot is stopped" });
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(localSequence()).toEqual([]);
      pending = true;
      await act(async () => {
        for (const listener of startAskedListeners) listener();
      });
    }
    await waitFor(() =>
      expect(invokeCalls).toContainEqual({ command: "show_openbot" }),
    );
    // The same Start as the button's: the services checked, then OpenBot started and shown.
    expect(localSequence()).toEqual([
      "run_local_eval",
      "start_stack",
      "show_openbot",
    ]);
    expect(getStartStackPayload()).toMatchObject({
      root,
      ...LOCAL_ADDRESSES,
      harness: { id: "mastra" },
    });
    expect(installationCalls()).toHaveLength(0);
    cleanup();
    invokeCalls = [];
  }
});

/**
 * The Status window says Starting OpenBot… from its Start until it hears the start is over. Asked
 * while this window has something to ask first, here Connect your AI, the ask is spent and nothing
 * starts: the Status window is told so, and offers Start again. Before, it was never told.
 */
test("a Status window Start this window can't run yet is said to be over", async () => {
  setupRootConfiguration("/tmp/installed-before-signin", async () => ({
    ...emptyConfiguration(),
    installation: { harness: { id: "langgraph" } },
    localEval: {
      stack: "local-abc123",
      ownership: "created",
      phase: "installed",
    },
  }));
  withLocalCli({});
  let pending = true;
  const previous = invokeHandler;
  invokeHandler = async (command, args) => {
    if (command === "take_start_asked") {
      const taken = pending;
      pending = false;
      return taken;
    }
    if (command === "start_from_status_ended") return null;
    return previous(command, args);
  };
  const view = await renderApp();
  expect(
    await view.findByRole("heading", { name: "Connect your AI" }),
  ).toBeTruthy();
  await waitFor(() =>
    expect(invokeCalls).toContainEqual({
      command: "start_from_status_ended",
      args: undefined,
    }),
  );
  expect(invokeCalls.some((call) => call.command === "start_stack")).toBe(
    false,
  );
});

test("a completed installation with a recorded stack resumes at the AI step when it has never launched", async () => {
  setupRootConfiguration("/tmp/installed-before-signin", async () => ({
    ...emptyConfiguration(),
    installation: { harness: { id: "langgraph" } },
    localEval: {
      stack: "local-abc123",
      ownership: "created",
      phase: "installed",
    },
  }));
  withLocalCli({});
  const view = await renderApp();
  expect(
    await view.findByRole("heading", { name: "Connect your AI" }),
  ).toBeTruthy();
  expect(view.queryByRole("button", { name: "Install" })).toBeNull();
  expect(installationCalls()).toHaveLength(0);
  expect(invokeCalls.some((call) => call.command === "start_stack")).toBe(
    false,
  );
});

/** What an earlier app saved for an installation it connected to hosted Intelligence. */
function previouslyHostedConfiguration(harness: string) {
  return {
    values: {
      INTELLIGENCE_API_KEY: "synthetic-hosted-key",
      INTELLIGENCE_API_URL: "https://api.intelligence.copilotkit.ai",
      INTELLIGENCE_GATEWAY_WS_URL: "wss://realtime.intelligence.copilotkit.ai",
      OPENBOT_ORGANIZATION_AUTH_URL: "https://company.example",
    },
    saved: { ...savedOpenAiConfiguration().saved, model: "open-ai-api-key" },
    launch: { harness: { id: harness } },
    installation: { harness: { id: harness } },
    autoStart: true,
  };
}

test("an installation an earlier app connected to hosted Intelligence starts at the first screen, and Install checks it again", async () => {
  const root = "/tmp/previously-hosted";
  setupRootConfiguration(root, async () =>
    previouslyHostedConfiguration(DEFAULT_HARNESS),
  );
  withLocalCli(readyLocal());
  const view = await renderApp();
  await view.findByRole("heading", { name: "Set up OpenBot" });
  expect(buttons(view)).toEqual(["Connect to it", "Install"]);
  await new Promise((resolve) => setTimeout(resolve, 20));
  // Nothing hosted is started, and nothing local either, until Install.
  expect(
    invokeCalls.some((call) =>
      ["start_stack", "run_local_eval", "set_up_local_eval"].includes(
        call.command,
      ),
    ),
  ).toBe(false);
  await installLocal(view);
  await view.findByRole("heading", { name: "Connect your AI" });
  // Install still runs: the native side keeps the finished install of the same Bot, but only after
  // it has the engine answering. On Windows a recorded install whose Podman was gone was skipped
  // here, and the account step waited forever for OpenBot's own machine that nobody made.
  expect(installationCalls()).toEqual([
    {
      command: "prepare_installation",
      args: { root, harness: { id: DEFAULT_HARNESS } },
    },
  ]);
  await userEvent.click(view.getByRole("radio", { name: /OpenAI/ }));
  await userEvent.click(view.getByRole("button", { name: "Continue" }));
  await openFromFinishing(view);
  expect(localSequence()).toEqual([
    "set_up_local_eval",
    "connect_local_eval",
    "run_local_eval",
    "start_stack",
    "show_openbot",
  ]);
  // Started against the local stack, with nothing of the hosted connection.
  expect(getStartStackPayload()).toEqual({
    root,
    ...LOCAL_ADDRESSES,
    harness: { id: DEFAULT_HARNESS },
    model: { provider: "openai", login: "api-key", saved: true },
  });
});

/**
 * A Mac updated from 1.0.3 to 1.1.2 with its local backend gone came back to the first screen. Its
 * install asked for the new default Bot, which the folder's release, still 1.0.3 until Start moves
 * it, did not have, and failed every time. The native side now installs the Bot the folder has
 * (`harness::the_release_includes`) and says which, and Start asks for that one.
 */
test("Start asks for the Bot the install put in when the folder's release lacked the default", async () => {
  const root = "/tmp/older-release-folder";
  setupRootConfiguration(root, async () =>
    previouslyHostedConfiguration("langgraph"),
  );
  withLocalCli({
    ...readyLocal(),
    prepare_installation: async () => ({ id: "langgraph" }),
  });
  const view = await renderApp();
  await view.findByRole("heading", { name: "Set up OpenBot" });
  await installLocal(view);
  await view.findByRole("heading", { name: "Connect your AI" });
  expect(installationCalls()).toEqual([
    {
      command: "prepare_installation",
      args: { root, harness: { id: DEFAULT_HARNESS } },
    },
  ]);
  await userEvent.click(view.getByRole("radio", { name: /OpenAI/ }));
  await userEvent.click(view.getByRole("button", { name: "Continue" }));
  await openFromFinishing(view);
  expect(getStartStackPayload()).toEqual({
    root,
    ...LOCAL_ADDRESSES,
    harness: { id: "langgraph" },
    model: { provider: "openai", login: "api-key", saved: true },
  });
});

test("a previously hosted installation of another Bot installs the default Bot", async () => {
  const root = "/tmp/previously-hosted-crewai";
  setupRootConfiguration(root, async () =>
    previouslyHostedConfiguration("crewai"),
  );
  withLocalCli(readyLocal());
  const view = await renderApp();
  await view.findByRole("heading", { name: "Set up OpenBot" });
  expect(invokeCalls.some((call) => call.command === "start_stack")).toBe(
    false,
  );
  await installLocal(view);
  await view.findByRole("heading", { name: "Connect your AI" });
  expect(installationCalls()).toEqual([
    {
      command: "prepare_installation",
      args: { root, harness: { id: DEFAULT_HARNESS } },
    },
  ]);
});

test.each(["model", "intelligence"])(
  "a runtime %s authentication notification focuses refresh without adopting the running app",
  async (connection) => {
    useInterruptedShutdownSetup();
    const previous = invokeHandler;
    invokeHandler = async (command, args) => {
      if (command === "last_failure")
        return { said: "Connection was refused.", connection };
      if (command === "already_running") return true;
      return previous(command, args);
    };
    const view = await renderApp();
    expect(
      view.getByRole("heading", {
        name:
          connection === "model"
            ? "Refresh your AI connection"
            : "Finishing setup",
      }),
    ).toBeTruthy();
    expect(
      invokeCalls.some((call) =>
        ["start_stack", "show_openbot", "already_running"].includes(
          call.command,
        ),
      ),
    ).toBe(false);
    expect(installationCalls()).toHaveLength(0);
    expect(view.queryByRole("button", { name: "Install" })).toBeNull();
  },
);

test.each(["model", "intelligence"])(
  "an unavailable saved %s connection opens only its refresh screen and returns to the existing app",
  async (connection) => {
    const root = "/tmp/installed-refresh";
    setupConnectedLocalStack(root, localStatus("ready", "valid"));
    const previous = invokeHandler;
    let starts = 0;
    invokeHandler = async (command, args) => {
      if (command === "start_stack" && starts++ === 0)
        throw {
          said:
            connection === "model"
              ? "That saved OpenAI API key is no longer available."
              : "OpenBot's connection to its backend on this computer is no longer available. Set up the backend again.",
          connection,
        };
      return previous(command, args);
    };
    const view = await renderApp();
    await view.findByRole("heading", {
      name:
        connection === "model"
          ? "Refresh your AI connection"
          : "Finishing setup",
    });
    expect(
      view
        .getAllByRole("alert")
        .some((alert) => alert.textContent?.includes("no longer available")),
    ).toBe(true);
    expect(view.queryByRole("button", { name: "Install" })).toBeNull();
    if (connection === "model") {
      // The provider's fields render after the heading: wait for the one typed into.
      await userEvent.type(
        await view.findByLabelText("OpenAI API key"),
        "refreshed-provider-key",
      );
      await userEvent.click(view.getByRole("button", { name: "Continue" }));
    } else {
      await userEvent.click(view.getByRole("button", { name: "Retry" }));
    }
    await waitFor(() =>
      expect(invokeCalls).toContainEqual({ command: "show_openbot" }),
    );
    const startsMade = invokeCalls.filter(
      (call) => call.command === "start_stack",
    );
    expect(startsMade).toHaveLength(2);
    expect(startsMade[1].args).toMatchObject({
      root,
      harness: { id: "mastra" },
      ...(connection === "model"
        ? { model: { apiKey: "refreshed-provider-key" } }
        : {}),
    });
    expect(installationCalls()).toHaveLength(0);
  },
);

const INSTALL_AGAIN = {
  said: "Finish installing OpenBot's local software before signing in or starting. Return to Install and try again.",
  connection: "installation",
};

/**
 * An installation from an earlier app, saved Claude plan sign-in and all, opened by a newer one:
 * its deployment is one this app cannot start, so Start is refused until Install lays out the new
 * one, and the window installs again by itself.
 *
 * Seen on a Mac replacing OpenBot 0.3.1: Starting OpenBot, then Installing OpenBot under an alert
 * "OpenBot did not start", then "Refresh your AI connection", though nothing about the sign-in had
 * changed and Continue with it started OpenBot at once. The Start was only waiting on the install,
 * and after the install it carries on with the saved sign-in.
 */
async function reopenAfterUpdate(
  root: string,
  startStack: (starts: number) => unknown,
) {
  setupConnectedLocalStack(root, localStatus("ready", "valid"), {
    saved: { ...savedOpenAiConfiguration().saved, model: "claude-plan" },
    // Installed with the default Bot, as the window itself installs: what it recorded as finished
    // has to be installed again all the same. Saved by an earlier app, whose default Bot was the
    // Python LangGraph image (`langgraph`): this window still knows it as the installation it is
    // returning to, now that the default is the TypeScript one.
    launch: { harness: { id: "langgraph" } },
  });
  const installed = deferred<null>();
  const previous = invokeHandler;
  let starts = 0;
  invokeHandler = async (command, args) => {
    if (command === "start_stack") return startStack(++starts);
    if (command === "prepare_installation") return installed.promise;
    return previous(command, args);
  };
  const view = await renderApp();
  await view.findByRole("heading", { name: "Installing OpenBot" });
  return { view, installed };
}

function startsMade() {
  return invokeCalls.filter((call) => call.command === "start_stack");
}

test("a Start that waits for the install it asked for carries on with the saved sign-in", async () => {
  const root = "/tmp/installed-upgrade";
  const { view, installed } = await reopenAfterUpdate(root, (starts) => {
    if (starts === 1) throw INSTALL_AGAIN;
    return null;
  });
  // Waiting on the install is not a Start that failed.
  expect(view.queryByRole("alert")).toBeNull();
  expect(view.queryByText(/did not start/)).toBeNull();
  expect(
    invokeCalls.find((call) => call.command === "prepare_installation")?.args,
  ).toMatchObject({ root });

  await act(async () => installed.resolve(null));
  await view.findByRole("heading", { name: "OpenBot is running" });
  // Never asked to pick the AI it already had.
  expect(
    view.queryByRole("heading", { name: /AI connection|Connect your AI/ }),
  ).toBeNull();
  expect(view.queryByRole("alert")).toBeNull();
  expect(startsMade()).toHaveLength(2);
  expect(startsMade()[1].args).toMatchObject({
    root,
    ...LOCAL_ADDRESSES,
    model: { provider: "anthropic", login: "plan", saved: true },
  });
  expect(
    invokeCalls.filter((call) => call.command === "show_openbot"),
  ).toHaveLength(1);
  expect(
    invokeCalls.filter((call) => call.command === "prepare_installation"),
  ).toHaveLength(1);
});

/**
 * An image list something outside OpenBot deleted: Start says it is an unfinished install, the
 * window installs (which downloads only the list again) and starts, with no "does not include the
 * Bot you picked" and nothing for the person to choose.
 */
test("a Start refused for a missing image list installs it again and starts", async () => {
  const root = "/tmp/installed-image-list-gone";
  const { view, installed } = await reopenAfterUpdate(root, (starts) => {
    if (starts === 1)
      throw {
        ...INSTALL_AGAIN,
        detail: `The image list ${root}/container-images.json is missing. Install downloads it again.`,
      };
    return null;
  });
  expect(view.queryByRole("alert")).toBeNull();
  expect(view.queryByText(/does not include/)).toBeNull();

  await act(async () => installed.resolve(null));
  await view.findByRole("heading", { name: "OpenBot is running" });
  expect(view.queryByRole("alert")).toBeNull();
  expect(view.queryByText(/does not include/)).toBeNull();
  expect(startsMade()).toHaveLength(2);
  expect(
    invokeCalls.filter((call) => call.command === "prepare_installation"),
  ).toHaveLength(1);
});

test("a saved sign-in refused after the install sends the person to refresh it", async () => {
  const root = "/tmp/installed-upgrade-refused-sign-in";
  const { view, installed } = await reopenAfterUpdate(root, (starts) => {
    if (starts === 1) throw INSTALL_AGAIN;
    throw {
      said: "Your Claude sign-in has expired. Sign in again.",
      connection: "model",
    };
  });
  await act(async () => installed.resolve(null));
  await view.findByRole("heading", { name: "Refresh your AI connection" });
  expect(
    view
      .getAllByRole("alert")
      .some((alert) => alert.textContent?.includes("has expired")),
  ).toBe(true);
  expect(startsMade()).toHaveLength(2);
});

/**
 * Box I, step E: OpenBot's machine was made again, and the backend went with the old one. Start
 * fresh set the backend up again, then Start was refused, because the new machine had none of
 * OpenBot's own software: "Finish installing OpenBot's local software…", an ERROR in the log, and
 * the window went back from Starting OpenBot to Installing OpenBot before it carried on by itself.
 * Start fresh now installs first, then sets up and starts: one journey forward, Install's rows and
 * then Starting's, with nothing refused and no going back.
 */
test("Start fresh after a lost backend installs OpenBot's software first, then sets up and starts, never going back", async () => {
  const root = "/tmp/lost-backend";
  setupConnectedLocalStack(root, localStatus("ready", "valid"));
  const lost = {
    ...localStatus("unknown", "unknown"),
    outcome: "failed",
    stack: null,
    reason: "stack-lost",
  };
  const installed = deferred<null>();
  let installedNow = false;
  let statuses = 0;
  const previous = invokeHandler;
  invokeHandler = async (command, args) => {
    if (command === "run_local_eval")
      return ++statuses === 1 ? lost : previous(command, args);
    if (command === "prepare_installation") {
      await installed.promise;
      installedNow = true;
      return null;
    }
    // As the native side does: the new machine has none of OpenBot's software until Install.
    if (command === "start_stack" && !installedNow) throw INSTALL_AGAIN;
    return previous(command, args);
  };
  const headings = new Set<string>();
  const watch = new MutationObserver(() => {
    for (const heading of document.querySelectorAll("h1"))
      headings.add(heading.textContent ?? "");
  });
  watch.observe(document.body, {
    subtree: true,
    childList: true,
    characterData: true,
  });
  const view = await renderApp();
  await userEvent.click(
    await view.findByRole("button", { name: "Start fresh" }),
  );
  // Install's rows first, on the screen the person was on.
  await view.findByText("Preparing this computer");
  expect(view.getByRole("heading", { name: "Starting OpenBot" })).toBeTruthy();
  expect(localCliCalls().map((call) => call.command)).toEqual([
    "run_local_eval",
  ]);

  await act(async () => installed.resolve(null));
  await view.findByRole("heading", { name: "OpenBot is running" });
  watch.disconnect();
  expect(
    invokeCalls
      .map((call) => call.command)
      .filter((command) =>
        [
          "prepare_installation",
          "set_up_local_eval",
          "connect_local_eval",
          "run_local_eval",
          "start_stack",
          "show_openbot",
        ].includes(command),
      ),
  ).toEqual([
    "run_local_eval",
    "prepare_installation",
    "set_up_local_eval",
    "connect_local_eval",
    "run_local_eval",
    "start_stack",
    "show_openbot",
  ]);
  expect([...headings]).not.toContain("Installing OpenBot");
  expect(view.queryByRole("alert")).toBeNull();
});

test("a Start refused again straight after its install says so, and does not install round in a loop", async () => {
  const { view, installed } = await reopenAfterUpdate(
    "/tmp/installed-upgrade-refused-again",
    () => {
      throw INSTALL_AGAIN;
    },
  );
  await act(async () => installed.resolve(null));
  await view.findByRole("alert", { name: "OpenBot" });
  // The second install the refusal asks for goes to the AI screen, from which Start runs again.
  await view.findByRole("heading", { name: /AI connection|Connect your AI/ });
  await new Promise((resolve) => setTimeout(resolve, 20));
  expect(startsMade()).toHaveLength(2);
  expect(
    invokeCalls.filter((call) => call.command === "prepare_installation"),
  ).toHaveLength(2);
});

test("a refused provider's failure sits in the AI card and goes when another provider is chosen", async () => {
  setupConnectedLocalStack(
    "/tmp/installed-switch-provider",
    localStatus("ready", "valid"),
  );
  const previous = invokeHandler;
  invokeHandler = async (command, args) => {
    if (command === "last_failure")
      return { said: "OpenAI refused the saved API key.", connection: "model" };
    if (command === "providers")
      return [
        {
          id: "openai",
          name: "OpenAI",
          summary: "Use OpenAI.",
          logins: ["api-key"],
          mark: null,
          caution: null,
        },
        {
          id: "anthropic",
          name: "Anthropic",
          summary: "Use Claude.",
          logins: ["api-key"],
          mark: null,
          caution: null,
        },
      ];
    return previous(command, args);
  };
  const view = await renderApp();
  const heading = await view.findByRole("heading", {
    name: "Refresh your AI connection",
  });
  const alert = await view.findByRole("alert");
  expect(alert.textContent).toContain("OpenAI refused the saved API key.");
  // Inside the card it belongs to, not under it.
  expect(alert.closest(".sheet")).toBe(heading.closest(".sheet"));

  await userEvent.click(
    view.getByRole("button", { name: "Choose a different provider" }),
  );
  expect(view.queryByRole("alert")).toBeNull();
  await userEvent.click(view.getByRole("radio", { name: /Anthropic/ }));
  expect(view.queryByRole("alert")).toBeNull();
});

test("reopening a retained root waits for its saved setup without flashing the wizard", async () => {
  const root = "/tmp/reopen-pending-configuration";
  const configuration = deferred<ReturnType<typeof savedOpenAiConfiguration>>();
  setupRootConfiguration(root, async () => configuration.promise);
  const previous = invokeHandler;
  invokeHandler = async (command, args) => {
    if (command === "selected_root") return root;
    return previous(command, args);
  };
  const view = await renderApp();
  expect(
    view.getByRole("heading", { name: "Getting OpenBot ready" }),
  ).toBeTruthy();
  expect(view.queryByRole("button", { name: "Install" })).toBeNull();
  await act(async () => configuration.resolve(savedOpenAiConfiguration()));
  // A retained folder with no successful launch still needs the setup screens.
  expect(await view.findByRole("button", { name: "Install" })).toBeTruthy();
  expect(invokeCalls.some((call) => call.command === "start_stack")).toBe(
    false,
  );
});

function useInterruptedShutdownSetup() {
  const root = "/tmp/interrupted-shutdown-root";
  const notice = "OpenBot had trouble shutting down last time.";
  setupConnectedLocalStack("/tmp/default-root", localStatus("ready", "valid"));
  const previous = invokeHandler;
  invokeHandler = async (command, args) => {
    if (command === "selected_root") return root;
    if (command === "last_failure") return { said: notice };
    return previous(command, args);
  };
  return { root, notice };
}

test("a local Intelligence stack left running at Quit does not hold auto-start, which drops its notice", async () => {
  useInterruptedShutdownSetup();
  const notice = {
    said: "When OpenBot last quit, some of its services didn't stop. They may still be running. Stopping OpenBot again asks them to stop.",
    detail: "Backend stop failed: the CLI timed out",
  };
  const previous = invokeHandler;
  invokeHandler = async (command, args) => {
    if (command === "last_failure") return null;
    if (command === "last_local_eval_stop_failure") return notice;
    return previous(command, args);
  };
  const view = await renderApp();
  await waitFor(() =>
    expect(invokeCalls.some((call) => call.command === "start_stack")).toBe(
      true,
    ),
  );
  // The Start that ran starts those services as its own, and its Stop stops them.
  expect(view.queryByText(notice.said)).toBeNull();
});

test("Stop that fails only for the local Intelligence stack still stops OpenBot", async () => {
  useInterruptedShutdownSetup();
  const previous = invokeHandler;
  invokeHandler = async (command, args) => {
    if (command === "last_failure") return null;
    if (command === "stop_stack")
      throw "Backend stop failed: the CLI timed out";
    return previous(command, args);
  };
  const view = await renderApp();
  await userEvent.click(
    await view.findByRole("button", { name: "Stop OpenBot" }),
  );
  await waitFor(() =>
    expect(view.queryByRole("button", { name: "Stop OpenBot" })).toBeNull(),
  );
  expect(view.getByRole("alert").textContent).toContain(
    "OpenBot stopped, but some of its services didn't. They may still be running.",
  );
});

test("Stop that fails for OpenBot itself keeps OpenBot running", async () => {
  useInterruptedShutdownSetup();
  const previous = invokeHandler;
  invokeHandler = async (command, args) => {
    if (command === "last_failure") return null;
    if (command === "stop_stack")
      throw "Compose down failed: busy\nBackend stop failed: the CLI timed out";
    return previous(command, args);
  };
  const view = await renderApp();
  await userEvent.click(
    await view.findByRole("button", { name: "Stop OpenBot" }),
  );
  await waitFor(() =>
    expect(view.getByRole("alert").textContent).toContain(
      "Compose down failed: busy",
    ),
  );
  expect(view.getByRole("button", { name: "Stop OpenBot" })).toBeTruthy();
});

test("an interrupted shutdown restores saved setup for explicit recovery", async () => {
  const { root, notice } = useInterruptedShutdownSetup();
  const view = await renderApp();
  expect(view.getByRole("alert").textContent).toContain(notice);
  expect(view.queryByRole("button", { name: "Install" })).toBeNull();
  expect(
    view.getByRole("heading", { name: "OpenBot is stopped" }),
  ).toBeTruthy();
  const start = view.getByRole("button", { name: "Start OpenBot" });
  expect(start).toHaveProperty("disabled", false);
  expect(invokeCalls.some((call) => call.command === "start_stack")).toBe(
    false,
  );

  await userEvent.click(start);
  await waitFor(() =>
    expect(invokeCalls).toContainEqual({ command: "show_openbot" }),
  );

  expect(getStartStackPayload()).toEqual({
    root,
    ...LOCAL_ADDRESSES,
    harness: { id: "mastra" },
    model: { provider: "openai", login: "api-key", saved: true },
  });
  expect(
    invokeCalls.filter((call) => call.command === "start_stack"),
  ).toHaveLength(1);
  expect(
    invokeCalls.some((call) =>
      /prepare_|sign_in|^providers$|^harnesses$/.test(call.command),
    ),
  ).toBe(false);
  expect(view.queryByText(notice)).toBeNull();
  expect(invokeCalls).toContainEqual({ command: "show_openbot" });
});

test("the last quit's notices go once Start runs, and a Start that stops says only why", async () => {
  // EC2 Mac: OpenBot quit while its engine machine was stopped. The next launch said "That didn't
  // finish: OpenBot had trouble shutting down last time." over the stopped card, and the card
  // stayed through Start, which stopped at "Getting OpenBot ready" with the engine down, and
  // through Retry: a notice about the last run read as the reason this one stopped. With that
  // one gone, the same card then said the same quit's other notice, about the services it left
  // running, through Start and Retry until OpenBot opened.
  const { notice } = useInterruptedShutdownSetup();
  const leftover =
    "When OpenBot last quit, some of its services didn't stop. They may still be running. Stopping OpenBot again asks them to stop.";
  const engine = { running: false };
  const previous = invokeHandler;
  invokeHandler = async (command, args) => {
    if (command === "wake_engine") return null;
    if (command === "last_local_eval_stop_failure")
      return {
        said: leftover,
        detail: "the backend stack did not stop when OpenBot last quit",
      };
    if (command === "run_local_eval" && !engine.running) {
      return {
        ...localStatus("unknown", "unknown"),
        outcome: "blocked",
        stack: null,
        reason: "docker-unavailable",
      };
    }
    return previous(command, args);
  };
  const view = await renderApp();
  expect(view.getByRole("alert").textContent).toContain(notice);

  await userEvent.click(view.getByRole("button", { name: "Start OpenBot" }));
  // The row that stopped, in the page with what it said; the sidebar has its name only.
  const row = await within(localRegion(view)).findByRole("listitem", {
    name: "Getting OpenBot ready",
  });
  await waitFor(() =>
    expect(row.textContent).toContain(
      "OpenBot can't reach the software it runs on. Retry to start it again.",
    ),
  );
  expect(view.queryByText(notice)).toBeNull();
  expect(view.queryByText(leftover)).toBeNull();
  expect(view.queryByRole("alert")).toBeNull();

  engine.running = true;
  await userEvent.click(view.getByRole("button", { name: "Retry" }));
  await waitFor(() =>
    expect(invokeCalls).toContainEqual({ command: "show_openbot" }),
  );
  expect(view.queryByText(notice)).toBeNull();
  expect(view.queryByText(leftover)).toBeNull();
});

/*
 * The report: somebody on 1.0.0 could not find which AI they had signed in with, or change it.
 * Settings' AI model row has a Change, which stops OpenBot and brings this window back. It opens at
 * the AI screen, the one Change AI connection opens, and the new choice is what starts OpenBot.
 */
test("Settings' Change AI connection opens setup at the AI screen and starts with the new choice", async () => {
  setupConnectedLocalStack(
    "/tmp/settings-change-ai-connection",
    localStatus("ready", "valid"),
    // Stopped in this session, as the Change from Settings leaves it.
    { autoStart: false },
  );
  const previous = invokeHandler;
  let asked = true;
  invokeHandler = async (command, args) => {
    if (command === "take_ai_connection_change") {
      const answer = asked;
      asked = false;
      return answer;
    }
    return previous(command, args);
  };
  const view = await renderApp();
  await view.findByLabelText("OpenAI API key");
  expect(
    view.queryByRole("heading", { name: "OpenBot is stopped" }),
  ).toBeNull();
  expect(invokeCalls.some((call) => call.command === "start_stack")).toBe(
    false,
  );
  await userEvent.type(view.getByLabelText("OpenAI API key"), "new-model-key");
  await userEvent.click(view.getByRole("button", { name: "Continue" }));
  await waitFor(() =>
    expect(invokeCalls).toContainEqual({ command: "show_openbot" }),
  );
  expect(getStartStackPayload()).toMatchObject({
    model: { apiKey: "new-model-key" },
  });
  // Chosen here, so OpenBot's server takes it over a connection changed in the app since.
  expect(
    invokeCalls.filter(
      (call) => call.command === "record_ai_connection_chosen",
    ),
  ).toEqual([
    {
      command: "record_ai_connection_chosen",
      args: {
        root: "/tmp/settings-change-ai-connection",
        // The choice without its key: only what the rule reads.
        model: { provider: "openai", login: "api-key" },
      },
    },
  ]);
});

/*
 * A compatible endpoint set in Desktop's setup (A), then changed in OpenBot's Settings (B). The AI
 * screen shows B, by the host Settings recorded, and nothing of A: the address field is empty, and
 * Continue resumes B, which the server keeps, sending no address and no key. It records no new
 * choice, so the server never takes A back over B.
 */
test("the AI screen after a Settings change shows that endpoint, and Continue sends nothing of the old one", async () => {
  setupConnectedLocalStack(
    "/tmp/settings-endpoint-continue",
    localStatus("ready", "valid"),
    {
      autoStart: false,
      values: { BOT_MODEL: "gpt-4o" },
      saved: {
        model: "compatible-endpoint",
        modelApiKeys: { compatible: true },
        modelSessions: {},
        keptEndpointHost: "10.246.235.20:4011",
      },
    },
  );
  const previous = invokeHandler;
  let asked = true;
  invokeHandler = async (command, args) => {
    if (command === "take_ai_connection_change") {
      const answer = asked;
      asked = false;
      return answer;
    }
    if (command === "providers") {
      return [
        {
          id: "openai-compatible",
          name: "OpenAI-compatible",
          summary: "Use your own endpoint.",
          logins: ["endpoint"],
          mark: null,
          caution: null,
        },
      ];
    }
    return previous(command, args);
  };
  const view = await renderApp();
  const baseUrl = (await view.findByLabelText("Base URL")) as HTMLInputElement;
  expect(baseUrl.value).toBe("");
  expect(
    view.getByText(/Using the endpoint at 10\.246\.235\.20:4011/),
  ).toBeTruthy();
  await userEvent.click(view.getByRole("button", { name: "Continue" }));
  await waitFor(() =>
    expect(invokeCalls).toContainEqual({ command: "show_openbot" }),
  );
  expect(getStartStackPayload().model).toEqual({
    provider: "openai-compatible",
    login: "endpoint",
    model: "gpt-4o",
    saved: true,
  });
  // Desktop's one rule decides whether a choice is recorded
  // (`ai_connection::resumes_kept_endpoint`), so it is given the choice: the window keeps no
  // copy of that rule of its own that could disagree with it.
  expect(
    invokeCalls.filter(
      (call) => call.command === "record_ai_connection_chosen",
    ),
  ).toEqual([
    {
      command: "record_ai_connection_chosen",
      args: {
        root: "/tmp/settings-endpoint-continue",
        model: {
          provider: "openai-compatible",
          login: "endpoint",
          model: "gpt-4o",
          saved: true,
        },
      },
    },
  ]);
});

/*
 * A relaunch resumes the connection it recorded and chooses nothing: the server keeps whichever
 * connection was last changed in the app.
 */
test("a relaunch starts with the saved connection and records no new choice", async () => {
  setupConnectedLocalStack(
    "/tmp/relaunch-keeps-ai-connection",
    localStatus("ready", "valid"),
  );
  await renderApp();
  await waitFor(() =>
    expect(invokeCalls).toContainEqual({ command: "show_openbot" }),
  );
  expect(invokeCalls.some((call) => call.command === "start_stack")).toBe(true);
  expect(
    invokeCalls.some((call) => call.command === "record_ai_connection_chosen"),
  ).toBe(false);
});

test("Back from Settings' Change AI connection shows the stopped screen with Start", async () => {
  setupConnectedLocalStack(
    "/tmp/settings-change-ai-connection-back",
    localStatus("ready", "valid"),
    { autoStart: false },
  );
  const previous = invokeHandler;
  invokeHandler = async (command, args) =>
    command === "take_ai_connection_change" ? true : previous(command, args);
  const view = await renderApp();
  await view.findByLabelText("OpenAI API key");
  await userEvent.click(view.getByRole("button", { name: "Back" }));
  await view.findByRole("heading", { name: "OpenBot is stopped" });
  expect(invokeCalls.some((call) => call.command === "start_stack")).toBe(
    false,
  );
});

test("changing the saved model during recovery still opens OpenBot after Start", async () => {
  useInterruptedShutdownSetup();
  const view = await renderApp();
  await userEvent.click(
    view.getByRole("button", { name: "Change AI connection" }),
  );
  await userEvent.type(view.getByLabelText("OpenAI API key"), "new-model-key");
  await userEvent.click(view.getByRole("button", { name: "Continue" }));
  await waitFor(() =>
    expect(invokeCalls).toContainEqual({ command: "show_openbot" }),
  );
  expect(getStartStackPayload()).toMatchObject({
    model: { apiKey: "new-model-key" },
  });
  expect(view.queryByRole("button", { name: "Ask" })).toBeNull();
});

test.each(["supervisor", "windows"])(
  "automatic reopen respects the existing %s blocker",
  async (blocker) => {
    setupConnectedLocalStack(
      "/tmp/reopen-blocked",
      localStatus("ready", "valid"),
    );
    const previous = invokeHandler;
    invokeHandler = async (command, args) => {
      if (blocker === "supervisor" && command === "last_failure")
        return { said: "The supervisor stopped retrying." };
      if (blocker === "windows" && command === "windows_blocker")
        return "wsl-absent";
      if (command === "windows_blocker_instruction")
        return "Install WSL: run `wsl --install`.";
      return previous(command, args);
    };
    const view = await renderApp();
    await waitFor(() =>
      expect(
        invokeCalls.some((call) => call.command === "already_running"),
      ).toBe(true),
    );
    expect(invokeCalls.some((call) => call.command === "start_stack")).toBe(
      false,
    );
    expect(installationCalls()).toHaveLength(0);
    expect(
      view.getByText(
        blocker === "supervisor"
          ? "The supervisor stopped retrying."
          : "wsl --install",
      ),
    ).toBeTruthy();
  },
);

test("setup records telemetry without a consent gate and deduplicates viewed steps", async () => {
  setupRootConfiguration("/tmp/private-setup-root", async () =>
    emptyConfiguration(),
  );
  withLocalCli({
    record_setup_event: null,
    set_up_local_eval: () => new Promise(() => {}),
  });
  let view!: ReturnType<typeof render>;
  await act(async () => {
    view = render(
      <StrictMode>
        <App />
      </StrictMode>,
    );
  });

  expect(view.queryByRole("checkbox")).toBeNull();
  expect(view.queryByRole("switch")).toBeNull();
  expect(setupEvents()).toEqual([
    { event: { kind: "step_viewed", step: "welcome" } },
  ]);
  await userEvent.click(view.getByRole("button", { name: "Install" }));
  await view.findByRole("heading", { name: "Connect your AI" });

  const events = setupEvents().map(
    (event) => (event as { event: { kind: string; step?: string } }).event,
  );
  expect(events.slice(0, 3)).toEqual([
    { kind: "step_viewed", step: "welcome" },
    { kind: "harness_chosen", harness: "langgraph_ts" } as never,
    { kind: "step_viewed", step: "account" },
  ]);
  expect(events.at(-1)).toEqual({ kind: "step_viewed", step: "model" });
  // Each step once, the development double mount included.
  const viewed = events
    .filter((event) => event.kind === "step_viewed")
    .map((event) => event.step);
  expect(new Set(viewed).size).toBe(viewed.length);
});

test("setup records only model categories and opens OpenBot when telemetry is unavailable", async () => {
  useCompatibleEndpointSetup({});
  const previous = invokeHandler;
  invokeHandler = async (command, args) => {
    if (command === "record_setup_event") throw new Error("offline");
    return previous(command, args);
  };
  const privateUrl = "https://private-model.example/v1";
  const privateKey = "synthetic-secret-endpoint-key";
  const view = await enterCompatibleEndpoint(privateUrl, privateKey);
  await userEvent.click(view.getByRole("button", { name: "Continue" }));
  expect(setupEvents()).toContainEqual({
    event: {
      kind: "model_chosen",
      provider: "compatible",
      credential_path: "api_key",
      custom_base_url: true,
    },
  });
  // Continue starts OpenBot, and it opens even though no event could be recorded.
  await openFromFinishing(view);
  const serialized = JSON.stringify(setupEvents());
  for (const privateValue of [
    privateUrl,
    privateKey,
    "local-model",
    "/tmp/openbot-app-test",
  ]) {
    expect(serialized).not.toContain(privateValue);
  }
  expect(view.queryByText(/Nothing here leaves this computer/)).toBeNull();
});

type StartStackPayload = {
  root?: unknown;
  apiKey?: unknown;
  apiUrl?: unknown;
  gatewayWsUrl?: unknown;
  harness?: unknown;
  model: {
    provider?: unknown;
    login?: unknown;
    apiKey?: unknown;
    baseUrl?: unknown;
    containerBaseUrl?: unknown;
    model?: unknown;
    saved?: unknown;
  };
};

function isStartStackPayload(value: unknown): value is StartStackPayload {
  return (
    typeof value === "object" &&
    value !== null &&
    "model" in value &&
    typeof value.model === "object" &&
    value.model !== null
  );
}

function getStartStackPayload() {
  const args = invokeCalls.find((call) => call.command === "start_stack")?.args;
  if (!isStartStackPayload(args)) {
    throw new Error("start_stack payload was not captured");
  }
  return args;
}

function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return { promise, resolve, reject };
}

function savedOpenAiConfiguration() {
  return {
    values: {},
    saved: {
      modelApiKeys: { openai: true, anthropic: false },
      modelSessions: { openai: false, anthropic: false },
    },
  };
}

function emptyConfiguration() {
  return {
    values: {},
    saved: {
      modelApiKeys: { openai: false, anthropic: false },
      modelSessions: { openai: false, anthropic: false },
    },
  };
}

test("leftover database is offered as a fresh start that carries on into Start", async () => {
  useCompatibleEndpointSetup({});
  const previous = invokeHandler;
  const reset = deferred<void>();
  let starts = 0;
  invokeHandler = async (command, args) => {
    if (command === "start_stack" && ++starts === 1)
      throw {
        said: "A previous OpenBot database remains without its encryption key.",
        database_reset: "fixture_postgres-data",
        leftover_reset: ["fixture_postgres-data"],
      };
    if (command === "reset_leftover_database") return reset.promise;
    return previous(command, args);
  };
  const view = await enterCompatibleEndpoint(
    "https://model.example/v1",
    "synthetic-key",
  );
  await userEvent.click(view.getByRole("button", { name: "Continue" }));
  const resets = () =>
    invokeCalls.filter((call) => call.command === "reset_leftover_database");
  const startFresh = await view.findByRole("button", { name: "Start fresh" });
  // A choice, not a failure: nothing announces that Start did not finish.
  expect(view.queryByRole("alert")).toBeNull();
  expect(view.getByText(/saved chats, Bots, and settings/)).toBeTruthy();
  expect(view.getByText(/permanently deletes/)).toBeTruthy();
  expect(view.getByText(/with its original encryption key/)).toBeTruthy();
  expect(view.getByText("Saved chats, Bots and settings")).toBeTruthy();
  expect(view.queryByText("fixture_postgres-data")).toBeNull();
  expect(resets()).toHaveLength(0);
  await userEvent.click(startFresh);
  expect(resets()).toEqual([
    {
      command: "reset_leftover_database",
      args: {
        root: "/tmp/openbot-app-test",
        volumes: ["fixture_postgres-data"],
        containers: [],
        confirmed: true,
      },
    },
  ]);
  expect(view.getByRole("button", { name: "Starting fresh…" })).toHaveProperty(
    "disabled",
    true,
  );
  expect(starts).toBe(1);
  await act(async () => reset.resolve());
  await openFromFinishing(view);
  expect(starts).toBe(2);
  expect(installationCalls()).toHaveLength(1);
});

/*
 * Windows F: "What Start fresh deletes" listed the names native setup gives the data
 * ("openbot-desktop_agent-profiles", "openbot-desktop_postgres-data"). It says what each holds,
 * and removes exactly the list native setup verified.
 */
test("starting fresh says in plain words what it deletes and removes only that list", async () => {
  useCompatibleEndpointSetup({});
  const previous = invokeHandler;
  const volumes = [
    "openbot-profile-general-assistant",
    "openbot-workspace-general-assistant",
    "openbot_agent-profiles",
  ];
  const containers = [
    "openbot-agent-computer-1",
    "openbot-computer-general-assistant",
  ];
  invokeHandler = async (command, args) => {
    if (command === "start_stack")
      throw {
        said: "OpenBot found data from a previous installation.",
        leftover_reset: volumes,
        leftover_containers: containers,
      };
    if (command === "reset_leftover_database") return null;
    return previous(command, args);
  };
  const view = await enterCompatibleEndpoint(
    "https://model.example/v1",
    "synthetic-key",
  );
  await userEvent.click(view.getByRole("button", { name: "Continue" }));
  const startFresh = await view.findByRole("button", { name: "Start fresh" });
  expect(view.queryByText(/saved chats/)).toBeNull();
  expect(view.queryByText(/encryption key/)).toBeNull();
  expect(view.getByText(/browser sign-ins/)).toBeTruthy();
  expect(
    view.getByText(/Restore the previous installation’s folder/),
  ).toBeTruthy();
  const deletes = within(
    view
      .getByText("What Start fresh deletes")
      .closest("details") as HTMLElement,
  );
  expect(deletes.getByText(/permanently/)).toBeTruthy();
  expect(
    deletes.getAllByRole("listitem").map((item) => item.textContent),
  ).toEqual(["Bot files", "Browser sign-ins"]);
  expect(deletes.getByText(/stopped parts of the previous/)).toBeTruthy();
  for (const name of [...volumes, ...containers])
    expect(view.queryByText(name)).toBeNull();
  await userEvent.click(startFresh);
  expect(
    invokeCalls.filter((call) => call.command === "reset_leftover_database"),
  ).toEqual([
    {
      command: "reset_leftover_database",
      args: {
        root: "/tmp/openbot-app-test",
        volumes,
        containers,
        confirmed: true,
      },
    },
  ]);
});

/*
 * Windows F: the leftover data's notice sat above the card's own header, pushing "Finishing setup"
 * down 300 px, and the rows said "Opening OpenBot · Failed · OpenBot did not start" with Retry. It
 * is a choice for the person: the notice sits in the card under its rows, and the step waits on it.
 */
test("leftover data is a choice the Start step waits on, on its page under its rows", async () => {
  useCompatibleEndpointSetup({});
  const previous = invokeHandler;
  invokeHandler = async (command, args) => {
    if (command === "start_stack")
      throw {
        said: "OpenBot found data from a previous installation.",
        database_reset: "openbot-desktop_postgres-data",
        leftover_reset: [
          "openbot-desktop_agent-profiles",
          "openbot-desktop_agent-workspace",
          "openbot-desktop_postgres-data",
        ],
      };
    return previous(command, args);
  };
  const view = await enterCompatibleEndpoint(
    "https://model.example/v1",
    "synthetic-key",
  );
  await userEvent.click(view.getByRole("button", { name: "Continue" }));
  await view.findByRole("button", { name: "Start fresh" });
  const heading = view.getByRole("heading", { name: "Finishing setup" });
  const card = heading.closest<HTMLElement>(".sheet.finishing-layout")!;
  const header = card.querySelector<HTMLElement>(
    ":scope > .setup-header-block",
  )!;
  const content = card.querySelector<HTMLElement>(
    ":scope > .setup-body > .setup-content",
  )!;
  const order = [...content.children].map((child) =>
    child.querySelector("#start-fresh-title")
      ? "notice"
      : child.getAttribute("aria-label") === "OpenBot on this computer"
        ? "rows"
        : null,
  );
  expect(order.filter(Boolean)).toEqual(["rows", "notice"]);
  expect(header.contains(heading)).toBe(true);
  expect(card.firstElementChild).toBe(header);
  // The sections stay beside the page, with the fixed header above the scrolling choices.
  expect(card.previousElementSibling?.matches("aside.rail")).toBe(true);
  expect(
    within(card.previousElementSibling as HTMLElement).getByRole("list", {
      name: "Setup",
    }),
  ).toBeTruthy();
  expect(header.firstElementChild?.matches("h1")).toBe(true);
  expect(
    content.contains(view.getByRole("button", { name: "Start fresh" })),
  ).toBe(true);
  // A first run's last row: OpenBot opens on Open OpenBot, once it has started.
  const opening = within(
    view.getByRole("listitem", { name: "Starting OpenBot" }),
  );
  expect(opening.queryByText("Failed")).toBeNull();
  expect(opening.queryByText("OpenBot did not start.")).toBeNull();
  expect(opening.getByText("Waiting for you")).toBeTruthy();
  expect(
    opening.getByText(
      "Choose below what happens to the previous installation’s data.",
    ),
  ).toBeTruthy();
  expect(view.queryByRole("button", { name: "Retry" })).toBeNull();
  expect(view.queryByRole("alert")).toBeNull();
  expect(
    within(
      view
        .getByText("What Start fresh deletes")
        .closest("details") as HTMLElement,
    )
      .getAllByRole("listitem")
      .map((item) => item.textContent),
  ).toEqual([
    "Saved chats, Bots and settings",
    "Bot files",
    "Browser sign-ins",
  ]);
});

test("a fresh start that cannot delete the leftovers is shown without starting", async () => {
  useCompatibleEndpointSetup({});
  const previous = invokeHandler;
  invokeHandler = async (command, args) => {
    if (command === "start_stack")
      throw {
        said: "A previous database remains.",
        database_reset: "fixture_postgres-data",
      };
    if (command === "reset_leftover_database")
      throw {
        said: "The database is still in use. Close the other OpenBot installation first.",
      };
    return previous(command, args);
  };
  const view = await enterCompatibleEndpoint(
    "https://model.example/v1",
    "synthetic-key",
  );
  await userEvent.click(view.getByRole("button", { name: "Continue" }));
  await userEvent.click(
    await view.findByRole("button", { name: "Start fresh" }),
  );
  expect(await view.findByText(/database is still in use/)).toBeTruthy();
  expect(view.getByRole("alert")).toBeTruthy();
  expect(
    invokeCalls.filter((call) => call.command === "start_stack"),
  ).toHaveLength(1);
  // The way on is the Start step's own Retry.
  expect(view.getByRole("button", { name: "Retry" })).toHaveProperty(
    "disabled",
    false,
  );
});

function setupRootConfiguration(
  rootA: string,
  loadConfiguration: (root: string) => Promise<unknown>,
) {
  invokeHandler = async (command, args) => {
    if (command === "prepare_installation") return null;
    if (command === "detect_engine") {
      return {
        engine: "docker",
        responding: true,
        engine_socket: null,
        detail: "Docker is answering.",
      };
    }
    if (command === "default_root") return rootA;
    if (command === "selected_root") return null;
    if (command === "already_configured") {
      if (
        typeof args !== "object" ||
        args === null ||
        !("root" in args) ||
        typeof args.root !== "string"
      ) {
        throw new Error("already_configured requires a root");
      }
      return loadConfiguration(args.root);
    }
    if (command === "already_running") return false;
    if (command === "windows_blocker") return null;
    if (command === "last_failure") return null;
    if (command === "providers") {
      return [
        {
          id: "openai",
          name: "OpenAI",
          summary: "Use OpenAI.",
          logins: ["api-key"],
          mark: null,
          caution: null,
        },
      ];
    }
    if (command === "start_stack") return null;
    if (command === "show_openbot") return null;
    if (command === "connect_intelligence_apps") return null;
    // The engine already answers, unless a test says otherwise.
    if (command === "wake_engine") return null;
    if (command === "bring_setup_to_front") return null;
    if (command === "record_ai_connection_chosen") return null;
    throw new Error(`unexpected command ${command}`);
  };
}

/*
 * Seen on a clean Windows machine: the first screen was "Turn on Windows Subsystem for Linux", and
 * OpenBot began turning it on, with a Windows restart to follow, before the person had chosen
 * anything. Somebody connecting to their company's OpenBot installs nothing on this computer, and
 * got WSL and a restart first. What this computer needs is looked at once the person has chosen
 * this computer, with Install, and never before the choice.
 */
const WSL_INSTRUCTION =
  "Run `wsl --install`, restart Windows, and start OpenBot again.";

/** A Windows machine with nothing of OpenBot on it, and WSL not turned on. */
function cleanWindowsWithoutWsl(shell: Record<string, unknown> = {}) {
  setupRootConfiguration("/tmp/openbot-clean-windows", async () =>
    emptyConfiguration(),
  );
  withLocalCli({
    connection: THIS_COMPUTER,
    record_setup_event: null,
    windows_restart_pending: false,
    windows_blocker: "wsl-absent",
    windows_blocker_instruction: WSL_INSTRUCTION,
    ...shell,
  });
}

/** Whether the window asked Windows anything, or changed anything on it. */
function windowsCalls() {
  return invokeCalls
    .map((call) => call.command)
    .filter((command) =>
      [
        "windows_blocker",
        "windows_blocker_instruction",
        "windows_fix",
        "windows_restart",
      ].includes(command),
    );
}

test("a clean Windows machine without WSL opens at the choice, and nothing about Windows is checked or changed", async () => {
  cleanWindowsWithoutWsl();
  const view = await renderApp();
  expect(view.getByRole("heading", { name: "Set up OpenBot" })).toBeTruthy();
  expect(
    view.getByRole("radio", { name: /^OpenBot \(Self-Contained\)/ }),
  ).toHaveProperty("checked", true);
  expect(view.getByRole("radio", { name: /^Cloud/ })).toHaveProperty(
    "disabled",
    false,
  );
  expect(buttons(view)).toEqual(["Connect to it", "Install"]);
  await new Promise((resolve) => setTimeout(resolve, 30));
  expect(view.queryByText("Before OpenBot can start")).toBeNull();
  expect(windowsCalls()).toEqual([]);
  expect(installationCalls()).toEqual([]);
});

test("on that machine, Install with Self-Contained chosen shows what Windows needs, as it always has", async () => {
  cleanWindowsWithoutWsl();
  const view = await renderApp();
  await installLocal(view);
  expect(
    await view.findByRole("heading", {
      name: "Turn on Windows Subsystem for Linux",
    }),
  ).toBeTruthy();
  expect(view.getByText("wsl --install")).toBeTruthy();
  expect(view.queryByRole("button", { name: "Install" })).toBeNull();
  // Nothing installs until Windows is ready.
  expect(installationCalls()).toEqual([]);
  expect(windowsCalls()).toEqual([
    "windows_blocker",
    "windows_blocker_instruction",
  ]);
});

test("on that machine, connecting to an OpenBot that runs elsewhere never asks Windows anything", async () => {
  const signIn = deferred<null>();
  cleanWindowsWithoutWsl({
    check_openbot_address: { address: ELSEWHERE },
    connect_to_openbot: () => signIn.promise,
  });
  const view = await renderApp();
  await userEvent.click(view.getByRole("button", { name: "Connect to it" }));
  await userEvent.type(
    view.getByLabelText("Your company's OpenBot address"),
    `${ELSEWHERE}{Enter}`,
  );
  await view.findByText("Finish signing in in your browser.");
  await act(async () => signIn.resolve(null));
  expect(view.getByText("Opening OpenBot…")).toBeTruthy();
  expect(windowsCalls()).toEqual([]);
  expect(installationCalls()).toEqual([]);
});

/*
 * The restart Windows needs ends the app. The person had already chosen this computer, so the
 * next launch goes back to what Windows needs and then on with the install, not to the choice.
 */
test("after the restart a first install asked for, the next launch goes back to what Windows needs, then on with the install", async () => {
  cleanWindowsWithoutWsl();
  const first = await renderApp();
  await installLocal(first);
  await first.findByRole("heading", {
    name: "Turn on Windows Subsystem for Linux",
  });
  first.unmount();
  invokeCalls = [];
  // Opened again, with part of WSL still missing: straight to it, with no choice in between.
  cleanWindowsWithoutWsl({ windows_blocker: "wsl-no-kernel" });
  const again = await renderApp();
  expect(
    await again.findByRole("heading", {
      name: "Finish installing Windows Subsystem for Linux",
    }),
  ).toBeTruthy();
  expect(again.queryByRole("heading", { name: "Set up OpenBot" })).toBeNull();
  again.unmount();
  invokeCalls = [];
  // Opened once more with Windows ready: the install the person asked for carries on.
  const preparation = deferred<void>();
  cleanWindowsWithoutWsl({
    windows_blocker: null,
    prepare_installation: () => preparation.promise,
  });
  const ready = await renderApp();
  await waitFor(() =>
    expect(installationCalls().map((call) => call.command)).toEqual([
      "prepare_installation",
    ]),
  );
  expect(ready.queryByRole("button", { name: "Install" })).toBeNull();
  expect(ready.queryByText("Before OpenBot can start")).toBeNull();
  ready.unmount();
  invokeCalls = [];
  // And that is over with: a later launch with nothing installed is the choice again.
  cleanWindowsWithoutWsl({ windows_blocker: null });
  const later = await renderApp();
  expect(later.getByRole("button", { name: "Install" })).toBeTruthy();
  expect(installationCalls()).toEqual([]);
});

/*
 * Seen on a clean Windows machine: the first screen started OpenBot's big downloads (about 2 GB)
 * before the person had chosen anything, so somebody who only connects to their company's OpenBot
 * downloaded them for nothing. With nothing of OpenBot on the computer, they start once the person
 * chooses this computer, with Install, and Install still waits for their look at the disk.
 */
function earlyDownloadCalls() {
  return invokeCalls.filter((call) => call.command === "start_early_downloads");
}

/** A computer with nothing of OpenBot on it, and nothing in the way of installing it. */
function cleanComputer(shell: Record<string, unknown> = {}) {
  setupRootConfiguration("/tmp/openbot-clean-computer", async () =>
    emptyConfiguration(),
  );
  withLocalCli({
    connection: THIS_COMPUTER,
    record_setup_event: null,
    windows_restart_pending: false,
    start_early_downloads: null,
    ...shell,
  });
}

test("a clean computer's first screen downloads nothing, and connecting to an OpenBot that runs elsewhere never does", async () => {
  const signIn = deferred<null>();
  cleanComputer({
    check_openbot_address: { address: ELSEWHERE },
    connect_to_openbot: () => signIn.promise,
  });
  const view = await renderApp();
  expect(view.getByRole("heading", { name: "Set up OpenBot" })).toBeTruthy();
  // Self-Contained is picked to begin with: that alone is not a choice of this computer.
  expect(
    view.getByRole("radio", { name: /^OpenBot \(Self-Contained\)/ }),
  ).toHaveProperty("checked", true);
  await new Promise((resolve) => setTimeout(resolve, 30));
  expect(earlyDownloadCalls()).toEqual([]);
  // Back and forth between the two, then the company's OpenBot and its address.
  await userEvent.click(view.getByRole("radio", { name: /^Cloud/ }));
  await userEvent.click(
    view.getByRole("radio", { name: /^OpenBot \(Self-Contained\)/ }),
  );
  await new Promise((resolve) => setTimeout(resolve, 30));
  expect(earlyDownloadCalls()).toEqual([]);
  await userEvent.click(view.getByRole("button", { name: "Connect to it" }));
  await userEvent.type(
    view.getByLabelText("Your company's OpenBot address"),
    `${ELSEWHERE}{Enter}`,
  );
  await view.findByText("Finish signing in in your browser.");
  await act(async () => signIn.resolve(null));
  expect(view.getByText("Opening OpenBot…")).toBeTruthy();
  expect(earlyDownloadCalls()).toEqual([]);
  expect(installationCalls()).toEqual([]);
});

test("on a clean computer, Install with Self-Contained chosen starts the downloads, then waits for their look at the disk before building anything", async () => {
  const looked = deferred<unknown>();
  const preparation = deferred<void>();
  cleanComputer({
    early_downloads_measured: () => looked.promise,
    prepare_installation: () => preparation.promise,
  });
  const view = await renderApp();
  await userEvent.click(view.getByRole("button", { name: "Install" }));
  await waitFor(() =>
    expect(invokeCalls.map((call) => call.command)).toContain(
      "early_downloads_measured",
    ),
  );
  expect(earlyDownloadCalls()).toEqual([
    {
      command: "start_early_downloads",
      args: { root: "/tmp/openbot-clean-computer" },
    },
  ]);
  // Started first, so the look at the disk is theirs: never started, it answers at once.
  const asked = invokeCalls.map((call) => call.command);
  expect(asked.indexOf("start_early_downloads")).toBeLessThan(
    asked.indexOf("early_downloads_measured"),
  );
  expect(installationCalls()).toEqual([]);
  await act(async () => looked.resolve({ state: "downloading", bytes: 0 }));
  await waitFor(() =>
    expect(installationCalls().map((call) => call.command)).toEqual([
      "prepare_installation",
    ]),
  );
  expect(earlyDownloadCalls()).toHaveLength(1);
});

test("on a clean computer, Install on a disk too full starts the downloads' look at the disk and builds nothing", async () => {
  cleanComputer({
    early_downloads_measured: {
      state: "short",
      bytes: 0,
      free: 16_096_509_952,
      needed: 40 * 1024 ** 3,
      download: 1_486_517_341,
    },
  });
  const view = await renderApp();
  await userEvent.click(view.getByRole("button", { name: "Install" }));
  await waitFor(() =>
    expect(invokeCalls.map((call) => call.command)).toContain(
      "early_downloads_measured",
    ),
  );
  await new Promise((resolve) => setTimeout(resolve, 30));
  expect(earlyDownloadCalls()).toHaveLength(1);
  expect(installationCalls()).toEqual([]);
  expect(view.getByRole("heading", { name: "Set up OpenBot" })).toBeTruthy();
});

test("an installation already on this computer starts the downloads when the first screen shows, as it always has", async () => {
  setupRootConfiguration("/tmp/previously-hosted-downloads", async () =>
    previouslyHostedConfiguration("langgraph"),
  );
  withLocalCli({ ...readyLocal(), start_early_downloads: null });
  const view = await renderApp();
  await view.findByRole("heading", { name: "Set up OpenBot" });
  await waitFor(() =>
    expect(earlyDownloadCalls()).toEqual([
      {
        command: "start_early_downloads",
        args: { root: "/tmp/previously-hosted-downloads" },
      },
    ]),
  );
  expect(installationCalls()).toEqual([]);
});

test("the launch after the restart a first install asked for starts the downloads before the install goes on, as it always has", async () => {
  // The person chose this computer with Install, and Windows needed a restart first.
  localStorage.setItem("openbot.setup.this-computer", "chosen");
  const preparation = deferred<void>();
  cleanComputer({ prepare_installation: () => preparation.promise });
  await renderApp();
  await waitFor(() =>
    expect(installationCalls().map((call) => call.command)).toEqual([
      "prepare_installation",
    ]),
  );
  expect(earlyDownloadCalls()).toHaveLength(1);
  const asked = invokeCalls.map((call) => call.command);
  expect(asked.indexOf("start_early_downloads")).toBeLessThan(
    asked.indexOf("prepare_installation"),
  );
});

test("Windows detection failure blocks setup and displays its diagnostic", async () => {
  setupRootConfiguration("/tmp/openbot-windows-detection-test", async () =>
    emptyConfiguration(),
  );
  const setupHandler = invokeHandler;
  const problem = {
    said: "OpenBot could not check Windows virtualization support.",
    detail: "powershell exited with 17: synthetic CIM access denied",
  };
  invokeHandler = async (command, args) => {
    if (command === "windows_blocker") throw problem;
    return setupHandler(command, args);
  };

  const view = await renderApp();
  // Looked at once this computer is chosen, with Install.
  await installLocal(view);
  const alert = await view.findByRole("alert");
  expect(alert.textContent).toContain(problem.said);
  await userEvent.click(view.getByText("Technical details"));
  expect(alert.textContent).toContain(problem.detail);
  expect(view.queryByRole("button", { name: "Install" })).toBeNull();
  expect(view.queryByRole("button", { name: "Start OpenBot" })).toBeNull();
  expect(
    view.queryByText(/firmware settings|wsl --install|wsl --update/),
  ).toBeNull();
  expect(
    invokeCalls.some((call) => call.command === "windows_blocker_instruction"),
  ).toBe(false);
});

test("a failed Windows blocker instruction is visible instead of an empty blocker", async () => {
  setupRootConfiguration("/tmp/openbot-windows-detection-test", async () =>
    emptyConfiguration(),
  );
  const setupHandler = invokeHandler;
  invokeHandler = async (command, args) => {
    if (command === "windows_blocker") return "wsl-absent";
    if (command === "windows_blocker_instruction") {
      throw { said: "The blocker instruction could not be read." };
    }
    return setupHandler(command, args);
  };
  const view = await renderApp();
  await installLocal(view);
  expect((await view.findByRole("alert")).textContent).toContain(
    "The blocker instruction could not be read.",
  );
  expect(view.queryByRole("button", { name: "Install" })).toBeNull();
});

test("a restart still owed from a Windows fix comes before any check or setup", async () => {
  setupRootConfiguration("/tmp/openbot-windows-restart-test", async () =>
    emptyConfiguration(),
  );
  const setupHandler = invokeHandler;
  invokeHandler = async (command, args) => {
    if (command === "windows_restart_pending") return true;
    return setupHandler(command, args);
  };
  const view = await renderApp();
  expect(
    await view.findByRole("heading", { name: "Restart Windows to finish" }),
  ).toBeTruthy();
  expect(invokeCalls.some((call) => call.command === "windows_blocker")).toBe(
    false,
  );
  expect(view.queryByRole("button", { name: "Install" })).toBeNull();
});

test("a successfully detected missing WSL feature keeps its setup instruction", async () => {
  setupRootConfiguration("/tmp/openbot-windows-detection-test", async () =>
    emptyConfiguration(),
  );
  const setupHandler = invokeHandler;
  const instruction =
    "Run `wsl --install`, restart Windows, and start OpenBot again.";
  invokeHandler = async (command, args) => {
    if (command === "windows_blocker") return "wsl-absent";
    if (command === "windows_blocker_instruction") return instruction;
    return setupHandler(command, args);
  };
  const view = await renderApp();
  await installLocal(view);
  expect(await view.findByText("wsl --install")).toBeTruthy();
  expect(
    view.getByRole("heading", { name: "Turn on Windows Subsystem for Linux" }),
  ).toBeTruthy();
  expect(view.getByRole("button", { name: "Copy" })).toBeTruthy();
  expect(view.queryByRole("alert")).toBeNull();
  expect(view.queryByRole("button", { name: "Install" })).toBeNull();
});

test("disabled Virtual Machine Platform displays its feature-specific fix and blocks setup", async () => {
  setupRootConfiguration("/tmp/openbot-vmp-detection-test", async () =>
    emptyConfiguration(),
  );
  const setupHandler = invokeHandler;
  const instruction =
    "Virtual Machine Platform is switched off. Open Windows Terminal or PowerShell as an administrator, run `dism.exe /online /enable-feature /featurename:VirtualMachinePlatform /all /norestart`, restart Windows, and start OpenBot again.";
  invokeHandler = async (command, args) => {
    if (command === "windows_blocker")
      return "virtual-machine-platform-disabled";
    if (command === "windows_blocker_instruction") {
      expect(args).toEqual({ blocker: "virtual-machine-platform-disabled" });
      return instruction;
    }
    return setupHandler(command, args);
  };
  const view = await renderApp();
  await installLocal(view);
  expect(
    await view.findByText(
      "dism.exe /online /enable-feature /featurename:VirtualMachinePlatform /all /norestart",
    ),
  ).toBeTruthy();
  expect(
    view.getByRole("heading", { name: "Turn on Virtual Machine Platform" }),
  ).toBeTruthy();
  expect(view.queryByRole("alert")).toBeNull();
  expect(view.queryByRole("button", { name: "Install" })).toBeNull();
  expect(view.queryByRole("button", { name: "Start OpenBot" })).toBeNull();
  expect(
    invokeCalls.some((call) =>
      ["prepare_installation", "prepare_engine", "start_stack"].includes(
        call.command,
      ),
    ),
  ).toBe(false);
});

/*
 * Seen on Windows Server 2022 after OpenBot updated itself: the window sat on "Checking your saved
 * setup…" for minutes while Windows's own servicing held the Windows check. It says why while it
 * waits, and carries on once the check answers.
 */
const WINDOWS_BUSY =
  "Windows is finishing an update. This can take a few minutes.";

test("while Windows is busy updating, the saved-setup check says so and then carries on", async () => {
  setupRootConfiguration("/tmp/openbot-windows-busy", async () => ({
    ...emptyConfiguration(),
    installation: { harness: { id: "mastra" } },
  }));
  const check = deferred<null>();
  withLocalCli({ windows_blocker: () => check.promise });
  const view = await renderApp();
  await waitFor(() =>
    expect(invokeCalls.some((call) => call.command === "windows_blocker")).toBe(
      true,
    ),
  );
  expect(
    view.getByRole("heading", { name: "Getting OpenBot ready" }),
  ).toBeTruthy();
  expect(view.getByRole("status").textContent).toBe(
    "Checking your saved setup…",
  );
  await act(async () => {
    for (const listener of windowsBusyListeners) listener();
  });
  expect(view.getByRole("status").textContent).toBe(WINDOWS_BUSY);
  await act(async () => check.resolve(null));
  await waitFor(() =>
    expect(
      view.queryByRole("heading", { name: "Getting OpenBot ready" }),
    ).toBeNull(),
  );
  expect(view.queryByText(WINDOWS_BUSY)).toBeNull();
});

test("Install says Windows is busy updating while its Windows check waits on it", async () => {
  setupRootConfiguration("/tmp/openbot-windows-busy-install", async () =>
    emptyConfiguration(),
  );
  const check = deferred<null>();
  withLocalCli({ windows_blocker: () => check.promise });
  const view = await renderApp();
  await installLocal(view);
  expect(view.getByRole("status").textContent).toBe("Checking this computer…");
  await act(async () => {
    for (const listener of windowsBusyListeners) listener();
  });
  expect(view.getByRole("status").textContent).toBe(WINDOWS_BUSY);
  await act(async () => check.resolve(null));
  await waitFor(() =>
    expect(
      invokeCalls.some((call) => call.command === "prepare_installation"),
    ).toBe(true),
  );
  expect(view.queryByText(WINDOWS_BUSY)).toBeNull();
});

type ExistingConfigurationValues = {
  OPENAI_API_KEY?: string;
  ANTHROPIC_API_KEY?: string;
  OPENAI_BASE_URL?: string;
};

function useCompatibleEndpointSetup(
  existingValues: ExistingConfigurationValues,
) {
  invokeHandler = async (command) => {
    if (command === "prepare_installation") return null;
    if (command === "default_root") return "/tmp/openbot-app-test";
    if (command === "already_configured") {
      return {
        values: existingValues,
        saved: {
          modelApiKeys: { openai: true, anthropic: false },
          modelSessions: { openai: false, anthropic: false },
        },
      };
    }
    if (command === "already_running") return false;
    if (command === "windows_blocker") return null;
    if (command === "last_failure") return null;
    if (command === "providers") {
      return [
        {
          id: "openai-compatible",
          name: "OpenAI-compatible",
          summary: "Use your own endpoint.",
          logins: ["endpoint"],
          mark: null,
          caution: null,
        },
      ];
    }
    if (command === "start_stack") return null;
    if (command === "show_openbot") return null;
    if (command === "wake_engine") return null;
    throw new Error(`unexpected command ${command}`);
  };
  withLocalCli(readyLocal());
}

async function enterCompatibleEndpoint(
  baseUrl: string,
  endpointKey = "",
  containerBaseUrl = "",
) {
  const view = await renderApp();

  await reachAi(view);
  await userEvent.click(
    await view.findByRole("radio", { name: /OpenAI-compatible/ }),
  );
  await userEvent.type(view.getByLabelText("Base URL"), baseUrl);
  if (containerBaseUrl) {
    await userEvent.type(
      view.getByLabelText("Container Base URL, if different"),
      containerBaseUrl,
    );
  }
  await userEvent.type(view.getByLabelText("Model name"), "local-model");
  if (endpointKey) {
    await userEvent.type(
      view.getByLabelText("API key, if the endpoint needs one"),
      endpointKey,
    );
  }
  return view;
}

async function startWithCompatibleEndpoint(
  endpointKey = "",
  baseUrl = "https://models.example/v1",
  containerBaseUrl = "",
) {
  const view = await enterCompatibleEndpoint(
    baseUrl,
    endpointKey,
    containerBaseUrl,
  );
  // The go-ahead: OpenBot starts once local Intelligence reports ready.
  await userEvent.click(view.getByRole("button", { name: "Continue" }));
  await waitForStart();
}

async function waitForStart(timeout?: number) {
  await waitFor(
    () =>
      expect(invokeCalls.some((call) => call.command === "start_stack")).toBe(
        true,
      ),
    timeout ? { timeout } : undefined,
  );
}

function useSavedCompatibleEndpointSetup(
  baseUrl = "https://models.example/v1",
  model = "saved-model",
  keyed = true,
  savedModel = "compatible-endpoint",
  containerBaseUrl: string | undefined = undefined,
) {
  useCompatibleEndpointSetup({});
  const setupHandler = invokeHandler;
  invokeHandler = async (command, args) => {
    if (command === "already_configured") {
      return {
        values: {
          OPENAI_BASE_URL: baseUrl,
          ...(containerBaseUrl === undefined
            ? {}
            : { OPENAI_CONTAINER_BASE_URL: containerBaseUrl }),
          BOT_MODEL: model,
        },
        saved: {
          model: savedModel,
          modelApiKeys: { compatible: keyed },
          modelSessions: {},
        },
      };
    }
    return setupHandler(command, args);
  };
}

test.each([true, false])(
  "saved compatible endpoint reaches Start with scoped public fields (keyed=%s)",
  async (keyed) => {
    useSavedCompatibleEndpointSetup(undefined, undefined, keyed);
    const view = await renderApp();
    await reachAi(view);
    expect(view.getByLabelText("Base URL")).toHaveProperty(
      "value",
      "https://models.example/v1",
    );
    expect(view.getByLabelText("Model name")).toHaveProperty(
      "value",
      "saved-model",
    );
    expect(
      view.getByLabelText("API key, if the endpoint needs one"),
    ).toHaveProperty("value", "");
    await userEvent.click(view.getByRole("button", { name: "Continue" }));
    await waitForStart();
    expect(
      invokeCalls.filter((call) => call.command === "start_stack"),
    ).toHaveLength(1);
    expect(getStartStackPayload()).toEqual({
      root: "/tmp/openbot-app-test",
      ...LOCAL_ADDRESSES,
      harness: { id: DEFAULT_HARNESS },
      model: {
        provider: "openai-compatible",
        login: "endpoint",
        baseUrl: "https://models.example/v1",
        model: "saved-model",
        ...(keyed ? { saved: true } : {}),
      },
    });
  },
);

test.each([
  ["", "saved-model"],
  ["https://models.example/v1", ""],
  ["https://models.example/v1", "   "],
  ["ftp://models.example/v1", "saved-model"],
  ["https://", "saved-model"],
])(
  "incomplete saved endpoint stays on the provider screen (%s, %s)",
  async (baseUrl, model) => {
    useSavedCompatibleEndpointSetup(baseUrl, model);
    const view = await renderApp();
    await reachAi(view);
    expect(view.getByRole("button", { name: "Continue" })).toHaveProperty(
      "disabled",
      true,
    );
    await userEvent.click(view.getByRole("button", { name: "Continue" }));
    expect(view.queryByRole("button", { name: "Start OpenBot" })).toBeNull();
    expect(invokeCalls.some((call) => call.command === "start_stack")).toBe(
      false,
    );
  },
);

test("an unsupported saved model kind does not become a startable endpoint", async () => {
  useSavedCompatibleEndpointSetup(
    undefined,
    undefined,
    true,
    "unsupported-model",
  );
  const view = await renderApp();
  await reachAi(view);
  expect(view.getByRole("button", { name: "Continue" })).toHaveProperty(
    "disabled",
    true,
  );
  expect(view.queryByRole("button", { name: "Start OpenBot" })).toBeNull();
  expect(invokeCalls.some((call) => call.command === "start_stack")).toBe(
    false,
  );
});

test("mount navigates to OpenBot only when the selected root is already owned and running", async () => {
  const root = "/tmp/openbot-owned-running-root";
  setupRootConfiguration(root, async () => emptyConfiguration());
  const setupHandler = invokeHandler;
  invokeHandler = async (command, args) => {
    if (command === "already_running") {
      expect(args).toEqual({ root });
      return true;
    }
    return setupHandler(command, args);
  };

  await renderApp();
  await waitFor(() =>
    expect(invokeCalls).toContainEqual({ command: "show_openbot" }),
  );
});

/**
 * The move's result promised "OpenBot removes what is still here the next time it starts". This
 * launch tried (`scv1_leftovers`), and some of it is still here: the window says so in the same
 * lines before OpenBot shows, and Continue opens it.
 */
test("a launch whose try at removing the earlier OpenBot's leftovers didn't finish says what is still here before OpenBot opens", async () => {
  const root = "/tmp/openbot-owned-running-root";
  const still =
    "Still on this computer: OpenBot's software ghcr.io/copilotkit/openbot:sha256-3f4c.";
  const next = "OpenBot removes what is still here the next time it starts.";
  setupRootConfiguration(root, async () => emptyConfiguration());
  const setupHandler = invokeHandler;
  invokeHandler = async (command, args) => {
    if (command === "already_running") return true;
    if (command === "scv1_leftovers") return [still, next];
    return setupHandler(command, args);
  };

  const view = await renderApp();
  const region = await view.findByRole("region", {
    name: "Still on this computer",
  });
  expect(region.textContent).toContain(still);
  expect(region.textContent).toContain(next);
  expect(invokeCalls.some((call) => call.command === "show_openbot")).toBe(
    false,
  );
  await userEvent.click(view.getByRole("button", { name: "Continue" }));
  await waitFor(() =>
    expect(invokeCalls).toContainEqual({ command: "show_openbot" }),
  );
});

test("mount leaves setup visible when the shared port answers without selected root ownership", async () => {
  const root = "/tmp/openbot-unowned-running-root";
  setupRootConfiguration(root, async () => emptyConfiguration());

  const view = await renderApp();

  expect(await view.findByRole("button", { name: "Install" })).toBeTruthy();
  expect(invokeCalls.some((call) => call.command === "show_openbot")).toBe(
    false,
  );
});

for (const staleProbe of [false, true]) {
  test(`recovery mount keeps setup available after ${staleProbe ? "a stale positive" : "a negative"} adoption probe`, async () => {
    setupRootConfiguration("/tmp/openbot-worker-recovery", async () =>
      emptyConfiguration(),
    );
    const setupHandler = invokeHandler;
    const failure = {
      said: "Part of OpenBot (worker) stopped and could not be started again. Try starting OpenBot once more.",
    };
    invokeHandler = async (command, args) => {
      if (command === "already_running") return staleProbe;
      if (command === "last_failure") return failure;
      if (command === "show_openbot") throw failure;
      return setupHandler(command, args);
    };
    const view = await renderApp();
    await waitFor(() =>
      expect(
        invokeCalls.some((call) => call.command === "already_running"),
      ).toBe(true),
    );
    if (staleProbe) {
      await waitFor(() =>
        expect(
          invokeCalls.some((call) => call.command === "show_openbot"),
        ).toBe(true),
      );
    }
    expect(view.getByRole("button", { name: "Install" })).toBeTruthy();
    expect(view.getByRole("alert").textContent).toContain(failure.said);
    expect(view.queryByRole("button", { name: "Stop OpenBot" })).toBeNull();
  });
}

test("saved startup credentials start without raw protected secrets on mount", async () => {
  setupRootConfiguration("/tmp/openbot-app-test", async () =>
    savedOpenAiConfiguration(),
  );
  withLocalCli(readyLocal());

  const view = await renderApp();
  await reachAi(view);
  await userEvent.click(await view.findByRole("radio", { name: /OpenAI/ }));
  await userEvent.click(view.getByRole("button", { name: "Continue" }));
  await waitForStart();

  expect(getStartStackPayload().model).toEqual({
    provider: "openai",
    login: "api-key",
    saved: true,
  });
  expect(
    invokeCalls.filter((call) => call.command === "already_configured"),
  ).toHaveLength(1);
});

test("same-process setup remount prefers the retained selected root", async () => {
  const rootA = "/tmp/openbot-default-root";
  const rootB = "/tmp/openbot-retained-root";
  setupRootConfiguration(rootA, async (requestedRoot) => {
    if (requestedRoot !== rootB)
      throw new Error(`unexpected already_configured root ${requestedRoot}`);
    return savedOpenAiConfiguration();
  });
  const setupHandler = invokeHandler;
  invokeHandler = async (command, args) => {
    if (command === "selected_root") return rootB;
    return setupHandler(command, args);
  };
  withLocalCli(readyLocal());

  const view = await renderApp();
  await reachAi(view);
  await userEvent.click(await view.findByRole("radio", { name: /OpenAI/ }));
  await userEvent.click(view.getByRole("button", { name: "Continue" }));
  await waitForStart();

  expect(
    invokeCalls.filter((call) => call.command === "already_configured"),
  ).toEqual([{ command: "already_configured", args: { root: rootB } }]);
  expect(installationCalls()[0].args).toMatchObject({ root: rootB });
  expect(getStartStackPayload().root).toBe(rootB);
});

test("a native profile refusal cannot open the default installation", async () => {
  const root = "/tmp/openbot-native/embedded-postgres";
  setupRootConfiguration(root, async () => {
    throw new Error("the default installation must not be read after refusal");
  });
  const setupHandler = invokeHandler;
  const reason = "OpenBot cannot use this native installation folder.";
  invokeHandler = async (command, args) => {
    if (command === "selected_root") throw { said: reason, detail: null };
    return setupHandler(command, args);
  };

  const view = await renderApp();
  await view.findByText(reason);
  expect(
    invokeCalls.some((call) => call.command === "already_configured"),
  ).toBe(false);
  expect(installationCalls()).toHaveLength(0);
});

test.each([
  "http://",
  "https://",
  "httpx://models.example/v1",
  "httpfoo://models.example/v1",
  "https://exa mple.example/v1",
])("custom compatible endpoint refuses startup for URL %s", async (baseUrl) => {
  useCompatibleEndpointSetup({});
  const view = await enterCompatibleEndpoint(baseUrl);

  const continueButton = view.getByRole("button", { name: "Continue" });
  expect(continueButton).toHaveProperty("disabled", true);
  await userEvent.click(continueButton);
  expect(view.getByRole("heading", { name: "Connect your AI" })).toBeTruthy();
  expect(view.queryByRole("button", { name: "Start OpenBot" })).toBeNull();
  expect(invokeCalls.filter((call) => call.command === "start_stack")).toEqual(
    [],
  );
});

test.each(["http://localhost:11434/v1", "https://models.example/v1"])(
  "custom compatible endpoint startup for URL %s does not submit a saved OpenAI API key",
  async (baseUrl) => {
    useCompatibleEndpointSetup({
      OPENAI_API_KEY: "sk-synthetic-openai",
    });

    await startWithCompatibleEndpoint("", baseUrl);

    const payload = getStartStackPayload();
    expect(
      invokeCalls.filter((call) => call.command === "start_stack"),
    ).toHaveLength(1);
    expect(payload).toEqual({
      root: "/tmp/openbot-app-test",
      ...LOCAL_ADDRESSES,
      harness: { id: DEFAULT_HARNESS },
      model: {
        provider: "openai-compatible",
        login: "endpoint",
        baseUrl,
        model: "local-model",
      },
    });
    expect(payload.model).not.toHaveProperty("apiKey");
    expect(JSON.stringify(payload)).not.toContain("sk-synthetic-openai");
  },
);

test("custom compatible endpoint startup can route containers to a different public URL", async () => {
  useCompatibleEndpointSetup({});

  await startWithCompatibleEndpoint(
    "",
    "http://127.0.0.1:11434/v1",
    "http://ollama:11434/v1",
  );

  const payload = getStartStackPayload();
  expect(payload.model).toEqual({
    provider: "openai-compatible",
    login: "endpoint",
    baseUrl: "http://127.0.0.1:11434/v1",
    containerBaseUrl: "http://ollama:11434/v1",
    model: "local-model",
  });
});

test("saved compatible endpoint restores the optional container URL", async () => {
  useSavedCompatibleEndpointSetup(
    "http://127.0.0.1:11434/v1",
    "qwen3-vl:2b",
    false,
    "compatible-endpoint",
    "http://ollama:11434/v1",
  );

  const view = await renderApp();
  await reachAi(view);

  expect(
    view.getByLabelText("Container Base URL, if different"),
  ).toHaveProperty("value", "http://ollama:11434/v1");
  await userEvent.click(view.getByRole("button", { name: "Continue" }));
  await waitForStart();

  expect(getStartStackPayload().model).toMatchObject({
    provider: "openai-compatible",
    login: "endpoint",
    baseUrl: "http://127.0.0.1:11434/v1",
    containerBaseUrl: "http://ollama:11434/v1",
    model: "qwen3-vl:2b",
  });
});

test("custom compatible endpoint startup submits an explicitly typed endpoint key", async () => {
  useCompatibleEndpointSetup({
    OPENAI_API_KEY: "sk-synthetic-openai",
  });

  await startWithCompatibleEndpoint("endpoint-key");

  const payload = getStartStackPayload();
  expect(payload.model).toMatchObject({
    provider: "openai-compatible",
    login: "endpoint",
    apiKey: "endpoint-key",
    baseUrl: "https://models.example/v1",
    model: "local-model",
  });
  expect(JSON.stringify(payload)).not.toContain("sk-synthetic-openai");
});

for (const provider of [
  { id: "openai", name: "OpenAI" },
  { id: "anthropic", name: "Anthropic" },
] as const) {
  test.each(["fresh", "saved"])(
    `${provider.name} %s plan startup omits a key typed before switching login tabs`,
    async (session) => {
      const planToken = `synthetic-${provider.id}-plan-token`;
      const hiddenKey = `sk-synthetic-${provider.id}-hidden`;
      setupRootConfiguration("/tmp/openbot-app-test", async () => ({
        ...emptyConfiguration(),
        saved: {
          ...emptyConfiguration().saved,
          modelSessions: { [provider.id]: session === "saved" },
        },
      }));
      const setupHandler = invokeHandler;
      invokeHandler = async (command, args) => {
        if (command === "providers") {
          return [
            {
              ...provider,
              summary: `Use ${provider.name}.`,
              logins: ["plan", "api-key"],
              mark: null,
              caution: null,
            },
          ];
        }
        if (session === "fresh") {
          const signIn = provider.id === "openai" ? "chatgpt" : "claude";
          if (command === `begin_${signIn}_sign_in`)
            return "https://sign-in.example";
          if (command === `finish_${signIn}_sign_in`) return planToken;
        }
        return setupHandler(command, args);
      };
      withLocalCli(readyLocal());

      const view = await renderApp();
      await reachAi(view);
      await userEvent.click(
        await view.findByRole("radio", { name: new RegExp(provider.name) }),
      );
      await userEvent.click(view.getByRole("tab", { name: "Use an API key" }));
      await userEvent.type(
        view.getByLabelText(`${provider.name} API key`),
        hiddenKey,
      );
      await userEvent.click(
        view.getByRole("tab", { name: "Sign in with my plan" }),
      );
      if (session === "fresh") {
        await userEvent.click(
          view.getByRole("button", { name: `Sign in with ${provider.name}` }),
        );
      }
      // A fresh sign-in moves on by itself; a saved one is only offered, so it waits for Continue.
      if (session === "saved") {
        await view.findByText(
          new RegExp(`A saved ${provider.name} sign-in will be checked`),
        );
        await userEvent.click(view.getByRole("button", { name: "Continue" }));
      }
      // A fresh sign-in shows its tick for a second before it moves on.
      await waitForStart(4000);

      const payload = getStartStackPayload();
      expect(payload.model).not.toHaveProperty("apiKey");
      expect(payload.model).toEqual({
        provider: provider.id,
        login: "plan",
        ...(session === "saved" ? { saved: true } : { token: planToken }),
      });
      expect(JSON.stringify(payload)).not.toContain(hiddenKey);
    },
  );

  test(`saved ${provider.name} plan session starts without raw protected secrets on mount`, async () => {
    setupRootConfiguration("/tmp/openbot-app-test", async () => ({
      values: {},
      saved: {
        modelApiKeys: { openai: false, anthropic: false },
        modelSessions: {
          openai: provider.id === "openai",
          anthropic: provider.id === "anthropic",
        },
      },
    }));
    const setupHandler = invokeHandler;
    invokeHandler = async (command, args) =>
      command === "providers"
        ? [
            {
              id: provider.id,
              name: provider.name,
              summary: `Use ${provider.name}.`,
              logins: ["plan", "api-key"],
              mark: null,
              caution: null,
            },
          ]
        : setupHandler(command, args);
    withLocalCli(readyLocal());

    const view = await renderApp();
    await reachAi(view);
    await userEvent.click(
      await view.findByRole("radio", { name: new RegExp(provider.name) }),
    );
    expect(
      view.getByText(
        new RegExp(`A saved ${provider.name} sign-in will be checked`),
      ),
    ).toBeTruthy();
    await userEvent.click(view.getByRole("button", { name: "Continue" }));
    await waitForStart();

    expect(
      invokeCalls.filter((call) => call.command === "already_configured"),
    ).toEqual([
      {
        command: "already_configured",
        args: { root: "/tmp/openbot-app-test" },
      },
    ]);
    for (const call of invokeCalls) {
      const args = JSON.stringify(call.args ?? {});
      expect(args).not.toContain("OPENAI_API_KEY");
      expect(args).not.toContain("CLAUDE_CODE_OAUTH_TOKEN");
    }
    expect(getStartStackPayload()).toMatchObject({
      root: "/tmp/openbot-app-test",
      model: {
        provider: provider.id,
        login: "plan",
        saved: true,
      },
      harness: { id: DEFAULT_HARNESS },
    });
    expect(getStartStackPayload()).not.toHaveProperty("apiKey");
  });
}

for (const provider of [
  { id: "openai", name: "OpenAI", plan: "ChatGPT" },
  { id: "anthropic", name: "Anthropic", plan: "Claude" },
]) {
  for (const login of ["plan", "api-key"] as const) {
    test(`unknown legacy ${provider.name} ${login} reuse stays passive until Continue`, async () => {
      setupRootConfiguration("/tmp/synthetic-legacy-root", async () => ({
        values: {},
        saved: {},
      }));
      const setupHandler = invokeHandler;
      invokeHandler = async (command, args) => {
        if (command === "providers")
          return [
            {
              ...provider,
              summary: "Synthetic provider",
              logins: ["plan", "api-key"],
              mark: null,
              caution: null,
            },
          ];
        if (command === "start_stack")
          throw {
            said: "Synthetic saved credential is unavailable.",
            detail: "Synthetic denial",
          };
        return setupHandler(command, args);
      };
      withLocalCli(readyLocal());
      const view = await renderApp();
      await reachAi(view);
      await userEvent.click(
        await view.findByRole("radio", { name: new RegExp(provider.name) }),
      );
      if (login === "api-key")
        await userEvent.click(
          view.getByRole("tab", { name: "Use an API key" }),
        );
      await userEvent.click(
        view.getByRole("button", {
          name:
            login === "plan"
              ? `Use a saved ${provider.plan} sign-in`
              : `Use a saved ${provider.name} API key`,
        }),
      );
      // Choosing to reuse it signs in to nothing and starts nothing.
      expect(
        invokeCalls.some((call) =>
          /_sign_in$|start_stack|show_openbot/.test(call.command),
        ),
      ).toBe(false);
      await userEvent.click(view.getByRole("button", { name: "Continue" }));
      await view.findByText("Synthetic saved credential is unavailable.");
      expect(getStartStackPayload()).toMatchObject({
        model: { provider: provider.id, login, saved: true },
      });
      expect(getStartStackPayload()).not.toHaveProperty("apiKey");
      expect(getStartStackPayload().model).not.toHaveProperty("token");
      expect(getStartStackPayload().model).not.toHaveProperty("apiKey");
    });
  }
}

test("a finishing Start failure offers its real problem and troubleshooting actions once", async () => {
  useCompatibleEndpointSetup({});
  const problem = {
    said: "OpenBot could not start its apps.",
    detail: "Synthetic start failure with diagnostic detail.",
    cause: "The computer has no room for the apps.",
  };
  const previous = invokeHandler;
  let starts = 0;
  invokeHandler = async (command, args) => {
    if (command === "start_stack" && starts++ === 0) throw problem;
    if (command === "save_troubleshooting_logs") return null;
    return previous(command, args);
  };
  const view = await enterCompatibleEndpoint(
    "https://models.example/v1",
    "synthetic-model-key",
  );
  await userEvent.click(view.getByRole("button", { name: "Continue" }));
  await view.findByText(problem.said);
  await view.findByRole("button", { name: "Retry" });
  expect(view.getAllByRole("alert")).toHaveLength(1);
  expect(view.getAllByRole("button", { name: "Copy logs" })).toHaveLength(1);
  expect(view.getAllByRole("button", { name: "Save to a file" })).toHaveLength(
    1,
  );
  expect(view.getByText(problem.detail)).toBeTruthy();
  expect(view.getByText(problem.cause)).toBeTruthy();
  await userEvent.click(view.getByRole("button", { name: "Save to a file" }));
  await waitFor(() =>
    expect(invokeCalls).toContainEqual({
      command: "save_troubleshooting_logs",
      args: { failure: `${problem.said}\n${problem.detail}` },
    }),
  );
  await userEvent.click(view.getByRole("button", { name: "Retry" }));
  await openFromFinishing(view);
  expect(starts).toBe(2);
});

test("Start credential failures do not expose a restore action", async () => {
  useCompatibleEndpointSetup({});
  const previous = invokeHandler;
  invokeHandler = async (command, args) => {
    if (command === "start_stack")
      throw {
        said: "Saved credential needs authorization.",
        detail: "synthetic item refusal",
        [["reco", "very"].join("")]: {
          ticket: "synthetic-one-use",
          operation: "read",
          setting: "INTELLIGENCE_API_KEY",
          label: "Restore access to saved setup",
          explanation:
            "This Mac is protecting a credential from your saved OpenBot setup. Restoring access may ask macOS to confirm this app. Your saved data stays in place.",
        },
      };
    return previous(command, args);
  };
  const view = await enterCompatibleEndpoint(
    "https://models.example/v1",
    "synthetic-model-key",
  );
  await userEvent.click(view.getByRole("button", { name: "Continue" }));

  expect(
    await view.findByText("Saved credential needs authorization."),
  ).toBeTruthy();
  expect(
    view.queryByRole("button", { name: "Restore access to saved setup" }),
  ).toBeNull();
  expect(
    invokeCalls.some((c) => c.command === ["reco", "ver_credential"].join("")),
  ).toBe(false);
  expect(
    invokeCalls.filter(
      (c) => c.command === ["cancel", "_credential", "_reco", "very"].join(""),
    ),
  ).toEqual([]);
});

const INSTALL_REQUIRED =
  "Finish installing OpenBot's local software before signing in or starting. Return to Install and try again.";

function withAnthropicPlan(begin: () => unknown) {
  withLocalCli({
    providers: [
      {
        id: "anthropic",
        name: "Anthropic",
        summary: "Sign in with a Claude plan.",
        logins: ["plan", "api-key"],
        mark: null,
        caution: null,
      },
    ],
    begin_claude_sign_in: begin,
    finish_claude_sign_in: "synthetic-plan-token",
    set_up_local_eval: localStatus("starting", "valid"),
    connect_local_eval: localConnection,
    run_local_eval: localStatus("ready", "valid"),
  });
}

test("a plan sign-in refused for a stale installation goes back to Install and returns to the same provider", async () => {
  setupRootConfiguration("/tmp/stale-install", async () =>
    emptyConfiguration(),
  );
  let refused = true;
  withAnthropicPlan(() => {
    if (refused)
      throw {
        said: INSTALL_REQUIRED,
        detail:
          "The deployment folder or Bot selection changed after installation.",
      };
    return "https://claude.example/authorize";
  });
  const view = await renderApp();
  await installLocal(view);
  await userEvent.click(await view.findByRole("radio", { name: /Anthropic/ }));
  await userEvent.click(
    await view.findByRole("button", { name: "Sign in with Anthropic" }),
  );
  expect((await view.findByRole("alert")).textContent).toContain(
    INSTALL_REQUIRED,
  );
  expect(stepLabel(view)).toContain("Install");
  refused = false;
  await userEvent.click(view.getByRole("button", { name: "Install OpenBot" }));
  const radio = await view.findByRole("radio", { name: /Anthropic/ });
  expect((radio as HTMLInputElement).checked).toBe(true);
  expect(stepLabel(view)).toContain("AI");
  expect(view.queryByRole("alert")).toBeNull();
});

test("any other plan sign-in failure still shows inline on the AI step", async () => {
  setupRootConfiguration("/tmp/other-failure", async () =>
    emptyConfiguration(),
  );
  withAnthropicPlan(() => {
    throw { said: "Sign-in was interrupted." };
  });
  const view = await renderApp();
  await installLocal(view);
  await userEvent.click(await view.findByRole("radio", { name: /Anthropic/ }));
  await userEvent.click(
    await view.findByRole("button", { name: "Sign in with Anthropic" }),
  );
  await view.findByText("Sign-in was interrupted.");
  expect(stepLabel(view)).toContain("AI");
});
