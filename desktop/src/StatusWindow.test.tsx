import {
  afterAll,
  afterEach,
  beforeAll,
  expect,
  jest,
  mock,
  test,
} from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { act, cleanup, render, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

beforeAll(() => GlobalRegistrator.register());
afterAll(() => GlobalRegistrator.unregister());

type Invoke = (command: string, args?: unknown) => Promise<unknown>;
let invokeHandler: Invoke = async () => null;
const invokeCalls: { command: string; args: unknown }[] = [];
mock.module("@tauri-apps/api/core", () => ({
  invoke: (command: string, args?: unknown) => {
    invokeCalls.push({ command, args });
    return invokeHandler(command, args);
  },
}));

/** What the native side says to this window, by name, as `listen` hears it. */
type Heard = (event: { payload: unknown }) => void;
const listeners = new Map<string, Set<Heard>>();
mock.module("@tauri-apps/api/event", () => ({
  listen: async (name: string, listener: Heard) => {
    const heard = listeners.get(name) ?? new Set();
    heard.add(listener);
    listeners.set(name, heard);
    return () => heard.delete(listener);
  },
}));
function said(name: string, payload: unknown = null) {
  for (const listener of listeners.get(name) ?? []) listener({ payload });
}

const { diagnostics, formatBytes, StatusWindow, totalMemory } = await import(
  "./StatusWindow"
);

afterEach(() => {
  cleanup();
  invokeCalls.length = 0;
  listeners.clear();
});

const running = {
  openbotRunning: true,
  openbotHeld: true,
  processes: [],
  containers: [
    { name: "openbot-desktop-server-1", memoryBytes: 200_000_000 },
    { name: "openbot-desktop-worker-1", memoryBytes: 50_000_000 },
    { name: "openbot-desktop-postgres-1", memoryBytes: 150_000_000 },
  ],
  intelligenceStack: "local-abc",
  intelligenceContainers: [
    { name: "k3d-local-abc-server-0", memoryBytes: 2_400_000_000 },
  ],
  engine: "docker" as const,
  root: "/Users/someone/OpenBot",
  appPort: 3010,
  version: "0.2.0",
  build: "Built 2026-10-23 05:00 UTC from abc1234",
};

function answers(overrides: Partial<Record<string, unknown>> = {}): Invoke {
  return async (command) => {
    if (command in overrides) return overrides[command];
    if (command === "desktop_status") return running;
    if (command === "run_local_eval")
      return {
        outcome: "completed",
        stack: null,
        reason: null,
        readiness: "ready",
        licence: "valid",
        licenceExpiresAt: null,
        checksPassed: false,
      };
    return null;
  };
}

test("memory reads as people read it, and a total ignores what could not be measured", () => {
  expect(formatBytes(2_400_000_000)).toBe("2.4 GB");
  expect(formatBytes(150_000_000)).toBe("150 MB");
  expect(
    totalMemory([
      { name: "a", memoryBytes: 1_000_000 },
      { name: "b", memoryBytes: null },
    ]),
  ).toBe(1_000_000);
  expect(totalMemory([{ name: "b", memoryBytes: null }])).toBeNull();
});

test("each part shows its state and memory, and the backend its CLI readiness", async () => {
  invokeHandler = answers();
  const view = render(<StatusWindow readEveryMs={60_000} />);
  const bots = await view.findByRole("region", { name: "App" });
  expect(bots.textContent).toContain("Running · 400 MB");
  const intelligence = view.getByRole("region", { name: "OpenBot's services" });
  await waitFor(() =>
    expect(intelligence.textContent).toContain("Ready · 2.4 GB"),
  );
  // Each row says which part of OpenBot it is. Docker's names are for Copy diagnostics only.
  const rows = (part: HTMLElement) =>
    [...part.querySelectorAll(".status-list li")].map(
      (row) => row.firstElementChild?.textContent,
    );
  expect(rows(bots)).toEqual(["App and Bots", "Background jobs", "Database"]);
  expect(rows(intelligence)).toEqual(["Conversations and learning"]);
  expect(view.container.textContent).not.toMatch(/openbot-desktop-|k3d-/);
  expect(
    invokeCalls.find((call) => call.command === "run_local_eval")?.args,
  ).toMatchObject({ action: "status", stack: "local-abc" });
});

test("Restart OpenBot restarts its processes; Stop Intelligence stops only the stack", async () => {
  invokeHandler = answers();
  const view = render(<StatusWindow readEveryMs={60_000} />);
  const intelligence = await view.findByRole("region", {
    name: "OpenBot's services",
  });
  await userEvent.click(
    within(intelligence).getByRole("button", { name: "Stop" }),
  );
  await waitFor(() =>
    expect(
      invokeCalls.some(
        (call) =>
          call.command === "run_local_eval" &&
          (call.args as { action: string }).action === "stop",
      ),
    ).toBe(true),
  );
  expect(
    invokeCalls.some((call) => call.command === "stop_openbot_from_status"),
  ).toBe(false);
});

const stopped = {
  ...running,
  openbotRunning: false,
  openbotHeld: false,
  containers: [],
  intelligenceContainers: [],
  appPort: null,
};

/**
 * After Stop, the App row said Stopped and offered nothing: the one way back was Start OpenBot in
 * the main window. Its Start is that same Start, run in the main window (`start_openbot_from_status`),
 * which brings the services up and then OpenBot. Not the services row's Start, which starts only
 * the services and leaves the app stopped.
 */
test("after Stop, the App row offers Start, and Start starts OpenBot as the main window does", async () => {
  invokeHandler = answers({ desktop_status: stopped });
  const view = render(<StatusWindow readEveryMs={60_000} />);
  const app = await view.findByRole("region", { name: "App" });
  expect(app.textContent).toContain("Stopped");
  // Start, and only Start: Restart and Stop are for an app that runs.
  expect(
    within(app)
      .getAllByRole("button")
      .map((button) => button.textContent),
  ).toEqual(["Start"]);
  await userEvent.click(within(app).getByRole("button", { name: "Start" }));
  await waitFor(() =>
    expect(
      invokeCalls.filter(
        (call) => call.command === "start_openbot_from_status",
      ),
    ).toHaveLength(1),
  );
  // The main window's Start brings the services up itself: this window does not start them apart.
  expect(
    invokeCalls.some(
      (call) =>
        call.command === "run_local_eval" &&
        (call.args as { action: string }).action === "start",
    ),
  ).toBe(false);
});

test("a Start the main window could not be asked for says so", async () => {
  invokeHandler = async (command) => {
    if (command === "start_openbot_from_status")
      throw "the OpenBot window is not there";
    return answers({ desktop_status: stopped })(command);
  };
  const view = render(<StatusWindow readEveryMs={60_000} />);
  const app = await view.findByRole("region", { name: "App" });
  await userEvent.click(within(app).getByRole("button", { name: "Start" }));
  await view.findByText("Starting OpenBot did not finish. Try again.");
});

/** What `local status` answers, at a readiness. */
const localStatus = (readiness: string) => ({
  outcome: "completed",
  stack: null,
  reason: null,
  readiness,
  licence: "valid",
  licenceExpiresAt: null,
  checksPassed: false,
});

/**
 * Seen on a Mac and on Windows: after the App row's Start brought everything up in the main window,
 * this window's services row still said Stopped, with Start, 30 seconds on and after reopening it,
 * until Refresh. Its own reading every few seconds found the services' parts again, but their
 * readiness is the CLI's, asked only when told. The native side tells it once a start, a stop or
 * an update finishes, or the window is shown again (`status:refresh`), and it reads everything.
 */
test("once a start finishes elsewhere, the services row follows without Refresh", async () => {
  let up = false;
  invokeHandler = async (command, args) => {
    if (command === "desktop_status") return up ? running : stopped;
    if (command === "run_local_eval")
      return localStatus(up ? "ready" : "stopped");
    return answers()(command, args);
  };
  const view = render(<StatusWindow readEveryMs={20} />);
  const services = await view.findByRole("region", {
    name: "OpenBot's services",
  });
  await waitFor(() => expect(services.textContent).toContain("Stopped"));
  // The main window's Start brings everything up. This window's own reading sees the parts.
  up = true;
  await waitFor(() =>
    expect(view.getByRole("region", { name: "App" }).textContent).toContain(
      "Running",
    ),
  );
  // Told the Start finished, it asks the services' readiness again.
  await act(async () => said("status:refresh"));
  await waitFor(() =>
    expect(
      view.getByRole("region", { name: "OpenBot's services" }).textContent,
    ).toContain("Ready · 2.4 GB"),
  );
  expect(
    within(
      view.getByRole("region", { name: "OpenBot's services" }),
    ).queryByRole("button", { name: "Start" }),
  ).toBeNull();
});

/** Every read of the status this window asked for, each of which starts the engine's `stats`. */
const statusReads = () =>
  invokeCalls.filter((call) => call.command === "desktop_status");

/** What the window does over `ms` of the fake clock, a few seconds at a time. */
async function passes(ms: number) {
  for (let left = ms; left > 0; left -= 5_000) {
    await act(async () => {
      jest.advanceTimersByTime(Math.min(5_000, left));
    });
  }
}

/** Lets the reads already asked for answer. */
async function settled() {
  for (let turn = 0; turn < 5; turn++) await act(async () => {});
}

/**
 * The window started 10 to 20 engine processes every 5 seconds, and on Windows kept on while it
 * was closed to the tray: the webview never said it was hidden. It reads every 30 seconds while it
 * shows, memory and all, nothing at all while the native side says it is closed or minimized, and
 * once, at once, when it is shown again.
 */
test("the window reads every 30 seconds while it shows, never while it is hidden, and at once when shown", async () => {
  invokeHandler = answers();
  jest.useFakeTimers();
  try {
    render(<StatusWindow />);
    await settled();
    expect(statusReads()).toHaveLength(1);

    // Ten minutes open: one read every 30 seconds.
    await passes(10 * 60_000);
    expect(statusReads()).toHaveLength(1 + 20);

    // Closed to the tray. The page itself is still told it is visible, as on Windows.
    await act(async () => said("status:shown", false));
    const hidden = statusReads().length;
    const cliCalls = () =>
      invokeCalls.filter((call) => call.command === "run_local_eval").length;
    const cliBefore = cliCalls();
    await passes(10 * 60_000);
    // A start finishing elsewhere while it is hidden is read when it is shown, not now.
    await act(async () => said("status:refresh"));
    await passes(60_000);
    expect(statusReads()).toHaveLength(hidden);
    expect(cliCalls()).toBe(cliBefore);

    // Shown again from the tray: everything is read at once, then every 30 seconds.
    await act(async () => said("status:shown", true));
    await settled();
    expect(statusReads()).toHaveLength(hidden + 1);
    expect(cliCalls()).toBe(cliBefore + 1);
    await passes(30_000);
    expect(statusReads()).toHaveLength(hidden + 2);
    // Every read measures memory: the window shows it.
    expect(
      statusReads().every(
        (call) => (call.args as { memory?: boolean })?.memory === true,
      ),
    ).toBe(true);
  } finally {
    jest.useRealTimers();
  }
});

/**
 * On a Mac the webview says itself when the window is minimized or hidden (Page Visibility), and
 * that stops the reads too; shown again, the window reads at once, and only once when the native
 * side says so as well.
 */
test("a page the webview says is hidden reads nothing, and one read when it shows again", async () => {
  invokeHandler = answers();
  let visibility: DocumentVisibilityState = "visible";
  Object.defineProperty(document, "visibilityState", {
    configurable: true,
    get: () => visibility,
  });
  const turn = async (to: DocumentVisibilityState) => {
    visibility = to;
    await act(async () => {
      document.dispatchEvent(new Event("visibilitychange"));
    });
  };
  jest.useFakeTimers();
  try {
    render(<StatusWindow />);
    await settled();
    expect(statusReads()).toHaveLength(1);
    await turn("hidden");
    await passes(5 * 60_000);
    expect(statusReads()).toHaveLength(1);
    // Restored: the webview and the native side both say so.
    await turn("visible");
    await act(async () => said("status:shown", true));
    await settled();
    expect(statusReads()).toHaveLength(2);
    await passes(30_000);
    expect(statusReads()).toHaveLength(3);
  } finally {
    jest.useRealTimers();
    visibility = "visible";
  }
});

/**
 * Seen on a Mac: opened while OpenBot updated itself, the App row said Stopped and offered Start,
 * and so did the services row. An update stops OpenBot and starts it again by itself, as the main
 * window's Updating OpenBot says. The App row says Updating, and neither row has Start.
 */
test("while OpenBot updates, the App row says so and nothing offers Start", async () => {
  invokeHandler = answers({ desktop_status: { ...stopped, updating: true } });
  const view = render(<StatusWindow readEveryMs={60_000} />);
  const app = await view.findByRole("region", { name: "App" });
  expect(app.querySelector(".status-state")?.textContent).toBe("Updating");
  expect(within(app).queryAllByRole("button")).toEqual([]);
  expect(app.textContent).toContain(
    "OpenBot is updating and opens by itself when it's done.",
  );
  // Nor do the services: the update starts what it needs.
  const services = view.getByRole("region", { name: "OpenBot's services" });
  await waitFor(() => expect(services.textContent).toContain("Stopped"));
  expect(
    within(services)
      .queryAllByRole("button")
      .map((button) => button.textContent),
  ).toEqual([]);
  expect(view.queryByRole("button", { name: "Start" })).toBeNull();
});

/**
 * Restart makes the server again from `.env`. One it cannot make again says what to do instead,
 * and the window shows that sentence, not only "did not finish".
 */
test("a Restart that needs Start again says so in the window", async () => {
  const said =
    "OpenBot couldn't restart with your current settings. Choose Stop OpenBot, then Start OpenBot.";
  invokeHandler = async (command) => {
    if (command === "restart_openbot") throw { said, detail: "no host token" };
    return answers()(command);
  };
  const view = render(<StatusWindow readEveryMs={60_000} />);
  const app = await view.findByRole("region", { name: "App" });
  await userEvent.click(within(app).getByRole("button", { name: "Restart" }));
  await view.findByText(said);
  expect(view.container.textContent).not.toContain("no host token");
  expect(
    invokeCalls.filter((call) => call.command === "restart_openbot"),
  ).toHaveLength(1);
});

/**
 * Seen on a Windows box below the security floor: Start for OpenBot's services was offered, the
 * shell refused it, and the window said nothing at all. Below the floor nothing starts here, so
 * Start and Restart are not offered, and the window says why.
 */
test("below the security floor, nothing is offered to start and the window says why", async () => {
  invokeHandler = answers({
    security_floor: { blocked: true },
    desktop_status: {
      ...running,
      openbotRunning: false,
      intelligenceContainers: [],
    },
  });
  const view = render(<StatusWindow readEveryMs={60_000} />);
  const services = await view.findByRole("region", {
    name: "OpenBot's services",
  });
  await waitFor(() =>
    expect(services.textContent).toContain(
      "This version of OpenBot has a security problem. Update to keep using it.",
    ),
  );
  expect(within(services).queryByRole("button", { name: "Start" })).toBeNull();
  expect(view.queryByRole("button", { name: "Start" })).toBeNull();
  expect(view.queryByRole("button", { name: "Restart" })).toBeNull();
});

test("Open log folder asks the desktop app to open its own log folder", async () => {
  const logFolder = "/Users/someone/Library/Logs/ai.copilotkit.openbot.desktop";
  invokeHandler = answers({ desktop_status: { ...running, logFolder } });
  const view = render(<StatusWindow readEveryMs={60_000} />);
  await userEvent.click(
    await view.findByRole("button", { name: "Open log folder" }),
  );
  // The window asks; the desktop app opens the folder it writes to, never one it is handed.
  expect(
    invokeCalls
      .filter((call) => call.command === "open_log_folder")
      .map((call) => call.args === undefined),
  ).toEqual([true]);
  expect(
    view.container.querySelector(".status-details")?.textContent,
  ).toContain(`Logs${logFolder}`);
});

test("the Status window offers the troubleshooting logs, with no failure", async () => {
  invokeHandler = answers({ save_troubleshooting_logs: null });
  const view = render(<StatusWindow readEveryMs={60_000} />);
  await userEvent.click(
    await view.findByRole("button", { name: "Save to a file" }),
  );
  expect(
    invokeCalls
      .filter((call) => call.command === "save_troubleshooting_logs")
      .map((call) => call.args),
  ).toEqual([{ failure: null }]);
});

test("a log folder that couldn't be opened says where to find it", async () => {
  invokeHandler = async (command) => {
    if (command === "open_log_folder") throw "no file manager answered";
    return answers({
      desktop_status: {
        ...running,
        logFolder: "/Users/someone/Library/Logs/x",
      },
    })(command);
  };
  const view = render(<StatusWindow readEveryMs={60_000} />);
  await userEvent.click(
    await view.findByRole("button", { name: "Open log folder" }),
  );
  await view.findByText(
    "Couldn't open the log folder. Find it under Logs below.",
  );
});

test("a desktop app without a log offers no Open log folder", async () => {
  invokeHandler = answers();
  const view = render(<StatusWindow readEveryMs={60_000} />);
  await view.findByRole("region", { name: "App" });
  expect(view.queryByRole("button", { name: "Open log folder" })).toBeNull();
});

test("the back end's stack id goes only to Copy diagnostics", async () => {
  invokeHandler = answers({
    desktop_status: { ...running, intelligenceStack: "local-08ff56ec9469e95e" },
  });
  let copied = "";
  Object.defineProperty(navigator, "clipboard", {
    configurable: true,
    value: {
      writeText: async (text: string) => {
        copied = text;
      },
    },
  });
  const view = render(<StatusWindow readEveryMs={60_000} />);
  await view.findByRole("region", { name: "OpenBot's services" });
  expect(view.container.textContent).not.toContain("local-08ff56ec9469e95e");
  await userEvent.click(view.getByRole("button", { name: "Copy diagnostics" }));
  await waitFor(() =>
    expect(copied).toContain("Backend: local-08ff56ec9469e95e"),
  );
});

test("diagnostics carry versions, places and memory, and nothing secret", () => {
  const text = diagnostics(running, "ready");
  expect(text).toContain("OpenBot Desktop 0.2.0");
  expect(text).toContain(
    "Installed in /Users/someone/OpenBot, app on port 3010",
  );
  expect(text).toContain("Backend: local-abc, ready");
  expect(text).toContain("k3d-local-abc-server-0 2.4 GB");
  expect(text).toContain("openbot-desktop-postgres-1 150 MB");
  expect(text).not.toMatch(/key|token|secret/i);
});

/**
 * Words a person reading the Status window doesn't know, and values only support needs: the
 * engine's name, the back end, Docker's container names, the build's commit and time, ports.
 * Docker Desktop is named where the person opens it; Docker alone, as the engine's name, is not.
 * On a live Windows run the window said "Back end", "Container engine" and "Podman".
 */
const TECHNICAL = [
  /Podman/i,
  /\bDocker\b(?! Desktop)/,
  /\bengines?\b/i,
  /back[ -]?end/i,
  /front[ -]?end/i,
  /\bcontainers?\b/i,
  /\bk3[sd]\b/i,
  /Intelligence/,
  /\bCLI\b/,
  /\bCompose\b/,
  /\bstack\b/i,
  /\bports?\b/i,
  /\bUTC\b/,
  /\bBuilt\b/,
  /\b[0-9a-f]{7,40}\b/,
  /openbot-desktop-|local-[0-9a-f]/,
  /\u2014/,
];

/** Everything a person reads on the window: its text and the names a screen reader says. */
function readOn(view: ReturnType<typeof render>): string[] {
  const named = [...view.container.querySelectorAll("[aria-label]")].map(
    (element) => element.getAttribute("aria-label") ?? "",
  );
  return [view.container.textContent ?? "", ...named];
}

test("every label and value on the Status window is in plain words, and the technical detail is in Copy diagnostics", async () => {
  const onAMac = {
    ...running,
    engine: "podman" as const,
    containers: [
      ...running.containers,
      { name: "openbot-desktop-agent-computer-1", memoryBytes: null },
      { name: "openbot-desktop-sidecar-1", memoryBytes: 20_000_000 },
    ],
    intelligenceStack: "local-e0cf90debea88453ad454b93",
    intelligenceContainers: [
      {
        name: "k3d-local-e0cf90debea88453ad454b93-server-0",
        memoryBytes: 2_400_000_000,
      },
      { name: "k3d-local-e0cf90debea88453ad454b93-tools", memoryBytes: 9e6 },
      {
        name: "k3d-local-e0cf90debea88453ad454b93-serverlb",
        memoryBytes: 2e7,
      },
    ],
    build: "Built 2026-11-09 18:30 UTC from 795f619 on main",
    logFolder: "/Users/someone/Library/Logs/ai.copilotkit.openbot.desktop",
  };
  const allStopped = {
    ...onAMac,
    openbotRunning: false,
    openbotHeld: false,
    containers: [],
    intelligenceContainers: [],
    engine: null,
    appPort: null,
  };
  let copied = "";
  Object.defineProperty(navigator, "clipboard", {
    configurable: true,
    value: {
      writeText: async (text: string) => {
        copied = text;
      },
    },
  });
  for (const [state, status] of [
    ["running", onAMac],
    ["stopped", allStopped],
  ] as const) {
    invokeHandler = answers({ desktop_status: status });
    const view = render(<StatusWindow readEveryMs={60_000} />);
    await view.findByRole("region", { name: "App" });
    if (state === "running")
      await waitFor(() =>
        expect(view.container.textContent).toContain("Ready"),
      );
    const technical = readOn(view).flatMap((said) =>
      TECHNICAL.filter((word) => word.test(said)).map(
        (word) => said.match(word)?.[0],
      ),
    );
    expect({ state, technical }).toEqual({ state, technical: [] });
    // Each part has its place and says what it is, in the words setup uses.
    expect(
      view.getByRole("region", { name: "Software OpenBot runs on" })
        .textContent,
    ).toContain(state === "running" ? "Running" : "Not running");
    expect(
      view.queryByRole("region", { name: "OpenBot's services" }),
    ).not.toBeNull();
    expect(
      view.container.querySelector(".status-details")?.textContent,
    ).toContain(`Version${running.version}Logs`);
    // What support needs is one click away.
    await userEvent.click(
      view.getByRole("button", { name: "Copy diagnostics" }),
    );
    await waitFor(() => expect(copied).toContain(status.build));
    expect(copied).toContain(
      `Container engine: ${status.engine ?? "not answering"}`,
    );
    expect(copied).toContain("local-e0cf90debea88453ad454b93");
    cleanup();
  }
});

/** A promise settled from outside, to hold an answer of the native side. */
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((settle) => {
    resolve = settle;
  });
  return { promise, resolve };
}

