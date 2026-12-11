import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { IconChevronRight, IconUserShield } from "@/components/icons";
import { PageRows, PageSection } from "@/components/layout/page-shell";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemMedia,
  ItemTitle,
} from "@/components/ui/item";
import { chiefOfStaffQueryOptions } from "@/lib/chief-of-staff/queries";
import { unavailableSaid } from "@/lib/load-failure";
import { useProactivityOn } from "@/lib/settings/proactivity-on";

/**
 * Proactivity in Settings → Notifications, where people used to find it: one row saying whether it
 * is on for all their Bots, opening the Chief of Staff's settings, where its switch and every other
 * proactivity choice now live. Notifications keeps where updates reach the person; what the Bots
 * look for is chosen in one place.
 */
export function ChiefOfStaffSection() {
  const state = useQuery(chiefOfStaffQueryOptions());
  const on = useProactivityOn();
  return (
    <PageSection title="Proactivity">
      {/* OpenBot saying why it isn't answering is said once, by the page, for the whole page. */}
      {state.error && unavailableSaid(state.error) ? null : (
        <PageRows>
          <Item
            data-chief-of-staff-row
            render={<Link to="/chief-of-staff/settings" />}
            size="sm"
          >
            <ItemMedia variant="icon">
              <IconUserShield />
            </ItemMedia>
            <ItemContent>
              <ItemTitle>Proactivity and your Chief of Staff</ItemTitle>
              <ItemDescription>
                {on === undefined
                  ? "The switch for all your Bots, and how your Chief of Staff looks."
                  : on === "admin"
                    ? "Turned off by your admin."
                    : on
                      ? "On for all your Bots."
                      : "Off. None of your Bots look for what needs you."}
              </ItemDescription>
            </ItemContent>
            <ItemActions>
              <IconChevronRight className="size-4 text-muted-foreground" />
            </ItemActions>
          </Item>
        </PageRows>
      )}
    </PageSection>
  );
}
