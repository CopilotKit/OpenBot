import { pollJitter } from "@openbot/shared/retry-wait";
import { queryOptions } from "@tanstack/react-query";
import type { SupportAccess, SupportSession } from "@/lib/api/generated/model";
import {
  getSupportAccess,
  getSupportSession,
} from "@/lib/api/generated/support-access/support-access";
import { organizationId } from "@/lib/api/request";
import { ClientError } from "@/lib/client";
import { inBackground } from "@/lib/in-background";
import { queryClient } from "@/query-client";
import { supportSessionRemembered } from "./session-memory";

export type { SupportAccess, SupportSession };

export const supportAccessKeys = {
  all: ["support-access"] as const,
  access: () => ["support-access", "access"] as const,
  session: () => ["support-access", "session"] as const,
};

/**
 * Where support access stands for the organization: off, or on until when and turned on by whom,
 * with who entered under it and the last few times it was on. Admin only. While it is on, read again
 * every half minute while the page is shown, so a session that starts or a grant that runs out shows
 * by itself: a grant ends on its clock, which no server event marks. While it is off nothing moves,
 * and it is read only when the page opens or the admin changes it.
 */
export function supportAccessQueryOptions() {
  return queryOptions({
    queryKey: supportAccessKeys.access(),
    refetchInterval: (query: { state: { data?: SupportAccess } }) =>
      readAgainIn(query.state.data),
    refetchIntervalInBackground: false,
    queryFn: async ({ signal }): Promise<SupportAccess> => {
      try {
        return await getSupportAccess(organizationId(), {
          signal,
          fallback: "Couldn't load support access.",
        });
      } catch (error) {
        noticeBotAdminOff(error);
        throw error;
      }
    },
  });
}

/** When to read support access again: half a minute while it is on, never while it is off. */
function readAgainIn(access: SupportAccess | undefined): number | false {
  return access?.state === "on" ? pollJitter(30_000) : false;
}

/** The prefix of Bot admin's gate read (`useBotAdmin`), every organization's. */
const BOT_ADMIN_GATE = ["deployment", "bot-admin"] as const;

/**
 * Bot admin was switched off for this organization while the tab was open (403 BOT_ADMIN_OFF): its
 * gate is read again, so every Bot admin screen and entry goes at once, not after its minute is up.
 */
export function noticeBotAdminOff(error: unknown): void {
  if (error instanceof ClientError && error.code === "BOT_ADMIN_OFF")
    inBackground(queryClient.invalidateQueries({ queryKey: BOT_ADMIN_GATE }));
}

/** How often a tab in a support session asks whether it still is, while it is shown. */
export const SUPPORT_SESSION_CHECK_MS = 30_000;

/**
 * The support session this tab is in, or null when it is in none.
 *
 * Asked only where the tab has reason to (lib/support-access/session-memory.ts), so nobody else ever
 * sends it. Then every half minute while the tab is shown, spread so tabs don't ask together, and
 * when the tab is looked at again: an admin turning support access off, or its time running out,
 * takes the banner away and shows the ended screen within that. A 404 (not in one), a 401 (the
 * session's cookie is gone) and a 403 BOT_ADMIN_OFF are all "no session", never a failure.
 */
export function supportSessionQueryOptions() {
  return queryOptions({
    queryKey: supportAccessKeys.session(),
    enabled: supportSessionRemembered(),
    staleTime: 10_000,
    refetchOnWindowFocus: true,
    refetchInterval: () => pollJitter(SUPPORT_SESSION_CHECK_MS),
    refetchIntervalInBackground: false,
    retry: false,
    queryFn: async ({ signal }): Promise<SupportSession | null> => {
      try {
        return await getSupportSession(organizationId(), {
          signal,
          fallback: "Couldn't check the support session.",
        });
      } catch (error) {
        noticeBotAdminOff(error);
        if (error instanceof ClientError && endsNothing(error)) return null;
        throw error;
      }
    },
  });
}

/** The answers that mean this browser is in no support session. */
function endsNothing(error: ClientError): boolean {
  return (
    error.status === 404 ||
    error.status === 401 ||
    (error.status === 403 && error.code === "BOT_ADMIN_OFF")
  );
}
