import { ranResult } from "./settings-tool-cards-admin.calls";

/**
 * `manage_conversation`'s calls that settings-tool-cards-conversations.fixture.tsx draws in a
 * conversation, with what the server answers for each: a read, a change waiting on the person (an
 * approval whose target carries the tool's preview), a change that ran (the tool's structured
 * output, as the server writes it for the model), and one refused (the refusal marker and the
 * server's sentence). Shared by the page and the tests that serve its approvals, so they say the
 * same thing. The words are the server's own (conversations-manage.ts in the backend).
 */

export type ConversationScene =
  | "conversations-list"
  | "conversations-filtered"
  | "conversations-rename"
  | "conversations-delete"
  | "conversations-group"
  | "conversations-archive"
  | "conversations-driver";

export type ConversationChange = {
  before: Record<string, unknown>;
  after: Record<string, unknown>;
  summary: string;
  changes: { label: string; before: string | null; after: string | null }[];
  affected?: {
    summary: string;
    count: number;
    people: { name: string; email: string; effect: string }[];
  };
};

export type ConversationCall = {
  id: string;
  scene: ConversationScene;
  ask: string;
  tool: "manage_conversation";
  args: Record<string, unknown>;
  change?: ConversationChange;
  output?: Record<string, unknown>;
  state: "waiting" | "done" | "refused" | "running";
  result?: string;
  /** Why a waiting call asks, as the approval says it. */
  asks?: string;
};

const HOUR = 3_600_000;
const ago = (ms: number) => new Date(Date.now() - ms).toISOString();

/** The person's Bots, as the sidebar knows them. */
export const BOTS = [
  { id: "bot-ledger", name: "Ledger" },
  { id: "bot-scout", name: "Scout" },
  { id: "bot-atlas", name: "Atlas" },
];

const ledger = { botIds: ["bot-ledger"], bots: ["Ledger"] };
const group = {
  botIds: ["bot-ledger", "bot-scout"],
  bots: ["Ledger", "Scout"],
};

/** The conversation each change is about, as the tool names it. */
export const BUDGET = {
  id: "conv-budget",
  title: "Q3 budget review",
  pinned: false,
  group: false,
  current: true,
  ...ledger,
};
export const LAUNCH = {
  id: "conv-launch",
  title: "Launch plan with the field team",
  pinned: false,
  group: true,
  current: false,
  ...group,
};
const OFFSITE = {
  id: "conv-offsite",
  title: "Offsite venues in Lisbon",
  pinned: true,
  group: false,
  current: false,
  botIds: ["bot-atlas"],
  bots: ["Atlas"],
};
const INVOICES = {
  id: "conv-invoices",
  title: "Overdue invoices from Northwind",
  pinned: false,
  group: false,
  current: false,
  ...ledger,
};

/** The person's conversations, newest first, as the list reads them. */
export const LISTED = [
  { ...BUDGET, lastMessageAt: ago(0.1 * HOUR) },
  { ...LAUNCH, lastMessageAt: ago(3 * HOUR) },
  { ...INVOICES, lastMessageAt: ago(26 * HOUR) },
  { ...OFFSITE, lastMessageAt: ago(5 * 24 * HOUR) },
].map(({ group: _group, ...rest }) => rest);

export const DANA = {
  id: "dana",
  name: "Dana Whitfield",
  email: "dana.whitfield@northwind.example",
  creator: true,
  you: true,
};
export const RAJ = {
  id: "raj",
  name: "Raj Patel",
  email: "raj.patel@northwind.example",
  creator: false,
  you: false,
};
export const ANA = {
  id: "ana",
  name: "Ana Souza",
  email: "ana.souza@northwind.example",
  creator: false,
  you: false,
};

const RENAME: ConversationChange = {
  before: { conversation: BUDGET.id, title: BUDGET.title },
  after: { conversation: BUDGET.id, title: "Q3 budget, final numbers" },
  summary: `Rename this conversation from "Q3 budget review" to "Q3 budget, final numbers"`,
  changes: [
    {
      label: "Name",
      before: "Q3 budget review",
      after: "Q3 budget, final numbers",
    },
  ],
};

