/**
 * Settings cards that name a Bot, as the tools answer: today's answers, which carry each Bot's
 * `avatarSeed` and saved `finish`, and older ones in history, which carry its id and name only. With
 * the person's own Bots, as the Bots page reads them. Shared by card-bot-finish.test.tsx, which reads
 * each orb's finish, and card-bot-finish-layout.test.tsx, which draws them beside each Bot's own orb
 * in a real browser.
 */

/** The person's Bots, as the Bots page reads them. */
export const BOTS = [
  {
    id: "bot-listed",
    name: "Pipeline Coach",
    title: "Sales",
    roleDescription: "Coaches the pipeline.",
    avatarSeed: "pipeline-coach-seed",
    finish: "cobalt",
    visibility: "private" as const,
  },
  {
    id: "bot-listed-auto",
    name: "Research Assistant",
    title: "Research",
    roleDescription: "Finds things out.",
    avatarSeed: "research-assistant-seed",
    visibility: "private" as const,
  },
  {
    id: "bot-ruby",
    name: "Deal Desk",
    title: "Sales",
    roleDescription: "Prices the deals.",
    avatarSeed: "deal-desk-seed",
    finish: "ruby",
    visibility: "private" as const,
  },
  {
    id: "bot-auto",
    name: "Inbox Helper",
    title: "Email",
    roleDescription: "Keeps the inbox clear.",
    avatarSeed: "inbox-helper-seed",
    visibility: "private" as const,
  },
];

export type CardCall = {
  id: string;
  tool: string;
  args: Record<string, unknown>;
  output: Record<string, unknown>;
  /** Each orb the card draws, in order: the Bot it is, or "unknown" for one not in the list. */
  orbs: string[];
};

const USAGE_ROW = {
  conversations: 3,
  people: 2,
  estimatedUsd: 1.5,
  lastActiveAt: "2026-12-30T10:00:00.000Z",
};

export const CARD_CALLS: CardCall[] = [
  {
    id: "get-my-bots",
    tool: "get_my_bots",
    args: {},
    output: {
      bots: [
        {
          id: "bot-ruby",
          name: "Deal Desk",
          title: "Sales",
          avatarSeed: "deal-desk-seed",
          finish: "ruby",
          mine: true,
        },
        {
          id: "bot-auto",
          name: "Inbox Helper",
          title: "Email",
          avatarSeed: "inbox-helper-seed",
          finish: null,
          mine: true,
        },
      ],
      total: 2,
    },
    orbs: ["bot-ruby", "bot-auto"],
  },
  {
    id: "get-bot-usage-old",
    tool: "get_bot_usage",
    args: { action: "organization" },
    output: {
      kind: "bot_usage",
      action: "organization",
      days: 30,
      from: "2026-12-01",
      to: "2026-12-30",
      organization: {
        bots: { value: 3, active: 3 },
        conversations: { value: 9, previous: 4 },
        people: { value: 4, previous: 2, inWorkspace: 10 },
        spend: { estimatedUsd: 4.5, previousUsd: 2, unpricedRequests: 0 },
        // Answered before the server sent seeds: an id and a name only.
        byBot: [
          { ...USAGE_ROW, botId: "bot-listed", name: "Pipeline Coach" },
          {
            ...USAGE_ROW,
            botId: "bot-listed-auto",
            name: "Research Assistant",
          },
          { ...USAGE_ROW, botId: "bot-gone", name: "Old Helper" },
        ],
      },
      notes: [],
      screens: [],
    },
    orbs: ["bot-listed", "bot-listed-auto", "unknown"],
  },
  {
    id: "manage-bot-spend-limit",
    tool: "manage_bot_spend_limit",
    args: { action: "read", botId: "bot-ruby" },
    output: {
      kind: "bot_spend_limit",
      action: "read",
      limit: {
        botId: "bot-ruby",
        name: "Deal Desk",
        avatarSeed: "deal-desk-seed",
        finish: "ruby",
        monthlyLimitUsd: 50,
        spentUsd: 10,
        resetsAt: "2027-01-01T00:00:00.000Z",
        state: "under",
      },
      screens: [],
    },
    orbs: ["bot-ruby"],
  },
  {
    id: "manage-bot-folders-old",
    tool: "manage_bot_folders",
    args: { action: "move_bot", bot: "Pipeline Coach", folder: "Sales" },
    output: {
      action: "move_bot",
      bot: { id: "bot-listed", name: "Pipeline Coach" },
      from: "My bots",
      to: "Org library / Company / Sales",
      summary: "Moved Pipeline Coach to Org library / Company / Sales",
      before: { place: "My bots" },
      after: { place: "Org library / Company / Sales" },
    },
    orbs: ["bot-listed"],
  },
  {
    id: "set-bot-models",
    tool: "set_bot_models",
    args: { action: "read" },
    output: {
      action: "read",
      bot: {
        id: "bot-auto",
        name: "Inbox Helper",
        avatarSeed: "inbox-helper-seed",
        finish: null,
      },
      allowed: "all",
    },
    orbs: ["bot-auto"],
  },
  {
    // The Usage page's runs: a Bot with its saved look, one the server holds no look for (null) that
    // the person's list has, and one nobody here knows, which is the neutral orb, never its id's.
    id: "get-run-usage",
    tool: "get_run_usage",
    args: { action: "organization" },
    output: {
      kind: "run_usage",
      action: "organization",
      days: 7,
      from: "2026-12-24",
      to: "2026-12-30",
      total: 12,
      perDay: [{ date: "2026-12-30", runs: 12 }],
      byBot: [
        {
          botId: "bot-ruby",
          name: "Deal Desk",
          avatarSeed: "deal-desk-seed",
          finish: "ruby",
          runs: 6,
        },
        {
          botId: "bot-listed",
          name: "Pipeline Coach",
          avatarSeed: null,
          finish: null,
          runs: 4,
        },
        {
          botId: "bot-stranger",
          name: "Night Watch",
          avatarSeed: null,
          finish: null,
          runs: 2,
        },
      ],
      notes: [],
      screens: [{ label: "Usage", path: "/settings/usage" }],
    },
    orbs: ["bot-ruby", "bot-listed", "unknown"],
  },
];
