import { Link } from "@tanstack/react-router";
import { IconKey } from "@/components/icons";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { buttonVariants } from "@/components/ui/button";
import { useProviderPaths } from "@/lib/ai-connection/paths";
import { PERSONAL_PLAN, personalPlan } from "@/lib/ai-connection/providers";
import type { AiConnectionEntry } from "@/lib/api/generated/model";
import { cn } from "@/lib/utils";

/**
 * At the top of the organization's AI, for an admin, where one of its connections is a Claude or
 * ChatGPT plan that runs only for the person who signed in (`personal-plan`). A plan is one person's
 * sign-in, so where several people use OpenBot the organization's AI is an API key; one connected
 * before keeps running its own person's Bots and nobody else's. The server's sentence says why, in
 * the admin's words, and the button leads to connecting a key, where the admin can set one.
 *
 * Quiet, not dismissible, as the update notice is: it goes once a key is the organization's AI.
 */
export function PersonalPlanNotice({
  list,
  editable,
}: {
  list: { connections: readonly AiConnectionEntry[] };
  /** An admin connects the organization's AI here. False where whoever runs OpenBot sets it. */
  editable: boolean;
}) {
  const paths = useProviderPaths();
  const plan = list.connections.find(personalPlan);
  if (!plan?.problem) return null;
  return (
    <Alert
      className="mt-4"
      data-personal-plan=""
      role="status"
      variant="warning"
    >
      <IconKey />
      <AlertTitle>{PERSONAL_PLAN.title}</AlertTitle>
      <AlertDescription>{plan.problem.detail}</AlertDescription>
      {editable ? (
        <div className="col-start-2 mt-2 flex flex-wrap gap-2">
          <Link
            className={cn(buttonVariants({ size: "sm" }))}
            {...paths.connect("organization")}
          >
            {PERSONAL_PLAN.connect}
          </Link>
        </div>
      ) : null}
    </Alert>
  );
}
