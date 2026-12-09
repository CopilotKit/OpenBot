import { isOpenBotActor } from "@openbot/shared/openbot-actor";
import {
  keepPreviousData,
  useInfiniteQuery,
  useQueries,
  useQuery,
} from "@tanstack/react-query";
import { type ReactNode, useEffect, useMemo, useState } from "react";
import { AskTheTrail, AuditAnswerNote } from "@/components/audit/ask-the-trail";
import {
  type AuditEvent,
  botIdOf,
  startedByKindText,
} from "@/components/audit/audit-cells";
import {
  AuditFilterChips,
  type ChipFilters,
  sameFilters,
  withFilters,
} from "@/components/audit/audit-filters";
import {
  AuditTable,
  type FacetId,
  OUTCOME_LABEL,
  type ServerFacet,
} from "@/components/audit/audit-table";
import { useBotPickerKind } from "@/components/filters/choices";
import {
  IconAlertTriangle,
  IconBan,
  IconDeviceDesktop,
  IconDownload,
  IconEyeOff,
  IconList,
  IconRefresh,
  IconSearch,
  IconX,
} from "@/components/icons";
import { PageEmpty, PageShell } from "@/components/layout/page-shell";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { explainable, WhyButton } from "@/components/what-if/why-button";
import { useBotNames } from "@/lib/agents/bot-names";
import { useBotListScope } from "@/lib/agents/list-scope";
import { agentListQueryOptions } from "@/lib/agents/queries";
import type { AuditAnswer, AuditFilterLabels } from "@/lib/audit/ask";
import {
  AUDIT_OUTCOMES,
  CALLS_RECORDED_AS_CHANGES,
  COMPUTER_ACTION_EVENT_TYPES,
  didNotHappenFilter,
  eventTypeFilter,
  OPENBOT_WORKING_EVENT_TYPES,
  oneRowPerAction,
  REFUSED_EVENT_TYPES,
  STARTED_BY_KINDS,
  startedByKindOf,
} from "@/lib/audit/outcome";
import {
  auditEventsQueryOptions,
  auditVocabularyBotPagesQueryOptions,
  auditVocabularyQueryOptions,
  exportAuditTrail,
} from "@/lib/audit/queries";
import { currentUserQueryOptions } from "@/lib/auth/queries";
import { deploymentCapabilitiesQueryOptions } from "@/lib/deployment/queries";
import {
  type Failure,
  failureOf,
  failureSaid,
  loadFailure,
} from "@/lib/load-failure";
import { useManagePaths } from "@/lib/manage-paths";
import { nativeShell } from "@/lib/native-shell/shell";
import { useCurrentOrganizationId } from "@/lib/organizations/current";
import { organizationMembersNamedQueryOptions } from "@/lib/organizations/queries";
import { skillListQueryOptions } from "@/lib/skills/queries";
import { cn } from "@/lib/utils";

/**
 * Read surface for policy, computer, component, MCP, and credential audit events.
 */

/*
 * The saved views, built from the same lists the row label and colour are decided by.
 *
 * Written out by hand here and again below, they had already drifted: a refusal on one list and not
 * the other is a row drawn as "Allowed" or a row missing from the view somebody clicks to ask what
 * this deployment refused. See `@/lib/audit/outcome`, which is now the only place either question is
 * answered.
 */
const FILTERS = [
  { label: "Everything", icon: IconList, search: "" },
  {
    label: "Computer actions",
    icon: IconDeviceDesktop,
    search: eventTypeFilter(COMPUTER_ACTION_EVENT_TYPES),
  },
  {
    label: "Blocked",
    icon: IconBan,
    search: eventTypeFilter(REFUSED_EVENT_TYPES),
  },
  {
    label: "Did not happen",
    icon: IconAlertTriangle,
    // Its types, and the changes of any type that failed or whose end is unknown.
    search: didNotHappenFilter(),
  },
  {
    label: "Nobody watching",
    icon: IconEyeOff,
    search: "?initiatorKind=routine,handoff,responsibility,memory",
  },
] as const;

/** A saved view's query with one Bot's rows asked for too, for the table and the export alike. */
export function withBot(search: string, bot: string | undefined): string {
  if (!bot) return search;
  const params = new URLSearchParams(
    search.startsWith("?") ? search.slice(1) : search,
  );
  params.set("bot", bot);
  return `?${params.toString()}`;
}

