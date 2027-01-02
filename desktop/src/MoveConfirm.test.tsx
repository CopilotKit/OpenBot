/**
 * The screen that holds the earlier OpenBot's removal until the person confirms (`MoveConfirm.tsx`),
 * in both moves. The shell's commands are the stand-in, answered as `desktop_move` and
 * `desktop_scv1_move` answer them; the screens are the real ones.
 */
import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { cleanup, render, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { mockModuleForThisFile } from "./moduleMock";

beforeAll(() => GlobalRegistrator.register());
afterAll(() => GlobalRegistrator.unregister());

type Invoke = (command: string, args?: unknown) => Promise<unknown>;
let invokeHandler: Invoke = async () => null;
const invokeCalls: { command: string; args?: unknown }[] = [];
await mockModuleForThisFile("@tauri-apps/api/core", () => ({
  invoke: (command: string, args?: unknown) => {
    invokeCalls.push({ command, args });
    // The move's status, unless a test says otherwise: counted, with nothing that never arrived.
    if (command === "scv1_move_status")
      return invokeHandler(command, args).then(
        (status) =>
          status ?? { putBack: null, settings: null, quarantine: "nothing" },
      );
    return invokeHandler(command, args);
  },
}));
await mockModuleForThisFile("@tauri-apps/api/event", () => ({
  listen: async () => () => {},
}));
await mockModuleForThisFile("./Mark", () => ({
  Mark: ({ name }: { name: string }) => <span>{name}</span>,
  ButtonMark: () => null,
  MarkImage: ({ name }: { name: string }) => <span>{name}</span>,
}));

process.env.VITE_OPENBOT_NATIVE = "true";
const {
  MoveConfirm,
  NO_MOVE_WAITING,
  ROUTINES_WAIT,
  EARLIER_NOT_SHOWN,
  COPY_HOLDS_SHOWN,
  REMOVE_WAITS_COPY,
  REMOVE_GONE,
  REMOVE_WITHOUT,
  NOTHING_UNTIL_REMOVE,
  EARLIER_LEFT_OUT,
  EARLIER_PART_LEFT_OUT,
  EARLIER_SOME_NOT_SHOWN,
  EARLIER_UNREADABLE,
  EARLIER_NOT_WAITING,
  EARLIER_RECORD_UNREADABLE,
} = await import("./MoveConfirm");
const { Scv1MoveRun, SCV1_NEVER_REACHED, SCV1_NOT_MOVED } = await import(
  "./Scv1Move"
);
const { DoneOnceConfirmed } = await import("./MoveToCloud");

afterEach(() => {
  cleanup();
  invokeCalls.length = 0;
});

/** What the screens asked of the shell, but the status they poll and the earlier text they read. */
const shellCalls = () =>
  invokeCalls.filter(
    (call) =>
      call.command !== "scv1_move_status" &&
      call.command !== "move_earlier_text",
  );

/** The earlier text with every item shown, as `move_earlier_text` reads it. */
const allShown = Array.from({ length: 5 }, () =>
  Array.from({ length: 5 }, () => ({ text: "Earlier text.", look: "shown" })),
);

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
    if (command === "move_earlier_text") return allShown;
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
  await waitFor(() =>
    expect(screen.getByRole("listitem").textContent).toBe(
      "Bot Planner: may have changed on your earlier OpenBot. Its text from your earlier OpenBot is shown below. Copy what you want from here before you remove it.Earlier text.",
    ),
  );
  expect(screen.getByText(ROUTINES_WAIT)).toBeTruthy();
  // No way to keep the earlier OpenBot: the move stays unfinished until they confirm.
  expect(
    screen.getAllByRole("button").map((button) => button.textContent),
  ).toEqual(["Save a copy", "Remove earlier OpenBot"]);
  expect(runs).toBe(1);
  await userEvent.click(button);
  await waitFor(() => expect(done).toBe(true));
  expect(shellCalls()).toEqual([
    { command: "scv1_move_run", args: { root: "/Users/someone/OpenBot" } },
    { command: "move_confirm", args: { key: "k1", without: [] } },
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
    if (command === "move_earlier_text") return allShown;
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
      onEnded={() => {}}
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
      { command: "move_confirm", args: { key: "k1", without: [] } },
      { command: "move_confirm", args: { key: "k3", without: [] } },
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
      onEnded={() => {}}
    />,
  );
  const again = await screen.findByRole("button", { name: "Check again" });
  expect(screen.queryByText(/was checked/)).toBeNull();
  await userEvent.click(again);
  await screen.findByRole("heading", { name: "You're on OpenBot Cloud" });
  expect(shellCalls().map((call) => call.command)).toEqual(["move_finish"]);
});

/** A Retry whose check got no answer: the notes before its removal wait for the person. */
const unchecked = {
  key: "k5",
  notes: toConfirm.notes,
  checked: false,
  confirmNeeded: true,
};
const checkedAgain = {
  key: "k6",
  notes: toConfirm.notes,
  checked: true,
  confirmNeeded: true,
};

/**
 * Check again, on a move whose removal waits for the person, only asks the check: it never confirms
 * for them. The notes that come back ask them, and only Remove earlier OpenBot confirms.
 */
test("on the move from the earlier OpenBot, Check again never confirms the removal", async () => {
  let runs = 0;
  invokeHandler = async (command) => {
    if (command === "move_earlier_text") return allShown;
    if (command === "scv1_move_run") {
      runs += 1;
      if (runs === 1)
        return {
          notes: [],
          leftBehind: [],
          removedBytes: null,
          toConfirm: unchecked,
        };
      if (runs === 2)
        return {
          notes: [],
          leftBehind: [],
          removedBytes: null,
          toConfirm: checkedAgain,
        };
      return { notes: [], leftBehind: [], removedBytes: 1000 };
    }
    return null;
  };
  let done = false;
  const screen = render(
    <Scv1MoveRun
      root="/r"
      starting={[]}
      onDone={() => {
        done = true;
      }}
    />,
  );
  await userEvent.click(
    await screen.findByRole("button", { name: "Check again" }),
  );
  const remove = await screen.findByRole("button", {
    name: "Remove earlier OpenBot",
  });
  expect(invokeCalls.map((call) => call.command)).not.toContain("move_confirm");
  expect(runs).toBe(2);
  await userEvent.click(remove);
  await waitFor(() => expect(done).toBe(true));
  expect(shellCalls()).toEqual([
    { command: "scv1_move_run", args: { root: "/r" } },
    { command: "scv1_move_run", args: { root: "/r" } },
    { command: "move_confirm", args: { key: "k6", without: [] } },
    { command: "scv1_move_run", args: { root: "/r" } },
  ]);
});

