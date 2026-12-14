import type { QueryClient } from "@tanstack/react-query";
import { getCreateOrganizationUrl } from "@/lib/api/generated/organizations/organizations";
import { workInMade } from "@/lib/organizations/mutations";
import type { PendingWrite } from "./renewal";

/**
 * WHAT A WRITE'S SCREEN DOES WITH THE ANSWER, DONE TOO WHEN A RENEWAL SENT THE WRITE AGAIN.
 *
 * On a hosted OpenBot a write an admin's proof has run out for is refused for renewal, the page goes
 * through the hosted sign-in and back (or, in OpenBot Desktop's window, waits for Try again), and the
 * write is sent again, once, from what was kept of it (renewal-replay.ts). The screen that sent it is
 * gone by then, and with it whatever it would have done with the answer. For most writes reading the
 * page again is all that is left to do. Not for these: each one's screen promises a next step, and the
 * step is taken here, with the answer the write sent again got.
 *
 * Found on staging, 14 Dec 2026: creating an organization from the account menu ("You switch to it as
 * soon as it's created") met an expired proof, the create was sent again on the way back, and the
 * person was left in their own organization with the new one listed but not active.
 */
type FollowUp = {
  method: string;
  path: string;
  next: (answer: unknown, queryClient: QueryClient) => Promise<void>;
};

const FOLLOW_UPS: readonly FollowUp[] = [
  // New organization: work in it, as the dialog does once it is made.
  {
    method: "POST",
    path: getCreateOrganizationUrl(),
    next: async (answer, queryClient) => {
      const id = (answer as { organization?: { id?: unknown } } | null)
        ?.organization?.id;
      if (typeof id === "string") await workInMade(queryClient, id);
    },
  },
];

/** The path of a kept write's address, whether it was kept as a path or a whole address. */
function pathOf(address: string): string {
  return new URL(address, "http://openbot.invalid").pathname;
}

/** The next step of `write`'s screen, taken with the answer it was sent again for. */
export async function followUpReplayed(
  write: PendingWrite,
  response: Response,
  queryClient: QueryClient,
): Promise<void> {
  const step = FOLLOW_UPS.find(
    (one) =>
      one.method === write.method.toUpperCase() &&
      one.path === pathOf(write.path),
  );
  if (!step) return;
  const answer: unknown = await response.json().catch(() => null);
  await step.next(answer, queryClient);
}
