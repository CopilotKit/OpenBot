import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import {
  linesOf,
  type Offence,
  offenceList,
} from "../../tests/support/offences";

// It reads a directory tree, which grows with the repository (scripts/test-timeouts.ts).
setDefaultTimeout(15_000);

/*
 * Guard: a browser test waits for the page to be still, never for a fixed time.
 *
 * The browser tests draw a screen, add the app's stylesheet after it has drawn, and measure or
 * photograph it. The styles start transitions as they land (a dialog sliding into place, a fade),
 * and a row that measures itself lays out again. A fixed `page.waitForTimeout(400)` guessed how long
 * that takes; under a full CI run, eight files at once in Chromium and WebKit, it sometimes guessed
 * short and the test failed on a screen caught mid-move. About thirty files carried their own copy
 * of that guess. They now call `still(page)` from ./page-still, which waits until nothing that ends
 * is moving and nothing in the page changes.
 *
 * Some waits are fixed on purpose: to prove something does NOT happen within a time (no second tab
 * opens, a read is not asked again), to let a timer the test is about run, or to poll something the
 * page cannot be asked about. Those files are listed below, each with the most waits it may hold
 * and why. Any other file that calls `waitForTimeout` fails here.
 */

const TESTS = import.meta.dir;

/** File, under app/tests: the most fixed waits it may hold, and why they are fixed. */
const ALLOWED: Record<string, { most: number; why: string }> = {
  "redesign-new-bot-browser.test.tsx": {
    most: 1,
    why: "holds a new Bot's first chat five seconds, past the browser's four-second limit on a view transition, where it used to turn grey",
  },
  "licence-browser.test.tsx": {
    most: 1,
    why: "proves nothing of the app is drawn while the answer about a payment is still on its way",
  },
  "run-state-follows-server-browser.test.tsx": {
    most: 1,
    why: "proves a run going quietly on a socket that answers is never said as reconnecting through three of the client's quiet periods",
  },
  "sign-in-steps-layout.test.tsx": {
    most: 1,
    why: "proves the approval step stops looking at the Bot's page once the sign-in has moved on",
  },
  "admin-history-sync-layout.test.tsx": {
    most: 1,
    why: "proves the key and workspace filled the way a browser's autofill fills them send nothing until Connect is pressed",
  },
  "approval-answer-carries-on-browser.test.tsx": {
    most: 1,
    why: "lets the conversation stay unchanged for longer than the follow rule's quiet second, as a card waiting on a person does",
  },
  "artifact-events-socket.test.ts": {
    most: 1,
    why: "lets the socket's retry clock run, to prove an address that isn't there is not asked again",
  },
  "back-navigation.test.tsx": {
    most: 1,
    why: "proves Back on the window's first page stays in OpenBot and does not go to the page before it",
  },
  "type-to-focus.test.tsx": {
    most: 1,
    why: "proves a key that isn't typing (Enter, Escape, Space, ⌘A, a key in a dialog or menu, a key an input method composes) does not go to the message box, and Shift+N does not start a new conversation",
  },
  "bots-panel-start-conversation.test.tsx": {
    most: 1,
    why: "paces the panel's recording (OPENBOT_APP_VIDEOS) as a person presses, so its moves can be watched",
  },
  "carry-on-carried-turn-browser.test.tsx": {
    most: 1,
    why: "proves a queued Continue goes once when the turn ends, and no second run follows",
  },
  "chunk-recovery.test.tsx": {
    most: 1,
    why: "proves a page that failed to load stays put and is not loaded again",
  },
  "composer-keeps-draft-browser.test.tsx": {
    most: 1,
    why: "gives the browser's storage its write before the page reloads",
  },
  "composer-long-paste-browser.test.tsx": {
    most: 1,
    why: "gives the browser's storage its write of Home's held paste before the page reloads",
  },
  "composer-touch-return.test.tsx": {
    most: 1,
    why: "proves Return did not send, after a send it started would have arrived",
  },
  "computer-panel-phone-layout.test.tsx": {
    most: 2,
    why: "proves the Computer does not open itself, and stays open, over a stretch of time",
  },
  "connect-your-ai.test.tsx": {
    most: 8,
    why: "polls the fake provider for the tab the app opened, and proves a left sign-in is not read again; samples onboarding's steps and words as they fade, frame by frame; proves the Business card's light moves over time, and that the first task's pieces stay put once they arrive",
  },
  "consent-handoff.test.tsx": {
    most: 14,
    why: "the hand-off's countdown is what is tested: nothing opens before it ends, and a tab after",
  },
  "conversation-access-ended.test.tsx": {
    most: 1,
    why: "lets three seconds of the access read's clock go by",
  },
  "desktop-window-sign-in.test.tsx": {
    most: 3,
    why: "polls the fake OpenBot for the installation report the page sends without waiting, then proves no second one follows; and proves the window holds, not moving on, while Desktop has not answered window_signed_in",
  },
  "first-message-thinking.test.tsx": {
    most: 2,
    why: "photographs what a first message shows a set time after Send, and after a run starts with nothing said yet",
  },
  "generated-image-browser.test.tsx": {
    most: 1,
    why: "photographs a picture card's paint-in at set times as it goes from outline to drawn",
  },
  "home-send-reload-browser.test.tsx": {
    most: 1,
    why: "reloads at a set moment after Send, as the staging run does: the moment is what is tested",
  },
  "moved-apps-reconnect.test.tsx": {
    most: 12,
    why: "proves nothing is said or asked after a move, and nothing added or started by a link to reconnect one or to an app's own page; its one settle wait, after styling, is still to move to still()",
  },
  "moved-elsewhere.test.tsx": {
    most: 11,
    why: "proves the moved Bots bar does not come back after a reload, a switch, a dismiss or a finished move, and that pressing Move again starts no second move",
  },
  "organization-unavailable-admin-pages.test.tsx": {
    most: 1,
    why: "lets every read a page makes be answered before it is judged",
  },
  "organization-unavailable-chat.test.tsx": {
    most: 7,
    why: "holds the organization out of reach for the time a send takes, and lets a stopped turn's notice land",
  },
  "conversation-kept-device-browser.test.tsx": {
    most: 3,
    why: "proves a conversation's copy is NOT written a second time after a turn, NOT written over an idle stretch, and an older conversation NOT drawn from a copy while its read is held",
  },
  "kept-reads-writes-browser.test.tsx": {
    most: 3,
    why: "proves the kept lists are NOT written to storage over a whole idle minute while other reads poll, and are written only once after one changes, past the persister's one-second wait each time",
  },
  "people-lists.test.tsx": {
    most: 2,
    why: "lets a typeahead's search, which waits for typing to stop, be asked and answered",
  },
  "picker-at-once-browser.test.tsx": {
    most: 2,
    why: "proves the model picker is NOT drawn from another person's kept list, or after Sign out, while the catalogue is held",
  },
  "queued-send-busy-browser.test.tsx": {
    most: 4,
    why: "lets a held conversation refuse a queued message, then proves it goes once, and that one removed never goes",
  },
  "queued-send-locked-browser.test.tsx": {
    most: 3,
    why: "polls the fake server for the Stop, lets the held lock refuse a send, then proves the message goes once",
  },
  "roster-working.test.tsx": {
    most: 3,
    why: "polls the fake server for a read, and proves a row's Working is not settled back",
  },
  "section-strip-routines.test.tsx": {
    most: 1,
    why: "polls what the strip shows until it is what is wanted, for a few seconds at most",
  },
  "send-paints-at-once-browser.test.tsx": {
    most: 1,
    why: "photographs what each send shows a set time after Send, while every answer is still held",
  },
  "sidebar-current-row.test.tsx": {
    most: 1,
    why: "lets the browser work out what is under a pointer that has not moved, which it does on a timer",
  },
  "sign-in-take-over-layout.test.tsx": {
    most: 1,
    why: "lets the sign-in form's own poll of the request run, to prove the refusal is never drawn a second time",
  },
  "stay-signed-in-browser.test.tsx": {
    most: 1,
    why: "holds a while offline, checking each moment, to prove the person is never signed out",
  },
  "too-many-follow-ups.test.tsx": {
    most: 3,
    why: "photographs a conversation while its history read is still refused, and polls for a notice that must not appear",
  },
};