test("on the move to OpenBot Cloud, Check again never confirms the removal", async () => {
  let finishes = 0;
  invokeHandler = async (command) => {
    if (command === "move_earlier_text") return allShown;
    if (command === "move_finish") {
      finishes += 1;
      return finishes === 1
        ? { notes: [], leftBehind: [], removed: false, toConfirm: checkedAgain }
        : { notes: [], leftBehind: [], removed: true };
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
        toConfirm: unchecked,
      }}
      onEnded={() => {}}
    />,
  );
  await userEvent.click(
    await screen.findByRole("button", { name: "Check again" }),
  );
  const remove = await screen.findByRole("button", {
    name: "Remove earlier OpenBot",
  });
  expect(shellCalls().map((call) => call.command)).toEqual(["move_finish"]);
  await userEvent.click(remove);
  await screen.findByRole("heading", { name: "You're on OpenBot Cloud" });
  expect(shellCalls()).toEqual([
    { command: "move_finish", args: undefined },
    { command: "move_confirm", args: { key: "k6", without: [] } },
    { command: "move_finish", args: undefined },
  ]);
});

/**
 * Finishing found nothing on record (`removed` false, nothing to confirm): the move ended, and the
 * screen never says it finished.
 */
test("a finish that removed nothing and asks nothing never says the move finished", async () => {
  invokeHandler = async (command) => {
    if (command === "move_earlier_text") return allShown;
    return command === "move_finish"
      ? { notes: [], leftBehind: [], removed: false, toConfirm: null }
      : null;
  };
  const ended: unknown[] = [];
  const screen = render(
    <DoneOnceConfirmed
      moved={{
        removedBytes: null,
        diskGainedBytes: null,
        apps: [],
        notes: [],
        leftBehind: [],
        toConfirm: checkedAgain,
      }}
      onEnded={(problem) => ended.push(problem)}
    />,
  );
  await userEvent.click(
    await screen.findByRole("button", { name: "Remove earlier OpenBot" }),
  );
  await waitFor(() => expect(ended).toEqual([{ said: NO_MOVE_WAITING }]));
  expect(
    screen.queryByRole("heading", { name: "You're on OpenBot Cloud" }),
  ).toBeNull();
});

const MISSING_ITEM =
  "Bot Ghost: may have changed on your earlier OpenBot; copy what you want from it";
const twoItems = {
  key: "k7",
  notes: [{ text: COPY_FIRST, items: [ITEM, MISSING_ITEM], actFirst: true }],
};
/** The earlier OpenBot's text, as `move_earlier_text` reads it from the export the move kept. */
const earlierText = [
  [{ text: "instructions: Plan my week.\nKeep Fridays free." }, { text: null }],
];

/**
 * The earlier OpenBot is stopped and every Start is refused while the move waits, so the screen
 * never sends the person to open it. Each noted item shows the earlier OpenBot's text on the screen,
 * read from what the move kept; an item whose text isn't kept says so. Nothing starts or opens the
 * earlier OpenBot, and nothing is confirmed by looking.
 */
test("each noted item shows the earlier OpenBot's text on the screen, without opening it", async () => {
  invokeHandler = async (command) =>
    command === "move_earlier_text" ? earlierText : null;
  const screen = render(
    <MoveConfirm toConfirm={twoItems} onConfirmed={() => {}} />,
  );
  const items = await screen.findAllByRole("listitem");
  await waitFor(() =>
    expect(items[0].textContent).toContain("Keep Fridays free."),
  );
  expect(items[1].textContent).toContain(EARLIER_NOT_SHOWN);
  expect(screen.queryByText(/open your earlier OpenBot/i)).toBeNull();
  expect(shellCalls()).toEqual([]);
  expect(invokeCalls).toEqual([
    { command: "move_earlier_text", args: { key: "k7" } },
  ]);
});

/**
 * Every item and every note past the twentieth is on the screen before the person confirms: the
 * first twenty show, a line under them says how many more and where, and Show all lists the rest by
 * name. An item named "And 5 more." shows its own name and earlier text, apart from that line.
 */
test("every named item can be read on the screen before the removal is confirmed", async () => {
  const names = Array.from({ length: 25 }, (_, at) => `Routine r${at}`);
  names[24] = "And 5 more.";
  const notes = [
    { text: COPY_FIRST, items: names, actFirst: false },
    ...Array.from({ length: 24 }, (_, at) => ({
      text: `Note n${at + 1}`,
      items: [],
      actFirst: false,
    })),
  ];
  invokeHandler = async (command) =>
    command === "move_earlier_text"
      ? notes.map((note) =>
          note.items.map((_, at) => ({ text: `earlier ${at}` })),
        )
      : null;
  const screen = render(
    <MoveConfirm toConfirm={{ key: "k9", notes }} onConfirmed={() => {}} />,
  );
  const showAll = await screen.findByRole("button", { name: "Show all 25" });
  expect(screen.getAllByRole("listitem")).toHaveLength(20);
  expect(screen.getAllByRole("region")).toHaveLength(20);
  const allNotes = screen.getByRole("button", { name: "Show all 25 notes" });
  for (const button of [showAll, allNotes]) {
    expect(button.getAttribute("aria-expanded")).toBe("false");
    await userEvent.click(button);
    expect(button.getAttribute("aria-expanded")).toBe("true");
  }
  const items = screen.getAllByRole("listitem");
  expect(items).toHaveLength(25);
  await waitFor(() => expect(items[24].textContent).toContain("earlier 24"));
  items.forEach((item, at) => {
    expect(item.textContent).toBe(`${names[at]}earlier ${at}`);
  });
  expect(
    screen
      .getAllByRole("region")
      .map((note) => note.getAttribute("aria-label")),
  ).toEqual(notes.map((note) => note.text));
  expect(
    screen.getByRole("button", { name: "Remove earlier OpenBot" }),
  ).toBeTruthy();
});

/**
 * What the person must act on first is never behind Show all: with 25 such items, and such a note
 * past the twentieth, every one is on the screen at once, before Remove can be pressed.
 */
test("every item to act on first is on the screen without Show all", async () => {
  const names = Array.from({ length: 25 }, (_, at) => `Routine r${at}`);
  const notes = [
    { text: COPY_FIRST, items: names, actFirst: true },
    ...Array.from({ length: 24 }, (_, at) => ({
      text: `Note n${at + 1}`,
      items: at === 21 ? ["Bot late"] : [],
      actFirst: at === 21,
    })),
  ];
  invokeHandler = async (command) =>
    command === "move_earlier_text"
      ? notes.map((note) =>
          note.items.map((_, at) => ({ text: `earlier ${at}`, look: "shown" })),
        )
      : null;
  const screen = render(
    <MoveConfirm toConfirm={{ key: "k21", notes }} onConfirmed={() => {}} />,
  );
  const remove = await screen.findByRole("button", {
    name: "Remove earlier OpenBot",
  });
  await waitFor(() => expect(remove.hasAttribute("disabled")).toBe(false));
  const items = screen.getAllByRole("listitem");
  expect(items.map((item) => item.textContent)).toEqual([
    ...names.map((name, at) => `${name}earlier ${at}`),
    "Bot lateearlier 0",
  ]);
  expect(screen.queryByRole("button", { name: "Show all 25" })).toBeNull();
  expect(screen.getByRole("region", { name: "Note n22" })).toBeTruthy();
  // The notes past the twentieth that ask nothing of the person still wait for Show all.
  expect(screen.getByText(/And 4 more notes/)).toBeTruthy();
});

