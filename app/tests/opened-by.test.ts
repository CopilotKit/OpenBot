import { expect, test } from "bun:test";
import type { TurnOrigin } from "@openbot/shared/turn-origin";
import { helperSender, openedBy } from "@/lib/tasks/opened-by";

/**
 * WHO SENT THE REQUEST THAT OPENS A SUBTHREAD, AND WHO DOES THE WORK (lib/tasks/opened-by.ts), on the
 * shapes the server keeps at the top of each kind of subthread. The Bot doing the work is always the
 * one the server's driver rule says drives it (openbot-backend server/src/channels/drivers.ts): a
 * task's conversation is its Bot's, and so is a routine's; the person's own subthread is theirs.
 *
 * Found on staging (candidate 290, 2 Jan 2027): a helper's thread read "sent by General Assistant to
 * OpenBot" under "General Assistant is driving". The task's agent (the engine its Bot picked, named
 * OpenBot) was named as if another Bot had been sent the work.
 */

// A helper, as getTask answered it on staging: General Assistant handed the work out of its main chat,
// and its built-in agent, named OpenBot, runs it.
const helper = {
  agentId: "bot_general",
  agent: { id: "bag_builtin", name: "OpenBot" },
  originChannelId: "main_general",
};
const helperOrigin: TurnOrigin = {
  kind: "task",
  title: "Check tonight's doors time",
  taskId: "task_doors",
};

test("a helper's brief is sent by the Bot that handed it out, which does the work, and its agent is neither", () => {
  expect(openedBy({ origin: helperOrigin, task: helper })).toEqual({
    sender: { kind: "bot", botId: "bot_general" },
    doer: { kind: "bot", botId: "bot_general" },
  });
  expect(helperSender(helper)).toBe("bot_general");
  // What the Bot passed on to it later is sent by the same Bot.
  expect(
    openedBy({
      origin: { kind: "passed-on", message: "Also the venue.", taskId: "t" },
      task: helper,
    }).sender,
  ).toEqual({ kind: "bot", botId: "bot_general" });
  // Before the task is read, nobody is named: never its agent.
  expect(helperSender(undefined)).toBeNull();
});

test("Work on it is the ask of the Bot that works on the finding, and a reply on the finding's page is the person's", () => {
  const origin: TurnOrigin = {
    kind: "item",
    itemId: "item_trial",
    title: "Fix the trial length in the launch analysis",
  };
  // Found by the checks across Bots, answered by Ledger: Ledger asks, Ledger works on it.
  const item = { botId: "coordinator", replyBotId: "ledger" };
  expect(openedBy({ origin, item })).toEqual({
    sender: { kind: "bot", botId: "ledger" },
    doer: { kind: "bot", botId: "ledger" },
  });
  // Found and answered by the same Bot.
  expect(openedBy({ origin, item: { botId: "ledger" } }).sender).toEqual({
    kind: "bot",
    botId: "ledger",
  });
  // Begun from the person's reply on the finding's page: their own message.
  expect(
    openedBy({ origin: { ...origin, reply: "Use 14 days." }, item }),
  ).toEqual({
    sender: { kind: "person" },
    doer: { kind: "bot", botId: "ledger" },
  });
});

test("a routine's conversation opens with the person's instruction, worked on by the routine's Bot", () => {
  expect(
    openedBy({
      origin: { kind: "routine", instruction: "Check enterprise trials." },
      bot: "growth",
    }),
  ).toEqual({
    sender: { kind: "person" },
    doer: { kind: "bot", botId: "growth" },
  });
});

test("the person's own subthread is theirs throughout: nothing in it is sent by a Bot", () => {
  expect(openedBy({ origin: null })).toEqual({
    sender: { kind: "person" },
    doer: { kind: "person" },
  });
});
