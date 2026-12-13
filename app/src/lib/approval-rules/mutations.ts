import { mutationOptions, type QueryClient } from "@tanstack/react-query";
import { batchCreateApprovalRules } from "@/lib/api/generated/approval-rules/approval-rules";
import type { ApprovalRuleDraftAuthoring } from "@/lib/api/generated/model";
import { idempotencyKey, organizationId } from "@/lib/api/request";
import {
  type ApprovalRuleInput,
  type ApprovalRuleRow,
  type ApprovalSettingsData,
  approvalKeys,
  approvalsKey,
} from "@/lib/approvals";
import { inBackground } from "@/lib/in-background";
import { approvalRuleKeys } from "./queries";

const FALLBACK = "The organization rules could not be saved.";

/** Where saved rules came from: the sentence the model wrote them from. */
export type ApprovalRuleAuthoring = ApprovalRuleDraftAuthoring;

/**
 * Several team rules in one save, with the sentence they were written from. The server refuses them,
 * saying what is wrong, unless every rule checks, and records the save once with the rules before
 * and after.
 *
 * The answer is the rules as saved. They go into the organization's rules at once, as one rule
 * added by hand does, so the Approvals page opened after the save lists them; everything about
 * approvals is then read again behind the screen.
 */
export const saveTeamRulesMutationOptions = (queryClient: QueryClient) =>
  mutationOptions({
    mutationFn: (variables: {
      rules: ApprovalRuleInput[];
      authoring?: ApprovalRuleAuthoring;
    }) =>
      batchCreateApprovalRules(
        organizationId(),
        variables,
        { "Idempotency-Key": idempotencyKey() },
        { fallback: FALLBACK },
      ),
    onSuccess: (saved) => {
      const rules = saved.rules as ApprovalRuleRow[];
      const ids = new Set(rules.map((rule) => rule.id));
      queryClient.setQueryData<ApprovalSettingsData>(
        approvalKeys.settings,
        (data) =>
          data && {
            ...data,
            teamRules: [
              ...data.teamRules.filter((rule) => !ids.has(rule.id)),
              ...rules,
            ],
          },
      );
      inBackground(
        queryClient.invalidateQueries({ queryKey: approvalsKey }),
        queryClient.invalidateQueries({ queryKey: approvalRuleKeys.all }),
      );
    },
  });
