import { useInfiniteQuery, useMutation, useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import * as React from "react";
import { useEffect, useState } from "react";
import { LabelSelect } from "@/components/approvals/rules";
import {
  IconChevronRight,
  IconInfoCircle,
  IconSearch,
} from "@/components/icons";
import { LoadingRows } from "@/components/layout/loading-rows";
import { PageEmpty, PageRows } from "@/components/layout/page-shell";
import { reachWords } from "@/components/manage/paged-bots";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogBody,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemTitle,
} from "@/components/ui/item";
import { SearchInput } from "@/components/ui/search-input";
import { Separator } from "@/components/ui/separator";
import {
  approvalSettingsOptions,
  setTeamToolPermissionMutationOptions,
  setToolPermissionMutationOptions,
  type TeamToolLevel,
  type ToolLevel,
  teamToolPermissionsQueryOptions,
  toolPermissionsQueryOptions,
} from "@/lib/approvals";
import { appToolsQueryOptions, TOOLS_PAGE } from "@/lib/apps/queries";
import { failureSaid, loadFailure } from "@/lib/load-failure";
import { useManagePaths } from "@/lib/manage-paths";
import { SEARCH_MAX } from "@/lib/people/queries";
import {
  TOOL_KIND_INK,
  TOOL_KIND_LABEL,
  toolKind,
  toolKindSaid,
} from "@/lib/plugins/tool-kind";
import {
  byToolMatch,
  toolInWords,
  toolMatches,
} from "@/lib/plugins/tool-words";
import {
  type ActionGroup,
  GROUP_TITLES,
  groupOf,
} from "@/lib/tool-permissions/groups";
import { cn } from "@/lib/utils";
import { queryClient } from "@/query-client";

/** What a row of the Tools list shows of one tool. */
type ToolRow = {
  name: string;
  title?: string;
  ref: string;
  description: string;
  effect: string;
  /** The connector warns that it deletes or destroys something. */
  destructive: boolean;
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
 *
 * Every row has an info button after its name (`ToolAbout`): the connector's whole description,
 * what kind of tool it is and what its setting means, in a popover over the list.
 */
export function AppToolRows({
  appId,
  appName,
  personal,
  listed,
  botCount,
  countPending = false,
  levelsFor = personal ? "me" : "everybody",
}: {
  appId: string;
  /** The connector's name as its page shows it, for the info popover's sentences. */
  appName: string;
  personal: boolean;
  /** Every tool in the personal edition's order. Unused in the team edition. */
  listed: readonly ToolRow[];
  /**
   * How many Bots the grant counts are out of, or null when that isn't known (`reachWords`).
   * Undefined on a member's own list, which says nothing of the Bots and opens no tool's page.
   */
  botCount?: number | null;
  /** The Bots are still being read: no count yet, rather than one out of the wrong total. */
  countPending?: boolean;
  /** Whose level each row's select sets: the admin page's is everybody's, any other the reader's. */
  levelsFor?: ToolLevelsFor;
}) {
  const [search, setSearch] = useState("");
  // Debounced, so typing a name is one request rather than one per keystroke.
  const [query, setQuery] = useState("");
  useEffect(() => {
    const timer = setTimeout(() => setQuery(search.trim()), 250);
    return () => clearTimeout(timer);
  }, [search]);
  const levels = useToolLevels(levelsFor, !personal);

  return (
    <ToolLevelsContext.Provider value={levels}>
      <ToolLevelsNotice />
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
          appName={appName}
          key={query}
          listed={listed}
          query={query}
        />
      ) : (
        <TeamTools
          appId={appId}
          appName={appName}
          botCount={botCount}
          countPending={countPending}
          query={query}
        />
      )}
    </ToolLevelsContext.Provider>
  );
}

