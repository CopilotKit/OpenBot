import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { MorningBriefRow } from "@/components/chief-of-staff/morning-brief-row";
import { IconChevronRight, IconClock } from "@/components/icons";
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
import {
  morningBriefQueryOptions,
  morningBriefSettingsQueryOptions,
} from "@/lib/tasks-list/queries";
import { BACK_TO_NOTIFICATIONS, CHECKS_PATH, Hint, NavRow } from "./parts";

/**
 * MORNING BRIEF (Settings → Notifications), the scheduled brief's own page: on or off and its time,
 * its days, the time zone it is read in (with the offer to move it to this device's), when the next
 * one starts and when the last came, which opens the conversation it was posted in, where every past
 * brief is. Each change saves at once. Background checks have a schedule of their own, a row away.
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
              <LastBriefRow
                at={last}
                briefId={brief.data?.lastBriefId ?? null}
              />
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

/**
 * When the last brief came, opening the conversation it was posted in, where it and every brief
 * before it are read again (today's design opens them in the Chief of Staff's Chat). The brief is
 * read by its id for the conversation (`getMorningBrief`), which makes nothing; one this OpenBot no
 * longer has, or that can't be read, says when and opens nothing.
 */
function LastBriefRow({ at, briefId }: { at: string; briefId: string | null }) {
  const brief = useQuery({
    ...morningBriefQueryOptions(briefId ?? ""),
    enabled: briefId !== null,
    // Read for where it was posted, which doesn't change: no need to keep it fresh here.
    refetchInterval: false,
  });
  const conversationId = brief.data?.conversationId;
  return (
    <Item
      data-checks-row="last-brief"
      render={
        conversationId ? (
          <Link
            params={{ channelId: conversationId }}
            to="/channel/$channelId"
          />
        ) : undefined
      }
      size="sm"
    >
      <ItemContent>
        <ItemTitle>Last brief</ItemTitle>
      </ItemContent>
      <ItemActions>
        <span className="text-muted-foreground text-sm">
          {relativeTime(at)}
        </span>
        {conversationId ? (
          <IconChevronRight className="size-4 shrink-0 text-muted-foreground" />
        ) : null}
      </ItemActions>
    </Item>
  );
}
