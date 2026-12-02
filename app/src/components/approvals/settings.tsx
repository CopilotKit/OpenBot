import {
  IconChecklist,
  IconEyeCheck,
  IconHandStop,
  IconTerminal2,
} from "@/components/icons";
import { useMutation, useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { Fragment } from "react";
import {
  PageEmpty,
  PageRows,
  PageSection,
} from "@/components/layout/page-shell";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemMedia,
  ItemTitle,
} from "@/components/ui/item";
import { Separator } from "@/components/ui/separator";
import { agentListQueryOptions } from "@/lib/agents/queries";
import {
  approvalInboxOptions,
  approvalPreferencesMutationOptions,
  createApprovalRuleMutationOptions,
  revokeApprovalRuleMutationOptions,
  ruleCoversBot,
  updateApprovalRuleMutationOptions,
} from "@/lib/approvals";
import { currentUserQueryOptions } from "@/lib/auth/queries";
import { isOrganizationAdmin } from "@/lib/auth/roles";
import { deploymentCapabilitiesQueryOptions } from "@/lib/deployment/queries";
import { failureSaid } from "@/lib/load-failure";
import { queryClient } from "@/query-client";
import {
  ALWAYS_ASKS,
  ASK_FIRST_DESCRIPTION,
  ASK_FIRST_TITLE,
  HANDED_TO_YOU,
} from "./ask-first-copy";
import { HOST_LABELS, LabelSelect, RuleForm, RuleRow } from "./rules";

/**
 * The person's own approval settings: whether their Bots ask before changing things, and the rules
 * that apply to every one of their Bots. Team rules are listed so the person can see them, locked;
 * administrators change them in Admin → Approvals. Rules for a single Bot are on that Bot's page.
 */
/*
 * ONE CONTROL ON EVERY ROW. These were switches beside the commands row's select and the rules'
 * selects, three kinds of control for one question: when does a Bot ask. Each is now a select that
 * names its choice, like the rest of the page.
 */
const ASK_FIRST_LABELS = {
  risky: "Risky changes only",
  every: "Every change",
} as const;

const AUTO_REVIEW_LABELS = { on: "On", off: "Off" } as const;

