/**
 * A search on the phone covers what every search covers (shared/search-covers.ts): a Bot by its name, a Bot's main
 * chat, and every subthread, in the design's groups, Bots then Conversations. The Subthreads tab's search dropped a
 * Bot's main chat, which a search on the phone had always found, and its Bots tab found Bots by name alone.
 */

import { expect, test } from "bun:test";
import type { ConversationSummary } from "../src/api/generated/model";
import {
  botsFound,
  foundDetail,
  foundLines,
  foundTitle,
} from "../src/search-found";

function summary(
  id: string,
  extra: Partial<ConversationSummary> = {},
): ConversationSummary {
  return {
    id,
    name: "Growth Analyst",
    botIds: ["agent_growth"],
    threadId: `thread_${id}`,
    active: true,
    lastMessageAt: "2026-12-31T10:00:00.000Z",
    summary: null,
    opening: null,
    lastMessage: null,
    lastMessageBotId: null,
    createdAt: "2026-12-30T09:00:00.000Z",
    pinned: false,
    lastReadAt: null,
    canRename: true,
    task: false,
    work: [],
    ...extra,
  };
}

const GROWTH = { id: "agent_growth", name: "Growth Analyst", avatarSeed: "g" };
const SALES = { id: "agent_sales", name: "Sales", avatarSeed: "s" };

// What the server's search answers for "pricing": the main chat with Sales, where the words were in its last message,
// and a subthread with Growth Analyst named for them.
const salesMain = summary("main-sales", {
  name: "Sales",
  botIds: ["agent_sales"],
  main: true,
  matchedMessage: {
    id: "m1",
    text: "…the pricing launch numbers",
    part: "last",
  },
});
const pricingThread = summary("thread-pricing", {
  summary: "Signups after the pricing launch",
});

test("a search for words in a main chat finds the main chat, under Conversations, beside the subthreads", () => {
  const lines = foundLines(botsFound([GROWTH, SALES], "pricing"), [
    salesMain,
    pricingThread,
  ]);
  expect(lines.map((line) => line.kind)).toEqual([
    "group",
    "main",
    "subthread",
  ]);
  expect(lines[0]).toEqual({ kind: "group", title: "Conversations" });
  const main = lines[1];
  if (main?.kind !== "main") throw new Error("no main chat found");
  // Called what every list calls a main chat, with the words the server found under it.
  expect(foundTitle(main.conversation, "Sales")).toBe("Chat with Sales");
  expect(foundDetail(main.conversation, "Sales")).toBe(
    "…the pricing launch numbers",
  );
});

test("a Bot found by its name comes first, under Bots, and its main chat is listed once, from the Bot's row", () => {
  const lines = foundLines(botsFound([GROWTH, SALES], " sales "), [
    salesMain,
    summary("thread-sales", {
      name: "Sales",
      botIds: ["agent_sales"],
      summary: "Sales pipeline",
    }),
  ]);
  expect(
    lines.map((line) =>
      line.kind === "group"
        ? line.title
        : line.kind === "bot"
          ? line.bot.id
          : line.conversation.id,
    ),
  ).toEqual(["Bots", "agent_sales", "Conversations", "thread-sales"]);
});

test("every kind a search covers shows when each is found: a Bot, a main chat and a subthread", () => {
  const otherMain = summary("main-growth", { main: true });
  const kinds = new Set(
    foundLines(botsFound([GROWTH, SALES], "sal"), [
      otherMain,
      pricingThread,
    ]).map((line) => line.kind),
  );
  expect([...kinds].sort()).toEqual(["bot", "group", "main", "subthread"]);
});

test("a Bot is found by its name in any case, and nothing typed finds no Bot", () => {
  expect(botsFound([GROWTH, SALES], "ANALYST").map((bot) => bot.id)).toEqual([
    "agent_growth",
  ]);
  expect(botsFound([GROWTH, SALES], "  ")).toEqual([]);
});
