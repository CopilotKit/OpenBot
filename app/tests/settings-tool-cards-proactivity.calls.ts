import {
  type Call,
  type Change,
  ranResult,
} from "./settings-tool-cards-bots.calls";

/**
 * `manage_bot`'s Proactivity actions (a Bot's Proactivity page, done by asking a Bot) that
 * settings-tool-cards-proactivity.fixture.tsx draws in a conversation, with what the server answers
 * for each: waiting on the person with the approval's preview, done with the tool's output, or
 * refused with its sentence. The shapes and words are the server's,
 * word for word.
 *
 * Shared by the page, the component test and the browser test that serves its approvals.
 */

export type ProactivityScene = "teach" | "resume";

export type ProactivityCall = Omit<Call, "scene"> & { scene: ProactivityScene };

const INBOX = { id: "inbox", name: "Inbox Bot", avatarSeed: "inbox" };
const page = { label: "Proactivity", path: "/bots/inbox/proactivity" };
const state = { active: true, pinned: false, hidden: false };
const PERSONAL_ASKS =
  "Nobody asked for this in a conversation, so changes to your own settings ask you every time.";
const RESUME_ASKS =
  "Turning a Bot's proactivity back on lets it look and raise things for you without being asked, so it asks you every time.";
const ONLY_YOURS =
  "Only yours. What Inbox Bot raises for other people doesn't change.";
const PAUSED_BECAUSE =
  "Nothing this Bot raised got an answer in 14 days, so it stopped checking.";

const LEARNED = [
  '- Worth raising: "The board pack moved to Thursday"',
  '- Not worth raising: "Lunch menu changed" (too small)',
];
const RAISED = [
  {
    id: "i1",
    title: "Acme's renewal quote expires Friday",
    detail:
      "Dana asked twice whether you'll sign before the price goes up on the 1st.",
    verdict: null,
  },
  {
    id: "i2",
    title: "The board pack moved to Thursday",
    detail:
      "Sam sent the new date and asked for your section by Wednesday noon.",
    verdict: "useful",
  },
  {
    id: "i3",
    title: "Your weekly newsletter digest from 14 senders is ready to read",
    detail: null,
    verdict: null,
  },
];

/** The Proactivity page as the tool answers it. */
const proactivity = (over: Record<string, unknown> = {}) => ({
  paused: false,
  why: null,
  allowed: true,
  learned: LEARNED,
  raised: RAISED,
  raisedCount: 5,
  ...over,
});

const TEACH: Change = {
  before: { learned: LEARNED },
  after: {
    learned: [
      ...LEARNED,
      "Only raise invoices over $1,000.",
      "Never raise newsletters.",
    ],
  },
  summary:
    "Teach Inbox Bot what's worth raising for you. It reads this every time it looks.",
  changes: [
    {
      label: "What it has learned",
      before: null,
      after: "Only raise invoices over $1,000.",
    },
    {
      label: "What it has learned",
      before: null,
      after: "Never raise newsletters.",
    },
  ],
  affected: ONLY_YOURS,
  bot: { id: INBOX.id, name: INBOX.name },
};

const REWRITE: Change = {
  before: { learned: [...LEARNED, "Only raise invoices over $1,000."] },
  after: {
    learned: [LEARNED[0] as string, "Only raise invoices over $5,000."],
  },
  summary:
    "Change what Inbox Bot has learned is worth raising for you. It reads this every time it looks.",
  changes: [
    {
      label: "What it has learned",
      before: LEARNED[1] as string,
      after: null,
    },
    {
      label: "What it has learned",
      before: "Only raise invoices over $1,000.",
      after: null,
    },
    {
      label: "What it has learned",
      before: null,
      after: "Only raise invoices over $5,000.",
    },
  ],
  affected: ONLY_YOURS,
  bot: { id: INBOX.id, name: INBOX.name },
};

const NEWSLETTER_LINE =
  '- Not worth raising: "Your weekly newsletter digest from 14 senders is ready to read" (already knew; "I read these on Sundays")';

const RATE: Change = {
  before: { verdict: null },
  after: {
    verdict: "not_useful",
    reasons: ["already_knew"],
    ownWords: "I read these on Sundays",
  },
  summary:
    'Tell Inbox Bot "Your weekly newsletter digest from 14 senders is ready to r…" wasn\'t worth raising. It learns from this, and it leaves your list.',
  changes: [
    {
      label: "Your weekly newsletter digest from 14 senders is ready to read",
      before: null,
      after: "Not useful",
    },
    { label: "What it has learned", before: null, after: NEWSLETTER_LINE },
  ],
  affected: ONLY_YOURS,
  bot: { id: INBOX.id, name: INBOX.name },
};

const RESUME: Change = {
  before: { paused: true },
  after: { paused: false },
  summary:
    "Turn Inbox Bot's proactivity back on. It looks at what it can read again and tells you when something needs you.",
  changes: [{ label: "Proactivity", before: "Paused", after: "On" }],
  affected: ONLY_YOURS,
  bot: { id: INBOX.id, name: INBOX.name },
};

const ran = (
  call: Omit<ProactivityCall, "state" | "result">,
): ProactivityCall => ({
  ...call,
  state: "done",
  result: ranResult({ ...call.output, ...call.change }),
});

const output = (action: string, over: Record<string, unknown> = {}) => ({
  kind: "bot",
  action,
  bot: INBOX,
  state,
  screen: page,
  ...over,
});