export function ApprovalSettings() {
  const inbox = useQuery(approvalInboxOptions());
  const me = useQuery(currentUserQueryOptions()).data;
  // The personal edition has no team for team settings to govern, so no team rules to point at.
  const personal =
    useQuery(deploymentCapabilitiesQueryOptions()).data?.edition === "personal";
  const agents = useQuery(agentListQueryOptions());
  const hiddenAgents = useQuery(agentListQueryOptions(true));
  const preferences = useMutation(
    approvalPreferencesMutationOptions(queryClient),
  );
  const addRule = useMutation(createApprovalRuleMutationOptions(queryClient));
  const changeRule = useMutation(
    updateApprovalRuleMutationOptions(queryClient),
  );
  const revoke = useMutation(revokeApprovalRuleMutationOptions(queryClient));
  const error =
    inbox.error ?? preferences.error ?? changeRule.error ?? revoke.error;
  if (inbox.isPending && !error) return null;
  const enforced = inbox.data?.team?.enforceAutoReview ?? false;
  const rulesOff = inbox.data?.team?.customRulesEnabled === false;
  const everyBot = (inbox.data?.rules ?? []).filter(
    (rule) => rule.botId === "*",
  );
  /*
   * Rules that name no Bot this person can open — a Bot since deleted, or a name typed where an id
   * belonged. They are still enforced, so they are listed here where they can be removed.
   */
  const reachable = [...(agents.data ?? []), ...(hiddenAgents.data ?? [])];
  const otherBots = (inbox.data?.rules ?? []).filter(
    (rule) =>
      rule.botId !== "*" &&
      (agents.data === undefined ||
        !reachable.some((agent) => ruleCoversBot(rule.botId, agent.id))),
  );
  const teamRules = inbox.data?.teamRules ?? [];
  const canAdd = Boolean(inbox.data?.preferences) && !rulesOff;
  const saved = teamRules.length + everyBot.length;

  return (
    <>
      {error ? (
        <p className="mt-6 text-destructive text-sm" role="alert">
          {failureSaid(error)}
        </p>
      ) : null}
      {isOrganizationAdmin(me?.role) && !personal ? (
        <p className="mt-6 text-muted-foreground text-sm">
          Organization settings and shared account requests are in{" "}
          <Link className="underline underline-offset-4" to="/admin/approvals">
            Admin → Approvals
          </Link>
          .
        </p>
      ) : null}
      <PageSection
        description={
          /*
           * What asks whatever these settings say (server/src/approvals/policy.ts), in the same words
           * as onboarding's Welcome (ask-first-copy.ts). A Bot's own workspace is left out of what
           * always asks on purpose: deleting a file there is an ordinary change, as the last sentence
           * says.
           */
          <>
            {ALWAYS_ASKS} They also ask before every edit or command in a folder
            on your own computer. {HANDED_TO_YOU} Bots can create, edit, and
            delete files in their own workspace without asking, unless your
            settings or rules say so.
          </>
        }
        title="Before a Bot acts"
      >
        {/* Unread, the switch would be drawn off whatever is saved: the line above says why. */}
        {inbox.data === undefined ? null : (
          <PageRows>
            <Item size="sm">
              <ItemMedia variant="icon">
                <IconHandStop />
              </ItemMedia>
              <ItemContent>
                <ItemTitle>{ASK_FIRST_TITLE}</ItemTitle>
                <ItemDescription className="line-clamp-none">
                  {ASK_FIRST_DESCRIPTION}
                </ItemDescription>
              </ItemContent>
              <ItemActions>
                <LabelSelect
                  disabled={inbox.isLoading || preferences.isPending}
                  label={ASK_FIRST_TITLE}
                  labels={ASK_FIRST_LABELS}
                  onChange={(value) =>
                    preferences.mutate({ enabled: value === "every" })
                  }
                  value={inbox.data?.enabled ? "every" : "risky"}
                />
              </ItemActions>
            </Item>
            {inbox.data?.preferences ? (
              <>
                <Separator />
                <Item size="sm">
                  <ItemMedia variant="icon">
                    <IconEyeCheck />
                  </ItemMedia>
                  <ItemContent>
                    <ItemTitle id="auto-review-title">Auto-review</ItemTitle>
                    <ItemDescription
                      className="line-clamp-none"
                      id="auto-review-description"
                    >
                      {enforced ? "An admin requires this. " : ""}
                      Before a Bot does something that could affect your
                      accounts or share information, OpenBot checks it against
                      your request and your rules. If it can't tell, it asks
                      you.
                    </ItemDescription>
                  </ItemContent>
                  <ItemActions>
                    <LabelSelect
                      disabled={enforced || preferences.isPending}
                      label="Auto-review"
                      labels={AUTO_REVIEW_LABELS}
                      onChange={(value) =>
                        preferences.mutate({ autoReview: value === "on" })
                      }
                      value={
                        enforced || inbox.data.preferences.autoReview
                          ? "on"
                          : "off"
                      }
                    />
                  </ItemActions>
                </Item>
                <Separator />
                <Item size="sm">
                  <ItemMedia variant="icon">
                    <IconTerminal2 />
                  </ItemMedia>
                  <ItemContent>
                    <ItemTitle>Commands on your computer</ItemTitle>
                    <ItemDescription className="line-clamp-none">
                      {inbox.data.hostCommands &&
                      inbox.data.hostCommands !==
                        inbox.data.preferences.hostCommands
                        ? `An admin limits this to "${HOST_LABELS[inbox.data.hostCommands]}". `
                        : ""}
                      The OpenBot desktop app still shows you each command
                      before it runs.
                    </ItemDescription>
                  </ItemContent>
                  <ItemActions>
                    <LabelSelect
                      disabled={preferences.isPending}
                      label="Commands on your computer"
                      labels={HOST_LABELS}
                      onChange={(hostCommands) =>
                        preferences.mutate({ hostCommands })
                      }
                      value={inbox.data.preferences.hostCommands}
                    />
                  </ItemActions>
                </Item>
              </>
            ) : null}
          </PageRows>
        )}
      </PageSection>
      <PageSection
        description={
          <>
            The strictest matching rule wins. An "ask" rule beats an "allow"
            rule.{personal ? " " : " Organization rules are locked. "}Rules for
            one Bot are on{" "}
            <Link className="underline underline-offset-4" to="/bots">
              that Bot's page
            </Link>
            .
            {rulesOff
              ? " An admin has turned off personal rules. Yours are kept but don't apply."
              : ""}
          </>
        }
        title="Rules for every Bot"
      >
        {saved === 0 && inbox.data !== undefined ? (
          <PageEmpty icon={IconChecklist} title="No rules yet" />
        ) : null}
        {saved > 0 || canAdd ? (
          <PageRows>
            {teamRules.map((rule, index) => (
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
            {everyBot.map((rule, index) => (
              <Fragment key={rule.id}>
                {teamRules.length + index > 0 ? <Separator /> : null}
                <RuleRow
                  disabled={revoke.isPending || changeRule.isPending}
                  locked={rulesOff}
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
                <RuleForm botField={false} label="Add a rule" save={addRule} />
              </>
            ) : null}
          </PageRows>
        ) : null}
      </PageSection>
      {agents.data !== undefined && otherBots.length > 0 ? (
        <PageSection
          description="These don't match a Bot you can open. They still apply to any Bot they match. Remove the ones you don't want."
          title="Rules for other Bots"
        >
          <PageRows>
            {otherBots.map((rule, index) => (
              <Fragment key={rule.id}>
                {index > 0 ? <Separator /> : null}
                <RuleRow
                  disabled={revoke.isPending || changeRule.isPending}
                  locked={rulesOff}
                  onChange={(behaviour) =>
                    changeRule.mutate({ id: rule.id, behaviour })
                  }
                  onRevoke={() => revoke.mutate(rule.id)}
                  rule={rule}
                />
              </Fragment>
            ))}
          </PageRows>
        </PageSection>
      ) : null}
    </>
  );
}