/**
 * A view's query as the personal edition's Activity asks it: without OpenBot's own working, asked of
 * the server so the page still holds a full page of rows. The export asks the same, so the file is
 * the table.
 */
export function withoutOpenBotWorking(search: string): string {
  const params = new URLSearchParams(
    search.startsWith("?") ? search.slice(1) : search,
  );
  params.set("excludeEventType", OPENBOT_WORKING_EVENT_TYPES.join(","));
  // A Routines call whose routine change has its own row: one action, drawn once.
  params.set("excludeCalls", CALLS_RECORDED_AS_CHANGES.join(","));
  return `?${params.toString()}`;
}

/** The longest search the server takes (`search` on listAuditEvents). */
export const AUDIT_SEARCH_MAX = 200;

/**
 * A view's query with what was typed in the search box asked for too, for the table and the export
 * alike, so the count, "No matches" and the file all answer the same search over the whole trail.
 * Only where the server searches (`auditSearch`): an older one ignores `search`, and its page searches
 * the rows it has loaded, as it always did.
 */
export function withSearch(search: string, typed: string): string {
  const text = typed.trim().slice(0, AUDIT_SEARCH_MAX);
  if (!text) return search;
  const params = new URLSearchParams(
    search.startsWith("?") ? search.slice(1) : search,
  );
  params.set("search", text);
  return `?${params.toString()}`;
}

/**
 * The personal edition's Outcome, Bot and Started by filters, as the server is asked them: outcomes
 * (`allowed`, `refused`, `did-not-happen`), Bots by id, whether the events about no Bot are wanted too
 * (the Bot filter's "None"), and what started them (`person`, `routine`, ...).
 */
export type AuditFacets = {
  outcome: readonly string[];
  bot: readonly string[];
  noBot: boolean;
  startedBy: readonly string[];
};

export const NO_FACETS: AuditFacets = {
  outcome: [],
  bot: [],
  noBot: false,
  startedBy: [],
};

/**
 * A view's query with the filter buttons' choices asked for too, for the table and the export alike,
 * so the count and the file answer the same filters over the whole trail. Only where the server takes
 * them (`auditFacets`): an older one ignores them, and its page narrows the rows it has loaded.
 */
export function withFacets(search: string, facets: AuditFacets): string {
  const params = new URLSearchParams(
    search.startsWith("?") ? search.slice(1) : search,
  );
  const set = (name: string, values: readonly string[]) => {
    if (values.length > 0) params.set(name, values.join(","));
  };
  set("outcome", facets.outcome);
  set("startedBy", facets.startedBy);
  set("bot", facets.bot);
  if (facets.noBot) params.set("noBot", "true");
  const query = params.toString();
  return query ? `?${query}` : search;
}

/** What the Bot filter calls the events about no Bot, as the Bot column's filter always has. */
const NO_BOT = "None";

/** The Started by kinds offered whether or not the rows loaded hold them: the usual ones. */
const USUAL_STARTS = ["person", "deployment", "routine", "handoff"] as const;

/** `value`, once it has stopped changing for `ms`. */
function useDebounced<T>(value: T, ms: number): T {
  const [settled, setSettled] = useState(value);
  useEffect(() => {
    const timer = setTimeout(() => setSettled(value), ms);
    return () => clearTimeout(timer);
  }, [value, ms]);
  return settled;
}

/**
 * Each row about a skill with the title the skill's page shows, so "Give a Bot a skill" names
 * "Write a skill" and not `skill-creator`, on rows written before and after. A skill since deleted
 * has no title to find, and reads as its slug in words.
 */
function withSkillTitles(
  events: AuditEvent[],
  skills: readonly { slug: string; title: string }[] | undefined,
): AuditEvent[] {
  if (!skills?.length) return events;
  const titles = new Map(skills.map((skill) => [skill.slug, skill.title]));
  return events.map((event) => {
    const title =
      event.targetType === "skill" && event.targetId
        ? titles.get(event.targetId)
        : undefined;
    return title ? { ...event, subjectTitle: title } : event;
  });
}

/** What a row's payload calls somebody nobody could put a name to. */
const NOBODY = new Set(["unattributed", "unknown"]);

