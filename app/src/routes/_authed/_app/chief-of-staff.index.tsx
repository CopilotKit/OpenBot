import { createFileRoute } from "@tanstack/react-router";
import { z } from "zod";
import { ChiefOfStaffChatTab } from "@/components/chief-of-staff/chat-tab";
import { chiefOfStaffQueryOptions } from "@/lib/chief-of-staff/queries";
import { loadFirstScreen } from "@/lib/route-data";

/**
 * The Chief of Staff's address. Its page is its conversation's own, which this opens in place once it
 * is known (`ChiefOfStaffChatTab`); the conversation page adds what needs the person, Look now, its
 * settings and the links to All tasks and Made (`in-conversation.tsx`).
 *
 * `ask`: words to put in its box, unsent, as Home's `?ask=` does: one link reaches each person's own
 * Chief of Staff with a message ready to send (Onboarding Email 1, 18 Dec 2026).
 */
export const Route = createFileRoute("/_authed/_app/chief-of-staff/")({
  validateSearch: z.object({
    ask: z.string().max(2000).optional(),
  }),
  loader: ({ context }) =>
    context.queryClient
      ? loadFirstScreen(context.queryClient, [chiefOfStaffQueryOptions()])
      : undefined,
  component: ChiefOfStaffChatTab,
});
