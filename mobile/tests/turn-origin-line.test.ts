/**
 * What the phone app draws for a turn nobody typed (David, 2026-12-08), as the web app does: the app's own line for
 * what started it, never a bubble in the person's name. The e2e run showed a task a Bot handed off opening with one.
 * The screen needs a phone, so where it is wired, its source is read.
 */
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { originLine } from "../src/turn-origin-line";

test("each kind of turn nobody typed reads as the web app's line", () => {
  expect(
    originLine({ kind: "item", itemId: "i1", title: "Reply to Sam" }),
  ).toEqual({
    kind: "chip",
    icon: "radar",
    label: "You asked it to work on",
    text: "Reply to Sam",
  });
  expect(
    originLine({ kind: "task", title: "Watch the inbox for the venue" }),
  ).toEqual({
    kind: "chip",
    icon: "task",
    label: "Handed off from your conversation",
    text: "Watch the inbox for the venue",
  });
  expect(
    originLine({
      kind: "handoff",
      from: "Chief of Staff",
      task: "Find Friday's opening times",
    }),
  ).toEqual({
    kind: "chip",
    icon: "handoff",
    label: "Chief of Staff asked for this on your behalf",
    text: "Find Friday's opening times",
  });
  expect(
    originLine({ kind: "follow-up", reason: "Check whether Dana replied." }),
  ).toEqual({
    kind: "event",
    icon: "clock",
    text: "Follow-up ran. Check whether Dana replied.",
  });
  expect(
    originLine({
      kind: "goal",
      goalId: "g1",
      instruction: "Keep Fridays clear.",
      trigger: "gmail/message_received",
    }),
  ).toEqual({
    kind: "event",
    icon: "clock",
    text: "Worked on a goal. Trigger: gmail · message_received. Keep Fridays clear.",
  });
  expect(
    originLine({ kind: "routine", instruction: "Sum up my mail." }),
  ).toEqual({
    kind: "event",
    icon: "clock",
    text: "Routine ran. Sum up my mail.",
  });
});

test("a kind this app does not know, or one missing what it names, draws nothing", () => {
  expect(originLine({ kind: "something-new", title: "x" })).toBeNull();
  expect(originLine({ kind: "task" })).toBeNull();
  expect(originLine({ kind: "handoff", from: "Chief of Staff" })).toBeNull();
  expect(originLine(undefined)).toBeNull();
});

test("the conversation draws a message's origin through it, and never as the person's message", () => {
  const source = readFileSync(
    join(__dirname, "../app/conversation.tsx"),
    "utf8",
  );
  expect(source).toContain("originLine(message.origin)");
  // An origin it cannot draw is left out, before anything draws the message as the person's.
  const unknown = source.indexOf("if (message.origin) return null;");
  const person = source.indexOf('if (message.role === "person")');
  expect(unknown).toBeGreaterThan(0);
  expect(unknown).toBeLessThan(person);
});
