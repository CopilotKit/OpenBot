import { describe, expect, test } from "bun:test";
import { mentionsUnread, unseen, unseenFromBot } from "@openbot/shared/unread";
import {
  hasUnseenActivity,
  isUnread,
} from "../src/components/app-sidebar/app-sidebar";
import type { ChannelSummary } from "../src/lib/channels/queries";

/** A minimal but fully-typed summary, so tests build real objects rather than casts. */
function channel(overrides: Partial<ChannelSummary>): ChannelSummary {
  return {
    id: "channel-1",
    name: "Assistant channel",
    agentIds: ["agent-1"],
    threadId: "thread-1",
    active: true,
    summary: null,
    lastMessage: "hello",
    lastMessageAt: "2026-08-25T12:00:00.000Z",
    lastMessageAgentId: "agent-1",
    createdAt: "2026-08-25T11:00:00.000Z",
    pinned: false,
    lastReadAt: null,
    ...overrides,
  };
}

test("a Bot message in a never-opened channel is unseen", () => {
  expect(hasUnseenActivity(channel({}))).toBe(true);
});

test("a Bot message newer than the read marker is unseen", () => {
  expect(
    hasUnseenActivity(channel({ lastReadAt: "2026-08-25T11:30:00.000Z" })),
  ).toBe(true);
});

test("a read marker after the last message means nothing is unseen", () => {
  expect(
    hasUnseenActivity(channel({ lastReadAt: "2026-08-25T12:30:00.000Z" })),
  ).toBe(false);
});

test("your own last message never counts as unseen", () => {
  expect(hasUnseenActivity(channel({ lastMessageAgentId: null }))).toBe(false);
});

test("a silent channel has nothing unseen", () => {
  expect(
    hasUnseenActivity(
      channel({
        lastMessage: null,
        lastMessageAt: null,
        lastMessageAgentId: null,
      }),
    ),
  ).toBe(false);
});

test("the open channel is never unread, however unseen its activity", () => {
  expect(isUnread(channel({}), "channel-1")).toBe(false);
  expect(isUnread(channel({}), "channel-2")).toBe(true);
  expect(isUnread(channel({}), undefined)).toBe(true);
});

/*
 * A shared conversation, as the list answers it for each person in it (S6, 31 Dec 2026). Slack makes
 * a channel bold for any unread message from somebody else, and keeps a count or a notification for
 * a mention (https://slack.com/help/articles/360025446073). So another person's message is unread for
 * everybody but the person who wrote it: the server names that person in `lastMessagePersonId` for
 * the others, and leaves it null for the writer, whichever device they wrote from.
 */
