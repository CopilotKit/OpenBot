import { SKIP_APPROVALS_TITLE } from "@openbot/shared/approval-settings-words";
import { appToolName, settingsAsk } from "@openbot/shared/tool-name";
import type { ComponentType } from "react";
import {
  IconChecks,
  IconCircleCheck,
  IconHandStop,
  IconHistory,
  IconLock,
  IconMessageQuestion,
  IconShieldCheck,
} from "@/components/icons";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemMedia,
  ItemTitle,
} from "@/components/ui/item";
import { Switch } from "@/components/ui/switch";
import type { AdminCardState } from "./admin-card-parts";
import {
  counted,
  FromWords,
  GovernanceChangeCard,
  GovernanceChangeDetails,
  GovernanceReadCard,
  type KeyedRow,
  ProblemLine,
  RowGroup,
  RowList,
  WarningLine,
} from "./governance-card-parts";
import type {
  ApprovalRuleRow,
  ApprovalRulesResult,
  ConversationAllowRow,
  GovernanceChange,
  RuleBehaviour,
  ToolPermissionRow,
} from "./governance-tool-results";
import { ProtectionNotice } from "./protection-badge";
import type { SettingsToolCallState } from "./registry";

/**
 * `manage_approval_rules`: when Bots stop and ask, as the Approvals screens show it. A person's own
 * rules (Settings, Approvals) or, for an admin, the organization's rules, settings and guidance
 * (Admin, Approvals). A rule is a row named as the screen names it, marked by what a Bot does about
 * it; a change leads with which way it moves protection.
 */

/** What a Bot does about a rule, as a mark: the rows are told apart by it. */
const BEHAVIOUR_ICON: Record<
  RuleBehaviour,
  ComponentType<{ className?: string }>
> = {
  allow: IconCircleCheck,
  pre_approved: IconShieldCheck,
  ask: IconMessageQuestion,
  hand_off: IconHandStop,
};

/** What a Bot does, in the screen's words, when a result from an older server doesn't say. */
const BEHAVIOUR_WORDS: Record<RuleBehaviour, string> = {
  allow: "Take action without asking",
  pre_approved: "Take action if pre-approved",
  ask: "Ask before taking action",
  hand_off: "Hand off to you",
};

/** The Approvals screen's words for commands on members' computers. */
const HOST_WORDS = {
  ask: "Ask every time",
  allow: "Always allow",
  never: "Never",
} as const;

/** What a write is called before there is a result to name it. */
const ASKED_TITLES: Record<string, string> = {
  add: "Add an approval rule",
  remove: "Remove an approval rule",
  settings: "Change approval settings",
  guidance: "Change the guidance for auto-review",
  reset_shared_bot_answers: "Make shared Bots ask again",
  remove_conversation_allow: "Turn off an allow in a conversation",
  set_tool_permission: "Change what an action does",
  skip_approvals: "Change Skip approvals",
};

/**
 * Changes to many of one connector's actions at once, asked for and saved as one: Read only for
 * everyone's Bots, or several actions' levels. One card whose summary is the decision, and whose rows
 * (often dozens) start closed behind "Review N changes".
 */
const BULK = new Set(["set_read_only", "set_tool_permissions"]);

/**
 * What the card is called, waiting, saving and done. A bulk change is called what its approval card
 * called it (`settingsAsk`, the approval's own words), so the card left after saving keeps the title
 * the person approved: "Make a connector read-only for everyone's Bots" on both, not a shorter
 * "Make a connector read-only" once it was saved. Read only can be turned off as well as on.
 */
function askedTitle(
  action: string,
  asked: Record<string, unknown>,
  organization: boolean,
): string {
  if (BULK.has(action)) {
    const ask = settingsAsk(
      "manage_approval_rules",
      { ...asked, action, ...(organization ? { scope: "organization" } : {}) },
      undefined,
    );
    if (ask) return ask.charAt(0).toUpperCase() + ask.slice(1);
  }
  return ASKED_TITLES[action] ?? "Change approval rules";
}

/** Where a change is set on the screens: the connector's page for the per-action ones. */
function changeCaption(action: string, organization: boolean): string | null {
  if (action === "set_read_only") return "Admin · Connectors";
  if (action === "set_tool_permissions")
    return organization
      ? "Admin · Connectors"
      : "Connectors · Tool permissions";
  return null;
}

