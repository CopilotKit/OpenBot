import { ClientError } from "@/lib/client";
import { deploymentKeys } from "@/lib/deployment/queries";
import { inBackground } from "@/lib/in-background";
import { currentOrganizationId } from "@/lib/organizations/current";
import { queryClient } from "@/query-client";

/**
 * Whether the server refused because Bot admin is off here (403 `BOT_ADMIN_OFF`): switched off while
 * the page was open. Then `useBotAdmin()` asks the server again at once, so every Bot admin screen
 * steps back to today's app together, instead of each one showing its own refusal.
 */
export function refreshedIfBotAdminOff(error: unknown): boolean {
  if (
    !(error instanceof ClientError) ||
    error.status !== 403 ||
    error.code !== "BOT_ADMIN_OFF"
  )
    return false;
  inBackground(
    queryClient.invalidateQueries({
      queryKey: deploymentKeys.botAdmin(currentOrganizationId()),
    }),
  );
  return true;
}

/** `fn`, and when the server answers that Bot admin is off, the Bot admin answer read again too. */
export async function botAdminCall<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (error) {
    refreshedIfBotAdminOff(error);
    throw error;
  }
}
