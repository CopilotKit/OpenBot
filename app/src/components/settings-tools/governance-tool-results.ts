/**
 * What the settings MCP's governance tools answer with (`manage_approval_rules`, `manage_boundaries`,
 * `check_what_if`, `search_activity`): the structured output each tool's schema describes, read
 * tolerantly. A field this app doesn't know is ignored, a row missing what a card needs is left out,
 * and a result that isn't one of these is undefined, so its card draws its fallback instead.
 *
 * Everything a card draws is in the result, so it reads the same live and after a reload, and makes
 * no second request.
 */

import type { ChangeLine } from "./admin-tool-results";
import { type CardBot, cardBotOf } from "./card-bot";

export type GovernanceScreen = { label: string; path: string };

/** Which way a change moves protection: the words for each are fixed (`protection-badge.tsx`). */
export type ProtectionDirection = "tightens" | "loosens" | "mixed";

export type Protection = {
  direction: ProtectionDirection;
  /** In plain sentences, the ones that loosen first. */
  reasons: string[];
};

/** The change fields every governance write's output carries, as the approval card is given them. */
export type GovernanceChange = {
  summary: string;
  changes: ChangeLine[];
  protection: Protection | null;
};

// ——— approval rules ———

export type RuleBehaviour = "allow" | "pre_approved" | "ask" | "hand_off";

export type ApprovalRuleRow = {
  id: string | null;
  name: string;
  behaviour: RuleBehaviour;
  behaviourWords: string;
  /** An organization rule seen from a person's own list: they can't change it. */
  locked: boolean;
};

export type ActionKindRow = {
  kind: string;
  title: string;
  policy: string;
  words: string;
};

export type ApprovalRulesResult = {
  kind: "approval_rules";
  scope: "mine" | "organization";
  action: string;
  rules: ApprovalRuleRow[];
  total: number | null;
  settings: {
    actionKinds: ActionKindRow[];
    enforceAutoReview: boolean;
    customRulesEnabled: boolean;
    hostCommandsCap: "ask" | "allow" | "never";
    /** Members' mode until they choose one. Null from a server without approval modes. */
    defaultMode: "manual" | "auto" | null;
    /** Whether members may use Auto. Null from a server without approval modes. */
    autoModeAvailable: boolean | null;
    /** Whether members may skip approvals. Null from a server without it. */
    skipApprovalsAvailable: boolean | null;
  } | null;
  /** Whether approvals are skipped in this conversation. Null when the result doesn't say. */
  skipping: boolean | null;
  /**
   * What the person set for single app actions (list_tool_permissions), or the one set
   * (set_tool_permission). Empty from an older server.
   */
  toolPermissions: ToolPermissionRow[];
  /** Undefined when the result doesn't say; null when there is none. */
  guidance: string | null | undefined;
  draft: {
    words: string;
    rules: ApprovalRuleRow[];
    summary: string | null;
    explanation: string | null;
    warning: string | null;
    checks: boolean;
    problem: string | null;
    protection: Protection | null;
    replay: {
      scanned: number;
      removedAsks: number;
      removedDenied: number;
      addedAsks: number;
    } | null;
  } | null;
  reading: {
    summary: string | null;
    explanation: string;
    ok: boolean;
    problem: string | null;
  } | null;
  /**
   * What the person allowed for a conversation (list_conversation_allows), or the one turned off
   * (remove_conversation_allow). Empty from an older server.
   */
  conversationAllows: ConversationAllowRow[];
  /** Whether `conversationAllows` is every conversation's, not only the one this is in. */
  everywhere: boolean;
  screens: GovernanceScreen[];
  change: GovernanceChange | null;
};

/** One app action and what the person set for it, as the app's page lists it. */
export type ToolPermissionRow = {
  /** The action as rules name it: `app/ACTION`. */
  tool: string;
  level: string;
  /** The level as the app's page names it ("Always ask"). */
  words: string;
};