const PIN: ConversationChange = {
  before: { conversation: INVOICES.id, pinned: false },
  after: { conversation: INVOICES.id, pinned: true },
  summary: `Pin "${INVOICES.title}" to the top of your list`,
  changes: [
    {
      label: `"${INVOICES.title}"`,
      before: "Not pinned",
      after: "Pinned",
    },
  ],
};

/**
 * Deleting a group other people are in, as the server says it: it takes only the person out, and
 * everyone else keeps it. Nobody deletes a shared conversation for everyone.
 */
const DELETE: ConversationChange = {
  before: { conversation: LAUNCH.id, deleted: false },
  after: { conversation: LAUNCH.id, deleted: true },
  summary: `Delete "${LAUNCH.title}" from your conversations. Everyone else in it keeps it. You can't undo this.`,
  changes: [
    { label: `"${LAUNCH.title}"`, before: "In your list", after: "Deleted" },
  ],
  affected: {
    summary: "Everyone else keeps it and all its messages",
    count: 1,
    people: [{ name: RAJ.name, email: RAJ.email, effect: "changes" }],
  },
};

const ADD: ConversationChange = {
  before: { conversation: LAUNCH.id, person: ANA.id, member: false },
  after: { conversation: LAUNCH.id, person: ANA.id, member: true },
  summary: `Add ${ANA.name} to "${LAUNCH.title}". They see everything said so far`,
  changes: [{ label: ANA.name, before: "Not in it", after: "In it" }],
  affected: {
    summary: `${ANA.name} joins, and can read everything said in it so far`,
    count: 1,
    people: [{ name: ANA.name, email: ANA.email, effect: "joins" }],
  },
};

const REMOVE: ConversationChange = {
  before: { conversation: LAUNCH.id, person: RAJ.id, member: true },
  after: { conversation: LAUNCH.id, person: RAJ.id, member: false },
  summary: `Take ${RAJ.name} out of "${LAUNCH.title}"`,
  changes: [{ label: RAJ.name, before: "In it", after: "Not in it" }],
  affected: {
    summary: `${RAJ.name} stops seeing it and its new messages`,
    count: 1,
    people: [{ name: RAJ.name, email: RAJ.email, effect: "leaves" }],
  },
};

const ADD_BOT: ConversationChange = {
  before: { conversation: LAUNCH.id, bot: "bot-atlas", member: false },
  after: { conversation: LAUNCH.id, bot: "bot-atlas", member: true },
  summary: `Add Atlas to "${LAUNCH.title}". It reads everything said in it`,
  changes: [{ label: "Atlas", before: "Not in it", after: "In it" }],
};

const ARCHIVE: ConversationChange = {
  before: { conversation: INVOICES.id, archived: false },
  after: { conversation: INVOICES.id, archived: true },
  summary: `Archived "${INVOICES.title}"`,
  changes: [
    { label: `"${INVOICES.title}"`, before: "In your list", after: "Archived" },
  ],
};

const UNARCHIVE: ConversationChange = {
  before: { conversation: INVOICES.id, archived: true },
  after: { conversation: INVOICES.id, archived: false },
  summary: `Unarchived "${INVOICES.title}"`,
  changes: [
    { label: `"${INVOICES.title}"`, before: "Archived", after: "In your list" },
  ],
};

const MOVE_PIN: ConversationChange = {
  before: { conversation: BUDGET.id, pinPosition: 2 },
  after: { conversation: BUDGET.id, pinPosition: 1 },
  summary: `Moved "${BUDGET.title}" above "${OFFSITE.title}" in your pins`,
  changes: [{ label: `"${BUDGET.title}"`, before: "Pin 2", after: "Pin 1" }],
};

/** A subthread Ledger started for work from its main chat, which it drives until taken over. */
export const PRICING = {
  id: "conv-pricing",
  title: "Pricing page draft",
  pinned: false,
  group: false,
  current: false,
  ...ledger,
};

const TAKE_OVER: ConversationChange = {
  before: { conversation: PRICING.id, driver: "bot" },
  after: { conversation: PRICING.id, driver: "person" },
  summary: `Took over "${PRICING.title}" from Ledger`,
  changes: [{ label: "Driver", before: "Bot", after: "You" }],
};

