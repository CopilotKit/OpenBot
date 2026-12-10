import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import type { ReactNode } from "react";
import { BotOrb } from "@/components/agents/bot-orb";
import { IconChevronRight } from "@/components/icons";
import { TASKS_TAB } from "@/components/tasks-list/parts";
import { Badge } from "@/components/ui/badge";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemMedia,
  ItemTitle,
} from "@/components/ui/item";
import type { TaskListBot } from "@/lib/api/generated/model";
import { failureSaid } from "@/lib/load-failure";
import { tasksListQueryOptions } from "@/lib/tasks-list/queries";

/** How many of the first entries' titles the strip names before "and N more". */
const TITLES_SHOWN = 2;

/**
 * NEEDS YOU, SHORT. The Bots page kept the whole board of what waits on the person, every Bot's
 * card stacked above the Bots themselves; that list now lives on the Chief of Staff's Tasks tab,
 * ranked, as Claude Duet keeps it on its Tasks tab (decision 11 in the Proactivity 2 doc). The Bots
 * page keeps one row in its place, so nobody loses the place they know: how many things need them,
 * how many can't wait, the first of them by name, and the Bots they came from, opening the Tasks tab.
 *
 * Its count is the Tasks list's own (`counts.needsYou`), the number the Tasks tab shows. Nothing is
 * drawn while nothing needs the person.
 */
export function NeedsYouStrip() {
  const list = useQuery(tasksListQueryOptions());

  if (list.error)
    return (
      <StripRow
        bots={[]}
        description={failureSaid(list.error)}
        more={0}
        now={0}
        title="Needs you"
      />
    );
  const data = list.data;
  if (!data || data.counts.needsYou === 0) return null;

  const waiting = data.entries.filter((entry) => entry.state === "needs_you");
  const titles = waiting.slice(0, TITLES_SHOWN).map((entry) => entry.title);
  const more = data.counts.needsYou - titles.length;
  const bots = new Map<string, TaskListBot>();
  for (const entry of waiting)
    for (const bot of entry.bots) if (!bots.has(bot.id)) bots.set(bot.id, bot);

  return (
    <StripRow
      bots={[...bots.values()]}
      description={titles.join(" · ")}
      more={more}
      now={data.counts.now}
      title={
        data.counts.needsYou === 1
          ? "1 thing needs you"
          : `${data.counts.needsYou} things need you`
      }
    />
  );
}

function StripRow({
  title,
  description,
  more,
  now,
  bots,
}: {
  title: string;
  description: ReactNode;
  /** How many more need the person than the line names: said whole, never cut with the names. */
  more: number;
  now: number;
  bots: TaskListBot[];
}) {
  return (
    <Item
      aria-label={`${title}. Open Tasks`}
      data-slot="needs-you-strip"
      render={<Link to={TASKS_TAB as never} />}
      size="sm"
      variant="outline"
    >
      {bots.length ? (
        <ItemMedia>
          <span aria-hidden className="flex -space-x-2">
            {bots.slice(0, 3).map((bot) => (
              <BotOrb
                key={bot.id}
                name={bot.name}
                seed={bot.avatarSeed || bot.id}
                size={28}
              />
            ))}
          </span>
        </ItemMedia>
      ) : null}
      <ItemContent className="min-w-0">
        <ItemTitle className="flex flex-wrap items-center gap-2">
          {title}
          {now > 0 ? <Badge variant="warning">{now} now</Badge> : null}
        </ItemTitle>
        {/*
         * One line: the names give way to the window, "and N more" never does. Two clamped lines
         * cut the count of the rest off at a desktop's width.
         */}
        <ItemDescription className="line-clamp-none">
          <span className="flex min-w-0">
            <span className="truncate">{description}</span>
            {more > 0 ? (
              <span className="shrink-0 whitespace-pre">
                {" "}
                · and {more} more
              </span>
            ) : null}
          </span>
        </ItemDescription>
      </ItemContent>
      <ItemActions className="text-muted-foreground">
        <span className="hidden text-sm sm:inline">Open Tasks</span>
        <IconChevronRight aria-hidden className="size-4" />
      </ItemActions>
    </Item>
  );
}