/** An "Allow for this conversation" answer still in force, as its conversation's line says it. */
export type ConversationAllowRow = {
  id: string;
  /** "Send message on Slack". */
  action: string;
  conversation: {
    id: string;
    /** Its page (`/channel/{channelId}`), or null when it couldn't be read. */
    channelId: string | null;
    title: string | null;
    /** The conversation the tool was called in. */
    here: boolean;
  };
  botName: string | null;
  /** The Bot it lets act, with its seed and saved finish where the server sends them. */
  bot: CardBot | null;
  allowedAt: string | null;
};

// ——— boundaries ———

export type BoundaryRuleRow = {
  id: string | null;
  name: string;
  stops: string | null;
  effect: "deny" | "allow";
  rule: string;
};

export type StoppedRow = {
  when: string;
  what: string;
  /** The Bot's id: the card names it as Activity does. */
  bot: string;
  page: string | null;
  was: "allowed" | "refused";
  would: "allowed" | "refused";
};

export type Replay = {
  scanned: number;
  wouldRefuse: number;
  wouldAllow: number;
  changes: StoppedRow[];
};

export type NetworkRow = {
  scope: string;
  mode: string;
  modeWords: string;
  hosts: string[];
  hostCount: number;
  locked: boolean;
};

export type BoundariesResult = {
  kind: "boundaries";
  action: string;
  trial: boolean | null;
  rules: BoundaryRuleRow[] | null;
  network: NetworkRow[] | null;
  draft: {
    words: string;
    rule: BoundaryRuleRow | null;
    explanation: string | null;
    warning: string | null;
    compiles: boolean;
    problem: string | null;
    protection: Protection | null;
  } | null;
  networkDraft: {
    words: string;
    mode: string;
    hosts: string[];
    summary: string | null;
    explanation: string | null;
    warning: string | null;
    ok: boolean;
    problem: string | null;
  } | null;
  replay: Replay | null;
  screens: GovernanceScreen[];
  change: GovernanceChange | null;
};

// ——— what if ———

export type WhatIfVerdict =
  | "allows"
  | "refuses"
  | "asks"
  | "hands_off"
  | "trial";
export type WhatIfOutcome = "allowed" | "refused" | "asks" | "hands_off";

export type WhatIfLayerRow = {
  id: string;
  title: string;
  verdict: WhatIfVerdict;
  summary: string;
  basis: string | null;
  page: string | null;
  decides: boolean;
  unreached: boolean;
  caveat: string | null;
};

export type WhatIfCardResult = {
  kind: "what_if";
  question: string | null;
  understood: boolean;
  unclear: string | null;
  action: {
    bot: string | null;
    who: string | null;
    started: string;
    surface: "app" | "computer";
    app: string | null;
    tool: string | null;
    intent: string | null;
    host: string | null;
  } | null;
  outcome: WhatIfOutcome | null;
  headline: string | null;
  layers: WhatIfLayerRow[];
  notChecked: string[];
  recorded: { outcome: string; summary: string } | null;
  screens: GovernanceScreen[];
};

// ——— activity ———

export type ActivityEventRow = {
  id: string;
  when: string;
  what: string;
  outcome: "done" | "blocked" | "failed" | "other";
  bot: string | null;
  who: string | null;
  started: string;
  app: string | null;
  detail: string | null;
};

export type WorkRow = {
  title: string;
  status: string;
  when: string;
  needsYou: boolean;
};

export type BugReportRow = {
  number: number;
  status: string;
  whatHappened: string;
  reporter: string | null;
  when: string;
  files: number;
  link: string;
};

export type ActivityResult = {
  kind: "activity";
  action: "bot" | "trail" | "ask" | "bug_reports";
  bot: string | null;
  work: {
    inProgress: WorkRow[];
    scheduled: WorkRow[];
    onDemand: WorkRow[];
    completed: WorkRow[];
  } | null;
  events: ActivityEventRow[] | null;
  reading: string | null;
  unanswered: string | null;
  reports: BugReportRow[] | null;
  next: string | null;
  screens: GovernanceScreen[];
};

