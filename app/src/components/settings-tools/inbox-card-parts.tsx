import { formatDate } from "@openbot/shared/time-text";
import { Link, useRouter } from "@tanstack/react-router";
import { type ComponentType, Fragment, type ReactNode } from "react";
import { CopyButton } from "@/components/copy-button";
import {
  IconArchive,
  IconChecklist,
  IconCircleCheck,
  IconClock,
  IconInbox,
  IconMessageQuestion,
  IconRadar,
  IconRoute,
  IconShieldCheck,
} from "@/components/icons";
import { TASKS_TAB } from "@/components/tasks-list/parts";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemMedia,
  ItemTitle,
} from "@/components/ui/item";
import { Separator } from "@/components/ui/separator";
import type { TaskListResult } from "@/lib/api/generated/model";
import { useNamedBotList } from "@/lib/chief-of-staff/coordinator";
import { useRedesign } from "@/lib/deployment/queries";
import { copyWords } from "@/lib/inbox/model";
import { OLD_TASKS_WORDS } from "@/lib/inbox/old-design-words";
import { INBOX_WORDS } from "@/lib/inbox/words";
import { appPathOf, usePublicAppAddress } from "@/lib/public-address";
import { cn } from "@/lib/utils";
import { CardLabel, CardRows } from "./admin-card-parts";
import type { AdminScreen, ChangeLine } from "./admin-tool-results";
import { NothingListed } from "./organization-card-parts";
import type { SettingsToolCardProps } from "./registry";
import { SettingsReadCard } from "./settings-read-card";

/**
 * The parts of `manage_tasks_list`'s card for Inbox's jobs, done by asking a Bot: Dismiss from review
 * and Restore (`dismiss`, `restore`), Later and Bring back on a request (`put_off_request`,
 * `bring_back_request`), what waits on the person (`read_requests`), what they finished or dismissed
 * (`read_history`), and where an entry opens (`open`). Each change ends with the entry as Inbox now
 * reads it: its mark, its title, where it sits (For review, Later, In progress, Done, Dismissed) and its
 * Bot, with Open to where it is worked on.
 *
 * Everything comes from the tool's structured answer, read tolerantly (a field this app doesn't know
 * is ignored, one that's missing is drawn as nothing), so the card reads the same live and after a
 * reload. Where the new design is off, the same card says it in the Tasks list's words and opens Tasks.
 */

type IconLike = ComponentType<{ className?: string }>;

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const text = (value: unknown): string =>
  typeof value === "string" ? value : "";
const textOrNull = (value: unknown): string | null =>
  typeof value === "string" && value !== "" ? value : null;

/* ------------------------------------------------------------------------------------------------
 * Where it sits, in Inbox's words or the Tasks list's
 * --------------------------------------------------------------------------------------------- */

/** Where an entry or a request sits on the person's list. */
export type Place =
  | "review"
  | "later"
  | "progress"
  | "done"
  | "dismissed"
  | "unknown";

const NEW_DESIGN_WORDS: Record<Place, string> = {
  review: INBOX_WORDS.review,
  later: INBOX_WORDS.later,
  progress: INBOX_WORDS.progress,
  done: INBOX_WORDS.done,
  dismissed: INBOX_WORDS.dismissed,
  unknown: "",
};

/** The old design's words, shown only while the redesign switch is off. */
const TASKS_WORDS: Record<Place, string> = {
  review: OLD_TASKS_WORDS.needsYou,
  later: INBOX_WORDS.later,
  progress: OLD_TASKS_WORDS.beingHandled,
  done: INBOX_WORDS.done,
  dismissed: INBOX_WORDS.dismissed,
  unknown: "",
};

/** The words for where things sit: Inbox's where the new design is on. */
export function usePlaceWords(): Record<Place, string> {
  return useRedesign() ? NEW_DESIGN_WORDS : TASKS_WORDS;
}

/** The screen the card opens at its foot: Inbox, on this entry's row when it has one. */
export function useListScreen(
  entryId?: string,
  tab?: string,
  /** The part of Inbox's history to open under Done today: done before today, or dismissed. */
  history?: "done" | "dismissed",
): AdminScreen {
  const redesign = useRedesign();
  if (!redesign) return { label: "Tasks", path: TASKS_TAB };
  const search = new URLSearchParams();
  if (tab) search.set("tab", tab);
  if (tab === "done" && history) search.set("history", history);
  if (entryId) search.set("entry", entryId);
  const query = search.toString();
  return { label: "Inbox", path: query ? `/inbox?${query}` : "/inbox" };
}

