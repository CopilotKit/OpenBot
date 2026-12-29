import { ClientError } from "@/lib/client";
import { deploymentKeys } from "@/lib/deployment/queries";
import { queryClient } from "@/query-client";

/** Whether a refusal says Bot Admin isn't offered here any more (403 `BOT_ADMIN_OFF`). */
export function botAdminTurnedOff(error: unknown): boolean {
  return (
    error instanceof ClientError &&
    error.status === 403 &&
    error.code === "BOT_ADMIN_OFF"
  );
}

/**
 * A Bot Admin read or write, which reads the gate again when the server says Bot Admin was turned
 * off while the page was open (slice 0's contract): `useBotAdmin()` then turns false, and every Bot
 * Admin screen goes as if it had never been there. The refusal is thrown on as it came.
 */
export async function whileBotAdmin<T>(call: () => Promise<T>): Promise<T> {
  try {
    return await call();
  } catch (error) {
    if (botAdminTurnedOff(error))
      void queryClient.invalidateQueries({
        queryKey: deploymentKeys.botAdmin(undefined).slice(0, 2),
      });
    throw error;
  }
}
