/**
 * What `get_bot_audit_log` answers, as its card reads it: a page of a Bot's audit log, each entry
 * already in the prototype's words ("replied in Maya Chen's conversation"), or one run's trace, its
 * steps with their timings and tokens. The server's shape, read leniently: anything missing or of the
 * wrong kind is left out, never a crash in the conversation. Nothing anybody wrote is in either.
 */

export type BotAuditLine = {
  id: string;
  kind: string;
  at: string;
  who: string;
  /** The person's id where a person did it, so the card says "You" to them. */
  whoId: string | null;
  what: string;
  runId: string | null;
  shared: boolean;
};

export type BotAuditTraceStep = {
  /** The step's place in the run, as a key: the answer's steps come in the run's order. */
  key: string;
  kind: string;
  title: string;
  offsetMs: number;
  durationMs: number | null;
  status: string;
  tokens: number | null;
};

export type BotAuditTrace = {
  runId: string;
  botName: string;
  startedBy: string;
  who: string | null;
  /** The person's id where a person started it, so the card says "You" to them. */
  whoId: string | null;
  shared: boolean;
  startedAt: string;
  durationMs: number | null;
  ending: string | null;
  totals: {
    tokens: number;
    estimatedUsd: number | null;
    modelCalls: number;
    toolCalls: number;
    skills: number;
    codeRuns: number;
  };
  steps: BotAuditTraceStep[];
  toolSteps: string;
};

export type BotAuditResult = {
  kind: "bot_audit_log";
  action: "list" | "trace";
  botId: string;
  log: {
    entries: BotAuditLine[];
    total: number;
    totalIsAtLeast: boolean;
    more: boolean;
  } | null;
  trace: BotAuditTrace | null;
  notes: string[];
  screens: { label: string; path: string }[];
};

type Loose = Record<string, unknown>;

const isObject = (value: unknown): value is Loose =>
  !!value && typeof value === "object" && !Array.isArray(value);
const text = (value: unknown): string | null =>
  typeof value === "string" ? value : null;
const number = (value: unknown): number =>
  typeof value === "number" && Number.isFinite(value) ? Math.max(0, value) : 0;
const orNull = (value: unknown): number | null =>
  typeof value === "number" && Number.isFinite(value) ? value : null;
const objectOf = (value: unknown): Loose => (isObject(value) ? value : {});

function rows<T>(value: unknown, read: (row: Loose) => T | null): T[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((row) => {
    if (!isObject(row)) return [];
    const one = read(row);
    return one === null ? [] : [one];
  });
}

function logOf(value: unknown): BotAuditResult["log"] {
  if (!isObject(value)) return null;
  return {
    entries: rows(value.entries, (entry) => {
      const id = text(entry.id);
      const who = text(entry.who);
      const what = text(entry.what);
      const at = text(entry.at);
      return id && who && what && at
        ? {
            id,
            kind: text(entry.kind) ?? "change",
            at,
            who,
            whoId: text(entry.whoId),
            what,
            runId: text(entry.runId),
            shared: entry.shared === true,
          }
        : null;
    }),
    total: number(value.total),
    totalIsAtLeast: value.totalIsAtLeast === true,
    more: typeof value.nextCursor === "string" && value.nextCursor.length > 0,
  };
}

function traceOf(value: unknown): BotAuditResult["trace"] {
  if (!isObject(value)) return null;
  const runId = text(value.runId);
  const startedAt = text(value.startedAt);
  if (!runId || !startedAt) return null;
  const totals = objectOf(value.totals);
  return {
    runId,
    botName: text(value.botName) ?? "",
    startedBy: text(value.startedBy) ?? "person",
    who: text(value.who),
    whoId: text(value.whoId),
    shared: value.shared === true,
    startedAt,
    durationMs: orNull(value.durationMs),
    ending: text(value.ending),
    totals: {
      tokens: number(totals.tokens),
      estimatedUsd: orNull(totals.estimatedUsd),
      modelCalls: number(totals.modelCalls),
      toolCalls: number(totals.toolCalls),
      skills: number(totals.skills),
      codeRuns: number(totals.codeRuns),
    },
    steps: rows(value.steps, (step) => {
      const kind = text(step.kind);
      const title = text(step.title);
      return kind && title !== null
        ? {
            key: `${kind}-${number(step.offsetMs)}-${title}`,
            kind,
            title,
            offsetMs: number(step.offsetMs),
            durationMs: orNull(step.durationMs),
            status: text(step.status) ?? "ok",
            tokens: orNull(step.tokens),
          }
        : null;
    }),
    toolSteps: text(value.toolSteps) ?? "complete",
  };
}

/** The answer, when `value` is `get_bot_audit_log`'s: an object, or the JSON text of one. */
export function botAuditResultOf(value: unknown): BotAuditResult | undefined {
  let parsed = value;
  if (typeof parsed === "string") {
    try {
      parsed = JSON.parse(parsed);
    } catch {
      return undefined;
    }
  }
  if (!isObject(parsed) || parsed.kind !== "bot_audit_log") return undefined;
  const action =
    parsed.action === "list" || parsed.action === "trace"
      ? parsed.action
      : null;
  const botId = text(parsed.botId);
  if (!action || !botId) return undefined;
  const log = action === "list" ? logOf(parsed.log) : null;
  const trace = action === "trace" ? traceOf(parsed.trace) : null;
  if (!log && !trace) return undefined;
  return {
    kind: "bot_audit_log",
    action,
    botId,
    log,
    trace,
    notes: Array.isArray(parsed.notes)
      ? parsed.notes.filter((note): note is string => typeof note === "string")
      : [],
    screens: rows(parsed.screens, (screen) =>
      typeof screen.label === "string" && typeof screen.path === "string"
        ? { label: screen.label, path: screen.path }
        : null,
    ),
  };
}
