/**
 * The calls `get_bot_usage` makes in a conversation, with what the server answers for each, in the
 * tool's shapes (built from the API's own examples): one Bot's Activity, every Bot together, and one
 * refused. Shared by the test that draws them in the transcript and the one that checks every card
 * reads OpenBot's notes on a result.
 */

import {
  getGetBotUsageResponseMock,
  getGetOrganizationBotUsageResponseMock,
} from "@/lib/api/generated/bot-admin-usage/bot-admin-usage.msw";
import { readResult } from "./settings-tool-cards-skills.calls";

const BOT = getGetBotUsageResponseMock();
const ORGANIZATION = getGetOrganizationBotUsageResponseMock();
const NOTES = [
  "Days are UTC.",
  "Spend is estimated from the tokens each run reported, at each model's public list price; what a provider bills can differ.",
  "Counts only: nothing anybody wrote or the Bot answered is in it.",
];

/** What the tool answers for one Bot: the API's answer, with the Bot's name. */
export const BOT_ANSWER = {
  kind: "bot_usage",
  action: "bot",
  days: BOT.days,
  from: BOT.from,
  to: BOT.to,
  bot: {
    botId: BOT.botId,
    name: "Deal Desk",
    conversations: BOT.conversations,
    people: BOT.people,
    runs: BOT.runs,
    scheduledRuns: BOT.scheduledRuns,
    spend: BOT.spend,
    perDay: BOT.perDay,
    mostActive: BOT.mostActive,
  },
  notes: NOTES,
  screens: [
    {
      label: "Activity",
      path: `/bot-admin/bots/${BOT.botId}/activity?days=${BOT.days}`,
    },
  ],
};

/** What the tool answers for the organization: the API's answer, each Bot named. */
export const ORGANIZATION_ANSWER = {
  kind: "bot_usage",
  action: "organization",
  days: ORGANIZATION.days,
  from: ORGANIZATION.from,
  to: ORGANIZATION.to,
  organization: {
    bots: ORGANIZATION.bots,
    conversations: ORGANIZATION.conversations,
    people: ORGANIZATION.people,
    spend: ORGANIZATION.spend,
    byBot: [
      ...ORGANIZATION.byBot.map((row, index) => ({
        ...row,
        name: ["Deal Desk", "Research Assistant"][index] ?? row.botId,
      })),
      // A Bot that ran only on the organization's own model: no known price.
      {
        botId: "payroll",
        name: "Payroll",
        conversations: 9,
        people: 4,
        estimatedUsd: 0,
        unpricedRequests: 26,
        lastActiveAt: ORGANIZATION.byBot[0]?.lastActiveAt ?? ORGANIZATION.to,
      },
    ],
  },
  notes: [...NOTES, "6 more Bots ran; they are in the totals."],
  screens: [
    { label: "Bot Admin", path: `/bot-admin?days=${ORGANIZATION.days}` },
  ],
};

export type Call = {
  id: string;
  ask: string;
  tool: "get_bot_usage";
  args: Record<string, unknown>;
  state: "done" | "refused";
  result: string;
};

export const CALLS: Call[] = [
  {
    id: "call-bot-usage-bot",
    ask: "How is Deal Desk being used this week?",
    tool: "get_bot_usage",
    args: { action: "bot", botId: BOT.botId, days: "7" },
    state: "done",
    result: readResult(BOT_ANSWER),
  },
  {
    id: "call-bot-usage-organization",
    ask: "How are our Bots used this month?",
    tool: "get_bot_usage",
    args: { action: "organization" },
    state: "done",
    result: readResult(ORGANIZATION_ANSWER),
  },
  {
    id: "call-bot-usage-refused",
    ask: "How is Research Assistant used?",
    tool: "get_bot_usage",
    args: { action: "bot", botId: "research-assistant" },
    state: "refused",
    result:
      "Refused. Only the Bot's owner, its Bot admins and your organization's admins can see how it's used.",
  },
];