function TeamTools({
  appId,
  appName,
  botCount,
  countPending,
  query,
}: {
  appId: string;
  appName: string;
  /** Undefined on a member's own list: no Bot counts, and no tool page to open. */
  botCount: number | null | undefined;
  countPending: boolean;
  query: string;
}) {
  const ownList = botCount === undefined;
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
          // A member's own list: the action, what it does, and their level. Its page is an admin's.
          if (ownList)
            return (
              <Item size="sm">
                <ItemContent>
                  <ItemTitle>
                    {label}
                    <ToolAbout appName={appName} label={label} tool={tool} />
                  </ItemTitle>
                  {summary ? (
                    <ItemDescription>{summary}</ItemDescription>
                  ) : null}
                </ItemContent>
                <ItemActions>
                  <ToolKindLabel tool={tool} />
                  <ToolLevelSelect appId={appId} label={label} tool={tool} />
                </ItemActions>
              </Item>
            );
          return (
            /*
             * The whole row opens the tool's page, but it holds a select of its own, and a control
             * can't sit inside a link. So the title is the link, its box stretched over the row,
             * and the select sits above it (the stretched-link pattern the Artifacts tiles use).
             */
            <Item className="relative has-[a:hover]:bg-muted" size="sm">
              <ItemContent>
                <ItemTitle>
                  <Link
                    {...paths.pluginTool(appId, tool.name)}
                    className="outline-none after:absolute after:inset-0 after:rounded-lg focus-visible:after:ring-3 focus-visible:after:ring-ring"
                  >
                    {label}
                  </Link>
                  <ToolAbout appName={appName} label={label} tool={tool} />
                </ItemTitle>
                {summary ? <ItemDescription>{summary}</ItemDescription> : null}
                {/* Under its words: the row's actions are full on a phone already. */}
                {tool.blockedByReadOnly ? (
                  <BlockedByReadOnly />
                ) : tool.blockedByGroup ? (
                  <BlockedByGroup group={groupOf(tool)} />
                ) : null}
              </ItemContent>
              <ItemActions>
                {/*
                 * Each fact on one line, and on a phone one under the other: squeezed beside the
                 * setting they broke into "1 of 7" over "Bots", and the setting read "Members cho…".
                 */}
                <span className="flex min-w-0 flex-wrap items-center gap-x-2 whitespace-nowrap">
                  {countPending ? null : (
                    <span className="text-muted-foreground text-xs">
                      {reachWords(tool.grantedTo.length, botCount ?? null)}
                    </span>
                  )}
                  <ToolKindLabel tool={tool} />
                </span>
                <ToolLevelSelect appId={appId} label={label} tool={tool} />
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
  appName,
  listed,
  query,
}: {
  appId: string;
  appName: string;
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
                <ItemTitle>
                  {label}
                  <ToolAbout appName={appName} label={label} tool={tool} />
                </ItemTitle>
                {summary ? <ItemDescription>{summary}</ItemDescription> : null}
              </ItemContent>
              <ItemActions>
                <ToolKindLabel tool={tool} />
                <ToolLevelSelect appId={appId} label={label} tool={tool} />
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

/** The per-action levels, as Claude Cowork's connector tool permissions name them. */
const TOOL_LEVEL_LABELS: Record<ToolLevel, string> = {
  always_allow: "Always allow",
  needs_approval: "Needs approval",
  always_ask: "Always ask",
  blocked: "Blocked",
};

/** An admin's level for everybody, as Claude's Owner controls for connectors name them. */
const TEAM_TOOL_LEVEL_LABELS: Record<TeamToolLevel, string> = {
  members_choose: "Members choose",
  always_ask: "Always ask",
  blocked: "Blocked",
};

/**
 * Whose level the Tools list sets: the signed-in person's own, for every one of their Bots (the
 * personal edition, and a member's own list on the app's page), or the organization's, for everybody
 * (Admin, on the app's page, in the team edition).
 */
export type ToolLevelsFor = "me" | "everybody";

/**
 * What the list's selects show and write. Offered only by a server with approval modes, which is the
 * one that serves tool permissions too: an older server is never asked. A person's own list also
 * reads what an admin set for everybody, which holds over their own (`teamLevels`); the organization's
 * list is offered where the server answers it.
 */
function useToolLevels(levelsFor: ToolLevelsFor, team: boolean) {
  const settings = useQuery(approvalSettingsOptions());
  const offered = settings.data?.preferences?.effectiveMode !== undefined;
  const levels = useQuery({
    ...toolPermissionsQueryOptions(),
    enabled: offered && levelsFor === "me",
  });
  const teamLevels = useQuery({
    ...teamToolPermissionsQueryOptions(),
    enabled: offered && team,
  });
  const write = useMutation(setToolPermissionMutationOptions(queryClient));
  const writeTeam = useMutation(
    setTeamToolPermissionMutationOptions(queryClient),
  );
  return {
    levelsFor,
    offered:
      offered &&
      (levelsFor === "me"
        ? levels.data !== undefined
        : teamLevels.data !== undefined),
    // The server refuses a person's change while the organization has people's own rules off.
    locked:
      levelsFor === "me" && settings.data?.team?.customRulesEnabled === false,
    levels: levels.data ?? {},
    teamLevels: teamLevels.data ?? {},
    write,
    writeTeam,
  };
}

type ToolLevelsState = ReturnType<typeof useToolLevels>;

const ToolLevelsContext = React.createContext<ToolLevelsState | null>(null);

/** What each of a person's own levels means, in a line under the info popover's kind. */
const TOOL_LEVEL_MEANS: Record<ToolLevel, string> = {
  always_allow:
    "Your Bots use it without asking. Deleting, sharing and paying still ask.",
  needs_approval: "Follows your approval mode.",
  always_ask: "Your Bots ask you every time.",
  blocked: "Your Bots never use it.",
};

/** What each of an admin's levels for everybody means, in the same place. */
const TEAM_TOOL_LEVEL_MEANS: Record<TeamToolLevel, string> = {
  members_choose: "Each person's own setting applies.",
  always_ask: "Everybody's Bots ask every time.",
  blocked: "No Bot in the organization uses it.",
};

/**
 * The level a row shows for one action, and whose it is: the organization's on the admin's list; on
 * a person's own, theirs, unless an admin set it for everybody, which holds unless the person's own is
 * stricter (Blocked under an admin's Always ask). One answer for the select and the info popover, so
 * the two never disagree.
 */
function shownLevel(
  levels: ToolLevelsState,
  ref: string,
  blockedByReadOnly = false,
  /** The kind turned off for everybody that blocks the action, if one does. */
  blockedByGroup: ActionGroup | null = null,
) {
  if (levels.levelsFor === "everybody") {
    const level = levels.teamLevels[ref] ?? "members_choose";
    return {
      label: TEAM_TOOL_LEVEL_LABELS[level],
      means: TEAM_TOOL_LEVEL_MEANS[level],
      adminHolds: false,
      blockedByReadOnly,
    };
  }
  /*
   * Read only holds over everything set for the action, the person's own and the admin's: the action
   * is blocked for every Bot until an admin turns read-only off. What the person set is kept.
   */
  if (blockedByReadOnly)
    return {
      level: "blocked" as ToolLevel,
      label: TOOL_LEVEL_LABELS.blocked,
      means: READ_ONLY_MEANS,
      adminHolds: true,
      blockedByReadOnly,
    };
  // So does a kind of action an admin turned off for everybody.
  if (blockedByGroup)
    return {
      level: "blocked" as ToolLevel,
      label: TOOL_LEVEL_LABELS.blocked,
      means: `An admin turned off ${GROUP_TITLES[blockedByGroup]} in this connector for everyone's Bots, including actions it adds later.`,
      adminHolds: true,
      blockedByReadOnly,
    };
  const byAdmin = levels.teamLevels[ref];
  const own = levels.levels[ref] ?? "needs_approval";
  const adminHolds =
    byAdmin !== undefined &&
    byAdmin !== "members_choose" &&
    !(own === "blocked" && byAdmin === "always_ask");
  const level = adminHolds ? (byAdmin as ToolLevel) : own;
  return {
    level,
    label: TOOL_LEVEL_LABELS[level],
    means: TOOL_LEVEL_MEANS[level],
    adminHolds,
    blockedByReadOnly,
  };
}

/** Why an action is blocked on a member's list when the connector is read-only for everybody. */
const READ_ONLY_MEANS =
  "An admin made this connector read-only for everyone's Bots. No Bot can use an action that may change something.";

/**
 * On the admin's list, an action Read only blocks. Its select still shows its own setting, which
 * applies again when read-only is turned off.
 */
function BlockedByReadOnly() {
  return (
    <span
      className="font-medium text-muted-foreground text-xs"
      data-blocked-by-read-only
    >
      Blocked by Read only
    </span>
  );
}

/**
 * On the admin's list, an action blocked because its kind is turned off for everybody (Action
 * permissions). Its select still shows its own setting, which applies again when the kind is back on.
 */
function BlockedByGroup({ group }: { group: ActionGroup }) {
  return (
    <span
      className="font-medium text-muted-foreground text-xs"
      data-blocked-by-group={group}
    >
      {`Blocked: ${GROUP_TITLES[group]} is off`}
    </span>
  );
}

/** The kind turned off for everybody that blocks an action, or null. */
const blockingGroup = (tool: {
  group?: string;
  blockedByGroup?: boolean;
}): ActionGroup | null => (tool.blockedByGroup ? groupOf(tool) : null);

/**
 * One action's level: a select in its row. On a person's own list, an action an admin set for
 * everybody shows the admin's level, locked, and says so, as Claude Desktop marks a tool "Permission
 * set by your admin"; the person's own choice is kept underneath and comes back when the admin hands
 * it back.
 */
function ToolLevelSelect({
  appId,
  tool,
  label,
}: {
  appId: string;
  tool: {
    name: string;
    ref: string;
    blockedByReadOnly?: boolean;
    group?: string;
    blockedByGroup?: boolean;
  };
  label: string;
}) {
  const levels = React.useContext(ToolLevelsContext);
  if (!levels?.offered) return null;
  if (levels.levelsFor === "everybody")
    return (
      <LabelSelect
        // Above the row's stretched link, so pressing it opens the select and not the tool's page.
        className="relative z-10 shrink-0"
        label={`${label}: permission for everybody`}
        labels={TEAM_TOOL_LEVEL_LABELS}
        onChange={(level) =>
          levels.writeTeam.mutate({ appId, toolName: tool.name, level })
        }
        value={levels.teamLevels[tool.ref] ?? "members_choose"}
      />
    );
  const { level, adminHolds, blockedByReadOnly, means } = shownLevel(
    levels,
    tool.ref,
    tool.blockedByReadOnly === true,
    blockingGroup(tool),
  );
  return (
    <span className="relative z-10 flex min-w-0 items-center gap-2">
      {adminHolds ? (
        <span
          className="text-muted-foreground text-xs"
          data-blocked-by-read-only={blockedByReadOnly ? "" : undefined}
          title={blockedByReadOnly || blockingGroup(tool) ? means : undefined}
        >
          Set by your admin
        </span>
      ) : null}
      <LabelSelect
        className="shrink-0"
        disabled={levels.locked || adminHolds}
        label={`${label}: permission`}
        labels={TOOL_LEVEL_LABELS}
        onChange={(level) =>
          levels.write.mutate({ appId, toolName: tool.name, level })
        }
        value={level as ToolLevel}
      />
    </span>
  );
}

/** What the levels mean, and why they can't be changed or a change didn't save, over the list. */
function ToolLevelsNotice() {
  const levels = React.useContext(ToolLevelsContext);
  if (!levels?.offered) return null;
  const error =
    levels.levelsFor === "everybody"
      ? levels.writeTeam.error
      : levels.write.error;
  return (
    <>
      <p className="mt-2 text-muted-foreground text-sm">
        {levels.levelsFor === "everybody"
          ? "Each action's setting is for everybody's Bots. Members choose leaves it to each person, Always ask asks every time, and Blocked stops every Bot using it. Each person sets their own on the connector’s page under Connectors in the sidebar."
          : levels.locked
            ? "An admin has turned off personal rules, so you can't change these here."
            : "Each action's setting is yours, for every one of your Bots. Needs approval follows your approval mode, Always ask asks every time, and Blocked stops your Bots using it."}
      </p>
      {error ? (
        <p className="mt-2 text-destructive text-sm" role="alert">
          {failureSaid(error)}
        </p>
      ) : null}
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
 * What kind of tool it is, not a description: it reads, changes things or deletes things
 * (`toolKind`). It is what a boundary written about writes evaluates, and an operator writing that
 * rule has no other way to know. The tool's own page shows the same.
 */
export function ToolKindLabel({
  tool,
}: {
  tool: { effect: string; destructive?: boolean };
}) {
  const kind = toolKind(tool);
  return (
    <span className={cn("whitespace-nowrap text-xs", TOOL_KIND_INK[kind])}>
      {TOOL_KIND_LABEL[kind]}
    </span>
  );
}

/**
 * The info button after a tool's name, and its dialog: the connector's whole description (the row
 * shows its first sentence), what kind of tool it is and, where the list has settings, what the one
 * it shows means. It explains and changes nothing: the setting stays the row's select.
 *
 * FOUND IN DOGFOODING (20 Dec 2026, OB-DESIGN-8): with one line per tool, a person couldn't tell
 * what they were turning on or off, or how it would affect them. A click, not a hover, so it opens by
 * touch and by keyboard too. Above the row's stretched link on the admin's list, as the select is,
 * so it opens the dialog and not the tool's page. A dialog, not a popover, because Guido asked for
 * one (29 Dec 2026): the popover was too big for something floating over the list.
 */
function ToolAbout({
  appName,
  label,
  tool,
}: {
  appName: string;
  label: string;
  tool: {
    ref: string;
    description: string;
    effect: string;
    destructive?: boolean;
    blockedByReadOnly?: boolean;
    group?: string;
    blockedByGroup?: boolean;
  };
}) {
  const levels = React.useContext(ToolLevelsContext);
  const kind = toolKind(tool);
  const offGroup = blockingGroup(tool);
  const shown = levels?.offered
    ? shownLevel(levels, tool.ref, tool.blockedByReadOnly === true, offGroup)
    : null;
  // A vendor often wraps its description at a fixed width: its paragraphs, each read as one line.
  const paragraphs = tool.description
    .trim()
    .split(/\n\s*\n/)
    .map((paragraph) => paragraph.replace(/\s*\n\s*/g, " ").trim())
    .filter(Boolean);
  return (
    <Dialog>
      <DialogTrigger
        aria-label={`About ${label}`}
        render={
          <Button
            className="relative z-10 -my-1 text-muted-foreground"
            size="icon-xs"
            type="button"
            variant="ghost"
          />
        }
      >
        <IconInfoCircle />
      </DialogTrigger>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>{label}</DialogTitle>
          <DialogDescription>
            <span className={cn("font-medium", TOOL_KIND_INK[kind])}>
              {TOOL_KIND_LABEL[kind]}
            </span>
            {` · ${appName}`}
          </DialogDescription>
        </DialogHeader>
        <DialogBody className="gap-3 [overflow-wrap:anywhere]">
          <div className="flex flex-col gap-2">
            {paragraphs.length > 0 ? (
              paragraphs.map((paragraph, index) => (
                // biome-ignore lint/suspicious/noArrayIndexKey: the paragraphs of one fixed text, in order.
                <p key={index}>{paragraph}</p>
              ))
            ) : (
              <p className="text-muted-foreground">{`${appName} gives no description for this action.`}</p>
            )}
          </div>
          <div className="flex flex-col gap-0.5 border-border border-t pt-3">
            <p>{toolKindSaid(kind, appName)}</p>
            <p className="text-muted-foreground text-xs">
              {kind === "read"
                ? `As ${appName} describes it.`
                : `As ${appName} describes it. OpenBot counts anything it can't tell as a change.`}
            </p>
          </div>
          {shown ? (
            <p className="border-border border-t pt-3">
              <span className="font-medium">{shown.label}:</span> {shown.means}
              {shown.adminHolds ? (
                <span className="text-muted-foreground">
                  {" "}
                  Set by your admin.
                </span>
              ) : null}
            </p>
          ) : null}
          {shown?.blockedByReadOnly && levels?.levelsFor === "everybody" ? (
            <p className="border-border border-t pt-3">
              <span className="font-medium">Blocked by Read only:</span>{" "}
              {`${appName} is read-only for everyone's Bots. This action's own setting applies again when read-only is turned off.`}
            </p>
          ) : offGroup && levels?.levelsFor === "everybody" ? (
            <p className="border-border border-t pt-3">
              <span className="font-medium">{`Blocked: ${GROUP_TITLES[offGroup]} is off.`}</span>{" "}
              {`${GROUP_TITLES[offGroup]} is turned off in ${appName} for everyone's Bots, including actions it adds later. This action's own setting applies again when it's turned back on.`}
            </p>
          ) : null}
        </DialogBody>
        <DialogFooter>
          <DialogClose
            render={<Button size="sm" type="button" variant="outline" />}
          >
            Close
          </DialogClose>
        </DialogFooter>
      </DialogContent>
    </Dialog>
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
