import { createFileRoute, redirect } from "@tanstack/react-router";
import { z } from "zod";
import { ChiefOfStaffChatTab } from "@/components/chief-of-staff/chat-tab";
import { chiefOfStaffQueryOptions } from "@/lib/chief-of-staff/queries";
import { loadFirstScreen } from "@/lib/route-data";
import { redesignOffered } from "./-redesign-old-address";

/**
 * The Chief of Staff's address. Its page is its conversation's own, which this opens in place once it
 * is known (`ChiefOfStaffChatTab`); the conversation page adds what needs the person, Look now, its
 * settings and the links to All tasks and Made (`in-conversation.tsx`).
 *
 * `ask`: words to put in its box, unsent, as Home's `?ask=` does: one link reaches each person's own
 * Chief of Staff with a message ready to send (Onboarding Email 1, 18 Dec 2026).
 *
 * Where the new design is offered, an old address: Inbox, before its read can set one up or start a
 * look (`redesignOffered`).
 */
export const Route = createFileRoute("/_authed/_app/chief-of-staff/")({
  validateSearch: z.object({
    ask: z.string().max(2000).optional(),
  }),
  beforeLoad: async ({ context }) => {
    if (await redesignOffered(context.queryClient))
      throw redirect({ to: "/inbox", replace: true });
  },
  loader: ({ context }) =>
    context.queryClient
      ? loadFirstScreen(context.queryClient, [chiefOfStaffQueryOptions()])
      : undefined,
  component: ChiefOfStaffChatTab,
});
