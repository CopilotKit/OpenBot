import {
  daysWords,
  type IsoWeekday,
} from "@openbot/shared/chief-of-staff-schedule";
import { formatTime } from "@openbot/shared/time-text";
import { useQuery } from "@tanstack/react-query";
import { PageRows, PageSection } from "@/components/layout/page-shell";
import { SettingsLinkRow } from "@/components/settings/settings-link-row";
import { Separator } from "@/components/ui/separator";
import { useProactivityOn } from "@/lib/settings/proactivity-on";
import { morningBriefSettingsQueryOptions } from "@/lib/tasks-list/queries";

/** "Weekdays · 8:00 AM", as the new design's Notifications says when the brief comes. */
export function briefSummary(brief: {
  enabled: boolean;
  time: string;
  weekdays: readonly number[];
}): string {
  if (!brief.enabled) return "Off";
  const days = daysWords(brief.weekdays as IsoWeekday[]).replace(/^on /, "");
  const [hours = 0, minutes = 0] = brief.time.split(":").map(Number);
  const clock = formatTime(new Date(2000, 0, 1, hours, minutes), {
    hour: "numeric",
    minute: "2-digit",
  });
  return `${days.charAt(0).toUpperCase()}${days.slice(1)} · ${clock}`;
}

/**
 * NOTIFICATIONS' FIRST ROWS, in the new design: proactivity, the morning brief and the checks across
 * Bots, each saying where it stands and opening the Chief of Staff's settings, where their controls
 * live. Only summaries here: each proactivity setting has one screen
 * (`proactivity-settings-one-screen.test.ts`), so the rows carry `data-opens-setting`, not a switch.
 */
export function NotificationsOverview() {
  const on = useProactivityOn();
  const brief = useQuery(morningBriefSettingsQueryOptions()).data;
  return (
    <PageSection>
      <PageRows>
        <SettingsLinkRow
          description={
            on === "admin"
              ? "Turned off by your admin."
              : "Let your Bots look for work that needs you."
          }
          link={{ to: "/chief-of-staff/settings" }}
          opensSetting="proactivity"
          title="Proactivity"
          value={
            on === undefined || on === "admin" ? undefined : on ? "On" : "Off"
          }
        />
        <Separator />
        <SettingsLinkRow
          description={brief ? briefSummary(brief) : undefined}
          link={{ to: "/chief-of-staff/settings" }}
          opensSetting="morning-brief"
          title="Morning brief"
        />
        <Separator />
        {/*
         * Where the checks across Bots will be set. Their page is the Chief of Staff's settings until
         * Notifications takes them in.
         */}
        <SettingsLinkRow
          description="Schedule, connections and recent checks."
          link={{ to: "/chief-of-staff/settings" }}
          opensSetting="chief-of-staff-schedule"
          title="Checks across Bots"
        />
      </PageRows>
    </PageSection>
  );
}