/* ------------------------------------------------------------------------------------------------
 * The tool's answer, read tolerantly
 * --------------------------------------------------------------------------------------------- */

/** One entry as the tool reads it out, with the fields Inbox adds where the server has them. */
export type EntryNow = {
  id: string;
  kind: string;
  sourceId: string;
  state: string;
  speed: string;
  title: string;
  ask: string;
  bots: string[];
  /** Saved for Later: `true`, or the server's `{ at }`. */
  later: boolean;
  conversationId: string | null;
  /** The whole link to where it opens, built by the server from its own ids. */
  opens: string | null;
  /** The person's business day it was done or dismissed on, YYYY-MM-DD. */
  day: string | null;
  /** On a task, what its last finished turn came to, for Copy; null where the server sent none. */
  result: TaskListResult | null;
};

function resultOf(value: unknown): TaskListResult | null {
  if (!isObject(value) || typeof value.text !== "string" || !value.text.trim())
    return null;
  return { text: value.text, label: textOrNull(value.label) };
}

export function entryNowOf(value: unknown): EntryNow | null {
  if (!isObject(value) || typeof value.id !== "string") return null;
  return {
    id: value.id,
    kind: text(value.kind) || value.id.split(":")[0] || "",
    sourceId: text(value.sourceId),
    state: text(value.state),
    speed: text(value.speed),
    title: text(value.title),
    ask: text(value.ask),
    bots: Array.isArray(value.bots)
      ? value.bots.flatMap((bot) =>
          typeof bot === "string"
            ? [bot]
            : isObject(bot) && typeof bot.name === "string"
              ? [bot.name]
              : [],
        )
      : [],
    later: value.later === true || isObject(value.later),
    conversationId: textOrNull(value.conversationId),
    opens: textOrNull(value.opens),
    day: textOrNull(value.day),
    result: resultOf(value.result),
  };
}

export function entriesNowOf(value: unknown): EntryNow[] {
  return Array.isArray(value)
    ? value.flatMap((one) => {
        const entry = entryNowOf(one);
        return entry ? [entry] : [];
      })
    : [];
}

/** Where an entry sits, by its state and whether it was saved for Later. */
export function entryPlace(entry: EntryNow): Place {
  if (entry.state === "dismissed") return "dismissed";
  if (entry.state === "needs_you") return entry.later ? "later" : "review";
  if (entry.state === "being_handled") return "progress";
  if (entry.state === "done") return "done";
  return "unknown";
}

/** A request as the tool reads it out (`read_requests`, `put_off_request`, `bring_back_request`). */
export type RequestNow = {
  id: string;
  kind: string;
  botId: string;
  conversationId: string | null;
  subject: string;
  message: string | null;
  later: boolean;
};

export function requestNowOf(value: unknown): RequestNow | null {
  if (!isObject(value) || typeof value.id !== "string") return null;
  return {
    id: value.id,
    kind: text(value.kind),
    botId: text(value.botId),
    conversationId: textOrNull(value.conversationId),
    subject: text(value.subject),
    message: textOrNull(value.message),
    later: value.later === true || isObject(value.later),
  };
}

/**
 * The change's own rows, or, from a server that says only before and after (`{ later }`, `{ state }`),
 * the one row they make, so the card always shows what moved.
 */
export function changeLinesFrom(
  output: Record<string, unknown> | null,
  label: string,
  words: Record<Place, string>,
): ChangeLine[] {
  const placeIn = (side: unknown): Place | null => {
    if (!isObject(side)) return null;
    if (typeof side.later === "boolean") return side.later ? "later" : "review";
    if (side.state === "dismissed" || side.standing === "dismissed")
      return "dismissed";
    if (side.state === "needs_you") return "review";
    if (side.state === "done" || side.standing === "done") return "done";
    return null;
  };
  const before = placeIn(output?.before);
  const after = placeIn(output?.after);
  if (!before || !after || !label) return [];
  return [{ label, before: words[before], after: words[after] }];
}

