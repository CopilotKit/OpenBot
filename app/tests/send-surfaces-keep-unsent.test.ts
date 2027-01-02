import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";

setDefaultTimeout(15_000);

/**
 * EVERY BOX A MESSAGE TO A CONVERSATION IS TYPED IN KEEPS IT IN THE ONE STORE UNTIL THE SERVER HAS IT.
 *
 * FOUND IN REVIEW OF THE 1.5 REDESIGN: a conversation with one Bot kept a sent message in the browser
 * until the server had it (kept-first-message.ts), and put it back on the next opening if the page went
 * first, but a group's box (groups and shared conversations) kept nothing: a page closed or reloaded
 * before the server answered lost the words. Each screen that sends had wired the store up on its own,
 * and the one that didn't was never asked to.
 *
 * So every screen that draws a message box is named here, with how what it sends is kept: each
 * message, under its id, with the settling on the next opening (`putBackUnsent`, `takeBackDelivered`);
 * a conversation's first message, kept in its box's draft and then with its conversation (the start
 * flow); the box a screen above draws; or nothing, with why, for a box that doesn't send a message to
 * a conversation. A new screen with a box goes red here until it says which, and a screen that says it
 * keeps each message goes red if it stops calling the store. The store's own names for kept messages
 * are used nowhere else, so there is never a second copy of it.
 */

const SRC = join(import.meta.dir, "..", "src");

type Surface =
  | {
      /** Each message it sends is kept under its id until the server has it, and settled on opening. */
      keeps: "each message";
      /** What else in the file shows it is wired to the store (a box with no `channelId` names it). */
      also?: readonly string[];
    }
  | {
      /** Its message makes the conversation: kept in the box's draft, then with the conversation. */
      keeps: "the first message";
      /** What in the file shows it. */
      by: readonly string[];
    }
  | {
      /** The box these screens draw; each of them is named here with how it keeps. */
      keeps: "the box of";
      drawnBy: readonly string[];
      /** What in the file keeps the words it holds for them (its queue). */
      by: readonly string[];
    }
  | {
      keeps: "nothing";
      /** Why: what it sends is not a message to a conversation. */
      why: string;
    };

/** What every screen that keeps each message calls in the one store (kept-first-message.ts). */
const EACH_MESSAGE = [
  "keepUnsent(",
  "forgetUnsent(",
  "noteSentUnder(",
  "putBackUnsent(",
  "takeBackDelivered(",
] as const;

const SURFACES: Record<string, Surface> = {
  // A conversation with one Bot, a Bot's main chat and its subthreads (each its own conversation).
  "components/channels/channel-chat.tsx": { keeps: "each message" },
  // A group and a shared conversation. Its box takes no files, so it names its conversation itself.
  "components/channels/group-chat.tsx": {
    keeps: "each message",
    also: ["keptFor={channelId}"],
  },
  "components/channels/conversation-view.tsx": {
    keeps: "the box of",
    drawnBy: [
      "components/channels/channel-chat.tsx",
      "routes/_authed/_app/channel/new.tsx",
      "routes/_authed/_app/start.$startId.tsx",
      "routes/_authed/_app/new-subthread.tsx",
    ],
    by: ["keepUnsentOnly(", "queueKeepsUnsent("],
  },
  // Home and a new conversation: the start flow keeps the first message with its conversation.
  "routes/_authed/_app/index.tsx": {
    keeps: "the first message",
    by: ["useStartChannel(", "holdsFilesUntilSent"],
  },
  "routes/_authed/_app/channel/new.tsx": {
    keeps: "the first message",
    by: ["useStartChannel(", "holdsFilesUntilSent"],
  },
  // The placeholder a start opens on: what is typed there waits in its draft for the conversation.
  "routes/_authed/_app/start.$startId.tsx": {
    keeps: "the first message",
    by: ["holdsFilesUntilSent"],
  },
  // A new subthread: the words stay in the box's draft until the server has made it.
  "routes/_authed/_app/new-subthread.tsx": {
    keeps: "the first message",
    by: ["holdsFilesUntilSent", "forgetSavedDraft("],
  },
  "components/routines/routine-box.tsx": {
    keeps: "nothing",
    why: "a routine described in words, read back before anything is made",
  },
  "components/items/wait-panel.tsx": {
    keeps: "nothing",
    why: "an answer to a Bot's question, sent to the question",
  },
  "components/items/item-page.tsx": {
    keeps: "nothing",
    why: "a reply to an item in the inbox, which starts its work",
  },
  "components/onboarding/first-task-step.tsx": {
    keeps: "nothing",
    why: "the first task set up at sign-up, before any conversation",
  },
};

function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return sources(path);
    return /\.tsx?$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name)
      ? [path]
      : [];
  });
}

const files = sources(SRC).map((path) => ({
  name: relative(SRC, path),
  text: readFileSync(path, "utf8"),
}));
const textOf = (name: string) =>
  files.find((file) => file.name === name)?.text ?? "";

describe("every box a message is typed in keeps it in the one store", () => {
  test("every screen that draws a message box is named, with how it keeps what it sends", () => {
    // Drawn as an element (`<Composer` and its props), never a type argument (`<ConversationView>(`).
    const drawn = files
      .filter(
        (file) =>
          file.name.endsWith(".tsx") &&
          /<(Composer|ConversationView)\s/.test(file.text),
      )
      .map((file) => file.name)
      .sort();
    expect(drawn).toEqual(Object.keys(SURFACES).sort());
  });

  for (const [name, surface] of Object.entries(SURFACES))
    test(`${name} keeps ${surface.keeps}`, () => {
      const text = textOf(name);
      const needs =
        surface.keeps === "each message"
          ? [...EACH_MESSAGE, ...(surface.also ?? [])]
          : surface.keeps === "nothing"
            ? []
            : surface.by;
      expect(needs.filter((call) => !text.includes(call))).toEqual([]);
      if (surface.keeps === "the box of")
        for (const screen of surface.drawnBy) {
          expect(SURFACES[screen]).toBeDefined();
          expect(textOf(screen)).toContain("<ConversationView");
        }
      if (surface.keeps === "nothing") expect(surface.why).not.toBe("");
    });

  test("the store's names for kept messages are used by the store alone", () => {
    const store = "components/channels/composer/kept-first-message.ts";
    const naming = files
      .filter((file) => /["'`]unsent(-back)?[:"'`]/.test(file.text))
      .map((file) => file.name);
    expect(naming).toEqual([store]);
  });
});
