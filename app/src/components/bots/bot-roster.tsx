import {
  type InfiniteData,
  type UseInfiniteQueryResult,
  useInfiniteQuery,
  useQuery,
} from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { Fragment, useState } from "react";
import { AbstractAvatar } from "@/components/agents/abstract-avatar";
import { useBotLooking } from "@/components/bot-proactivity/use-bot-looking";
import {
  attentionSummary,
  useStoppedTasks,
  waitingOnYou,
} from "@/components/bot-profile/attention";
import { ConversationMatches } from "@/components/bots/conversation-matches";
import {
  IconBolt,
  IconChevronRight,
  IconPlus,
  IconSearch,
} from "@/components/icons";
import { LoadingRows } from "@/components/layout/loading-rows";
import {
  PageEmpty,
  PageRows,
  PageSection,
} from "@/components/layout/page-shell";
import { DoneTasks, useNeedsYou } from "@/components/needs-you/needs-you";
import { Button } from "@/components/ui/button";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemMedia,
  ItemTitle,
} from "@/components/ui/item";
import { SearchInput } from "@/components/ui/search-input";
import { Separator } from "@/components/ui/separator";
import {
  type AgentProfile,
  type BotPage,
  type BotPagesFilter,
  botPagesQueryOptions,
} from "@/lib/agents/queries";
import { BOT_SEARCH_MAX, useBotSearch } from "@/lib/agents/search";
import { shownSubtitle } from "@/lib/agents/subtitle";
import { SHARED_BOT_LINE } from "@/lib/app-access/restriction";
import {
  type BotAttention,
  botAttentionQueryOptions,
} from "@/lib/bot-lifecycle/queries";
import { PROACTIVITY_PAUSED } from "@/lib/bot-proactivity/looking";
import {
  type BotsConversationSearch,
  useBotsConversationSearch,
} from "@/lib/bots/conversation-search";
import { useListedBot } from "@/lib/chief-of-staff/coordinator";
import {
  deploymentCapabilitiesQueryOptions,
  redesignQueryOptions,
  useConversationSearchWords,
} from "@/lib/deployment/queries";
import { loadFailure } from "@/lib/load-failure";

/*
 * A SECTION AT A TIME, A PAGE AT A TIME. Each section is its own read of the server (`group`), so
 * the page draws once the first page of each is in, however many Bots the organization shares, and
 * each section says when it has more. It read every Bot the person reaches first, a hundred at a
 * time, and drew nothing until the last had come.
 *
 * NEWEST FIRST in the sections of Bots people made, Yours and Shared with you, as Gemini's Gems,
 * Claude's Projects and ChatGPT's GPTs put the newest first: a Bot somebody just made heads its
 * section (found in dogfooding). Oldest first, it landed at the foot of Yours, past the first page
 * once Yours was long. Pinned keeps the person's own set as it was, and Included keeps the order
 * OpenBot gives its Bots in.
 */
export const ROSTER_SECTIONS = {
  pinned: { group: "pinned" },
  yours: { group: "mine", orderBy: "newest" },
  shared: { group: "shared", orderBy: "newest" },
  included: { group: "included" },
} as const satisfies Record<string, BotPagesFilter>;

import { chiefOfStaffQueryOptions } from "@/lib/chief-of-staff/queries";
/**
 * Every Bot the person can reach, in the one place they are listed: what needs the person first,
 * then pinned, then their own, then the ones shared with them, then the ones included with OpenBot,
 * and the ones they hid folded away at the end.
 *
 * Needs you is where the sidebar's badge leads, so it holds everything behind that number in one
 * card: the Bots with a question, an approval or a stalled hand-off (answered on the Bot's page),
 * the tasks started from check-ins, and what every Bot's check-ins found, each row naming its Bot.
 *
 * This replaces three screens (Bots, Agents and Team Bots) that listed the same Bots three ways.
 */
