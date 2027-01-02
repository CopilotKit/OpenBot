import { useQuery } from "@tanstack/react-query";
import { AnimatePresence } from "motion/react";
import { LoadingRows } from "@/components/layout/loading-rows";
import { PageSection, PageShell } from "@/components/layout/page-shell";
import { BotGroupSection } from "@/components/routines/bot-group";
import { ProactivityPointer } from "@/components/routines/proactivity-pointer";
import { RoutineBox } from "@/components/routines/routine-box";
import { Unfold } from "@/components/routines/unfold";
import {
  agentListQueryOptions,
  botsByIdQueryOptions,
} from "@/lib/agents/queries";
import { loadFailure } from "@/lib/load-failure";
import { proactiveSettingsQueryOptions } from "@/lib/proactive";
import { responsibilitiesQueryOptions } from "@/lib/responsibilities";
import { routinesByBot } from "@/lib/routines/by-bot";
import { mergeRoutines } from "@/lib/routines/merged";
import { routinesQueryOptions } from "@/lib/routines/queries";
import { readSettled } from "@/lib/settled-read";

/**
 * What a page with nothing on it offers to fill the box with: pressing one only types it. The new
 * design's Routines for all Bots offers the same ones.
 */
export const ROUTINE_EXAMPLES = [
  "Every weekday at 9, send me yesterday's new leads",
  "Every Friday at 4, summarize what changed in my projects this week",
  "Keep an eye on my inbox and tell me when a customer writes",
] as const;

/**
 * The Routines page: one box that makes a routine from a sentence, then every routine the person
 * has grouped by Bot, then a row for each proactive Bot pointing to its Proactivity tab, where its
 * proactive checks now live (Routines does work; Proactivity tells you).
 *
 * Reads what `RoutinesList` reads (routines, goals, and the shown and hidden Bots for the groups),
 * so each row opens and changes its own record the way it always did. The standard
 * `PageShell` header, as every other page has, with the box as its first content and no New routine
 * button: the box is how a routine starts.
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
    // Proactive checks live on each Bot's Proactivity tab; the section below points there.
    checkIns: [],
  });
  const groups = routinesByBot(
    rows,
    shownBots.data ?? [],
    hiddenBots.data ?? [],
  );
  // The Bots no list has, read together for their names, never one request each.
  const unknown = useQuery({
    ...botsByIdQueryOptions(
      groups.filter((group) => !group.known).map((group) => group.botId),
    ),
    retry: false,
  });
  const readName = (botId: string) =>
    unknown.data?.find((bot) => bot.id === botId)?.name;
  // The Bots are waited for too: a row whose Bot is not read yet would be drawn under "A Bot".
  const pending =
    !readSettled(routines) ||
    !readSettled(goals) ||
    !readSettled(shownBots) ||
    !readSettled(hiddenBots);
  const failed = [
    routines.error ? "routines" : null,
    goals.error ? "goals" : null,
    shownBots.error || hiddenBots.error ? "Bots" : null,
  ].filter((name): name is string => name !== null);
  const proactive = (checkIns.data?.length ?? 0) > 0;
  /*
   * Empty means no routines, whatever the Bots watch: proactive checks aren't routines any more, and
   * since every person who uses a Bot has a Chief of Staff with checks (decision 1), counting them
   * here meant nobody saw the welcome and its examples. The Proactivity section still shows below.
   */
  const empty = !pending && failed.length === 0 && rows.length === 0;

  return (
    <PageShell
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
        examples={empty ? ROUTINE_EXAMPLES : undefined}
      />

      <div className="mt-8">
        {/* One read failing leaves the others listed, and says which part is missing. */}
        {failed.length > 0 ? (
          <p className="mb-4 text-destructive text-sm" role="alert">
            {loadFailure(
              [routines.error, goals.error, shownBots.error, hiddenBots.error],
              `Couldn't load your ${failed.join(" and ")}. Try again in a moment.`,
            )}
          </p>
        ) : null}
        {/* Pending draws the list's shape; rows already read stay while they refetch. */}
        {pending ? (
          <LoadingRows label="Loading your routines" />
        ) : (
          // A Bot's first routine opens its group; its last one removed folds it away.
          <AnimatePresence initial={false}>
            {groups.map((group) => (
              <Unfold key={group.botId}>
                <BotGroupSection
                  group={group}
                  readName={readName(group.botId)}
                />
              </Unfold>
            ))}
          </AnimatePresence>
        )}
      </div>
      {pending || !proactive ? null : (
        <PageSection
          description="What your Bots watch and tell you about is on each Bot's Proactivity tab."
          title="Proactivity"
        >
          <ProactivityPointer />
        </PageSection>
      )}
    </PageShell>
  );
}
