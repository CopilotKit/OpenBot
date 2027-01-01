import { IconChecklist, IconRepeat, IconTargetArrow } from "@/components/icons";
import { useSidePanel } from "@/components/redesign-shell/side-panel/side-panel";
import { type PlanTab, usePlanTab } from "@/lib/planning/plan-tab";
import { PLAN_PANEL, type PlanBot, usePlanPanel } from "./openers";

const BUTTONS: { tab: PlanTab; label: string; Icon: typeof IconChecklist }[] = [
  { tab: "tasks", label: "Tasks", Icon: IconChecklist },
  { tab: "routines", label: "Routines", Icon: IconRepeat },
  { tab: "goals", label: "Goals", Icon: IconTargetArrow },
];

/**
 * A CONVERSATION'S TASKS, ROUTINES AND GOALS, in its heading (the design's `#botWork`): each opens
 * the Bot's plan panel on that tab, in place beside the conversation, and says it is open while the
 * panel shows that tab. Where the heading is narrow they fold into one Work button, which opens
 * Tasks, and then into its icon alone (planning.css).
 */
export function PlanHeadingButtons({
  bot,
  chat,
}: {
  bot: PlanBot;
  /** The conversation they are in. */
  chat: string;
}) {
  const plan = usePlanPanel();
  const { current } = useSidePanel();
  const { tab } = usePlanTab(bot.id);
  const shown = current?.name === PLAN_PANEL && current.bot === bot.id;
  return (
    <div className="plan-heading" data-slot="plan-heading">
      {BUTTONS.map(({ tab: one, label, Icon }) => (
        <button
          aria-expanded={shown && tab === one}
          className="plan-heading-button"
          data-tab={one}
          key={one}
          onClick={() => plan.openTab(bot, one, { chat })}
          type="button"
        >
          <Icon aria-hidden />
          <span>{label}</span>
        </button>
      ))}
      <button
        aria-expanded={shown}
        aria-label="Work, tasks, routines and goals"
        className="plan-heading-button"
        data-work=""
        onClick={() => plan.openTab(bot, "tasks", { chat })}
        type="button"
      >
        <IconChecklist aria-hidden />
        <span>Work</span>
      </button>
    </div>
  );
}
