/**
 * Going back to the earlier OpenBot after a move that failed, and the earlier OpenBot's own screen
 * once it is the one that runs (`Scv1Move.tsx`). The shell's commands are the stand-in, answered as
 * `desktop_scv1_move` answers them; the screens are the real ones.
 */
import { afterAll, afterEach, beforeAll, expect, mock, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { act, cleanup, render, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

beforeAll(() => GlobalRegistrator.register());
afterAll(() => GlobalRegistrator.unregister());

type Invoke = (command: string, args?: unknown) => Promise<unknown>;
let invokeHandler: Invoke = async () => null;
const invokeCalls: string[] = [];
mock.module("@tauri-apps/api/core", () => ({
  invoke: (command: string, args?: unknown) => {
    invokeCalls.push(command);
    return invokeHandler(command, args);
  },
}));
// Events the shell sends, delivered to the screens that listen, as Tauri delivers them.
const listeners = new Map<string, (event: { payload: unknown }) => void>();
mock.module("@tauri-apps/api/event", () => ({
  listen: async (
    name: string,
    handler: (event: { payload: unknown }) => void,
  ) => {
    listeners.set(name, handler);
    return () => listeners.delete(name);
  },
}));

// A native build: the earlier OpenBot is reached only there.
process.env.VITE_OPENBOT_NATIVE = "true";
const { EARLIER_SAID, EarlierGate, Scv1MoveRun } = await import("./Scv1Move");

afterEach(() => {
  cleanup();
  invokeCalls.length = 0;
});

function deferred<T>() {
  let resolve: (value: T) => void = () => {};
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

const RUNNING = {
  chosen: true,
  switching: false,
  running: true,
  starting: false,
  problem: null,
};

test("a failed move offers Go back to your earlier OpenBot, and says what stays here", async () => {
  const going = deferred<null>();
  invokeHandler = async (command) => {
    if (command === "scv1_move_run")
      throw {
        said: "Your earlier OpenBot didn't start, so OpenBot moved nothing; its data is still there, updated for this version of OpenBot.",
        kind: "scv1-start-fresh",
      };
    if (command === "scv1_go_back") return going.promise;
    if (command === "scv1_earlier_now") return RUNNING;
    return null;
  };
  const view = render(
    <Scv1MoveRun
      root="/Users/someone/OpenBot"
      starting={[]}
      onDone={() => {}}
      onStartFresh={() => {}}
    />,
  );
  await view.findByText(EARLIER_SAID.stopped);
  expect(
    EARLIER_SAID.stopped ===
      "Your earlier OpenBot is stopped. Its routines and channels don't run while it's stopped. Its data is still there, updated for this version of OpenBot.",
  ).toBe(true);
  expect(EARLIER_SAID.asItWas).toBe(
    "This stops this OpenBot and starts your earlier one, on the version the move updated it to.  Anything you did in this OpenBot stays here and doesn't go back with you.",
  );
  view.getByText((_, node) => node?.textContent === EARLIER_SAID.asItWas);
  expect(view.queryByText(EARLIER_SAID.usedHere)).toBeNull();
  await userEvent.click(
    view.getByRole("button", { name: "Go back to your earlier OpenBot" }),
  );
  await view.findByText("Starting your earlier OpenBot…");
  expect(invokeCalls.filter((call) => call === "scv1_go_back")).toHaveLength(1);
  await act(async () => going.resolve(null));
  await view.findByText("Your earlier OpenBot is running.");
  view.getByRole("button", { name: "Stop" });
  view.getByRole("button", { name: "Move your earlier OpenBot here" });
});

test("the move's screen says what to connect again after the move, and keeps moving", async () => {
  const moving = deferred<unknown>();
  invokeHandler = async (command) =>
    command === "scv1_move_run" ? moving.promise : null;
  const view = render(
    <Scv1MoveRun
      root="/Users/someone/OpenBot"
      starting={[]}
      onDone={() => {}}
      onStartFresh={() => {}}
    />,
  );
  const said =
    "After the move, connect these again: the phones you registered, the browsers you turned notifications on in.";
  await waitFor(() => expect(listeners.has("scv1:reconnect")).toBe(true));
  await act(async () => listeners.get("scv1:reconnect")?.({ payload: said }));
  await view.findByText(said);
  // It keeps nothing back: the move goes on, with no way back offered.
  expect(
    view.queryByRole("button", { name: "Go back to your earlier OpenBot" }),
  ).toBeNull();
  await act(async () =>
    moving.resolve({ notes: [], leftBehind: [], removedBytes: null }),
  );
});

test("the move's result says what to sign in to and set again before Start, and retries a failed restart", async () => {
  const signIn =
    "Sign in to these again: your saved login for https://mail.example.test.";
  const setAgain = "Set these again: TWILIO_AUTH_TOKEN.";
  const restartSaid = "OpenBot could not restart.";
  let restarts = 0;
  invokeHandler = async (command) => {
    if (command === "scv1_move_run")
      return {
        notes: [signIn, setAgain],
        leftBehind: [],
        removedBytes: null,
        restartFailed: restartSaid,
      };
    if (command === "scv1_restart_for_delivery") {
      restarts += 1;
      return null;
    }
    return null;
  };
  let done = 0;
  const view = render(
    <Scv1MoveRun
      root="/Users/someone/OpenBot"
      starting={[]}
      onDone={() => {
        done += 1;
      }}
      onStartFresh={() => {}}
    />,
  );
  await view.findByText(signIn);
  view.getByText(setAgain);
  view.getByText(restartSaid);
  expect(done).toBe(0);
  await userEvent.click(view.getByRole("button", { name: "Try again" }));
  await waitFor(() => expect(view.queryByText(restartSaid)).toBeNull());
  expect(restarts).toBe(1);
  await userEvent.click(view.getByRole("button", { name: "Continue" }));
  expect(done).toBe(1);
  cleanup();

  // Nothing to say: the move goes straight on.
  invokeHandler = async (command) =>
    command === "scv1_move_run"
      ? { notes: [], leftBehind: [], removedBytes: null, restartFailed: null }
      : null;
  render(
    <Scv1MoveRun
      root="/Users/someone/OpenBot"
      starting={[]}
      onDone={() => {
        done += 1;
      }}
      onStartFresh={() => {}}
    />,
  );
  await waitFor(() => expect(done).toBe(2));
});

test("the setup window shows the earlier OpenBot in place of setup while it is the one that runs", async () => {
  invokeHandler = async (command) =>
    command === "scv1_earlier_now" ? RUNNING : null;
  const chosen = render(
    <EarlierGate>
      <p>setup</p>
    </EarlierGate>,
  );
  await chosen.findByText("Your earlier OpenBot is running.");
  expect(chosen.queryByText("setup")).toBeNull();
  cleanup();

  invokeHandler = async (command) =>
    command === "scv1_earlier_now"
      ? { ...RUNNING, chosen: false, running: false }
      : null;
  const here = render(
    <EarlierGate>
      <p>setup</p>
    </EarlierGate>,
  );
  await here.findByText("setup");
  await waitFor(() => expect(invokeCalls).toContain("scv1_earlier_now"));
});

test("once the earlier OpenBot runs, the window opens its own app", async () => {
  invokeHandler = async (command) =>
    command === "scv1_earlier_now" ? RUNNING : null;
  const view = render(
    <EarlierGate>
      <p>setup</p>
    </EarlierGate>,
  );
  await view.findByText("Your earlier OpenBot is running.");
  await waitFor(() => expect(invokeCalls).toContain("scv1_show_earlier"));
  cleanup();
  invokeCalls.length = 0;

  // Starting or stopped, its screen stays: there is no app to show yet.
  invokeHandler = async (command) =>
    command === "scv1_earlier_now"
      ? { ...RUNNING, running: false, starting: true }
      : null;
  const starting = render(
    <EarlierGate>
      <p>setup</p>
    </EarlierGate>,
  );
  await starting.findByText(EARLIER_SAID.starting);
  expect(invokeCalls).not.toContain("scv1_show_earlier");
});

test("going back that didn't start says why, and offers to try again or to use this OpenBot", async () => {
  const said = "Docker isn't running. Open Docker Desktop, then try again.";
  let problem: string | null = said;
  invokeHandler = async (command) => {
    if (command === "scv1_earlier_now")
      return { ...RUNNING, chosen: false, running: false, problem };
    if (command === "scv1_go_back") throw { said };
    if (command === "scv1_earlier_dismiss") problem = null;
    return null;
  };
  const view = render(
    <EarlierGate>
      <p>setup</p>
    </EarlierGate>,
  );
  await view.findByText(said);
  expect(view.queryByText("setup")).toBeNull();
  await userEvent.click(view.getByRole("button", { name: "Try again" }));
  await waitFor(() =>
    expect(invokeCalls.filter((call) => call === "scv1_go_back")).toHaveLength(
      1,
    ),
  );
  await view.findByText(said);
  await userEvent.click(view.getByRole("button", { name: "Use this OpenBot" }));
  await view.findByText("setup");
  expect(invokeCalls).toContain("scv1_earlier_dismiss");
});

test("Move your earlier OpenBot here says what stays here, in its fixed words", async () => {
  invokeHandler = async (command) =>
    command === "scv1_earlier_now" ? RUNNING : null;
  const view = render(
    <EarlierGate>
      <p>setup</p>
    </EarlierGate>,
  );
  await view.findByRole("button", { name: "Move your earlier OpenBot here" });
  // The wording is what's under test.
  expect(EARLIER_SAID.moveHereSaid).toBe(
    "What you did here since the move stays here and doesn't go back with you.  You may have to sign in to some apps again.",
  );
  view.getByText((_, node) => node?.textContent === EARLIER_SAID.moveHereSaid);
});
