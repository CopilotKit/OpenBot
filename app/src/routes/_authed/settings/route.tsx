import { createFileRoute, Outlet } from "@tanstack/react-router";
import { AppFrameSkeleton } from "@/components/layout/app-frame-skeleton";
import { ConfigurationFrame } from "@/components/layout/configuration-frame";
import { SettingsSidebar } from "@/components/settings/settings-sidebar";
import {
  LazySettingsFrame,
  preloadNewDesignFrames,
} from "@/components/settings-frame/lazy";
import { useFrameDesign } from "@/lib/deployment/queries";

export const Route = createFileRoute("/_authed/settings")({
  // The new design's frame, fetched before the page where the new design is on (settings-frame/lazy.ts).
  loader: ({ context }) => preloadNewDesignFrames(context.queryClient),
  component: RouteComponent,
});

function RouteComponent() {
  /*
   * Neither design's frame until the design is known (`useFrameDesign`), as Admin's: not known is
   * never today's Settings, and a failed read is the error page saying OpenBot isn't answering.
   */
  const design = useFrameDesign();
  if (design === undefined) return <AppFrameSkeleton />;
  // The new design draws Settings in the app's frame, with its own navigation beside the Bot rail.
  if (design) return <LazySettingsFrame />;
  return (
    <ConfigurationFrame sidebar={<SettingsSidebar />}>
      <Outlet />
    </ConfigurationFrame>
  );
}
