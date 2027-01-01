import { useQuery } from "@tanstack/react-query";
import { useSidePanel } from "@/components/redesign-shell/side-panel/side-panel";
import { GoalDetailsForm } from "@/components/responsibilities/goal-details-form";
import { EditRoutinePage } from "@/components/routines/edit-routine-page";
import { NewRoutinePage } from "@/components/routines/new-routine-page";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import { agentListQueryOptions } from "@/lib/agents/queries";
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
  open,
  onOpenChange,
}: {
  bot: PlanBot;
  /** Opened as Set a goal, from the Goals tab. */
  goal?: boolean;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const panel = useSidePanel();
  const plan = usePlanPanel();
  const agents = useQuery(agentListQueryOptions());
  return (
    <Dialog onOpenChange={onOpenChange} open={open}>
      <DialogContent className="routine-dialog shadow-dialog">
        <NewRoutinePage
          agentId={bot.id}
          dialog={{
            onCancel: () => onOpenChange(false),
            onDone: ({ agentId, kind }) => {
              onOpenChange(false);
              const from = { chat: panel.current?.chat ?? null };
              const name =
                agents.data?.find((agent) => agent.id === agentId)?.name ??
                bot.name;
              const made = { id: agentId || bot.id, name };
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