export type GovernanceResult =
  | ApprovalRulesResult
  | BoundariesResult
  | WhatIfCardResult
  | ActivityResult;

// ——— reading ———

type Loose = Record<string, unknown>;

const isObject = (value: unknown): value is Loose =>
  !!value && typeof value === "object" && !Array.isArray(value);

/** An object, or the JSON text of one, as a tool result arrives in the transcript. */
function objectOf(value: unknown): Loose | undefined {
  let parsed = value;
  if (typeof parsed === "string") {
    try {
      parsed = JSON.parse(parsed);
    } catch {
      return undefined;
    }
  }
  return isObject(parsed) ? parsed : undefined;
}

const text = (value: unknown): string | null =>
  typeof value === "string" ? value : null;
const number = (value: unknown): number =>
  typeof value === "number" && Number.isFinite(value) ? value : 0;
const strings = (value: unknown): string[] =>
  Array.isArray(value)
    ? value.filter((one): one is string => typeof one === "string")
    : [];

/** Each element `read` makes something of, the rest left out. */
function rows<T>(value: unknown, read: (row: Loose) => T | null): T[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((row) => {
    if (!isObject(row)) return [];
    const one = read(row);
    return one === null ? [] : [one];
  });
}

function screensOf(value: unknown): GovernanceScreen[] {
  return rows(value, (screen) =>
    typeof screen.label === "string" && typeof screen.path === "string"
      ? { label: screen.label, path: screen.path }
      : null,
  );
}

const DIRECTIONS = new Set<ProtectionDirection>([
  "tightens",
  "loosens",
  "mixed",
]);

/** Which way a change moves protection, when the value says so. */
export function protectionOf(value: unknown): Protection | null {
  if (!isObject(value)) return null;
  const direction = value.direction;
  if (
    typeof direction !== "string" ||
    !DIRECTIONS.has(direction as ProtectionDirection)
  )
    return null;
  return {
    direction: direction as ProtectionDirection,
    reasons: strings(value.reasons),
  };
}

/**
 * The sentence the server ends a summary with to say which way protection moves. The card says it
 * in its badge, so a title drawn from the summary leaves it off.
 */
const PROTECTION_SENTENCES = [
  " This loosens protection: Bots will do more without asking.",
  " This can loosen protection: read it before you allow it.",
  " This tightens protection.",
];

export function withoutProtectionSentence(summary: string): string {
  for (const sentence of PROTECTION_SENTENCES)
    if (summary.endsWith(sentence))
      return summary.slice(0, -sentence.length).trim();
  return summary.trim();
}

/**
 * Which way a change moves protection, from its `protection`, or, from a server that sent only the
 * summary, from the sentence the summary ends with (with no reasons to give).
 */
function protectionFromChange(parsed: Loose): Protection | null {
  const given = protectionOf(parsed.protection);
  if (given) return given;
  const summary = text(parsed.summary) ?? "";
  if (summary.endsWith(PROTECTION_SENTENCES[0] ?? ""))
    return { direction: "loosens", reasons: [] };
  if (summary.endsWith(PROTECTION_SENTENCES[1] ?? ""))
    return { direction: "mixed", reasons: [] };
  if (summary.endsWith(PROTECTION_SENTENCES[2] ?? ""))
    return { direction: "tightens", reasons: [] };
  return null;
}

/** A write's change, from its result or from the preview the approval card is given. */
export function governanceChangeOf(value: unknown): GovernanceChange | null {
  const parsed = objectOf(value);
  if (!parsed || typeof parsed.summary !== "string") return null;
  return {
    summary: parsed.summary,
    changes: rows(parsed.changes, (line) =>
      typeof line.label === "string"
        ? {
            label: line.label,
            before: text(line.before),
            after: text(line.after),
          }
        : null,
    ),
    protection: protectionFromChange(parsed),
  };
}

const BEHAVIOURS = new Set<RuleBehaviour>([
  "allow",
  "pre_approved",
  "ask",
  "hand_off",
]);

