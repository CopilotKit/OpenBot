/**
 * What Bot Admin's sharing tools answer with (`manage_bot_sharing`, `bot_shared_conversations`): the
 * structured result each tool's output schema describes. Everything a card draws is in it, so the
 * card reads the same live and after a reload. Read tolerantly: a field this app doesn't know is
 * ignored, and a result that isn't one of these is not drawn as one.
 */
import type { ChangeLine } from "./admin-tool-results";
import { type CardBot, cardBotOf } from "./card-bot";

export type SharingLearningRead = { teaches: boolean; benefits: boolean };

/** A Bot's sharing, as `getBotSharing` answers it, read for a card. */
export type SharingRead = {
  shareConversations: boolean;
  shareLearning: boolean;
  conversationAudience: string;
  defaultConversationLevel: string;
  defaultLearning: SharingLearningRead;
  principals: {
    principal: { type: string; id: string };
    name: string | null;
    conversationLevel: string | null;
    learning: SharingLearningRead;
  }[];
};

/** The Bot, with its seed and saved finish where the server sends them (`card-bot.tsx`). */
export type BotRefRead = CardBot;
export type PrincipalRead = { type: string; id: string; name: string };

export type ManageBotSharingResult =
  | { action: "read"; bot: BotRefRead; sharing: SharingRead }
  | {
      action: "update";
      bot: BotRefRead;
      before: SharingRead;
      sharing: SharingRead;
      selfGranted: boolean;
    }
  | {
      action: "set_for";
      bot: BotRefRead;
      principal: PrincipalRead;
      before: SharingRead;
      sharing: SharingRead;
      selfGranted: boolean;
    };

export type SharedConversationRead = {
  id: string;
  title: string;
  startedBy: { id: string; name: string | null };
  lastMessageAt: string | null;
  joined: boolean;
  access: string;
};

export type BotSharedConversationsResult =
  | { action: "list"; bot: BotRefRead; conversations: SharedConversationRead[] }
  | { action: "join"; conversationId: string; title: string; access: string }
  | {
      action: "set_private";
      conversationId: string;
      title: string;
      audience: { private: boolean; shareable: boolean };
    };

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const text = (value: unknown): string | undefined =>
  typeof value === "string" && value.trim() ? value : undefined;
const flag = (value: unknown): boolean => value === true;

function learningOf(value: unknown): SharingLearningRead {
  return isObject(value)
    ? { teaches: flag(value.teaches), benefits: flag(value.benefits) }
    : { teaches: false, benefits: false };
}

function botOf(value: unknown): BotRefRead | undefined {
  if (!isObject(value) || !text(value.id)) return undefined;
  return cardBotOf({ ...value, name: text(value.name) ?? "Your Bot" });
}

/** A Bot's sharing as a card reads it, or undefined when it isn't one. */
export function sharingOf(value: unknown): SharingRead | undefined {
  if (!isObject(value)) return undefined;
  if (
    typeof value.shareConversations !== "boolean" ||
    typeof value.shareLearning !== "boolean"
  )
    return undefined;
  const principals = Array.isArray(value.principals) ? value.principals : [];
  return {
    shareConversations: value.shareConversations,
    shareLearning: value.shareLearning,
    conversationAudience: text(value.conversationAudience) ?? "everyone",
    defaultConversationLevel: text(value.defaultConversationLevel) ?? "read",
    defaultLearning: learningOf(value.defaultLearning),
    principals: principals.flatMap((one) => {
      if (!isObject(one) || !isObject(one.principal)) return [];
      const id = text(one.principal.id);
      if (!id) return [];
      return [
        {
          principal: { type: text(one.principal.type) ?? "user", id },
          name: text(one.name) ?? null,
          conversationLevel: text(one.conversationLevel) ?? null,
          learning: learningOf(one.learning),
        },
      ];
    }),
  };
}

export function manageBotSharingResultOf(
  output: unknown,
): ManageBotSharingResult | null {
  if (!isObject(output)) return null;
  const bot = botOf(output.bot);
  const sharing = sharingOf(output.sharing);
  if (!bot || !sharing) return null;
  if (output.action === "read") return { action: "read", bot, sharing };
  const before = sharingOf(output.before) ?? sharing;
  const selfGranted = flag(output.selfGranted);
  if (output.action === "update")
    return { action: "update", bot, before, sharing, selfGranted };
  if (output.action === "set_for" && isObject(output.principal)) {
    const id = text(output.principal.id);
    if (!id) return null;
    return {
      action: "set_for",
      bot,
      principal: {
        type: text(output.principal.type) ?? "user",
        id,
        name: text(output.principal.name) ?? "Someone",
      },
      before,
      sharing,
      selfGranted,
    };
  }
  return null;
}

