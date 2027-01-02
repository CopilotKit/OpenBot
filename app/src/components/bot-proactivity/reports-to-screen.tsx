import { useMutation, useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { IconUsersGroup } from "@/components/icons";
import { PageEmpty, PageSection } from "@/components/layout/page-shell";
import { Button } from "@/components/ui/button";
import {
  Field,
  FieldContent,
  FieldDescription,
  FieldLabel,
  FieldTitle,
} from "@/components/ui/field";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import type { AgentProfile } from "@/lib/agents/queries";
import { updateChiefOfStaffCoverageMutationOptions } from "@/lib/chief-of-staff/mutations";
import {
  chiefOfStaffCoverageQueryOptions,
  chiefOfStaffQueryOptions,
} from "@/lib/chief-of-staff/queries";
import { useRedesign } from "@/lib/deployment/queries";
import {
  type CoordinatorWords,
  useCoordinatorWords,
} from "@/lib/inbox/design-words";
import { failureSaid } from "@/lib/load-failure";
import { NotReadYet } from "@/lib/value-unknown";
import { queryClient } from "@/query-client";

type Choice = "reports" | "direct";

const REPORTS_UNREAD =
  "Couldn't load who this Bot reports to. Try again in a moment.";

/** The two choices, in the words of the design that is on. */
function choicesOf(
  words: CoordinatorWords,
): { value: Choice; title: string; means: string }[] {
  return [
    { value: "reports", title: words.reportsTitle, means: words.reportsMeans },
    {
      value: "direct",
      title: "Reaches you directly",
      means: words.directMeans,
    },
  ];
}

/**
 * Who a Bot reports to: the person's Chief of Staff, or the person directly. One choice that saves
 * when picked, as the Chief of Staff's own list of Bots saves (`updateChiefOfStaffCoverage`): this
 * is the same setting, for one Bot, reached from that Bot.
 */
export function ReportsToScreen({ agent }: { agent: AgentProfile }) {
  const words = useCoordinatorWords();
  const redesign = useRedesign();
  const state = useQuery(chiefOfStaffQueryOptions());
  const chiefOfStaff = state.data?.chiefOfStaff;
  const coverage = useQuery({
    ...chiefOfStaffCoverageQueryOptions(),
    enabled: Boolean(chiefOfStaff),
  });
  const change = useMutation(
    updateChiefOfStaffCoverageMutationOptions(queryClient),
  );
  if (state.isPending)
    return (
      <NotReadYet
        className="mt-6"
        loading="Loading who this Bot reports to"
        read={state}
        rows={2}
        said={REPORTS_UNREAD}
      />
    );
  if (state.error)
    return (
      <p className="mt-6 text-destructive text-sm" role="alert">
        {failureSaid(state.error)}
      </p>
    );
  if (!chiefOfStaff)
    return (
      <PageSection>
        <PageEmpty
          action={
            <Button
              render={(props) =>
                redesign ? (
                  <Link to="/settings/notifications/checks" {...props} />
                ) : (
                  <Link to="/settings/chief-of-staff" {...props} />
                )
              }
              size="sm"
              variant="outline"
            >
              {words.setUp}
            </Button>
          }
          icon={IconUsersGroup}
          title="It reaches you directly"
        >
          {words.noneBody}
        </PageEmpty>
      </PageSection>
    );
  if (coverage.isPending)
    return (
      <NotReadYet
        className="mt-6"
        loading="Loading who this Bot reports to"
        read={coverage}
        rows={2}
        said={REPORTS_UNREAD}
      />
    );
  if (coverage.error)
    return (
      <p className="mt-6 text-destructive text-sm" role="alert">
        {failureSaid(coverage.error)}
      </p>
    );
  const covered = coverage.data.find((bot) => bot.botId === agent.id);
  const saved: Choice =
    covered === undefined || (covered.enabled && covered.route === "reports")
      ? "reports"
      : "direct";
  const shown: Choice =
    change.isPending && change.variables.route
      ? change.variables.route === "direct"
        ? "direct"
        : "reports"
      : saved;
  return (
    <PageSection>
      <RadioGroup
        aria-label="Reports to"
        className="mt-2 grid gap-2"
        data-proactivity-setting="reports-to"
        disabled={change.isPending}
        onValueChange={(next) => {
          if (next !== "reports" && next !== "direct") return;
          if (next === saved) return;
          change.mutate({ botId: agent.id, enabled: true, route: next });
        }}
        value={shown}
      >
        {choicesOf(words).map((choice) => (
          <FieldLabel htmlFor={`reports-to-${choice.value}`} key={choice.value}>
            <Field orientation="horizontal">
              <RadioGroupItem
                id={`reports-to-${choice.value}`}
                value={choice.value}
              />
              <FieldContent>
                <FieldTitle>{choice.title}</FieldTitle>
                <FieldDescription>{choice.means}</FieldDescription>
              </FieldContent>
            </Field>
          </FieldLabel>
        ))}
      </RadioGroup>
      {change.error ? (
        <p className="mt-3 text-destructive text-sm" role="alert">
          {failureSaid(change.error)}
        </p>
      ) : null}
    </PageSection>
  );
}
