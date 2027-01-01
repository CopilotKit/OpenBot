import { useQuery } from "@tanstack/react-query";
import { MorningBriefRow } from "@/components/chief-of-staff/morning-brief-row";
import { IconClock } from "@/components/icons";
import {
  PageRows,
  PageSection,
  PageShell,
  WHOLE_ROWS,
} from "@/components/layout/page-shell";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemTitle,
} from "@/components/ui/item";
import { Separator } from "@/components/ui/separator";
import { relativeTime } from "@/lib/relative-time";
import { useProactivityOn } from "@/lib/settings/proactivity-on";
import { morningBriefSettingsQueryOptions } from "@/lib/tasks-list/queries";
import { BACK_TO_NOTIFICATIONS, CHECKS_PATH, Hint, NavRow } from "./parts";

/**
 * MORNING BRIEF (Settings → Notifications), the scheduled brief's own page: on or off and its time,
 * its days, the time zone it is read in (with the offer to move it to this device's), when the next
 * one starts and when the last came. Each change saves at once. Background checks have a schedule of
 * their own, a row away.
 *
 * Its settings make nothing on the server, whether or not checks across Bots are set up.
 */
export function MorningBriefPage() {
  const on = useProactivityOn();
  const brief = useQuery(morningBriefSettingsQueryOptions());
  const last = brief.data?.lastAt;
  return (
    <PageShell
      backButton={BACK_TO_NOTIFICATIONS}
      className={WHOLE_ROWS}
      description="A weekday summary of your Inbox, in your local time."
      title="Morning brief"
    >
      <PageSection>
        <PageRows>
          {/* Its row, time and switch, and the time zone notice under it. */}
          <div
            className="contents"
            data-checks-row="morning-brief"
            data-proactivity-setting="morning-brief"
          >
            <MorningBriefRow
              disabled={on === "admin"}
              offSaid="Off. You don't get a summary in the morning."
            />
          </div>
          {last ? (
            <>
              <Separator />
              <Item data-checks-row="last-brief" size="sm">
                <ItemContent>
                  <ItemTitle>Last brief</ItemTitle>
                </ItemContent>
                <ItemActions>
                  <span className="text-muted-foreground text-sm">
                    {relativeTime(last)}
                  </span>
                </ItemActions>
              </Item>
            </>
          ) : null}
        </PageRows>
      </PageSection>
      <PageSection>
        <PageRows>
          <NavRow
            description="Choose when to look and what to include."
            icon={IconClock}
            link={{ to: CHECKS_PATH }}
            slot="checks"
            title="Checks across Bots"
          />
        </PageRows>
      </PageSection>
      <Hint>Brief delivery and background checks have separate schedules.</Hint>
    </PageShell>
  );
}
