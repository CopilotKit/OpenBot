import { createFileRoute } from "@tanstack/react-router";
import { ChiefOfStaffSection } from "@/components/chief-of-staff/settings-row";
import { PageShell } from "@/components/layout/page-shell";
import { BrowserNotifications } from "@/components/settings/browser-notifications";
import { CheckInsSection } from "@/components/settings/check-ins";
import { NativeDevices, RecentDeliveries } from "@/components/settings/devices";
import {
  AppRequestRoutingSection,
  UpdateRoutingSection,
} from "@/components/settings/update-routing";

export const Route = createFileRoute("/_authed/settings/notifications")({
  component: NotificationsPage,
});

/**
 * Where your Bots' updates reach you, for all of your Bots at once: whether they check in for you
 * at all (the first section), which kinds go where, for an admin where they hear that someone asked
 * for an app, this browser's push notifications, and the
 * phones that get them. Each Bot's own page says how much.
 */
function NotificationsPage() {
  return (
    <PageShell
      description="Choose where you receive updates when you’re away."
      learnMore="Set each Bot’s update frequency on its page."
      title="Notifications"
    >
      <CheckInsSection />
      <ChiefOfStaffSection />
      <UpdateRoutingSection />
      <AppRequestRoutingSection />
      <BrowserNotifications />
      <NativeDevices />
      <RecentDeliveries />
    </PageShell>
  );
}
