import {
  type InfiniteData,
  type UseInfiniteQueryResult,
  useInfiniteQuery,
  useQuery,
} from "@tanstack/react-query";
import { BotOrb } from "@/components/agents/bot-orb";
import { ROSTER_SECTIONS } from "@/components/bots/bot-roster";
import {
  IconAiMagic,
  IconChevronRight,
  IconMemory,
  ListIcon,
} from "@/components/icons";
import { usePhone } from "@/components/inbox/use-phone";
import {
  HeadButton,
  HiddenBots,
  PhoneBotList,
  PhoneBotListActions,
  specialty,
} from "@/components/redesign-shell/bot-rail/phone-bot-list";
import { useOpenPhoneList } from "@/components/redesign-shell/side-panel/phone-list";
import {
  type SidePanel,
  useSidePanel,
} from "@/components/redesign-shell/side-panel/side-panel";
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
import { useListedBot } from "@/lib/chief-of-staff/coordinator";
import {
  deploymentCapabilitiesQueryOptions,
  useOffersMemory,
} from "@/lib/deployment/queries";
import { finishAttributes } from "@/lib/finish";
import { loadFailure } from "@/lib/load-failure";
import { useOpenMainChat } from "@/lib/main-chat/mutations";
import { LinkRow, useFollow } from "./rows";

/**
 * EXPLORE BOTS, a page of Bot settings (the design's `bots` panel, "offer assigned, personal and
 * accessible Bots according to the current roster"): a search, then the Bots in today's sections,
 * each with its orb, its name over what it does, and a pin when pinned, else a chevron; then the
 * Bots they hid, each with Show (`HiddenBots`). Pressing a Bot opens its chat and closes the panel.
 * The head's New Bot opens New Bot here.
 *
 * On a phone the design draws the phone's own Bots list instead (`PhoneBotList`), with its grips,
 * groups and subthreads, as the Bots tab draws it.
 */
/** The panel's name when Explore Bots is opened on its own, not from a Bot's settings. */
export const EXPLORE_BOTS_PANEL = "explore-bots";

/**
 * Open Explore Bots as a panel of its own, beside whatever is on screen: from the search, Workspace's
 * Explore Bots row, and every address of today's Bots page (bots-address.tsx). From a Bot's settings
 * it opens as a page of them instead, with Back (`openBotPage`).
 */
export function openExploreBots(panel: SidePanel) {
  panel.open(
    { name: EXPLORE_BOTS_PANEL, view: null, chat: null, bot: null },
    "Explore Bots",
    <ExploreBots />,
    { actions: <ExploreBotsActions /> },
  );
}

export function ExploreBots() {
  const phone = usePhone();
  const openPhoneList = useOpenPhoneList();
  return (
    <div className="bot-settings" data-page="bots">
      {phone ? (
        <PhoneBotList
          onSubthreads={(botId) => openPhoneList("chats", {}, botId)}
        />
      ) : (
        <ExploreList />
      )}
    </div>
  );
}

/**
 * The desktop list: a search, then today's sections (Pinned, Yours, Shared with you, Included with
 * OpenBot), each the server's own read a page at a time with Show more, as the Bots page reads them
 * (`ROSTER_SECTIONS`), so every Bot the person can reach is offered, whether it is on their rail or
 * not. The personal edition has nobody to share with, so every Bot that isn't theirs is included.
 * A search asks the server across every section, hidden Bots too.
 */
function ExploreList() {
  const panel = useSidePanel();
  const openMainChat = useOpenMainChat();
  const personal =
    useQuery(deploymentCapabilitiesQueryOptions()).data?.edition === "personal";
  const sections = {
    pinned: useInfiniteQuery(botPagesQueryOptions(ROSTER_SECTIONS.pinned)),
    yours: useInfiniteQuery(botPagesQueryOptions(ROSTER_SECTIONS.yours)),
    shared: useInfiniteQuery(botPagesQueryOptions(ROSTER_SECTIONS.shared)),
    included: useInfiniteQuery(botPagesQueryOptions(ROSTER_SECTIONS.included)),
  };
  const search = useBotSearch();
  const searching = search.query !== "";
  const found = useInfiniteQuery({
    ...botPagesQueryOptions({ search: search.query }),
    enabled: searching,
  });
  const foundHidden = useInfiniteQuery({
    ...botPagesQueryOptions({ hidden: true, search: search.query }),
    enabled: searching,
  });
  const open = (botId: string) => {
    panel.close({ focus: false });
    void openMainChat.open(botId);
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
      <div className="px-1 pb-2">
        <SearchInput
          aria-label="Search Bots"
          maxLength={BOT_SEARCH_MAX}
          onChange={(event) => search.setTyped(event.target.value)}
          placeholder="Search Bots"
          value={search.typed}
        />
      </div>
      <div className="flex flex-col" data-explore-bots="">
        {searching ? (
          <Found found={found} foundHidden={foundHidden} onOpen={open} />
        ) : loading ? (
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
      {searching ? null : <HiddenBots onOpen={open} />}
      {searching ? null : <WhatYourBotsLearn />}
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

/** What a search found: the Bots on the person's list, then the hidden ones, or No matches. */
function Found({
  found,
  foundHidden,
  onOpen,
}: {
  found: BotPages;
  foundHidden: BotPages;
  onOpen: (botId: string) => void;
}) {
  const listed = useListedBot();
  if (!listed.ready || found.isPending || foundHidden.isPending) return null;
  if (found.error && found.data === undefined)
    return (
      <p className="px-2.5 py-[11px] text-13 text-destructive" role="alert">
        {loadFailure(found.error, "Couldn't search your Bots. Try again.")}
      </p>
    );
  const shown = listedBots(listed.shows, found);
  const hidden = listedBots(listed.shows, foundHidden);
  if (shown.length === 0 && hidden.length === 0)
    return (
      <p className="px-2.5 py-[11px] text-13 text-muted-foreground">
        No Bot matches. Clear the search to see them all.
      </p>
    );
  return (
    <>
      {shown.map((bot) => (
        <ExploreRow
          bot={bot}
          key={bot.id}
          onOpen={onOpen}
          pinned={bot.pinned === true}
        />
      ))}
      <ShowMore pages={[found]} section="Bots that match" />
      {hidden.length ? (
        <section aria-label="Hidden">
          <ExploreHeading>Hidden</ExploreHeading>
          {hidden.map((bot) => (
            <ExploreRow bot={bot} key={bot.id} onOpen={onOpen} pinned={false} />
          ))}
          <ShowMore pages={[foundHidden]} section="hidden Bots that match" />
        </section>
      ) : null}
    </>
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
    <button
      aria-description={pinned ? "Pinned" : undefined}
      className="flex min-h-[42px] w-full items-center justify-start gap-3 rounded-md px-2.5 py-[11px] text-left text-13.5 text-foreground leading-[1.42] hover:bg-accent focus-visible:outline-2 focus-visible:outline-ring focus-visible:-outline-offset-2 active:bg-accent"
      data-bot-row={bot.id}
      onClick={() => onOpen(bot.id)}
      type="button"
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
    </button>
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
