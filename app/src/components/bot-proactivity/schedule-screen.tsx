import { useMutation, useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useId } from "react";
import { HowOftenSelect } from "@/components/chief-of-staff/schedule";
import { PageRows, PageSection } from "@/components/layout/page-shell";
import { Button } from "@/components/ui/button";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemTitle,
} from "@/components/ui/item";
import type { AgentProfile } from "@/lib/agents/queries";
import { setScheduleMutationOptions } from "@/lib/bot-proactivity/mutations";
import {
  botChecks,
  followsChiefOfStaff,
  ownInterval,
} from "@/lib/bot-proactivity/queries";
import { useCoordinatorWords } from "@/lib/inbox/design-words";
import { failureSaid } from "@/lib/load-failure";
import { proactiveSettingsQueryOptions } from "@/lib/proactive";
import { NotReadYet } from "@/lib/value-unknown";
import { queryClient } from "@/query-client";

/**
 * How often a Bot looks. A Bot that reports to the Chief of Staff looks on its schedule, which is
 * set in one place, the Chief of Staff's own; this says so and links there. A Bot on its own
 * schedule picks how often here, for every focus it has. This is the one place a Bot's own schedule
 * is set: a focus's own page says it and links here.
 */
export function ScheduleScreen({ agent }: { agent: AgentProfile }) {
  const id = useId();
  const settings = useQuery(proactiveSettingsQueryOptions());
  const change = useMutation(setScheduleMutationOptions(queryClient));
  const words = useCoordinatorWords();
  if (settings.isPending)
    return (
      <NotReadYet
        className="mt-6"
        loading="Loading how often it looks"
        read={settings}
        rows={2}
        said="Couldn't load how often it looks. Try again in a moment."
      />
    );
  if (settings.error)
    return (
      <p className="mt-6 text-destructive text-sm" role="alert">
        {failureSaid(settings.error)}
      </p>
    );
  const checks = botChecks(settings.data, agent.id);
  const minutes =
    change.isPending && change.variables
      ? change.variables.minutes
      : ownInterval(checks);
  return (
    <PageSection>
      <PageRows>
        {followsChiefOfStaff(checks) ? (
          <Item data-proactivity-setting="schedule" size="sm">
            <ItemContent>
              <ItemTitle>How often it looks</ItemTitle>
              <ItemDescription>{words.onSchedule}</ItemDescription>
            </ItemContent>
            <ItemActions>
              <Button
                render={(props) => (
                  <Link to="/settings/chief-of-staff" {...props} />
                )}
                size="sm"
                variant="outline"
              >
                Change
              </Button>
            </ItemActions>
          </Item>
        ) : (
          <Item data-proactivity-setting="schedule" size="sm">
            <ItemContent>
              <ItemTitle>
                <label htmlFor={id}>How often it looks</label>
              </ItemTitle>
              <ItemDescription>
                {checks.length === 0
                  ? "Turn it on first."
                  : "Every focus looks this often."}
              </ItemDescription>
            </ItemContent>
            <ItemActions>
              <HowOftenSelect
                disabled={change.isPending || checks.length === 0}
                id={id}
                onChange={(next) => change.mutate({ checks, minutes: next })}
                value={minutes}
              />
            </ItemActions>
          </Item>
        )}
      </PageRows>
      {change.error ? (
        <p className="mt-3 text-destructive text-sm" role="alert">
          {failureSaid(change.error)}
        </p>
      ) : null}
    </PageSection>
  );
}
