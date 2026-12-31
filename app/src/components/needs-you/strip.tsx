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
import { groupTasksList, needsYouSaid } from "@/lib/tasks-list/groups";
import { tasksListQueryOptions } from "@/lib/tasks-list/queries";

/**
 * NEEDS YOU, SHORT. The Bots page kept the whole board of what waits on the person, every Bot's
 * card stacked above the Bots themselves; that list now lives on the Chief of Staff's Tasks tab,
 * ranked, as Claude Duet keeps it on its Tasks tab (decision 11 in the Proactivity 2 doc). The Bots
 * page keeps one row in its place, so nobody loses the place they know: how many things need them,
 * how many can't wait, the first of them by name, and the Bots they came from, opening the Tasks tab.
 *
 * ONE COUNT. The headline, the name under it and "and N more" all come from the Tasks list's one
 * group of what needs the person (`groupTasksList`), the group the Tasks tab and the brief's card
 * count too, so they always add up. The line names only the first: a second name shared the line and
 * was cut away by a long first one, leaving "and 1 more" beside one name under "3 things need you".
 * Nothing is drawn while nothing needs the person.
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
  if (!list.data) return null;
  const { needsYou: waiting, now } = groupTasksList(list.data.entries);
  const first = waiting[0];
  if (!first) return null;

  const bots = new Map<string, TaskListBot>();
  for (const entry of waiting)
    for (const bot of entry.bots) if (!bots.has(bot.id)) bots.set(bot.id, bot);

  return (
    <StripRow
      bots={[...bots.values()]}
      description={first.title}
      more={waiting.length - 1}
      now={now}
      title={needsYouSaid(waiting.length)}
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
      // Its own mark: an Item keeps its slot, so the list it sits in styles it.
      data-needs-you-strip=""
      render={<Link to={TASKS_TAB as never} />}
      size="sm"
      variant="outline"
    >
      {bots.length ? (
        <ItemMedia>
          <span aria-hidden className="flex -space-x-2">
            {bots.slice(0, 3).map((bot) => (
              <BotOrb
                finish={bot.finish}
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
