import { createFileRoute } from "@tanstack/react-router";
import { ChecksAcrossBotsSlot } from "@/components/checks-across-bots/notifications-rows";
import { ChiefOfStaffSection } from "@/components/chief-of-staff/settings-row";
import { PageShell } from "@/components/layout/page-shell";
import { BrowserNotifications } from "@/components/settings/browser-notifications";
import { NativeDevices, RecentDeliveries } from "@/components/settings/devices";
import { NotificationsOverview } from "@/components/settings/notifications-overview";
import {
  AppRequestRoutingSection,
  UpdateRoutingSection,
} from "@/components/settings/update-routing";
import { useRedesignDrawn } from "@/lib/redesign-drawn";

export const Route = createFileRoute("/_authed/settings/notifications")({
  component: NotificationsPage,
});

/**
 * Where your Bots' updates reach you, for all of your Bots at once: a row to proactivity and the
 * Chief of Staff (the first section; the switch itself lives on the Chief of Staff's settings), which
 * kinds go where, for an admin where they hear that someone asked for an app, this browser's push
 * notifications, and the phones that get them. Each Bot's own page says how much.
 */
function NotificationsPage() {
  /*
   * The new design: proactivity, the brief and the checks across Bots as rows that open their
   * settings, then each kind of update with where it goes, opening its channels; this browser's push,
   * the phones and the recent deliveries as today.
   */
  if (useRedesignDrawn())
    return (
      <PageShell phoneTitle="Notifications" title="Notifications">
        <NotificationsOverview />
        <UpdateRoutingSection />
        <BrowserNotifications />
        <NativeDevices />
        <RecentDeliveries />
      </PageShell>
    );
  return (
    <PageShell
      description="Choose where you receive updates when you’re away."
      learnMore="Set each Bot’s update frequency on its page."
      title="Notifications"
    >
      {/*
       * Redesign (A5, Checks across Bots): with the switch on, Proactivity, Morning brief and Checks
       * across Bots take this place; off, today's Chief of Staff row (ChecksAcrossBotsSlot).
       */}
      <ChecksAcrossBotsSlot today={<ChiefOfStaffSection />} />
      <UpdateRoutingSection />
      <AppRequestRoutingSection />
      <BrowserNotifications />
      <NativeDevices />
      <RecentDeliveries />
    </PageShell>
  );
}