/**
 * FOUND ON A MAC (Dec 28, 2026): a note about 22 Bots changed on both sides named ten, and Remove
 * took R29C Bot 01's newer edit with the earlier OpenBot. While a note is about more than it names
 * (`unlisted`), its whole sentence is on the screen, Remove isn't offered, the shell's sentence says
 * the earlier OpenBot stays, and Check again runs the move again without confirming anything.
 */
test("a note about more changed items than it names never offers Remove", async () => {
  const text = [
    "Some things changed on your earlier OpenBot since your last move, and stay as they are here.",
    ...Array.from(
      { length: 21 },
      (_, at) =>
        `R29C Bot ${at === 13 ? "01" : String(at + 22).padStart(2, "0")}: its instructions changed on your earlier OpenBot after the last move, so copy what you want from there.`,
    ),
  ].join(" ");
  expect(text.length).toBeGreaterThan(2_000);
  const items = [3, 5, 6, 7, 8, 9, 10, 11, 12, 13].map(
    (bot) => `R29C Bot ${String(bot).padStart(2, "0")}`,
  );
  invokeHandler = async (command) =>
    command === "move_earlier_text"
      ? [items.map(() => ({ text: "Earlier text.", look: "shown" }))]
      : null;
  let again = 0;
  const screen = render(
    <MoveConfirm
      toConfirm={{
        key: "k-unlisted",
        notes: [{ text, items, actFirst: true, unlisted: true }],
      }}
      onConfirmed={() => {
        again += 1;
      }}
    />,
  );
  const check = await screen.findByRole("button", { name: "Check again" });
  expect(screen.getByRole("region", { name: /R29C Bot 01:/ })).toBeTruthy();
  expect(
    screen.queryByRole("button", { name: "Remove earlier OpenBot" }),
  ).toBeNull();
  const sentence = rustConst(shellSource("move_waiting.rs"), "NOT_ALL_LISTED");
  expect(sentence).toContain("nothing is lost");
  expect(screen.getByText(sentence)).toBeTruthy();
  await userEvent.click(check);
  expect(again).toBe(1);
  expect(shellCalls()).toEqual([]);
});

/** What the move from the earlier OpenBot (`native`) says instead of copying from the earlier OpenBot. */
const COPY_FROM_HERE =
  "Its text from your earlier OpenBot is shown below. Copy what you want from here before you remove it.";
const GHOST =
  "Bot Ghost: may have changed on your earlier OpenBot; copy what you want from it";
const WEEKLY =
  "Conversation Weekly: name changed on your earlier OpenBot and here; copy what you want from it";
const LEFT_OUT =
  "This was too large to keep here with everything else, so it can't be shown. It is still in your earlier OpenBot, which stays stopped on this computer until you remove it.";
const shownAndNot = {
  key: "k22",
  notes: [{ text: COPY_FIRST, items: [ITEM, GHOST, WEEKLY], actFirst: true }],
};
const shownAndNotText = [
  [
    { text: "Earlier text.", look: "shown" },
    { text: null, look: "missing", why: null },
    { text: null, look: "missing", why: LEFT_OUT },
  ],
];

/** The move from the earlier OpenBot waits on `toConfirm`, with `earlier` as its earlier text. */
function nativeAsking(toConfirm: unknown, earlier: () => Promise<unknown>) {
  invokeHandler = async (command) => {
    if (command === "move_earlier_text") return earlier();
    if (command === "scv1_move_run")
      return { notes: [], leftBehind: [], removedBytes: null, toConfirm };
    return null;
  };
  return render(
    <Scv1MoveRun
      root="/Users/someone/OpenBot"
      starting={[]}
      onDone={() => {}}
    />,
  );
}

/**
 * The move from the earlier OpenBot never sends the person to it: this app took its place. Where the
 * server says to copy from the earlier OpenBot, the screen says to copy from here when the text is
 * shown, and says nothing of copying when it isn't. Nothing says the earlier OpenBot stays stopped
 * until it is removed. The box still names what can't be shown, by the server's own words.
 */
test("on the move from the earlier OpenBot, the screen is where the text is copied from", async () => {
  const screen = nativeAsking(shownAndNot, async () => shownAndNotText);
  const remove = await screen.findByRole("button", {
    name: "Remove earlier OpenBot",
  });
  const note = screen.getByRole("region", {
    name: `Some things changed on your earlier OpenBot since your last move. ${COPY_FROM_HERE}`,
  });
  await waitFor(() =>
    expect(note.querySelector("li")?.textContent).toBe(
      `Bot Planner: may have changed on your earlier OpenBot. ${COPY_FROM_HERE}Earlier text.`,
    ),
  );
  const items = note.querySelectorAll("li");
  expect(items[1].textContent).toBe(
    "Bot Ghost: may have changed on your earlier OpenBotThis can't be shown here. Removing your earlier OpenBot deletes it.",
  );
  expect(items[2].textContent).toBe(
    "Conversation Weekly: name changed on your earlier OpenBot and hereThis was too large to keep here with everything else, so it can't be shown. Removing your earlier OpenBot deletes it.",
  );
  const said = screen.container.textContent ?? "";
  expect(said).not.toMatch(
    /copy what you want from (it|your earlier OpenBot)/i,
  );
  expect(said).not.toContain("until you remove it");
  expect(said).not.toContain("stays stopped on this computer");
  expect(said).not.toMatch(/earlier OpenBot app/i);
  expect(
    screen.getByText(
      "Nothing is removed until you choose Remove earlier OpenBot.",
    ),
  ).toBeTruthy();
  const without = screen.getByRole("region", {
    name: "Removing your earlier OpenBot goes without these:",
  });
  expect(
    [...without.querySelectorAll("li")].map((item) => item.textContent),
  ).toEqual([
    "Bot Ghost: may have changed on your earlier OpenBot",
    "Conversation Weekly: name changed on your earlier OpenBot and here",
  ]);
  await userEvent.click(screen.getByRole("checkbox", { name: REMOVE_WITHOUT }));
  await userEvent.click(remove);
  // What the box agreed to is the server's own list, as it came.
  await waitFor(() =>
    expect(shellCalls()).toContainEqual({
      command: "move_confirm",
      args: { key: "k22", without: [GHOST, WEEKLY] },
    }),
  );
});

