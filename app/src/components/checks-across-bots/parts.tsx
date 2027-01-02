import {
  daysWords,
  type IsoWeekday,
} from "@openbot/shared/chief-of-staff-schedule";
import { useMutation } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import type { ComponentType, ReactNode } from "react";
import { IconChevronRight } from "@/components/icons";
import { PageRows, PageSection } from "@/components/layout/page-shell";
import { Button } from "@/components/ui/button";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemMedia,
  ItemTitle,
} from "@/components/ui/item";
import {
  DEFAULT_SCHEDULE_MINUTES,
  setUpChiefOfStaffMutationOptions,
} from "@/lib/chief-of-staff/mutations";
import { failureSaid } from "@/lib/load-failure";
import { queryClient } from "@/query-client";

/** The main page's address, where every screen of the checks goes back to. */
export const CHECKS_PATH = "/settings/notifications/checks";

/** Back to Checks across Bots, from one of its own screens. */
export const BACK_TO_CHECKS = {
  label: "Checks across Bots",
  linkProps: { to: CHECKS_PATH },
} as const;

/** Back to Notifications, from Checks across Bots and Morning brief. */
export const BACK_TO_NOTIFICATIONS = {
  label: "Notifications",
  linkProps: { to: "/settings/notifications" },
} as const;

/** "Weekdays", "Every day", "Mon, Tue": the days a brief comes, as a row's line starts. */
export function briefDays(weekdays: readonly number[]): string {
  const said = daysWords(weekdays as IsoWeekday[]).replace(/^on /, "");
  return said.charAt(0).toUpperCase() + said.slice(1);
}

/** The line under the main page, as the design ends it. */
export const READ_AND_SUGGEST =
  "Checks can read and suggest. You decide whether to act.";

/**
 * A row that opens a screen of its own: its glyph, what it is, its current answer under it, and a
 * chevron. The whole row is the link. `slot` names it for tests and the screen guide.
 */
/** A row's icon in the middle of its title and description, not at the title's line. */
const MIDDLE_MEDIA =
  "group-has-data-[slot=item-description]/item:self-center group-has-data-[slot=item-description]/item:translate-y-0";

export function NavRow({
  icon: Icon,
  title,
  description,
  link,
  slot,
  paused = false,
}: {
  icon?: ComponentType<{ className?: string }>;
  title: string;
  description?: ReactNode;
  /** Where it opens: an address, and its parameters if it has any. */
  link: { to: string; params?: Record<string, string> };
  slot: string;
  /** What it opens is paused, as its line says: marked for what reads the row's state. */
  paused?: boolean;
}) {
  return (
    <Item
      data-checks-row={slot}
      data-paused={paused ? "" : undefined}
      render={<Link params={link.params as never} to={link.to as never} />}
      size="sm"
    >
      {/* The icon and the chevron sit level with the middle of the title and its line, as the
          design's check-settings rows do. */}
      {Icon ? (
        <ItemMedia className={MIDDLE_MEDIA}>
          <Icon className="size-4 text-muted-foreground" />
        </ItemMedia>
      ) : null}
      <ItemContent>
        <ItemTitle>{title}</ItemTitle>
        {description ? <ItemDescription>{description}</ItemDescription> : null}
      </ItemContent>
      <ItemActions className="self-center">
        <IconChevronRight className="size-4 shrink-0 text-muted-foreground" />
      </ItemActions>
    </Item>
  );
}

/** A sentence between groups of rows, in the page's muted words. */
export function Hint({ children }: { children: ReactNode }) {
  return (
    <p className="mt-8 max-w-prose text-muted-foreground text-sm">{children}</p>
  );
}

/**
 * NOT SET UP YET, SAID ONLY HERE. Where no coordinator is known (`useCoordinator`), the page offers
 * Set up, and nothing is made until it is pressed: the handoff keeps explicit setup inside Checks
 * across Bots alone, never on Home or Inbox. Set up reviews every Bot the person uses, on the default
 * schedule, and its first check runs at once.
 */
export function SetUpSection() {
  const setUp = useMutation(setUpChiefOfStaffMutationOptions(queryClient));
  return (
    <PageSection>
      <PageRows>
        <Item data-checks-row="set-up" size="sm">
          <ItemContent>
            <ItemTitle>Not set up yet</ItemTitle>
            <ItemDescription className="line-clamp-none">
              Set up checks across Bots to review what your Bots find on one
              schedule. The first check runs right away.
            </ItemDescription>
            {setUp.error ? (
              <p className="text-destructive text-sm" role="alert">
                {failureSaid(setUp.error)}
              </p>
            ) : null}
          </ItemContent>
          <ItemActions>
            <Button
              disabled={setUp.isPending}
              onClick={() =>
                setUp.mutate({
                  coverage: [],
                  intervalMinutes: DEFAULT_SCHEDULE_MINUTES,
                })
              }
              size="sm"
            >
              {setUp.isPending ? "Setting up…" : "Set up"}
            </Button>
          </ItemActions>
        </Item>
      </PageRows>
    </PageSection>
  );
}
