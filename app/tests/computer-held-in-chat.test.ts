import { describe, expect, test } from "bun:test";
import type { HandoffRequest } from "@openbot/shared/computer-control";
import {
  jobComputerWait,
  pointsAtPanel,
  WAITS_FOR_HAND_BACK,
} from "@/lib/computers/browser-wait";

/**
 * A Bot's step that finds the computer held for the person waits until they hand it back, and the chat says so with
 * Hand back: in the job's own conversation, and where the main chat shows the job.
 *
 * FOUND ON STAGING (1 Jan 2027): the person pressed Take control, with the Computer panel open, and asked for `ls ~`.
 * The job's step waited, and the chat read only "You have control", a line pointing at the panel: nothing said the Bot
 * was waiting, or that Hand back lets it go on. The main chat said only "Needs you". Held here on the computer's own
 * request shapes, as the computer answers `GET /control`.
 */

const TAKEN_BY_PERSON: HandoffRequest = {
  id: "handoff-manual-1",
  reason: "Taking control of the computer.",
  source: "manual",
  status: "taken",
  createdAt: "2027-01-01T09:00:00.000Z",
  updatedAt: "2027-01-01T09:00:00.000Z",
};

const ASKED_BY_BOT: HandoffRequest = {
  id: "handoff-call-7",
  toolCallId: "call-7",
  reason: "Please sign in to the members' area.",
  source: "model",
  status: "waiting",
  createdAt: "2027-01-01T09:00:00.000Z",
  updatedAt: "2027-01-01T09:00:00.000Z",
};

describe("the chat while the person holds the Bot's computer", () => {
  test("with the panel open, a held computer still draws the card with Hand back, and only a waiting request points at the panel", () => {
    expect(pointsAtPanel(true, true)).toBe(false);
    expect(pointsAtPanel(true, false)).toBe(true);
    expect(pointsAtPanel(false, true)).toBe(false);
    expect(pointsAtPanel(false, false)).toBe(false);
  });

  test("where the main chat shows a job, the open request's card: the app's words for a person's own take, the Bot's for its ask, nothing once it ended", () => {
    expect(jobComputerWait(TAKEN_BY_PERSON)).toEqual({
      reason: WAITS_FOR_HAND_BACK,
      toolCallId: undefined,
    });
    expect(jobComputerWait(ASKED_BY_BOT)).toEqual({
      reason: "Please sign in to the members' area.",
      toolCallId: "call-7",
    });
    expect(
      jobComputerWait({ ...TAKEN_BY_PERSON, status: "completed" }),
    ).toBeNull();
    expect(
      jobComputerWait({ ...ASKED_BY_BOT, status: "cancelled" }),
    ).toBeNull();
    expect(jobComputerWait(undefined)).toBeNull();
  });
});