/** The move to OpenBot Cloud says the same notes as it always has. */
test("on the move to OpenBot Cloud, the notes and what can't be shown are said as before", async () => {
  invokeHandler = async (command) =>
    command === "move_earlier_text" ? shownAndNotText : null;
  const screen = render(
    <MoveConfirm toConfirm={shownAndNot} onConfirmed={() => {}} />,
  );
  await screen.findByRole("button", { name: "Remove earlier OpenBot" });
  const note = screen.getByRole("region", { name: COPY_FIRST });
  await waitFor(() =>
    expect(note.querySelector("li")?.textContent).toBe(`${ITEM}Earlier text.`),
  );
  const items = note.querySelectorAll("li");
  expect(items[1].textContent).toBe(`${GHOST}${EARLIER_NOT_SHOWN}`);
  expect(items[2].textContent).toBe(`${WEEKLY}${LEFT_OUT}`);
  expect(screen.getByText(NOTHING_UNTIL_REMOVE)).toBeTruthy();
  expect(NOTHING_UNTIL_REMOVE).toContain(
    "your earlier OpenBot stays stopped on this computer",
  );
});

/**
 * On the move from the earlier OpenBot, kept text that can't be read never says the earlier OpenBot
 * stays stopped until it is removed: nothing is removed until Remove.
 */
test("on the move from the earlier OpenBot, earlier text that can't be read says nothing is removed until Remove", async () => {
  for (const [kind, said] of [
    [
      "earlier-unreadable",
      "OpenBot couldn't read the copy it kept of your earlier OpenBot, so nothing can be shown under the items. Nothing is removed until you choose Remove earlier OpenBot.",
    ],
    [
      "move-record-unreadable",
      "OpenBot couldn't read its record of the move, so nothing can be shown under the items. Check there's room on the disk, then reopen the move. Nothing is removed until you choose Remove earlier OpenBot.",
    ],
  ]) {
    const screen = nativeAsking(shownAndNot, async () => {
      throw { said: "From the shell.", kind };
    });
    await screen.findByRole("button", { name: "Remove earlier OpenBot" });
    await waitFor(() =>
      expect(
        screen.container.querySelector(".setup-header-block .lede")
          ?.textContent,
      ).toContain(said),
    );
    cleanup();
  }
});

/** A file of the shell's source (`src-tauri/src`), as it is now. */
const shellSource = (file: string) =>
  readFileSync(join(import.meta.dir, "..", "src-tauri", "src", file), "utf8");

/**
 * The text of `pub const NAME: &str = "…";` in `source`, as Rust reads it: a `\` at a line's end
 * joins the next line without its leading spaces. Any other escape fails, so none is misread.
 */
function rustConst(source: string, name: string): string {
  const found = source.match(
    new RegExp(`pub const ${name}: &str = "((?:[^"\\\\]|\\\\[\\s\\S])*)";`),
  );
  if (!found) throw new Error(`move_earlier.rs has no ${name}`);
  const text = found[1].replace(/\\\n\s*/g, "");
  if (text.includes("\\")) throw new Error(`${name} has an escape`);
  return text;
}

/**
 * The screen says the move from the earlier OpenBot's words in place of the shell's by matching the
 * shell's exact sentences (`move_earlier`). Each copy here is the shell's own, so a change to the
 * shell's words fails here instead of the screen falling back to the move to OpenBot Cloud's words.
 */
test("the screen's copies of the shell's sentences are the shell's own", () => {
  const earlier = shellSource("move_earlier.rs");
  const copies: [string, string][] = [
    ["NOT_SHOWN", EARLIER_NOT_SHOWN],
    ["LEFT_OUT", EARLIER_LEFT_OUT],
    ["PART_LEFT_OUT", EARLIER_PART_LEFT_OUT],
    ["SOME_NOT_SHOWN", EARLIER_SOME_NOT_SHOWN],
    ["UNREADABLE", EARLIER_UNREADABLE],
    ["NOT_WAITING_NOW", EARLIER_NOT_WAITING],
    ["RECORD_UNREADABLE", EARLIER_RECORD_UNREADABLE],
  ];
  expect(
    Object.fromEntries(
      copies.map(([name]) => [name, rustConst(earlier, name)]),
    ),
  ).toEqual(Object.fromEntries(copies));
});

/** What only the move to OpenBot Cloud may say: the earlier OpenBot is kept, or opened again. */
const CLOUD_ONLY = [
  "stays stopped",
  "still in your earlier OpenBot",
  "open the earlier OpenBot",
  "keep your earlier OpenBot",
  "copy what you want from your earlier OpenBot",
];

/**
 * The move from the earlier OpenBot never says the earlier OpenBot is kept or opened again, with every
 * kind of note and item, in the shell's and the server's own words: the server's recorded note
 * (`server-retry.json`, with "Regular" said as `move_to_cloud::earlier_words` says it), the items
 * `move_to_cloud::plain_item` writes, and each sentence `move_earlier` says of an item's text.
 */
test("on the move from the earlier OpenBot, nothing says the earlier OpenBot is kept or opened again", async () => {
  const earlierRs = shellSource("move_earlier.rs");
  const said = (name: string) => rustConst(earlierRs, name);
  const server = JSON.parse(shellSource("move_earlier/server-retry.json")) as {
    notes: { message: string; items: string[] }[];
  };
  const asSaid = (text: string) =>
    text.replace(/\bRegular\b/g, "your earlier OpenBot");
  const plainItems = [
    ...shellSource("move_to_cloud.rs").matchAll(/"(\{named\}: [^"]*)"/g),
  ].map((found) =>
    found[1].replace("{named}", "Bot Planner").replace("{}", "name"),
  );
  expect(plainItems).toHaveLength(2);
  const note = server.notes[0];
  const items = [
    ...note.items.slice(0, 3).map(asSaid),
    ...plainItems,
    "Routine Gone",
    "photo.png",
    "AI key",
    "Bot Ghost",
    "Bot Lost",
  ];
  const text = [
    { text: "title: Mornings", look: "shown" },
    {
      text: `${said("PART_LEFT_OUT")}\n\n${said("SOME_NOT_SHOWN")}\n\nuser: hello`,
      look: "partly",
    },
    { text: `${said("SOME_NOT_SHOWN")}\n\nname: Planner`, look: "shown" },
    { text: `${said("PART_LEFT_OUT")}\n\nuser: hi`, look: "partly" },
    { text: "name: Planner", look: "shown" },
    { text: null, look: "nothing", why: null },
    { text: null, look: "inCopy", why: said("FILE_IN_COPY") },
    { text: null, look: "missing", why: null },
    { text: null, look: "missing", why: said("LEFT_OUT") },
    { text: null, look: "missing", why: said("NOT_SHOWN") },
    // The last item has no entry at all.
  ];
  const notes = [
    { text: asSaid(note.message), items, actFirst: true },
    { text: asSaid(note.message), items: [], actFirst: false },
  ];
  const cloudOnly = (screen: ReturnType<typeof render>) => {
    const shown = (screen.container.textContent ?? "").toLowerCase();
    return CLOUD_ONLY.filter((phrase) => shown.includes(phrase.toLowerCase()));
  };
  const button = /Remove earlier OpenBot|Check again|Finish the move/;
  for (const toConfirm of [
    { key: "k30", notes },
    { key: "k35", notes, confirmNeeded: false },
    { key: "k31", notes, released: true },
    { key: "k32", notes, released: true, confirmNeeded: false },
    { key: "k33", notes, checked: false },
  ]) {
    const screen = nativeAsking(toConfirm, async () => [text]);
    await screen.findByRole("button", { name: button });
    await waitFor(() =>
      expect(screen.container.textContent).toContain("title: Mornings"),
    );
    expect({ key: toConfirm.key, said: cloudOnly(screen) }).toEqual({
      key: toConfirm.key,
      said: [],
    });
    cleanup();
  }
  for (const kind of [
    "earlier-unreadable",
    "move-record-unreadable",
    "move-not-waiting",
  ]) {
    const screen = nativeAsking({ key: "k34", notes }, async () => {
      throw { said: "From the shell.", kind };
    });
    await screen.findByRole("button", { name: button });
    await waitFor(() =>
      expect(screen.container.textContent).toContain("nothing can be shown"),
    );
    expect({ kind, said: cloudOnly(screen) }).toEqual({ kind, said: [] });
    cleanup();
  }
});

