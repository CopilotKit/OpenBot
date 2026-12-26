import {
  createFileRoute,
  Outlet,
  useRouterState,
} from "@tanstack/react-router";
import { AdminSidebar } from "@/components/admin/admin-sidebar";
import { ConfigurationFrame } from "@/components/layout/configuration-frame";
import { ConnectionBanner } from "@/components/layout/connection-banner";
import { NativeShellPanel } from "@/components/layout/native-shell-frame";
import { DefaultPageBackProvider } from "@/components/layout/page-shell";
import { PlanBanner } from "@/components/layout/plan-banner";
import { nativeShell } from "@/lib/native-shell/shell";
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
  const pathname = useRouterState({
    select: (state) => state.location.pathname,
  });
  /*
   * Inside the phone app's native shell, no sidebar (`NativeShellPanel`). Admin's first page lists
   * every Admin page already, and every other page leads back to it.
   */
  if (nativeShell()) {
    return (
      <NativeShellPanel>
        <ConnectionBanner />
        <PlanBanner />
        <DefaultPageBackProvider
          value={
            pathname === "/admin" || pathname === "/admin/"
              ? null
              : { label: "Admin", linkProps: { to: "/admin" } }
          }
        >
          <BotListScopeProvider scope="organization">
            <Outlet />
          </BotListScopeProvider>
        </DefaultPageBackProvider>
      </NativeShellPanel>
    );
  }
  return (
    <ConfigurationFrame sidebar={<AdminSidebar />}>
      {/* Admin's screens list every Bot in the organization. */}
      <BotListScopeProvider scope="organization">
        <Outlet />
      </BotListScopeProvider>
    </ConfigurationFrame>
  );
}
