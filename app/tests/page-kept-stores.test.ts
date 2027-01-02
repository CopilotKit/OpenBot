import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

// It runs git to list the sources, then reads each one (scripts/test-timeouts.ts).
setDefaultTimeout(15_000);

/**
 * EVERY STORE THE PAGE KEEPS IN MEMORY IS LISTED: A PERSON'S OWN IS KEPT AS THEIRS.
 *
 * FOUND (1 Jan 2027): what a person queued in a conversation was kept in memory by the conversation
 * alone. A conversation can be shared, and a tab can be signed out of and into by someone else
 * without a reload, so the next person to open that conversation in the tab was shown the words the
 * last one had queued there, and they went with their next turn, as theirs. Browser storage was kept
 * under the person and the organization already (`personalKey`); memory was kept that way one store
 * at a time, and most stores were not: the queue, a message not yet confirmed, a send waiting for
 * its box, a refused message, a first message, a start's placeholder, a first run's answer.
 *
 * So a store of a person's own words, files or sends keeps them in `personalMemory`
 * (src/lib/personal-memory.ts), which keeps nothing while nobody is known. Every other store, one
 * that registers a forgetter with `keptByThePage` itself, is listed below with why what it holds is
 * nobody's own, or is already kept under the person. A new one fails here until it is one or the
 * other.
 */
const ROOT = join(import.meta.dir, "..", "..");

const NOT_A_PERSONS_OWN: Record<string, string> = {
  "app/src/components/channels/composer/kept-first-message.ts":
    "its messages are in personalMemory (keptHere); the rest are marks and locks with no words (sendingHere, firstHeldHere), and put-backs by the person's stored draft key (savedDraftKey)",
  "app/src/components/channels/composer/outgoing.ts":
    "whether a box is sending and how many files are uploading: no words",
  "app/src/components/channels/composer/queue-store.ts":
    "its queues, and what the Bot read of them, are in personalMemory; this forgets their tab copies and tells the screens drawing them",
  "app/src/components/channels/composer/saved-draft.ts":
    "held files by the person's stored draft key (savedDraftKey), already theirs",
  "app/src/components/channels/composer/send-on-open.ts":
    "its waiting sends are in personalMemory; the boxes listening for Try again are screens, not words",
  "app/src/components/channels/composer/unconfirmed.ts":
    "its messages are in personalMemory; this tells the screens drawing them",
  "app/src/components/channels/tool-line.tsx":
    "which steps are folded open: a screen's state, no words",
  "app/src/lib/auth/person-change.ts":
    "whose the page is (pagePerson, lib/page-person.ts): an id, no words; a different person forgets the page",
  "app/src/lib/bug-reports/recent-failures.ts":
    "failed requests' methods, paths and statuses, never a query or a body",
  "app/src/lib/channels/held-busy.ts":
    "which conversations this tab holds busy: ids, no words",
  "app/src/lib/channels/pending-start.ts":
    "its starts are in personalMemory; the failed start is kept with its owner's key (personalKey)",
  "app/src/lib/copilot/first-run.ts":
    "its answers are in personalMemory; this forgets the differences found, for tests",
  "app/src/lib/copilot/kept-agents.ts":
    "kept for one person (keptFor) and never handed to another; a sign-out forgets them",
  "app/src/lib/copilot/live-window.ts":
    "a conversation's tool results as the server gives them to any member of it",
  "app/src/lib/copilot/run-parts.ts":
    "hashes of the parts the server holds and the history they belong to: no words",
  "app/src/lib/notifications/reply-notice.ts":
    "replies the signed-in person's own stream announced, waiting on a timer; a sign-out forgets them",
  "app/src/lib/requests/which-job.ts":
    "which requests were cancelled: ids, no words",
  "app/src/lib/swap-press.ts":
    "when a control in each place (the send spot, the Computer panel's spot) was last pressed: a place's name and a time, no words; a reload or a sign-out forgets it",
};

function sources(): string[] {
  const listed = Bun.spawnSync(["git", "ls-files", "app/src"], { cwd: ROOT });
  return listed.stdout
    .toString()
    .split("\n")
    .filter(
      (file) =>
        /\.(ts|tsx)$/.test(file) &&
        !/\.test\.tsx?$/.test(file) &&
        !file.startsWith("app/src/lib/api/generated/") &&
        file !== "app/src/lib/page-memory.ts" &&
        file !== "app/src/lib/personal-memory.ts",
    );
}

describe("what the page keeps in memory", () => {
  test("every store kept by the page alone is listed with why it holds nothing of a person's own", () => {
    const found = sources()
      .filter((file) =>
        /\bkeptByThePage\(/.test(readFileSync(join(ROOT, file), "utf8")),
      )
      .sort();
    expect(found).toEqual(Object.keys(NOT_A_PERSONS_OWN).sort());
  });
});