/**
 * Save a copy asks the shell to write the notes and the earlier text into a folder the person picks
 * (`move_save_earlier`), and says where it went. It confirms nothing.
 */
test("Save a copy writes the earlier text to a folder the person picks", async () => {
  invokeHandler = async (command) => {
    if (command === "move_earlier_text") return earlierText;
    if (command === "move_save_earlier")
      return {
        path: "/Users/someone/Documents/Earlier OpenBot.txt",
        files: null,
        inCopy: [[true, false]],
        notSaved: [],
      };
    return null;
  };
  let confirmed = false;
  const screen = render(
    <MoveConfirm
      toConfirm={twoItems}
      onConfirmed={() => {
        confirmed = true;
      }}
    />,
  );
  await userEvent.click(
    await screen.findByRole("button", { name: "Save a copy" }),
  );
  await screen.findByText(/Documents\/Earlier OpenBot\.txt/);
  expect(shellCalls()).toEqual([
    { command: "move_save_earlier", args: { key: "k7" } },
  ]);
  expect(confirmed).toBe(false);
});

/**
 * What is said beside Save a copy is true of every copy: it holds the text shown, never "the full
 * text", since a record's addresses and keys aren't kept.
 */
test("what is said beside Save a copy never claims the full text", async () => {
  invokeHandler = async (command) =>
    command === "move_earlier_text" ? earlierText : null;
  const screen = render(
    <MoveConfirm toConfirm={twoItems} onConfirmed={() => {}} />,
  );
  await screen.findByRole("button", { name: "Save a copy" });
  expect(COPY_HOLDS_SHOWN).toBe(
    "A saved copy holds the text shown here as plain text, including any key or password typed into a message, a memory or a file. It's yours, and stays where you save it: keep it somewhere only you can open.",
  );
  expect(screen.getByText(COPY_HOLDS_SHOWN)).toBeTruthy();
  expect(screen.container.textContent).not.toContain("full text");
});

/**
 * An item whose earlier text can't be shown never says it isn't on this computer (it
 * is, in the earlier OpenBot, stopped here): it says where it is. When the kept text can't be read
 * at all, the screen says so in its main text instead of showing nothing under the items.
 */
test("an item that can't be shown says where it is, and kept text that can't be read is said", async () => {
  invokeHandler = async (command) =>
    command === "move_earlier_text" ? earlierText : null;
  const shown = render(
    <MoveConfirm toConfirm={twoItems} onConfirmed={() => {}} />,
  );
  const items = await shown.findAllByRole("listitem");
  await waitFor(() =>
    expect(items[0].textContent).toContain("Keep Fridays free."),
  );
  expect(items[1].textContent).not.toContain("isn't on this computer");
  expect(items[1].textContent).toContain("your earlier OpenBot");
  cleanup();

  invokeHandler = async (command) => {
    if (command === "move_earlier_text")
      throw {
        said: "The kept text couldn't be read.",
        kind: "earlier-unreadable",
      };
    return null;
  };
  const unread = render(
    <MoveConfirm toConfirm={twoItems} onConfirmed={() => {}} />,
  );
  await unread.findByRole("button", { name: "Remove earlier OpenBot" });
  await waitFor(() =>
    expect(
      unread.container.querySelector(".setup-header-block .lede")?.textContent,
    ).toContain("couldn't read"),
  );
});

/**
 * The main text says what actually failed when the earlier text can't be read: a different move now
 * waits, the move's record can't be read, or the kept copy can't. Each as `move_earlier_text` marks
 * it (`kind`), never all three as the kept copy.
 */
test("the earlier text that can't be read says which thing failed", async () => {
  for (const [kind, said] of [
    [
      "move-not-waiting",
      "This is no longer the move that waits on this computer, so nothing can be shown under the items. Reopen the move to see the one that waits.",
    ],
    [
      "move-record-unreadable",
      "OpenBot couldn't read its record of the move, so nothing can be shown under the items. Check there's room on the disk, then reopen the move. Everything is still in your earlier OpenBot, which stays stopped on this computer until you remove it.",
    ],
    [
      "earlier-unreadable",
      "OpenBot couldn't read the copy it kept of your earlier OpenBot, so nothing can be shown under the items. Everything is still in your earlier OpenBot, which stays stopped on this computer until you remove it.",
    ],
  ]) {
    invokeHandler = async (command) => {
      if (command === "move_earlier_text")
        throw { said: "From the shell.", kind };
      return null;
    };
    const screen = render(
      <MoveConfirm toConfirm={twoItems} onConfirmed={() => {}} />,
    );
    await screen.findByRole("button", { name: "Remove earlier OpenBot" });
    await waitFor(() =>
      expect(
        screen.container.querySelector(".setup-header-block .lede")
          ?.textContent,
      ).toBe(
        `Everything moved and was checked. Your earlier OpenBot stays stopped, and isn't removed until you confirm. ${said}`,
      ),
    );
    cleanup();
  }
});

/**
 * A check that isn't settled is never said to have got no answer: it may have had one
 * that didn't match yet.
 */
test("a check that isn't settled is never said to have got no answer", async () => {
  invokeHandler = async () => null;
  const screen = render(
    <MoveConfirm toConfirm={unchecked} onConfirmed={() => {}} />,
  );
  await screen.findByRole("button", { name: "Check again" });
  const lede = screen.container.querySelector(".setup-header-block .lede");
  expect(lede?.textContent).not.toContain("no answer");
  expect(lede?.textContent).toContain("Check again");
});

/** The earlier text, held until the test answers it, as a slow read of the kept copy. */
function heldEarlierText() {
  let answer: (read: unknown) => void = () => {};
  let fail: (error: unknown) => void = () => {};
  invokeHandler = (command) =>
    command === "move_earlier_text"
      ? new Promise((resolve, reject) => {
          answer = resolve;
          fail = reject;
        })
      : Promise.resolve(null);
  return {
    answer: (read: unknown) => answer(read),
    fail: (error: unknown) => fail(error),
  };
}

