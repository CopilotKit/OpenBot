/**
 * What the phone app draws for a turn nobody typed (David, 2026-12-08), as the web app does: the app's own line for
 * what started it, never a bubble in the person's name. The e2e run showed a task a Bot handed off opening with one.
 * The screen needs a phone, so where it is wired, its source is read.
 */
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { originLine, sentFrom } from "../src/turn-origin-line";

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
  expect(originLine({ kind: "passed-on", taskId: "t1" })).toBeNull();
  expect(originLine({ kind: "carried-on", why: "something-new" })).toBeNull();
  expect(originLine({ kind: "carried-on", why: "app-ready" })).toBeNull();
  expect(originLine(undefined)).toBeNull();
});

/*
 * Found in testing: on the web app a task's conversation opens with "Sent from" the Bot that sent it, leading back to
 * the conversation that asked for it, and on the phone the same task opened with "Handed off from your conversation",
 * which names no Bot and leads nowhere. The phone says it as the web app does.
 */
test("a task's opening says which Bot sent it and leads back to the conversation that asked, as on the web app", () => {
  const line = originLine({
    kind: "task",
    title: "Watch the inbox for the venue",
    taskId: "task_1",
  });
  expect(line).toEqual({
    kind: "chip",
    icon: "task",
    label: "Handed off from your conversation",
    text: "Watch the inbox for the venue",
    taskId: "task_1",
  });
  const bots = [
    { id: "bot_other", name: "Researcher" },
    { id: "bot_main", name: "General Assistant" },
  ];
  // As the server answers getTask for it.
  const task = {
    botId: "bot_main",
    originConversationId: "channel_main",
    agent: null,
  };
  expect(sentFrom(task, bots)).toEqual({
    label: "Sent from General Assistant",
    conversationId: "channel_main",
  });
  /*
   * Run by one of its agents, as staging's helper was (candidate 290, "sent by General Assistant to
   * OpenBot"): the Bot sent the work to itself, so the line names only that Bot, never the agent as
   * if another Bot had been sent it.
   */
  const handed = { ...task, agent: { id: "agent_1", name: "OpenBot" } };
  expect(sentFrom(handed, bots)).toEqual({
    label: "Sent from General Assistant",
    conversationId: "channel_main",
  });
  // Before the task is read, the Bot reads as theirs, and there is nowhere to go yet.
  expect(sentFrom(undefined, bots)).toEqual({
    label: "Sent from your Bot",
    conversationId: null,
  });

  // The conversation draws that line over the chip whenever the origin names its task.
  const source = readFileSync(
    join(__dirname, "../app/conversation.tsx"),
    "utf8",
  );
  expect(source).toContain("<TaskSentFrom taskId={origin.taskId} />");
  expect(source).toContain("sentFrom(task, bots)");
  expect(source).toContain('pathname: "/conversation"');
});

/*
 * NOTHING IN A PERSON'S NAME THEY DIDN'T TYPE (David, 2026-12-08). What a Bot passes on to its task, and a task
 * carrying on once the person has given its app or been to its browser, used to sit in the task's conversation as the
 * person's own message. Each is the app's own line now.
 */
test("what a Bot passed on to its task, and a task carrying on once the person acted, read as the app's own line", () => {
  expect(
    originLine({
      kind: "passed-on",
      message: "Also say the date.",
      taskId: "task_1",
    }),
  ).toEqual({
    kind: "chip",
    icon: "task",
    label: "Passed on from your conversation",
    text: "Also say the date.",
    taskId: "task_1",
  });
  expect(
    originLine({ kind: "carried-on", why: "app-ready", app: "Slack" }),
  ).toEqual({
    kind: "event",
    icon: "plug",
    text: "Slack is ready for this Bot. The task carries on from the step that needed it.",
  });
  expect(originLine({ kind: "carried-on", why: "handed-back" })).toEqual({
    kind: "event",
    icon: "browser",
    text: "You handed the Bot's browser back. The task carries on from the page as it is now.",
  });
  expect(originLine({ kind: "carried-on", why: "declined" })).toEqual({
    kind: "event",
    icon: "browser",
    text: "You chose not to take over the Bot's browser. The task carries on without it.",
  });
  expect(originLine({ kind: "carried-on", why: "typed-secret" })).toEqual({
    kind: "event",
    icon: "browser",
    text: "You typed what it asked for into the page. The task carries on from the page as it is now.",
  });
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