function approvalRuleOf(row: Loose): ApprovalRuleRow | null {
  if (typeof row.name !== "string") return null;
  const behaviour = BEHAVIOURS.has(row.behaviour as RuleBehaviour)
    ? (row.behaviour as RuleBehaviour)
    : "ask";
  return {
    id: text(row.id),
    name: row.name,
    behaviour,
    behaviourWords: text(row.behaviourWords) ?? "",
    locked: row.locked === true,
  };
}

function boundaryRuleOf(row: Loose): BoundaryRuleRow | null {
  if (typeof row.name !== "string") return null;
  return {
    id: text(row.id),
    name: row.name,
    stops: text(row.stops),
    effect: row.effect === "allow" ? "allow" : "deny",
    rule: text(row.rule) ?? "",
  };
}

function replayOf(value: unknown): Replay | null {
  if (!isObject(value)) return null;
  return {
    scanned: number(value.scanned),
    wouldRefuse: number(value.wouldRefuse),
    wouldAllow: number(value.wouldAllow),
    changes: rows(value.changes, (row) =>
      typeof row.when === "string" && typeof row.what === "string"
        ? {
            when: row.when,
            what: row.what,
            bot: text(row.bot) ?? "",
            page: text(row.page),
            was: row.was === "refused" ? "refused" : "allowed",
            would: row.would === "refused" ? "refused" : "allowed",
          }
        : null,
    ),
  };
}

function approvalRulesOf(parsed: Loose): ApprovalRulesResult {
  const settings = isObject(parsed.settings) ? parsed.settings : null;
  const draft = isObject(parsed.draft) ? parsed.draft : null;
  const reading = isObject(parsed.reading) ? parsed.reading : null;
  const replay = draft && isObject(draft.replay) ? draft.replay : null;
  const cap = settings?.hostCommandsCap;
  return {
    kind: "approval_rules",
    scope: parsed.scope === "organization" ? "organization" : "mine",
    action: text(parsed.action) ?? "list",
    rules: rows(parsed.rules, approvalRuleOf),
    total: typeof parsed.total === "number" ? parsed.total : null,
    settings: settings
      ? {
          actionKinds: rows(settings.actionKinds, (row) =>
            typeof row.title === "string"
              ? {
                  kind: text(row.kind) ?? row.title,
                  title: row.title,
                  policy: text(row.policy) ?? "open",
                  words: text(row.words) ?? "",
                }
              : null,
          ),
          enforceAutoReview: settings.enforceAutoReview === true,
          customRulesEnabled: settings.customRulesEnabled === true,
          hostCommandsCap: cap === "allow" || cap === "never" ? cap : "ask",
          defaultMode:
            settings.defaultMode === undefined
              ? null
              : settings.defaultMode === "auto"
                ? "auto"
                : "manual",
          autoModeAvailable:
            typeof settings.autoModeAvailable === "boolean"
              ? settings.autoModeAvailable
              : null,
          skipApprovalsAvailable:
            typeof settings.skipApprovalsAvailable === "boolean"
              ? settings.skipApprovalsAvailable
              : null,
        }
      : null,
    skipping:
      isObject(parsed.skipApprovals) &&
      typeof parsed.skipApprovals.on === "boolean"
        ? parsed.skipApprovals.on
        : null,
    toolPermissions: rows(parsed.toolPermissions, (row) =>
      typeof row.tool === "string"
        ? {
            tool: row.tool,
            level: text(row.level) ?? "needs_approval",
            words: text(row.words) ?? "",
          }
        : null,
    ),
    guidance: parsed.guidance === undefined ? undefined : text(parsed.guidance),
    draft: draft
      ? {
          words: text(draft.words) ?? "",
          rules: rows(draft.rules, approvalRuleOf),
          summary: text(draft.summary),
          explanation: text(draft.explanation),
          warning: text(draft.warning),
          checks: draft.checks === true,
          problem: text(draft.problem),
          protection: protectionOf(draft.protection),
          replay: replay
            ? {
                scanned: number(replay.scanned),
                removedAsks: number(replay.removedAsks),
                removedDenied: number(replay.removedDenied),
                addedAsks: number(replay.addedAsks),
              }
            : null,
        }
      : null,
    reading: reading
      ? {
          summary: text(reading.summary),
          explanation: text(reading.explanation) ?? "",
          ok: reading.ok === true,
          problem: text(reading.problem),
        }
      : null,
    conversationAllows: rows(parsed.conversationAllows, conversationAllowOf),
    everywhere: parsed.everywhere === true,
    screens: screensOf(parsed.screens),
    change: governanceChangeOf(parsed),
  };
}

