import { useInfiniteQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import * as React from "react";
import { useEffect, useState } from "react";
import { IconChevronRight, IconSearch } from "@/components/icons";
import { LoadingRows } from "@/components/layout/loading-rows";
import { PageEmpty, PageRows } from "@/components/layout/page-shell";
import { reachWords } from "@/components/manage/paged-bots";
import { Button } from "@/components/ui/button";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemTitle,
} from "@/components/ui/item";
import { SearchInput } from "@/components/ui/search-input";
import { Separator } from "@/components/ui/separator";
import { appToolsQueryOptions, TOOLS_PAGE } from "@/lib/apps/queries";
import { loadFailure } from "@/lib/load-failure";
import { useManagePaths } from "@/lib/manage-paths";
import { SEARCH_MAX } from "@/lib/people/queries";
import {
  byToolMatch,
  toolInWords,
  toolMatches,
} from "@/lib/plugins/tool-words";

/** What a row of the Tools list shows of one tool. */
type ToolRow = {
  name: string;
  ref: string;
  description: string;
  effect: string;
  grantedTo: readonly string[];
};

/**
 * An app's tools on its page, a page at a time, with a search above them.
 *
 * Every row is the tool in the words Activity uses and what it does in one sentence (`toolInWords`).
 *
 * In the team edition the tools are read from the server a page at a time (listAppTools), so an app
 * of hundreds of actions draws fifty, and its search asks the server, so an action past the first
 * page is found. Each row opens the tool's own page and says how many Bots may use it.
 *
 * In the personal edition the rows are ordered by their words (`listed`), which only the page can
 * work out: they are drawn fifty at a time and searched here.
 */
export function AppToolRows({
  appId,
  personal,
  listed,
  botCount,
  countPending = false,
}: {
  appId: string;
  personal: boolean;
  /** Every tool in the personal edition's order. Unused in the team edition. */
  listed: readonly ToolRow[];
  /** How many Bots the grant counts are out of, or null when that isn't known (`reachWords`). */
  botCount: number | null;
  /** The Bots are still being read: no count yet, rather than one out of the wrong total. */
  countPending?: boolean;
}) {
  const [search, setSearch] = useState("");
  // Debounced, so typing a name is one request rather than one per keystroke.
  const [query, setQuery] = useState("");
  useEffect(() => {
    const timer = setTimeout(() => setQuery(search.trim()), 250);
    return () => clearTimeout(timer);
  }, [search]);

  return (
    <>
      <SearchInput
        aria-label="Search tools"
        className="mt-2"
        maxLength={SEARCH_MAX}
        onChange={(event) => setSearch(event.target.value)}
        placeholder="Search tools"
        value={search}
      />
      {personal ? (
        // Keyed by the search, so a new one starts again at the first fifty.
        <PersonalTools
          appId={appId}
          key={query}
          listed={listed}
          query={query}
        />
      ) : (
        <TeamTools
          appId={appId}
          botCount={botCount}
          countPending={countPending}
          query={query}
        />
      )}
    </>
  );
}

function TeamTools({
  appId,
  botCount,
  countPending,
  query,
}: {
  appId: string;
  botCount: number | null;
  countPending: boolean;
  query: string;
}) {
  const paths = useManagePaths();
  const tools = useInfiniteQuery(appToolsQueryOptions(appId, query));
  const rows = tools.data?.pages.flatMap((page) => page.tools) ?? [];
  const total = tools.data?.pages[0]?.total ?? 0;

  if (tools.isPending)
    return <LoadingRows className="mt-2" label="Loading its tools" rows={3} />;
  if (tools.error && rows.length === 0)
    return (
      <div className="mt-4 flex flex-wrap items-center gap-3" role="alert">
        <p className="text-destructive text-sm">
          {loadFailure(tools.error, "Couldn't load its tools. Try again.")}
        </p>
        <Button
          disabled={tools.isFetching}
          onClick={() => void tools.refetch()}
          size="sm"
          type="button"
          variant="outline"
        >
          Retry
        </Button>
      </div>
    );
  if (rows.length === 0) return <NoMatches query={query} />;
  return (
    <>
      <Rows
        rows={rows}
        row={(tool) => {
          // In words and what it does, as every list of tools says them; the stored name is on its page.
          const { label, summary } = toolInWords(appId, tool);
          return (
            <Item
              // A real link with no children: children passed to `render` replace the row's own.
              render={<Link {...paths.pluginTool(appId, tool.name)} />}
              size="sm"
            >
              <ItemContent>
                <ItemTitle>{label}</ItemTitle>
                {summary ? <ItemDescription>{summary}</ItemDescription> : null}
              </ItemContent>
              <ItemActions>
                {countPending ? null : (
                  <span className="text-muted-foreground text-xs">
                    {reachWords(tool.grantedTo.length, botCount)}
                  </span>
                )}
                <Effect effect={tool.effect} />
                <IconChevronRight className="size-4 shrink-0 text-muted-foreground" />
              </ItemActions>
            </Item>
          );
        }}
      />
      <More
        error={tools.isFetchNextPageError ? tools.error : null}
        loading={tools.isFetchingNextPage}
        onMore={() => void tools.fetchNextPage()}
        shown={rows.length}
        total={tools.hasNextPage ? total : rows.length}
      />
    </>
  );
}

