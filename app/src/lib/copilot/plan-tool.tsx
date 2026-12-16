import { useRenderTool } from "@copilotkit/react-core/v2";
import {
  type PlanStep,
  type PlanStepStatus,
  readPlan,
  UPDATE_PLAN_TOOL,
} from "@openbot/shared/plan";
import { z } from "zod";
import {
  IconCheck,
  IconCircleMinus,
  IconListCheck,
  IconX,
} from "@/components/icons";
import { cn } from "@/lib/utils";

/**
 * A Bot's plan for a long job (`update_plan`, shared/plan.ts): the checklist the person watches fill
 * in while the job runs.
 *
 * RENDER ONLY. The server answers the call and writes nothing; the plan is the call's arguments.
 *
 * ONE CHECKLIST PER TURN. A Bot sends the whole list on each update, so a turn holds several calls;
 * the transcript keeps one, at the first call's place with the latest call's steps
 * (`latestPlanPerTurn`), so the checklist fills in where it first appeared instead of moving down
 * the conversation with every update. Open while the turn runs; folded with the rest of the turn's
 * work once the answer is in.
 *
 * DRAWN AS A STEP ROW IS, NOT AS A CARD. A line in the work's own muted type ("Plan · 1 of 4 done"),
 * and the steps hung under it on the rule a line's opened part hangs on (tool-line.tsx), one short
 * line each. A boxed checklist stood out above the work it was only keeping track of.
 *
 * THE STEP UNDER WAY IS MARKED, NOT ANIMATED. The step row the Bot is running already shimmers, and
 * a plan cannot tell when its turn ends: a step left in progress would have shimmered on for ever.
 *
 * Drawn as its arguments arrive, so a plan still being written fills in a step at a time.
 */
const parameters = z.object({
  steps: z
    .array(
      z.object({ step: z.string().optional(), status: z.string().optional() }),
    )
    .optional(),
});

const SAID: Record<PlanStepStatus, string> = {
  completed: "done",
  in_progress: "in progress",
  pending: "not started",
  cancelled: "not done",
  failed: "couldn't be done",
};

function Mark({ status }: { status: PlanStepStatus }) {
  if (status === "completed")
    return <IconCheck aria-hidden className="size-3.5 text-muted-foreground" />;
  // A step the Bot didn't do, said quietly: why is in its answer, and the job may still be done.
  if (status === "cancelled")
    return (
      <IconCircleMinus
        aria-hidden
        className="size-3.5 text-muted-foreground/70"
      />
    );
  if (status === "failed")
    return <IconX aria-hidden className="size-3.5 text-destructive" />;
  return (
    <span
      aria-hidden
      className={cn(
        "flex size-3 items-center justify-center rounded-full border",
        status === "in_progress"
          ? "border-foreground"
          : "border-muted-foreground/50",
      )}
    >
      {status === "in_progress" ? (
        <span className="size-1.5 rounded-full bg-foreground" />
      ) : null}
    </span>
  );
}

export function PlanList({ steps }: { steps: readonly PlanStep[] }) {
  const done = steps.filter((step) => step.status === "completed").length;
  return (
    <div className="my-1.5 min-w-0" data-slot="plan">
      <div className="flex min-w-0 items-baseline gap-1.5 text-muted-foreground text-sm">
        <IconListCheck aria-hidden className="size-4 shrink-0 self-center" />
        <span className="shrink-0">Plan</span>
        <span className="opacity-70">
          {done} of {steps.length} done
        </span>
      </div>
      <ol className="mt-1.5 ml-2 space-y-1 border-border border-l pl-3 text-sm">
        {steps.map(({ step, status }, index) => (
          <li
            className={cn(
              "flex min-w-0 items-baseline gap-2",
              status === "in_progress"
                ? "text-foreground"
                : "text-muted-foreground",
            )}
            // A plan's steps are its order: the same place is the same step, whatever its words.
            // biome-ignore lint/suspicious/noArrayIndexKey: see above
            key={index}
          >
            <span className="flex h-lh w-3.5 shrink-0 items-center justify-center">
              <Mark status={status} />
            </span>
            <span
              className={cn(
                "min-w-0",
                status === "cancelled" && "line-through opacity-70",
              )}
            >
              {step}
              <span className="sr-only">, {SAID[status]}</span>
            </span>
          </li>
        ))}
      </ol>
    </div>
  );
}

export function PlanTool() {
  useRenderTool({
    name: UPDATE_PLAN_TOOL,
    parameters,
    render: ({ parameters: given }) => {
      const steps = readPlan(given);
      return steps && steps.length > 0 ? <PlanList steps={steps} /> : null;
    },
  });
  return null;
}
