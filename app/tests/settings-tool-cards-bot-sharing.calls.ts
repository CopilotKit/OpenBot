import { ranResult } from "./settings-tool-cards-admin.calls";

/**
 * Bot Admin's sharing tools (`manage_bot_sharing`, `bot_shared_conversations`) as a Bot calls them,
 * with what the server answers: the structured output each tool's output schema describes (the
 * shapes of api/openapi/bot-admin-sharing.yaml: BotSharing, BotSharedConversation,
 * ConversationAudience), a change waiting on the person, and a refusal.
 */

type ChangeRow = { label: string; before: string | null; after: string | null };

export type SharingCall = {
  id: string;
  ask: string;
  tool: "manage_bot_sharing" | "bot_shared_conversations";
  args: Record<string, unknown>;
  state: "waiting" | "done" | "refused";
  result?: string;
  change?: {
    summary: string;
    before?: unknown;
    after?: unknown;
    changes?: ChangeRow[];
    affected?: {
      summary: string;
      count: number;
      people: { name: string; email: string; effect?: string }[];
    };
  };
};

export const ATLAS = { id: "bot-atlas", name: "Atlas" };
export const SALES = { type: "team", id: "team-sales", name: "Sales" };
export const RAJ = { type: "user", id: "user-raj", name: "Raj Patel" };

/** A Bot's sharing as getBotSharing answers it: off, Read for everyone with access, as it starts. */
export const OFF = {
  botId: ATLAS.id,
  shareConversations: false,
  shareLearning: false,
  conversationAudience: "everyone",
  defaultConversationLevel: "read",
  defaultLearning: { teaches: true, benefits: true },
  principals: [],
};
export const ON = { ...OFF, shareConversations: true };
const RAJ_NONE = {
  ...ON,
  principals: [
    {
      principal: { type: "user", id: RAJ.id },
      name: RAJ.name,
      conversationLevel: "none",
      learning: { teaches: true, benefits: true },
    },
  ],
};

const TURN_ON = {
  bot: ATLAS,
  summary: "Turn on Share conversations for Atlas",
  before: OFF,
  after: ON,
  affected: {
    summary:
      "Everyone Atlas is shared with can read the shared conversations started with it from now on",
    count: 2,
    people: [
      {
        name: "Raj Patel",
        email: "raj.patel@northwind.example",
        effect: "gains",
      },
      {
        name: "Dana Whitfield",
        email: "dana.whitfield@northwind.example",
        effect: "gains",
      },
    ],
  },
};

/** The approval requests the waiting calls opened, as the approvals API lists them. */
export function waitingRequests(): unknown[] {
  return CALLS.filter((call) => call.state === "waiting").map((call) => ({
    id: `approval-${call.id}`,
    status: "pending",
    createdAt: "2026-12-16T10:00:00.000Z",
    action: {
      botId: ATLAS.id,
      toolRef: `openbot-settings/${call.tool}`,
      effect: "write",
      scope: "openbot-settings",
      threadId: "thread-sharing",
      toolCallId: call.id,
      args: call.args,
      target: { change: call.change },
      policy: {
        behaviour: "ask",
        source: "safety",
        reason:
          "Changing who can see a Bot's conversations widens access, so it asks you every time.",
        closed: true,
      },
    },
  }));
}

export const CALLS: SharingCall[] = [
  {
    id: "call-sharing-read",
    ask: "How is Atlas shared?",
    tool: "manage_bot_sharing",
    args: { action: "read", botId: ATLAS.id },
    state: "done",
    result: ranResult({ action: "read", bot: ATLAS, sharing: OFF }),
  },
  {
    id: "call-sharing-update-waiting",
    ask: "Let people see each other's conversations with Atlas.",
    tool: "manage_bot_sharing",
    args: { action: "update", botId: ATLAS.id, shareConversations: true },
    state: "waiting",
    change: TURN_ON,
  },
  {
    id: "call-sharing-update-done",
    ask: "Let people see each other's conversations with Atlas.",
    tool: "manage_bot_sharing",
    args: { action: "update", botId: ATLAS.id, shareConversations: true },
    state: "done",
    result: ranResult({
      ...TURN_ON,
      action: "update",
      bot: ATLAS,
      sharing: ON,
      selfGranted: true,
      summary: "Turned on Share conversations for Atlas",
    }),
  },
  {
    id: "call-sharing-set-for-done",
    ask: "Raj shouldn't see Atlas's conversations.",
    tool: "manage_bot_sharing",
    args: {
      action: "set_for",
      botId: ATLAS.id,
      principal: { type: "user", id: RAJ.id },
      conversationLevel: "none",
    },
    state: "done",
    result: ranResult({
      action: "set_for",
      bot: ATLAS,
      principal: RAJ,
      before: ON,
      sharing: RAJ_NONE,
      selfGranted: false,
      summary: "Raj Patel: No access to Atlas's shared conversations",
    }),
  },
  {
    id: "call-sharing-refused",
    ask: "Share Atlas's learning.",
    tool: "manage_bot_sharing",
    args: { action: "update", botId: ATLAS.id, shareLearning: true },
    state: "refused",
    result:
      "Refused. Only Atlas's owner, a Bot admin of it, or an admin can change its sharing.",
  },
  {
    id: "call-shared-list",
    ask: "Which of Atlas's conversations can I see?",
    tool: "bot_shared_conversations",
    args: { action: "list", botId: ATLAS.id },
    state: "done",
    result: ranResult({
      action: "list",
      bot: ATLAS,
      conversations: [
        {
          id: "conv-q3",
          title: "Q3 freight forecast",
          startedBy: { id: "user-dana", name: "Dana Whitfield" },
          lastMessageAt: "2026-12-16T09:30:00.000Z",
          joined: false,
          access: "read_reply",
        },
        {
          id: "conv-carriers",
          title: "Carrier rate review",
          startedBy: { id: "user-ana", name: "Ana Souza" },
          lastMessageAt: "2026-12-15T16:05:00.000Z",
          joined: true,
          access: "read",
        },
      ],
    }),
  },
  {
    id: "call-shared-join",
    ask: "Join the Q3 forecast one.",
    tool: "bot_shared_conversations",
    args: { action: "join", conversationId: "conv-q3" },
    state: "done",
    result: ranResult({
      action: "join",
      conversationId: "conv-q3",
      title: "Q3 freight forecast",
      access: "read_reply",
    }),
  },
  {
    id: "call-shared-private",
    ask: "Keep my budget chat with Atlas private.",
    tool: "bot_shared_conversations",
    args: {
      action: "set_private",
      conversationId: "conv-budget",
      private: true,
    },
    state: "done",
    result: ranResult({
      action: "set_private",
      conversationId: "conv-budget",
      title: "Budget follow-up",
      audience: { private: true, shareable: true },
    }),
  },
];
