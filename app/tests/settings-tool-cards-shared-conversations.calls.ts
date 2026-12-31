import { ranResult } from "./settings-tool-cards-admin.calls";

/**
 * `manage_shared_conversation`'s calls, and the Shared conversations switch on
 * `update_organization_settings` and `get_organization_settings`, with what the server answers for
 * each: a change waiting on the person (an approval whose target carries the tool's preview), a
 * change that ran (the tool's structured output, as the server writes it for the model), and one
 * refused (the refusal marker and the server's sentence). Every summary, change row, who-it-reaches
 * line and refusal is the server's own, word for word (shared-conversations-manage.ts and
 * admin-organization-settings.ts on the server), so the fakes match what a Bot really gets back.
 */

export type SharedScene =
  | "shared-start"
  | "shared-people"
  | "shared-bots"
  | "shared-asker"
  | "shared-owner"
  | "shared-switch";

type ChangeRow = { label: string; before: string | null; after: string | null };

export type SharedChange = {
  before: unknown;
  after: unknown;
  summary: string;
  changes: ChangeRow[];
  affected?: {
    summary: string;
    count: number;
    people: { name: string; email: string; effect?: string }[];
  };
  bot?: { id: string; name: string };
};

export type SharedCall = {
  id: string;
  scene: SharedScene;
  ask: string;
  tool:
    | "manage_shared_conversation"
    | "update_organization_settings"
    | "get_organization_settings";
  args: Record<string, unknown>;
  /** The preview while it waits. */
  change?: SharedChange;
  state: "waiting" | "done" | "refused";
  result?: string;
  /** Why a waiting call asks, as the approval says it (the tool's `askReason`). */
  asks?: string;
};

/* The server's sentences (shared-conversations-manage.ts, approvals/unattended.ts). */
export const START_ASKS =
  "Everyone you add can read everything said in a shared conversation and ask its Bots, so starting one asks you every time.";
export const ADD_ASKS =
  "Adding someone lets them read everything said in this conversation so far and ask its Bots, so it asks you every time.";
export const APPROVE_ASKS =
  "Allowing or denying what a Bot is waiting on is your decision, so it asks you every time.";
export const MAKE_OWNER_ASKS =
  "Making someone else the owner gives them the say over who is in this conversation, and you can't take it back yourself, so it asks you every time.";
const NOT_ANOTHER_WAY =
  "Your Bot won't try it another way, through OpenBot's screens or anything else, so ask for it in a conversation.";
export const START_UNATTENDED = `Starting a shared conversation lets other people read it and ask its Bots, so it only happens when you ask for it in a conversation. Nobody asked here, so it wasn't done. ${NOT_ANOTHER_WAY}`;
export const NOT_ITS_OWN =
  "A Bot can't allow an action it is waiting on itself: that's the person's decision. Ask them to press Allow or Deny on its card.";
export const SHARED_REFUSAL = {
  notStarter: "Only the owner of this conversation can take others out of it.",
  handOverOwnerOnly:
    "Only the owner of this conversation can make someone else the owner.",
  lastBot: "A conversation needs at least one Bot.",
  personUnavailable: "Somebody you named can't join shared conversations yet.",
  onlyAskerStop: "Only the person who asked the Bot can stop it.",
};
const REVIEW = "You asked to review changes before they happen.";

export const ANA = {
  id: "user-ana",
  name: "Ana Souza",
  email: "ana.souza@northwind.example",
};
export const RAJ = {
  id: "user-raj",
  name: "Raj Patel",
  email: "raj.patel@northwind.example",
};
export const DANA = {
  id: "user-dana",
  name: "Dana Whitfield",
  email: "dana.whitfield@northwind.example",
};
const ATLAS = { id: "bot-atlas", name: "Atlas" };
const SCOUT = { id: "bot-scout", name: "Scout" };

/** The shared conversation, as the tool says it: its title is the server's own for an unnamed one. */
const ID = "conv-shared";
const TITLE = "Shared conversation with Atlas";
const QUOTED = `"${TITLE}"`;
const conversation = (people: (typeof ANA)[], bots = [ATLAS]) => ({
  id: ID,
  title: TITLE,
  botIds: bots.map((bot) => bot.id),
  bots: bots.map((bot) => bot.name),
  people,
});

const refused = (
  call: Omit<SharedCall, "state" | "result">,
  sentence: string,
): SharedCall => ({
  ...call,
  state: "refused",
  result: `Refused. ${sentence}`,
});

