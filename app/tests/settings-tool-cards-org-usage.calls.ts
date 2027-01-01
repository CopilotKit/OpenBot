/**
 * The calls `get_run_usage` and `get_plan_price` make in a conversation, with what the server answers
 * for each, in the tools' shapes: everybody's runs for an admin, a member who asked for everybody's
 * and was answered their own, a price, a member shown no price, and a refusal. Shared by the test
 * that draws them in the transcript and the one that checks every card reads OpenBot's notes on a
 * result.
 */

import { readResult } from "./settings-tool-cards-skills.calls";

const RUN_NOTES = [
  "A new request or a scheduled task starts a run; approvals within it don't count again. Days are UTC.",
];

/** Everybody's runs, as an admin's Usage page draws them: one Bot with its look, one with none. */
export const ORGANIZATION_RUNS = {
  kind: "run_usage",
  action: "organization",
  days: 7,
  from: "2026-12-24",
  to: "2026-12-30",
  total: 12,
  perDay: [
    { date: "2026-12-24", runs: 1 },
    { date: "2026-12-25", runs: 0 },
    { date: "2026-12-26", runs: 2 },
    { date: "2026-12-27", runs: 0 },
    { date: "2026-12-28", runs: 3 },
    { date: "2026-12-29", runs: 4 },
    { date: "2026-12-30", runs: 2 },
  ],
  byBot: [
    {
      botId: "bot-ruby",
      name: "Deal Desk",
      avatarSeed: "deal-desk-seed",
      finish: "ruby",
      runs: 9,
    },
    // No look the server holds, and not in the person's list: the neutral orb, never its id's.
    {
      botId: "bot-stranger",
      name: "Night Watch",
      avatarSeed: null,
      finish: null,
      runs: 3,
    },
  ],
  notes: RUN_NOTES,
  screens: [{ label: "Usage", path: "/settings/usage" }],
};

export const RUNS_YOUR_OWN =
  "Only an admin sees everybody's runs, so these are your own.";

/** A member who asked for everybody's: their own, as the page draws them, said so. */
export const OWN_RUNS = {
  ...ORGANIZATION_RUNS,
  action: "mine",
  askedFor: "organization",
  total: 2,
  perDay: ORGANIZATION_RUNS.perDay.map((day) => ({
    ...day,
    runs: day.date === "2026-12-29" ? 2 : 0,
  })),
  byBot: [
    {
      botId: "bot-auto",
      name: "Inbox Helper",
      avatarSeed: "inbox-helper-seed",
      finish: null,
      runs: 2,
    },
  ],
  notes: [RUNS_YOUR_OWN, ...RUN_NOTES],
};

/** The server's three numbers, as the Estimate your bill page shows them. */
export const PRICED = {
  kind: "plan_price",
  status: "active",
  price: { seats: 3, monthlyCents: 1500, nextSeatCents: 500 },
  why: "priced",
  notes: [
    "In US dollars, before tax. Every member and every open invitation is a seat.",
    "An estimate doesn't change the organization or its bill.",
  ],
  screens: [{ label: "Price breakdown", path: "/settings/billing/estimate" }],
};

export const PRICE_ADMINS_ONLY =
  "Only an owner or an admin of this organization sees what its plan costs.";

/** A member: no price, as the page shows them none, and why. */
export const NO_PRICE = {
  kind: "plan_price",
  status: "active",
  price: null,
  why: "admins_only",
  notes: [PRICE_ADMINS_ONLY],
  screens: [{ label: "Price breakdown", path: "/settings/billing/estimate" }],
};

export type Call = {
  id: string;
  ask: string;
  tool: string;
  args: Record<string, unknown>;
  state: "done" | "refused";
  result: string;
};

export const CALLS: Call[] = [
  {
    id: "call-runs-organization",
    ask: "How many runs did we start this week?",
    tool: "get_run_usage",
    args: { action: "organization", days: 7 },
    state: "done",
    result: readResult(ORGANIZATION_RUNS),
  },
  {
    id: "call-runs-own",
    ask: "How many runs did everyone start this week?",
    tool: "get_run_usage",
    args: { action: "organization", days: 7 },
    state: "done",
    result: readResult(OWN_RUNS),
  },
  {
    id: "call-price",
    ask: "What does our plan cost?",
    tool: "get_plan_price",
    args: {},
    state: "done",
    result: readResult(PRICED),
  },
  {
    id: "call-no-price",
    ask: "What does our plan cost?",
    tool: "get_plan_price",
    args: {},
    state: "done",
    result: readResult(NO_PRICE),
  },
  {
    id: "call-price-refused",
    ask: "What does our plan cost?",
    tool: "get_plan_price",
    args: {},
    state: "refused",
    result:
      "Refused. What the plan costs is shown only to the person who asks, and other people read this conversation. Ask for it in a conversation of your own.",
  },
];
