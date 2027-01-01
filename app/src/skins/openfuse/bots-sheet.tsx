import {
  keepPreviousData,
  useInfiniteQuery,
  useQuery,
} from "@tanstack/react-query";
import { Link, useNavigate, useRouterState } from "@tanstack/react-router";
import { AbstractAvatar } from "@/components/agents/abstract-avatar";
import {
  attentionSummary,
  useStoppedTasks,
  waitingOnYou,
} from "@/components/bot-profile/attention";
import {
  IconBolt,
  IconCheck,
  IconPlus,
  IconSearch,
  IconUserCircle,
} from "@/components/icons";
import { InputGroupAddon } from "@/components/ui/input-group";
import { Item, ItemContent, ItemTitle } from "@/components/ui/item";
import { SearchInput } from "@/components/ui/search-input";
import {
  type AgentProfile,
  botPagesQueryOptions,
  botsByIdQueryOptions,
} from "@/lib/agents/queries";
import { BOT_SEARCH_MAX, useBotSearch } from "@/lib/agents/search";
import { shownSubtitle } from "@/lib/agents/subtitle";
import { botAttentionQueryOptions } from "@/lib/bot-lifecycle/queries";
import { channelListQueryOptions } from "@/lib/channels/queries";
import { appConfig } from "@/lib/generated/application-config";
import { loadFailureText, unavailableSaid } from "@/lib/load-failure";
import { cn } from "@/lib/utils";
import { chooseBot } from "./chosen-bot";
import { useFuse } from "./context";
import { mainChannel, tabFor } from "./model";
import {
  Divider,
  ErrorNotice,
  FuseButton,
  FuseSheet,
  fuseText,
  LinkRow,
} from "./ui";

/** How many Bots the sheet lists before Show more. */
const PAGE = 20;

const byName = (one: AgentProfile, other: AgentProfile) =>
  one.name.localeCompare(other.name, undefined, { sensitivity: "base" }) ||
  one.id.localeCompare(other.id);

/**
 * A search box in this look's sheets: the shared search box, with its ×, drawn as this look's
 * fields are, tall and round, the border its focus colour and no ring. Its icon's addon is
 * `fuseSearchIcon`.
 */
export const fuseSearchBox =
  "h-auto min-h-[45px] rounded-[19px] border-border bg-card hover:border-border has-[[data-slot=input-group-control]:focus-visible]:border-[var(--openfuse-focus)] has-[[data-slot=input-group-control]:focus-visible]:ring-0 [&>input]:h-auto [&>input]:py-3 [&>input]:text-[16px] [&>input]:leading-(--text-sm--line-height)";

/** The search icon's place in `fuseSearchBox`: 16px in from the outer edge, the words 8px after it. */
export const fuseSearchIcon = "pr-0.75 pl-3.75";

/**
 * Who sits at the centre of the frame. This look has one agent; OpenBot has a roster, so this is the
 * one place the difference shows, and it stays a sheet behind the name rather than a fixture.
 *
 * A PAGE AT A TIME. The Bot at the centre and the Bots waiting on the person come first, read by id,
 * so neither is ever lost past a page; then every Bot by name, twenty at a time with Show more. A
 * search box above asks the server, so a Bot past the first page is found by typing its name.
 */
