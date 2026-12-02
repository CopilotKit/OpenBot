import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { AnimatePresence } from "motion/react";
import { BotOrb } from "@/components/agents/bot-orb";
import { PageRows } from "@/components/layout/page-shell";
import { RoutineRow, routineCount } from "@/components/routines/routine-row";
import { Unfold } from "@/components/routines/unfold";
import { Separator } from "@/components/ui/separator";
import { agentQueryOptions } from "@/lib/agents/queries";
import type { BotGroup } from "@/lib/routines/by-bot";
import type { MergedRoutine } from "@/lib/routines/merged";

/**
 * One row as the Routines page draws it. The shared row (`RoutineRow`), kept under this name for the
 * Bot's page, which draws it too.
 */
export function GroupRow({ row }: { row: MergedRoutine }) {
  return <RoutineRow row={row} />;
}

/**
 * The name a group heads with. A Bot no list has (one shared with you, or not listed for this
 * person) is read on its own, so its group says its real name; "A Bot" only while that read is on
 * its way or when it fails, as for a Bot that was deleted.
 */
function useGroupName(group: BotGroup): string {
  const bot = useQuery({
    ...agentQueryOptions(group.botId),
    enabled: !group.known,
    retry: false,
  });
  return group.known ? group.name : (bot.data?.name ?? group.name);
}

/**
 * One Bot's routines on the Routines page: the Bot's orb, name and how many it has, then its rows.
 * The name opens the Bot's own Routines page, except for a Bot no list knows, which has none.
 *
 * A section of the page, spaced as `PageSection` spaces one (48px above it) and its rows under the
 * label as `PageRows` puts them. Not a `PageSection` itself: its title is text only, and this one
 * leads with the Bot's orb and links its name.
 */
export function BotGroupSection({ group }: { group: BotGroup }) {
  const name = useGroupName(group);
  return (
    // The margin is inside the group's `Unfold`, which clips while it moves, so it opens and folds
    // with the group.
    <section aria-label={name} className="mt-12">
      <div className="flex items-center gap-2 text-muted-foreground text-sm">
        <BotOrb name={name} seed={group.seed} size={18} />
        {group.known ? (
          <Link
            className="font-medium text-foreground hover:underline"
            params={{ agentId: group.botId }}
            to="/bots/$agentId/routines"
          >
            {name}
          </Link>
        ) : (
          <span className="font-medium text-foreground">{name}</span>
        )}
        <span className="tabular-nums">{routineCount(group.rows.length)}</span>
      </div>
      <PageRows>
        {/* A routine made or removed while the page is open opens or folds; the rest just appear. */}
        <AnimatePresence initial={false}>
          {group.rows.map((row, index) => (
            <Unfold key={`${row.kind}:${row.id}`}>
              {index > 0 ? <Separator /> : null}
              <RoutineRow row={row} />
            </Unfold>
          ))}
        </AnimatePresence>
      </PageRows>
    </section>
  );
}
