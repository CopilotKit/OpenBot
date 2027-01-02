import {
  SEARCH_GROUPS,
  SEARCH_HINTS,
  searchResults,
} from "@openbot/shared/search-covers";
import {
  type InfiniteData,
  type UseInfiniteQueryResult,
  useInfiniteQuery,
  useQuery,
} from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import type { MouseEvent } from "react";
import { BotOrb } from "@/components/agents/bot-orb";
import { ROSTER_SECTIONS } from "@/components/bots/bot-roster";
import {
  IconAiMagic,
  IconChevronRight,
  IconMemory,
  ListIcon,
} from "@/components/icons";
import { usePhone } from "@/components/inbox/use-phone";
import { BotChatLink } from "@/components/redesign-shell/bot-link";
import {
  HeadButton,
  HiddenBots,
  PhoneBotList,
  PhoneBotListActions,
  specialty,
} from "@/components/redesign-shell/bot-rail/phone-bot-list";
import { useOpenPhoneList } from "@/components/redesign-shell/side-panel/phone-list";
import { useSidePanel } from "@/components/redesign-shell/side-panel/side-panel";
import { Button } from "@/components/ui/button";
import { SearchInput } from "@/components/ui/search-input";
import {
  type AgentProfile,
  agentListQueryOptions,
  type BotPage,
  botPagesQueryOptions,
} from "@/lib/agents/queries";
import { BOT_SEARCH_MAX, useBotSearch } from "@/lib/agents/search";
import { openBotMaker } from "@/lib/bot-maker";
import {
  type BotsConversationSearch,
  useBotsConversationSearch,
} from "@/lib/bots/conversation-search";
import { conversationAt } from "@/lib/channels/conversation-at";
import { opensAsGroup } from "@/lib/channels/kind";
import { conversationBotNames } from "@/lib/channels/label";
import type { ChannelSummary } from "@/lib/channels/queries";
import { useListedBot } from "@/lib/chief-of-staff/coordinator";
import {
  deploymentCapabilitiesQueryOptions,
  useOffersMemory,
} from "@/lib/deployment/queries";
import { finishAttributes } from "@/lib/finish";
import { isPlainClick } from "@/lib/link-clicks";
import { loadFailure } from "@/lib/load-failure";
import { useOpenMainChat } from "@/lib/main-chat/mutations";
import { conversationTitle, matchLine } from "@/lib/search/match";
import { LinkRow, useFollow } from "./rows";

/**
 * EXPLORE BOTS, a page of Bot settings (the design's `bots` panel, "offer assigned, personal and
 * accessible Bots according to the current roster"): a search, then the Bots in today's sections,
 * each with its orb, its name over what it does, and a pin when pinned, else a chevron; then the
 * Bots they hid, each with Show (`HiddenBots`). Pressing a Bot opens its chat and closes the panel.
 * The head's New Bot opens New Bot here.
 *
 * On a phone the design draws the phone's own Bots list instead (`PhoneBotList`), with its grips,
 * groups and subthreads, as the Bots tab draws it, under the same search.
 */
// Its openers load without it (open-bot-settings.tsx).
export { EXPLORE_BOTS_PANEL, openExploreBots } from "./open-bot-settings";

export function ExploreBots() {
  const phone = usePhone();
  const openPhoneList = useOpenPhoneList();
  const panel = useSidePanel();
  const openMainChat = useOpenMainChat();
  const search = useBotSearch();
  const searching = search.query !== "";
  const open = (botId: string) => {
    panel.close({ focus: false });
    void openMainChat.open(botId);
  };
  return (
    <div className="bot-settings" data-page="bots">
      {/*
       * The search, at every width: on a phone too, over the phone's own list, which had none (main's
       * Bots page searched at every width). What it finds is what every search finds
       * (shared/search-covers.ts): the Bots by name, then the conversations, main chats included.
       */}
      <div className="px-1 pb-2 phone:px-0">
        <SearchInput
          aria-label={SEARCH_HINTS.bots}
          className="phone:h-11 phone:[&_input]:text-16"
          maxLength={BOT_SEARCH_MAX}
          onChange={(event) => search.setTyped(event.target.value)}
          placeholder={SEARCH_HINTS.bots}
          value={search.typed}
        />
      </div>
      {searching ? (
        <div className="flex flex-col" data-explore-bots="">
          <Found onOpen={open} query={search.query} typed={search.typed} />
        </div>
      ) : phone ? (
        <PhoneBotList
          onSubthreads={(botId) => openPhoneList("chats", {}, botId)}
        />
      ) : (
        <ExploreList onOpen={open} />
      )}
    </div>
  );
}