const HAND_BACK: ConversationChange = {
  before: { conversation: PRICING.id, driver: "person" },
  after: { conversation: PRICING.id, driver: "bot" },
  summary: `Handed "${PRICING.title}" back to Ledger`,
  changes: [{ label: "Driver", before: "You", after: "Bot" }],
};

/** The server's sentences for what it refuses (conversation-words.ts, conversations-manage.ts). */
export const NOT_PINNED =
  "That conversation isn't pinned. Pin it first, then move it among your pins.";
export const NOT_STARTER =
  "Only the person who started this conversation can rename it.";
export const DELETE_UNATTENDED =
  "Deleting a conversation can't be undone, so it only happens when you ask for it in a conversation. Nobody asked here, so it wasn't done.";
export const CREATOR_STAYS =
  "The person who started this group cannot leave while others are in it.";

const DELETE_ASKS = "Deleting a conversation asks you every time.";
const ADD_ASKS =
  "Adding someone lets them read everything said in this group so far, so it asks you every time.";
const REVIEW = "You asked to review changes before they happen.";

const ran = (
  call: Omit<ConversationCall, "state" | "result">,
): ConversationCall => ({
  ...call,
  state: "done",
  result: ranResult({ ...call.output, ...(call.change ?? {}) }),
});
const waiting = (
  call: Omit<ConversationCall, "state" | "result">,
): ConversationCall => ({ ...call, state: "waiting" });
const refused = (
  call: Omit<ConversationCall, "state" | "result">,
  reason: string,
): ConversationCall => ({
  ...call,
  state: "refused",
  result: `Refused. ${reason}`,
});

/** A list narrowed by Bot and by three yes-or-no filters, as the server says it narrowed it. */
export const FILTERS = {
  bot: "Ledger",
  unread: true,
  shared: false,
  needsInput: true,
};

