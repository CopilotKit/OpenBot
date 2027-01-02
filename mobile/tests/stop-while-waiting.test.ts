/**
 * THE PHONE'S MESSAGE BOX OFFERS STOP WHILE THE BOT WAITS FOR THE PERSON, as the web app's does.
 *
 * Found on 1.5: while a Bot's turn waited on the person (a question, an approval, a request at its browser), no run was
 * going, so the box's Stop, which names the runs going, was never offered, and the only way out was to answer. Now the
 * box offers Stop there too, and it sends `stopConversation`, which names no run (../src/stop-while-waiting.ts).
 *
 * The rule is driven with the run's own Stop as the screen reads it (`stopOffer`, ../src/live-run.ts), on the requests
 * the phone lists, and mobile/app/conversation.tsx is held to handing it to the box and sending `stopConversation`.
 */
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { stopOffer } from "../src/live-run";
import { offersWaitStop, waitsOnPersonHere } from "../src/stop-while-waiting";

const HERE = "c_main";
const question = { conversationId: HERE, state: "open" };
const elsewhere = { conversationId: "c_other", state: "open" };
const answered = { conversationId: HERE, state: "answered" };

/** What the box offers: the run's Stop, the Stop while it waits, or nothing. */
function boxOffers(input: {
  running: boolean;
  requests: { conversationId: string | null; state: string }[];
  approvals?: number;
  served?: boolean;
  group?: boolean;
  pressed?: boolean;
}): "run" | "waiting" | null {
  const runs = input.running ? [{ id: "run-1", ended: false }] : [];
  const offer = stopOffer(
    runs as Parameters<typeof stopOffer>[0],
    { runStop: true, group: input.group === true },
    new Set(),
  );
  if (offer) return "run";
  return offersWaitStop({
    served: input.served !== false,
    group: input.group === true,
    runStopOffered: false,
    waitsHere: waitsOnPersonHere(HERE, input.requests, input.approvals ?? 0),
    pressed: input.pressed === true,
  })
    ? "waiting"
    : null;
}

test("a turn waiting on the person here, with no run going, is offered Stop", () => {
  expect(boxOffers({ running: false, requests: [question] })).toBe("waiting");
  expect(boxOffers({ running: false, requests: [], approvals: 1 })).toBe(
    "waiting",
  );
});

test("a run going keeps its own Stop, which ends the wait with it", () => {
  expect(boxOffers({ running: true, requests: [question] })).toBe("run");
});

test("nothing waiting here, or only in another conversation, offers nothing", () => {
  expect(boxOffers({ running: false, requests: [] })).toBeNull();
  expect(
    boxOffers({ running: false, requests: [elsewhere, answered] }),
  ).toBeNull();
});

test("a server without stopConversation, a group, or a Stop already pressed offers nothing", () => {
  expect(
    boxOffers({ running: false, requests: [question], served: false }),
  ).toBeNull();
  expect(
    boxOffers({ running: false, requests: [question], group: true }),
  ).toBeNull();
  expect(
    boxOffers({ running: false, requests: [question], pressed: true }),
  ).toBeNull();
});

test("the conversation screen hands the box that Stop, and it sends stopConversation", () => {
  const screen = readFileSync(
    join(import.meta.dir, "..", "app", "conversation.tsx"),
    "utf8",
  );
  expect(screen).toMatch(/offersWaitStop\(\{/);
  expect(screen).toMatch(
    /await stopConversation\(ORGANIZATION_ID, channelId\)/,
  );
  expect(screen).toMatch(/:\s*waitStop\s*\?\s*\{\s*onStop: stopWaiting,/);
});
