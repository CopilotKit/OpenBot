import { eventWords } from "@openbot/shared/event-name";
import { sayTimeOfDay } from "@openbot/shared/scheduled-time";
import { useQuery } from "@tanstack/react-query";
import type { ComponentType, SVGProps } from "react";
import { CHAT_CARD, ChatFold } from "@/components/gallery/fold";
import {
  IconBolt,
  IconClock,
  IconEye,
  IconRefresh,
  IconUsers,
} from "@/components/icons";
import { Card, CardTitle } from "@/components/ui/card";
import type {
  MorningBriefEntry,
  TaskListBot,
  TaskListSpeed,
} from "@/lib/api/generated/model";
import { useListWords } from "@/lib/inbox/design-words";
import { usePersonClock } from "@/lib/schedule-clock";
import { groupBrief, standingFor } from "@/lib/tasks-list/groups";
import { tasksListQueryOptions } from "@/lib/tasks-list/queries";
import {
  DoneEntry,
  HandledEntry,
  NeedsYouEntry,
  Part,
} from "./morning-brief-card";
import { OpenTasksButton } from "./parts";

/** One thing a look raised, as the server recorded it with the card. */
export type LookCardEntry = {
  entryId: string;
  title: string;
  speed: TaskListSpeed;
  bots: TaskListBot[];
};

/** What the card is drawn from: the call the server recorded in the conversation. */
export type LookCardArgs = {
  lookId: string;
  /** What woke the look. A value this app doesn't know reads as a look. */
  wake: string;
  event: { app: string; name: string } | null;
  at: string;
  raised: LookCardEntry[];
  more: number;
};

type Icon = ComponentType<SVGProps<SVGSVGElement>>;

/** What woke the look, in the words and the icon the card says it with. */
function wokenBy(args: LookCardArgs): { words: string; icon: Icon } {
  switch (args.wake) {
    case "schedule":
      return { words: "Scheduled look", icon: IconClock };
    case "run_now":
      return { words: "Look now", icon: IconEye };
    case "event":
      // The one rule's words, which name the app ("A new email arrives in Gmail"); a card recorded
      // with an identifier ("GMAIL_NEW_GMAIL_MESSAGE") is put in words too (shared/event-name.ts).
      return {
        words: args.event
          ? eventWords(args.event.app, args.event.name)
          : "A connector sent an event",
        icon: IconBolt,
      };
    case "bot_report":
      return { words: "Your Bots reported", icon: IconUsers };
    case "in_flight":
      return { words: "Something changed", icon: IconRefresh };
    default:
      return { words: "Look", icon: IconEye };
  }
}

/**
 * A look that raised something, as the Chief of Staff posts it in its conversation: what woke it,
 * when, and each thing it raised, Now first, as Claude Duet's main thread posts when something needs
 * a decision. One per look; a quiet look posts none (the server).
 *
 * DRAWN FROM WHAT WAS RECORDED, READ AS IT STANDS NOW. The card is the call the server recorded in the
 * conversation, carrying what the look raised. Each entry is read on the Tasks list as it is now, and
 * grouped by the one rule every surface counts with (`groupBrief`), as the morning brief's card is:
 * one the person finished since is Done, one a Bot took on is Being handled. So a reload, or another
 * device, shows what was done since.
 */
export function LookCard({ args }: { args: LookCardArgs }) {
  const list = useQuery(tasksListQueryOptions());
  const said = useListWords();
  const { words, icon } = wokenBy(args);
  // "9:48 PM": when the look ended, on the person's own kept clock, named when this device keeps another.
  const at = sayTimeOfDay(args.at, usePersonClock());
  const listed = list.data?.entries ?? [];
  // Until the list is read (loading, offline, refused): each entry as it was raised, still needing
  // the person. The card never waits on the list to say what the look found.
  const unread = !list.data;
  const entries: MorningBriefEntry[] = args.raised.map((one) => ({
    entryId: one.entryId,
    title: one.title,
    speed: one.speed,
    bots: one.bots,
    firstStep: null,
    // What stands for it on the list now: a task whose run asks the person something is the question
    // it asks, still Needs you, never Done.
    current: standingFor(one.entryId, listed),
  }));
  const grouped = unread
    ? { needsYou: entries, beingHandled: [], done: [], now: 0 }
    : groupBrief({ needsYou: entries, beingHandled: [] });
  const raised = args.raised.length + args.more;
  return (
    <Frame lookId={args.lookId} state={unread ? "loading" : "posted"}>
      <Header
        icon={icon}
        subtitle={at ? `${words} · ${at}` : words}
        title={raised === 1 ? "Found 1 thing" : `Found ${raised} things`}
      />
      {/* What it raised, folded to fit the chat as the morning brief's card is (`ChatFold`). */}
      <ChatFold controlsClassName="px-4 pb-2">
        {grouped.needsYou.length ? (
          <Part count={grouped.needsYou.length} title={said.review}>
            {grouped.needsYou.map((entry) => (
              <NeedsYouEntry entry={entry} key={entry.entryId} />
            ))}
          </Part>
        ) : (
          <p className="px-4 pb-3.5 text-muted-foreground text-sm">
            Nothing from this look needs you now.
          </p>
        )}
        {grouped.beingHandled.length ? (
          <Part count={grouped.beingHandled.length} title={said.progress}>
            {grouped.beingHandled.map((entry) => (
              <HandledEntry entry={entry} key={entry.entryId} />
            ))}
          </Part>
        ) : null}
        {grouped.done.length ? (
          <Part count={grouped.done.length} title={said.doneToday}>
            {grouped.done.map((entry) => (
              <DoneEntry entry={entry} key={entry.entryId} />
            ))}
          </Part>
        ) : null}
      </ChatFold>
      <div className="flex items-center justify-between gap-2 border-border border-t px-4 py-2.5">
        <p className="text-muted-foreground text-xs">
          {args.more > 0 ? `${args.more} more on your Tasks list` : null}
        </p>
        <OpenTasksButton variant="ghost" />
      </div>
    </Frame>
  );
}

function Frame({
  lookId,
  state,
  children,
}: {
  lookId: string;
  state: "loading" | "posted";
  children: React.ReactNode;
}) {
  return (
    <Card
      {...CHAT_CARD}
      className="my-2 w-full max-w-2xl overflow-hidden"
      data-look={lookId}
      data-slot="look-card"
      data-state={state}
    >
      {children}
    </Card>
  );
}

function Header({
  icon: Shown,
  title,
  subtitle,
}: {
  icon: Icon;
  title?: string;
  subtitle: string;
}) {
  return (
    <div className="flex items-center gap-2.5 px-4 pt-3.5 pb-2.5">
      <span className="flex size-7 shrink-0 items-center justify-center rounded-md border border-border text-muted-foreground [&_svg]:size-4">
        <Shown aria-hidden />
      </span>
      <div className="flex min-w-0 flex-1 flex-col">
        <CardTitle>{title ?? subtitle}</CardTitle>
        {title ? (
          <p className="truncate text-muted-foreground text-xs">{subtitle}</p>
        ) : null}
      </div>
    </div>
  );
}