export const CONVERSATION_CALLS: ConversationCall[] = [
  // A list narrowed to Ledger's one-to-one conversations that are unread and wait on the person.
  ran({
    id: "call-conversations-filtered",
    scene: "conversations-filtered",
    ask: "Which of my Ledger chats need me and haven't been read?",
    tool: "manage_conversation",
    args: { action: "list", ...FILTERS },
    output: {
      action: "list",
      filters: FILTERS,
      conversations: LISTED.filter((one) => one.id === "conv-budget"),
    },
  }),
  // The list, then a pin made from it.
  ran({
    id: "call-conversations-list",
    scene: "conversations-list",
    ask: "What have I been talking about lately?",
    tool: "manage_conversation",
    args: { action: "list" },
    output: { action: "list", conversations: LISTED },
  }),
  ran({
    id: "call-conversations-pin",
    scene: "conversations-list",
    ask: "Pin the Northwind invoices one.",
    tool: "manage_conversation",
    args: { action: "pin", conversation: "Northwind invoices" },
    change: {
      ...PIN,
      summary: `Pinned "${INVOICES.title}" to the top of your list`,
    },
    output: {
      action: "pin",
      conversation: { ...INVOICES, pinned: true },
    },
  }),

  // A rename: waiting on the person, then made, then one refused in the route's own words.
  waiting({
    id: "call-conversations-rename-waiting",
    scene: "conversations-rename",
    ask: "Call this one Q3 budget, final numbers.",
    tool: "manage_conversation",
    args: { action: "rename", title: "Q3 budget, final numbers" },
    change: RENAME,
    asks: REVIEW,
  }),
  ran({
    id: "call-conversations-rename-done",
    scene: "conversations-rename",
    ask: "Yes.",
    tool: "manage_conversation",
    args: { action: "rename", title: "Q3 budget, final numbers" },
    change: {
      ...RENAME,
      summary: `Renamed this conversation from "Q3 budget review" to "Q3 budget, final numbers"`,
    },
    output: {
      action: "rename",
      conversation: { ...BUDGET, title: "Q3 budget, final numbers" },
    },
  }),
  refused(
    {
      id: "call-conversations-rename-refused",
      scene: "conversations-rename",
      ask: "And rename the launch group to Launch.",
      tool: "manage_conversation",
      args: { action: "rename", conversation: "launch", title: "Launch" },
    },
    NOT_STARTER,
  ),

  // A delete: waiting, asking every time, then made; and one a routine tried, refused.
  waiting({
    id: "call-conversations-delete-waiting",
    scene: "conversations-delete",
    ask: "Delete the launch plan group, we're done with it.",
    tool: "manage_conversation",
    args: { action: "delete", conversation: "launch plan" },
    change: DELETE,
    asks: DELETE_ASKS,
  }),
  ran({
    id: "call-conversations-delete-done",
    scene: "conversations-delete",
    ask: "Allowed.",
    tool: "manage_conversation",
    args: { action: "delete", conversation: "launch plan" },
    change: { ...DELETE, summary: `Deleted "${LAUNCH.title}"` },
    output: { action: "delete", conversation: LAUNCH },
  }),
  refused(
    {
      id: "call-conversations-delete-refused",
      scene: "conversations-delete",
      ask: "(A routine) Clear out old conversations.",
      tool: "manage_conversation",
      args: { action: "delete", conversation: "Offsite venues" },
    },
    DELETE_UNATTENDED,
  ),

  // A group: who is in it, adding someone (waiting, then made), taking someone out, and a refusal.
  ran({
    id: "call-conversations-members",
    scene: "conversations-group",
    ask: "Who's in the launch plan group?",
    tool: "manage_conversation",
    args: { action: "members", conversation: "launch plan" },
    output: {
      action: "members",
      conversation: LAUNCH,
      people: [DANA, RAJ],
    },
  }),
  waiting({
    id: "call-conversations-add-waiting",
    scene: "conversations-group",
    ask: "Add Ana to it.",
    tool: "manage_conversation",
    args: {
      action: "add_person",
      conversation: "launch plan",
      person: "Ana",
    },
    change: ADD,
    asks: ADD_ASKS,
  }),
  ran({
    id: "call-conversations-add-done",
    scene: "conversations-group",
    ask: "Allowed.",
    tool: "manage_conversation",
    args: {
      action: "add_person",
      conversation: "launch plan",
      person: "Ana",
    },
    change: { ...ADD, summary: `Added ${ANA.name} to "${LAUNCH.title}"` },
    output: {
      action: "add_person",
      conversation: LAUNCH,
      people: [DANA, RAJ, ANA],
      person: { name: ANA.name, email: ANA.email },
    },
  }),
  ran({
    id: "call-conversations-remove-done",
    scene: "conversations-group",
    ask: "Take Raj out of it.",
    tool: "manage_conversation",
    args: {
      action: "remove_person",
      conversation: "launch plan",
      person: "Raj",
    },
    change: {
      ...REMOVE,
      summary: `Took ${RAJ.name} out of "${LAUNCH.title}"`,
    },
    output: {
      action: "remove_person",
      conversation: LAUNCH,
      people: [DANA, ANA],
      person: { name: RAJ.name, email: RAJ.email },
    },
  }),
  // Another Bot added to the group, as People in this group's Add a Bot adds one.
  ran({
    id: "call-conversations-add-bot-done",
    scene: "conversations-group",
    ask: "Bring Atlas into it too.",
    tool: "manage_conversation",
    args: { action: "add_bot", conversation: "launch plan", bot: "Atlas" },
    change: {
      ...ADD_BOT,
      summary: `Added Atlas to "${LAUNCH.title}"`,
    },
    output: {
      action: "add_bot",
      conversation: {
        ...LAUNCH,
        botIds: [...LAUNCH.botIds, "bot-atlas"],
        bots: [...LAUNCH.bots, "Atlas"],
      },
      bot: {
        id: "bot-atlas",
        name: "Atlas",
        avatarSeed: "atlas",
        finish: null,
      },
      bots: [
        {
          id: "bot-ledger",
          name: "Ledger",
          avatarSeed: "ledger",
          finish: null,
        },
        { id: "bot-scout", name: "Scout", avatarSeed: "scout", finish: null },
        { id: "bot-atlas", name: "Atlas", avatarSeed: "atlas", finish: null },
      ],
    },
  }),
  refused(
    {
      id: "call-conversations-leave-refused",
      scene: "conversations-group",
      ask: "Actually, I'll leave it.",
      tool: "manage_conversation",
      args: { action: "leave", conversation: "launch plan" },
    },
    CREATOR_STAYS,
  ),

  // Archive, unarchive, and a pin moved up among the pins.
  ran({
    id: "call-conversations-archive",
    scene: "conversations-archive",
    ask: "Archive the invoices one, it's done.",
    tool: "manage_conversation",
    args: { action: "archive", conversation: "Northwind invoices" },
    change: ARCHIVE,
    output: {
      action: "archive",
      conversation: { ...INVOICES, archivedAt: ago(0) },
    },
  }),
  ran({
    id: "call-conversations-unarchive",
    scene: "conversations-archive",
    ask: "Actually, bring it back.",
    tool: "manage_conversation",
    args: { action: "unarchive", conversation: "Northwind invoices" },
    change: UNARCHIVE,
    output: {
      action: "unarchive",
      conversation: { ...INVOICES, archivedAt: null },
    },
  }),
  ran({
    id: "call-conversations-move-pin",
    scene: "conversations-archive",
    ask: "Put the budget pin above the Lisbon one.",
    tool: "manage_conversation",
    args: {
      action: "move_pin",
      conversation: "Q3 budget",
      before: "Offsite venues",
    },
    change: MOVE_PIN,
    output: {
      action: "move_pin",
      conversation: { ...BUDGET, pinned: true },
      conversations: [
        { ...BUDGET, pinned: true, lastMessageAt: null },
        { ...OFFSITE, lastMessageAt: null },
      ].map(({ group: _group, ...rest }) => rest),
    },
  }),
  refused(
    {
      id: "call-conversations-move-pin-refused",
      scene: "conversations-archive",
      ask: "And move the launch one above it.",
      tool: "manage_conversation",
      args: { action: "move_pin", conversation: "launch plan" },
    },
    NOT_PINNED,
  ),
  // The subthreads the person's Bots are driving, as their list's filter shows them; then one of
  // them taken over, then handed back with what to do next.
  ran({
    id: "call-conversations-driven",
    scene: "conversations-driver",
    ask: "Which subthreads are my Bots driving?",
    tool: "manage_conversation",
    args: { action: "list", driver: "bot" },
    output: {
      action: "list",
      filters: { driver: "bot" },
      conversations: [
        {
          ...PRICING,
          lastMessageAt: ago(0.5 * HOUR),
          driver: "bot",
          state: "working",
        },
      ].map(({ group: _group, ...rest }) => rest),
    },
  }),
  ran({
    id: "call-conversations-take-over",
    scene: "conversations-driver",
    ask: "Take over the pricing subthread.",
    tool: "manage_conversation",
    args: { action: "take_over", conversation: "pricing" },
    change: TAKE_OVER,
    output: {
      action: "take_over",
      conversation: PRICING,
      driver: {
        conversationId: PRICING.id,
        driver: "person",
        tookOver: true,
        run: 4,
      },
    },
  }),
  ran({
    id: "call-conversations-hand-back",
    scene: "conversations-driver",
    ask: "Hand it back to Ledger and tell it to send the draft.",
    tool: "manage_conversation",
    args: {
      action: "hand_back",
      conversation: "pricing",
      note: "Send the draft.",
    },
    change: HAND_BACK,
    output: {
      action: "hand_back",
      conversation: PRICING,
      driver: {
        conversationId: PRICING.id,
        driver: "bot",
        tookOver: false,
        run: 5,
      },
    },
  }),
];

/** The approval requests the waiting calls opened, as the approvals API lists them. */
export function conversationWaitingRequests(): unknown[] {
  return CONVERSATION_CALLS.filter((call) => call.state === "waiting").map(
    (call) => ({
      id: `approval-${call.id}`,
      status: "pending",
      createdAt: "2026-12-11T10:00:00.000Z",
      action: {
        botId: "bot-ledger",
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
          reason: call.asks ?? REVIEW,
          closed: call.asks !== REVIEW,
        },
      },
    }),
  );
}
