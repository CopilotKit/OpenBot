import { mutationOptions, type QueryClient } from "@tanstack/react-query";
import { agentKeys } from "@/lib/agents/queries";
import { batchUpdateCapabilities } from "@/lib/api/generated/capabilities/capabilities";
import { idempotencyKey, organizationId } from "@/lib/api/request";
import { enterpriseKeys } from "@/lib/enterprise/queries";
import { inBackground } from "@/lib/in-background";
import { capabilityChangeKeys } from "./queries";
import type { CapabilityChange } from "./translate";

const FALLBACK = "Couldn't save the changes. Try again.";

/** Where saved changes came from: the sentence the model wrote them from. */
export type CapabilityChangeAuthoring = { source: "english"; text: string };

/**
 * Several switches in one save, with the sentence they were written from. The server refuses them,
 * saying what is wrong, unless every change checks, and saves them together or not at all.
 */
export const saveCapabilityChangesMutationOptions = (
  queryClient: QueryClient,
) =>
  mutationOptions({
    mutationFn: (variables: {
      changes: CapabilityChange[];
      authoring?: CapabilityChangeAuthoring;
    }) =>
      batchUpdateCapabilities(
        organizationId(),
        variables,
        { "Idempotency-Key": idempotencyKey() },
        { fallback: FALLBACK },
      ),
    /*
     * The switches are the Permissions page's, and a Bot's profile says whether its computer of its
     * own is in effect, decided from its owner's "Isolated Bots" switch, as the one-switch save does.
     *
     * The save leads back to the Permissions page, whose switches are drawn from the overview, and
     * the answer doesn't say what they now are (the server works that out from every change). So the
     * overview alone is read before the save lets go, and everything else behind the screen.
     */
    onSuccess: async () => {
      inBackground(
        queryClient.invalidateQueries({
          queryKey: enterpriseKeys.all,
          predicate: (query) => query.queryKey[1] !== "overview",
        }),
        queryClient.invalidateQueries({ queryKey: agentKeys.all }),
        queryClient.invalidateQueries({ queryKey: capabilityChangeKeys.all }),
      );
      await queryClient.invalidateQueries({
        queryKey: enterpriseKeys.overview(),
      });
    },
  });
