import {
  keepPreviousData,
  useInfiniteQuery,
  useMutation,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { IconSearch } from "@/components/icons";
import { Button } from "@/components/ui/button";
import {
  InputGroup,
  InputGroupAddon,
  InputGroupInput,
} from "@/components/ui/input-group";
import {
  type AgentProfile,
  botPagesQueryOptions,
  botsByIdQueryOptions,
} from "@/lib/agents/queries";
import { BOT_SEARCH_MAX, useBotSearch } from "@/lib/agents/search";
import { failureSaid, loadFailure } from "@/lib/load-failure";
import { setPluginGrantMutationOptions } from "@/lib/plugins/mutations";

/** How many of the person's own Bots show before Show more. */
const OWN_PAGE = 20;

/**
 * The person's own Bots, a page at a time and by name, matching `search` when there is one: the
 * ones they pinned (the list's `pinned` section, which holds pinned Bots of every owner, so only
 * their own are kept), then the rest of their own (`mine`). Never the whole list.
 */
function useOwnBots(search: string) {
  const pinned = useInfiniteQuery({
    ...botPagesQueryOptions({
      group: "pinned",
      orderBy: "name",
      search,
      limit: OWN_PAGE,
    }),
    placeholderData: keepPreviousData,
  });
  const mine = useInfiniteQuery({
    ...botPagesQueryOptions({
      group: "mine",
      orderBy: "name",
      search,
      limit: OWN_PAGE,
    }),
    placeholderData: keepPreviousData,
  });
  const answered = pinned.data !== undefined && mine.data !== undefined;
  const bots = answered
    ? [
        ...(pinned.data?.pages.flatMap((page) => page.bots) ?? []).filter(
          (bot) => bot.mine,
        ),
        ...(mine.data?.pages.flatMap((page) => page.bots) ?? []),
      ]
    : undefined;
  return {
    bots,
    error: pinned.error ?? mine.error,
    hasMore: pinned.hasNextPage || mine.hasNextPage,
    loadingMore: pinned.isFetchingNextPage || mine.isFetchingNextPage,
    loadMore: () => {
      if (pinned.hasNextPage) void pinned.fetchNextPage();
      if (mine.hasNextPage) void mine.fetchNextPage();
    },
  };
}

const byName = (one: AgentProfile, other: AgentProfile) =>
  one.name.localeCompare(other.name, undefined, { sensitivity: "base" }) ||
  one.id.localeCompare(other.id);

/**
 * Which of your Agents carry this skill.
 *
 * WITHOUT THIS THE SKILL DOES NOTHING. A skill reaches a Bot's `/` menu only through a grant: the
 * menu is fed by the Bot's grants (listBotGrants), which return what that Bot HOLDS, and a row in
 * `plugin_grants` IS the grant — absence is the refusal. A skill nobody granted is written, listed,
 * and invisible everywhere it would actually be used.
 *
 * ONLY BOTS THIS PERSON OWNS. The server's rule is that somebody may put THEIR OWN skill on a Bot
 * THEY OWN, and neither half alone is enough — a skill one person wrote would otherwise change how a
 * shared Bot answers everybody. Offering the others here and having them refused on click would be
 * a worse answer than not offering them.
 *
 * A PAGE AT A TIME. The Bots that carry it are read by id and always shown first, whatever their
 * place in the list; then the person's own Bots, by name, twenty at a time with Show more. Somebody
 * with more own Bots than one page gets a search box, which the server answers.
 */
export function SkillAgents({
  slug,
  grantedTo,
}: {
  slug: string;
  grantedTo: string[];
}) {
  const held = new Set(grantedTo);
  const search = useBotSearch();
  const own = useOwnBots(search.query);
  const carrying = useQuery({
    ...botsByIdQueryOptions(grantedTo),
    placeholderData: keepPreviousData,
  });
  /*
   * The Bots switched on or off on this visit, so a button doesn't move or vanish under the pointer
   * when the skill's grants are read again.
   */
  const [touched, setTouched] = useState<Record<string, AgentProfile>>({});
  /* Once there has been more than one page of own Bots, the search box stays, typed in or not. */
  const [many, setMany] = useState(false);
  useEffect(() => {
    if (own.hasMore && search.query === "") setMany(true);
  }, [own.hasMore, search.query]);

  // The last press the server refused, said once below. Each Bot's button writes on its own.
  const [error, setError] = useState<Error | null>(null);

  const first = [
    ...new Map(
      [
        ...(carrying.data ?? []).filter((bot) => bot.mine),
        ...Object.values(touched),
      ].map((bot) => [bot.id, bot] as const),
    ).values(),
  ].sort(byName);
  const firstIds = new Set(first.map((bot) => bot.id));
  const rest = (own.bots ?? []).filter((bot) => !firstIds.has(bot.id));
  const shown = [...first, ...rest];
  const searching = search.typed.trim() !== "";
  const readingCarrying = grantedTo.length > 0 && carrying.data === undefined;

  if (own.bots === undefined || readingCarrying) {
    if (own.error ?? carrying.error)
      return (
        <p className="mt-2 text-destructive text-xs" role="alert">
          {loadFailure(
            own.error ?? carrying.error,
            "Couldn't load your Bots. Try again in a moment.",
          )}
        </p>
      );
    return null;
  }

  return (
    <div className="mt-2 flex flex-col gap-2">
      {many ? (
        <InputGroup className="max-w-xs">
          <InputGroupAddon>
            <IconSearch />
          </InputGroupAddon>
          <InputGroupInput
            aria-label="Search your Bots"
            autoComplete="off"
            maxLength={BOT_SEARCH_MAX}
            onChange={(event) => search.setTyped(event.target.value)}
            placeholder="Search your Bots"
            spellCheck={false}
            value={search.typed}
          />
        </InputGroup>
      ) : null}
      {shown.length === 0 && !searching ? (
        <p className="text-muted-foreground text-xs">
          You don't have a Bot of your own yet.
        </p>
      ) : (
        <>
          <div className="flex flex-wrap gap-2">
            {shown.map((agent) => (
              <SkillAgentButton
                agent={agent}
                key={agent.id}
                on={held.has(agent.id)}
                onPress={() => {
                  setError(null);
                  setTouched((now) => ({ ...now, [agent.id]: agent }));
                }}
                onRefused={setError}
                slug={slug}
              />
            ))}
            {own.hasMore ? (
              <Button
                disabled={own.loadingMore}
                onClick={own.loadMore}
                size="sm"
                type="button"
                variant="ghost"
              >
                {own.loadingMore ? "Loading…" : "Show more"}
              </Button>
            ) : null}
          </div>
          {searching && rest.length === 0 && search.query !== "" ? (
            <p className="text-muted-foreground text-xs">
              {`None of your other Bots match “${search.typed.trim()}”.`}
            </p>
          ) : null}
          <p className="text-muted-foreground text-xs">
            Bots you pick here offer <code>/{slug}</code> when you type{" "}
            <code>/</code>.
          </p>
        </>
      )}
      {error ? (
        <p className="text-destructive text-xs" role="alert">
          {failureSaid(error)}
        </p>
      ) : null}
    </div>
  );
}

/**
 * One of your Bots, on or off for this skill, with its own write: pressing it leaves every other Bot's
 * button as it was. It shows the pressed state, dimmed, until the server answers.
 */
function SkillAgentButton({
  agent,
  slug,
  on,
  onPress,
  onRefused,
}: {
  agent: AgentProfile;
  slug: string;
  /** What the server last said. */
  on: boolean;
  onPress: () => void;
  onRefused: (error: Error) => void;
}) {
  const queryClient = useQueryClient();
  const grant = useMutation(setPluginGrantMutationOptions(queryClient));
  const shown = grant.isPending ? (grant.variables?.granted ?? on) : on;
  return (
    <Button
      // A toggle, said so to a screen reader as well as by its fill.
      aria-pressed={shown}
      disabled={grant.isPending}
      /* `on` is the current state, so a click asks for its opposite. */
      onClick={() => {
        onPress();
        grant.mutate(
          { agentId: agent.id, granted: !on, kind: "skill", ref: slug },
          { onError: onRefused },
        );
      }}
      size="sm"
      type="button"
      /*
       * The state is the fill, not a tick alone: a row of outline buttons where one
       * carries a small mark reads as a list of choices rather than as a set of
       * switches, and which are on has to survive a glance.
       */
      variant={shown ? "default" : "outline"}
    >
      {agent.name}
    </Button>
  );
}
