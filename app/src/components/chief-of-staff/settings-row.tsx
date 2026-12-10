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
import { loadFailure, unavailableSaid } from "@/lib/load-failure";
import { looksLine } from "./schedule";
import { WHAT_IT_IS } from "./setup";

/**
 * The Chief of Staff in Settings → Notifications, under the person's Proactivity switch, where they
 * already choose how their Bots reach them: a row saying whether it is set up, how many Bots it
 * covers and how often it looks, opening its page (or setting it up).
 */
export function ChiefOfStaffSection() {
  const state = useQuery(chiefOfStaffQueryOptions());
  const set = state.data?.chiefOfStaff;
  const covered = set?.covered ?? 0;
  return (
    <PageSection title="Chief of Staff">
      {/* Not known yet, so not drawn as unset; and OpenBot saying why it isn't answering is said
          once, by the page, for the whole page. */}
      {state.isPending ||
      (state.error && unavailableSaid(state.error)) ? null : (
        <PageRows>
          <Item
            data-chief-of-staff-row
            render={<Link to="/settings/chief-of-staff" />}
            size="sm"
          >
            <ItemMedia variant="icon">
              <IconUserShield />
            </ItemMedia>
            <ItemContent>
              <ItemTitle>
                {set ? set.name || "Chief of Staff" : "Set up a Chief of Staff"}
              </ItemTitle>
              <ItemDescription>
                {state.error
                  ? loadFailure(
                      state.error,
                      "Couldn't load your Chief of Staff. Try again in a moment.",
                    )
                  : set
                    ? [
                        `Covers ${covered === 1 ? "1 Bot" : `${covered} Bots`}.`,
                        // A server from before schedules doesn't say how often it looks.
                        set.intervalMinutes === undefined
                          ? null
                          : looksLine(set.intervalMinutes),
                      ]
                        .filter(Boolean)
                        .join(" ")
                    : WHAT_IT_IS}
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
