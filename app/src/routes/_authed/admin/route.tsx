import { createFileRoute, Outlet } from "@tanstack/react-router";
import { AdminSidebar } from "@/components/admin/admin-sidebar";
import { ConfigurationFrame } from "@/components/layout/configuration-frame";
import {
  LazySettingsFrame,
  preloadNewDesignFrames,
} from "@/components/settings-frame/lazy";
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
      ? Promise.all([
          loadFirstScreen(context.queryClient, [learningOfferedQueryOptions()]),
          // The new design's frame, fetched before the page where it is on (settings-frame/lazy.ts).
          preloadNewDesignFrames(context.queryClient),
        ]).then(() => undefined)
      : undefined,
  component: RouteComponent,
});

function RouteComponent() {
  // The new design draws Admin settings in Settings' frame, its pages under "Admin settings".
  if (useRedesign())
    return (
      <BotListScopeProvider scope="organization">
        <LazySettingsFrame />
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
