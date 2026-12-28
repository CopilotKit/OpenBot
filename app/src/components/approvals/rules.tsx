import { HOST_COMMANDS_LABELS } from "@openbot/shared/approval-settings-words";
import { ruleTitle } from "@openbot/shared/tool-name";
import {
  type UseMutationResult,
  useMutationState,
  useQuery,
} from "@tanstack/react-query";
import { useId, useState } from "react";
import { IconChevronRight } from "@/components/icons";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Field, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemTitle,
} from "@/components/ui/item";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { GONE_BOT, useBotNames } from "@/lib/agents/bot-names";
import { useAppTitleOf } from "@/lib/apps/app-titles";
import {
  type ApprovalRuleInput,
  type ApprovalRuleRow,
  approvalRuleChangeKey,
  approvalRuleRemoveKey,
  BEHAVIOUR_LABELS,
  type HostCommandPolicy,
  type RuleBehaviour,
} from "@/lib/approvals";
import {
  type HostFolderGrant,
  hostAccessQueryOptions,
} from "@/lib/computers/host-access";
import { failureSaid } from "@/lib/load-failure";

/**
 * The tool pattern the rule form shows as its example. It has to match real tool names, which start
 * with the app as OpenBot lists it (`composio-gmail/GMAIL_SEND_EMAIL`): the earlier example,
 * `mcp/gmail/*`, matched no tool at all, so a rule typed from it never applied.
 */
export const TOOL_PATTERN_EXAMPLE = "composio-gmail/*";

export const HOST_LABELS: Record<HostCommandPolicy, string> =
  HOST_COMMANDS_LABELS;

/**
 * Which rules have a write out, by id: a behaviour being changed, or the rule being removed. Each
 * row waits on its own write alone, so changing one rule leaves every other row as it was.
 */
export function useRuleWrites() {
  const changing = useMutationState({
    filters: { mutationKey: approvalRuleChangeKey, status: "pending" },
    select: (write) =>
      (write.state.variables as { id: string } | undefined)?.id,
  });
  const removing = useMutationState({
    filters: { mutationKey: approvalRuleRemoveKey, status: "pending" },
    select: (write) => write.state.variables as string | undefined,
  });
  return (id: string) => ({
    disabled: removing.includes(id) || changing.includes(id),
  });
}

/**
 * One value from a fixed set of labelled choices: a rule's behaviour, or how commands on a computer
 * are handled. The keys of `labels` are the values, in the order they are offered.
 */