/** The App row's state, its buttons and whether each can be pressed, as a person sees them. */
function appRow(view: ReturnType<typeof render>) {
  const app = view.getByRole("region", { name: "App" });
  return {
    state: app.querySelector(".status-state")?.textContent,
    buttons: within(app)
      .queryAllByRole("button")
      .map((button) => ({
        name: button.textContent,
        disabled: (button as HTMLButtonElement).disabled,
      })),
  };
}

/**
 * Stop here only asks the native side, which stops on a thread of its own and answers at once.
 * Before, the row went straight back to Running with Stop pressable, and nothing said a stop was
 * under way until it was over. The native side says it is stopping (`stopping`) until it is done,
 * and the row says so the whole time.
 */
test("Stop says Stopping OpenBot… at once and keeps saying it until the stop is over", async () => {
  let now: Record<string, unknown> = running;
  invokeHandler = async (command, args) => {
    if (command === "desktop_status") return now;
    if (command === "stop_openbot_from_status") {
      now = { ...running, stopping: true };
      return null;
    }
    return answers()(command, args);
  };
  const view = render(<StatusWindow readEveryMs={60_000} />);
  const app = await view.findByRole("region", { name: "App" });
  await waitFor(() => expect(app.textContent).toContain("Running · 400 MB"));
  const reads = statusReads().length;
  await userEvent.click(within(app).getByRole("button", { name: "Stop" }));
  // The window has read the status again since: the stop is still under way.
  await waitFor(() => expect(statusReads().length).toBeGreaterThan(reads));
  await settled();
  expect(view.getByText("Stopping OpenBot…")).toBeTruthy();
  expect(appRow(view)).toEqual({
    state: "Stopping",
    buttons: [
      { name: "Restart", disabled: true },
      { name: "Stop", disabled: true },
    ],
  });
  // The stop is over: the native side says so, and the row says Stopped with Start.
  now = stopped;
  await act(async () => said("status:refresh"));
  await waitFor(() => expect(appRow(view).state).toBe("Stopped"));
  expect(view.queryByText("Stopping OpenBot…")).toBeNull();
  expect(appRow(view).buttons).toEqual([{ name: "Start", disabled: false }]);
});

