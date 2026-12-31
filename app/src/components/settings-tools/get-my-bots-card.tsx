import {
  IconChevronRight,
  IconLock,
  IconRobot,
  IconUsers,
} from "@/components/icons";
import { Link } from "@tanstack/react-router";
import type { ReactNode } from "react";
import { AbstractAvatar } from "@/components/agents/abstract-avatar";
import { ChannelAvatar } from "@/components/channels/avatar";
import { Badge } from "@/components/gallery/frame";
import { SHARING_TAG, useBotSharing } from "@/lib/agents/sharing";
import type { SettingsToolCardProps } from "./registry";
import { SettingsReadCard } from "./settings-read-card";

/**
 * `get_my_bots`: the Bots the person can see, as the Bots page lists them, each with its title, who
 * can use it and its default model, opening that Bot's Setup.
 *
 * Asked with `search`, as the Bots page's search box: the Bots that match, then the conversations
 * that match by their own words, each with its Bots and where the search was found in it, opening
 * the conversation. Drawn from the output alone, so a reload draws it the same, except who can use
 * each Bot, which is read where every other screen reads it (`useBotSharing`): the output's
 * visibility alone called a Bot published to everyone "Private".
 */

type Bot = {
  id?: string;
  name?: string;
  title?: string;
  description?: string;
  avatarSeed?: string;
  finish?: string | null;
  visibility?: string;
  mine?: boolean;
  canChange?: boolean;
  defaultModel?: {
    id?: string;
    label?: string | null;
    effort?: string | null;
  } | null;
};

/** A model as the Setup page names it: "Claude Sonnet 4.5 · High". */
function modelName(model: NonNullable<Bot["defaultModel"]>): string {
  const name = model.label || model.id || "";
  const effort = model.effort
    ? model.effort.charAt(0).toUpperCase() + model.effort.slice(1)
    : null;
  return effort ? `${name} · ${effort}` : name;
}

/** A conversation a search found, as `get_my_bots` with `search` answers it. */
type FoundConversation = {
  id?: string;
  title?: string;
  botIds?: string[];
  botNames?: string[];
  group?: boolean;
  snippet?: string | null;
  lastMessageAt?: string | null;
  path?: string;
};

/** "1 Bot and 3 conversations match “invoice”.", naming only what was found. */
function searchCaption(
  search: string,
  bots: number,
  conversations: number,
  more: boolean,
): string {
  const found = [
    bots ? `${bots} ${bots === 1 ? "Bot" : "Bots"}` : "",
    conversations
      ? `${more ? "more than " : ""}${conversations} ${conversations === 1 && !more ? "conversation" : "conversations"}`
      : "",
  ].filter(Boolean);
  if (found.length === 0) return `No Bots or conversations match “${search}”.`;
  const one =
    found.length === 1 && (bots === 1 || conversations === 1) && !more;
  const sentence = `${found.join(" and ")} ${one ? "matches" : "match"} “${search}”.`;
  return sentence.charAt(0).toUpperCase() + sentence.slice(1);
}

/** Who can use it, as the conversation's header says it (`useBotSharing`). */
function SharingBadge(agent: { id: string; visibility: "public" | "private" }) {
  const sharing = useBotSharing(agent, { inList: true });
  if (!sharing) return null;
  const Icon = sharing === "private" ? IconLock : IconUsers;
  return (
    <span className="contents" data-sharing={sharing}>
      <Badge>
        <Icon aria-hidden className="mr-1 size-3" />
        {SHARING_TAG[sharing]}
      </Badge>
    </span>
  );
}

export function GetMyBotsCard({
  output,
  state,
  reason,
}: SettingsToolCardProps) {
  const bots = ((output?.bots as Bot[] | undefined) ?? []).filter(
    (bot): bot is Bot & { id: string; name: string } =>
      typeof bot.id === "string" && typeof bot.name === "string",
  );
  const total = typeof output?.total === "number" ? output.total : bots.length;
  const yours = bots.filter((bot) => bot.mine).length;
  // A search: the Bots that match, then the conversations, each read from the output alone.
  const search = typeof output?.search === "string" ? output.search : null;
  const conversations = (
    (output?.conversations as FoundConversation[] | undefined) ?? []
  ).filter(
    (one): one is FoundConversation & { id: string } =>
      typeof one?.id === "string",
  );
  const moreConversations = output?.moreConversations === true;
  const botList = bots.length > 0 ? <BotList bots={bots} /> : null;
  return (
    <SettingsReadCard
      caption={
        search !== null
          ? searchCaption(
              search,
              total,
              conversations.length,
              moreConversations,
            )
          : total === 0
            ? "You don't have any Bots yet."
            : `${total} ${total === 1 ? "Bot" : "Bots"}, ${yours} of them yours.`
      }
      icon={IconRobot}
      link={{ to: "/bots", label: "Open Bots" }}
      state={state}
      title="Your Bots"
      {...(reason ? { reason } : {})}
    >
      {search !== null ? (
        <>
          {botList ? <FoundSection title="Bots">{botList}</FoundSection> : null}
          {conversations.length > 0 ? (
            <FoundSection title="Conversations">
              <ConversationList conversations={conversations} />
            </FoundSection>
          ) : null}
        </>
      ) : (
        botList
      )}
      {total > bots.length ? (
        <p className="text-muted-foreground text-xs">
          And {total - bots.length} more on the Bots page.
        </p>
      ) : null}
      {moreConversations ? (
        <p className="text-muted-foreground text-xs">
          More conversations match. Search on the Bots page to see them all.
        </p>
      ) : null}
    </SettingsReadCard>
  );
}

