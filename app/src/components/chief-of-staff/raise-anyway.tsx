import { RAISED_ANYWAY } from "@openbot/shared/inbox-words";
import { useMutation } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { toast } from "@/components/ui/toast";
import { raiseHeldBackMutationOptions } from "@/lib/chief-of-staff/mutations";
import { useRedesign } from "@/lib/deployment/queries";
import { queryClient } from "@/query-client";

/**
 * Raise anyway, for something the checks across Bots held back: it comes to the person after all. The
 * new design says where it went and opens it: Inbox, For review. Every row that lists a held item
 * uses this one, so each behaves the same.
 */
export function useRaiseAnyway() {
  const redesign = useRedesign();
  const navigate = useNavigate();
  return useMutation({
    ...raiseHeldBackMutationOptions(queryClient),
    onSuccess: () => {
      if (!redesign) return;
      toast.add({ title: RAISED_ANYWAY, type: "success" });
      void navigate({ to: "/inbox" });
    },
  });
}

/** The row's action: Raise anyway, or Raised once it was. */
export function RaiseAnywayAction({
  itemId,
  raised,
  raise,
}: {
  itemId: string;
  raised: boolean;
  raise: ReturnType<typeof useRaiseAnyway>;
}) {
  if (raised || raise.isSuccess) return <Badge variant="success">Raised</Badge>;
  return (
    <Button
      disabled={raise.isPending}
      onClick={() => raise.mutate(itemId)}
      size="sm"
      variant="outline"
    >
      {raise.isPending ? "Raising…" : "Raise anyway"}
    </Button>
  );
}
