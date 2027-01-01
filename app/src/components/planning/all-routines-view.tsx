import { useQuery } from "@tanstack/react-query";
import { BotOrb } from "@/components/agents/bot-orb";
import { ProactivityPointer } from "@/components/routines/proactivity-pointer";
import { RoutineBox } from "@/components/routines/routine-box";
import { agentListQueryOptions } from "@/lib/agents/queries";
import { useListedBot } from "@/lib/chief-of-staff/coordinator";
import { loadFailure } from "@/lib/load-failure";
import type { PlanRecord } from "@/lib/planning/records";
import { usePlanPanel } from "./openers";
import { RecordRow, usePlanRecords } from "./records-view";
import { PlanEmpty, PlanRowButton, RowChevron } from "./rows";

/*
 * ROUTINES FOR ALL BOTS, in the panel: the sentence box that writes a routine from what the person
 * says (the Routines page's own), then every Bot's routines and goals, each Bot's under a row with its
 * orb, its name and how many it has, which opens that Bot's Routines tab. Bots in the order the
 * person's Bots are listed. Then where each Bot's proactive checks are.
 */
export function AllRoutinesView({ chat }: { chat: string | null }) {
  const plan = usePlanPanel();
  const bots = useQuery(agentListQueryOptions());
  const { records, pending, error } = usePlanRecords();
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
  return (
    <div className="plan-page" data-plan-view="all-routines">
      <div className="plan-routine-box">
        <RoutineBox bots={bots.data} />
      </div>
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
          const bot = listed.find((one) => one.id === botId);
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
