import { useMutation, useQuery } from "@tanstack/react-query";
import type { ReactNode } from "react";
import {
  clockOf,
  useBriefPause,
} from "@/components/chief-of-staff/morning-brief-row";
import { PageRows, PageSection } from "@/components/layout/page-shell";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemTitle,
} from "@/components/ui/item";
import { Separator } from "@/components/ui/separator";
import { Switch } from "@/components/ui/switch";
import { PAUSED_LABEL } from "@/lib/bot-proactivity/looking";
import { redesignQueryOptions } from "@/lib/deployment/queries";
import { failureSaid, unavailableSaid } from "@/lib/load-failure";
import { proactiveAllowedQueryOptions } from "@/lib/proactive";
import {
  saveUserPreferencesMutationOptions,
  useUserPreferences,
} from "@/lib/settings/message-list";
import { morningBriefSettingsQueryOptions } from "@/lib/tasks-list/queries";
import { queryClient } from "@/query-client";
import { briefDays, CHECKS_PATH, NavRow } from "./parts";

/**
 * NOTIFICATIONS' FIRST GROUP, BEHIND THE REDESIGN SWITCH. With the new design on: Proactivity (the
 * switch for all the person's Bots), Morning brief and Checks across Bots, each opening its own page.
 * Off, or while it isn't known yet, `today`: today's row to the Chief of Staff's settings. Nothing is
 * drawn while the answer is on its way, because today's row reads the Chief of Staff, and that read
 * sets one up on the server.
 */
export function ChecksAcrossBotsSlot({ today }: { today: ReactNode }) {
  const redesign = useQuery(redesignQueryOptions());
  if (redesign.data === true) return <NotificationsChecksRows />;
  if (redesign.isPending && redesign.fetchStatus !== "idle") return null;
  return today;
}

/** Proactivity, Morning brief and Checks across Bots, as the redesign's Notifications opens. */
export function NotificationsChecksRows() {
  const brief = useQuery(morningBriefSettingsQueryOptions());
  // On, but its Chief of Staff paused itself: no brief comes, so no days and time either.
  const paused = useBriefPause() !== null && brief.data?.enabled === true;
  return (
    <PageSection>
      <PageRows>
        <ProactivityRow />
        <Separator />
        <NavRow
          description={
            brief.data
              ? paused
                ? PAUSED_LABEL
                : brief.data.enabled
                  ? `${briefDays(brief.data.weekdays)} · ${clockOf(brief.data.time)}`
                  : "Off"
              : undefined
          }
          link={{ to: "/settings/notifications/brief" }}
          paused={paused}
          slot="morning-brief"
          title="Morning brief"
        />
        <Separator />
        <NavRow
          description="Schedule, connectors and recent checks."
          link={{ to: CHECKS_PATH }}
          slot="checks"
          title="Checks across Bots"
        />
      </PageRows>
    </PageSection>
  );
}

/**
 * Proactivity for all the person's Bots: one switch, saved as it changes. Off stops every Bot's
 * background checks before any model call; each Bot's own checks are kept for when it is back on. An
 * admin's off can't be changed here, and says so.
 */
function ProactivityRow() {
  const preferences = useUserPreferences();
  const allowed = useQuery(proactiveAllowedQueryOptions());
  const save = useMutation(
    saveUserPreferencesMutationOptions(queryClient, preferences.userId),
  );
  const chosen =
    (save.isPending ? save.variables?.proactive : undefined) ??
    preferences.data?.proactive;
  const byAdmin = allowed.data === false;
  const on = chosen === "on" && !byAdmin;
  /*
   * As today's switch: while the person's own choice couldn't be read, the row says so and its switch
   * can't be pressed, rather than showing Off and saving On over a choice nobody saw.
   */
  const unread = preferences.error !== null && !preferences.data;
  return (
    <Item data-checks-row="proactivity" size="sm">
      <ItemContent>
        <ItemTitle>Proactivity</ItemTitle>
        <ItemDescription>
          {byAdmin
            ? "Turned off by your admin."
            : "Let your Bots look for work that needs you."}
        </ItemDescription>
        {unread && !unavailableSaid(preferences.error) ? (
          <p className="text-destructive text-sm" role="alert">
            Couldn't load your proactivity settings. Try again in a moment.
          </p>
        ) : null}
        {save.error ? (
          <p className="text-destructive text-sm" role="alert">
            {failureSaid(save.error)}
          </p>
        ) : null}
      </ItemContent>
      <ItemActions>
        <Switch
          aria-label="Proactivity for all your Bots"
          checked={on}
          data-proactivity-setting="proactivity"
          disabled={
            byAdmin || save.isPending || preferences.isPending || unread
          }
          onCheckedChange={(next) =>
            save.mutate({ proactive: next ? "on" : "off" })
          }
        />
      </ItemActions>
    </Item>
  );
}