/**
 * Start here asks the main window's Start, which runs there and answers this window at once. The
 * row stays Starting, with nothing to press, until the native side says the start is over: running,
 * or, when it didn't start, Stopped with Start again.
 */
test("Start says Starting OpenBot… until the start is over, whichever way it went", async () => {
  let now: Record<string, unknown> = stopped;
  invokeHandler = async (command, args) => {
    if (command === "desktop_status") return now;
    if (command === "start_openbot_from_status") return null;
    return answers()(command, args);
  };
  const view = render(<StatusWindow readEveryMs={60_000} />);
  const app = await view.findByRole("region", { name: "App" });
  await waitFor(() => expect(appRow(view).state).toBe("Stopped"));
  const reads = statusReads().length;
  await userEvent.click(within(app).getByRole("button", { name: "Start" }));
  await waitFor(() => expect(statusReads().length).toBeGreaterThan(reads));
  await settled();
  expect(view.getByText("Starting OpenBot…")).toBeTruthy();
  expect(appRow(view)).toEqual({
    state: "Starting",
    buttons: [{ name: "Start", disabled: true }],
  });
  // The main window's start didn't go: told so, the row offers Start again.
  await act(async () => said("status:refresh"));
  await waitFor(() =>
    expect(appRow(view).buttons).toEqual([{ name: "Start", disabled: false }]),
  );
  expect(appRow(view).state).toBe("Stopped");
  expect(view.queryByText("Starting OpenBot…")).toBeNull();
  // Pressed again, and this time OpenBot comes up: the row says Running.
  await userEvent.click(within(app).getByRole("button", { name: "Start" }));
  await waitFor(() => expect(appRow(view).state).toBe("Starting"));
  now = running;
  await act(async () => said("status:refresh"));
  await waitFor(() => expect(appRow(view).state).toBe("Running · 400 MB"));
  expect(view.queryByText("Starting OpenBot…")).toBeNull();
});