function conversationAllowOf(row: Loose): ConversationAllowRow | null {
  const conversation = isObject(row.conversation) ? row.conversation : null;
  const bot = isObject(row.bot) ? row.bot : null;
  if (
    typeof row.id !== "string" ||
    typeof row.action !== "string" ||
    !conversation
  )
    return null;
  return {
    id: row.id,
    action: row.action,
    conversation: {
      id: text(conversation.id) ?? "",
      channelId: text(conversation.channelId),
      title: text(conversation.title),
      here: conversation.here === true,
    },
    botName: bot ? text(bot.name) : null,
    bot: (bot && text(bot.name) ? cardBotOf(bot) : undefined) ?? null,
    allowedAt: text(row.allowedAt),
  };
}

function boundariesOf(parsed: Loose): BoundariesResult {
  const draft = isObject(parsed.draft) ? parsed.draft : null;
  const network = isObject(parsed.networkDraft) ? parsed.networkDraft : null;
  return {
    kind: "boundaries",
    action: text(parsed.action) ?? "list",
    trial: typeof parsed.trial === "boolean" ? parsed.trial : null,
    rules: Array.isArray(parsed.rules)
      ? rows(parsed.rules, boundaryRuleOf)
      : null,
    network: Array.isArray(parsed.network)
      ? rows(parsed.network, (row) =>
          typeof row.scope === "string"
            ? {
                scope: row.scope,
                mode: text(row.mode) ?? "",
                modeWords: text(row.modeWords) ?? "",
                hosts: strings(row.hosts),
                hostCount: number(row.hostCount),
                locked: row.locked === true,
              }
            : null,
        )
      : null,
    draft: draft
      ? {
          words: text(draft.words) ?? "",
          rule: isObject(draft.rule) ? boundaryRuleOf(draft.rule) : null,
          explanation: text(draft.explanation),
          warning: text(draft.warning),
          compiles: draft.compiles === true,
          problem: text(draft.problem),
          protection: protectionOf(draft.protection),
        }
      : null,
    networkDraft: network
      ? {
          words: text(network.words) ?? "",
          mode: text(network.mode) ?? "",
          hosts: strings(network.hosts),
          summary: text(network.summary),
          explanation: text(network.explanation),
          warning: text(network.warning),
          ok: network.ok === true,
          problem: text(network.problem),
        }
      : null,
    replay: replayOf(parsed.replay),
    screens: screensOf(parsed.screens),
    change: governanceChangeOf(parsed),
  };
}

const VERDICTS = new Set<WhatIfVerdict>([
  "allows",
  "refuses",
  "asks",
  "hands_off",
  "trial",
]);
const OUTCOMES = new Set<WhatIfOutcome>([
  "allowed",
  "refused",
  "asks",
  "hands_off",
]);