const READS = new Set([
  "list",
  "describe",
  "check_guidance",
  "list_conversation_allows",
  "list_tool_permissions",
]);

/** The approval modes as Approvals names them. */
const MODE_WORDS = { manual: "Manual", auto: "Auto" } as const;

/** Each level's mark, as the app's page sets it: the rows are told apart by it. */
const LEVEL_ICON: Record<string, ComponentType<{ className?: string }>> = {
  always_allow: IconCircleCheck,
  always_ask: IconMessageQuestion,
  blocked: IconHandStop,
};

/** The levels as the app's page names them, when a result doesn't say. */
const LEVEL_WORDS: Record<string, string> = {
  always_allow: "Always allow",
  needs_approval: "Needs approval",
  always_ask: "Always ask",
  blocked: "Blocked",
};

/** One app action the person set, named with its app ("Send email on Gmail"), with its level. */
function toolPermissionRow(permission: ToolPermissionRow): KeyedRow {
  const at = permission.tool.lastIndexOf("/");
  const named =
    at < 0
      ? { label: permission.tool }
      : appToolName(
          permission.tool.slice(0, at),
          permission.tool.slice(at + 1),
        );
  const Icon = LEVEL_ICON[permission.level] ?? IconShieldCheck;
  return {
    key: permission.tool,
    row: (
      <Item data-tool-permission={permission.level} size="sm">
        <ItemMedia variant="icon">
          <Icon />
        </ItemMedia>
        <ItemContent className="min-w-0">
          <ItemTitle className="line-clamp-2 w-auto wrap-anywhere">
            {named.detail ? `${named.label} on ${named.detail}` : named.label}
          </ItemTitle>
          <ItemDescription>
            {permission.words ||
              LEVEL_WORDS[permission.level] ||
              "Needs approval"}
          </ItemDescription>
        </ItemContent>
      </Item>
    ),
  };
}

/** `list_tool_permissions`: the app actions the person set, for every one of their Bots. */
function ToolPermissionList({ result }: { result: ApprovalRulesResult }) {
  const permissions = result.toolPermissions;
  if (permissions.length === 0)
    return (
      <p className="text-muted-foreground text-sm">
        No action has a setting of its own. Each one follows your approval mode.
      </p>
    );
  const more =
    result.total !== null && result.total > permissions.length
      ? `Showing ${permissions.length} of ${result.total}.`
      : undefined;
  return (
    <section data-section="tool-permissions">
      <RowList rows={permissions.map(toolPermissionRow)} />
      {more ? (
        <p className="mt-1.5 text-muted-foreground text-xs">{more}</p>
      ) : null}
    </section>
  );
}

/**
 * Where an allow is, under its action: the conversation's own line says "is allowed in this
 * conversation", and one elsewhere is named by its title, with the Bot it lets act.
 */
function allowWhere(allow: ConversationAllowRow): string {
  const where = allow.conversation.here
    ? "Allowed in this conversation"
    : allow.conversation.title
      ? `Allowed in “${allow.conversation.title}”`
      : "Allowed in another conversation";
  return allow.botName ? `${where} · ${allow.botName}` : where;
}

/**
 * One "Allow for this conversation" as a row, drawn as the line above that conversation's composer
 * is: the check mark, then the action.
 */
function allowRow(allow: ConversationAllowRow): KeyedRow {
  return {
    key: allow.id,
    row: (
      <Item data-allow="on" size="sm">
        <ItemMedia variant="icon">
          <IconCircleCheck />
        </ItemMedia>
        <ItemContent className="min-w-0">
          <ItemTitle className="line-clamp-2 w-auto wrap-anywhere">
            {allow.action}
          </ItemTitle>
          <ItemDescription className="wrap-anywhere">
            {allowWhere(allow)}
          </ItemDescription>
        </ItemContent>
      </Item>
    ),
  };
}

