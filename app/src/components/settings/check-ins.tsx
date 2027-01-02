import {
  CHIEF_OF_STAFF_DEFAULT,
  scheduleWords,
} from "@openbot/shared/chief-of-staff-schedule";
import { useMutation, useQuery } from "@tanstack/react-query";
import { PageRows, PageSection } from "@/components/layout/page-shell";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemTitle,
} from "@/components/ui/item";
import { Switch } from "@/components/ui/switch";
import { chiefOfStaffQueryOptions } from "@/lib/chief-of-staff/queries";
import { useReadOnly } from "@/lib/licence/read-only";
import { failureSaid } from "@/lib/load-failure";
import { proactiveAllowedQueryOptions } from "@/lib/proactive";
import {
  saveUserPreferencesMutationOptions,
  useUserPreferences,
} from "@/lib/settings/message-list";
import { NotReadYet, ValueUnknownLine } from "@/lib/value-unknown";
import { queryClient } from "@/query-client";

/**
 * The person's own switch for every one of their Bots' check-ins at once, on the Chief of Staff's
 * settings. It moved there from Settings → Notifications, which keeps a row linking to it, in
 * Proactivity 2: every proactivity choice in one place. Off stops every Bot's background checks for
 * them before any model call; each Bot's own check-in is kept, so turning this back on restores them
 * as they were.
 *
 * When an admin turned check-ins off for this person, the switch is off and cannot be changed, and
 * says who turned it off. Their own choice is kept underneath for when the admin turns it back on.
 *
 * Drawn as a row of its own under a "Check-ins" heading, like the page's other sections.
 */
export function CheckInsSection() {
  const preferences = useUserPreferences();
  const allowed = useQuery(proactiveAllowedQueryOptions());
  /*
   * How often it looks is the person's own Chief of Staff schedule, or the one default until there is
   * one, never a cadence written here: this row said "at most once an hour" while Schedule said every
   * 4 hours (found on the test box, Proactivity 2).
   */
  const chief = useQuery(chiefOfStaffQueryOptions());
  const readOnly = useReadOnly();
  const interval =
    chief.data?.chiefOfStaff?.intervalMinutes ??
    CHIEF_OF_STAFF_DEFAULT.intervalMinutes;
  const save = useMutation(
    saveUserPreferencesMutationOptions(queryClient, preferences.userId),
  );
  // The switch follows the press while the save is out, and the stored answer after.
  const chosen =
    (save.isPending ? save.variables?.proactive : undefined) ??
    preferences.data?.proactive;
  const byAdmin = allowed.data === false;
  const on = chosen === "on" && !byAdmin;
  const failed = save.error ? (
    <p className="mt-4 text-destructive text-sm" role="alert">
      {failureSaid(save.error)}
    </p>
  ) : null;
  return (
    <PageSection title="Proactivity">
      {/* Not known (failed, offline or being asked again): the row says why, never nothing. */}
      {!preferences.data ? (
        <ValueUnknownLine
          className="mt-4"
          read={preferences}
          said="Couldn't load your proactivity settings. Try again in a moment."
        />
      ) : (
        <PageRows>
          <Item size="sm">
            <ItemContent>
              <ItemTitle>Proactivity from all your Bots</ItemTitle>
              {/* How often it looks is the Chief of Staff's: never the default before that answers. */}
              {on && !byAdmin && !readOnly && chief.data === undefined ? (
                <NotReadYet
                  loading="Loading how often your Chief of Staff looks"
                  read={chief}
                  said="Couldn't load how often your Chief of Staff looks. Try again in a moment."
                  shape="line"
                />
              ) : (
                <ItemDescription>
                  {byAdmin
                    ? "Turned off by your admin."
                    : on && readOnly
                      ? "On, but none of your Bots look while OpenBot is read-only."
                      : on
                        ? `On. Your Chief of Staff looks ${scheduleWords(interval)} and tells you when something needs you.`
                        : "Off. None of your Bots look for what needs you."}
                </ItemDescription>
              )}
            </ItemContent>
            <ItemActions>
              <Switch
                aria-label="Proactivity for all your Bots"
                checked={on}
                data-proactivity-setting="proactivity"
                disabled={byAdmin || save.isPending}
                onCheckedChange={(next) =>
                  save.mutate({ proactive: next ? "on" : "off" })
                }
              />
            </ItemActions>
          </Item>
        </PageRows>
      )}
      {failed}
    </PageSection>
  );
}
