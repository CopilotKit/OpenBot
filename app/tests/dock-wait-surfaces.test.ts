import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { WAIT_SURFACES } from "@/lib/requests/wait-surfaces";

/**
 * EVERY WAIT A CONVERSATION DRAWS REACHES THE DECISION DOCK, AND NONE DROPS SILENTLY AGAIN.
 *
 * FOUND IN THE NEW DESIGN. Two waits the old design drew above the message box never reached the
 * dock that replaced it: what a Bot stopped its own run to ask (`BotApprovalNotice`, an AG-UI
 * interrupt, answered as the next run's `resume`) and what a Bot asked in a run with no conversation
 * of its own (`FiledApprovals`, a Chief of Staff's look). Both cards went on drawing in the old style
 * beside the dock; the dock listed the first with no answer it could send and never listed the
 * second. Nothing said that every wait the conversation draws has a way into the dock.
 *
 * So the chat shells are read here, as the person's screen is built from them: every component they
 * mount that draws a wait is named in `WAIT_SURFACES` (lib/requests/wait-surfaces.ts) with how the
 * dock carries it, and stands down under the dock, so one wait is never drawn twice, in two designs.
 * A new wait card mounted without either fails here, before it merges.
 *
 * HOW OTHERS DO IT. Enumerate from the source of truth and fail on anything the registry doesn't
 * name, with a checked-in list of exceptions that each say why (this repository's
 * screen-guide-routes.test.ts holds every route to the screen guide the same way).
 */

const CHANNELS = join(import.meta.dir, "../src/components/channels");
const SHELLS = ["channel-chat.tsx", "group-chat.tsx"] as const;

/**
 * What the shells mount from the approvals components, or name like a wait, that is not a wait of
 * its own, with why. Only shrinks or holds: a new entry says why it is not a wait the dock carries.
 */
const NOT_WAITS: Record<string, string> = {
  ConversationAllowances:
    "what the person already allowed in this conversation, with Turn off: no wait on them",
  ConversationApprovals:
    "the same approval cards the dock lists (source approval), drawn again in a sheet (the Computer, a Bot's profile) that covers the dock on a narrow window",
  SkipApprovalsLine:
    "the line saying approvals are skipped here, with Turn off: no wait on them",
  PendingCardsElsewhere:
    "a context provider saying where a waiting approval's card is drawn: draws nothing",
  BotKeyRefusedNotice:
    "the way to the Bot's key under a turn its agent refused: a way on for whoever manages the Bot, no Bot waiting",
  BotPausedNotice:
    "the Bot is paused, with Resume: the person's own switch, no Bot waiting on them",
  LostBotNotice:
    "the conversation's Bot can no longer be used here: said in place of the box, nothing to answer",
  StoppedConnectionNotice:
    "a turn that stopped on the way to the model, with its ways on (Check again, Try again): no Bot waiting",
  TurnEndedNotice:
    "a send that failed, with its ways on (Try again): no Bot waiting",
  HandoffResumeNotice:
    "the Bot's Computer handed to the person (a sign-in only they can do), carried on from the Computer's own control once they hand it back: no request the server lists, so it stays drawn under the dock, the one place it is answered",
};

/**
 * How each wait stands down under the dock, as its shell mounts it: its mount only while the dock is
 * off, or the dock handed to it (`docked`).
 */
const STANDS_DOWN: Record<keyof typeof WAIT_SURFACES, RegExp> = {
  // Directly, or through the one-surface rule (`answerSurface`, drawn-once.ts) with the dock in charge.
  QuestionNotice:
    /question && channel\.active && !requestDock\.on \? \(\s*<QuestionNotice|const ownRequestsInDock =\s*answerSurface\(\{[^}]*dockInCharge: requestDock\.on[^}]*\}\) === "dock";[\s\S]*?question && channel\.active && !ownRequestsInDock \? \(\s*<QuestionNotice|const question = dockOn \? undefined/,
  BotApprovalNotice: /<BotApprovalNotice[^>]*\sdocked=\{requestDock\.on\}/,
  FiledApprovals: /channel\.active && !requestDock\.on \? \(\s*<FiledApprovals/,
  SharedWaits: /shared && !dockOn \? \(\s*<div[^>]*>\s*<SharedWaits/,
};

/** Every component a shell mounts that draws, or may draw, a wait: from the approvals components, or named like one. */
function waitLikeMounts(source: string): string[] {
  const fromApprovals = new Set<string>();
  for (const match of source.matchAll(
    /import\s*\{([^}]*)\}\s*from\s*"@\/components\/approvals\/[^"]+"/g,
  ))
    for (const part of (match[1] ?? "").split(",")) {
      const name = part.trim().replace(/^type\s+/, "");
      if (/^[A-Z][a-z]/.test(name)) fromApprovals.add(name);
    }
  const mounted = new Set<string>();
  for (const match of source.matchAll(/<([A-Z][A-Za-z]+)[\s.>/]/g)) {
    const name = match[1] ?? "";
    if (
      fromApprovals.has(name) ||
      /(Notice|Waits?|Approvals?|Question|Interrupts?)$/.test(name)
    )
      mounted.add(name);
  }
  return [...mounted].toSorted();
}

describe("the waits a conversation draws, and the decision dock", () => {
  test("names the two waits the new design lost, with the way the dock carries each", () => {
    expect(WAIT_SURFACES.BotApprovalNotice).toEqual({
      sources: ["interrupt"],
      carried: "offers its card",
    });
    expect(WAIT_SURFACES.FiledApprovals).toEqual({
      sources: ["approval"],
      carried: "listed",
    });
  });

  for (const shell of SHELLS) {
    const source = readFileSync(join(CHANNELS, shell), "utf8");

    test(`${shell}: every wait it mounts is one the dock carries, or says why it is no wait`, () => {
      const unnamed = waitLikeMounts(source).filter(
        (name) => !(name in WAIT_SURFACES) && !(name in NOT_WAITS),
      );
      expect(unnamed).toEqual([]);
    });

    test(`${shell}: every wait it mounts stands down under the dock`, () => {
      const drawnTwice = waitLikeMounts(source)
        .filter(
          (name): name is keyof typeof WAIT_SURFACES => name in WAIT_SURFACES,
        )
        .filter((name) => !STANDS_DOWN[name].test(source));
      expect(drawnTwice).toEqual([]);
    });
  }

  test("a card that offers the dock its answers offers every wait it draws", () => {
    // The dock finds a card by the call it is about, or the wait's own id (`liveCardKey`).
    const notice = readFileSync(
      join(
        import.meta.dir,
        "../src/components/approvals/bot-approval-notice.tsx",
      ),
      "utf8",
    );
    for (const [name, surface] of Object.entries(WAIT_SURFACES))
      if (surface.carried === "offers its card")
        expect({ name, offers: /offerCard\(/.test(notice) }).toEqual({
          name,
          offers: true,
        });
    // Every wait, not only an approval still open: one past its time is let go of in the dock too.
    expect(notice).toMatch(/\(deciding \? open : pending\)\.map/);
  });
});