/**
 * Remove earlier OpenBot waits for the earlier text: it can't be pressed until the text, or why it
 * can't be read, has arrived.
 */
test("Remove waits until the earlier text has arrived", async () => {
  const held = heldEarlierText();
  const screen = render(
    <MoveConfirm toConfirm={twoItems} onConfirmed={() => {}} />,
  );
  const remove = await screen.findByRole("button", {
    name: "Remove earlier OpenBot",
  });
  expect(remove.hasAttribute("disabled")).toBe(true);
  held.answer(allShown);
  await waitFor(() => expect(remove.hasAttribute("disabled")).toBe(false));
});

/**
 * Earlier text that fails to read shows nothing under the items, and no copy holds them: Remove
 * waits for the person to remove it without every item, each named, and then confirms that list.
 */
test("once the earlier text fails to read, Remove waits for the box naming every item", async () => {
  const held = heldEarlierText();
  const screen = render(
    <MoveConfirm toConfirm={twoItems} onConfirmed={() => {}} />,
  );
  const remove = await screen.findByRole("button", {
    name: "Remove earlier OpenBot",
  });
  expect(remove.hasAttribute("disabled")).toBe(true);
  held.fail({ said: "From the shell.", kind: "earlier-unreadable" });
  const box = await screen.findByRole("checkbox", { name: REMOVE_WITHOUT });
  expect(withoutNamed(screen)).toEqual([ITEM, MISSING_ITEM]);
  expect(remove.hasAttribute("disabled")).toBe(true);
  await userEvent.click(box);
  await waitFor(() => expect(remove.hasAttribute("disabled")).toBe(false));
  await userEvent.click(remove);
  await waitFor(() =>
    expect(shellCalls()).toEqual([
      {
        command: "move_confirm",
        args: { key: "k7", without: [ITEM, MISSING_ITEM] },
      },
    ]),
  );
});

test("Check again can be pressed while the earlier text is read", async () => {
  heldEarlierText();
  const screen = render(
    <MoveConfirm toConfirm={unchecked} onConfirmed={() => {}} />,
  );
  const again = await screen.findByRole("button", { name: "Check again" });
  expect(again.hasAttribute("disabled")).toBe(false);
});

/** An item the read text has no entry for says it can't be shown, instead of nothing. */
test("an item with no earlier entry says it can't be shown", async () => {
  invokeHandler = async (command) =>
    command === "move_earlier_text" ? [[earlierText[0][0]]] : null;
  const screen = render(
    <MoveConfirm toConfirm={twoItems} onConfirmed={() => {}} />,
  );
  const items = await screen.findAllByRole("listitem");
  await waitFor(() =>
    expect(items[0].textContent).toContain("Keep Fridays free."),
  );
  expect(items[1].textContent).toContain(EARLIER_NOT_SHOWN);
});

/** Each item as `move_earlier_text` marks it (`move_earlier::Look`). */
const looks = (...items: [string | null, string][]) => [
  items.map(([text, look]) => ({ text, look })),
];

const fourItems = {
  key: "k10",
  notes: [
    {
      text: COPY_FIRST,
      items: ["Routine Mornings", "Routine Gone", "AI key", "photo.png"],
      actFirst: true,
    },
  ],
};

/**
 * Remove stayed on while something on the list could neither be shown nor was in a saved copy. It
 * stays off until the person ticks the box that removes it without each such item, each named
 * beside it, never ticked for them; and the main text never says the text below covers each thing.
 */
test("Remove stays off until the box names and accepts each item only in the earlier OpenBot", async () => {
  invokeHandler = async (command) =>
    command === "move_earlier_text"
      ? looks(
          ["title: Mornings", "shown"],
          [null, "nothing"],
          [null, "missing"],
          [null, "inCopy"],
        )
      : null;
  const screen = render(
    <MoveConfirm toConfirm={fourItems} onConfirmed={() => {}} />,
  );
  const remove = await screen.findByRole("button", {
    name: "Remove earlier OpenBot",
  });
  const items = await screen.findAllByRole("listitem");
  await waitFor(() => expect(items[0].textContent).toContain("Mornings"));
  expect(remove.hasAttribute("disabled")).toBe(true);
  const box = screen.getByRole("checkbox", { name: REMOVE_WITHOUT });
  expect((box as HTMLInputElement).checked).toBe(false);
  expect(withoutNamed(screen)).toEqual(["AI key"]);
  expect(
    screen.container.querySelector(".setup-header-block .lede")?.textContent,
  ).not.toContain("for each thing");
  await userEvent.click(box);
  // The file only a saved copy holds still waits for Save a copy.
  expect(remove.hasAttribute("disabled")).toBe(true);
  expect(screen.getByText(REMOVE_WAITS_COPY)).toBeTruthy();
});

/**
 * A file only a saved copy holds keeps Remove off until Save a copy saved it; a record removed on
 * the earlier OpenBot says nothing under its name, and never holds Remove off.
 */
test("a file only a copy holds turns Remove on once Save a copy saved it", async () => {
  invokeHandler = async (command) => {
    if (command === "move_earlier_text")
      return looks(
        ["title: Mornings", "shown"],
        [null, "nothing"],
        [null, "inCopy"],
      );
    if (command === "move_save_earlier")
      return {
        path: "/Users/someone/Documents/Earlier OpenBot.txt",
        files: "/Users/someone/Documents/Earlier OpenBot files",
        inCopy: [[true, true, true]],
        notSaved: [],
      };
    return null;
  };
  const threeItems = {
    key: "k11",
    notes: [
      {
        ...fourItems.notes[0],
        items: ["Routine Mornings", "Routine Gone", "photo.png"],
      },
    ],
  };
  const screen = render(
    <MoveConfirm toConfirm={threeItems} onConfirmed={() => {}} />,
  );
  const remove = await screen.findByRole("button", {
    name: "Remove earlier OpenBot",
  });
  const items = await screen.findAllByRole("listitem");
  await waitFor(() => expect(items[0].textContent).toContain("Mornings"));
  expect(items[1].textContent).toBe("Routine Gone");
  expect(remove.hasAttribute("disabled")).toBe(true);
  expect(screen.getByText(REMOVE_WAITS_COPY)).toBeTruthy();
  await userEvent.click(screen.getByRole("button", { name: "Save a copy" }));
  await waitFor(() => expect(remove.hasAttribute("disabled")).toBe(false));
});

/**
 * Beside Remove, the screen says plainly that a value that isn't shown is in no saved copy either,
 * and is gone once the earlier OpenBot is removed; and that nothing changes until Remove is pressed.
 */
