import { expect, test } from "bun:test";
import { asksOf } from "@/components/bot-profile/attention";
import type { BotSpeaksFirst } from "@/lib/api/generated/model";
import { botSignal } from "@/components/redesign-shell/bot-rail/rail-model";
import type { BotAttention } from "@/lib/bot-lifecycle/queries";
import { markShown } from "@/lib/channels/unread";
import { speaksNow } from "@/lib/notifications/reply-notice";
import { attentionOf } from "./bots-api";

/*
 * A BOT'S MARK IS THE SERVER'S (`BotAttention.mark`), read the same by the rail, the phone's tabs and
 * the notices: a current request, else unread in a conversation the person directs, else quiet. The
 * app adds nothing of its own, except to drop an unread mark once every conversation behind it is
 * read or on screen, as the rows' bold goes.
 *
 * Red before: a Bot whose only request was put off for Later still showed "Needs your input", and its
 * count still added to Inbox's badge in the rail's own sum.
 */

const bot = (more: Partial<BotAttention>): BotAttention =>
  attentionOf("writer", "Writer", { notify: "all", ...more });

test("the rail shows the server's mark, whatever the older counts say", () => {
  // The older counts still name a question (a server from before the Later fix would); the mark says
  // it is put off, so the Bot is quiet.
  const putOff = bot({
    questions: 1,
    mark: "none",
    needsInput: 0,
    unreadIn: [],
  });
  expect(botSignal(putOff)).toBe("idle");
  expect(asksOf(putOff)).toBe(0);

  expect(
    botSignal(bot({ mark: "needs_input", needsInput: 2, unreadIn: [] })),
  ).toBe("input");
  expect(
    botSignal(
      bot({ unread: 3, mark: "unread", needsInput: 0, unreadIn: ["a"] }),
    ),
  ).toBe("unread");
  // A Bot's own subthread: unread by the older count, no mark.
  expect(
    botSignal(bot({ unread: 1, mark: "none", needsInput: 0, unreadIn: [] })),
  ).toBe("idle");
});

test("a server from before the marks keeps the older rule", () => {
  expect(botSignal(bot({ questions: 1 }))).toBe("input");
  expect(botSignal(bot({ unread: 1 }))).toBe("unread");
  expect(botSignal(bot({}))).toBe("idle");
  expect(markShown(bot({ unread: 1 }))).toBeNull();
});

test("an unread mark goes once every conversation behind it is on screen; a request's never does", () => {
  const unread = bot({ mark: "unread", unreadIn: ["a", "b"] });
  expect(markShown(unread, (id) => id === "a")).toBe("unread");
  expect(markShown(unread, () => true)).toBe("none");
  const asks = bot({ mark: "needs_input", needsInput: 1, unreadIn: ["a"] });
  expect(markShown(asks, () => true)).toBe("needs_input");
});

test("a reply speaks only where it earns a mark, and never over a request", () => {
  const reply = { channelId: "mine", lastMessageAgentId: "writer" };
  const servedWith = (
    unreadIn: string[],
    speaksFirst: BotSpeaksFirst | null,
  ) => ({
    bots: [bot({ mark: unreadIn.length ? "unread" : "none", unreadIn })],
    lastPingId: null,
    speaksFirst,
  });
  // A server from before: as it was.
  expect(speaksNow({ bots: [bot({})], lastPingId: null }, reply)).toBe(true);
  expect(speaksNow(servedWith(["mine"], null), reply)).toBe(true);
  // The Bot's own subthread: no mark, no notice.
  expect(speaksNow(servedWith([], null), reply)).toBe(false);
  // Another Bot's request speaks first.
  expect(
    speaksNow(
      servedWith(["mine"], {
        botId: "travel",
        mark: "needs_input",
        since: "2027-01-01T09:00:00.000Z",
        conversationId: "flights",
      }),
      reply,
    ),
  ).toBe(false);
});
