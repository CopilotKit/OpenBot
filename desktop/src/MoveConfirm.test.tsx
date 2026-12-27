/**
 * The screen that holds the earlier OpenBot's removal until the person confirms (`MoveConfirm.tsx`),
 * in both moves. The shell's commands are the stand-in, answered as `desktop_move` and
 * `desktop_scv1_move` answer them; the screens are the real ones.
 */
import { afterAll, afterEach, beforeAll, expect, mock, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { cleanup, render, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

beforeAll(() => GlobalRegistrator.register());
afterAll(() => GlobalRegistrator.unregister());

type Invoke = (command: string, args?: unknown) => Promise<unknown>;
let invokeHandler: Invoke = async () => null;
const invokeCalls: { command: string; args?: unknown }[] = [];
mock.module("@tauri-apps/api/core", () => ({
  invoke: (command: string, args?: unknown) => {
    invokeCalls.push({ command, args });
    return invokeHandler(command, args);
  },
}));
mock.module("@tauri-apps/api/event", () => ({
  listen: async () => () => {},
}));
mock.module("./Mark", () => ({
  Mark: ({ name }: { name: string }) => <span>{name}</span>,
  ButtonMark: () => null,
  MarkImage: ({ name }: { name: string }) => <span>{name}</span>,
}));

process.env.VITE_OPENBOT_NATIVE = "true";
const { ROUTINES_WAIT } = await import("./MoveConfirm");
const { Scv1MoveRun } = await import("./Scv1Move");
const { DoneOnceConfirmed } = await import("./MoveToCloud");

afterEach(() => {
  cleanup();
  invokeCalls.length = 0;
});

const COPY_FIRST =
  "Some things changed on your earlier OpenBot since your last move. Copy what you want to keep from your earlier OpenBot before you remove it.";
const ITEM =
  "Bot Planner: may have changed on your earlier OpenBot; copy what you want from it";
const toConfirm = {
  key: "k1",
  notes: [{ text: COPY_FIRST, items: [ITEM], actFirst: true }],
};

/**
 * The move from the earlier OpenBot waits: the note and its item are shown as text, with the
 * routines sentence and one way on. Confirming saves it for this key, then runs the move again,
 * which finishes it; nothing is removed before.
 */
test("the earlier OpenBot is removed only after the person confirms the notes", async () => {
  let runs = 0;
  invokeHandler = async (command) => {
    if (command === "scv1_move_run") {
      runs += 1;
      return runs === 1
        ? { notes: [COPY_FIRST], leftBehind: [], removedBytes: null, toConfirm }
        : { notes: [], leftBehind: [], removedBytes: 1000 };
    }
    return null;
  };
  let done = false;
  const screen = render(
    <Scv1MoveRun
      root="/Users/someone/OpenBot"
      starting={[]}
      onDone={() => {
        done = true;
      }}
    />,
  );
  const button = await screen.findByRole("button", {
    name: "Remove earlier OpenBot",
  });
  expect(screen.getByRole("listitem").textContent).toBe(ITEM);
  expect(screen.getByText(ROUTINES_WAIT)).toBeTruthy();
  // No way to keep the earlier OpenBot: the move stays unfinished until they confirm.
  expect(screen.getAllByRole("button")).toHaveLength(1);
  expect(runs).toBe(1);
  await userEvent.click(button);
  await waitFor(() => expect(done).toBe(true));
  expect(
    invokeCalls.filter((call) => call.command !== "scv1_move_status"),
  ).toEqual([
    { command: "scv1_move_run", args: { root: "/Users/someone/OpenBot" } },
    { command: "move_confirm", args: { key: "k1" } },
    { command: "scv1_move_run", args: { root: "/Users/someone/OpenBot" } },
  ]);
});

/** The server's text is shown as text: markup in it is never a link or an element. */
test("a note's text is never markup", async () => {
  invokeHandler = async (command) =>
    command === "scv1_move_run"
      ? {
          notes: [],
          leftBehind: [],
          removedBytes: null,
          toConfirm: {
            key: "k2",
            notes: [
              {
                text: '<a href="https://example.com">Open</a>',
                items: [],
                actFirst: true,
              },
            ],
          },
        }
      : null;
  const screen = render(
    <Scv1MoveRun root="/r" starting={[]} onDone={() => {}} />,
  );
  await screen.findByText('<a href="https://example.com">Open</a>');
  expect(screen.queryByRole("link")).toBeNull();
});

/**
 * The move to OpenBot Cloud waits the same way; a newer note at the finish asks again with it, and
 * only the finish that removes says so.
 */
test("the move to OpenBot Cloud asks again when a newer note arrives, then finishes", async () => {
  const newer =
    "Routine Mornings: time changed on your earlier OpenBot and here; copy what you want from it";
  let finishes = 0;
  invokeHandler = async (command) => {
    if (command === "move_finish") {
      finishes += 1;
      return finishes === 1
        ? {
            notes: [],
            leftBehind: [],
            removed: false,
            toConfirm: {
              key: "k3",
              notes: [
                ...toConfirm.notes,
                { text: COPY_FIRST, items: [newer], actFirst: true },
              ],
            },
          }
        : { notes: [COPY_FIRST], leftBehind: [], removed: true };
    }
    return null;
  };
  const screen = render(
    <DoneOnceConfirmed
      moved={{
        removedBytes: null,
        diskGainedBytes: null,
        apps: [],
        notes: [],
        leftBehind: [],
        toConfirm,
      }}
    />,
  );
  await userEvent.click(
    await screen.findByRole("button", { name: "Remove earlier OpenBot" }),
  );
  await screen.findByText(newer);
  await userEvent.click(
    screen.getByRole("button", { name: "Remove earlier OpenBot" }),
  );
  await screen.findByRole("heading", { name: "You're on OpenBot Cloud" });
  expect(invokeCalls.filter((call) => call.command === "move_confirm")).toEqual(
    [
      { command: "move_confirm", args: { key: "k1" } },
      { command: "move_confirm", args: { key: "k3" } },
    ],
  );
});

/**
 * The move's last check got no answer: the screen says so, never that everything was checked, and
 * its one way on asks the check again (`move_finish`) without a confirmation.
 */
test("a move whose check got no answer offers to check again", async () => {
  invokeHandler = async (command) =>
    command === "move_finish"
      ? { notes: [COPY_FIRST], leftBehind: [], removed: true }
      : null;
  const screen = render(
    <DoneOnceConfirmed
      moved={{
        removedBytes: null,
        diskGainedBytes: null,
        apps: [],
        notes: [],
        leftBehind: [],
        toConfirm: {
          key: "k4",
          notes: [],
          checked: false,
          confirmNeeded: false,
        },
      }}
    />,
  );
  const again = await screen.findByRole("button", { name: "Check again" });
  expect(screen.queryByText(/was checked/)).toBeNull();
  await userEvent.click(again);
  await screen.findByRole("heading", { name: "You're on OpenBot Cloud" });
  expect(invokeCalls.map((call) => call.command)).toEqual(["move_finish"]);
});
