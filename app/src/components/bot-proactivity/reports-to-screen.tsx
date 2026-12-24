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
import { failureSaid } from "@/lib/load-failure";
import { queryClient } from "@/query-client";

type Choice = "reports" | "direct";

const CHOICES: { value: Choice; title: string; means: string }[] = [
  {
    value: "reports",
    title: "Your Chief of Staff",
    means:
      "It tells your Chief of Staff, which brings you what needs you with everything else. It looks on your Chief of Staff's schedule.",
  },
  {
    value: "direct",
    title: "Reaches you directly",
    means:
      "It tells you itself, on its own schedule, and your Chief of Staff doesn't hear from it.",
  },
];

/**
 * Who a Bot reports to: the person's Chief of Staff, or the person directly. One choice that saves
 * when picked, as the Chief of Staff's own list of Bots saves (`updateChiefOfStaffCoverage`): this
 * is the same setting, for one Bot, reached from that Bot.
 */
export function ReportsToScreen({ agent }: { agent: AgentProfile }) {
  const state = useQuery(chiefOfStaffQueryOptions());
  const chiefOfStaff = state.data?.chiefOfStaff;
  const coverage = useQuery({
    ...chiefOfStaffCoverageQueryOptions(),
    enabled: Boolean(chiefOfStaff),
  });
  const change = useMutation(
    updateChiefOfStaffCoverageMutationOptions(queryClient),
  );
  if (state.isPending) return null;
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
              render={(props) => (
                <Link to="/settings/chief-of-staff" {...props} />
              )}
              size="sm"
              variant="outline"
            >
              Set up a Chief of Staff
            </Button>
          }
          icon={IconUsersGroup}
          title="It reaches you directly"
        >
          You have no Chief of Staff yet. Set one up to have your Bots report to
          it.
        </PageEmpty>
      </PageSection>
    );
  if (coverage.isPending) return null;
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
        {CHOICES.map((choice) => (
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
