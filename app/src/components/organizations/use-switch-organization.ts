import { useMutation } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { useState } from "react";
import { toast } from "@/components/ui/toast";
import { useRedesign } from "@/lib/deployment/queries";
import { failureToastType, failureWords } from "@/lib/load-failure";
import { useCurrentOrganizationId } from "@/lib/organizations/current";
import { switchOrganizationMutationOptions } from "@/lib/organizations/mutations";
import { queryClient } from "@/query-client";
import { switchRefusal } from "./switch-guard";

/** The one toast a switch that did not finish says itself in. */
const SWITCH_TOAST = "organization-switch-unfinished";

/**
 * Work in another organization, from home.
 *
 * Once the server has switched, the person is taken home before the app changes over, so the
 * conversation or Bot that was open closes and is never asked for in the organization it is not
 * in. A switch the server refused leaves them where they were, told so in a toast.
 *
 * In the new design, a switch waits while a message box holds files or a call is live
 * (switch-guard.ts): nothing is asked of the server, and `refused` says why. A caller that draws
 * the words where the switch was pressed, as the account menu does under its list, passes
 * `{ saysRefusal: true }`; for every other caller they come as a toast.
 */
export function useSwitchOrganization({
  saysRefusal = false,
}: {
  saysRefusal?: boolean;
} = {}) {
  const navigate = useNavigate();
  const current = useCurrentOrganizationId();
  const redesign = useRedesign();
  const [refused, setRefused] = useState<string>();
  const switching = useMutation(
    switchOrganizationMutationOptions(queryClient, async () => {
      await navigate({ to: "/" });
    }),
  );
  return {
    pending: switching.isPending,
    refused,
    /** The words are let go, as the menu that said them closes. */
    forgetRefusal: () => setRefused(undefined),
    run: (organizationId: string) => {
      if (switching.isPending || organizationId === current) return;
      const refusal = redesign ? switchRefusal() : undefined;
      setRefused(refusal);
      if (refusal) {
        if (!saysRefusal)
          toast.add({ id: SWITCH_TOAST, title: refusal, priority: "high" });
        return;
      }
      switching.mutate(organizationId, {
        onSuccess: () => toast.close(SWITCH_TOAST),
        onError: (error) =>
          toast.add({
            // One at a time: a second refusal replaces the first. A move or a brief outage of the
            // organization is said calmly, as news, and only a failure as an error.
            id: SWITCH_TOAST,
            title: failureWords(error),
            type: failureToastType(error),
            priority: "high",
          }),
      });
    },
  };
}