function PersonalTools({
  appId,
  listed,
  query,
}: {
  appId: string;
  listed: readonly ToolRow[];
  query: string;
}) {
  const [shown, setShown] = useState(TOOLS_PAGE);
  const matching = query
    ? byToolMatch(
        appId,
        listed.filter((tool) => toolMatches(appId, tool, query)),
        query,
      )
    : listed;
  if (matching.length === 0) return <NoMatches query={query} />;
  return (
    <>
      <Rows
        rows={matching.slice(0, shown)}
        row={(tool) => {
          const { label, summary } = toolInWords(appId, tool);
          return (
            <Item size="sm">
              <ItemContent>
                <ItemTitle>{label}</ItemTitle>
                {summary ? <ItemDescription>{summary}</ItemDescription> : null}
              </ItemContent>
              <ItemActions>
                <Effect effect={tool.effect} />
              </ItemActions>
            </Item>
          );
        }}
      />
      <More
        error={null}
        loading={false}
        onMore={() => setShown((count) => count + TOOLS_PAGE)}
        shown={Math.min(shown, matching.length)}
        total={matching.length}
      />
    </>
  );
}

function Rows<T extends { ref: string }>({
  rows,
  row,
}: {
  rows: readonly T[];
  row: (tool: T) => React.ReactNode;
}) {
  return (
    <PageRows>
      {rows.map((tool, index) => (
        <React.Fragment key={tool.ref}>
          {row(tool)}
          {index !== rows.length - 1 && <Separator />}
        </React.Fragment>
      ))}
    </PageRows>
  );
}

/**
 * The effect, not a description. It is what a boundary written about writes evaluates, and an
 * operator writing that rule has no other way to know.
 */
function Effect({ effect }: { effect: string }) {
  return (
    <span
      className={
        effect === "write"
          ? "text-warning text-xs"
          : "text-muted-foreground text-xs"
      }
    >
      {effect === "write" ? "changes things" : "reads"}
    </span>
  );
}

function NoMatches({ query }: { query: string }) {
  return (
    <PageEmpty icon={IconSearch} title="No matches">
      {`No tool matches "${query}". Clear the search to see them all.`}
    </PageEmpty>
  );
}

/**
 * Show more, under a list that holds more than it shows, with how many it shows of how many. Nothing
 * once every tool is shown.
 */
function More({
  shown,
  total,
  loading,
  error,
  onMore,
}: {
  shown: number;
  total: number;
  loading: boolean;
  error: unknown;
  onMore: () => void;
}) {
  if (shown >= total) return null;
  return (
    <div className="mt-3 flex flex-col items-start gap-2">
      {error ? (
        <p className="text-destructive text-sm" role="alert">
          {loadFailure(error, "Couldn't load more tools. Try again.")}
        </p>
      ) : null}
      <div className="flex items-center gap-3">
        <Button
          disabled={loading}
          onClick={onMore}
          size="sm"
          type="button"
          variant="outline"
        >
          {loading ? "Loading…" : "Show more"}
        </Button>
        <span className="text-muted-foreground text-xs tabular-nums">
          {`Showing ${shown} of ${total}`}
        </span>
      </div>
    </div>
  );
}