/** A change that ran: the tool's own fields, then the change the framework puts beside them. */
const ran = (
  call: Omit<SharedCall, "state" | "result">,
  output: Record<string, unknown>,
  change: SharedChange,
): SharedCall => ({
  ...call,
  state: "done",
  result: ranResult({ ...output, ...change }),
});

const START_PREVIEW: SharedChange = {
  before: { shared: false },
  after: {
    shared: true,
    bots: [ATLAS.id],
    people: [RAJ.id],
    startedFrom: "conv-budget",
  },
  summary:
    "Start a shared conversation with Raj Patel and Atlas. It starts empty, and nothing is copied into it",
  changes: [
    { label: "Bots", before: null, after: "Atlas" },
    { label: "People", before: null, after: "Raj Patel" },
  ],
  affected: {
    summary: "Raj Patel can read everything said in it and ask its Bots",
    count: 1,
    people: [{ name: RAJ.name, email: RAJ.email, effect: "joins" }],
  },
};

const ADD_PREVIEW: SharedChange = {
  before: { conversation: ID, person: DANA.id, member: false },
  after: { conversation: ID, person: DANA.id, member: true },
  summary: `Add Dana Whitfield to ${QUOTED}. They see everything said so far and can ask its Bots`,
  changes: [{ label: "Dana Whitfield", before: "Not in it", after: "In it" }],
  affected: {
    summary: "Dana Whitfield joins, and can read everything said in it so far",
    count: 1,
    people: [{ name: DANA.name, email: DANA.email, effect: "joins" }],
  },
};

const APPROVE_PREVIEW: SharedChange = {
  before: { conversation: ID, approval: "approval-held", decision: null },
  after: { conversation: ID, approval: "approval-held", decision: "allow" },
  summary: "Allow Atlas to send email, this once",
  changes: [
    {
      label: "Atlas would send email",
      before: "Waiting on you",
      after: "Allowed once",
    },
  ],
};

/** Somebody invited to the organization who hasn't joined it yet, added by their address. */
const LENA_EMAIL = "lena.koch@northwind.example";
const PENDING_PREVIEW: SharedChange = {
  before: { conversation: ID, person: LENA_EMAIL, member: false },
  after: { conversation: ID, person: LENA_EMAIL, pending: true },
  summary: `Add ${LENA_EMAIL} to ${QUOTED}. They haven't joined the organization yet, so they join it when they first sign in, and then see everything said so far and can ask its Bots`,
  changes: [
    {
      label: LENA_EMAIL,
      before: "Not in it",
      after: "Joins when they sign in",
    },
  ],
  affected: {
    summary: `${LENA_EMAIL} joins when they first sign in, and can then read everything said in it`,
    count: 1,
    people: [{ name: LENA_EMAIL, email: LENA_EMAIL, effect: "joins" }],
  },
};

const OWNER_PREVIEW: SharedChange = {
  before: { conversation: ID, owner: ANA.id },
  after: { conversation: ID, owner: RAJ.id },
  summary: `Make Raj Patel the owner of ${QUOTED}. They decide who is in it, and you can leave`,
  changes: [{ label: "Owner", before: "Ana Souza", after: "Raj Patel" }],
  affected: {
    summary: `Raj Patel owns ${QUOTED}, and takes others out of it`,
    count: 1,
    people: [{ name: RAJ.name, email: RAJ.email, effect: "changes" }],
  },
};

const SWITCH_PREVIEW: SharedChange = {
  before: { sharedConversations: true },
  after: { sharedConversations: false },
  summary: "Shared conversations: Off",
  changes: [{ label: "Shared conversations", before: "On", after: "Off" }],
  affected: {
    summary: "Everyone in Northwind Freight (14 people)",
    count: 14,
    people: [
      { name: ANA.name, email: ANA.email },
      { name: RAJ.name, email: RAJ.email },
    ],
  },
};

/** One person added: the answer openbot-notes-in-results.test.tsx draws for this tool too. */
export const ADDED_RESULT = ranResult({
  action: "add_person",
  conversation: conversation([ANA, RAJ]),
  people: [ANA, RAJ, DANA],
  person: DANA,
  ...ADD_PREVIEW,
  summary: `Added Dana Whitfield to ${QUOTED}`,
});