/**
 * Each row a person started with the person named, where the row says only who by id.
 *
 * A Bot's actions are recorded on its person's authority (`actorUserId`) and carry no address of
 * theirs, and many rows name the person only as the payload's `actor`: an address (an app given to
 * a Bot, a routine switched on) or a person's id (a tool called for them). They read "Started by a
 * person" with no name, while an organization's own rows named the address they recorded. The
 * organization's members are what the page knows people by, and the signed-in person is always one
 * of them. A person no longer a member, named by id alone, keeps "a person": the page has no name
 * for them to give.
 */
export function withPeopleNamed(
  events: AuditEvent[],
  people: ReadonlyMap<string, string>,
): AuditEvent[] {
  return events.map((event) => {
    if ((event.initiatorKind ?? "person") !== "person") return event;
    const by = event.payload?.by;
    if (typeof by === "string" && by.trim()) return event;
    const actor =
      typeof event.payload?.actor === "string"
        ? event.payload.actor.trim()
        : "";
    const fromPayload =
      actor && !NOBODY.has(actor) && !isOpenBotActor(actor)
        ? actor.includes("@")
          ? actor
          : people.get(actor)
        : undefined;
    const named =
      (event.actorUserId ? people.get(event.actorUserId) : undefined) ??
      fromPayload;
    return named ? { ...event, startedBy: named } : event;
  });
}

/**
 * The people `withPeopleNamed` would put a name to on these rows, by id: whose authority each row a
 * person started ran on, and a person the payload names by id. What the page asks the members for,
 * so it reads the people on the rows it shows and nobody else.
 */
export function peopleNamedBy(events: readonly AuditEvent[]): string[] {
  const ids = new Set<string>();
  for (const event of events) {
    if ((event.initiatorKind ?? "person") !== "person") continue;
    const by = event.payload?.by;
    if (typeof by === "string" && by.trim()) continue;
    if (event.actorUserId) ids.add(event.actorUserId);
    const actor =
      typeof event.payload?.actor === "string"
        ? event.payload.actor.trim()
        : "";
    if (
      actor &&
      !NOBODY.has(actor) &&
      !isOpenBotActor(actor) &&
      !actor.includes("@")
    )
      ids.add(actor);
  }
  return [...ids];
}

/** Admin's "Why?" on a row one of OpenBot's controls decided: see `what-if/why-button.tsx`. */
const whyFor = (event: AuditEvent) =>
  explainable(event) ? <WhyButton event={event} /> : null;

/** What the page says under its title in Admin, where an admin reviews every Bot against policy. */
const ADMIN_DESCRIPTION =
  "Review Bot actions and actions blocked by this organization’s policy.";

/**
 * `children` are sections only the team edition's Admin adds below the page's own (the admin's
 * controls for these). The personal edition's Settings renders this page with none, and with its
 * own `description`, because a page anybody can open does not talk about a deployment.
 *
 * `bot` narrows every view to one Bot's rows, asked of the server; `onClearBot` takes it off.
 */
const NO_LABELS: AuditFilterLabels = {
  bots: {},
  people: {},
  apps: {},
  rules: {},
};

