import { createFileRoute, Outlet } from "@tanstack/react-router";
import { AdminSidebar } from "@/components/admin/admin-sidebar";
import "@/components/admin/admin-danger.css";
import { ConfigurationFrame } from "@/components/layout/configuration-frame";
import { SettingsFrame } from "@/components/settings-frame/settings-frame";
import { BotListScopeProvider } from "@/lib/agents/list-scope";
import { adminGate } from "@/lib/auth/admin-gate";
import { useRedesign } from "@/lib/deployment/queries";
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
  // The new design draws Admin settings in Settings' frame, its pages under "Admin settings".
  if (useRedesign())
    return (
      <BotListScopeProvider scope="organization">
        {/* Draws nothing of its own: marks Admin's pages for their danger colour (admin-danger.css). */}
        <div data-admin-pages="">
          <SettingsFrame />
        </div>
      </BotListScopeProvider>
    );
  return (
    <ConfigurationFrame sidebar={<AdminSidebar />}>
      {/* Admin's screens list every Bot in the organization. */}
      <BotListScopeProvider scope="organization">
        <Outlet />
      </BotListScopeProvider>
    </ConfigurationFrame>
  );
}
