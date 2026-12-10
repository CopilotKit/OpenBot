import { createFileRoute } from "@tanstack/react-router";
import { ChiefOfStaffChatTab } from "@/components/chief-of-staff/chat-tab";
import { chiefOfStaffQueryOptions } from "@/lib/chief-of-staff/queries";
import { loadFirstScreen } from "@/lib/route-data";

/**
 * The Chief of Staff's page, on its first tab, Chat: its conversation. One click from anywhere, as
 * the main menu's first entry. Tasks and Made are the tabs beside it, each an address of its own.
 */
export const Route = createFileRoute("/_authed/_app/chief-of-staff/")({
  loader: ({ context }) =>
    context.queryClient
      ? loadFirstScreen(context.queryClient, [chiefOfStaffQueryOptions()])
      : undefined,
  component: ChiefOfStaffChatTab,
});