test("an unrelated status refresh does not end a pending native Start", async () => {
  const nativeStopped = {
    ...stopped,
    native: true,
    engine: null,
    intelligenceStack: null,
  };
  invokeHandler = answers({ desktop_status: nativeStopped });
  const view = render(<StatusWindow readEveryMs={60_000} />);
  const app = await view.findByRole("region", { name: "App" });
  const reads = statusReads().length;
  await userEvent.click(within(app).getByRole("button", { name: "Start" }));
  await waitFor(() => expect(statusReads().length).toBeGreaterThan(reads));
  await act(async () => said("status:refresh"));
  await settled();
  expect(appRow(view)).toEqual({
    state: "Starting",
    buttons: [{ name: "Start", disabled: true }],
  });
  await act(async () => said("status:native-start-ended"));
  await waitFor(() =>
    expect(appRow(view)).toEqual({
      state: "Stopped",
      buttons: [{ name: "Start", disabled: false }],
    }),
  );
});

/** Refresh reads everything, memory and the services' readiness: it says so while it does. */
test("Refresh says Refreshing… while it reads, and Refresh again once it has", async () => {
  invokeHandler = answers();
  const view = render(<StatusWindow readEveryMs={60_000} />);
  await view.findByRole("region", { name: "App" });
  await waitFor(() =>
    expect(view.getByRole("button", { name: "Refresh" })).toBeTruthy(),
  );
  await settled();
  const held = deferred<unknown>();
  invokeHandler = async (command, args) => {
    if (command === "desktop_status") {
      await held.promise;
      return running;
    }
    return answers()(command, args);
  };
  await userEvent.click(view.getByRole("button", { name: "Refresh" }));
  const pending = view.getByRole("button", { name: "Refreshing…" });
  expect((pending as HTMLButtonElement).disabled).toBe(true);
  await act(async () => held.resolve(null));
  await waitFor(() =>
    expect(view.getByRole("button", { name: "Refresh" })).toBeTruthy(),
  );
});

