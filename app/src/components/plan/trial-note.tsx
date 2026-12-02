import { useQuery } from "@tanstack/react-query";
import { currentUserQueryOptions } from "@/lib/auth/queries";
import { isOrganizationAdmin } from "@/lib/auth/roles";
import { trialRunningLow, usePlan } from "@/lib/plan/queries";
import { runningLowWords } from "@/lib/plan/words";
import { queryClient } from "@/query-client";

/**
 * One quiet line under the message box once most of the free trial is used
 * (`trialRunningLow`): "82% of your free trial used · Add a card". So the first word about the
 * limit comes before Bots stop, not as the dialog after.
 *
 * The link is the server's verdict on who may add a card (`addCardUrl`). A member is told to ask
 * an admin. An admin the server sent no link yet is told what happens at 100%. Nothing while the
 * plan is read, past the trial (the bar over the page and the dialog say it), or for a CopilotKit
 * employee. Named query client, as everything drawn inside a conversation.
 */
export function TrialNote() {
  const plan = usePlan({ client: queryClient });
  const role = useQuery(currentUserQueryOptions(), queryClient).data?.role;
  if (!plan || !trialRunningLow(plan)) return null;
  const words = runningLowWords(plan, isOrganizationAdmin(role));
  return (
    <p
      className="pt-2 text-center text-muted-foreground text-xs"
      data-slot="trial-note"
    >
      {words.said}
      {" · "}
      {words.action && plan.addCardUrl ? (
        <a
          className="text-foreground underline underline-offset-2 hover:no-underline"
          href={plan.addCardUrl}
        >
          {words.action}
        </a>
      ) : (
        words.next
      )}
    </p>
  );
}
