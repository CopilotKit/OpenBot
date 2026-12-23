import { mutationOptions, type QueryClient } from "@tanstack/react-query";
import { updateOrganizationInstructions } from "@/lib/api/generated/organization-settings/organization-settings";
import { idempotencyKey, organizationId } from "@/lib/api/request";
import { organizationInstructionsKeys } from "./queries";

/**
 * Replace the instructions every Bot in the organization gets. Empty text clears them. The server
 * trims and answers with what it kept, which the screen shows at once.
 */
export const saveOrganizationInstructionsMutationOptions = (
  queryClient: QueryClient,
) =>
  mutationOptions({
    mutationFn: (instructions: string) =>
      updateOrganizationInstructions(
        organizationId(),
        { instructions },
        { "Idempotency-Key": idempotencyKey() },
        { fallback: "Couldn't save the instructions for every Bot." },
      ),
    onSuccess: (kept) =>
      queryClient.setQueryData<string>(
        organizationInstructionsKeys.saved(organizationId()),
        kept.instructions,
      ),
  });
