/**
 * The calls `manage_bot_spend_limit` makes in a conversation, with what the server answers for each,
 * in the tool's shapes (built from the API's own example of a Bot's spend limit): a read close to the
 * limit, a read at it, an admin's raise, and a change refused for somebody who isn't an admin, before
 * any card. Shared by the test that draws them in the transcript, the layout test and the one that
 * checks every card reads OpenBot's notes on a result.
 */

import { getGetBotSpendLimitResponseMock } from "@/lib/api/generated/bot-admin-spend-limit/bot-admin-spend-limit.msw";
import { readResult } from "./settings-tool-cards-skills.calls";

const LIMIT = getGetBotSpendLimitResponseMock();
const NOTES = [
  "Spend is estimated from the tokens each run reported, at each model's public list price; what a provider bills can differ.",
  "Months are calendar months in UTC.",
];
const SCREENS = [{ label: "Bot Admin", path: "/bot-admin/bots/bag_7f3c21d9" }];
const MONTH = {
  periodStart: "2026-12-01T00:00:00.000Z",
  resetsAt: "2027-01-01T00:00:00.000Z",
  warnAt: 0.85,
};

/** Deal Desk, $44.20 of a $50 limit: past 85%, so the bar is amber. */
export const NEAR_ANSWER = {
  kind: "bot_spend_limit",
  action: "read",
  limit: {
    ...LIMIT,
    ...MONTH,
    botId: "bag_7f3c21d9",
    name: "Deal Desk",
    monthlyLimitUsd: 50,
    spentUsd: 44.2,
    unpricedRequests: 0,
    state: "near",
    canChange: false,
  },
  notes: NOTES,
  screens: SCREENS,
};

/** Deal Desk at its limit: new work is refused until January 1. */
export const REACHED_ANSWER = {
  ...NEAR_ANSWER,
  limit: { ...NEAR_ANSWER.limit, spentUsd: 51.07, state: "reached" },
};

/** An admin raised the limit from $50 to $150 a month: the change, and the bar as it now stands. */
export const RAISED_ANSWER = {
  kind: "bot_spend_limit",
  action: "set",
  limit: {
    ...NEAR_ANSWER.limit,
    monthlyLimitUsd: 150,
    spentUsd: 51.07,
    state: "under",
    canChange: true,
  },
  notes: NOTES,
  screens: SCREENS,
  before: { monthlyLimitUsd: 50 },
  after: { monthlyLimitUsd: 150 },
  summary:
    "Change Deal Desk's monthly spend limit from $50 a month to $150 a month.",
  changes: [
    {
      label: "Monthly spend limit",
      before: "$50 a month",
      after: "$150 a month",
    },
  ],
};

export type Call = {
  id: string;
  ask: string;
  tool: "manage_bot_spend_limit";
  args: Record<string, unknown>;
  state: "done" | "refused";
  result: string;
};

export const CALLS: Call[] = [
  {
    id: "call-bot-spend-near",
    ask: "How much has Deal Desk spent this month?",
    tool: "manage_bot_spend_limit",
    args: { action: "read", botId: "bag_7f3c21d9" },
    state: "done",
    result: readResult(NEAR_ANSWER),
  },
  {
    id: "call-bot-spend-reached",
    ask: "Why isn't Deal Desk answering?",
    tool: "manage_bot_spend_limit",
    args: { action: "read", botId: "bag_7f3c21d9" },
    state: "done",
    result: readResult(REACHED_ANSWER),
  },
  {
    id: "call-bot-spend-raised",
    ask: "Raise Deal Desk's limit to $150.",
    tool: "manage_bot_spend_limit",
    args: { action: "set", botId: "bag_7f3c21d9", monthlyLimitUsd: 150 },
    state: "done",
    result: readResult(RAISED_ANSWER),
  },
  {
    id: "call-bot-spend-refused",
    ask: "Raise Deal Desk's limit to $500.",
    tool: "manage_bot_spend_limit",
    args: { action: "set", botId: "bag_7f3c21d9", monthlyLimitUsd: 500 },
    state: "refused",
    result:
      "Refused. Only your organization's admins can change a Bot's spend limit.",
  },
];
