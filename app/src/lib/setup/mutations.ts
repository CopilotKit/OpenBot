import { mutationOptions, type QueryClient } from "@tanstack/react-query";
import { checkSetup } from "@/lib/api/generated/organization-settings/organization-settings";
import { idempotencyKey, organizationId } from "@/lib/api/request";
import { inBackground } from "@/lib/in-background";
import { type SetupChecklist, setupKeys } from "./queries";

/**
 * "Check again": the server asks Intelligence, the model provider and the computers again, then
 * answers. Asking them is the server's job, and it holds the keys; the browser only says when.
 *
 * Its answer is the checklist the check just made, so the screen draws that at once; the rest of
 * what is about setup is read again behind the screen (`lib/in-background.ts`).
 */
export function recheckSetupMutationOptions(queryClient: QueryClient) {
  return mutationOptions({
    mutationFn: (): Promise<SetupChecklist> =>
      checkSetup(
        organizationId(),
        { "Idempotency-Key": idempotencyKey() },
        { fallback: "Couldn't check your setup." },
      ) as Promise<SetupChecklist>,
    onSuccess: (checklist) => {
      queryClient.setQueryData(setupKeys.checklist(), checklist);
      inBackground(queryClient.invalidateQueries({ queryKey: setupKeys.all }));
    },
  });
}