describe("a shared conversation", () => {
  const shared = (overrides: Partial<ChannelSummary>) =>
    channel({
      shared: true,
      lastMessage: "Can you take the launch notes?",
      lastMessageAt: "2026-12-31T10:00:00.000Z",
      lastMessageAgentId: null,
      lastReadAt: "2026-12-31T09:00:00.000Z",
      ...overrides,
    });
  const facts = (row: ChannelSummary) => ({
    lastMessageAt: row.lastMessageAt,
    lastReadAt: row.lastReadAt,
    lastMessageBotId: row.lastMessageAgentId,
    lastMessagePersonId: row.lastMessagePersonId,
  });

  test("a colleague's message after the last read is unread", () => {
    const row = shared({ lastMessagePersonId: "user-ana" });
    expect(hasUnseenActivity(row)).toBe(true);
    expect(unseen(facts(row))).toBe(true);
    expect(isUnread(row, "channel-2")).toBe(true);
  });

  test("a colleague's message read since is read", () => {
    expect(
      hasUnseenActivity(
        shared({
          lastMessagePersonId: "user-ana",
          lastReadAt: "2026-12-31T10:05:00.000Z",
        }),
      ),
    ).toBe(false);
  });

  test("a colleague's message in a conversation never opened is unread", () => {
    expect(
      hasUnseenActivity(
        shared({ lastMessagePersonId: "user-ana", lastReadAt: null }),
      ),
    ).toBe(true);
  });

  test("the person's own message, from this device or another, is never unread", () => {
    expect(hasUnseenActivity(shared({ lastMessagePersonId: null }))).toBe(
      false,
    );
    expect(
      hasUnseenActivity(
        shared({ lastMessagePersonId: null, lastReadAt: null }),
      ),
    ).toBe(false);
  });

  test("a Bot's reply after the last read is unread, and names no person", () => {
    expect(
      hasUnseenActivity(
        shared({
          lastMessage: "Here are the notes.",
          lastMessageAgentId: "general-assistant",
          lastMessagePersonId: null,
        }),
      ),
    ).toBe(true);
  });

  test("a server that predates the field keeps the rule from before: only a Bot's message is unread", () => {
    const fromOlderServer = shared({});
    expect("lastMessagePersonId" in fromOlderServer).toBe(false);
    expect(hasUnseenActivity(fromOlderServer)).toBe(false);
    expect(
      hasUnseenActivity(shared({ lastMessageAgentId: "general-assistant" })),
    ).toBe(true);
  });

  test("a colleague's message adds to no Bot's count; a Bot's does", () => {
    expect(
      unseenFromBot(facts(shared({ lastMessagePersonId: "user-ana" }))),
    ).toBe(false);
    expect(
      unseenFromBot(
        facts(
          shared({
            lastMessageAgentId: "general-assistant",
            lastMessagePersonId: null,
          }),
        ),
      ),
    ).toBe(true);
  });

  /*
   * A count only for a mention: Slack badges a channel for a mention alone, Teams marks it with an @,
   * Google Chat with a dot, and any other unread message makes it bold and nothing more.
   */
  describe("a mention's count", () => {
    const row = {
      lastMessageAt: "2026-12-31T10:00:00.000Z",
      lastReadAt: "2026-12-31T09:00:00.000Z",
      lastMessageBotId: null,
      lastMessagePersonId: "user-ana",
    };

    test("mentioned since the last read: the server's count, and bold", () => {
      expect(mentionsUnread({ ...row, unreadMentions: 2 })).toBe(2);
      expect(unseen({ ...row, unreadMentions: 2 })).toBe(true);
      expect(
        mentionsUnread({ ...row, lastReadAt: null, unreadMentions: 1 }),
      ).toBe(1);
    });

    test("a colleague's message that names nobody: bold, and no count", () => {
      expect(mentionsUnread({ ...row, unreadMentions: 0 })).toBe(0);
      expect(unseen({ ...row, unreadMentions: 0 })).toBe(true);
    });

    test("read here or on another device: no count before the server says so", () => {
      const read = {
        ...row,
        lastReadAt: "2026-12-31T10:05:00.000Z",
        unreadMentions: 3,
      };
      expect(mentionsUnread(read)).toBe(0);
      expect(unseen(read)).toBe(false);
    });

    test("the person's own message after a mention they read elsewhere: no count", () => {
      expect(
        mentionsUnread({
          ...row,
          lastMessagePersonId: null,
          lastReadAt: "2026-12-31T10:00:00.000Z",
          unreadMentions: 1,
        }),
      ).toBe(0);
    });

    test("a server from before the count, or a value no server sends: no count", () => {
      expect(mentionsUnread(row)).toBe(0);
      expect(mentionsUnread({ ...row, unreadMentions: -1 })).toBe(0);
      expect(mentionsUnread({ ...row, unreadMentions: Number.NaN })).toBe(0);
    });
  });
});

/*
 * The roster row draws the summary and no longer draws the last message, so the fields the unread
 * rule reads are now invisible on screen. That makes them easy for a later change to believe unused.
 * These two pin the dependency: the dot is a fact about the message, never about the title.
 */
test("a titled channel is still unseen on its Bot's message", () => {
  expect(
    hasUnseenActivity(
      channel({ summary: "Expense categories", lastMessage: null }),
    ),
  ).toBe(true);
});

test("a title does not make a read channel unseen again", () => {
  expect(
    hasUnseenActivity(
      channel({
        summary: "Expense categories",
        lastReadAt: "2026-08-25T12:30:00.000Z",
      }),
    ),
  ).toBe(false);
});