/**
 * The desktop list: today's sections (Pinned, Yours, Shared with you, Included with OpenBot), each
 * the server's own read a page at a time with Show more, as the Bots page reads them
 * (`ROSTER_SECTIONS`), so every Bot the person can reach is offered, whether it is on their rail or
 * not. The personal edition has nobody to share with, so every Bot that isn't theirs is included.
 * The search above it asks the server across every section, hidden Bots too (`Found`).
 */
function ExploreList({ onOpen: open }: { onOpen: (botId: string) => void }) {
  const personal =
    useQuery(deploymentCapabilitiesQueryOptions()).data?.edition === "personal";
  const sections = {
    pinned: useInfiniteQuery(botPagesQueryOptions(ROSTER_SECTIONS.pinned)),
    yours: useInfiniteQuery(botPagesQueryOptions(ROSTER_SECTIONS.yours)),
    shared: useInfiniteQuery(botPagesQueryOptions(ROSTER_SECTIONS.shared)),
    included: useInfiniteQuery(botPagesQueryOptions(ROSTER_SECTIONS.included)),
  };
  // The one rule of which Bots a list shows, as every other list reads it; the list waits for it.
  const listed = useListedBot();
  const botsOf = (pages: BotPages) => listedBots(listed.shows, pages);
  const all = Object.values(sections);
  const loading = !listed.ready || all.some((section) => section.isPending);
  const failed = all.find(
    (section) => !section.isPending && section.data === undefined,
  );
  const included = personal
    ? [...botsOf(sections.included), ...botsOf(sections.shared)]
    : botsOf(sections.included);
  const groups: ExploreGroup[] = [
    {
      title: "Pinned",
      bots: botsOf(sections.pinned),
      pages: [sections.pinned],
      more: "pinned Bots",
      pinned: true,
    },
    {
      title: "Yours",
      bots: botsOf(sections.yours),
      pages: [sections.yours],
      more: "your Bots",
    },
    {
      title: "Shared with you",
      bots: personal ? [] : botsOf(sections.shared),
      pages: [sections.shared],
      more: "Bots shared with you",
    },
    {
      title: "Included with OpenBot",
      bots: included,
      pages: personal
        ? [sections.included, sections.shared]
        : [sections.included],
      more: "Bots included with OpenBot",
    },
  ];
  return (
    <>
      <div className="flex flex-col" data-explore-bots="">
        {loading ? (
          <p className="px-2.5 py-[11px] text-13 text-muted-foreground">
            Loading your Bots…
          </p>
        ) : failed ? (
          <p className="px-2.5 py-[11px] text-13 text-destructive" role="alert">
            {loadFailure(
              failed.error,
              "Couldn't load your Bots. Try again in a moment.",
            )}
          </p>
        ) : groups.every((group) => group.bots.length === 0) ? (
          <NoBots />
        ) : (
          groups.map((group) =>
            group.bots.length ? (
              <section aria-label={group.title} key={group.title}>
                <ExploreHeading>{group.title}</ExploreHeading>
                {group.bots.map((bot) => (
                  <ExploreRow
                    bot={bot}
                    key={bot.id}
                    onOpen={open}
                    pinned={group.pinned === true || bot.pinned === true}
                  />
                ))}
                <ShowMore pages={group.pages} section={group.more} />
              </section>
            ) : null,
          )
        )}
      </div>
      <HiddenBots onOpen={open} />
      <WhatYourBotsLearn />
    </>
  );
}

/**
 * Nothing on the person's list: said, with the way to make one (the head's New Bot), as the Bots page
 * says it. The Bots they hid are still offered under it (`HiddenBots`).
 */
function NoBots() {
  const listed = useListedBot();
  const hidden = (useQuery(agentListQueryOptions(true)).data ?? []).some(
    (bot) => listed.shows(bot.id),
  );
  return (
    <p className="px-2.5 py-[11px] text-13 text-muted-foreground" role="status">
      {hidden
        ? "No Bots on your list. The Bots you hid are below. Create a Bot for a specific job with New Bot."
        : "No Bots yet. Create a Bot for a specific job with New Bot."}
    </p>
  );
}