function whatIfOf(parsed: Loose): WhatIfCardResult {
  const action = isObject(parsed.action) ? parsed.action : null;
  const recorded = isObject(parsed.recorded) ? parsed.recorded : null;
  return {
    kind: "what_if",
    question: text(parsed.question),
    understood: parsed.understood !== false,
    unclear: text(parsed.unclear),
    action: action
      ? {
          bot: text(action.bot),
          who: text(action.who),
          started: text(action.started) ?? "",
          surface: action.surface === "computer" ? "computer" : "app",
          app: text(action.app),
          tool: text(action.tool),
          intent: text(action.intent),
          host: text(action.host),
        }
      : null,
    outcome: OUTCOMES.has(parsed.outcome as WhatIfOutcome)
      ? (parsed.outcome as WhatIfOutcome)
      : null,
    headline: text(parsed.headline),
    layers: rows(parsed.layers, (layer) =>
      typeof layer.title === "string" &&
      VERDICTS.has(layer.verdict as WhatIfVerdict)
        ? {
            id: text(layer.id) ?? layer.title,
            title: layer.title,
            verdict: layer.verdict as WhatIfVerdict,
            summary: text(layer.summary) ?? "",
            basis: text(layer.basis),
            page: text(layer.page),
            decides: layer.decides === true,
            unreached: layer.unreached === true,
            caveat: text(layer.caveat),
          }
        : null,
    ),
    notChecked: strings(parsed.notChecked),
    recorded:
      recorded &&
      typeof recorded.outcome === "string" &&
      typeof recorded.summary === "string"
        ? { outcome: recorded.outcome, summary: recorded.summary }
        : null,
    screens: screensOf(parsed.screens),
  };
}

const ACTIVITY_ACTIONS = new Set(["bot", "trail", "ask", "bug_reports"]);
const EVENT_OUTCOMES = new Set(["done", "blocked", "failed", "other"]);

function workOf(value: unknown): WorkRow[] {
  return rows(value, (row) =>
    typeof row.title === "string"
      ? {
          title: row.title,
          status: text(row.status) ?? "",
          when: text(row.when) ?? "",
          needsYou: row.needsYou === true,
        }
      : null,
  );
}

function activityOf(parsed: Loose): ActivityResult | undefined {
  const action = parsed.action;
  if (typeof action !== "string" || !ACTIVITY_ACTIONS.has(action))
    return undefined;
  const work = isObject(parsed.work) ? parsed.work : null;
  return {
    kind: "activity",
    action: action as ActivityResult["action"],
    bot: text(parsed.bot),
    work: work
      ? {
          inProgress: workOf(work.inProgress),
          scheduled: workOf(work.scheduled),
          onDemand: workOf(work.onDemand),
          completed: workOf(work.completed),
        }
      : null,
    events: Array.isArray(parsed.events)
      ? rows(parsed.events, (row) =>
          typeof row.what === "string" && typeof row.when === "string"
            ? {
                id: text(row.id) ?? `${row.when}:${row.what}`,
                when: row.when,
                what: row.what,
                outcome: EVENT_OUTCOMES.has(row.outcome as string)
                  ? (row.outcome as ActivityEventRow["outcome"])
                  : "other",
                bot: text(row.bot),
                who: text(row.who),
                started: text(row.started) ?? "",
                app: text(row.app),
                detail: text(row.detail),
              }
            : null,
        )
      : null,
    reading: text(parsed.reading),
    unanswered: text(parsed.unanswered),
    reports: Array.isArray(parsed.reports)
      ? rows(parsed.reports, (row) =>
          typeof row.number === "number" && typeof row.link === "string"
            ? {
                number: row.number,
                status: text(row.status) ?? "received",
                whatHappened: text(row.whatHappened) ?? "",
                reporter: text(row.reporter),
                when: text(row.when) ?? "",
                files: number(row.files),
                link: row.link,
              }
            : null,
        )
      : null,
    next: text(parsed.next),
    screens: screensOf(parsed.screens),
  };
}

/**
 * The result, when `value` is one of the governance tools': an object, or the JSON text of one, as a
 * tool result arrives in the transcript. Anything else is undefined.
 */
export function governanceResultOf(
  value: unknown,
): GovernanceResult | undefined {
  const parsed = objectOf(value);
  if (!parsed) return undefined;
  switch (parsed.kind) {
    case "approval_rules":
      return approvalRulesOf(parsed);
    case "boundaries":
      return boundariesOf(parsed);
    case "what_if":
      return whatIfOf(parsed);
    case "activity":
      return activityOf(parsed);
    default:
      return undefined;
  }
}
