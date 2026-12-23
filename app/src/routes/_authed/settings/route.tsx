import { createFileRoute, Outlet } from "@tanstack/react-router";
import { ConfigurationFrame } from "@/components/layout/configuration-frame";
import { SettingsSidebar } from "@/components/settings/settings-sidebar";

export const Route = createFileRoute("/_authed/settings")({
  component: RouteComponent,
});

function RouteComponent() {
  return (
    <ConfigurationFrame sidebar={<SettingsSidebar />}>
      <Outlet />
    </ConfigurationFrame>
  );
}