/** `list_conversation_allows`: what is allowed without asking, in this conversation or in every one. */
function AllowsList({ result }: { result: ApprovalRulesResult }) {
  const allows = result.conversationAllows;
  if (allows.length === 0)
    return (
      <p className="text-muted-foreground text-sm">
        {result.everywhere
          ? "Nothing is allowed in any of your conversations. Bots ask as your rules say."
          : "Nothing is allowed in this conversation. Bots ask as your rules say."}
      </p>
    );
  const more =
    result.total !== null && result.total > allows.length
      ? `Showing ${allows.length} of ${result.total}.`
      : undefined;
  // The card's title already says which conversations; the list needs no heading of its own.
  return (
    <section data-section="allows">
      <RowList rows={allows.map((allow) => allowRow(allow))} />
      {more ? (
        <p className="mt-1.5 text-muted-foreground text-xs">{more}</p>
      ) : null}
    </section>
  );
}

/** One rule as a row: what it covers, and what a Bot does about it. Locked says the person can't change it. */
function ruleRow(rule: ApprovalRuleRow, index: number): KeyedRow {
  const Icon = BEHAVIOUR_ICON[rule.behaviour];
  return {
    key: rule.id ?? `draft-${index}`,
    row: (
      <Item data-rule={rule.behaviour} size="sm">
        <ItemMedia variant="icon">
          <Icon />
        </ItemMedia>
        <ItemContent className="min-w-0">
          <ItemTitle className="line-clamp-2 w-auto wrap-anywhere">
            {rule.name}
          </ItemTitle>
          <ItemDescription>
            {rule.behaviourWords || BEHAVIOUR_WORDS[rule.behaviour]}
          </ItemDescription>
        </ItemContent>
        {rule.locked ? (
          <ItemActions className="self-start">
            <span className="inline-flex items-center gap-1 text-muted-foreground text-xs">
              <IconLock aria-hidden className="size-3.5" />
              Locked
            </span>
          </ItemActions>
        ) : null}
      </Item>
    ),
  };
}

/** A setting as the screen shows it: its name, and its switch or its value. */
function settingRow(
  key: string,
  title: string,
  value: boolean | string,
  description?: string,
): KeyedRow {
  return {
    key,
    row: (
      <Item data-setting={title} size="sm">
        <ItemContent className="min-w-0">
          <ItemTitle className="line-clamp-2 w-auto">{title}</ItemTitle>
          {description ? (
            <ItemDescription className="line-clamp-none">
              {description}
            </ItemDescription>
          ) : null}
        </ItemContent>
        {/* The switch as it is set, or the choice the screen's select shows, never changeable here. */}
        <ItemActions className="self-start">
          {typeof value === "boolean" ? (
            <Switch
              aria-label={title}
              checked={value}
              className="pointer-events-none"
              readOnly
              size="sm"
              tabIndex={-1}
            />
          ) : (
            <span className="text-end text-muted-foreground text-sm">
              {value}
            </span>
          )}
        </ItemActions>
      </Item>
    ),
  };
}

/** Guidance for auto-review, as the screen's row says it: the words, or that there are none. */
function guidanceRow(guidance: string | null): KeyedRow {
  return {
    key: "guidance",
    row: (
      <Item data-setting="Guidance for auto-review" size="sm">
        <ItemContent className="min-w-0">
          <ItemTitle className="line-clamp-2 w-auto">
            Guidance for auto-review
          </ItemTitle>
          <ItemDescription className="line-clamp-3 break-words">
            {guidance ??
              "None. Tell the reviewer what your organization needs a person for."}
          </ItemDescription>
        </ItemContent>
      </Item>
    ),
  };
}

