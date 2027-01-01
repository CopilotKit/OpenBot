import { useQuery } from "@tanstack/react-query";
import { useCallback, useState } from "react";
import { BotOrb } from "@/components/agents/bot-orb";
import {
  NewRoutineHereContext,
  type NewRoutineRequest,
} from "@/components/routines/new-routine-here";
import { ProactivityPointer } from "@/components/routines/proactivity-pointer";
import { RoutineBox } from "@/components/routines/routine-box";
import { ROUTINE_EXAMPLES } from "@/components/routines/routines-home";
import { agentListQueryOptions } from "@/lib/agents/queries";
import { useListedBot } from "@/lib/chief-of-staff/coordinator";
import { loadFailure } from "@/lib/load-failure";
import type { PlanRecord } from "@/lib/planning/records";
import { usePlanPanel } from "./openers";
import { RecordRow, usePlanRecords } from "./records-view";
import { NewRoutineDialog } from "./routine-dialogs";
import { PlanEmpty, PlanRowButton, RowChevron } from "./rows";

/*
 * ROUTINES FOR ALL BOTS, in the panel: the sentence box that writes a routine from what the person
 * says (the Routines page's own), then every Bot's routines and goals, each Bot's under a row with its
 * orb, its name and how many it has, which opens that Bot's Routines tab. Bots in the order the
 * person's Bots are listed. Then where each Bot's proactive checks are.
 *
 * It is also what today's Routines page became (components/bot-settings/bots-address.tsx), so it
 * keeps that page's controls: the examples under an empty box, and New routine, which the box's
 * Finish and the `/routines/new` address open in a dialog over the panel. Each row's on/off switch
 * is on its own view (`RecordDetail`'s "Routine on"), one press away.
 */
export function AllRoutinesView({
  chat,
  newRoutine,
}: {
  chat: string | null;
  /** New routine, open over the panel from the start: today's `/routines/new` address. */
  newRoutine?: NewRoutineRequest | undefined;
}) {
  const plan = usePlanPanel();
  const bots = useQuery(agentListQueryOptions());
  // The Bots the person hid are still theirs, and so are their routines: named as Explore Bots'
  // hidden section names them. "A Bot" only for one they can't see at all.
  const hiddenBots = useQuery(agentListQueryOptions(true));
  const botOf = (botId: string) =>
    bots.data?.find((bot) => bot.id === botId) ??
    hiddenBots.data?.find((bot) => bot.id === botId);
  const nameOf = (botId: string) => botOf(botId)?.name ?? "A Bot";
  const { records, pending, error } = usePlanRecords();
  // New routine over the panel: from the address that opened it, or the box's Finish.
  const [creating, setCreating] = useState<NewRoutineRequest | null>(
    newRoutine ?? null,
  );
  const [creatingOpen, setCreatingOpen] = useState(newRoutine !== undefined);
  const openNewRoutine = useCallback((request: NewRoutineRequest) => {
    setCreating(request);
    setCreatingOpen(true);
  }, []);
  const creatingFor = creating?.agentId
    ? { id: creating.agentId, name: nameOf(creating.agentId) }
    : undefined;
  // A list of Bots, so the one rule: the coordinator's Bot heads no group here.
  const listedBot = useListedBot();
  const byBot = new Map<string, PlanRecord[]>();
  for (const record of records)
    if (listedBot.shows(record.botId))
      byBot.set(record.botId, [...(byBot.get(record.botId) ?? []), record]);
  const listed = bots.data ?? [];
  const order = [
    ...listed.map((bot) => bot.id).filter((id) => byBot.has(id)),
    ...[...byBot.keys()].filter((id) => !listed.some((bot) => bot.id === id)),
  ];
  // Nothing to list yet: the box offers the Routines page's examples, as that page did.
  const empty = !error && !pending && listedBot.ready && order.length === 0;
  return (
    <div className="plan-page" data-plan-view="all-routines">
      <div className="plan-routine-box">
        <NewRoutineHereContext.Provider value={openNewRoutine}>
          <RoutineBox
            bots={bots.data}
            examples={empty ? ROUTINE_EXAMPLES : undefined}
          />
        </NewRoutineHereContext.Provider>
      </div>
      {creating ? (
        <NewRoutineDialog
          bot={creatingFor}
          channelId={creating.channelId}
          draft={creating.draft}
          // A new request is a new form, filled in from it.
          key={JSON.stringify(creating)}
          onOpenChange={setCreatingOpen}
          open={creatingOpen}
        />
      ) : null}
      {error ? (
        <p className="plan-empty" role="alert">
          {loadFailure(
            error,
            "Couldn't load your routines. Try again in a moment.",
          )}
        </p>
      ) : pending || !listedBot.ready ? null : order.length === 0 ? (
        <PlanEmpty>
          Say what a Bot should do, and when, to make a routine.
        </PlanEmpty>
      ) : (
        order.map((botId) => {
          const bot = botOf(botId);
          const name = bot?.name ?? "A Bot";
          const rows = byBot.get(botId) ?? [];
          return (
            <section
              aria-labelledby={`plan-all-${botId}-name`}
              className="plan-group"
              key={botId}
            >
              <PlanRowButton
                className="plan-group-head"
                id={`plan-all-${botId}`}
                onClick={() => plan.openRoutines({ id: botId, name }, { chat })}
              >
                <span aria-hidden className="plan-group-orb">
                  {/* The seed and finish the person's Bot saved; a Bot not in the list read (one
                      they can no longer see) has no saved record here, and is the neutral orb. */}
                  <BotOrb
                    finish={bot ? (bot.finish ?? null) : null}
                    name={name}
                    seed={bot?.avatarSeed ?? null}
                    size={20}
                  />
                </span>
                <b className="plan-group-name" id={`plan-all-${botId}-name`}>
                  {name}
                </b>
                <span className="plan-count">{rows.length}</span>
                <RowChevron />
              </PlanRowButton>
              {rows.map((record) => (
                <RecordRow
                  chat={chat}
                  key={`${record.kind}:${record.id}`}
                  record={record}
                />
              ))}
            </section>
          );
        })
      )}
      <div className="plan-after">
        <ProactivityPointer />
      </div>
    </div>
  );
}
