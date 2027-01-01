import { moreWaiting } from "@openbot/shared/inbox-words";
import { formatDate } from "@openbot/shared/time-text";
import { useQuery } from "@tanstack/react-query";
import { Fragment, type ReactNode } from "react";
import { CHAT_CARD, ChatFold } from "@/components/gallery/fold";
import { IconCheck, IconPencil, IconSun } from "@/components/icons";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardTitle } from "@/components/ui/card";
import { Separator } from "@/components/ui/separator";
import { Skeleton } from "@/components/ui/skeleton";
import type { MorningBriefEntry } from "@/lib/api/generated/model";
import { useItemConversations, useRedesign } from "@/lib/deployment/queries";
import { useListWords } from "@/lib/inbox/design-words";
import { failureSaid } from "@/lib/load-failure";
import { groupBrief } from "@/lib/tasks-list/groups";
import { type EntryPlace, entryPlace } from "@/lib/tasks-list/place";
import { morningBriefQueryOptions } from "@/lib/tasks-list/queries";
import { EntryBots, OpenTasksButton } from "./parts";
import { PlaceLink } from "./place-link";

/**
 * The morning brief, as the Chief of Staff posts it in its conversation: its read of the day, what
 * needs the person (Now first), each with the first step it drafted for them to review, and what the
 * Bots are working on. As Claude Duet's morning brief, in the Chief of Staff's own conversation.
 *
 * READ BY ITS ID, AS IT STANDS NOW. The card is the `morning_brief` call the server recorded in the
 * conversation, which names the brief; the brief is read from the server (`getMorningBrief`) with each
 * entry as it is now. So a reload, or another device, shows what was done since, grouped as the Tasks
 * list groups it (`groupBrief`): an entry finished since moves under Done and out of the Needs you
 * count, one a Bot took on moves under Being handled, and one no longer listed is Done too.
 */
export function MorningBriefCard({
  briefId,
  recorded,
}: {
  briefId?: string;
  /** What was said with the brief when it was posted: drawn where the brief can't be read now. */
  recorded?: RecordedBrief;
}) {
  const words = useListWords();
  const redesign = useRedesign();
  const brief = useQuery({
    ...morningBriefQueryOptions(briefId ?? ""),
    enabled: Boolean(briefId),
  });

  /*
   * Not on this OpenBot (a conversation moved from another), or named only by what was said with it:
   * the brief as it was posted. Never nothing and never a step, while there is a brief to show.
   */
  if (!briefId || brief.data === null)
    return recorded ? (
      <RecordedBriefCard briefId={briefId} recorded={recorded} />
    ) : null;

  if (brief.isPending)
    return (
      <Frame briefId={briefId} state="loading">
        <Header />
        <div aria-busy className="flex flex-col gap-2 px-4 pb-4">
          <Skeleton className="h-4 w-full" />
          <Skeleton className="h-4 w-4/5" />
          <Skeleton className="h-4 w-3/5" />
        </div>
      </Frame>
    );

  if (brief.error || !brief.data)
    return (
      <Frame briefId={briefId} state="failed">
        <Header />
        <div className="flex flex-wrap items-center justify-between gap-2 px-4 pb-4">
          <p className="text-destructive text-sm" role="alert">
            {failureSaid(brief.error)}
          </p>
          <Button
            disabled={brief.isFetching}
            onClick={() => void brief.refetch()}
            size="sm"
            variant="outline"
          >
            {brief.isFetching ? "Retrying…" : "Retry"}
          </Button>
        </div>
      </Frame>
    );

  const { summary, localDate } = brief.data;
  // Grouped as the Tasks list groups them now, by the one rule every surface counts with: what the
  // person finished since the brief is Done, not still counted under Needs you.
  const { needsYou, beingHandled, done } = groupBrief(brief.data);
  // The brief names the top of the Tasks list; how many more needed them then are there (its counts
  // are the whole list's when it was posted).
  const more = Math.max(
    0,
    brief.data.counts.needsYou - brief.data.needsYou.length,
  );
  return (
    <Frame briefId={briefId} state="posted">
      <Header day={dayOf(localDate)} />
      {/*
       * The read of the day and its parts, folded to fit the chat it is drawn in (`ChatFold`): a
       * brief of a dozen things stood taller than the Chief of Staff's Chat tab, and the tab opened
       * on its last rows. Open Tasks stays under the fold.
       */}
      <ChatFold controlsClassName="px-4 pb-2">
        {summary.trim() ? (
          <p className="whitespace-pre-wrap px-4 pb-3.5 text-sm [overflow-wrap:anywhere]">
            {summary.trim()}
          </p>
        ) : null}
        {needsYou.length ? (
          <Part count={needsYou.length} title={words.review}>
            {needsYou.map((entry) => (
              <NeedsYouEntry entry={entry} key={entry.entryId} />
            ))}
          </Part>
        ) : brief.data.needsYou.length ? (
          // It named things that needed the person then, all handled since: news the read can't say.
          <p className="px-4 pb-3.5 text-muted-foreground text-sm">
            Nothing from this brief needs you now.
          </p>
        ) : summary.trim() ? null : (
          /*
           * ONE STATEMENT, NO ECHO. A brief that named nothing for the person says so in its own read
           * of the day ("Nothing new needs you this morning…"), and the line under it said it again
           * (found in dogfooding, 11 Dec 2026). An empty part is left out, as an empty state's heading
           * and body each say something different (Atlassian, SAP Fiori); the line is only for a brief
           * with no read at all.
           */
          <p className="px-4 pb-3.5 text-muted-foreground text-sm">
            Nothing needs you this morning.
          </p>
        )}
        {beingHandled.length ? (
          <Part count={beingHandled.length} title={words.progress}>
            {beingHandled.map((entry) => (
              <HandledEntry entry={entry} key={entry.entryId} />
            ))}
          </Part>
        ) : null}
        {done.length ? (
          <Part count={done.length} title={words.doneToday}>
            {done.map((entry) => (
              <DoneEntry entry={entry} key={entry.entryId} />
            ))}
          </Part>
        ) : null}
      </ChatFold>
      <div className="flex items-center justify-end gap-3 border-border border-t px-4 py-2.5">
        {more > 0 ? (
          <p
            className="mr-auto text-muted-foreground text-sm"
            data-slot="morning-brief-more"
          >
            {moreWaiting(more, redesign)}
          </p>
        ) : null}
        <OpenTasksButton variant="ghost" />
      </div>
    </Frame>
  );
}