/** The rules in force, the organization's settings and its guidance, as Approvals lists them. */
function RulesList({ result }: { result: ApprovalRulesResult }) {
  const organization = result.scope === "organization";
  const more =
    result.total !== null && result.total > result.rules.length
      ? `Showing ${result.rules.length} of ${result.total}.`
      : undefined;
  // In the Approvals screen's order: the organization's settings, the actions that ask first, the rules.
  return (
    <>
      {result.skipping ? (
        <RowGroup
          label="This conversation"
          rows={[settingRow("skipping", SKIP_APPROVALS_TITLE, true)]}
        />
      ) : null}
      {result.settings ? (
        <RowGroup
          label="Organization settings"
          rows={[
            ...(result.settings.autoModeAvailable === null
              ? []
              : [
                  settingRow(
                    "auto-mode",
                    "Let members use Auto mode",
                    result.settings.autoModeAvailable,
                  ),
                  settingRow(
                    "default-mode",
                    "Default mode for members",
                    MODE_WORDS[
                      result.settings.autoModeAvailable
                        ? (result.settings.defaultMode ?? "manual")
                        : "manual"
                    ],
                  ),
                ]),
            ...(result.settings.skipApprovalsAvailable === null
              ? []
              : [
                  settingRow(
                    "skip-approvals",
                    "Let members use Skip approvals",
                    result.settings.skipApprovalsAvailable,
                  ),
                ]),
            settingRow(
              "auto-review",
              "Require auto-review for everyone",
              result.settings.enforceAutoReview,
            ),
            ...(result.guidance !== undefined
              ? [guidanceRow(result.guidance)]
              : []),
            settingRow(
              "custom-rules",
              "Let members set personal rules",
              result.settings.customRulesEnabled,
            ),
            settingRow(
              "host",
              "Commands on members' computers, at most",
              HOST_WORDS[result.settings.hostCommandsCap],
              "A member's own stricter setting still applies.",
            ),
          ]}
        />
      ) : result.guidance !== undefined ? (
        <RowGroup label="Auto-review" rows={[guidanceRow(result.guidance)]} />
      ) : null}
      {result.settings && result.settings.actionKinds.length > 0 ? (
        <RowGroup
          label="Actions that ask first"
          rows={result.settings.actionKinds.map((kind) =>
            settingRow(kind.kind, kind.title, kind.words),
          )}
        />
      ) : null}
      {result.rules.length > 0 ? (
        <RowGroup
          after={more}
          label={organization ? "Organization rules" : "Rules"}
          rows={result.rules.map(ruleRow)}
        />
      ) : (
        <p className="text-muted-foreground text-sm">
          {organization
            ? "No organization rules. Until there is one, Bots follow each person's own rules."
            : "No rules yet. Your Bots ask as your organization's settings say."}
        </p>
      )}
    </>
  );
}

/** What a describe's drafted rules would have changed, replayed over recent actions. */
function replayWords(
  replay: NonNullable<NonNullable<ApprovalRulesResult["draft"]>["replay"]>,
): string[] {
  const lines: string[] = [];
  if (replay.removedAsks > 0)
    lines.push(
      `Would remove ${counted(replay.removedAsks, "ask")} people answered, ${replay.removedDenied} of them denied.`,
    );
  if (replay.addedAsks > 0)
    lines.push(`Would add ${counted(replay.addedAsks, "ask")}.`);
  if (lines.length === 0) lines.push("Would have changed no decisions.");
  lines.push(
    `Replayed over the last ${counted(replay.scanned, "action")} OpenBot checked.`,
  );
  return lines;
}

/** Rules drafted from words and not saved yet: what they are, what they do, and what they'd change. */
function Draft({
  draft,
}: {
  draft: NonNullable<ApprovalRulesResult["draft"]>;
}) {
  return (
    <>
      <ProtectionNotice protection={draft.protection} />
      <FromWords words={draft.words} />
      {draft.rules.length > 0 ? (
        <RowGroup
          label={draft.rules.length === 1 ? "Drafted rule" : "Drafted rules"}
          rows={draft.rules.map(ruleRow)}
        />
      ) : null}
      {draft.explanation ? (
        <section data-section="What these rules do">
          <p className="mb-1.5 font-medium text-muted-foreground text-xs">
            What these rules do
          </p>
          <p className="break-words text-sm">{draft.explanation}</p>
        </section>
      ) : null}
      {draft.warning ? <WarningLine>{draft.warning}</WarningLine> : null}
      {draft.problem ? <ProblemLine>{draft.problem}</ProblemLine> : null}
      {draft.replay ? (
        <section
          className="flex gap-2.5 rounded-lg bg-muted px-3 py-2.5"
          data-replay
        >
          <IconHistory
            aria-hidden
            className="mt-0.5 size-4 shrink-0 text-muted-foreground"
          />
          <div className="min-w-0 space-y-0.5 text-sm">
            {replayWords(draft.replay).map((line, index) => (
              <p
                className={
                  index === 0 ? "font-medium" : "text-muted-foreground"
                }
                key={line}
              >
                {line}
              </p>
            ))}
          </div>
        </section>
      ) : null}
    </>
  );
}

