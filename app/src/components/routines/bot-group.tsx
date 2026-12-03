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
 * One Bot's routines on the Routines page: the Bot's orb, name and how many it has, then its rows in
 * one card. The name opens the Bot's own Routines page, except for a Bot no list knows, which has none.
 */
export function BotGroupSection({ group }: { group: BotGroup }) {
  const name = useGroupName(group);
  return (
    // Spaced with padding, not margin: the group's height opens and folds, and a margin outside it
    // would jump.
    <section aria-label={name} className="pb-8">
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
      <PageRows className="mt-3">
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