/** The brief as it was said in the conversation: its summary and how many were in each part then. */
export type RecordedBrief = {
  briefId?: string;
  summary: string;
  counts: { needsYou: number; beingHandled: number; done: number };
};

/**
 * The brief from what was said with it, for a brief this OpenBot can't read now: its read of the day
 * and how many needed the person, were being handled and were done when it was posted. Open Tasks
 * goes to where each is now.
 */
function RecordedBriefCard({
  briefId,
  recorded,
}: {
  briefId: string | undefined;
  recorded: RecordedBrief;
}) {
  const { summary, counts } = recorded;
  const words = useListWords();
  const parts = [
    { title: words.review, count: counts.needsYou },
    { title: words.progress, count: counts.beingHandled },
    { title: words.doneToday, count: counts.done },
  ];
  return (
    <Frame briefId={briefId} state="recorded">
      <Header />
      {/* The read of the day folds to fit the chat, as the posted brief's does (`ChatFold`). */}
      {summary.trim() ? (
        <ChatFold controlsClassName="px-4 pb-2">
          <p className="whitespace-pre-wrap px-4 pb-3.5 text-sm [overflow-wrap:anywhere]">
            {summary.trim()}
          </p>
        </ChatFold>
      ) : null}
      <dl className="flex flex-col border-border border-t">
        {parts.map((part, index) => (
          <Fragment key={part.title}>
            {index > 0 ? <Separator className="mx-4 w-auto" /> : null}
            <div className="flex items-center justify-between gap-3 px-4 py-2.5 text-sm">
              <dt className="font-medium">{part.title}</dt>
              <dd className="text-muted-foreground tabular-nums">
                {part.count}
              </dd>
            </div>
          </Fragment>
        ))}
      </dl>
      <div className="flex items-center justify-end gap-3 border-border border-t px-4 py-2.5">
        <OpenTasksButton variant="ghost" />
      </div>
    </Frame>
  );
}

function Frame({
  briefId,
  state,
  children,
}: {
  briefId: string | undefined;
  state: "loading" | "failed" | "posted" | "recorded";
  children: ReactNode;
}) {
  return (
    <Card
      {...CHAT_CARD}
      aria-label="Morning brief"
      className="my-2 w-full max-w-2xl overflow-hidden"
      data-morning-brief={briefId}
      data-slot="morning-brief-card"
      data-state={state}
      role="region"
    >
      {children}
    </Card>
  );
}

function Header({ day }: { day?: string }) {
  return (
    <div className="flex items-center gap-2.5 px-4 pt-3.5 pb-2.5">
      <span className="flex size-7 shrink-0 items-center justify-center rounded-md border border-border text-muted-foreground [&_svg]:size-4">
        <IconSun aria-hidden />
      </span>
      <div className="flex min-w-0 flex-col">
        <CardTitle>Morning brief</CardTitle>
        {day ? <p className="text-muted-foreground text-xs">{day}</p> : null}
      </div>
    </div>
  );
}

/** "Tuesday, 9 December": the workday it briefed, read as a calendar day, never shifted by a zone. */
function dayOf(localDate: string): string {
  const [year, month, day] = localDate.split("-").map(Number);
  if (!year || !month || !day) return localDate;
  return formatDate(new Date(year, month - 1, day), {
    weekday: "long",
    day: "numeric",
    month: "long",
  });
}