export function BotRoster() {
  const personal =
    useQuery(deploymentCapabilitiesQueryOptions()).data?.edition === "personal";
  const sections = {
    pinned: useInfiniteQuery(botPagesQueryOptions(ROSTER_SECTIONS.pinned)),
    yours: useInfiniteQuery(botPagesQueryOptions(ROSTER_SECTIONS.yours)),
    shared: useInfiniteQuery(botPagesQueryOptions(ROSTER_SECTIONS.shared)),
    included: useInfiniteQuery(botPagesQueryOptions(ROSTER_SECTIONS.included)),
  };
  const hidden = useInfiniteQuery(botPagesQueryOptions({ hidden: true }));
  // The server's search, so a Bot past the first page of any section is found.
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
  // And the conversations it finds by their own words, where OpenBot offers it.
  const conversations = useBotsConversationSearch(search.typed);
  const searchesConversations = useConversationSearchWords();
  const attention = useQuery(botAttentionQueryOptions());
  const list = useNeedsYou();
  const byId = new Map((attention.data ?? []).map((bot) => [bot.botId, bot]));
  const listed = useListedBot();
  const all = Object.values(sections);

  // Until it is known which Bot the list leaves out, as the sections' own loading.
  if (!listed.ready || all.some((section) => section.isPending))
    return (
      <PageSection>
        <LoadingRows label="Loading your Bots" media="avatar" />
      </PageSection>
    );
  // Only when nothing ever loaded: a failed background refetch keeps the roster it had.
  const failed = all.find((section) => section.data === undefined);
  if (failed) {
    return (
      <p className="mt-6 text-destructive text-sm" role="alert">
        {loadFailure(
          failed.error,
          "Couldn't load your Bots. Try again in a moment.",
        )}
      </p>
    );
  }
  // Every Bot stays in its own section; what it waits on is on the board above, by name.
  const pinned = botsOf(listed.shows, sections.pinned);
  const yours = botsOf(listed.shows, sections.yours);
  /*
   * A Bot OpenBot provides is included with OpenBot, never "shared with you": nobody shared it, and
   * on OpenBot Cloud, where each person has an organization of their own, "shared" read as their
   * conversations being out in the open. The personal edition has nobody to share with, so every
   * Bot that isn't the person's comes with OpenBot.
   */
  const shared = personal ? [] : botsOf(listed.shows, sections.shared);
  const included = personal
    ? [
        ...botsOf(listed.shows, sections.included),
        ...botsOf(listed.shows, sections.shared),
      ]
    : botsOf(listed.shows, sections.included);
  const includedPages = personal
    ? [sections.included, sections.shared]
    : [sections.included];
  const available =
    pinned.length + yours.length + shared.length + included.length;
  const hiddenBots = botsOf(listed.shows, hidden);
  const hiddenCount = hiddenBots.length;
  const newBot = (
    <Button
      render={(props) => <Link {...props} search={{ new: true }} to="/bots" />}
      size="sm"
      variant="outline"
    >
      <IconPlus />
      New Bot
    </Button>
  );

  // Shown once there is a Bot to search, or something typed, as on Teams.
  const searchBox =
    search.typed || available > 0 || hiddenCount > 0 ? (
      <SearchInput
        aria-label="Search Bots"
        className="mt-6"
        maxLength={BOT_SEARCH_MAX}
        onChange={(event) => search.setTyped(event.target.value)}
        placeholder={
          searchesConversations
            ? "Search Bots and conversations"
            : "Search by name"
        }
        value={search.typed}
      />
    ) : null;

  if (searching)
    return (
      <>
        {searchBox}
        <SearchResults
          byId={byId}
          conversations={conversations}
          found={found}
          foundHidden={foundHidden}
          query={search.query}
        />
      </>
    );

  return (
    <>
      {/*
       * No Needs you row here: what waits on the person is the Chief of Staff's, on its own row
       * below and at the top of Conversations. A Bot waiting on them keeps its badge.
       */}
      {searchBox}
      {/*
       * AVAILABLE BOTS FIRST, AND ONLY SECTIONS WITH BOTS IN THEM. An empty Yours used to sit above
       * the assistant OpenBot includes, so the first thing a new person read was "No Bots yet" over
       * a Bot they could talk to. The way to make one is a sentence after them instead, beside the
       * page's own New Bot.
       */}
      {pinned.length ? (
        <PageSection title="Pinned">
          <RosterRows agents={pinned} byId={byId} />
          <ShowMore pages={[sections.pinned]} section="pinned Bots" />
        </PageSection>
      ) : null}
      {yours.length ? (
        <PageSection title="Yours">
          <RosterRows agents={yours} byId={byId} />
          <ShowMore pages={[sections.yours]} section="your Bots" />
        </PageSection>
      ) : null}
      {shared.length ? (
        <PageSection title="Shared with you">
          <RosterRows agents={shared} byId={byId} />
          <ShowMore pages={[sections.shared]} section="Bots shared with you" />
        </PageSection>
      ) : null}
      {included.length ? (
        <PageSection title="Included with OpenBot">
          <RosterRows agents={included} byId={byId} />
          <ShowMore
            pages={includedPages}
            section="Bots included with OpenBot"
          />
        </PageSection>
      ) : null}
      {available === 0 ? (
        // Waits for the hidden list, so it never says "No Bots yet" to someone who hid theirs.
        hidden.isPending ? null : (
          <PageSection>
            <PageEmpty
              action={newBot}
              icon={IconBolt}
              title={hiddenCount ? "No Bots on your list" : "No Bots yet"}
            >
              {hiddenCount
                ? "The Bots you hid are below. Create a Bot for a specific job."
                : "Create a Bot for a specific job."}
            </PageEmpty>
          </PageSection>
        )
      ) : yours.length === 0 ? (
        <p className="mt-12 text-muted-foreground text-sm">
          Create a Bot for a specific job.{" "}
          <Link
            className="font-medium text-foreground underline underline-offset-4"
            search={{ new: true }}
            to="/bots"
          >
            New Bot
          </Link>
        </p>
      ) : null}
      <DoneTasks done={list.done} />
      {hiddenCount ? (
        <HiddenSection
          agents={hiddenBots}
          byId={byId}
          pages={hidden}
          personal={personal}
        />
      ) : null}
    </>
  );
}