export function LabelSelect<T extends string>({
  id,
  label,
  describedBy,
  labels,
  value,
  disabled,
  className,
  onChange,
}: {
  id?: string;
  /** The trigger's accessible name, where no visible label names it. */
  label?: string;
  /** The id of the sentence beside it that says what the choices mean. */
  describedBy?: string;
  labels: Record<T, string>;
  value: T;
  disabled?: boolean;
  /** The trigger's own classes, for where it sits in a row. */
  className?: string;
  onChange: (value: T) => void;
}) {
  return (
    <Select
      disabled={disabled}
      onValueChange={(next) => {
        if (next !== null) onChange(next as T);
      }}
      value={value}
    >
      <SelectTrigger
        aria-describedby={describedBy}
        aria-label={label}
        className={className}
        id={id}
      >
        <SelectValue>{labels[value]}</SelectValue>
      </SelectTrigger>
      <SelectContent>
        {(Object.keys(labels) as T[]).map((key) => (
          <SelectItem key={key} value={key}>
            {labels[key]}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

/** The behaviours a team rule is offered under, each saying it is the team's. */
const TEAM_BEHAVIOUR_LABELS = Object.fromEntries(
  Object.entries(BEHAVIOUR_LABELS).map(([key, label]) => [
    key,
    `${label} (organization rule)`,
  ]),
) as Record<RuleBehaviour, string>;

/** What kind of action a rule covers, in words. */
const EFFECT_WORDS: Record<string, string> = {
  read: "reading",
  write: "changes",
  destructive: "deleting",
  delegate: "handing off work",
};

/**
 * A rule's kind of action, in words, or as saved where it has none, never left unsaid: a rule of a
 * kind no action has matches nothing, and left unsaid it read as broader than it was ("Any action").
 * The server's cards name it the same way (`ruleName`).
 */
function kindWords(effect: string): string | null {
  const kind = effect.trim();
  if (kind === "*") return null;
  return EFFECT_WORDS[kind] ?? `kind "${kind}"`;
}

/** "for Expenses"; nothing until the names arrive, so a Bot is never named by its id. */
function forBot(name: string): string | null {
  if (!name) return null;
  return name === GONE_BOT ? "for a Bot no longer here" : `for ${name}`;
}

/**
 * A rule's behaviour on a phone: as wide as its words, and never wider than the row, where its words
 * give way before they run out of it.
 */
const PHONE_SELECT = "max-sm:min-w-0 max-sm:max-w-full";

/** A rule saved from a folder's card is on the id OpenBot gave that folder (`host-access/broker.ts`). */
const FOLDER_GRANT = "host-grant-";

/**
 * A folder rule's place by the folder's name, as Settings → Computer shows it: "in share". A grant
 * ends when OpenBot stops, so a rule on one that is gone says so rather than naming its id.
 */
function folderWords(
  grantId: string,
  grants: readonly HostFolderGrant[] | undefined,
): string {
  if (!grants) return "in a folder";
  const grant = grants.find((candidate) => candidate.id === grantId);
  return grant && !grant.revoked
    ? `in ${grant.displayName}`
    : "in a folder that's no longer shared";
}

/**
 * Whether a rule is the one a Bot keeps after a move until the person confirms it: only where the
 * server says so (`moveHold`).
 */
export function isMoveHoldRule(
  rule: Pick<ApprovalRuleRow, "moveHold">,
): boolean {
  return rule.moveHold === true;
}

/** What the move rule's row says it does, in place of "Locked". */
export const MOVE_HOLD_RULE_TEXT =
  "This Bot asks before every change and can't reach the web or apps until its move is confirmed or you remove this rule.";

/** What the move rule's row says when the rule is the organization's. */
export const ORGANIZATION_MOVE_HOLD_RULE_TEXT =
  "This Bot can't reach the web or apps until an admin removes the rule that asks before every change, in the organization's approval rules.";

/**
 * One saved rule, as a row: what it matches, and what a Bot does about it. A locked rule — a team
 * rule seen by a member, or a personal rule the team has switched off — states its behaviour and
 * offers nothing to change. The move rule, the person's or the organization's, says what it does
 * and never offers its behaviour. Whoever may change the Bot can remove the person's, locked or not;
 * an admin can remove the organization's from its rules, and a member can't.
 */
export function RuleRow({
  rule,
  team,
  locked,
  mayChangeBot,
  disabled,
  onRevoke,
  onChange,
}: {
  rule: ApprovalRuleRow;
  team?: boolean;
  locked?: boolean;
  /** Whether the person may change the Bot this rule is for: only then is the move rule removable. */
  mayChangeBot?: boolean;
  /** A write on this rule is out: it waits, and still applies, until the server has answered. */
  disabled: boolean;
  onRevoke: () => void;
  onChange: (behaviour: RuleBehaviour) => void;
}) {
  const labels = team ? TEAM_BEHAVIOUR_LABELS : BEHAVIOUR_LABELS;
  const held = isMoveHoldRule(rule);
  const fixed = held || locked;
  const removable = held && !team ? Boolean(mayChangeBot) : !locked;
  // The action in its approval card's words is the title ("Click", "Any action on Gmail"); the rest
  // of what the rule matches is the line beneath, never clamped, since two rules for one action
  // differ only there. The title already names an app's rule's place.
  const { title, place } = ruleTitle(
    rule,
    useAppTitleOf((lookup) => ruleTitle(rule, lookup)),
  );
  const botName = useBotNames();
  const folderRule = rule.scope.startsWith(FOLDER_GRANT);
  const folders = useQuery({
    ...hostAccessQueryOptions(),
    refetchInterval: false,
    enabled: folderRule,
  });
  const match = [
    kindWords(rule.effect),
    rule.scope === "*" || place
      ? null
      : folderRule
        ? folderWords(rule.scope, folders.data?.grants)
        : `on ${rule.scope}`,
    // A rule saved for one of several accounts at the app covers that account only.
    rule.account ? `from ${rule.account}` : null,
    rule.botId === "*"
      ? null
      : rule.botId.includes("*")
        ? `for Bots matching ${rule.botId}`
        : forBot(botName(rule.botId)),
  ]
    .filter(Boolean)
    .join(" ");
  return (
    <Item size="sm">
      <ItemContent>
        <ItemTitle>{title}</ItemTitle>
        {match ? (
          // A site, a folder or an address has nowhere to break, so it may break anywhere; words keep
          // whole, so "for Expense Review" never reads "for E xpense Review".
          <ItemDescription className="line-clamp-none wrap-anywhere">
            {match}
          </ItemDescription>
        ) : null}
        {held ? (
          <ItemDescription className="line-clamp-none">
            {team ? ORGANIZATION_MOVE_HOLD_RULE_TEXT : MOVE_HOLD_RULE_TEXT}
          </ItemDescription>
        ) : locked ? (
          <ItemDescription>Locked</ItemDescription>
        ) : null}
      </ItemContent>
      {/*
       * A behaviour and Remove are too much beside a rule on a phone, so there they take a line of
       * their own under it, as a team's people take theirs under a name. The longest behaviour,
       * "Ask before taking action (organization rule)", is nearly that line's width on its own, so
       * Remove wraps under it when the two don't fit side by side.
       */}
      <ItemActions className="max-sm:basis-full max-sm:flex-wrap">
        {/* Locked, the same select, shown and not changeable: one control on every row. */}
        <LabelSelect
          className={PHONE_SELECT}
          disabled={fixed || disabled}
          label={`Behaviour for ${title}`}
          labels={labels}
          onChange={fixed ? () => undefined : onChange}
          value={rule.behaviour}
        />
        {removable ? (
          <Button
            disabled={disabled}
            onClick={onRevoke}
            size="sm"
            variant="outline"
          >
            Remove
          </Button>
        ) : null}
      </ItemActions>
    </Item>
  );
}

const EMPTY_RULE: ApprovalRuleInput = {
  botId: "*",
  toolRef: "",
  effect: "*",
  scope: "*",
  behaviour: "ask",
};

/**
 * An action class and a behaviour, added from a row that opens a dialog. `*` matches anything, so
 * `composio-gmail/*` is every Gmail tool and a target of `*.example.com` is every page on that site.
 */
export function RuleForm({
  label,
  save,
  botField = true,
  forBot,
}: {
  label: string;
  /** The write that adds the rule. The dialog closes when it succeeds and shows why when it fails. */
  save: UseMutationResult<unknown, Error, ApprovalRuleInput>;
  /** Off where the rule applies to every Bot, so there is no Bot to name. */
  botField?: boolean;
  /** The Bot every rule from this form is for, already known from the page it is on. */
  forBot?: string;
}) {
  const blank = forBot ? { ...EMPTY_RULE, botId: forBot } : EMPTY_RULE;
  const [rule, setRule] = useState<ApprovalRuleInput>(blank);
  const [open, setOpen] = useState(false);
  const id = useId();
  // Closing without saving drops what was typed, so the dialog opens blank next time.
  const close = () => {
    setOpen(false);
    setRule(blank);
  };
  // Opening starts clean: the last attempt's failure belongs to the draft it was about.
  const show = () => {
    save.reset();
    setOpen(true);
  };
  const field = (key: keyof ApprovalRuleInput, title: string, hint: string) => (
    <Field>
      <FieldLabel htmlFor={`${id}-${key}`}>{title}</FieldLabel>
      <Input
        id={`${id}-${key}`}
        onChange={(event) => {
          // Read before the updater runs: React restores a controlled input's DOM value first.
          const value = event.target.value;
          setRule((prior) => ({ ...prior, [key]: value }));
        }}
        placeholder={hint}
        value={rule[key]}
      />
    </Field>
  );
  return (
    <>
      <Item render={<button onClick={show} type="button" />} size="sm">
        <ItemContent>
          <ItemTitle>{label}</ItemTitle>
          <ItemDescription>
            A tool or connector, and what a Bot does before using it.
          </ItemDescription>
        </ItemContent>
        <ItemActions>
          <IconChevronRight className="size-4 text-muted-foreground" />
        </ItemActions>
      </Item>
      <Dialog onOpenChange={(next) => (next ? show() : close())} open={open}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{label}</DialogTitle>
            <DialogDescription>
              Use * to match anything. A connector's tools start with its name,
              so {TOOL_PATTERN_EXAMPLE} means every Gmail tool. A target of
              *.example.com means every page on that site.
            </DialogDescription>
          </DialogHeader>
          <DialogBody className="mt-4">
            {/* The submit button is in the footer and reaches this form by id, so DialogBody stays a
                direct child of DialogContent and keeps scrolling. */}
            <form
              id={id}
              onSubmit={(event) => {
                event.preventDefault();
                // A failed save keeps the dialog and the draft, so the person can correct it.
                save.mutate(rule, { onSuccess: close });
              }}
            >
              <FieldGroup>
                {field(
                  "toolRef",
                  "Tool or connector",
                  `${TOOL_PATTERN_EXAMPLE}, computer_click, host/*`,
                )}
                {field("effect", "Kind of action", "* , write, read, delegate")}
                {field("scope", "Target", "*, a site, a folder, a Bot name")}
                {botField ? field("botId", "Bot", "* for every Bot") : null}
                <Field>
                  <FieldLabel htmlFor={`${id}-behaviour`}>Behaviour</FieldLabel>
                  <LabelSelect
                    id={`${id}-behaviour`}
                    labels={BEHAVIOUR_LABELS}
                    onChange={(behaviour) =>
                      setRule((prior) => ({ ...prior, behaviour }))
                    }
                    value={rule.behaviour}
                  />
                </Field>
              </FieldGroup>
            </form>
            {save.error ? (
              <p className="mt-4 text-destructive text-sm" role="alert">
                {failureSaid(save.error)}
              </p>
            ) : null}
          </DialogBody>
          <DialogFooter className="mt-4">
            <Button onClick={close} size="sm" variant="outline">
              Cancel
            </Button>
            <Button
              disabled={save.isPending || !rule.toolRef.trim()}
              form={id}
              size="sm"
              type="submit"
            >
              Save rule
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
