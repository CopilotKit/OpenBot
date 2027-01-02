import { useSidePanel } from "@/components/redesign-shell/side-panel/side-panel";
import { GoalDetailsForm } from "@/components/responsibilities/goal-details-form";
import { EditRoutinePage } from "@/components/routines/edit-routine-page";
import { NewRoutinePage } from "@/components/routines/new-routine-page";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import type { RoutineDraft } from "@/lib/api/generated/model";
import { useNamedBotList } from "@/lib/chief-of-staff/coordinator";
import type { ResponsibilityRecord } from "@/lib/responsibilities";
import type { RoutineRecord } from "@/lib/routines/queries";
import { type PlanBot, usePlanPanel } from "./openers";

/*
 * NEW ROUTINE, EDIT ROUTINE AND EDIT GOAL OVER THE PLAN PANEL. The design opens them as a dialog over
 * the panel (its `formDesk`), not as a page: the panel stays where it was behind it. The form is the
 * one the pages draw (`NewRoutinePage`, `EditRoutinePage`, the goal page's `GoalDetailsForm`), every
 * field of it, in the dialog's frame.
 *
 * The dialog traps focus, closes on Escape and gives focus back to the button that opened it. On a
 * phone it is a sheet the height of the screen (`planning.css`, `.routine-dialog`).
 */

/**
 * New routine, for a Bot, from its Routines or Goals tab. After Create the panel shows where the work
 * went, as the design does: a check-in on the Bot's Proactivity, a goal made from Goals on Goals, and
 * anything else on Routines, for the Bot it was made for.
 */
export function NewRoutineDialog({
  bot,
  goal = false,
  channelId,
  draft,
  open,
  onOpenChange,
}: {
  /**
   * The Bot it starts out for. None where it was opened for every Bot (Routines for all Bots, or
   * today's `/routines/new` address without `?agentId=`): the person picks one in the form.
   */
  bot?: PlanBot | undefined;
  /** Opened as Set a goal, from the Goals tab. */
  goal?: boolean;
  /** The conversation it posts in, from the clock beside a conversation's message box. */
  channelId?: string | undefined;
  /** What the Routines box read from a sentence (its Finish): the form opens filled in. */
  draft?: RoutineDraft | undefined;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const panel = useSidePanel();
  const plan = usePlanPanel();
  // Named by the one rule: the coordinator's Bot is the checks across Bots in the new design.
  const agents = useNamedBotList();
  return (
    <Dialog onOpenChange={onOpenChange} open={open}>
      <DialogContent className="routine-dialog shadow-dialog">
        <NewRoutinePage
          {...(bot ? { agentId: bot.id } : {})}
          {...(channelId ? { channelId } : {})}
          {...(draft ? { draft } : {})}
          dialog={{
            onCancel: () => onOpenChange(false),
            onDone: ({ agentId, kind }) => {
              onOpenChange(false);
              const from = { chat: panel.current?.chat ?? null };
              const id = agentId || bot?.id || "";
              const name =
                agents.data?.find((agent) => agent.id === id)?.name ??
                bot?.name ??
                "Routines";
              const made = { id, name };
              if (kind === "check-in") plan.openProactivity(made, from);
              else
                plan.openTab(
                  made,
                  kind === "goal" && goal ? "goals" : "routines",
                  from,
                );
            },
          }}
          goal={goal}
        />
      </DialogContent>
    </Dialog>
  );
}

/** Edit goal, from a goal's view in the panel: the goal page's Details. Save and Cancel close it. */
export function EditGoalDialog({
  goal,
  open,
  onOpenChange,
}: {
  goal: ResponsibilityRecord;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  return (
    <Dialog onOpenChange={onOpenChange} open={open}>
      <DialogContent className="routine-dialog shadow-dialog">
        <GoalDetailsForm
          dialog={{ onDone: () => onOpenChange(false) }}
          goal={goal}
        />
      </DialogContent>
    </Dialog>
  );
}

/** Edit routine, from a routine's view in the panel. Save and Cancel close it; the view stays. */
export function EditRoutineDialog({
  routine,
  open,
  onOpenChange,
}: {
  routine: RoutineRecord;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  return (
    <Dialog onOpenChange={onOpenChange} open={open}>
      <DialogContent className="routine-dialog shadow-dialog">
        <EditRoutinePage
          dialog={{ onDone: () => onOpenChange(false) }}
          routine={routine}
        />
      </DialogContent>
    </Dialog>
  );
}