function conversationOf(value: unknown): SharedConversationRead | undefined {
  if (!isObject(value)) return undefined;
  const id = text(value.id);
  if (!id) return undefined;
  const startedBy = isObject(value.startedBy) ? value.startedBy : {};
  return {
    id,
    title: text(value.title) ?? "Untitled conversation",
    startedBy: {
      id: text(startedBy.id) ?? "",
      name: text(startedBy.name) ?? null,
    },
    lastMessageAt: text(value.lastMessageAt) ?? null,
    joined: flag(value.joined),
    access: text(value.access) ?? "read",
  };
}

export function botSharedConversationsResultOf(
  output: unknown,
): BotSharedConversationsResult | null {
  if (!isObject(output)) return null;
  if (output.action === "list") {
    const bot = botOf(output.bot);
    if (!bot) return null;
    const rows = Array.isArray(output.conversations)
      ? output.conversations
      : [];
    return {
      action: "list",
      bot,
      conversations: rows.flatMap((row) => {
        const read = conversationOf(row);
        return read ? [read] : [];
      }),
    };
  }
  const conversationId = text(output.conversationId);
  if (!conversationId) return null;
  const title = text(output.title) ?? "Untitled conversation";
  if (output.action === "join")
    return {
      action: "join",
      conversationId,
      title,
      access: text(output.access) ?? "read",
    };
  if (output.action === "set_private" && isObject(output.audience))
    return {
      action: "set_private",
      conversationId,
      title,
      audience: {
        private: flag(output.audience.private),
        shareable: flag(output.audience.shareable),
      },
    };
  return null;
}

/** A conversation level in the screen's words; one the app doesn't know is No access. */
export function levelSaid(level: string | null | undefined): string {
  if (level === "read") return "Read";
  if (level === "read_reply") return "Read & reply";
  return "No access";
}

const onOff = (on: boolean) => (on ? "On" : "Off");
const audienceSaid = (audience: string) =>
  audience === "some" ? "Only some people and teams" : "Everyone with access";
const groupSaid = (everyone: boolean) =>
  everyone ? "Everyone with access" : "Only some people and teams";

/** Someone's own sharing, or what the Bot-wide sharing gives them. */
export function principalSharing(
  sharing: SharingRead,
  principal: { type: string; id: string },
): { level: string; learning: SharingLearningRead } {
  const own = sharing.principals.find(
    (one) =>
      one.principal.type === principal.type &&
      one.principal.id === principal.id,
  );
  const level =
    own?.conversationLevel ??
    (sharing.conversationAudience === "some"
      ? "none"
      : sharing.defaultConversationLevel);
  return {
    level: levelSaid(level),
    learning: own?.learning ?? sharing.defaultLearning,
  };
}

/** What someone does for learning, in a few words. */
export function learningSaid(learning: SharingLearningRead): string {
  if (learning.teaches && learning.benefits) return "Teaches and benefits";
  if (learning.teaches) return "Teaches";
  if (learning.benefits) return "Benefits";
  return "Neither teaches nor benefits";
}

/** The Bot-wide settings that differ between two readings, as before and after lines. */
export function sharingChangeLines(
  before: SharingRead,
  after: SharingRead,
): ChangeLine[] {
  const lines: ChangeLine[] = [];
  const add = (label: string, was: string, now: string) => {
    if (was !== now) lines.push({ label, before: was, after: now });
  };
  add(
    "Share conversations",
    onOff(before.shareConversations),
    onOff(after.shareConversations),
  );
  add(
    "Who can see conversations",
    audienceSaid(before.conversationAudience),
    audienceSaid(after.conversationAudience),
  );
  add(
    "Everyone with access can",
    levelSaid(before.defaultConversationLevel),
    levelSaid(after.defaultConversationLevel),
  );
  add(
    "Share learning",
    onOff(before.shareLearning),
    onOff(after.shareLearning),
  );
  add(
    "Teachers",
    groupSaid(before.defaultLearning.teaches),
    groupSaid(after.defaultLearning.teaches),
  );
  add(
    "Beneficiaries",
    groupSaid(before.defaultLearning.benefits),
    groupSaid(after.defaultLearning.benefits),
  );
  return lines;
}

/** One person's or team's sharing that differs between two readings. */
export function principalChangeLines(
  before: SharingRead,
  after: SharingRead,
  principal: { type: string; id: string },
): ChangeLine[] {
  const was = principalSharing(before, principal);
  const now = principalSharing(after, principal);
  const lines: ChangeLine[] = [];
  if (was.level !== now.level)
    lines.push({
      label: "Shared conversations",
      before: was.level,
      after: now.level,
    });
  const wasLearning = learningSaid(was.learning);
  const nowLearning = learningSaid(now.learning);
  if (wasLearning !== nowLearning)
    lines.push({ label: "Learning", before: wasLearning, after: nowLearning });
  return lines;
}

/** The sentence a card says when the change lets the person who made it read more. */
export const SELF_GRANTED =
  "This lets you see conversations you couldn’t see before. It’s on the audit trail, and the people whose conversations it opens are told.";