/**
 * What every Bot learns, as the Bots page lists it under the Bots: Memory (where OpenBot offers it,
 * `offersMemory`) and Skills, each opening its own page. Below 1,120px the panel lies over the page,
 * so it closes to show it (`useFollow`).
 */
function WhatYourBotsLearn() {
  const memory = useOffersMemory();
  const follow = useFollow();
  return (
    <section aria-label="What your Bots learn" data-explore-learn="">
      <ExploreHeading>What your Bots learn</ExploreHeading>
      {memory ? (
        <LinkRow
          icon={IconMemory}
          link={{ to: "/memory" }}
          onFollow={follow}
          sub="Your Bots remember facts about you and your work here."
          title="Memory"
        />
      ) : null}
      <LinkRow
        icon={IconAiMagic}
        link={{ to: "/skills" }}
        onFollow={follow}
        sub="Step-by-step instructions you wrote, taught or your Bots learned."
        title="Skills"
      />
    </section>
  );
}

type BotPages = UseInfiniteQueryResult<InfiniteData<BotPage>>;

type ExploreGroup = {
  title: string;
  bots: AgentProfile[];
  pages: BotPages[];
  /** What Show more adds to, for a screen reader. */
  more: string;
  pinned?: boolean;
};

/** Every Bot the pages read so far, in the server's order, that a list shows. */
function listedBots(
  shows: (botId: string) => boolean,
  pages: BotPages,
): AgentProfile[] {
  return (pages.data?.pages.flatMap((page) => page.bots) ?? []).filter((bot) =>
    shows(bot.id),
  );
}

/** A section's name, as the design's lists name theirs (12.5px, muted). */
function ExploreHeading({ children }: { children: string }) {
  return (
    <h3 className="m-0 px-2.5 pt-[15px] pb-1.5 font-[510] text-12.5 text-muted-foreground leading-[1.4] tracking-[-0.01em]">
      {children}
    </h3>
  );
}

/**
 * What a search found, by the rule every search keeps (shared/search-covers.ts): the Bots on the
 * person's list, then the hidden ones, then, where the server searches conversations by their words
 * (`conversationSearchWords`), every conversation it found, a Bot's main chat as well as a
 * subthread, under Conversations, as main's Bots page listed them. A main chat whose Bot is listed
 * above opens from that Bot's row. No matches only when neither found anything.
 */
function Found({
  query,
  typed,
  onOpen,
}: {
  /** The Bots' search, as it was when typing last rested. */
  query: string;
  /** What is in the box now, which the conversations' search waits on in its own time. */
  typed: string;
  onOpen: (botId: string) => void;
}) {
  const listed = useListedBot();
  const found = useInfiniteQuery(botPagesQueryOptions({ search: query }));
  const foundHidden = useInfiniteQuery(
    botPagesQueryOptions({ hidden: true, search: query }),
  );
  const conversations = useBotsConversationSearch(typed);
  if (!listed.ready || found.isPending || foundHidden.isPending) return null;
  const shown = listedBots(listed.shows, found);
  const hidden = listedBots(listed.shows, foundHidden);
  const { results, settled } = conversations;
  const matches = searchResults({
    bots: [...shown, ...hidden],
    conversations: conversations.searching
      ? (results.data ?? []).filter(listed.showsConversation)
      : [],
    botIdsOf: (channel) => channel.agentIds,
  }).conversations;
  const conversationsAnswered =
    !conversations.searching || (settled && results.data !== undefined);
  const botsFailed = found.error && found.data === undefined;
  if (
    !botsFailed &&
    shown.length === 0 &&
    hidden.length === 0 &&
    conversationsAnswered &&
    matches.length === 0
  )
    return (
      <p className="px-2.5 py-[11px] text-13 text-muted-foreground">
        {conversations.searching
          ? "No Bot or conversation matches. Clear the search to see all your Bots."
          : "No Bot matches. Clear the search to see them all."}
      </p>
    );
  return (
    <>
      {botsFailed ? (
        <p className="px-2.5 py-[11px] text-13 text-destructive" role="alert">
          {loadFailure(found.error, "Couldn't search your Bots. Try again.")}
        </p>
      ) : shown.length ? (
        <section aria-label={SEARCH_GROUPS.bots}>
          {shown.map((bot) => (
            <ExploreRow
              bot={bot}
              key={bot.id}
              onOpen={onOpen}
              pinned={bot.pinned === true}
            />
          ))}
          <ShowMore pages={[found]} section="Bots that match" />
        </section>
      ) : null}
      {hidden.length ? (
        <section aria-label="Hidden">
          <ExploreHeading>Hidden</ExploreHeading>
          {hidden.map((bot) => (
            <ExploreRow bot={bot} key={bot.id} onOpen={onOpen} pinned={false} />
          ))}
          <ShowMore pages={[foundHidden]} section="hidden Bots that match" />
        </section>
      ) : null}
      {conversations.searching ? (
        <FoundConversations matches={matches} search={conversations} />
      ) : null}
    </>
  );
}

