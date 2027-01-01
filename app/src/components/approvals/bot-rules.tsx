import { useMutation, useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { Fragment } from "react";
import { IconChecklist } from "@/components/icons";
import {
  PageEmpty,
  PageRows,
  PageSection,
} from "@/components/layout/page-shell";
import { Separator } from "@/components/ui/separator";
import {
  approvalSettingsOptions,
  createApprovalRuleMutationOptions,
  revokeApprovalRuleMutationOptions,
  ruleCoversBot,
  updateApprovalRuleMutationOptions,
} from "@/lib/approvals";
import { failureSaid } from "@/lib/load-failure";
import { queryClient } from "@/query-client";
import { RuleForm, RuleRow, useRuleWrites } from "./rules";
import { BotSkipApprovals } from "./skip-approvals";

/**
 * The person's approval rules for one Bot, and the team rules that reach it, locked, as one card of
 * rows ending in the row that adds one. Rules for every Bot are in Settings → Approvals. A rule's
 * `botId` is the Bot's id, or a pattern covering it.
 */
export function BotApprovalRules({
  agentId,
  mayChangeBot,
}: {
  agentId: string;
  /** Whether the person may change this Bot (`canEditBot`). */
  mayChangeBot: boolean;
}) {
  const inbox = useQuery(approvalSettingsOptions());
  const addRule = useMutation(createApprovalRuleMutationOptions(queryClient));
  const changeRule = useMutation(
    updateApprovalRuleMutationOptions(queryClient),
  );
  const revoke = useMutation(revokeApprovalRuleMutationOptions(queryClient));
  const rowWrites = useRuleWrites();
  const error = inbox.error ?? changeRule.error ?? revoke.error;
  if (inbox.isPending && !error) return null;
  const rulesOff = inbox.data?.team?.customRulesEnabled === false;
  // Rules naming this Bot, including a pattern that covers it; rules for every Bot are in Settings.
  const mine = (inbox.data?.rules ?? []).filter(
    (rule) => rule.botId !== "*" && ruleCoversBot(rule.botId, agentId),
  );
  const team = (inbox.data?.teamRules ?? []).filter(
    (rule) => rule.botId === "*" || rule.botId === agentId,
  );
  const canAdd = Boolean(inbox.data?.preferences) && !rulesOff;
  const saved = team.length + mine.length;

  return (
    <>
      <BotSkipApprovals botId={agentId} />
      <PageSection
        description={
          <>
            The strictest matching rule wins. An "ask" rule beats an "allow"
            rule. Rules for every Bot are in{" "}
            <Link
              className="underline underline-offset-4"
              to="/settings/approvals"
            >
              Settings → Approvals
            </Link>
            .
            {rulesOff
              ? " An admin has turned off personal rules. Yours are kept but don't apply."
              : ""}
          </>
        }
        title="Rules"
      >
        {error ? (
          <p className="mt-4 text-destructive text-sm" role="alert">
            {failureSaid(error)}
          </p>
        ) : null}
        {saved === 0 && inbox.data !== undefined ? (
          <PageEmpty icon={IconChecklist} title="No rules for this Bot">
            {canAdd
              ? "A rule chooses what this Bot does before it uses a tool or connector."
              : null}
          </PageEmpty>
        ) : null}
        {saved > 0 || canAdd ? (
          <PageRows>
            {team.map((rule, index) => (
              <Fragment key={rule.id}>
                {index > 0 ? <Separator /> : null}
                <RuleRow
                  disabled
                  locked
                  onChange={() => {}}
                  onRevoke={() => {}}
                  rule={rule}
                  team
                />
              </Fragment>
            ))}
            {mine.map((rule, index) => (
              <Fragment key={rule.id}>
                {team.length + index > 0 ? <Separator /> : null}
                <RuleRow
                  {...rowWrites(rule.id)}
                  locked={rulesOff}
                  mayChangeBot={mayChangeBot}
                  onChange={(behaviour) =>
                    changeRule.mutate({ id: rule.id, behaviour })
                  }
                  onRevoke={() => revoke.mutate(rule.id)}
                  rule={rule}
                />
              </Fragment>
            ))}
            {canAdd ? (
              <>
                {saved > 0 ? <Separator /> : null}
                <RuleForm
                  botField={false}
                  forBot={agentId}
                  label="Add a rule"
                  save={addRule}
                />
              </>
            ) : null}
          </PageRows>
        ) : null}
      </PageSection>
    </>
  );
}