/** One kind of what a search found, under its name, as the card's other sections are titled. */
function FoundSection({
  title,
  children,
}: {
  title: string;
  children: ReactNode;
}) {
  return (
    <section className="flex flex-col gap-1.5" data-section={title}>
      <h3 className="font-medium text-muted-foreground text-xs">{title}</h3>
      {children}
    </section>
  );
}

/** Where a found conversation opens: its own page, a group's for two Bots or more. */
function conversationLink(conversation: FoundConversation & { id: string }): {
  to: "/channel/$channelId" | "/group/$channelId";
  channelId: string;
} {
  const named = conversation.path?.match(/^\/(channel|group)\/([^/?#]+)$/);
  if (named?.[1] && named[2])
    return {
      to: named[1] === "group" ? "/group/$channelId" : "/channel/$channelId",
      channelId: decodeURIComponent(named[2]),
    };
  const group =
    conversation.group === true || (conversation.botIds?.length ?? 0) > 1;
  return {
    to: group ? "/group/$channelId" : "/channel/$channelId",
    channelId: conversation.id,
  };
}

/** The conversations a search found, in the Bots' list's style: avatar, title, Bot and snippet. */
function ConversationList({
  conversations,
}: {
  conversations: (FoundConversation & { id: string })[];
}) {
  return (
    <ul className="flex flex-col divide-y divide-border overflow-hidden rounded-lg border border-border">
      {conversations.map((conversation) => {
        const link = conversationLink(conversation);
        const names = (conversation.botNames ?? []).join(", ");
        const botIds = conversation.botIds ?? [];
        return (
          <li data-conversation={conversation.id} key={conversation.id}>
            <Link
              className="flex items-start gap-3 px-3 py-2.5 transition-colors hover:bg-muted/60 focus-visible:outline-2 focus-visible:outline-ring motion-reduce:transition-none"
              params={{ channelId: link.channelId }}
              to={link.to}
            >
              {botIds.length > 0 ? (
                <ChannelAvatar participantIds={botIds} size={32} />
              ) : (
                <span className="size-8 shrink-0" />
              )}
              <span className="flex min-w-0 flex-1 flex-col gap-1">
                <span className="truncate font-medium text-sm">
                  {conversation.title || "New conversation"}
                </span>
                {names ? (
                  <span className="truncate text-muted-foreground text-xs">
                    {names}
                  </span>
                ) : null}
                {conversation.snippet ? (
                  <span
                    className="line-clamp-2 text-muted-foreground text-xs"
                    data-snippet
                  >
                    {conversation.snippet}
                  </span>
                ) : null}
              </span>
              <IconChevronRight
                aria-hidden
                className="size-4 shrink-0 self-center text-muted-foreground"
              />
            </Link>
          </li>
        );
      })}
    </ul>
  );
}

/** The Bots, each opening its Setup. */
function BotList({ bots }: { bots: (Bot & { id: string; name: string })[] }) {
  return (
    <ul className="flex flex-col divide-y divide-border overflow-hidden rounded-lg border border-border">
      {bots.map((bot) => (
        <li data-bot={bot.id} key={bot.id}>
          <Link
            className="flex items-start gap-3 px-3 py-2.5 transition-colors hover:bg-muted/60 focus-visible:outline-2 focus-visible:outline-ring motion-reduce:transition-none"
            params={{ agentId: bot.id }}
            to="/bots/$agentId/setup"
          >
            <AbstractAvatar
              finish={bot.finish}
              name={bot.name}
              seed={bot.avatarSeed || bot.id}
              size={32}
            />
            <span className="flex min-w-0 flex-1 flex-col gap-1">
              <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
                <span className="truncate font-medium text-sm">{bot.name}</span>
                <SharingBadge
                  id={bot.id}
                  visibility={
                    bot.visibility === "public" ? "public" : "private"
                  }
                />
                {!bot.canChange ? (
                  <Badge tone="caution">View only</Badge>
                ) : null}
              </span>
              {bot.title || bot.description ? (
                <span className="line-clamp-2 text-muted-foreground text-xs">
                  {bot.title || bot.description}
                </span>
              ) : null}
              {bot.defaultModel ? (
                <span
                  className="truncate text-muted-foreground text-xs"
                  data-model
                >
                  {modelName(bot.defaultModel)}
                </span>
              ) : null}
            </span>
            <IconChevronRight
              aria-hidden
              className="size-4 shrink-0 self-center text-muted-foreground"
            />
          </Link>
        </li>
      ))}
    </ul>
  );
}