type BotPages = UseInfiniteQueryResult<InfiniteData<BotPage>>;

/**
 * Every Bot the pages read so far, in the server's order, that a list shows (`useListedBot`, the one
 * rule every list of Bots reads).
 */
function botsOf(
  listed: (botId: string) => boolean,
  pages: BotPages,
): AgentProfile[] {
  return (pages.data?.pages.flatMap((page) => page.bots) ?? []).filter((bot) =>
    listed(bot.id),
  );
}

/**
 * The next page of a section, offered only when the server says there is one, as on Teams. A
 * section drawn from two lists (the personal edition's Included) reads the first until it ends.
 */
function ShowMore({ pages, section }: { pages: BotPages[]; section: string }) {
  const next = pages.find((one) => one.hasNextPage);
  if (!next) return null;
  const busy = pages.some((one) => one.isFetchingNextPage);
  return (
    <Button
      // To a screen reader it says which list it adds to; each section has one.
      aria-label={`Show more ${section}`}
      // Its own width, as under a section's rows: the page's column would stretch it.
      className="mt-4 self-start"
      disabled={busy}
      onClick={() => void next.fetchNextPage()}
      size="sm"
      variant="outline"
    >
      {busy ? "Loading…" : "Show more"}
    </Button>
  );
}

/**
 * What a search found, the server's answer across every section: one list in the roster's own
 * order, and the hidden Bots it found under it, where a person who hid one looks for it. Where
 * OpenBot offers it, the conversations the search found by their own words follow in a section of
 * their own (`ConversationMatches`), and "No matches" is said only when neither found anything.
 */