/**
 * Seen on Windows: after Start fresh nothing offered the move from the earlier OpenBot again, with
 * it still on disk. A native OpenBot with one the shell still offers (`scv1_move_offered`) has
 * "Move your earlier OpenBot here", which asks for the move's own screen (`scv1_move_again`).
 */
test("an earlier OpenBot still here can be moved later, from the App row", async () => {
  const nativeRunning = {
    ...running,
    native: true,
    engine: null,
    intelligenceStack: null,
  };
  const move = { name: "Move your earlier OpenBot here" };
  for (const offered of [false, true]) {
    invokeHandler = answers({
      desktop_status: nativeRunning,
      scv1_move_offered: offered,
      scv1_move_again: null,
    });
    const view = render(<StatusWindow readEveryMs={60_000} />);
    const app = await view.findByRole("region", { name: "App" });
    await waitFor(() =>
      expect(
        invokeCalls.some((call) => call.command === "scv1_move_offered"),
      ).toBe(true),
    );
    await settled();
    if (!offered) {
      expect(within(app).queryByRole("button", move)).toBeNull();
    } else {
      await userEvent.click(await within(app).findByRole("button", move));
      await waitFor(() =>
        expect(
          invokeCalls.filter((call) => call.command === "scv1_move_again"),
        ).toHaveLength(1),
      );
    }
    cleanup();
    invokeCalls.length = 0;
  }
});

