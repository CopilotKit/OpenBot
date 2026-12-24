import {
  IconDeviceDesktop,
  IconEyeCheck,
  IconNetwork,
  IconPlug,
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
import { useBotNames } from "@/lib/agents/bot-names";
import { cn } from "@/lib/utils";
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
  WarningLine,
  whenWords,
} from "./governance-card-parts";
import type {
  BoundariesResult,
  BoundaryRuleRow,
  GovernanceChange,
  NetworkRow,
  Replay,
  StoppedRow,
} from "./governance-tool-results";
import { ProtectionNotice } from "./protection-badge";
import type { SettingsToolCallState } from "./registry";

/**
 * `manage_boundaries`: the actions no Bot may take, trial mode, and where Bot computers may connect,
 * as Admin's Boundaries and Computers screens show them. A rule drafted from words shows what it
 * would have stopped, as a rule's own page shows what it recently stopped: the counts, then the
 * newest actions, each in Activity's words.
 */

const READS = new Set([
  "list",
  "add_from_words",
  "replay",
  "network_from_words",
]);

/** A network mode as Computers' Network section names it. */
const MODE_WORDS: Record<string, string> = {
  allow_all: "Allow all network access",
  defaults_plus_allowlist: "Defaults plus organization allowlist",
  allowlist_only: "Organization allowlist only",
};

/** What a write is called before there is a result to name it. */
function askedTitle(asked: Record<string, unknown>): string {
  switch (asked.action) {
    case "add":
      return "Add a boundary";
    case "remove":
      return "Remove a boundary";
    case "trial_mode":
      return asked.mode === "trial"
        ? "Turn on trial mode"
        : asked.mode === "enforce"
          ? "Turn off trial mode"
          : "Change trial mode";
    case "network_policy":
      return "Change where Bot computers can connect";
    default:
      return "Change boundaries";
  }
}

/** One boundary as the Boundaries list draws it: its name, and what it stops in words or as written. */
function ruleRow(rule: BoundaryRuleRow, index: number): KeyedRow {
  return {
    key: rule.id ?? `draft-${index}`,
    row: (
      <Item data-boundary={rule.effect} size="sm">
        <ItemContent className="min-w-0">
          <ItemTitle className="line-clamp-2 w-auto wrap-anywhere">
            {rule.name}
          </ItemTitle>
          {rule.stops ? (
            <ItemDescription>{rule.stops}</ItemDescription>
          ) : rule.rule ? (
            <ItemDescription className="line-clamp-2 font-mono text-xs wrap-anywhere">
              {rule.rule}
            </ItemDescription>
          ) : null}
        </ItemContent>
      </Item>
    ),
  };
}

/** Trial mode as the Boundaries screen's How rules apply says it. */
function trialRow(trial: boolean): KeyedRow {
  return {
    key: "trial",
    row: (
      <Item data-setting="Trial mode" size="sm">
        <ItemContent className="min-w-0">
          <ItemTitle>Trial mode</ItemTitle>
          <ItemDescription className="line-clamp-none">
            {trial
              ? "On. A matching action goes ahead and is recorded in Activity, so you can see what a rule catches before it stops anything."
              : "Off. A matching action is stopped, and the Bot is told which rule stopped it."}
          </ItemDescription>
        </ItemContent>
        <ItemActions className="self-start">
          <Switch
            aria-label="Trial mode"
            checked={trial}
            className="pointer-events-none"
            readOnly
            size="sm"
            tabIndex={-1}
          />
        </ItemActions>
      </Item>
    ),
  };
}

/** A network policy as Computers' Network section lists it: whose, its mode, its count, locked. */
function networkRow(policy: NetworkRow): KeyedRow {
  const count = policy.hostCount || policy.hosts.length;
  const summary = [
    policy.modeWords,
    counted(count, "rule"),
    policy.locked ? "locked" : null,
  ]
    .filter(Boolean)
    .join(" · ");
  return {
    key: policy.scope,
    row: (
      <Item data-network={policy.scope} size="sm">
        <ItemContent className="min-w-0">
          <ItemTitle className="line-clamp-2 w-auto">
            {policy.scope === "Organization"
              ? "Organization"
              : `Team: ${policy.scope}`}
          </ItemTitle>
          <ItemDescription>{summary}</ItemDescription>
          {policy.hosts.length > 0 ? (
            <ItemDescription className="font-mono text-xs wrap-anywhere">
              {policy.hosts.join(", ")}
            </ItemDescription>
          ) : null}
        </ItemContent>
      </Item>
    ),
  };
}

