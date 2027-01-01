import { useMutation } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { ItemActions, ItemFooter } from "@/components/ui/item";
import { failureSaid } from "@/lib/load-failure";
import { keepPlanMutationOptions } from "@/lib/plan/mutations";
import { queryClient } from "@/query-client";

/**
 * On the Plan row of a canceled plan that still runs: one press and it renews again. No question
 * first, since it changes nothing until the plan would have ended and can be canceled again.
 */
export function KeepPlanButton() {
  const keep = useMutation(keepPlanMutationOptions(queryClient));
  return (
    <>
      <ItemActions>
        <Button
          disabled={keep.isPending}
          onClick={() => keep.mutate()}
          size="sm"
          variant="outline"
        >
          {keep.isPending ? "Keeping…" : "Keep plan"}
        </Button>
      </ItemActions>
      {keep.error ? (
        <ItemFooter>
          <p className="text-destructive text-sm" role="alert">
            {failureSaid(keep.error)}
          </p>
        </ItemFooter>
      ) : null}
    </>
  );
}