/** One part of the brief under a small label and its count, its entries split by hairlines. */
export function Part({
  title,
  count,
  children,
}: {
  title: string;
  count: number;
  children: ReactNode[];
}) {
  return (
    <section aria-label={title} className="border-border border-t">
      <h3 className="flex items-center gap-1.5 px-4 pt-3 pb-1 font-medium text-sm">
        {title}
        <span className="text-muted-foreground tabular-nums">{count}</span>
      </h3>
      <div className="flex flex-col">
        {children.map((child, index) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: entries carry their own keys inside.
          <Fragment key={index}>
            {index > 0 ? <Separator className="mx-4 w-auto" /> : null}
            {child}
          </Fragment>
        ))}
      </div>
    </section>
  );
}

/** What became of an entry since the brief, in place of its actions. */
function Outcome({ icon, children }: { icon: ReactNode; children: ReactNode }) {
  return (
    <p
      className="flex items-center gap-1.5 text-muted-foreground text-xs [&_svg]:size-3.5 [&_svg]:shrink-0"
      role="status"
    >
      {icon}
      {children}
    </p>
  );
}

/**
 * Where an entry of a brief or a look's card opens: where it stands on the Tasks list now, by the one
 * rule every surface that lists it uses (lib/tasks-list/place.ts). Nowhere once it has left the list.
 */
function placeOf(entry: MorningBriefEntry, itemPages: boolean): EntryPlace {
  return entry.current ? entryPlace(entry.current, { itemPages }) : null;
}

/** An entry's words: a link to where it opens, or plain words when it opens nowhere. */
function EntryTitle({
  entry,
  place,
}: {
  entry: MorningBriefEntry;
  place: EntryPlace;
}) {
  const title = entry.current?.title ?? entry.title;
  return place ? (
    <PlaceLink className="hover:underline" place={place}>
      {title}
    </PlaceLink>
  ) : (
    title
  );
}

/** One that still needs the person: Now first, the step drafted for review, and Open. */
export function NeedsYouEntry({ entry }: { entry: MorningBriefEntry }) {
  const now = entry.current;
  const place = placeOf(entry, useItemConversations());
  return (
    <div
      className="flex flex-col gap-1.5 px-4 py-3"
      data-current={entry.current?.id}
      data-entry={entry.entryId}
      data-state="needs_you"
    >
      <div className="flex min-w-0 items-start gap-2">
        <p className="min-w-0 flex-1 font-medium text-sm [overflow-wrap:anywhere]">
          <EntryTitle entry={entry} place={place} />
        </p>
        {(now?.speed ?? entry.speed) === "now" ? (
          <Badge variant="warning">Now</Badge>
        ) : null}
      </div>
      <EntryBots bots={now?.bots ?? entry.bots} />
      {entry.firstStep ? (
        <div className="flex flex-col gap-1 rounded-md bg-muted px-3 py-2">
          <p className="flex items-center gap-1.5 text-muted-foreground text-xs [&_svg]:size-3.5">
            <IconPencil aria-hidden />
            Drafted for you to review. Nothing is sent until you say so.
          </p>
          <p className="whitespace-pre-wrap text-sm [overflow-wrap:anywhere]">
            {entry.firstStep}
          </p>
        </div>
      ) : null}
      {place ? (
        <div className="flex flex-wrap gap-2 pt-0.5">
          <Button
            render={(props) => <PlaceLink place={place} {...props} />}
            size="sm"
            variant="outline"
          >
            Open
          </Button>
        </div>
      ) : null}
    </div>
  );
}

/** One a Bot is on now, by which Bot. */
export function HandledEntry({ entry }: { entry: MorningBriefEntry }) {
  const now = entry.current;
  return (
    <div
      className="flex flex-col gap-1 px-4 py-2.5"
      data-current={entry.current?.id}
      data-entry={entry.entryId}
      data-state="being_handled"
    >
      <p className="text-sm [overflow-wrap:anywhere]">
        <EntryTitle entry={entry} place={placeOf(entry, false)} />
      </p>
      <EntryBots bots={now?.bots ?? entry.bots} />
    </div>
  );
}

/** One finished since the brief, or no longer on the list: it says which, and offers nothing. */
export function DoneEntry({ entry }: { entry: MorningBriefEntry }) {
  const now = entry.current;
  return (
    <div
      className="flex flex-col gap-1 px-4 py-2.5"
      data-current={entry.current?.id}
      data-entry={entry.entryId}
      data-state={now ? "done" : "cleared"}
    >
      <p className="text-muted-foreground text-sm [overflow-wrap:anywhere]">
        <EntryTitle entry={entry} place={placeOf(entry, false)} />
      </p>
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <EntryBots bots={now?.bots ?? entry.bots} />
        {now ? (
          <Outcome icon={<IconCheck className="text-success" />}>Done</Outcome>
        ) : (
          <Outcome icon={<IconCheck />}>No longer on your list</Outcome>
        )}
      </div>
    </div>
  );
}
