/**
 * The phone lists a person's Bots in the web app's order (src/bot-order.ts, app/src/lib/bots/order.ts):
 * pinned first, then the newest made or talked to. Found in dogfooding (14 Dec 2026): in the server's
 * order, oldest first, a Bot just made was at the bottom.
 */
import { expect, test } from "bun:test";
import { orderBots as webOrder } from "../../app/src/lib/bots/order";
import { orderBots } from "../src/bot-order";

type Case = {
  id: string;
  name: string;
  createdAt?: string;
  lastConversationAt?: string | null;
  pinned?: boolean;
  assignedToMe?: boolean;
};

const cases: { what: string; bots: Case[]; order: string[] }[] = [
  {
    what: "a Bot just made, never talked to, heads the list; pinned and assigned Bots stay above it",
    bots: [
      {
        id: "old",
        name: "Research",
        createdAt: "2026-10-01T09:00:00.000Z",
        lastConversationAt: "2026-12-14T09:00:00.000Z",
      },
      {
        id: "pinned",
        name: "Chief of Staff",
        createdAt: "2026-09-01T09:00:00.000Z",
        lastConversationAt: null,
        pinned: true,
      },
      {
        id: "assigned",
        name: "Sales",
        createdAt: "2026-09-02T09:00:00.000Z",
        lastConversationAt: null,
        assignedToMe: true,
      },
      {
        id: "idle",
        name: "Plan My Day",
        createdAt: "2026-11-01T09:00:00.000Z",
        lastConversationAt: null,
      },
      {
        id: "fresh",
        name: "Atai's new Bot",
        createdAt: "2026-12-14T17:30:00.000Z",
        lastConversationAt: null,
      },
    ],
    order: ["assigned", "pinned", "fresh", "old", "idle"],
  },
  {
    what: "a server too old to say when a Bot was made: by conversation, then the rest by name",
    bots: [
      { id: "zed", name: "Zed", lastConversationAt: null },
      {
        id: "talked",
        name: "Talked",
        lastConversationAt: "2026-12-01T10:00:00Z",
      },
      { id: "ada", name: "Ada" },
    ],
    order: ["talked", "ada", "zed"],
  },
  {
    what: "times to the second and to the millisecond are read as times, not compared as text",
    bots: [
      { id: "seconds", name: "A", createdAt: "2026-12-14T10:00:00Z" },
      { id: "millis", name: "B", createdAt: "2026-12-14T10:00:00.500Z" },
    ],
    order: ["millis", "seconds"],
  },
];

for (const { what, bots, order } of cases)
  test(what, () => {
    expect(orderBots(bots).map((bot) => bot.id)).toEqual(order);
    expect(webOrder(bots).map((bot) => bot.id)).toEqual(order);
  });
