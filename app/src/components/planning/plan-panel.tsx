import { type KeyboardEvent, useRef } from "react";
import { PLAN_TABS, setPlanTab, usePlanTab } from "@/lib/planning/plan-tab";
import type { PlanBot } from "./openers";
import { GoalsTabView, RoutinesTabView } from "./records-view";
import { TasksView } from "./tasks-view";

/*
 * A BOT'S PLAN PANEL: Tasks, Routines and Goals, as tabs under the panel's title (the Bot's name).
 * The tab showing is remembered per Bot (`usePlanTab`), so the conversation's heading opens the one
 * it was asked for and Back returns to the one left.
 *
 * The tabs follow the ARIA tabs pattern: one tab stop, Left and Right (and Home and End) move between
 * them and show the one moved to.
 */
export function PlanPanel({ bot, chat }: { bot: PlanBot; chat: string | null }) {
  const { tab } = usePlanTab(bot.id);
  const tabs = useRef<(HTMLButtonElement | null)[]>([]);
  const index = PLAN_TABS.findIndex((one) => one.tab === tab);

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const last = PLAN_TABS.length - 1;
    const to =
      event.key === "ArrowRight"
        ? index === last
          ? 0
          : index + 1
        : event.key === "ArrowLeft"
          ? index === 0
            ? last
            : index - 1
          : event.key === "Home"
            ? 0
            : event.key === "End"
              ? last
              : null;
    const next = to === null ? undefined : PLAN_TABS[to];
    if (to === null || !next) return;
    event.preventDefault();
    setPlanTab(bot.id, next.tab);
    tabs.current[to]?.focus();
  };

  const panelId = `plan-${bot.id}-panel`;
  return (
    <div className="plan-panel" data-plan-tab={tab}>
      {/* biome-ignore lint/a11y/useSemanticElements: the ARIA tabs pattern, which has no element of its own */}
      <div
        aria-label={`${bot.name}'s plan`}
        className="plan-tabs"
        onKeyDown={onKeyDown}
        role="tablist"
      >
        {PLAN_TABS.map((one, at) => (
          <button
            aria-controls={panelId}
            aria-selected={one.tab === tab}
            className="plan-tab"
            id={`plan-${bot.id}-${one.tab}`}
            key={one.tab}
            onClick={() => setPlanTab(bot.id, one.tab)}
            ref={(element) => {
              tabs.current[at] = element;
            }}
            role="tab"
            tabIndex={one.tab === tab ? 0 : -1}
            type="button"
          >
            {one.label}
          </button>
        ))}
      </div>
      <div
        aria-labelledby={`plan-${bot.id}-${tab}`}
        className="plan-tabpanel"
        id={panelId}
        role="tabpanel"
      >
        {tab === "tasks" ? (
          <TasksView botId={bot.id} botName={bot.name} />
        ) : tab === "routines" ? (
          <RoutinesTabView bot={bot} chat={chat} />
        ) : (
          <GoalsTabView bot={bot} chat={chat} />
        )}
      </div>
    </div>
  );
}