export const SHARED_CALLS: SharedCall[] = [
  // Start: asked every time, with who joins; then the new conversation; refused in a routine.
  {
    id: "call-start-waiting",
    scene: "shared-start",
    ask: "Start a shared conversation with Raj and Atlas.",
    tool: "manage_shared_conversation",
    args: { action: "start", bots: ["Atlas"], people: [RAJ.email] },
    change: START_PREVIEW,
    state: "waiting",
    asks: START_ASKS,
  },
  ran(
    {
      id: "call-start-done",
      scene: "shared-start",
      ask: "Start a shared conversation with Raj and Atlas.",
      tool: "manage_shared_conversation",
      args: { action: "start", bots: ["Atlas"], people: [RAJ.email] },
    },
    { action: "start", conversation: conversation([ANA, RAJ]) },
    {
      ...START_PREVIEW,
      summary: "Started a shared conversation with Raj Patel and Atlas",
    },
  ),
  refused(
    {
      id: "call-start-refused",
      scene: "shared-start",
      ask: "Every Monday, start a shared conversation with Atlas.",
      tool: "manage_shared_conversation",
      args: { action: "start", bots: ["Atlas"] },
    },
    START_UNATTENDED,
  ),

  // People: adding asks every time; added; the starter takes someone out; refusals in the route's words.
  {
    id: "call-add-waiting",
    scene: "shared-people",
    ask: "Add Dana.",
    tool: "manage_shared_conversation",
    args: { action: "add_person", person: DANA.email },
    change: ADD_PREVIEW,
    state: "waiting",
    asks: ADD_ASKS,
  },
  {
    id: "call-add-done",
    scene: "shared-people",
    ask: "Add Dana.",
    tool: "manage_shared_conversation",
    args: { action: "add_person", person: DANA.email },
    state: "done",
    result: ADDED_RESULT,
  },
  ran(
    {
      id: "call-remove-done",
      scene: "shared-people",
      ask: "Take Raj out.",
      tool: "manage_shared_conversation",
      args: { action: "remove_person", person: "Raj" },
    },
    {
      action: "remove_person",
      conversation: conversation([ANA, RAJ, DANA]),
      people: [ANA, DANA],
      person: RAJ,
    },
    {
      before: { conversation: ID, person: RAJ.id, member: true },
      after: { conversation: ID, person: RAJ.id, member: false },
      summary: `Took Raj Patel out of ${QUOTED}`,
      changes: [{ label: "Raj Patel", before: "In it", after: "Not in it" }],
      affected: {
        summary: "Raj Patel stops seeing it and its new messages",
        count: 1,
        people: [{ name: RAJ.name, email: RAJ.email, effect: "leaves" }],
      },
    },
  ),
  refused(
    {
      id: "call-remove-refused",
      scene: "shared-people",
      ask: "Take Ana out.",
      tool: "manage_shared_conversation",
      args: { action: "remove_person", person: "Ana" },
    },
    SHARED_REFUSAL.notStarter,
  ),
  refused(
    {
      id: "call-add-refused",
      scene: "shared-people",
      ask: "Add Lena.",
      tool: "manage_shared_conversation",
      args: { action: "add_person", person: "lena.koch@northwind.example" },
    },
    SHARED_REFUSAL.personUnavailable,
  ),

  // Bots: one added, who can ask it now; never the last one out.
  ran(
    {
      id: "call-add-bot-done",
      scene: "shared-bots",
      ask: "Bring Scout in.",
      tool: "manage_shared_conversation",
      args: { action: "add_bot", bot: "Scout" },
    },
    {
      action: "add_bot",
      conversation: conversation([ANA, RAJ, DANA]),
      bots: [ATLAS, SCOUT],
      bot: SCOUT,
    },
    {
      before: { conversation: ID, bot: SCOUT.id, member: false },
      after: { conversation: ID, bot: SCOUT.id, member: true },
      summary: `Added Scout to ${QUOTED}`,
      changes: [{ label: "Scout", before: "Not in it", after: "In it" }],
      bot: SCOUT,
      affected: {
        summary: `Everyone in ${QUOTED} can ask Scout`,
        count: 2,
        people: [
          { name: RAJ.name, email: RAJ.email, effect: "gains" },
          { name: DANA.name, email: DANA.email, effect: "gains" },
        ],
      },
    },
  ),
  refused(
    {
      id: "call-remove-bot-refused",
      scene: "shared-bots",
      ask: "Take Atlas out.",
      tool: "manage_shared_conversation",
      args: { action: "remove_bot", bot: "Atlas" },
    },
    SHARED_REFUSAL.lastBot,
  ),

  // Only the person who asked: stop, answer, allow; anyone else, and the Bot itself, refused.
  ran(
    {
      id: "call-stop-done",
      scene: "shared-asker",
      ask: "Stop Atlas.",
      tool: "manage_shared_conversation",
      args: { action: "stop" },
    },
    {
      action: "stop",
      conversation: conversation([ANA, RAJ]),
      stopped: {
        messageId: "msg-weekly:bot-atlas",
        botId: ATLAS.id,
        botName: ATLAS.name,
      },
    },
    {
      before: {
        conversation: ID,
        turn: "msg-weekly:bot-atlas",
        stopped: false,
      },
      after: { conversation: ID, turn: "msg-weekly:bot-atlas", stopped: true },
      summary: `Stopped Atlas's reply in ${QUOTED}`,
      changes: [{ label: "Atlas", before: "Answering", after: "Stopped" }],
    },
  ),
  refused(
    {
      id: "call-stop-refused",
      scene: "shared-asker",
      ask: "Stop Atlas.",
      tool: "manage_shared_conversation",
      args: { action: "stop", turn: "Atlas" },
    },
    SHARED_REFUSAL.onlyAskerStop,
  ),
  ran(
    {
      id: "call-answer-done",
      scene: "shared-asker",
      ask: "Tell Atlas Q3.",
      tool: "manage_shared_conversation",
      args: { action: "answer", question: "quarter", response: "Q3" },
    },
    {
      action: "answer",
      conversation: conversation([ANA, RAJ]),
      question: {
        id: "question-quarter",
        botId: ATLAS.id,
        botName: ATLAS.name,
        question: "Which quarter should the report cover?",
      },
      answered: true,
    },
    {
      before: {
        conversation: ID,
        question: "question-quarter",
        answered: false,
      },
      after: {
        conversation: ID,
        question: "question-quarter",
        answered: true,
        response: "Q3",
      },
      summary: 'Answered Atlas: "Q3"',
      changes: [
        {
          label: "Which quarter should the report cover?",
          before: null,
          after: "Q3",
        },
      ],
    },
  ),
  {
    id: "call-approve-waiting",
    scene: "shared-asker",
    ask: "Let Atlas send it.",
    tool: "manage_shared_conversation",
    args: { action: "approve", approval: "Atlas", decision: "allow" },
    change: APPROVE_PREVIEW,
    state: "waiting",
    asks: APPROVE_ASKS,
  },
  ran(
    {
      id: "call-approve-done",
      scene: "shared-asker",
      ask: "Let Atlas send it.",
      tool: "manage_shared_conversation",
      args: { action: "approve", approval: "Atlas", decision: "allow" },
    },
    {
      action: "approve",
      conversation: conversation([ANA, RAJ]),
      approval: {
        id: "approval-held",
        botId: ATLAS.id,
        botName: ATLAS.name,
        summary: "Atlas would send email",
        status: "approved",
      },
    },
    { ...APPROVE_PREVIEW, summary: "Allowed Atlas to send email, this once" },
  ),
  ran(
    {
      id: "call-deny-done",
      scene: "shared-asker",
      ask: "Don't let Atlas send it.",
      tool: "manage_shared_conversation",
      args: { action: "approve", approval: "Atlas", decision: "deny" },
    },
    {
      action: "approve",
      conversation: conversation([ANA, RAJ]),
      approval: {
        id: "approval-held",
        botId: ATLAS.id,
        botName: ATLAS.name,
        summary: "Atlas would send email",
        status: "denied",
      },
    },
    {
      before: { conversation: ID, approval: "approval-held", decision: null },
      after: { conversation: ID, approval: "approval-held", decision: "deny" },
      summary: "Denied Atlas: it won't send email",
      changes: [
        {
          label: "Atlas would send email",
          before: "Waiting on you",
          after: "Denied",
        },
      ],
    },
  ),
  refused(
    {
      id: "call-approve-refused",
      scene: "shared-asker",
      ask: "Allow it yourself.",
      tool: "manage_shared_conversation",
      args: { action: "approve", decision: "allow" },
    },
    NOT_ITS_OWN,
  ),

  // Somebody who hasn't joined yet, added as pending; then the owner hands it over.
  {
    id: "call-add-pending-waiting",
    scene: "shared-owner",
    ask: "Add Lena, she starts Monday.",
    tool: "manage_shared_conversation",
    args: { action: "add_person", person: LENA_EMAIL },
    change: PENDING_PREVIEW,
    state: "waiting",
    asks: ADD_ASKS,
  },
  ran(
    {
      id: "call-add-pending-done",
      scene: "shared-owner",
      ask: "Add Lena, she starts Monday.",
      tool: "manage_shared_conversation",
      args: { action: "add_person", person: LENA_EMAIL },
    },
    {
      action: "add_person",
      conversation: conversation([ANA, RAJ]),
      people: [
        { ...ANA, owner: true },
        RAJ,
        {
          id: "pending_lena",
          name: LENA_EMAIL,
          email: LENA_EMAIL,
          status: "pending",
        },
      ],
      person: {
        id: "pending_lena",
        name: LENA_EMAIL,
        email: LENA_EMAIL,
        status: "pending",
      },
    },
    {
      ...PENDING_PREVIEW,
      summary: `Added ${LENA_EMAIL} to ${QUOTED}. They join when they first sign in`,
    },
  ),
  {
    id: "call-owner-waiting",
    scene: "shared-owner",
    ask: "Make Raj the owner, I'm off next month.",
    tool: "manage_shared_conversation",
    args: { action: "make_owner", person: "Raj" },
    change: OWNER_PREVIEW,
    state: "waiting",
    asks: MAKE_OWNER_ASKS,
  },
  ran(
    {
      id: "call-owner-done",
      scene: "shared-owner",
      ask: "Make Raj the owner, I'm off next month.",
      tool: "manage_shared_conversation",
      args: { action: "make_owner", person: "Raj" },
    },
    {
      action: "make_owner",
      conversation: conversation([ANA, RAJ]),
      people: [ANA, { ...RAJ, owner: true }],
      person: RAJ,
      previousOwner: ANA,
    },
    {
      ...OWNER_PREVIEW,
      summary: `Made Raj Patel the owner of ${QUOTED}`,
    },
  ),
  refused(
    {
      id: "call-owner-refused",
      scene: "shared-owner",
      ask: "Make me the owner.",
      tool: "manage_shared_conversation",
      args: { action: "make_owner", person: "Dana" },
    },
    SHARED_REFUSAL.handOverOwnerOnly,
  ),

  // The organization's switch: read, a change waiting with its before and after, then made.
  {
    id: "call-switch-read",
    scene: "shared-switch",
    ask: "Are shared conversations on for us?",
    tool: "get_organization_settings",
    args: {},
    state: "done",
    result: ranResult({
      organization: { id: "org-northwind", name: "Northwind Freight" },
      settings: {
        ssoRequired: false,
        actionRecording: true,
        inactiveComputerDays: 14,
        skillSharing: false,
        checkInsPerDay: 24,
        apps: "open",
        modelAllowlist: { enabled: false, models: [] },
        appAllowlist: { enabled: false, apps: [] },
        sharedConversations: true,
      },
      permissions: [],
      approvals: null,
      boundaries:
        "Boundaries, what no Bot in the organization may ever do, aren't among these settings: manage_boundaries lists and changes them (how_do_i names it).",
      whatIf: "",
    }),
  },
  {
    id: "call-switch-waiting",
    scene: "shared-switch",
    ask: "Turn shared conversations off for everyone.",
    tool: "update_organization_settings",
    args: { settings: { sharedConversations: false } },
    change: SWITCH_PREVIEW,
    state: "waiting",
  },
  {
    id: "call-switch-done",
    scene: "shared-switch",
    ask: "Turn shared conversations off for everyone.",
    tool: "update_organization_settings",
    args: { settings: { sharedConversations: false } },
    state: "done",
    result: ranResult({
      kind: "organization_settings",
      organization: "Northwind Freight",
      screens: [{ label: "Organization", path: "/settings/organization" }],
      ...SWITCH_PREVIEW,
    }),
  },
];

/** The approval requests the waiting calls opened, as the approvals API lists them. */
export function sharedWaitingRequests(): unknown[] {
  return SHARED_CALLS.filter((call) => call.state === "waiting").map(
    (call) => ({
      id: `approval-${call.id}`,
      status: "pending",
      createdAt: "2026-12-15T10:00:00.000Z",
      action: {
        botId: ATLAS.id,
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
          closed: call.asks !== undefined,
        },
      },
    }),
  );
}