function SearchResults({
  found,
  foundHidden,
  byId,
  query,
  conversations,
}: {
  found: BotPages;
  foundHidden: BotPages;
  byId: Map<string, BotAttention>;
  query: string;
  conversations: BotsConversationSearch;
}) {
  const listed = useListedBot();
  if (found.isPending || foundHidden.isPending) return null;
  const conversationMatches = conversations.searching ? (
    <ConversationMatches search={conversations} />
  ) : null;
  if (found.error && found.data === undefined)
    return (
      <>
        <p className="mt-4 text-destructive text-sm" role="alert">
          {loadFailure(found.error, "Couldn't search your Bots. Try again.")}
        </p>
        {conversationMatches}
      </>
    );
  const shown = botsOf(listed.shows, found);
  const hiddenOnes = botsOf(listed.shows, foundHidden);
  if (shown.length === 0 && hiddenOnes.length === 0) {
    const noBots = (
      <PageEmpty icon={IconSearch} title="No matches">
        {`No Bot matches "${query}". Clear the search to see them all.`}
      </PageEmpty>
    );
    if (!conversations.searching) return noBots;
    const { results, settled } = conversations;
    // Neither found anything: one empty state for both.
    if (settled && results.data?.length === 0)
      return (
        <PageEmpty icon={IconSearch} title="No matches">
          {`No Bot or conversation matches "${query}". Clear the search to see all your Bots.`}
        </PageEmpty>
      );
    // A conversation search that failed says so itself; the Bots' answer is still no.
    return (
      <>
        {settled && results.data === undefined && !results.isPending
          ? noBots
          : null}
        {conversationMatches}
      </>
    );
  }
  return (
    <>
      {/*
       * Straight under the search box, as Teams' results are: a section with no heading only left
       * its gap, an empty band between the box and the first match.
       */}
      {shown.length ? (
        <>
          <RosterRows agents={shown} byId={byId} />
          <ShowMore pages={[found]} section="Bots that match" />
        </>
      ) : null}
      {hiddenOnes.length ? (
        <PageSection title="Hidden">
          <RosterRows agents={hiddenOnes} byId={byId} />
          <ShowMore pages={[foundHidden]} section="hidden Bots that match" />
        </PageSection>
      ) : null}
      {conversationMatches}
    </>
  );
}

/**
 * The Bots this person hid, folded until asked for: a way back for somebody who hid something, not
 * a fourth list everybody reads past. A Bot's page is where Unhide lives. The personal edition has
 * nobody else with a list, so it doesn't say only theirs changed.
 */
function HiddenSection({
  agents,
  byId,
  pages,
  personal,
}: {
  agents: AgentProfile[];
  byId: Map<string, BotAttention>;
  pages: BotPages;
  personal: boolean;
}) {
  const [open, setOpen] = useState(false);
  // How many is known once the last page is in; until then it says at least how many.
  const count = pages.hasNextPage
    ? `More than ${agents.length} Bots`
    : `${agents.length} ${agents.length === 1 ? "Bot" : "Bots"}`;
  return (
    <PageSection
      action={
        // Short on screen; to a screen reader it says which list it opens, beside Done's own Show.
        <Button
          aria-expanded={open}
          aria-label={open ? "Hide hidden Bots" : "Show hidden Bots"}
          onClick={() => setOpen(!open)}
          size="sm"
          variant="ghost"
        >
          {open ? "Hide" : "Show"}
        </Button>
      }
      description={`${count} you hid.${personal ? "" : " Only your list changes."}`}
      title="Hidden"
    >
      {open ? (
        <>
          <RosterRows agents={agents} byId={byId} />
          <ShowMore pages={[pages]} section="hidden Bots" />
        </>
      ) : null}
    </PageSection>
  );
}