export const PROACTIVITY_CALLS: ProactivityCall[] = [
  ran({
    id: "call-read",
    scene: "teach",
    ask: "What has Inbox Bot learned about what to tell me?",
    tool: "manage_bot",
    args: { action: "read_proactivity", botId: "Inbox Bot" },
    output: output("read_proactivity", {
      proactivity: proactivity({
        /*
         * The Bot's Findings list, as the tool answers it: each with its state and what it read. The
         * first is also under Suggested next steps, so the card lists it once.
         */
        findings: [
          {
            id: "i1",
            title: "Acme's renewal quote expires Friday",
            state: "for_review",
            sourceApp: "Gmail",
            excerpt: null,
          },
          {
            id: "f4",
            title: "Fabrikam's invoice is two weeks overdue",
            state: "opened",
            sourceApp: "Gmail",
            excerpt:
              "From: Fabrikam Accounts\nOur records show invoice 2231 is still open. Can you confirm a date?",
          },
          {
            id: "f5",
            title: "A webinar invite from a vendor",
            state: "dismissed",
            sourceApp: "Gmail",
            excerpt: null,
          },
        ],
      }),
    }),
  }),
  {
    id: "call-teach-waiting",
    scene: "teach",
    ask: "Only tell me about invoices over $1,000, and never about newsletters.",
    tool: "manage_bot",
    args: {
      action: "teach_proactivity",
      botId: "Inbox Bot",
      addLines: [
        "Only raise invoices over $1,000.",
        "Never raise newsletters.",
      ],
    },
    change: TEACH,
    asks: PERSONAL_ASKS,
    state: "waiting",
  },
  ran({
    id: "call-teach-done",
    scene: "teach",
    ask: "Allowed.",
    tool: "manage_bot",
    args: {
      action: "teach_proactivity",
      botId: "Inbox Bot",
      addLines: [
        "Only raise invoices over $1,000.",
        "Never raise newsletters.",
      ],
    },
    change: TEACH,
    output: output("teach_proactivity", {
      proactivity: proactivity({
        learned: [
          ...LEARNED,
          "Only raise invoices over $1,000.",
          "Never raise newsletters.",
        ],
        added: ["Only raise invoices over $1,000.", "Never raise newsletters."],
        removed: [],
      }),
    }),
  }),
  ran({
    id: "call-rewrite-done",
    scene: "teach",
    ask: "Make that $5,000, and forget the lunch thing.",
    tool: "manage_bot",
    args: {
      action: "teach_proactivity",
      botId: "Inbox Bot",
      note: `${LEARNED[0]}\nOnly raise invoices over $5,000.`,
    },
    change: REWRITE,
    output: output("teach_proactivity", {
      proactivity: proactivity({
        learned: [LEARNED[0], "Only raise invoices over $5,000."],
        added: ["Only raise invoices over $5,000."],
        removed: [LEARNED[1], "Only raise invoices over $1,000."],
      }),
    }),
  }),
  ran({
    id: "call-rate-done",
    scene: "teach",
    ask: "That newsletter one wasn't useful, I read those on Sundays.",
    tool: "manage_bot",
    args: {
      action: "rate_raised",
      itemId: "i3",
      verdict: "not_useful",
      reasons: ["already_knew"],
      ownWords: "I read these on Sundays",
    },
    change: RATE,
    output: output("rate_raised", {
      proactivity: proactivity({
        raised: RAISED.slice(0, 2),
        raisedCount: 4,
        rated: {
          id: "i3",
          title: RAISED[2]?.title,
          verdict: "not_useful",
          reasons: ["already_knew"],
          ownWords: "I read these on Sundays",
          line: NEWSLETTER_LINE,
        },
      }),
    }),
  }),
  ran({
    id: "call-read-paused",
    scene: "resume",
    ask: "Why hasn't Inbox Bot told me anything lately?",
    tool: "manage_bot",
    args: { action: "read_proactivity", botId: "Inbox Bot" },
    output: output("read_proactivity", {
      proactivity: proactivity({ paused: true, why: PAUSED_BECAUSE }),
    }),
  }),
  {
    id: "call-resume-waiting",
    scene: "resume",
    ask: "Turn it back on.",
    tool: "manage_bot",
    args: { action: "turn_proactivity_back_on", botId: "Inbox Bot" },
    change: RESUME,
    asks: RESUME_ASKS,
    state: "waiting",
  },
  ran({
    id: "call-resume-done",
    scene: "resume",
    ask: "Allowed.",
    tool: "manage_bot",
    args: { action: "turn_proactivity_back_on", botId: "Inbox Bot" },
    change: RESUME,
    output: output("turn_proactivity_back_on", { proactivity: proactivity() }),
  }),
  {
    id: "call-resume-unattended",
    scene: "resume",
    ask: "(a routine) Turn Inbox Bot's proactivity back on.",
    tool: "manage_bot",
    args: { action: "turn_proactivity_back_on", botId: "Inbox Bot" },
    state: "refused",
    result:
      "Refused. Turning a Bot's proactivity back on lets it look and raise things for you without being asked, so it only happens when you ask for it in a conversation. Nobody asked here, so it wasn't done. Your Bot won't try it another way, through OpenBot's screens or anything else, so ask for it in a conversation.",
  },
];

/** The approval requests the waiting calls opened, as the approvals API lists them. */
export function proactivityWaitingRequests(): unknown[] {
  return PROACTIVITY_CALLS.filter((call) => call.state === "waiting").map(
    (call) => ({
      id: `approval-${call.id}`,
      status: "pending",
      createdAt: "2026-12-09T10:00:00.000Z",
      action: {
        botId: INBOX.id,
        toolRef: `openbot-settings/${call.tool}`,
        effect: "write",
        scope: "openbot-settings",
        threadId: `thread-${call.scene}`,
        toolCallId: call.id,
        args: call.args,
        target: { change: call.change },
        policy: {
          behaviour: "ask",
          source: "safety",
          reason: call.asks,
          closed: true,
        },
      },
    }),
  );
}
