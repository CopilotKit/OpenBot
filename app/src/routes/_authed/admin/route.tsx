import { createFileRoute, Outlet } from "@tanstack/react-router";
import { AdminSidebar } from "@/components/admin/admin-sidebar";
import { ConfigurationFrame } from "@/components/layout/configuration-frame";
import { BotListScopeProvider } from "@/lib/agents/list-scope";
import { adminGate } from "@/lib/auth/admin-gate";
import { learningOfferedQueryOptions } from "@/lib/learning/queries";
import { loadFirstScreen } from "@/lib/route-data";

export const Route = createFileRoute("/_authed/admin")({
  // Admin is for an admin of the organization the person works in (lib/auth/admin-gate.ts).
  beforeLoad: ({ context }) => adminGate(context.queryClient),
  /*
   * Whether the organization has Learning, warmed with the first page: the sidebar and the overview
   * leave Automatic learning out where it hasn't, and it would otherwise come and go.
   */
  loader: ({ context }) =>
    context.queryClient
      ? loadFirstScreen(context.queryClient, [learningOfferedQueryOptions()])
      : undefined,
  component: RouteComponent,
});

function RouteComponent() {
  return (
    <ConfigurationFrame sidebar={<AdminSidebar />}>
      {/* Admin's screens list every Bot in the organization. */}
      <BotListScopeProvider scope="organization">
        <Outlet />
      </BotListScopeProvider>
    </ConfigurationFrame>
  );
}