function RosterRows({
  agents,
  byId,
}: {
  agents: AgentProfile[];
  byId: Map<string, BotAttention>;
}) {
  return (
    <PageRows>
      {agents.map((agent, index) => (
        <Fragment key={agent.id}>
          {index > 0 ? <Separator /> : null}
          <RosterRow agent={agent} state={byId.get(agent.id)} />
        </Fragment>
      ))}
    </PageRows>
  );
}

/**
 * One Bot, opening its page. The count is everything from it that waits on the person, its
 * check-in items and tasks included, so a Bot whose items are listed under Needs you still says so
 * wherever it sits.
 */
function RosterRow({
  agent,
  state,
}: {
  agent: AgentProfile;
  state: BotAttention | undefined;
}) {
  const stopped = useStoppedTasks();
  /*
   * A Bot nobody owns is the organization's, used by everyone in it, and only an admin gives it
   * apps: said on its row, so nobody takes it for a Bot of their own (found in dogfooding).
   */
  const team =
    useQuery(deploymentCapabilitiesQueryOptions()).data?.edition === "team";
  const shared = team && agent.ownerless === true;
  /*
   * A Bot whose Proactivity paused says so here as on its tab, from the one answer every screen
   * reads (`useBotLooking`): it has stopped looking until the person turns it back on.
   */
  const proactivityPaused = useBotLooking(agent.id)?.state === "paused";
  const summary = [
    state?.paused ? "Paused" : "",
    proactivityPaused ? PROACTIVITY_PAUSED : "",
    state ? attentionSummary(state, stopped(agent.id)) : "",
  ]
    .filter(Boolean)
    .join(" · ");
  /*
   * THE CHIEF OF STAFF IS ONE PLACE. Its row opens its conversation, as its row in Conversations does.
   * No count: what it raised is under Needs you, with every other Bot's.
   *
   * Today's design only. The new design lists no Chief of Staff (`useListedBot`), and this read would
   * make one for a person who has none, on merely opening the page: so it waits for the server to
   * say this is today's design.
   */
  const todays = useQuery(redesignQueryOptions()).data === false;
  const chief = useQuery({
    ...chiefOfStaffQueryOptions(),
    enabled: todays,
    select: (answer) =>
      answer.chiefOfStaff?.botId === agent.id
        ? answer.chiefOfStaff.conversationId
        : null,
  }).data;
  if (chief)
    return (
      <Item
        data-chief-of-staff-bot=""
        render={<Link params={{ channelId: chief }} to="/channel/$channelId" />}
        size="sm"
      >
        <ItemMedia>
          <AbstractAvatar
            finish={agent.finish}
            name={agent.name}
            seed={agent.avatarSeed}
            size={28}
          />
        </ItemMedia>
        <ItemContent>
          <ItemTitle>{agent.name}</ItemTitle>
          <ItemDescription>Your Chief of Staff</ItemDescription>
        </ItemContent>
        <ItemActions>
          <IconChevronRight className="size-4 text-muted-foreground" />
        </ItemActions>
      </Item>
    );
  const waiting = state ? waitingOnYou(state) : 0;
  return (
    <Item
      render={<Link params={{ agentId: agent.id }} to="/bots/$agentId" />}
      size="sm"
    >
      <ItemMedia>
        <AbstractAvatar
          finish={agent.finish}
          name={agent.name}
          seed={agent.avatarSeed}
          size={28}
        />
      </ItemMedia>
      <ItemContent>
        <ItemTitle>{agent.name}</ItemTitle>
        <ItemDescription>
          {[
            summary || shownSubtitle(agent.title),
            shared ? SHARED_BOT_LINE : "",
          ]
            .filter(Boolean)
            .join(" · ")}
        </ItemDescription>
      </ItemContent>
      <ItemActions>
        {waiting > 0 ? (
          <span className="rounded-full bg-primary px-1.5 text-xs font-medium text-primary-foreground tabular-nums">
            {waiting}
          </span>
        ) : null}
        <IconChevronRight className="size-4 text-muted-foreground" />
      </ItemActions>
    </Item>
  );
}