/** Guidance read back before it is saved: what the reviewer will take from it. */
function Reading({
  reading,
}: {
  reading: NonNullable<ApprovalRulesResult["reading"]>;
}) {
  return (
    <>
      {reading.summary ? (
        <p className="break-words font-medium text-sm">{reading.summary}</p>
      ) : null}
      {reading.explanation ? (
        <p className="break-words text-sm">{reading.explanation}</p>
      ) : null}
      {reading.problem ? <ProblemLine>{reading.problem}</ProblemLine> : null}
    </>
  );
}

export function ApprovalRulesCard({
  result,
  asked,
  state,
  message,
}: {
  result?: ApprovalRulesResult;
  asked: Record<string, unknown>;
  state: SettingsToolCallState;
  message?: string;
}) {
  const action =
    result?.action ??
    (typeof asked.action === "string" ? asked.action : "list");
  const organization =
    (result?.scope ?? asked.scope) === "organization" ||
    action === "set_read_only" ||
    action === "describe" ||
    action === "check_guidance" ||
    action === "settings" ||
    action === "guidance";
  const caption = organization ? "Admin · Approvals" : "Settings · Approvals";

  if (READS.has(action)) {
    if (action === "describe")
      return (
        <GovernanceReadCard
          caption={`${caption} · Not saved yet`}
          icon={IconChecks}
          reason={message}
          screens={result?.screens}
          state={state}
          title={result?.draft?.summary ?? "Rules from your words"}
          wrapTitle
        >
          {result?.draft ? <Draft draft={result.draft} /> : null}
        </GovernanceReadCard>
      );
    if (action === "check_guidance")
      return (
        <GovernanceReadCard
          caption={`${caption} · Not saved yet`}
          icon={IconChecks}
          reason={message}
          screens={result?.screens}
          state={state}
          title="Guidance for auto-review"
        >
          {result?.reading ? <Reading reading={result.reading} /> : null}
        </GovernanceReadCard>
      );
    if (action === "list_tool_permissions")
      return (
        <GovernanceReadCard
          caption="Connectors · Tool permissions"
          icon={IconShieldCheck}
          reason={message}
          screens={result?.screens}
          state={state}
          title="Your tool permissions"
        >
          {result ? <ToolPermissionList result={result} /> : null}
        </GovernanceReadCard>
      );
    if (action === "list_conversation_allows")
      return (
        <GovernanceReadCard
          caption="Approvals · Conversations"
          icon={IconCircleCheck}
          reason={message}
          screens={result?.screens}
          state={state}
          title={
            result?.everywhere
              ? "Allowed in your conversations"
              : "Allowed in this conversation"
          }
        >
          {result ? <AllowsList result={result} /> : null}
        </GovernanceReadCard>
      );
    return (
      <GovernanceReadCard
        caption={caption}
        icon={IconChecks}
        reason={message}
        screens={result?.screens}
        state={state}
        title={
          organization ? "Organization approval rules" : "Your approval rules"
        }
      >
        {result ? <RulesList result={result} /> : null}
      </GovernanceReadCard>
    );
  }

  // Turned off: the before/after row says it once, with its conversation one press away.
  const bulk = BULK.has(action);
  return (
    <GovernanceChangeCard
      caption={
        changeCaption(action, organization) ??
        (action === "remove_conversation_allow"
          ? "Approvals · Conversations"
          : action === "set_tool_permission"
            ? "Connectors · Tool permissions"
            : action === "skip_approvals"
              ? "Approvals"
              : caption)
      }
      change={result?.change ?? null}
      collapse={bulk}
      icon={IconChecks}
      message={message}
      screens={result?.screens}
      state={state as AdminCardState}
      summaryInBody={bulk}
      title={askedTitle(action, asked, organization)}
    />
  );
}

/** The approval card's body while a change to approval rules waits: which way it moves protection, first. */
export function ApprovalRulesApproval({
  change,
  asked,
}: {
  change: GovernanceChange;
  asked: Record<string, unknown>;
}) {
  return (
    <div className="space-y-3">
      <GovernanceChangeDetails
        change={change}
        collapse={typeof asked.action === "string" && BULK.has(asked.action)}
        headline
        icon={IconChecks}
        made={false}
      />
      {typeof asked.words === "string" ? (
        <FromWords words={asked.words} />
      ) : null}
    </div>
  );
}
