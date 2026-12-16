import {
  AUTO_REVIEW_TITLE,
  HOST_COMMANDS_TITLE,
} from "@openbot/shared/approval-settings-words";
import { useMutation, useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { Fragment } from "react";
import { IconChecklist } from "@/components/icons";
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
  ItemTitle,
} from "@/components/ui/item";
import { Separator } from "@/components/ui/separator";
import { Switch } from "@/components/ui/switch";
import { agentListQueryOptions } from "@/lib/agents/queries";
import {
  type ApprovalMode,
  approvalPreferencesMutationOptions,
  approvalSettingsOptions,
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
  ALWAYS_ASKS_SHORT,
  ASK_BEFORE_DESCRIPTION,
  ASK_BEFORE_LABELS,
  ASK_BEFORE_TITLE,
  HANDED_TO_YOU,
  MODE_DESCRIPTION,
  MODE_LABELS,
  MODE_OFF,
  MODE_TITLE,
} from "./ask-first-copy";
import {
  HOST_LABELS,
  LabelSelect,
  RuleForm,
  RuleRow,
  useRuleWrites,
} from "./rules";

/**
 * Manual or Auto, or the organization's default, with what Auto does in one line. Where the admin
 * turned Auto off the row stays, disabled, and says why: Claude Code does the same when an admin's
 * settings turn auto mode off ("auto mode disabled by settings").
 */
function ModeRow({
  chosen,
  defaultMode,
  autoOff,
  personal,
  disabled,
  onChange,
}: {
  /** What the person chose, or null when they follow the default. */
  chosen: ApprovalMode | null;
  /** The mode of somebody who hasn't chosen. */
  defaultMode: ApprovalMode;
  autoOff: boolean;
  personal: boolean;
  disabled: boolean;
  onChange: (mode: ApprovalMode | null) => void;
}) {
  const labels = {
    default: `Default (${MODE_LABELS[autoOff ? "manual" : defaultMode]})`,
    ...MODE_LABELS,
  };
  const value = autoOff ? "manual" : (chosen ?? "default");
  return (
    <Item size="sm">
      <ItemContent>
        <ItemTitle id="approval-mode-title">{MODE_TITLE}</ItemTitle>
        <ItemDescription
          className="line-clamp-none"
          id="approval-mode-description"
        >
          {autoOff
            ? MODE_OFF
            : `${MODE_DESCRIPTION}${
                chosen === null && !personal
                  ? " You're following your organization's default."
                  : ""
              }`}
        </ItemDescription>
      </ItemContent>
      <ItemActions>
        <LabelSelect
          disabled={autoOff || disabled}
          label={MODE_TITLE}
          labels={labels}
          onChange={(next) => onChange(next === "default" ? null : next)}
          value={value}
        />
      </ItemActions>
    </Item>
  );
}

/**
 * The person's own approval settings: whether their Bots ask before changing things, and the rules
 * that apply to every one of their Bots. Team rules are listed so the person can see them, locked;
 * administrators change them in Admin → Approvals. Rules for a single Bot are on that Bot's page.
 */
export function ApprovalSettings() {
  const inbox = useQuery(approvalSettingsOptions());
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
  const rowWrites = useRuleWrites();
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
        description={ALWAYS_ASKS_SHORT}
        learnMore={
          /*
           * What asks whatever these settings say (the server), in the same words
           * as onboarding's Welcome (ask-first-copy.ts). A Bot's own workspace is left out of what
           * always asks on purpose: deleting a file there is an ordinary change, as the last sentence
           * says. The full rule stays one press away rather than standing over the switches.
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
            {inbox.data.preferences?.effectiveMode === undefined ? null : (
              <>
                <ModeRow
                  autoOff={inbox.data.team?.autoModeAvailable === false}
                  chosen={inbox.data.preferences.mode ?? null}
                  defaultMode={inbox.data.team?.defaultMode ?? "manual"}
                  disabled={preferences.isPending}
                  onChange={(mode) => preferences.mutate({ mode })}
                  personal={personal}
                />
                <Separator />
              </>
            )}
            <Item size="sm">
              <ItemContent>
                <ItemTitle>{ASK_BEFORE_TITLE}</ItemTitle>
                <ItemDescription className="line-clamp-none">
                  {ASK_BEFORE_DESCRIPTION}
                </ItemDescription>
              </ItemContent>
              <ItemActions>
                <LabelSelect
                  disabled={inbox.isLoading || preferences.isPending}
                  label={ASK_BEFORE_TITLE}
                  labels={ASK_BEFORE_LABELS}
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
                  <ItemContent>
                    <ItemTitle id="auto-review-title">
                      {AUTO_REVIEW_TITLE}
                    </ItemTitle>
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
                    <Switch
                      // Named by its title alone and described by the sentence beside it, so the name
                      // stays short however long the description grows.
                      aria-describedby="auto-review-description"
                      aria-labelledby="auto-review-title"
                      checked={enforced || inbox.data.preferences.autoReview}
                      disabled={enforced || preferences.isPending}
                      onCheckedChange={(autoReview) =>
                        preferences.mutate({ autoReview })
                      }
                    />
                  </ItemActions>
                </Item>
                <Separator />
                <Item size="sm">
                  <ItemContent>
                    <ItemTitle>{HOST_COMMANDS_TITLE}</ItemTitle>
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
                      label={HOST_COMMANDS_TITLE}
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
            Rules for one Bot are on{" "}
            <Link className="underline underline-offset-4" to="/bots">
              that Bot's page
            </Link>
            .
            {rulesOff
              ? " An admin has turned off personal rules. Yours are kept but don't apply."
              : ""}
          </>
        }
        learnMore={
          <>
            The strictest matching rule wins. An "ask" rule beats an "allow"
            rule.{personal ? "" : " Organization rules are locked."}
          </>
        }
        title="Rules for every Bot"
      >
        {saved === 0 && inbox.data !== undefined ? (
          <PageEmpty icon={IconChecklist} title="No rules yet">
            {canAdd
              ? "A rule chooses what a Bot does before it uses a tool or app."
              : null}
          </PageEmpty>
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
                  {...rowWrites(rule.id)}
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
          description="These match no Bot you can open, but they still apply to any Bot they match."
          title="Rules for other Bots"
        >
          <PageRows>
            {otherBots.map((rule, index) => (
              <Fragment key={rule.id}>
                {index > 0 ? <Separator /> : null}
                <RuleRow
                  {...rowWrites(rule.id)}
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