/**
 * The conversations a search found, under Conversations, as the design's search draws them: a Bot's
 * main chat marked with its Bot's orb and called "Chat with {Bot}", any other conversation marked
 * with the speech bubble and called by its name; under each, where the words were. Each opens its
 * conversation, at the message the words were in where the server names it, and closes the panel.
 * While typing settles it says it is searching; a failure says so with Retry, never no matches.
 */
function FoundConversations({
  matches,
  search,
}: {
  matches: ChannelSummary[];
  search: BotsConversationSearch;
}) {
  const panel = useSidePanel();
  const bots = useQuery(agentListQueryOptions()).data;
  const serverQuotes =
    useQuery(deploymentCapabilitiesQueryOptions()).data
      ?.conversationActivityMessageId === true;
  const { results, settled, term } = search;
  if (settled && results.data !== undefined && matches.length === 0)
    return null;
  // Where a found conversation opens: at the message the words were in, where the server names it.
  const address = (channel: ChannelSummary) => {
    const at = channel.matchedMessage?.id;
    return at
      ? conversationAt(channel.id, at)
      : {
          to: opensAsGroup(channel)
            ? ("/group/$channelId" as const)
            : ("/channel/$channelId" as const),
          params: { channelId: channel.id },
        };
  };
  // A plain press opens it here and closes the panel; a new tab or window leaves the panel as it is.
  const leave = (event: MouseEvent<HTMLAnchorElement>) => {
    if (isPlainClick(event)) panel.close({ focus: false });
  };
  return (
    <section aria-label={SEARCH_GROUPS.conversations}>
      <ExploreHeading>{SEARCH_GROUPS.conversations}</ExploreHeading>
      {!settled || results.isPending ? (
        <p
          className="px-2.5 py-[11px] text-13 text-muted-foreground"
          role="status"
        >
          Searching your conversations…
        </p>
      ) : results.data === undefined ? (
        <p className="px-2.5 py-[11px] text-13 text-destructive" role="alert">
          {loadFailure(
            results.error,
            "Couldn't search your conversations. Try again.",
          )}{" "}
          <button
            className="font-[510] text-foreground underline underline-offset-4"
            disabled={results.isFetching}
            onClick={() => void results.refetch()}
            type="button"
          >
            Retry
          </button>
        </p>
      ) : (
        <>
          {matches.map((channel) => {
            const main = channel.main === true;
            const bot = main
              ? bots?.find((each) => each.id === channel.agentIds[0])
              : undefined;
            const title = conversationTitle(
              channel,
              conversationBotNames(channel, bots),
            );
            // A link, as every row that opens a page is: a new tab, Copy link and the rest work on it.
            return (
              <Link
                {...address(channel)}
                className="flex min-h-[42px] w-full items-center justify-start gap-3 rounded-md px-2.5 py-[11px] text-left text-13.5 text-foreground leading-[1.42] hover:bg-accent focus-visible:outline-2 focus-visible:outline-ring focus-visible:-outline-offset-2 active:bg-accent phone:min-h-12 phone:text-15"
                data-found-conversation={main ? "main" : "subthread"}
                draggable={false}
                key={channel.id}
                onClick={leave}
                preload={false}
                {...(bot?.avatarSeed
                  ? finishAttributes(bot.avatarSeed, bot.finish)
                  : {})}
              >
                <span
                  aria-hidden="true"
                  className="grid size-6 flex-none place-items-center leading-none"
                >
                  {main ? (
                    <BotOrb
                      finish={bot?.finish ?? null}
                      name={bot?.name ?? title}
                      seed={bot?.avatarSeed || null}
                      size={24}
                    />
                  ) : (
                    <ListIcon.chat className="size-[17px] text-muted-foreground" />
                  )}
                </span>
                <span className="block min-w-0 flex-1">
                  <b
                    className="block truncate font-[510] leading-[1.5]"
                    dir="auto"
                  >
                    {title}
                  </b>
                  <em className="mt-0.5 block truncate font-[420] text-12 text-muted-foreground not-italic leading-[1.5] phone:text-13">
                    {matchLine(channel, term, serverQuotes)}
                  </em>
                </span>
              </Link>
            );
          })}
          {results.hasNextPage ? (
            <button
              aria-label="Show more conversations that match"
              className="flex min-h-[42px] w-full items-center rounded-md px-2.5 py-[11px] text-left font-[510] text-13.5 text-muted-foreground hover:bg-accent hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring focus-visible:-outline-offset-2 disabled:opacity-50"
              disabled={results.isFetching}
              onClick={() =>
                void results.fetchNextPage({ cancelRefetch: false })
              }
              type="button"
            >
              {results.isFetchingNextPage ? "Loading…" : "Show more"}
            </button>
          ) : null}
        </>
      )}
    </section>
  );
}