test("beside Remove, a value that isn't shown is said to be gone once it is removed", async () => {
  invokeHandler = async (command) =>
    command === "move_earlier_text"
      ? looks(["title: Mornings", "shown"])
      : null;
  const screen = render(
    <MoveConfirm
      toConfirm={{
        key: "k12",
        notes: [{ ...fourItems.notes[0], items: ["Routine Mornings"] }],
      }}
      onConfirmed={() => {}}
    />,
  );
  await screen.findByRole("button", { name: "Remove earlier OpenBot" });
  expect(REMOVE_GONE).toBe(
    "Keys, addresses, pictures and files sent in chats, and other values that aren't shown here aren't in a saved copy either. Once your earlier OpenBot is removed, they're gone.",
  );
  expect(screen.getByText(REMOVE_GONE)).toBeTruthy();
  expect(screen.getByText(NOTHING_UNTIL_REMOVE)).toBeTruthy();
});

/**
 * The sentence that says what to do is the page's main text (its lede), never a status line in
 * small type under the notes.
 */
test("what to do is said as the page's main text", async () => {
  invokeHandler = async () => null;
  const screen = render(
    <MoveConfirm toConfirm={twoItems} onConfirmed={() => {}} />,
  );
  await screen.findByRole("button", { name: "Remove earlier OpenBot" });
  const lede = screen.container.querySelector(".setup-header-block .lede");
  expect(lede?.textContent).toContain("isn't removed until you confirm");
  expect(lede?.textContent).toContain("Save a copy");
});

/** The items the box names, that the removal goes without. */
function withoutNamed(screen: ReturnType<typeof render>): string[] {
  return Array.from(
    screen.container.querySelectorAll("#remove-without li"),
    (item) => item.textContent ?? "",
  );
}

/**
 * The box that removes the earlier OpenBot without what is listed sits right under the sentence that
 * says what a removal takes, names each item missing or only partly shown, and is never ticked for
 * the person. With it ticked, Remove confirms that exact list for this move's key.
 */
test("the box names each item missing or partly shown, and Remove confirms that list", async () => {
  invokeHandler = async (command) =>
    command === "move_earlier_text"
      ? looks(
          ["title: Mornings", "shown"],
          [null, "nothing"],
          [null, "missing"],
          ["Some of this was left out.\n\nuser: hello", "partly"],
        )
      : null;
  let confirmed = false;
  const screen = render(
    <MoveConfirm
      toConfirm={{
        key: "k13",
        notes: [
          {
            ...fourItems.notes[0],
            items: ["Routine Mornings", "Routine Gone", "AI key", "Trips"],
          },
        ],
      }}
      onConfirmed={() => {
        confirmed = true;
      }}
    />,
  );
  const remove = await screen.findByRole("button", {
    name: "Remove earlier OpenBot",
  });
  const box = await screen.findByRole("checkbox", { name: REMOVE_WITHOUT });
  expect((box as HTMLInputElement).checked).toBe(false);
  expect(withoutNamed(screen)).toEqual(["AI key", "Trips"]);
  expect(remove.hasAttribute("disabled")).toBe(true);
  // Right under the sentence that says what a removal takes.
  expect(screen.getByText(REMOVE_GONE).nextElementSibling?.contains(box)).toBe(
    true,
  );
  await userEvent.click(box);
  await waitFor(() => expect(remove.hasAttribute("disabled")).toBe(false));
  await userEvent.click(remove);
  await waitFor(() => expect(confirmed).toBe(true));
  expect(shellCalls()).toEqual([
    {
      command: "move_confirm",
      args: { key: "k13", without: ["AI key", "Trips"] },
    },
  ]);
});

/**
 * The box's list sits in the part of the window that scrolls, never in the footer beside Remove: with
 * many items, the notes and Remove stay in view. A long name with no spaces wraps inside the list.
 */
test("the box's list scrolls with the notes, and a long name wraps inside it", async () => {
  const long = `Skill ${"x".repeat(300)}.pdf`;
  const items = ["AI key", "Trips", "Plans", "Memory", "Notes", long];
  invokeHandler = async (command) =>
    command === "move_earlier_text"
      ? looks(...items.map((): [null, string] => [null, "missing"]))
      : null;
  const screen = render(
    <MoveConfirm
      toConfirm={{ key: "k15", notes: [{ ...fourItems.notes[0], items }] }}
      onConfirmed={() => {}}
    />,
  );
  const box = await screen.findByRole("checkbox", { name: REMOVE_WITHOUT });
  expect(withoutNamed(screen)).toEqual(items);
  const list = screen.container.querySelector("#remove-without");
  expect(list?.closest(".setup-body")).not.toBeNull();
  expect(list?.closest(".setup-footer")).toBeNull();
  // The box stays beside Remove, and names the list it is for.
  expect(box.closest(".setup-footer")).not.toBeNull();
  expect(box.getAttribute("aria-describedby")).toBe("remove-without");
  expect(list?.classList.contains("remove-without-items")).toBe(true);
  const styles = readFileSync(join(import.meta.dir, "styles.css"), "utf8");
  const rule =
    styles.match(/([^{}]*\.remove-without-items li[^{}]*)\{([^}]*)\}/)?.[2] ??
    "";
  expect(rule).toContain("overflow-wrap: anywhere");
});

/**
 * A file a saved copy couldn't hold moves to the box's list: Remove no longer waits for Save a copy,
 * and the box names it.
 */
test("a file a copy failed to save moves to the box's list", async () => {
  invokeHandler = async (command) => {
    if (command === "move_earlier_text")
      return looks(["title: Mornings", "shown"], [null, "inCopy"]);
    if (command === "move_save_earlier")
      return {
        path: "/Users/someone/Documents/Earlier OpenBot.txt",
        files: null,
        inCopy: [[true, false]],
        notSaved: ["photo.png"],
      };
    return null;
  };
  const screen = render(
    <MoveConfirm
      toConfirm={{
        key: "k14",
        notes: [
          { ...fourItems.notes[0], items: ["Routine Mornings", "photo.png"] },
        ],
      }}
      onConfirmed={() => {}}
    />,
  );
  const remove = await screen.findByRole("button", {
    name: "Remove earlier OpenBot",
  });
  await screen.findByText(REMOVE_WAITS_COPY);
  expect(screen.queryByRole("checkbox")).toBeNull();
  await userEvent.click(screen.getByRole("button", { name: "Save a copy" }));
  const box = await screen.findByRole("checkbox", { name: REMOVE_WITHOUT });
  expect(withoutNamed(screen)).toEqual(["photo.png"]);
  expect(remove.hasAttribute("disabled")).toBe(true);
  await userEvent.click(box);
  await waitFor(() => expect(remove.hasAttribute("disabled")).toBe(false));
});

