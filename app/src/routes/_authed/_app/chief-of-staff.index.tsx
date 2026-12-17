import { createFileRoute } from "@tanstack/react-router";
import { ChiefOfStaffChatTab } from "@/components/chief-of-staff/chat-tab";
import { chiefOfStaffQueryOptions } from "@/lib/chief-of-staff/queries";
import { loadFirstScreen } from "@/lib/route-data";

/**
 * The Chief of Staff's address. Its page is its conversation's own, which this opens in place once it
 * is known (`ChiefOfStaffChatTab`); the conversation page adds what needs the person, Look now, its
 * settings and the links to All tasks and Made (`in-conversation.tsx`).
 */
export const Route = createFileRoute("/_authed/_app/chief-of-staff/")({
  loader: ({ context }) =>
    context.queryClient
      ? loadFirstScreen(context.queryClient, [chiefOfStaffQueryOptions()])
      : undefined,
  component: ChiefOfStaffChatTab,
});
