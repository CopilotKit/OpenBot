/**
 * The move's own screen (`Scv1Move.tsx`). The shell's commands are the stand-in, answered as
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

// The real marks need Vite's glob (`marks.ts`), which a bun test has not.
mock.module("./Mark", () => ({
  Mark: ({ name }: { name: string }) => <span>{name}</span>,
  ButtonMark: () => null,
  MarkImage: ({ name }: { name: string }) => <span>{name}</span>,
}));

// A native build: the move runs only there.
process.env.VITE_OPENBOT_NATIVE = "true";
const { Scv1MoveRun } = await import("./Scv1Move");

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

test("a move that isn't verified says one sentence and offers Retry alone", async () => {
  const said =
    "Some things couldn't be moved yet: files on your Bots' own computers. Nothing was deleted. Select Retry to try again.";
  invokeHandler = async (command) => {
    if (command === "scv1_move_run") throw { said };
    return null;
  };
  const view = render(
    <Scv1MoveRun
      root="/Users/someone/OpenBot"
      starting={[]}
      onDone={() => {}}
    />,
  );
  await view.findByText(said);
  expect(
    view.getAllByRole("button").map((button) => button.textContent),
  ).toEqual(["Retry"]);
  await userEvent.click(view.getByRole("button", { name: "Retry" }));
  await waitFor(() =>
    expect(invokeCalls.filter((call) => call === "scv1_move_run")).toHaveLength(
      2,
    ),
  );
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
    />,
  );
  const said =
    "After the move, connect these again: the phones you registered, the browsers you turned notifications on in.";
  await waitFor(() => expect(listeners.has("scv1:reconnect")).toBe(true));
  await act(async () => listeners.get("scv1:reconnect")?.({ payload: said }));
  await view.findByText(said);
  // The move goes on, with nothing to press meanwhile.
  expect(view.queryAllByRole("button")).toHaveLength(0);
  await act(async () =>
    moving.resolve({ notes: [], leftBehind: [], removedBytes: null }),
  );
});

test("the move's screen says what isn't moved before anything is removed", async () => {
  const moving = deferred<unknown>();
  invokeHandler = async (command) =>
    command === "scv1_move_run" ? moving.promise : null;
  const view = render(
    <Scv1MoveRun
      root="/Users/someone/OpenBot"
      starting={[]}
      onDone={() => {}}
    />,
  );
  // Said from the first moment of the move, while nothing has been removed.
  await view.findByText(
    "Your earlier OpenBot's activity log, usage history and recorded Bot actions aren't moved. They're deleted when your earlier OpenBot is removed. Bots ask again for anything you had allowed for one conversation only.",
  );
  // Only the move ran: its status is read beside it, and changes nothing.
  expect(invokeCalls.filter((call) => call !== "scv1_move_status")).toEqual([
    "scv1_move_run",
  ]);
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
    />,
  );
  await waitFor(() => expect(done).toBe(2));
});
