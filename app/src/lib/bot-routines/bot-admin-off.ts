import { ClientError } from "@/lib/client";
import { deploymentKeys } from "@/lib/deployment/queries";
import { inBackground } from "@/lib/in-background";
import { currentOrganizationId } from "@/lib/organizations/current";
import { queryClient } from "@/query-client";

/**
 * A Bot Admin read or write the server refused as `BOT_ADMIN_OFF`: Bot Admin was switched off for
 * this organization while the page was open. Whether it is offered is read again, so the Bot page
 * stops drawing Bot Admin (`useBotAdmin`) rather than showing a refusal under a tab that no longer
 * belongs there. The error goes on as it was, for whatever drew the read to say.
 */
export function refreshWhenBotAdminOff(error: unknown): void {
  if (error instanceof ClientError && error.code === "BOT_ADMIN_OFF")
    inBackground(
      queryClient.invalidateQueries({
        queryKey: deploymentKeys.botAdmin(currentOrganizationId()),
      }),
    );
}