/** A page's site, as Activity names where an action was: "payroll.northwind.example". */
function siteOf(page: string): string {
  try {
    return new URL(page).host || page;
  } catch {
    return page;
  }
}

/** One replayed action: where it acted, what it was, the Bot and when, and what the rule does to it. */
function StoppedItem({
  change,
  botName,
}: {
  change: StoppedRow;
  botName: (id: string) => string;
}) {
  const stopped = change.would === "refused";
  const bot = change.bot ? botName(change.bot) : "";
  return (
    <Item data-stopped={change.would} size="sm">
      <ItemMedia
        aria-label={change.page ? "Computer action" : "Connector call"}
        className="translate-y-0.5 self-start"
        role="img"
        variant="icon"
      >
        {change.page ? <IconDeviceDesktop /> : <IconPlug />}
      </ItemMedia>
      <ItemContent className="min-w-0">
        <ItemTitle className="line-clamp-2 w-auto wrap-anywhere">
          {change.what}
        </ItemTitle>
        {/* As a rule's Recently stopped draws it: the site, then the Bot and when. */}
        {change.page ? (
          <div className="line-clamp-1 text-muted-foreground text-xs wrap-anywhere">
            {siteOf(change.page)}
          </div>
        ) : null}
        <div className="text-muted-foreground text-xs">
          {[bot, whenWords(change.when)].filter(Boolean).join(" · ")}
        </div>
      </ItemContent>
      <ItemActions className="self-start">
        <span
          className={cn(
            "font-medium text-sm",
            stopped ? "text-destructive" : "text-success",
          )}
        >
          {stopped ? "Stopped" : "Allowed"}
        </span>
      </ItemActions>
    </Item>
  );
}

/**
 * What a rule would have done to recent actions: one sentence of counts, then the newest of them.
 * `removing` reads it as what taking a rule away lets through.
 */
function ReplayView({
  replay,
  removing,
}: {
  replay: Replay;
  removing: boolean;
}) {
  const botName = useBotNames();
  const count = removing ? replay.wouldAllow : replay.wouldRefuse;
  const said =
    replay.scanned === 0
      ? "No recorded actions yet. What this rule stops will show here once Bots have acted."
      : removing
        ? `Without it, ${count} of the last ${counted(replay.scanned, "recorded action")} would have gone ahead.`
        : count === 0
          ? `It would have stopped none of the last ${counted(replay.scanned, "recorded action")}.`
          : `It would have stopped ${count} of the last ${counted(replay.scanned, "recorded action")}.`;
  const shown = replay.changes.slice(0, 10);
  const total = replay.wouldAllow + replay.wouldRefuse;
  return (
    <div className="space-y-2" data-replay>
      <p className="text-muted-foreground text-sm">{said}</p>
      {shown.length > 0 ? (
        <RowGroup
          after={
            total > shown.length
              ? `Showing the newest ${shown.length} of ${total}.`
              : undefined
          }
          label={
            removing
              ? "What would have gone ahead"
              : "What it would have stopped"
          }
          rows={shown.map((change, index) => ({
            key: `${change.when}-${index}`,
            row: <StoppedItem botName={botName} change={change} />,
          }))}
        />
      ) : null}
    </div>
  );
}

/** The boundaries, trial mode and network policies, as the Boundaries and Computers screens list them. */
function BoundariesList({ result }: { result: BoundariesResult }) {
  return (
    <>
      {result.rules ? (
        result.rules.length > 0 ? (
          <RowGroup
            label="Bots may never"
            rows={result.rules
              .filter((rule) => rule.effect === "deny")
              .map(ruleRow)}
          />
        ) : (
          <p className="text-muted-foreground text-sm">
            No rules yet. Bots can do anything their own permissions allow.
          </p>
        )
      ) : null}
      {result.rules?.some((rule) => rule.effect === "allow") ? (
        <RowGroup
          label="Allowed"
          rows={result.rules
            .filter((rule) => rule.effect === "allow")
            .map(ruleRow)}
        />
      ) : null}
      {result.trial !== null ? (
        <RowGroup label="How rules apply" rows={[trialRow(result.trial)]} />
      ) : null}
      {result.network && result.network.length > 0 ? (
        <RowGroup label="Network" rows={result.network.map(networkRow)} />
      ) : null}
    </>
  );
}