/** Every .ts and .tsx file under app/tests, as a path from there. */
function files(dir = TESTS): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return files(path);
    return /\.tsx?$/.test(entry.name) ? [relative(TESTS, path)] : [];
  });
}

/** The lines of each file's fixed waits, for the files that hold any. */
function fixedWaits(): Record<string, number[]> {
  const self = relative(TESTS, import.meta.path);
  return Object.fromEntries(
    files()
      .filter((file) => file !== self)
      .map((file): [string, number[]] => [
        file,
        linesOf(readFileSync(join(TESTS, file), "utf8"), /\.waitForTimeout\(/g),
      ])
      .filter(([, lines]) => lines.length > 0),
  );
}

/** Every file holding more fixed waits than it is allowed, with the line of each. */
function overAllowed(waits: Record<string, number[]>): Offence[] {
  return Object.entries(waits)
    .filter(([file, lines]) => lines.length > (ALLOWED[file]?.most ?? 0))
    .map(([file, lines]) => ({
      file,
      rule: `${lines.length} fixed wait${lines.length === 1 ? "" : "s"} (line${lines.length === 1 ? "" : "s"} ${lines.join(", ")}), ${ALLOWED[file]?.most ?? 0} allowed: wait with \`await still(page)\` from ./page-still, or list a wait that proves something does not happen in ALLOWED with why`,
    }));
}

describe("browser tests wait for the page, not the clock", () => {
  test("no file waits a fixed time unless it is listed with why", () => {
    expect(
      offenceList(overAllowed(fixedWaits())),
      "A fixed wait for the page to settle flakes under load. Wait with `await still(page)` from ./page-still. A wait that proves something does not happen goes in ALLOWED with why.",
    ).toEqual([]);
  });

  test("it names every file over its allowance, with each wait's line, sorted", () => {
    expect(
      offenceList(
        overAllowed({
          "z-panel.test.tsx": [12, 40],
          "a-card.test.tsx": [7],
          // Listed for one: within its allowance.
          "licence-browser.test.tsx": [3],
        }),
      ).map((offence) => offence.split(", 0 allowed")[0]),
    ).toEqual([
      "a-card.test.tsx: 1 fixed wait (line 7)",
      "z-panel.test.tsx: 2 fixed waits (lines 12, 40)",
    ]);
  });

  test("every listed file is still there", () => {
    const present = new Set(files());
    expect(Object.keys(ALLOWED).filter((file) => !present.has(file))).toEqual(
      [],
    );
  });
});
