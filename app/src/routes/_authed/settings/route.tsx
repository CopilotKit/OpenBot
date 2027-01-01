import { createFileRoute, Outlet } from "@tanstack/react-router";
import { ConfigurationFrame } from "@/components/layout/configuration-frame";
import { SettingsSidebar } from "@/components/settings/settings-sidebar";
import {
  LazySettingsFrame,
  preloadNewDesignFrames,
} from "@/components/settings-frame/lazy";
import { useRedesign } from "@/lib/deployment/queries";

export const Route = createFileRoute("/_authed/settings")({
  // The new design's frame, fetched before the page where the new design is on (settings-frame/lazy.ts).
  loader: ({ context }) => preloadNewDesignFrames(context.queryClient),
  component: RouteComponent,
});

function RouteComponent() {
  // The new design draws Settings in the app's frame, with its own navigation beside the Bot rail.
  if (useRedesign()) return <LazySettingsFrame />;
  return (
    <ConfigurationFrame sidebar={<SettingsSidebar />}>
      <Outlet />
    </ConfigurationFrame>
  );
}