export function AuditPage({
  ask = false,
  bot,
  children,
  description = ADMIN_DESCRIPTION,
  onClearBot,
}: {
  /**
   * Admin's Ask and its filter chips: questions in English, and the trail's own filters by app,
   * tool, effect, action and rule. The personal edition's Activity has neither.
   */
  ask?: boolean;
  bot?: string;
  children?: ReactNode;
  description?: string;
  onClearBot?: () => void;
} = {}) {
  const paths = useManagePaths();
  const [view, setView] = useState<string>(FILTERS[0].search);
  /*
   * Admin's filters, as chips: asked of the server beside the view, from an answer or added by hand.
   * A Bot's own Activity page links here with `bot`, which arrives as that Bot's chip, so the one Bot
   * filter there is the chip, and taking it off takes it out of the address too.
   */
  const [chips, setChipState] = useState<ChipFilters>(() =>
    ask && bot ? { bot } : {},
  );
  useEffect(() => {
    if (ask && bot)
      setChipState((current) =>
        current.bot === bot ? current : { ...current, bot },
      );
  }, [ask, bot]);
  const setChips = (next: ChipFilters) => {
    setChipState(next);
    if (bot && next.bot !== bot) onClearBot?.();
  };
  const [answer, setAnswer] = useState<
    (AuditAnswer & { question: string }) | null
  >(null);
  // This deployment's Bots, apps and rules, asked for the first time a chip menu opens.
  const [vocabularyWanted, setVocabularyWanted] = useState(false);
  const vocabularyRead = useQuery({
    ...auditVocabularyQueryOptions(),
    enabled: ask && vocabularyWanted,
  });
  const vocabulary = vocabularyRead.data;
  // Why the menus have nothing to offer, once the read has answered: a hold or a failure, not "Loading…".
  const vocabularyFailed =
    vocabularyRead.isError && !vocabularyRead.isFetching
      ? vocabularyRead.error
      : null;
  // The stored event names and OpenBot's own working are Admin's to read; the personal edition's
  // Activity is anybody's page. Its route has the edition loaded before this draws.
  const capabilities = useQuery(deploymentCapabilitiesQueryOptions()).data;
  const edition = capabilities?.edition;
  // Whether the server searches the whole trail; an older one leaves the box to the rows loaded.
  const serverSearch = capabilities?.auditSearch === true;
  const asked = ask ? withFilters(view, chips) : withBot(view, bot);
  const viewed = edition === "personal" ? withoutOpenBotWorking(asked) : asked;
  /*
   * The Outcome, Bot and Started by buttons (the personal edition's; Admin has its chips), asked of
   * the server where it takes them, so the table, its count and Export CSV hold the same events. An
   * older server leaves them to the rows loaded. The Bot button is ticked by name, as the Bot column
   * says it, and asked by the ids that name stands for.
   */
  const serverFacets = !ask && capabilities?.auditFacets === true;
  const [ticked, setTicked] = useState<{
    outcome: string[];
    bots: string[];
    botIds: string[];
    startedBy: string[];
  }>({ outcome: [], bots: [], botIds: [], startedBy: [] });
  // A Bot's own Activity page is that Bot's already: its Bot button has nothing else to ask.
  const facets: AuditFacets =
    serverFacets && bot === undefined
      ? {
          outcome: ticked.outcome,
          bot: ticked.botIds,
          noBot: ticked.bots.includes(NO_BOT),
          startedBy: ticked.startedBy,
        }
      : { ...NO_FACETS, outcome: ticked.outcome, startedBy: ticked.startedBy };
  const narrowed = serverFacets ? withFacets(viewed, facets) : viewed;
  const [query, setQuery] = useState("");
  // Asked once typing pauses, not at every key.
  const typed = useDebounced(query, 300);
  const search = serverSearch ? withSearch(narrowed, typed) : narrowed;
  // A page at a time, newest first; "Show older events" under the last row asks for the next.
  /*
   * The rows already shown stay while the next filters' rows load, so the toolbar and the chip menu
   * open in it are not taken down and drawn again on every tick. Only the first load draws nothing.
   */
  const events = useInfiniteQuery({
    ...auditEventsQueryOptions(search),
    placeholderData: keepPreviousData,
  });
  // Activity names a skill by the title its page shows; the trail keeps only its slug.
  const skills = useQuery({
    ...skillListQueryOptions(),
    enabled: edition === "personal",
  }).data;
  /*
   * Who started each row, by the address the People page shows: the people the rows shown name, read
   * by their ids a page of rows at a time (one request for each page, a hundred people at most in
   * each), never the whole organization; and the reader.
   */
  const organization = useCurrentOrganizationId();
  const reader = useQuery(currentUserQueryOptions()).data;
  const pages = events.data?.pages;
  const idsByPage = useMemo(
    () =>
      (pages ?? []).map((page) =>
        peopleNamedBy(page.events).filter((id) => id !== reader?.id),
      ),
    [pages, reader?.id],
  );
  const named = useQueries({
    queries: idsByPage.map((ids) => ({
      ...organizationMembersNamedQueryOptions(organization ?? "", ids),
      enabled:
        edition === "team" && organization !== undefined && ids.length > 0,
    })),
  });
  const people = new Map([
    // Somebody who hasn't opened OpenBot yet may have no address, and has done nothing here yet.
    ...named
      .flatMap((read) => read.data ?? [])
      .filter((member) => member.email.trim())
      .map((member) => [member.id, member.email] as const),
    ...(reader ? [[reader.id, reader.email] as const] : []),
  ]);
  const rows = withPeopleNamed(
    withSkillTitles(
      oneRowPerAction(events.data?.pages.flatMap((page) => page.events) ?? []),
      skills,
    ),
    people,
  );
  const nameFor = useBotNames();
  // Every Bot the Bot button can name where the server narrows by it, not only the Bots loaded.
  const botScope = useBotListScope();
  const shownBots = useQuery(agentListQueryOptions(false, botScope)).data;
  const hiddenBots = useQuery(agentListQueryOptions(true, botScope)).data;
  const facetButtons = useMemo((): Record<FacetId, ServerFacet> | undefined => {
    if (!serverFacets) return undefined;
    // Each name the Bot column says, with the Bots it stands for: every Bot gone reads as one name.
    const bots = new Map<string, string[]>();
    const add = (id: string) => {
      const label = nameFor(id);
      if (!label) return;
      const ids = bots.get(label) ?? [];
      if (!ids.includes(id)) bots.set(label, [...ids, id]);
    };
    if (bot) add(bot);
    else {
      for (const each of [...(shownBots ?? []), ...(hiddenBots ?? [])])
        add(each.id);
      for (const row of rows) {
        const id = botIdOf(row);
        if (id) add(id);
      }
    }
    const known = new Set<string>(STARTED_BY_KINDS);
    const starts = new Set<string>([
      ...USUAL_STARTS,
      ...rows.map((row) => {
        const kind = startedByKindOf(row);
        return known.has(kind) ? kind : "person";
      }),
      ...ticked.startedBy,
    ]);
    return {
      mark: {
        options: AUDIT_OUTCOMES.map((outcome) => ({
          value: outcome,
          label: OUTCOME_LABEL[outcome],
        })),
        selected: ticked.outcome,
        onChange: (next) => setTicked((now) => ({ ...now, outcome: next })),
      },
      bot: {
        options: [
          ...[...bots.keys()]
            .sort((a, b) => a.localeCompare(b))
            .map((label) => ({ value: label, label })),
          ...(bot ? [] : [{ value: NO_BOT, label: NO_BOT }]),
        ],
        selected: ticked.bots,
        onChange: (next) =>
          setTicked((now) => ({
            ...now,
            bots: next,
            botIds: next.flatMap((label) => bots.get(label) ?? []),
          })),
      },
      startedBy: {
        options: STARTED_BY_KINDS.filter((kind) => starts.has(kind)).map(
          (kind) => ({
            value: kind,
            label: startedByKindText(kind, paths.deploymentName),
          }),
        ),
        selected: ticked.startedBy,
        onChange: (next) => setTicked((now) => ({ ...now, startedBy: next })),
      },
    };
  }, [
    serverFacets,
    nameFor,
    bot,
    shownBots,
    hiddenBots,
    rows,
    ticked,
    paths.deploymentName,
  ]);
  /*
   * The Bot and Person chips search the server a page at a time where this OpenBot pages them, and
   * keep the name of each Bot and person picked there, since the vocabulary no longer lists them all.
   * An older OpenBot lists them in the vocabulary, as the chips read them before.
   */
  const pickerKind = useBotPickerKind(ask, auditVocabularyBotPagesQueryOptions);
  const [picked, setPicked] = useState<{
    bots: Record<string, string>;
    people: Record<string, string>;
  }>({ bots: {}, people: {} });
  const pickers = useMemo(
    () => ({
      kind: pickerKind,
      organizationId: organization,
      onPicked: (list: "bots" | "people", id: string, label: string) =>
        setPicked((now) => ({ ...now, [list]: { ...now[list], [id]: label } })),
    }),
    [pickerKind, organization],
  );
  const chipLabels = useMemo((): AuditFilterLabels => {
    const base = answer?.labels ?? NO_LABELS;
    const person = chips.actorUserId;
    return {
      ...base,
      bots: { ...picked.bots, ...base.bots },
      people: {
        // Somebody chosen another way (an answer, a link) is named by the address People shows.
        ...(person && people.has(person)
          ? { [person]: people.get(person) as string }
          : {}),
        ...picked.people,
        ...base.people,
      },
    };
  }, [answer, picked, chips.actorUserId, people]);
  const [exporting, setExporting] = useState(false);
  const [exportError, setExportError] = useState<Failure | null>(null);
  const [exportCapped, setExportCapped] = useState<number | null>(null);

  /*
   * The same filtered query as the table, downloaded as a file. The server walks every
   * matching page up to its cap, so this stays a single request no matter how many pages
   * the filter matches; the filename carries the day it was pulled. The search is what the box
   * holds now, even if the table hasn't caught up with the last key yet.
   */
  async function exportCsv() {
    if (exporting) return;
    setExporting(true);
    setExportError(null);
    setExportCapped(null);
    try {
      const file = await exportAuditTrail(
        serverSearch ? withSearch(narrowed, query) : search,
      );
      // A file that stopped early must say so, or it reads as the whole trail.
      if (file.truncatedAt) setExportCapped(file.truncatedAt);
      const blob = new Blob([file.csv], { type: "text/csv;charset=utf-8" });
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement("a");
      anchor.href = url;
      anchor.download = `audit-events-${new Date().toISOString().slice(0, 10)}.csv`;
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
      URL.revokeObjectURL(url);
    } catch (error) {
      setExportError(
        failureOf(error, "Couldn't export these events. Try again."),
      );
    } finally {
      setExporting(false);
    }
  }

  return (
    /*
     * THE ONE FULL-WIDTH PAGE IN ADMIN, and the one that keeps a table. The page is the window's
     * height; the title stays put and the rows scroll inside the log. With recording controls
     * below it, the log is bounded so the page can scroll down to those controls too.
     */
    <PageShell description={description} title={paths.auditLabel} width="full">
      {/* With admin settings below the log, the page scrolls, and the log's rows scroll with it,
          whole, with the settings after the last of them. The log used to keep a 60vh box of its
          own: on a phone its toolbar took most of it, and on a laptop it showed six rows with the
          last cut mid-line. Without settings, the table fills the panel as before. */}
      <div className={children ? "min-h-0 flex-1 overflow-y-auto" : "contents"}>
        <div className={children ? "flex flex-col" : "contents"}>
          {/*
           * Above the table rather than in its toolbar: a question being typed and its answer outlast
           * anything the table draws again. The answer's chips are the toolbar's, beside the search.
           */}
          {ask ? (
            <div className="flex shrink-0 flex-col gap-2 px-4 pb-3">
              <AskTheTrail
                onAnswer={(next) => {
                  setAnswer(next);
                  // The answer is the whole question, so it starts from every event. One the trail
                  // can't give clears the chips too, so no earlier filters stand under it as its rows.
                  setView(FILTERS[0].search);
                  setChips(next.filters);
                }}
              />
              {answer ? (
                <AuditAnswerNote
                  answer={answer}
                  edited={
                    answer.answerable !== "no" &&
                    !sameFilters(chips, answer.filters)
                  }
                />
              ) : null}
            </div>
          ) : null}
          {events.isPending ? null : events.isError &&
            !events.isFetchNextPageError ? (
            <p className="px-4 text-destructive text-sm" role="alert">
              {loadFailure(
                events.error,
                "Couldn't load these events. Try again in a moment.",
              )}
            </p>
          ) : (
            <AuditTable
              deploymentName={paths.deploymentName}
              events={rows}
              footer={
                events.hasNextPage ? (
                  <div className="flex flex-col items-center gap-2 py-3">
                    {events.isFetchNextPageError ? (
                      <p className="text-destructive text-sm" role="alert">
                        {loadFailure(
                          events.error,
                          "Couldn't load older events. Try again.",
                        )}
                      </p>
                    ) : null}
                    <Button
                      disabled={events.isFetchingNextPage}
                      onClick={() => events.fetchNextPage()}
                      size="sm"
                      variant="outline"
                    >
                      {events.isFetchingNextPage
                        ? "Loading…"
                        : "Show older events"}
                    </Button>
                  </div>
                ) : null
              }
              moreToLoad={events.hasNextPage}
              nameFor={nameFor}
              // The server has already searched the rows it sent, where it can.
              query={serverSearch ? "" : query}
              // The server has already narrowed them by the filter buttons, where it can.
              serverFacets={facetButtons}
              storedNames={edition !== "personal"}
              {...(ask ? { rowAction: whyFor } : {})}
              toolbar={({ count, filters }) => (
                <div className="flex shrink-0 flex-col gap-3 border-border border-b px-4 pb-3">
                  {/*
                   * The saved views are one control with one answer, so they are drawn as a segmented
                   * group: the pressed one is filled, the rest sit flat inside the same outline. On a
                   * phone they wrap inside it: in one line the last two ran off the window's edge.
                   */}
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-muted-foreground text-xs">View</span>
                    <fieldset
                      aria-label="View"
                      className="inline-flex max-w-full flex-wrap items-center gap-0.5 rounded-lg border border-border p-0.5"
                    >
                      {FILTERS.map((filter) => {
                        const active = view === filter.search;
                        return (
                          <Button
                            aria-pressed={active}
                            className={cn(
                              "h-6 px-2 font-normal",
                              active
                                ? "bg-muted text-foreground"
                                : "text-muted-foreground",
                            )}
                            key={filter.label}
                            onClick={() => setView(filter.search)}
                            size="xs"
                            type="button"
                            variant="ghost"
                          >
                            <filter.icon />
                            {filter.label}
                          </Button>
                        );
                      })}
                    </fieldset>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <div className="relative w-64">
                      <IconSearch className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground" />
                      <Input
                        aria-label="Search events"
                        className="h-8 pl-8"
                        maxLength={AUDIT_SEARCH_MAX}
                        onChange={(event) => setQuery(event.target.value)}
                        placeholder="Search events…"
                        type="search"
                        value={query}
                      />
                    </div>
                    {/* Beside the other filters, on the row that wraps: it narrows what is asked for. */}
                    {bot && !ask ? (
                      <Button
                        aria-label={`Show every Bot, not only ${nameFor(bot)}`}
                        onClick={onClearBot}
                        size="sm"
                        variant="outline"
                      >
                        Only {nameFor(bot)}
                        <IconX />
                      </Button>
                    ) : null}
                    {/*
                     * Admin's one set of filters: the answer's chips and Add filter, asked of the
                     * server. Anywhere else, the buttons that narrow the rows already loaded.
                     */}
                    {ask ? (
                      <AuditFilterChips
                        filters={chips}
                        labels={chipLabels}
                        nameFor={nameFor}
                        pickers={pickers}
                        onChange={setChips}
                        onOpen={() => {
                          setVocabularyWanted(true);
                          // A read that failed is asked again as a menu opens.
                          if (vocabularyRead.isError)
                            void vocabularyRead.refetch();
                        }}
                        vocabulary={vocabulary}
                        vocabularyFailed={vocabularyFailed}
                      />
                    ) : (
                      filters
                    )}
                    <span
                      className="ml-1 text-muted-foreground text-xs tabular-nums"
                      data-audit-count
                    >
                      {count}
                    </span>
                    <div className="ml-auto flex items-center gap-2">
                      <Button
                        onClick={() => events.refetch()}
                        size="sm"
                        variant="outline"
                      >
                        <IconRefresh />
                        Refresh
                      </Button>
                      {/* Not in the phone app, whose web view doesn't take a download yet. */}
                      {nativeShell() ? null : (
                        <Button
                          disabled={exporting}
                          onClick={exportCsv}
                          size="sm"
                          variant="outline"
                        >
                          <IconDownload />
                          {exporting ? "Exporting…" : "Export CSV"}
                        </Button>
                      )}
                    </div>
                  </div>
                  {exportError ? (
                    <p className="text-destructive text-sm" role="alert">
                      {failureSaid(exportError)}
                    </p>
                  ) : null}
                  {exportCapped ? (
                    <p className="text-muted-foreground text-sm" role="status">
                      The file has the newest {exportCapped.toLocaleString()}{" "}
                      events, not all of them. Narrow the filter or dates to
                      export the rest.
                    </p>
                  ) : null}
                  {rows.length === 0 ? (
                    <PageEmpty icon={IconSearch} title="No matches">
                      {serverSearch && typed.trim()
                        ? "No events match this search."
                        : "No events match this filter yet."}
                    </PageEmpty>
                  ) : null}
                </div>
              )}
            />
          )}
        </div>
        {children ? <div className="px-4 pb-16">{children}</div> : null}
      </div>
    </PageShell>
  );
}