export function BotsSheet({
  onClose,
  openChat,
}: {
  onClose: () => void;
  /**
   * How choosing a Bot on Chat opens its chat. Absent (today's frame), its one-to-one conversation
   * from the roster; the new design's frame opens the server's main chat with it.
   */
  openChat?: (agentId: string) => void;
}) {
  const { bot: centre, userId } = useFuse();
  const search = useBotSearch();
  const searching = search.query !== "";
  const pages = useInfiniteQuery({
    ...botPagesQueryOptions({
      search: search.query,
      orderBy: "name",
      limit: PAGE,
    }),
    placeholderData: keepPreviousData,
  });
  const attention = useQuery(botAttentionQueryOptions());
  const stopped = useStoppedTasks();
  const waitingIds = (attention.data ?? [])
    .filter((entry) => attentionSummary(entry, stopped(entry.botId)) !== "")
    .map((entry) => entry.botId);
  const waiting = useQuery({
    ...botsByIdQueryOptions(waitingIds),
    placeholderData: keepPreviousData,
  });
  const channels = useInfiniteQuery(channelListQueryOptions());
  const pathname = useRouterState({
    select: (state) => state.location.pathname,
  });
  const navigate = useNavigate();

  const choose = (agentId: string) => {
    if (userId) chooseBot(userId, agentId);
    onClose();
    // On Chat, choosing a Bot means talking to it; elsewhere the tab stays and follows the Bot.
    if (tabFor(pathname) !== "chat") return;
    if (openChat) {
      openChat(agentId);
      return;
    }
    const main = mainChannel(agentId, channels.data);
    void (main
      ? navigate({ to: "/channel/$channelId", params: { channelId: main.id } })
      : navigate({ to: "/channel/new", search: { agent: agentId } }));
  };

  /* With nothing typed: the centre, then who waits on you, then every Bot by name. */
  const first = searching
    ? []
    : [
        ...(centre ? [centre] : []),
        ...(waiting.data ?? [])
          .filter((bot) => !bot.hidden && bot.id !== centre?.id)
          .sort(byName),
      ];
  const firstIds = new Set(first.map((bot) => bot.id));
  const listed = pages.data?.pages.flatMap((page) => page.bots);
  const shown = [
    ...first,
    ...(listed ?? []).filter((bot) => !firstIds.has(bot.id)),
  ];
  const settled =
    search.typed.trim() === search.query && !pages.isPlaceholderData;

  return (
    <FuseSheet
      onClose={onClose}
      subtitle={`Choose who is at the centre of ${appConfig.brand.productName}.`}
      title="Your Bots"
    >
      <div className="flex flex-col gap-3.5">
        <SearchInput
          aria-label="Search your Bots"
          autoComplete="off"
          className={fuseSearchBox}
          maxLength={BOT_SEARCH_MAX}
          onChange={(event) => search.setTyped(event.target.value)}
          placeholder="Search your Bots"
          spellCheck={false}
          value={search.typed}
        >
          <InputGroupAddon className={fuseSearchIcon}>
            <IconSearch aria-hidden="true" />
          </InputGroupAddon>
        </SearchInput>
        {listed === undefined && pages.error ? (
          <ErrorNotice
            error={loadFailureText(
              pages.error,
              "Couldn't load your Bots. Try again in a moment.",
            )}
            held={unavailableSaid(pages.error) !== undefined}
          />
        ) : listed === undefined ? null : shown.length === 0 ? (
          settled ? (
            <p className={fuseText.muted}>
              {searching
                ? `No Bots match “${search.query}”. Try other words.`
                : "You don't have a Bot yet."}
            </p>
          ) : null
        ) : (
          <div className="flex flex-col">
            {shown.map((agent) => (
              <BotRow
                agent={agent}
                attention={attention.data?.find(
                  (entry) => entry.botId === agent.id,
                )}
                key={agent.id}
                onChoose={() => choose(agent.id)}
                selected={agent.id === centre?.id}
                stopped={stopped(agent.id)}
              />
            ))}
            {pages.hasNextPage && !pages.isPlaceholderData ? (
              <FuseButton
                className="mt-2 self-start"
                disabled={pages.isFetchingNextPage}
                onClick={() => void pages.fetchNextPage()}
                small
                type="button"
              >
                {pages.isFetchingNextPage ? "Loading…" : "Show more"}
              </FuseButton>
            ) : null}
          </div>
        )}
        <Divider className="my-1" />
        <div>
          {centre ? (
            <LinkRow
              detail="Setup, access, sharing and activity"
              icon={IconUserCircle}
              render={
                <Link
                  onClick={onClose}
                  params={{ agentId: centre.id }}
                  to="/bots/$agentId"
                />
              }
              title={`${centre.name}'s page`}
            />
          ) : null}
          <LinkRow
            detail="Yours, shared with you, and your organization's"
            icon={IconBolt}
            render={<Link onClick={onClose} to="/bots" />}
            tint="plain"
            title="All Bots"
          />
          <LinkRow
            detail="Describe what it should do"
            icon={IconPlus}
            render={
              <Link onClick={onClose} search={{ new: true }} to="/bots" />
            }
            tint="plain"
            title="New Bot"
          />
        </div>
      </div>
    </FuseSheet>
  );
}

/** One Bot in the sheet: its avatar, its name, and what waits on you or what it does. */
function BotRow({
  agent,
  attention,
  stopped,
  selected,
  onChoose,
}: {
  agent: AgentProfile;
  attention: Parameters<typeof waitingOnYou>[0] | undefined;
  stopped: number;
  selected: boolean;
  onChoose: () => void;
}) {
  const asks = attention ? waitingOnYou(attention) : 0;
  const summary = attention ? attentionSummary(attention, stopped) : "";
  return (
    <Item
      aria-pressed={selected}
      className={cn(
        "flex-nowrap gap-3.5 rounded-[18px] border-0 px-2 py-2 text-left [a,button]:hover:bg-[var(--openfuse-hover)]",
        selected &&
          "bg-[var(--openfuse-selected)] [a,button]:hover:bg-[var(--openfuse-selected)]",
      )}
      render={<button onClick={onChoose} type="button" />}
    >
      <AbstractAvatar
        finish={agent.finish}
        name={agent.name}
        seed={agent.avatarSeed}
        size={44}
      />
      <ItemContent className="min-w-0 gap-0.5">
        <ItemTitle className={cn(fuseText.body, "font-medium")}>
          {agent.name}
        </ItemTitle>
        <span className={cn(fuseText.small, "line-clamp-1")}>
          {asks
            ? `Needs you · ${summary}`
            : summary ||
              (agent.title && shownSubtitle(agent.title)) ||
              agent.roleDescription}
        </span>
      </ItemContent>
      {selected ? (
        <IconCheck
          aria-hidden="true"
          className="size-[18px] shrink-0 text-[var(--openfuse-accent)]"
        />
      ) : summary ? (
        <span
          aria-hidden="true"
          className="size-2 shrink-0 rounded-full bg-[var(--openfuse-accent)]"
        />
      ) : null}
    </Item>
  );
}
