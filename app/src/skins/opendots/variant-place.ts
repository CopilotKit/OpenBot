import { useQuery } from "@tanstack/react-query";
import { useRouterState } from "@tanstack/react-router";
import { useSkinPageTitle } from "@/components/redesign-shell/head-slot";
import { inSettings } from "@/components/settings-frame/places";
import { agentListQueryOptions } from "@/lib/agents/queries";
import { conversationTitle } from "@/lib/channels/label";
import { leadBotOf } from "@/lib/channels/lead";
import { type AgentChannel, channelQueryOptions } from "@/lib/channels/queries";
import { botName, parsePlace } from "./place";

/**
 * Where the page inside OpenDots' variant is, for its top bar: the breadcrumb (the Bot's name, then
 * the subthread's title or the Bot page's tab), the one Bot the page is about, and whether it is that
 * Bot's empty chat, where OpenDots draws its coworker persona.
 *
 * In the new design a Bot's conversations are its main chat and the subthreads started from it, so
 * the Bot is the conversation's lead Bot (as the new design's own list scope reads it) and the
 * subthread's title is the last crumb. Read from the URL and the caches the page fills itself, so the
 * bar asks the server nothing the page did not.
 */
export type DotsPlace = {
  /** What the page sits under, the breadcrumb's first crumb: Bots for a Bot's place, Settings for a settings page, else none. */
  trail?: string;
  /** The page's name: a Bot's name on its chats and pages, else the page's own title. */
  label: string;
  /** The subthread's title, or a Bot page's tab. */
  detail?: string;
  /** The one Bot the page is about, or undefined. */
  botId?: string;
  /** The conversation on screen, or undefined. */
  channelId?: string;
  /** The Bot's empty chat: OpenDots' coworker home. */
  coworkerHome: boolean;
};

/** The Bot a conversation belongs to: the main chat's, a subthread's lead, or a one-Bot chat's. */
export function leadBot(channel: AgentChannel | undefined): string | undefined {
  if (!channel) return undefined;
  const lead = leadBotOf(channel.agentIds);
  if (channel.main || channel.originConversationId) return lead;
  return channel.agentIds.length === 1 ? lead : undefined;
}

/** The last crumb for a conversation: a subthread's (or any other chat's) title, never a main chat's. */
export function chatDetail(
  channel: AgentChannel | undefined,
): string | undefined {
  if (!channel || channel.main) return undefined;
  return conversationTitle(channel) || undefined;
}

export function useDotsPlace(): DotsPlace {
  const pathname = useRouterState({
    select: (state) => state.location.pathname,
  });
  const agent = useRouterState({
    select: (state) => (state.location.search as { agent?: unknown }).agent,
  });
  const parsed = parsePlace(pathname, { agent });
  const agents = useQuery(agentListQueryOptions());
  // The page reads the same key, so this is the page's own fetch rather than a second one.
  const channel = useQuery({
    ...channelQueryOptions(parsed.channelId ?? ""),
    enabled: parsed.channelId !== undefined,
  }).data;
  const inChat = parsed.channelId !== undefined ? channel : undefined;
  const botId = parsed.agentFromUrl ?? leadBot(inChat);
  const name =
    botName(agents.data, botId) ??
    (parsed.channelId ? inChat?.name : undefined);
  const path = pathname.replace(/\/+$/, "") || "/";
  // The page's own title, as the page gives it (head-slot.tsx): the one name a page has.
  const pageTitle = useSkinPageTitle();
  const settings = inSettings(pathname);
  const botPlace = parsed.section === "chat" || parsed.section === "bots";
  const label =
    path === "/"
      ? "Home"
      : settings || parsed.section === "other"
        ? (pageTitle ?? (settings ? "Settings" : parsed.label))
        : typeof parsed.label === "string"
          ? parsed.label
          : parsed.label(name);
  return {
    trail:
      path === "/"
        ? undefined
        : settings
          ? pageTitle && pageTitle !== "Settings"
            ? "Settings"
            : undefined
          : botPlace
            ? "Bots"
            : undefined,
    label: typeof label === "string" ? label : label(name),
    detail: parsed.detail ?? chatDetail(inChat),
    botId,
    channelId: parsed.channelId,
    coworkerHome:
      !!botId &&
      ((path === "/channel/new" && parsed.agentFromUrl !== undefined) ||
        (inChat?.main === true && inChat.lastMessageAt === null)),
  };
}
