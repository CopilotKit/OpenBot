import { createFileRoute, Outlet } from "@tanstack/react-router";
import { AdminSidebar } from "@/components/admin/admin-sidebar";
import { AppFrameSkeleton } from "@/components/layout/app-frame-skeleton";
import { ConfigurationFrame } from "@/components/layout/configuration-frame";
import {
  LazySettingsFrame,
  preloadNewDesignFrames,
} from "@/components/settings-frame/lazy";
import { BotListScopeProvider } from "@/lib/agents/list-scope";
import { adminGate } from "@/lib/auth/admin-gate";
import { useFrameDesign } from "@/lib/deployment/queries";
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
  /*
   * Neither design's frame until the design is known (`useFrameDesign`): not known is never today's
   * Admin. FOUND ON STAGING BUILD 311, 1 JAN 2027: the deployment read answered 503, and Admin was
   * drawn in today's frame and stayed so. A failed read is the error page saying OpenBot isn't
   * answering, and asking again.
   */
  const design = useFrameDesign();
  if (design === undefined) return <AppFrameSkeleton />;
  // The new design draws Admin settings in Settings' frame, its pages under "Admin settings".
  if (design)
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