/** A boundary drafted from words, not saved yet: the rule, what it does, and what it would have stopped. */
function Draft({ result }: { result: BoundariesResult }) {
  const draft = result.draft;
  return (
    <>
      {draft ? (
        <>
          <ProtectionNotice protection={draft.protection} />
          <FromWords words={draft.words} />
          {draft.rule ? (
            <RowGroup label="Drafted rule" rows={[ruleRow(draft.rule, 0)]} />
          ) : null}
          {draft.explanation ? (
            <p className="break-words text-sm">{draft.explanation}</p>
          ) : null}
          {draft.warning ? <WarningLine>{draft.warning}</WarningLine> : null}
          {draft.problem ? <ProblemLine>{draft.problem}</ProblemLine> : null}
        </>
      ) : null}
      {result.replay ? (
        <ReplayView removing={false} replay={result.replay} />
      ) : null}
    </>
  );
}

/** Where Bot computers may connect, drafted from words and not saved yet. */
function NetworkDraft({
  draft,
}: {
  draft: NonNullable<BoundariesResult["networkDraft"]>;
}) {
  return (
    <>
      <FromWords words={draft.words} />
      {draft.summary ? (
        <p className="break-words font-medium text-sm">{draft.summary}</p>
      ) : null}
      <RowGroup
        label="Network"
        rows={[
          networkRow({
            scope: "Organization",
            mode: draft.mode,
            modeWords: MODE_WORDS[draft.mode] ?? draft.mode,
            hosts: draft.hosts,
            hostCount: draft.hosts.length,
            locked: false,
          }),
        ]}
      />
      {draft.explanation ? (
        <p className="break-words text-sm">{draft.explanation}</p>
      ) : null}
      {draft.warning ? <WarningLine>{draft.warning}</WarningLine> : null}
      {draft.problem ? <ProblemLine>{draft.problem}</ProblemLine> : null}
    </>
  );
}

export function BoundariesCard({
  result,
  asked,
  state,
  message,
}: {
  result?: BoundariesResult;
  asked: Record<string, unknown>;
  state: SettingsToolCallState;
  message?: string;
}) {
  const action =
    result?.action ??
    (typeof asked.action === "string" ? asked.action : "list");
  const network =
    action === "network_policy" || action === "network_from_words";
  const caption = network ? "Admin · Computers" : "Admin · Boundaries";
  const icon = network
    ? IconNetwork
    : action === "trial_mode"
      ? IconEyeCheck
      : IconShieldCheck;

  if (READS.has(action)) {
    const title =
      action === "add_from_words"
        ? (result?.draft?.rule?.name ?? "A boundary from your words")
        : action === "replay"
          ? asked.ruleId
            ? "What removing this boundary would change"
            : "What this boundary would change"
          : action === "network_from_words"
            ? "Where Bot computers can connect"
            : "Boundaries";
    return (
      <GovernanceReadCard
        caption={action === "list" ? caption : `${caption} · Not saved yet`}
        icon={icon}
        reason={message}
        screens={result?.screens}
        state={state}
        title={title}
        wrapTitle
      >
        {result ? (
          action === "list" ? (
            <BoundariesList result={result} />
          ) : action === "network_from_words" ? (
            result.networkDraft ? (
              <NetworkDraft draft={result.networkDraft} />
            ) : null
          ) : action === "replay" ? (
            result.replay ? (
              <ReplayView
                removing={Boolean(asked.ruleId)}
                replay={result.replay}
              />
            ) : (
              <p className="text-muted-foreground text-sm">
                OpenBot couldn't replay recent actions here.
              </p>
            )
          ) : (
            <Draft result={result} />
          )
        ) : null}
      </GovernanceReadCard>
    );
  }

  return (
    <GovernanceChangeCard
      caption={caption}
      change={result?.change ?? null}
      icon={icon}
      message={message}
      screens={result?.screens}
      state={state as AdminCardState}
      title={askedTitle(asked)}
    >
      {state === "done" && result?.replay ? (
        <ReplayView removing={action === "remove"} replay={result.replay} />
      ) : null}
    </GovernanceChangeCard>
  );
}

/** The approval card's body while a boundary change waits: which way it moves protection, first. */
export function BoundariesApproval({
  change,
  asked,
}: {
  change: GovernanceChange;
  asked: Record<string, unknown>;
}) {
  const network = asked.action === "network_policy";
  return (
    <div className="space-y-3">
      <GovernanceChangeDetails
        change={change}
        headline
        icon={
          network
            ? IconNetwork
            : asked.action === "trial_mode"
              ? IconEyeCheck
              : IconShieldCheck
        }
        made={false}
      />
      {typeof asked.words === "string" ? (
        <FromWords words={asked.words} />
      ) : null}
    </div>
  );
}