/** The next page of a section, offered only when the server says there is one. */
function ShowMore({ pages, section }: { pages: BotPages[]; section: string }) {
  const next = pages.find((one) => one.hasNextPage);
  if (!next) return null;
  const busy = pages.some((one) => one.isFetchingNextPage);
  return (
    <button
      aria-label={`Show more ${section}`}
      className="flex min-h-[42px] w-full items-center rounded-md px-2.5 py-[11px] text-left font-[510] text-13.5 text-muted-foreground hover:bg-accent hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring focus-visible:-outline-offset-2 disabled:opacity-50"
      disabled={busy}
      onClick={() => void next.fetchNextPage()}
      type="button"
    >
      {busy ? "Loading…" : "Show more"}
    </button>
  );
}

/** One Bot: its orb, its name over what it does, and a pin when pinned, else a chevron. */
function ExploreRow({
  bot,
  pinned,
  onOpen,
}: {
  bot: AgentProfile;
  pinned: boolean;
  onOpen: (botId: string) => void;
}) {
  const detail = specialty(bot);
  // Its saved seed; a Bot with no record yet is the neutral orb, in no Bot's finish.
  const seed = bot.avatarSeed || null;
  return (
    <BotChatLink
      aria-description={pinned ? "Pinned" : undefined}
      botId={bot.id}
      className="flex min-h-[42px] w-full items-center justify-start gap-3 rounded-md px-2.5 py-[11px] text-left text-13.5 text-foreground leading-[1.42] hover:bg-accent focus-visible:outline-2 focus-visible:outline-ring focus-visible:-outline-offset-2 active:bg-accent"
      data-bot-row={bot.id}
      onOpen={() => onOpen(bot.id)}
      {...(seed === null ? {} : finishAttributes(seed, bot.finish))}
    >
      <span aria-hidden="true" className="flex-none leading-none">
        <BotOrb
          finish={bot.finish ?? null}
          name={bot.name}
          seed={seed}
          size={24}
        />
      </span>
      <span className="block min-w-0 flex-1">
        <b className="block truncate font-[510] leading-[1.5]" dir="auto">
          {bot.name}
        </b>
        {detail ? (
          <em className="mt-0.5 block truncate font-[420] text-12 text-muted-foreground not-italic leading-[1.5]">
            {detail}
          </em>
        ) : null}
      </span>
      {pinned ? (
        <ListIcon.pin
          aria-hidden
          className="size-[15px] flex-none text-muted-foreground"
          data-pin-mark=""
        />
      ) : (
        <IconChevronRight
          aria-hidden
          className="size-[15px] flex-none text-muted-foreground"
        />
      )}
    </BotChatLink>
  );
}

/** The page's head: New Bot, as the design's `newBot`; on a phone, the phone list's own controls. */
export function ExploreBotsActions() {
  const phone = usePhone();
  if (phone) return <PhoneBotListActions />;
  return (
    <HeadButton label="New Bot">
      <Button
        aria-label="New Bot"
        onClick={(event) => openBotMaker({ opener: event.currentTarget })}
        size="icon"
        variant="ghost"
      >
        <ListIcon.add aria-hidden />
      </Button>
    </HeadButton>
  );
}