/** The move from the earlier OpenBot, waiting on `more` beside one note, every item's text shown. */
const leftOut = (more: object) => ({
  ...toConfirm,
  quarantine: "some",
  ...more,
});
function leftOutScreen(first: object) {
  invokeHandler = async (command) =>
    command === "move_earlier_text" ? allShown : null;
  const confirmed: string[] = [];
  const shown = (more: object) => (
    <MoveConfirm
      native
      toConfirm={
        leftOut(more) as Parameters<typeof MoveConfirm>[0]["toConfirm"]
      }
      notMoved={SCV1_NOT_MOVED}
      beforeRemove={SCV1_NEVER_REACHED}
      onConfirmed={() => confirmed.push("confirmed")}
    />
  );
  const screen = render(shown(first));
  return {
    screen,
    confirmed,
    now: (more: object) => screen.rerender(shown(more)),
    press: async (name: string) => {
      const button = await screen.findByRole("button", { name });
      await waitFor(() => expect(button.hasAttribute("disabled")).toBe(false));
      await userEvent.click(button);
    },
    /** What the screen says of a removal, apart from the box that offers it. */
    removal: () => {
      const copy = screen.container.cloneNode(true) as HTMLElement;
      for (const label of copy.querySelectorAll("label")) label.remove();
      return (copy.textContent ?? "").match(
        /remove (?:earlier|your earlier|it)|removing|OpenBot is removed|deletes?\b/gi,
      );
    },
  };
}
const skillsLeftOut = { own: ["Weekly digest", ""], others: 2 };
const REMOVE = "Remove earlier OpenBot";
const FINISH = "Finish the move";

/** Of each kind, the counts above zero; the removal is confirmed as before. */
test("the numbers of what isn't here are listed before the removal", async () => {
  const { screen, press } = leftOutScreen({
    numbers: [
      { label: "Files", leftOut: 3, keptFirstCopy: 0, noLongerHere: 1 },
      { label: "Routines", leftOut: 0, keptFirstCopy: 2, noLongerHere: 0 },
    ],
  });
  const list = await screen.findByRole("list", { name: /didn't move/ });
  const rows = [...list.children].map((row) => row.textContent ?? "");
  expect(rows).toHaveLength(2);
  expect(rows[0]).toMatch(/^Files: 3 .*1 no longer here$/);
  expect(rows[1]).toMatch(/^Routines: 2 /);
  expect(screen.container.textContent).not.toMatch(/you deleted/i);
  expect(screen.queryByRole("checkbox")).toBeNull();
  await press(REMOVE);
  expect(shellCalls()).toEqual([
    { command: "move_confirm", args: { key: "k1", without: [] } },
  ]);
});

/** Without the person's own choice the earlier OpenBot stays; with it, the shell is told. */
test("Skills that didn't move keep the earlier OpenBot unless the person ticks the box", async () => {
  const { screen, press, removal, confirmed } = leftOutScreen({
    skillsLeftOut,
    skillsChoice: true,
  });
  const list = await screen.findByRole("list", { name: /Skills/ });
  expect([...list.children].map((row) => row.textContent)).toEqual([
    "Weekly digest",
    "A Skill without a name",
    "2 more Skills, not named here",
  ]);
  const box = screen.getByRole("checkbox", { name: /can't be undone/ });
  expect((box as HTMLInputElement).checked).toBe(false);
  expect(screen.queryByRole("button", { name: REMOVE })).toBeNull();
  expect(removal()).toBeNull();
  await press(FINISH);
  expect(shellCalls()).toEqual([
    { command: "move_confirm", args: { key: "k1", without: [] } },
  ]);
  invokeCalls.length = 0;
  await userEvent.click(box);
  expect(screen.queryByRole("button", { name: FINISH })).toBeNull();
  await press(REMOVE);
  expect(shellCalls()).toEqual([
    {
      command: "move_confirm",
      args: { key: "k1", without: [], withSkills: true },
    },
  ]);
  expect(confirmed).toHaveLength(2);
});

test("a Skill this OpenBot didn't take is listed with why, above the unticked box", async () => {
  const { screen } = leftOutScreen({
    skillsLeftOut: { own: [], others: 0 },
    skillsNotTaken: [
      "“Budget”: this OpenBot already has a Skill with the same name",
    ],
    skillsChoice: true,
  });
  const list = await screen.findByRole("list", { name: /Skills/ });
  expect([...list.children].map((row) => row.textContent)).toEqual([
    "“Budget”: this OpenBot already has a Skill with the same name",
  ]);
  const box = screen.getByRole("checkbox", { name: /can't be undone/ });
  expect((box as HTMLInputElement).checked).toBe(false);
  expect(screen.queryByRole("button", { name: REMOVE })).toBeNull();
});

/** An earlier choice on record is replaced by what the box says now. */
test("with the removal already confirmed, the box still decides", async () => {
  const { press } = leftOutScreen({
    skillsLeftOut,
    skillsChoice: true,
    confirmNeeded: false,
  });
  await press(FINISH);
  expect(shellCalls()).toEqual([
    { command: "move_confirm", args: { key: "k1", without: [] } },
  ]);
});

test("Skills that didn't move, with no choice offered, keep the earlier OpenBot", async () => {
  const { screen, press, removal } = leftOutScreen({ skillsLeftOut });
  await screen.findByText("Weekly digest");
  expect(screen.queryByRole("checkbox")).toBeNull();
  expect(removal()).toBeNull();
  await press(FINISH);
  expect(shellCalls()).toEqual([
    { command: "move_confirm", args: { key: "k1", without: [] } },
  ]);
});

test("the tick counts only for the move and the Skills it was made for", async () => {
  const choice = { skillsLeftOut, skillsChoice: true };
  const { screen, now } = leftOutScreen(choice);
  const box = async () =>
    (await screen.findByRole("checkbox", {
      name: /can't be undone/,
    })) as HTMLInputElement;
  for (const other of [
    { ...choice, skillsLeftOut: { ...skillsLeftOut, others: 3 } },
    { ...choice, key: "k2" },
  ]) {
    await userEvent.click(await box());
    expect((await box()).checked).toBe(true);
    now(other);
    expect((await box()).checked).toBe(false);
    // Nor does the tick come back with what it was made for.
    now(choice);
    expect((await box()).checked).toBe(false);
  }
});

test("while the check has to be made again, no choice about Skills is offered", async () => {
  const choice = { skillsLeftOut, skillsChoice: true };
  const { screen, now, press } = leftOutScreen({ ...choice, checked: false });
  await press("Check again");
  expect(screen.queryByRole("checkbox")).toBeNull();
  now({ ...choice, notes: [{ ...toConfirm.notes[0], unlisted: true }] });
  await press("Check again");
  expect(screen.queryByRole("checkbox")).toBeNull();
  expect(shellCalls()).toEqual([]);
});

/** The shell's own sentence wins over the choice, should both arrive. */
test("where the shell says why the earlier OpenBot stays, no removal is offered", async () => {
  const staysWhy =
    "OpenBot couldn't check every Skill, so your earlier OpenBot stays on this computer.";
  const { screen, press, removal } = leftOutScreen({
    staysWhy,
    skillsLeftOut,
    skillsChoice: true,
  });
  await waitFor(() => expect(screen.container.textContent).toContain(staysWhy));
  expect(screen.queryByRole("checkbox")).toBeNull();
  expect(removal()).toBeNull();
  await press(FINISH);
  expect(shellCalls()).toEqual([
    { command: "move_confirm", args: { key: "k1", without: [] } },
  ]);
});
