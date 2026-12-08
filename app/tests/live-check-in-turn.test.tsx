import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import type { Message } from "@ag-ui/core";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import {
  frameLiveCheckIn,
  LIVE_CHECK_IN_FRAME,
} from "@openbot/shared/live-check-in";
import { PLAN_SAVED, UPDATE_PLAN_TOOL } from "@openbot/shared/plan";
import { cleanup, render } from "@testing-library/react";
import type { VisibleChatItem } from "@/components/channels/chat-messages";
import { ChatTranscript } from "@/components/channels/chat-transcript";
import { latestPlanPerTurn } from "@/components/channels/plan-turns";
import {
  isPersonSentMessage,
  turnsOf,
} from "@/components/channels/transcript-turns";
import { withRefusedTurns } from "@/lib/channels/refused-turns";
import { settleReactWork } from "./settle-react-work";

/*
 * A check-in the person is watching (a Chief of Staff's first look, live in its conversation) opens
 * with a frame the server writes as the turn's message. Nobody typed it, so the transcript draws a
 * small line saying what is happening, never the frame or the instruction under it as the person's
 * bubble, and every place that tells the person's own messages apart treats it as a routine firing.
 */

beforeAll(() => GlobalRegistrator.register({ url: "http://localhost/" }));
afterEach(() => cleanup());
afterAll(async () => {
  await settleReactWork();
  GlobalRegistrator.unregister();
});

const INSTRUCTION =
  "Ask every Bot you cover what it found since yesterday, and raise what needs the person.";
const FRAMED = frameLiveCheckIn(INSTRUCTION);

test("the transcript draws a live check-in as a small line, never the frame or its instruction", async () => {
  const messages: Message[] = [
    { id: "live-1", role: "user", content: FRAMED },
    { id: "reply-1", role: "assistant", content: "Here are 2 things." },
  ];
  const view = render(<ChatTranscript messages={messages} />);
  await settleReactWork();
  expect(
    view.getByText("Looking across your apps and Bots for what needs you."),
  ).toBeTruthy();
  const text = view.container.textContent ?? "";
  expect(text).not.toContain(INSTRUCTION);
  expect(text).not.toContain(LIVE_CHECK_IN_FRAME[0]);
  // Drawn on the Bot's side, as a routine's firing is, not as the person's bubble.
  const line = view.container.querySelector('[data-slot="live-check-in"]');
  expect(line).toBeTruthy();
});

test("a message that only quotes the frame is the person's own", () => {
  expect(isPersonSentMessage("user", LIVE_CHECK_IN_FRAME[0])).toBe(true);
  expect(isPersonSentMessage("user", FRAMED)).toBe(false);
});

test("a live check-in starts no turn on the rail, but its plan is its own", () => {
  const items = [
    { kind: "text" as const, id: "p1", role: "user" as const, text: "Hello" },
    {
      kind: "text" as const,
      id: "a1",
      role: "assistant" as const,
      text: "Hi.",
    },
    { kind: "text" as const, id: "live", role: "user" as const, text: FRAMED },
  ];
  expect(turnsOf(items).map((turn) => turn.id)).toEqual(["p1"]);
  const plan = (id: string): VisibleChatItem => ({
    kind: "tool",
    id,
    toolCall: {
      id: `call-${id}`,
      type: "function",
      function: {
        name: UPDATE_PLAN_TOOL,
        arguments: JSON.stringify({
          steps: [{ step: "Look across the Bots", status: "in_progress" }],
        }),
      },
    },
    result: PLAN_SAVED,
  });
  const drawn = latestPlanPerTurn([
    items[0] as VisibleChatItem,
    plan("plan-a"),
    items[2] as VisibleChatItem,
    plan("plan-b"),
  ]);
  // Two jobs, two checklists: the live check-in's plan is not folded into the earlier one.
  expect(drawn.map((item) => item.id)).toEqual([
    "p1",
    "plan-a",
    "live",
    "plan-b",
  ]);
});

test("a refused live check-in is put back framed, so it is drawn as one after a reload", () => {
  const { messages, refusals } = withRefusedTurns(
    [],
    [
      {
        id: "refused-1",
        afterMessageId: null,
        initiator: "check_in",
        message: { id: "live-1", text: FRAMED },
        detail: "Your admin turned off proactivity for you.",
        createdAt: "2026-12-07T09:00:00Z",
      } as never,
    ],
  );
  expect(messages[0]?.content).toBe(FRAMED);
  expect(refusals.get("live-1")).toBe(
    "Your admin turned off proactivity for you.",
  );
});