/**
 * After going back to the earlier OpenBot, it is the one that runs: its row says so, in place of
 * this OpenBot's, with Stop (the one Stop, which stops it) and "Move your earlier OpenBot here".
 * This OpenBot's own Start isn't offered, so the two never run at once.
 */
test("the earlier OpenBot gone back to runs under Status, with Stop and Move your earlier OpenBot here", async () => {
  const nativeStopped = {
    ...running,
    openbotRunning: false,
    openbotHeld: false,
    containers: [],
    native: true,
    engine: null,
    intelligenceStack: null,
    intelligenceContainers: [],
  };
  const earlier = {
    chosen: true,
    switching: false,
    running: true,
    starting: false,
    problem: null,
    connectAgain:
      "Connect these again: the webhooks and connected apps that start your routines.",
  };
  invokeHandler = answers({
    desktop_status: nativeStopped,
    scv1_move_offered: false,
    scv1_earlier_now: earlier,
    stop_openbot_from_status: null,
    scv1_move_here_again: null,
  });
  const view = render(<StatusWindow readEveryMs={60_000} />);
  const row = await view.findByRole("region", { name: "Your earlier OpenBot" });
  await within(row).findByText("Your earlier OpenBot is running.");
  within(row).getByText(earlier.connectAgain);
  expect(view.queryByRole("region", { name: "App" })).toBeNull();
  expect(within(row).queryByRole("button", { name: "Start" })).toBeNull();
  await userEvent.click(within(row).getByRole("button", { name: "Stop" }));
  await waitFor(() =>
    expect(
      invokeCalls.filter((call) => call.command === "stop_openbot_from_status"),
    ).toHaveLength(1),
  );
  await settled();
  await userEvent.click(
    within(row).getByRole("button", { name: "Move your earlier OpenBot here" }),
  );
  await waitFor(() =>
    expect(
      invokeCalls.filter((call) => call.command === "scv1_move_here_again"),
    ).toHaveLength(1),
  );
  expect(
    invokeCalls.some((call) => call.command === "start_openbot_from_status"),
  ).toBe(false);
});
