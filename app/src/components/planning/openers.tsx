import { useMemo } from "react";
import type { ProactivitySubpage } from "@/components/bot-proactivity/in-panel";
import {
  FOCUS_PAGE_TITLE,
  PROACTIVITY_PAGE_WORDS,
} from "@/components/bot-proactivity/page-words";
import { lazyPanelView } from "@/components/redesign-shell/side-panel/lazy-view";
import { useSidePanel } from "@/components/redesign-shell/side-panel/side-panel";
import type { NewRoutineRequest } from "@/components/routines/new-routine-here";
import { useListedBot } from "@/lib/chief-of-staff/coordinator";
import { type PlanTab, setPlanTab } from "@/lib/planning/plan-tab";

// Each view loads when the panel may be opened, not with everything that can open it (lazy-view.ts).
const AllRoutinesView = lazyPanelView(
  () => import("./all-routines-view"),
  "AllRoutinesView",
);
const PlanHeadActions = lazyPanelView(
  () => import("./plan-head"),
  "PlanHeadActions",
);
const PlanPanel = lazyPanelView(() => import("./plan-panel"), "PlanPanel");
const ProactivityView = lazyPanelView(
  () => import("./proactivity-view"),
  "ProactivityView",
);
const ProactivityPageView = lazyPanelView(
  () => import("./proactivity-pages"),
  "ProactivityPageView",
);
const RecordDetail = lazyPanelView(
  () => import("./record-detail"),
  "RecordDetail",
);

/*
 * THE PLAN PANEL'S OPENERS, for whatever opens it: the conversation's heading (its Tasks, Routines and
 * Goals buttons), a row inside the panel, a card in chat. Each opens a view of the side panel
 * (`useSidePanel`), so Back inside the panel returns to where it was opened from.
 *
 * A Bot's three tabs are one panel (`plan`, the Bot's own): opening another tab of it shows that tab
 * without adding a step to Back, as switching tabs inside it does.
 */

/** The panels this group opens, by name. */
export const PLAN_PANEL = "plan";
export const PLAN_RECORD_PANEL = "plan-record";
export const ALL_ROUTINES_PANEL = "routines";
export const PROACTIVITY_PANEL = "proactivity";

/** The Bot a panel is for: its id, and its name for the panel's title. */
export type PlanBot = { id: string; name: string };

/** Where it was opened: the conversation it was opened in, or none. */
export type PlanFrom = { chat?: string | null };

export type PlanPanelOpeners = {
  /** The Bot's panel on its Tasks tab. */
  openTasks: (bot: PlanBot, from?: PlanFrom) => void;
  /** The Bot's panel on its Routines tab. */
  openRoutines: (bot: PlanBot, from?: PlanFrom) => void;
  /** The Bot's panel on its Goals tab. */
  openGoals: (bot: PlanBot, from?: PlanFrom) => void;
  /** The Bot's panel on the tab given. */
  openTab: (bot: PlanBot, tab: PlanTab, from?: PlanFrom) => void;
  /**
   * One routine's or goal's own view. `botId` where it is known (an address names only the record);
   * `edit` opens its Edit form over it, as a routine's Edit address does.
   */
  openRecord: (
    record: {
      kind: "routine" | "goal";
      id: string;
      botId?: string | null;
      edit?: boolean;
    },
    from?: PlanFrom,
  ) => void;
  /**
   * Routines for all Bots: the sentence box and every Bot's routines and goals. `newRoutine` opens
   * New routine over it, as today's `/routines/new` address does.
   */
  openAllRoutines: (
    from?: PlanFrom,
    options?: { newRoutine?: NewRoutineRequest },
  ) => void;
  /** A Bot's Proactivity. */
  openProactivity: (bot: PlanBot, from?: PlanFrom) => void;
  /**
   * One of the pages a Bot's Proactivity opens (Reports to, Schedule, Add focus, Add event, What it
   * has learned, a focus's page), over whatever is open, with Back to it. `arg` is the focus.
   */
  openProactivityPage: (
    botId: string,
    page: ProactivitySubpage,
    from?: PlanFrom,
    arg?: string,
  ) => void;
};

/** The plan panel's openers. Inside the new design's frame only, as the side panel is. */
export function usePlanPanel(): PlanPanelOpeners {
  const panel = useSidePanel();
  const listed = useListedBot();
  return useMemo(() => {
    const openTab = (bot: PlanBot, tab: PlanTab, from: PlanFrom = {}) => {
      setPlanTab(bot.id, tab);
      const chat = from.chat ?? null;
      panel.open(
        { name: PLAN_PANEL, view: null, chat, bot: bot.id },
        // The panel's title, named by the one rule: never the server's name for the coordinator's Bot.
        listed.from(bot.id, bot.name),
        <PlanPanel bot={bot} chat={chat} key={bot.id} />,
        { actions: <PlanHeadActions bot={bot} key={bot.id} /> },
      );
    };
    return {
      openTab,
      openTasks: (bot, from) => openTab(bot, "tasks", from),
      openRoutines: (bot, from) => openTab(bot, "routines", from),
      openGoals: (bot, from) => openTab(bot, "goals", from),
      openRecord: (record, from = {}) => {
        const chat = from.chat ?? null;
        panel.open(
          {
            name: PLAN_RECORD_PANEL,
            view: { screen: record.kind, arg: record.id },
            chat,
            bot: record.botId ?? null,
          },
          record.kind === "goal" ? "Goal" : "Routine",
          <RecordDetail
            chat={chat}
            edit={record.edit === true}
            id={record.id}
            key={`${record.kind}:${record.id}`}
            kind={record.kind}
          />,
        );
      },
      openAllRoutines: (from = {}, options = {}) => {
        const chat = from.chat ?? null;
        panel.open(
          { name: ALL_ROUTINES_PANEL, view: null, chat, bot: null },
          "Routines",
          <AllRoutinesView chat={chat} newRoutine={options.newRoutine} />,
        );
      },
      openProactivity: (bot, from = {}) => {
        const chat = from.chat ?? null;
        panel.open(
          { name: PROACTIVITY_PANEL, view: null, chat, bot: bot.id },
          "Proactivity",
          <ProactivityView botId={bot.id} chat={chat} key={bot.id} />,
        );
      },
      openProactivityPage: (botId, page, from = {}, arg) => {
        const chat = from.chat ?? null;
        panel.open(
          {
            name: PROACTIVITY_PANEL,
            view: { screen: page, arg: arg ?? null },
            chat,
            bot: botId,
          },
          page === "focus"
            ? FOCUS_PAGE_TITLE
            : PROACTIVITY_PAGE_WORDS[page].title,
          <ProactivityPageView
            arg={arg}
            botId={botId}
            chat={chat}
            key={`${botId}:${page}:${arg ?? ""}`}
            page={page}
          />,
        );
      },
    };
  }, [panel, listed]);
}
