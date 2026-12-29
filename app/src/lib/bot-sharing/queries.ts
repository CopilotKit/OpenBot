import { type QueryClient, queryOptions } from "@tanstack/react-query";
import {
  getBotSharing,
  listBotSharedConversations,
} from "@/lib/api/generated/bot-sharing/bot-sharing";
import type {
  BotSharedConversation,
  BotSharing,
  BotSharingPrincipal,
  SharingLearning,
} from "@/lib/api/generated/model";
import { organizationId } from "@/lib/api/request";
import { ClientError } from "@/lib/client";
import { inBackground } from "@/lib/in-background";
import { queryClient } from "@/query-client";

/**
 * Bot Admin, sharing (slice 6): whether a Bot shares its conversations and what it learns with the
 * people it is shared with, at which level, and the shared conversations it shares with the person
 * reading. Every read here is offered only where getDeployment says `botAdmin` (`useBotAdmin`); the
 * screens ask nothing outside it.
 */

/** A Bot's sharing: the API's `BotSharing`. */
export type BotSharingState = BotSharing;
export type SharingPrincipal = BotSharingPrincipal;
export type SharedConversationRow = BotSharedConversation;

/** A person's or team's conversation level, as the API names it. */
export type ConversationLevel = "none" | "read" | "read_reply";

/** Someone a Bot is shared with, a sharing row is drawn for: a person or a team. */
export type SharingAudienceMember = {
  principal: { type: "user" | "team"; id: string };
  name: string;
  /** A line under the name: a person's address, or a team's size. */
  detail?: string;
};

export const botSharingKeys = {
  all: ["bot-sharing"] as const,
  detail: (botId: string) => ["bot-sharing", "detail", botId] as const,
  sharedConversations: (botId: string) =>
    ["bot-sharing", "shared-conversations", botId] as const,
};

/** The server's code when Bot Admin isn't offered to the caller (any more). */
export const BOT_ADMIN_OFF = "BOT_ADMIN_OFF";

/** The key of the read `useBotAdmin` draws from, every organization's. */
const BOT_ADMIN_READ = ["deployment", "bot-admin"] as const;

/**
 * A sharing call refused as Bot Admin isn't offered here: the offer changed since the screen read
 * it, so `useBotAdmin` reads it again and every Bot Admin screen closes behind it. Any other error
 * is left to its caller. Returns whether it was that refusal.
 */
export function noteBotAdminOff(
  queryClient: QueryClient,
  error: unknown,
): boolean {
  if (
    !(error instanceof ClientError) ||
    error.status !== 403 ||
    error.code !== BOT_ADMIN_OFF
  )
    return false;
  inBackground(queryClient.invalidateQueries({ queryKey: BOT_ADMIN_READ }));
  return true;
}

/** Whether a refusal is the server saying this isn't the caller's to see: an answer, not a fault. */
function refusedAsNotYours(error: unknown): boolean {
  noteBotAdminOff(queryClient, error);
  return error instanceof ClientError && error.status === 403;
}

/**
 * A Bot's sharing, or null when the server says the caller may not manage it (403: not its owner,
 * a Bot admin of it or an organization admin, or Bot admin isn't offered). Who may manage is the
 * server's to decide, so the cards show for exactly the people it answers.
 */
export function botSharingQueryOptions(botId: string) {
  return queryOptions({
    queryKey: botSharingKeys.detail(botId),
    queryFn: async ({ signal }): Promise<BotSharingState | null> => {
      try {
        return await getBotSharing(organizationId(), botId, {
          signal,
          fallback: "Couldn't load this Bot's sharing. Try again in a moment.",
        });
      } catch (error) {
        if (refusedAsNotYours(error)) return null;
        throw error;
      }
    },
  });
}

/** How many shared conversations one page asks for. */
const SHARED_PAGE = 50;

/**
 * The shared conversations a Bot shares with the caller, newest first, every page to the end. None
 * when it shares none with them; a refusal as Bot admin isn't offered is none too.
 */
export function botSharedConversationsQueryOptions(botId: string) {
  return queryOptions({
    queryKey: botSharingKeys.sharedConversations(botId),
    queryFn: async ({ signal }): Promise<SharedConversationRow[]> => {
      const rows: SharedConversationRow[] = [];
      const seen = new Set<string>();
      let cursor: string | undefined;
      try {
        do {
          const page = await listBotSharedConversations(
            organizationId(),
            botId,
            { limit: SHARED_PAGE, ...(cursor ? { cursor } : {}) },
            {
              signal,
              fallback:
                "Couldn't load the conversations this Bot shares with you.",
            },
          );
          rows.push(...page.conversations);
          if (cursor) seen.add(cursor);
          cursor = page.nextCursor ?? undefined;
        } while (cursor && !seen.has(cursor));
      } catch (error) {
        if (refusedAsNotYours(error)) return [];
        throw error;
      }
      return rows;
    },
  });
}

/** A level the app doesn't know reads as no access, as the spec says. */
export function levelOf(value: string | null | undefined): ConversationLevel {
  return value === "read" || value === "read_reply" ? value : "none";
}

/** Someone's own sharing on the Bot, when they have one. */
export function principalOf(
  sharing: BotSharingState,
  principal: { type: string; id: string },
): SharingPrincipal | undefined {
  return sharing.principals.find(
    (one) =>
      one.principal.type === principal.type &&
      one.principal.id === principal.id,
  );
}

/**
 * Someone's conversation level as it stands: their own, or with none of their own the Bot-wide
 * one when it applies to everyone with access, and no access when it applies only to some.
 */
export function conversationLevelFor(
  sharing: BotSharingState,
  principal: { type: string; id: string },
): ConversationLevel {
  const own = principalOf(sharing, principal)?.conversationLevel;
  if (own !== null && own !== undefined) return levelOf(own);
  return sharing.conversationAudience === "some"
    ? "none"
    : levelOf(sharing.defaultConversationLevel);
}

/** Someone's learning as it stands: their own, or the Bot-wide one. */
export function learningFor(
  sharing: BotSharingState,
  principal: { type: string; id: string },
): SharingLearning {
  return principalOf(sharing, principal)?.learning ?? sharing.defaultLearning;
}