/* ------------------------------------------------------------------------------------------------
 * Where it opens
 * --------------------------------------------------------------------------------------------- */

/**
 * An entry's Open: its conversation in the app, else the link the server built (a page in the app,
 * opened in place, or the source in its own app, opened in a new tab). Nothing when it opens nowhere.
 */
export function OpenButton({
  conversationId,
  opens,
}: {
  conversationId: string | null;
  opens: string | null;
}) {
  const { parseSearch } = useRouter().options;
  const publicAddress = usePublicAppAddress();
  if (conversationId)
    return (
      <Button
        render={
          <Link
            params={{ channelId: conversationId }}
            to="/channel/$channelId"
          />
        }
        size="sm"
        variant="outline"
      >
        Open
      </Button>
    );
  if (!opens) return null;
  // A page of the app opens in place, whether the server wrote a path or a link on its address.
  const inApp = appPathOf(opens, publicAddress);
  if (inApp !== null) {
    const page = new URL(inApp, "http://openbot.invalid");
    return (
      <Button
        render={
          <Link
            search={parseSearch(page.search) as never}
            to={page.pathname as never}
          />
        }
        size="sm"
        variant="outline"
      >
        Open
      </Button>
    );
  }
  let url: URL;
  try {
    url = new URL(opens);
  } catch {
    return null;
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") return null;
  return (
    <Button
      render={<a href={url.href} rel="noopener noreferrer" target="_blank" />}
      size="sm"
      variant="outline"
    >
      Open
    </Button>
  );
}

/* ------------------------------------------------------------------------------------------------
 * Rows
 * --------------------------------------------------------------------------------------------- */

/** The mark on an entry's square, by what it is, as the list draws it. */
const KIND_ICONS: Record<string, IconLike> = {
  approval: IconShieldCheck,
  question: IconMessageQuestion,
  card: IconMessageQuestion,
  paused_run: IconMessageQuestion,
  run_limit: IconMessageQuestion,
  interrupt: IconMessageQuestion,
  task: IconChecklist,
  handoff: IconRoute,
};

/** The mark on the row for where it sits now, when its kind has none of its own. */
const PLACE_ICONS: Partial<Record<Place, IconLike>> = {
  later: IconClock,
  dismissed: IconArchive,
  done: IconCircleCheck,
};

const kindIcon = (kind: string, place: Place): IconLike =>
  KIND_ICONS[kind] ?? PLACE_ICONS[place] ?? IconRadar;

/** One entry as Inbox reads it: its mark, title, where it sits and its Bot, and Open. */
function EntryRow({
  entry,
  words,
  open = true,
  when,
}: {
  entry: EntryNow;
  words: Record<Place, string>;
  open?: boolean;
  /** The day it was done or dismissed on, said instead of where it sits. */
  when?: { key: string; words: string };
}) {
  const place = entryPlace(entry);
  const Icon = kindIcon(entry.kind, place);
  const meta = [when?.words || words[place], entry.bots[0]]
    .filter(Boolean)
    .join(" · ");
  const quiet = place === "done" || place === "dismissed";
  return (
    <Item
      data-entry={entry.id}
      data-entry-place={place}
      data-entry-state={entry.state}
      {...(when ? { "data-entry-day": when.key } : {})}
      size="sm"
    >
      <ItemMedia variant="icon">
        <Icon />
      </ItemMedia>
      <ItemContent className="min-w-0">
        <ItemTitle
          className={cn(
            "line-clamp-2 w-auto [overflow-wrap:anywhere]",
            quiet && "text-muted-foreground",
          )}
        >
          {entry.title}
        </ItemTitle>
        {meta ? <ItemDescription>{meta}</ItemDescription> : null}
      </ItemContent>
      {open && (entry.conversationId || entry.opens || entry.result) ? (
        <ItemActions>
          {entry.result ? (
            <CopyButton
              label={copyWords(entry.result)}
              text={entry.result.text}
            />
          ) : null}
          <OpenButton
            conversationId={entry.conversationId}
            opens={entry.opens}
          />
        </ItemActions>
      ) : place === "review" && entry.speed === "now" ? (
        <ItemActions>
          <Badge variant="warning">Now</Badge>
        </ItemActions>
      ) : null}
    </Item>
  );
}

/** The entry as it reads now, after a change: under "Where it stands", as a task's card says it. */
export function EntryStanding({ entry }: { entry: EntryNow }) {
  const words = usePlaceWords();
  return (
    <div data-entry-now={entry.id}>
      <CardLabel>Where it stands</CardLabel>
      <CardRows>
        <EntryRow entry={entry} words={words} />
      </CardRows>
    </div>
  );
}

/** A request's row: its mark, what it asks, where it sits and its Bot, and Open to its conversation. */
function RequestRow({ request }: { request: RequestNow }) {
  const words = usePlaceWords();
  // Named by the one rule: never the coordinator's own name.
  const roster = useNamedBotList();
  const bot = roster.data?.find((one) => one.id === request.botId)?.name;
  const place: Place = request.later ? "later" : "review";
  const Icon = kindIcon(request.kind, place);
  return (
    <Item data-request={request.id} data-request-place={place} size="sm">
      <ItemMedia variant="icon">
        <Icon />
      </ItemMedia>
      <ItemContent className="min-w-0">
        <ItemTitle className="line-clamp-2 w-auto [overflow-wrap:anywhere]">
          {request.subject}
        </ItemTitle>
        <ItemDescription>
          {[words[place], bot].filter(Boolean).join(" · ")}
        </ItemDescription>
      </ItemContent>
      {request.conversationId ? (
        <ItemActions>
          <OpenButton conversationId={request.conversationId} opens={null} />
        </ItemActions>
      ) : null}
    </Item>
  );
}

/** The request as it reads now, after Later or Bring back. */
export function RequestStanding({ request }: { request: RequestNow }) {
  return (
    <div data-request-now={request.id}>
      <CardLabel>Where it stands</CardLabel>
      <CardRows>
        <RequestRow request={request} />
      </CardRows>
    </div>
  );
}

/* ------------------------------------------------------------------------------------------------
 * Reads
 * --------------------------------------------------------------------------------------------- */

/** At most this many rows a part; the rest are in Inbox. */
const SHOWN = 5;

function Rows<T>({
  items,
  more,
  moreWords,
  row,
}: {
  items: readonly T[];
  more: number;
  moreWords: string;
  row: (item: T) => { key: string; node: ReactNode };
}) {
  return (
    <CardRows>
      {items.slice(0, SHOWN).map((item, index) => {
        const { key, node } = row(item);
        return (
          <Fragment key={key}>
            {index > 0 ? <Separator /> : null}
            {node}
          </Fragment>
        );
      })}
      {more > 0 ? (
        <>
          {items.length > 0 ? <Separator /> : null}
          <p className="px-3 py-2.5 text-muted-foreground text-xs">
            And {more} more {moreWords}.
          </p>
        </>
      ) : null}
    </CardRows>
  );
}

/** What waits on the person (`read_requests`): For review first, then Later. */
export function RequestsReadCard({
  output,
  state,
  reason,
}: {
  output: Record<string, unknown> | null;
  state: SettingsToolCardProps["state"];
  reason?: string;
}) {
  const words = usePlaceWords();
  const screen = useListScreen();
  const requests = (Array.isArray(output?.requests) ? output.requests : [])
    .map(requestNowOf)
    .filter((one): one is RequestNow => one !== null);
  const parts = [
    { place: "review" as const, rows: requests.filter((one) => !one.later) },
    { place: "later" as const, rows: requests.filter((one) => one.later) },
  ];
  // A request put off for later still waits on the person: the count is every row the card shows.
  const waiting = requests.length;
  return (
    <SettingsReadCard
      caption={
        waiting === 0
          ? "Nothing waits on you"
          : `${waiting} ${waiting === 1 ? "waits" : "wait"} on you`
      }
      icon={IconInbox}
      link={{ to: screen.path, label: `Open ${screen.label}` }}
      state={state}
      title="What waits on you"
      {...(reason ? { reason } : {})}
    >
      {requests.length === 0 ? (
        <NothingListed>Nothing waits on you.</NothingListed>
      ) : (
        parts.map((part) =>
          part.rows.length === 0 ? null : (
            <section aria-label={words[part.place]} key={part.place}>
              <CardLabel>
                {words[part.place]}{" "}
                <span className="tabular-nums">{part.rows.length}</span>
              </CardLabel>
              <Rows
                items={part.rows}
                more={Math.max(0, part.rows.length - SHOWN)}
                moreWords={`in ${screen.label}`}
                row={(request) => ({
                  key: request.id,
                  node: <RequestRow request={request} />,
                })}
              />
            </section>
          ),
        )
      )}
    </SettingsReadCard>
  );
}

/**
 * A day, YYYY-MM-DD, against the server's today: `today`, `yesterday` or the day itself, and its words
 * (Today, Yesterday, or the date). Never this device's clock or zone: the person's day is the server's.
 */
export function dayOf(
  day: string,
  today: string | null,
): { key: string; words: string } {
  if (today && day === today) return { key: "today", words: "Today" };
  const at = Date.parse(`${day}T00:00:00Z`);
  if (Number.isNaN(at)) return { key: day, words: "" };
  if (today && Date.parse(`${today}T00:00:00Z`) - at === 86_400_000)
    return { key: "yesterday", words: "Yesterday" };
  return {
    key: day,
    words: formatDate(at, {
      weekday: "short",
      day: "numeric",
      month: "short",
      timeZone: "UTC",
    }),
  };
}

/** What the person finished or dismissed (`read_history`), newest first, each with its day. */
export function HistoryReadCard({
  view,
  output,
  state,
  reason,
}: {
  view: string;
  output: Record<string, unknown> | null;
  state: SettingsToolCardProps["state"];
  reason?: string;
}) {
  const words = usePlaceWords();
  const dismissed = view === "dismissed";
  // Inbox opens on the part of its history the card lists, under Done today.
  const screen = useListScreen(
    undefined,
    "done",
    dismissed ? "dismissed" : "done",
  );
  // The server answers `{history: {view, entries, nextCursor, today}}`; a flat page is read the same.
  const page = isObject(output?.history) ? output.history : output;
  const entries = entriesNowOf(page?.entries);
  const today =
    textOrNull(page?.today) ??
    (isObject(page?.day) ? textOrNull(page.day.date) : null);
  const more = page?.nextCursor ? 1 : 0;
  const title = dismissed ? "Dismissed from review" : "Done";
  return (
    <SettingsReadCard
      icon={dismissed ? IconArchive : IconCircleCheck}
      link={{ to: screen.path, label: `Open ${screen.label}` }}
      state={state}
      title={title}
      {...(reason ? { reason } : {})}
    >
      {entries.length === 0 ? (
        <NothingListed>
          {dismissed ? "Nothing dismissed." : "Nothing done yet."}
        </NothingListed>
      ) : (
        <section aria-label={title}>
          <CardRows>
            {entries.slice(0, SHOWN).map((entry, index) => (
              <Fragment key={entry.id}>
                {index > 0 ? <Separator /> : null}
                <EntryRow
                  entry={entry}
                  open={false}
                  words={words}
                  {...(entry.day ? { when: dayOf(entry.day, today) } : {})}
                />
              </Fragment>
            ))}
            {entries.length > SHOWN || more > 0 ? (
              <>
                <Separator />
                <p className="px-3 py-2.5 text-muted-foreground text-xs">
                  And more in {screen.label}.
                </p>
              </>
            ) : null}
          </CardRows>
        </section>
      )}
    </SettingsReadCard>
  );
}

/** Where one entry opens (`open`): the entry, and Open to its place. Opening changes nothing. */
export function OpenEntryCard({
  output,
  state,
  reason,
}: {
  output: Record<string, unknown> | null;
  state: SettingsToolCardProps["state"];
  reason?: string;
}) {
  const entry = entryNowOf(output?.entry);
  const screen = useListScreen(entry?.id);
  return (
    <SettingsReadCard
      icon={IconInbox}
      link={{ to: screen.path, label: `Open ${screen.label}` }}
      state={state}
      title={entry?.title || "Open an entry"}
      wrapTitle
      {...(reason ? { reason } : {})}
    >
      {entry ? (
        <EntryStanding entry={entry} />
      ) : (
        <NothingListed>It isn't on your list any more.</NothingListed>
      )}
    </SettingsReadCard>
  );
}
