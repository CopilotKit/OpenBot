import { useQuery } from "@tanstack/react-query";
import { LoadingRows } from "@/components/layout/loading-rows";
import { PageShell } from "@/components/layout/page-shell";
import { NewRoutineButton } from "@/components/routines/new-routine-button";
import { RoutineBox } from "@/components/routines/routine-box";
import { RoutineCards } from "@/components/routines/routine-card";
import { agentListQueryOptions } from "@/lib/agents/queries";
import { loadFailure } from "@/lib/load-failure";
import { proactiveSettingsQueryOptions } from "@/lib/proactive";
import { responsibilitiesQueryOptions } from "@/lib/responsibilities";
import { routinesWithBots } from "@/lib/routines/by-bot";
import { mergeRoutines } from "@/lib/routines/merged";
import { routinesQueryOptions } from "@/lib/routines/queries";

/** What a page with nothing on it offers to fill the box with: pressing one only types it. */
const EXAMPLES = [
  "Every weekday at 9, send me yesterday's new leads",
  "Every Friday at 4, summarize what changed in my projects this week",
  "Keep an eye on my inbox and tell me when a customer writes",
] as const;

/**
 * The Routines page: one box that makes a routine from a sentence, then every routine the person
 * has, one card each, in one list across their Bots: running first, then the ones that need a
 * look, then by when each runs next. Each card names its Bot. The switch for every Bot's check-ins
 * is in Settings → Notifications.
 *
 * Reads what `RoutinesList` reads (routines, goals, check-ins, and the shown and hidden Bots that
 * name the cards), so each card opens and changes its own record the way it always did. The
 * standard `PageShell` header, as every other page has, with New routine on its title row for the
 * routine the box can't say in a sentence, and the box as its first content. An empty page has no
 * button: its heading asks for a first routine, and the box with its examples is how it starts.
 */
export function RoutinesHome() {
  const routines = useQuery(routinesQueryOptions());
  const goals = useQuery(responsibilitiesQueryOptions());
  const checkIns = useQuery(proactiveSettingsQueryOptions());
  const shownBots = useQuery(agentListQueryOptions());
  const hiddenBots = useQuery(agentListQueryOptions(true));

  const rows = mergeRoutines({
    routines: routines.data?.routines ?? [],
    goals: goals.data ?? [],
    checkIns: checkIns.data ?? [],
  });
  const cards = routinesWithBots(
    rows,
    shownBots.data ?? [],
    hiddenBots.data ?? [],
  ).map(({ row, bot }) => ({ row, bot, botName: bot.name }));
  // The Bots are waited for too: a card whose Bot is not read yet would name "A Bot".
  const pending =
    routines.isPending ||
    goals.isPending ||
    checkIns.isPending ||
    shownBots.isPending ||
    hiddenBots.isPending;
  const failed = [
    routines.error ? "routines" : null,
    goals.error ? "goals" : null,
    checkIns.error ? "proactive checks" : null,
    shownBots.error || hiddenBots.error ? "Bots" : null,
  ].filter((name): name is string => name !== null);
  const empty = !pending && failed.length === 0 && rows.length === 0;

  return (
    <PageShell
      action={empty ? undefined : <NewRoutineButton />}
      description="Your Bots start these on their own: on a schedule, toward a goal, or when something happens."
      className={
        empty
          ? "[&>header]:items-center [&>header]:text-center [&_[data-slot=page-title]]:text-3xl"
          : undefined
      }
      title={empty ? "Give your Bots some work" : "Routines"}
    >
      <RoutineBox
        bots={shownBots.data}
        examples={empty ? EXAMPLES : undefined}
      />

      {/* The list's own 12px under this makes the 36px between page sections. */}
      <div className="mt-6">
        {/* One read failing leaves the others listed, and says which part is missing. */}
        {failed.length > 0 ? (
          <p className="mb-4 text-destructive text-sm" role="alert">
            {loadFailure(
              [
                routines.error,
                goals.error,
                checkIns.error,
                shownBots.error,
                hiddenBots.error,
              ],
              `Couldn't load your ${failed.join(" and ")}. Try again in a moment.`,
            )}
          </p>
        ) : null}
        {/* Pending draws the list's shape; cards already read stay while they refetch. */}
        {pending ? (
          <LoadingRows label="Loading your routines" />
        ) : (
          <RoutineCards cards={cards} />
        )}
      </div>
    </PageShell>
  );
}
