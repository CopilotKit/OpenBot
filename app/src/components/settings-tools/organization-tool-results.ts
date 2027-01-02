import {
  type AdminScreen,
  type ChangeLine,
  type ChangeView,
  changeViewOf,
} from "./admin-tool-results";

/**
 * What the settings MCP's organization tools answer with (`manage_app_for_org`,
 * `manage_organization`): a list read (requests, components, AI connections, keys, computers, the
 * setup check), or a change made, which also carries what changed and who it reaches.
 *
 * Everything a card draws is in it, so the card reads the same live and after a reload, and asks the
 * server nothing more. Read tolerantly: a field this app doesn't know is ignored, a row missing what
 * a card needs is left out, and an output that isn't one of these is not drawn as one.
 */

const isObject = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === "object" && !Array.isArray(value);

/** An object, or the JSON text of one, as a tool result arrives in the transcript. */
function objectOf(value: unknown): Record<string, unknown> | undefined {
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

const text = (value: unknown): string | undefined =>
  typeof value === "string" ? value : undefined;

/** The rows of a list that have what a card needs, each read by `read`. */
function rowsOf<T>(
  value: unknown,
  read: (row: Record<string, unknown>) => T | undefined,
): T[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((row) => {
    if (!isObject(row)) return [];
    const one = read(row);
    return one === undefined ? [] : [one];
  });
}

function screensOf(value: unknown): AdminScreen[] {
  return rowsOf(value, (row) =>
    typeof row.label === "string" &&
    typeof row.path === "string" &&
    row.path.startsWith("/")
      ? { label: row.label, path: row.path }
      : undefined,
  );
}

/* ------------------------------------------------------------------------------------------------
 * manage_app_for_org
 * --------------------------------------------------------------------------------------------- */

export const APP_READS = new Set(["requests", "components"]);

export type OrgApp = { id: string; title: string; logo: string | null };

export type AppRequest = {
  id: string;
  /** What it asks for, as Apps says it: "Give Gmail to Scout". */
  asked: string;
  app: string;
  bot: string | null;
  kind: string;
  /** Who asked, by name or address. "You", for the person's own. */
  requestedBy: string;
  mine: boolean;
  urgent: boolean;
  note: string | null;
  /** When they asked, as an ISO time. Null from a server that doesn't say. */
  createdAt: string | null;
};

export type OrgComponent = {
  name: string;
  title: string;
  kind: string;
  published: boolean;
  hasUnpublishedChanges: boolean | null;
  /** How many Bots are held back from displaying it. */
  withheldFrom: number;
};

/** The code a component puts in front of people, as Playground's fields name it. */
export type ComponentCode = { html: string; css: string; javascript: string };

export type AppForOrgResult = {
  kind: "app_for_org";
  action: string;
  organization: string;
  app?: OrgApp;
  requests: AppRequest[];
  components: OrgComponent[];
  component?: OrgComponent;
  /** turn_off: the Bots that lose the app's tools, by name (at most 12), and how many in all. */
  bots?: { names: string[]; count: number };
  code?: ComponentCode;
  /** team_grants: the teams that have the app once it's done, by name. */
  teams?: string[];
  screens: AdminScreen[];
  /** What changed and who it reaches: a write's. A list has none. */
  change?: ChangeView;
};

function appOf(value: unknown): OrgApp | undefined {
  if (!isObject(value) || typeof value.title !== "string") return undefined;
  return {
    id: text(value.id) ?? value.title,
    title: value.title,
    logo: text(value.logo) ?? null,
  };
}

function requestOf(row: Record<string, unknown>): AppRequest | undefined {
  if (typeof row.id !== "string" || typeof row.asked !== "string")
    return undefined;
  return {
    id: row.id,
    asked: row.asked,
    app: text(row.app) ?? "",
    bot: text(row.bot) ?? null,
    kind: text(row.kind) ?? "",
    requestedBy: text(row.requestedBy) ?? "Somebody",
    mine: row.mine === true,
    urgent: row.urgent === true,
    note: text(row.note)?.trim() || null,
    createdAt:
      typeof row.createdAt === "string" &&
      !Number.isNaN(Date.parse(row.createdAt))
        ? row.createdAt
        : null,
  };
}

function componentOf(row: unknown): OrgComponent | undefined {
  if (!isObject(row) || typeof row.name !== "string") return undefined;
  return {
    name: row.name,
    title: text(row.title) || row.name,
    kind: text(row.kind) ?? "",
    published: row.published === true,
    hasUnpublishedChanges:
      typeof row.hasUnpublishedChanges === "boolean"
        ? row.hasUnpublishedChanges
        : null,
    withheldFrom:
      typeof row.withheldFrom === "number" && row.withheldFrom > 0
        ? row.withheldFrom
        : 0,
  };
}

/** Code as the output carries it, or undefined when it carries none. */
export function codeOf(value: unknown): ComponentCode | undefined {
  if (!isObject(value)) return undefined;
  const code = {
    html: text(value.html) ?? "",
    css: text(value.css) ?? "",
    javascript: text(value.javascript) ?? text(value.jsFunctions) ?? "",
  };
  return code.html || code.css || code.javascript ? code : undefined;
}

function botsOf(value: unknown): AppForOrgResult["bots"] {
  if (!isObject(value) || !Array.isArray(value.names)) return undefined;
  const names = value.names.filter(
    (name): name is string => typeof name === "string" && name.trim() !== "",
  );
  return {
    names,
    count:
      typeof value.count === "number"
        ? Math.max(value.count, names.length)
        : names.length,
  };
}

/** `manage_app_for_org`'s output, when `value` is one: an object, or its JSON text. */
export function appForOrgResultOf(value: unknown): AppForOrgResult | undefined {
  const parsed = objectOf(value);
  if (parsed?.kind !== "app_for_org") return undefined;
  const action = text(parsed.action) ?? "";
  const change = changeViewOf(parsed);
  const app = appOf(parsed.app);
  const component = componentOf(parsed.component);
  const bots = botsOf(parsed.bots);
  const code = codeOf(parsed.code);
  const teams = Array.isArray(parsed.teams)
    ? parsed.teams.filter(
        (team): team is string => typeof team === "string" && team !== "",
      )
    : undefined;
  return {
    kind: "app_for_org",
    action,
    organization: text(parsed.organization) ?? "",
    requests: rowsOf(parsed.requests, requestOf),
    components: rowsOf(parsed.components, componentOf),
    screens: screensOf(parsed.screens),
    ...(app ? { app } : {}),
    ...(component ? { component } : {}),
    ...(bots ? { bots } : {}),
    ...(code ? { code } : {}),
    ...(teams ? { teams } : {}),
    // A list carries no change, even should a newer server add a summary to one.
    ...(change && !APP_READS.has(action) ? { change } : {}),
  };
}

/* ------------------------------------------------------------------------------------------------
 * manage_organization
 * --------------------------------------------------------------------------------------------- */

export const ORGANIZATION_READS = new Set([
  "ai_connections",
  "keys",
  "computers",
  "setup_check",
  "invoices",
]);

export type InvoiceRow = {
  id: string;
  /** When it was issued, as an ISO time. */
  issuedAt: string;
  /** Its total with tax, as the server writes it: "$10.88". */
  total: string;
  status: string;
  /** What was given back, written like the total. Only on a refunded one. */
  refunded?: string;
};

export type AiConnectionRow = {
  id: string;
  /** The provider and model: "OpenAI · gpt-5". */
  label: string;
  /** The provider's id, where the server sends it: the mark on the row. */
  provider: string | null;
  isDefault: boolean;
  ready: boolean;
};

export type KeyRow = {
  id: string;
  /** What the key is called. Never the secret. */
  label: string;
  kind: string;
  revoked: boolean;
};

export type ComputerRow = {
  id: string;
  /** Whose it is: "Sam Lee's computer". */
  label: string;
  running: boolean;
  updateAvailable: boolean;
  /**
   * Whether something is using it now (`activity.state` other than idle; one this app doesn't know
   * reads as in use). Null where the server doesn't say.
   */
  inUse: boolean | null;
};

/** A computer's `activity`, as the computers read carries it, to whether it is in use. */
function inUseOf(activity: unknown): boolean | null {
  const state = objectOf(activity)?.state;
  return typeof state === "string" ? state !== "idle" : null;
}

export type SetupCheckRow = {
  id: string;
  title: string;
  status: "ready" | "needs_setup" | "not_checked";
  required: boolean;
  detail: string;
  fix: AdminScreen | null;
};

export type OrganizationResult = {
  kind: "organization";
  action: string;
  organization: string;
  /** Something the person should know about the change, in their words. */
  note?: string;
  connections: AiConnectionRow[];
  keys: KeyRow[];
  computers: ComputerRow[];
  setup: SetupCheckRow[];
  invoices: InvoiceRow[];
  screens: AdminScreen[];
  /** What changed and who it reaches: a write's. A list has none. */
  change?: ChangeView;
};

const STATUSES = new Set(["ready", "needs_setup", "not_checked"]);

/** `manage_organization`'s output, when `value` is one: an object, or its JSON text. */
export function organizationResultOf(
  value: unknown,
): OrganizationResult | undefined {
  const parsed = objectOf(value);
  if (parsed?.kind !== "organization") return undefined;
  const action = text(parsed.action) ?? "";
  const change = changeViewOf(parsed);
  const note = text(parsed.note)?.trim();
  return {
    kind: "organization",
    action,
    organization: text(parsed.organization) ?? "",
    connections: rowsOf(parsed.connections, (row) =>
      typeof row.id === "string" && typeof row.label === "string"
        ? {
            id: row.id,
            label: row.label,
            provider: text(row.provider) ?? null,
            isDefault: row.isDefault === true,
            ready: row.ready !== false,
          }
        : undefined,
    ),
    keys: rowsOf(parsed.keys, (row) =>
      typeof row.id === "string" && typeof row.label === "string"
        ? {
            id: row.id,
            label: row.label,
            kind: text(row.kind) ?? "",
            revoked: row.revoked === true,
          }
        : undefined,
    ),
    computers: rowsOf(parsed.computers, (row) =>
      typeof row.id === "string" && typeof row.label === "string"
        ? {
            id: row.id,
            label: row.label,
            running: row.running === true,
            updateAvailable: row.updateAvailable === true,
            inUse: inUseOf(row.activity),
          }
        : undefined,
    ),
    setup: rowsOf(parsed.setup, (row) =>
      typeof row.id === "string" &&
      typeof row.title === "string" &&
      typeof row.status === "string" &&
      STATUSES.has(row.status)
        ? {
            id: row.id,
            title: row.title,
            status: row.status as SetupCheckRow["status"],
            required: row.required === true,
            detail: text(row.detail) ?? "",
            fix: screensOf([row.fix])[0] ?? null,
          }
        : undefined,
    ),
    invoices: rowsOf(parsed.invoices, (row) =>
      typeof row.id === "string" &&
      typeof row.total === "string" &&
      typeof row.issuedAt === "string" &&
      !Number.isNaN(Date.parse(row.issuedAt))
        ? {
            id: row.id,
            issuedAt: row.issuedAt,
            total: row.total,
            status: text(row.status) ?? "",
            refunded: text(row.refunded),
          }
        : undefined,
    ),
    screens: screensOf(parsed.screens),
    ...(note ? { note } : {}),
    ...(change && !ORGANIZATION_READS.has(action) ? { change } : {}),
  };
}

/* ------------------------------------------------------------------------------------------------
 * Shared
 * --------------------------------------------------------------------------------------------- */

/** The rows that carry a component's code, which a card draws as code instead of as a value. */
export const CODE_LABELS = new Set(["HTML", "CSS", "JavaScript"]);

/**
 * The code a change would put in front of people, from its preview: its machine `after` (where the
 * server puts the code it publishes or saves), or else its HTML, CSS and JavaScript rows.
 */
export function previewCodeOf(change: {
  after?: unknown;
  changes?: readonly ChangeLine[];
}): ComponentCode | undefined {
  const after = isObject(change.after) ? change.after : undefined;
  const fromAfter = codeOf(after?.code);
  if (fromAfter) return fromAfter;
  const row = (label: string) =>
    change.changes?.find((line) => line.label === label)?.after ?? "";
  return codeOf({
    html: row("HTML"),
    css: row("CSS"),
    javascript: row("JavaScript"),
  });
}

/**
 * The Bots a change takes an app's tools from, from its preview, where the server puts them in its
 * machine values (`before.bots` or `after.bots`, as `{ names, count }`).
 */
export function previewBotsOf(change: {
  before?: unknown;
  after?: unknown;
}): AppForOrgResult["bots"] {
  const before = isObject(change.before) ? change.before : undefined;
  const after = isObject(change.after) ? change.after : undefined;
  return botsOf(before?.bots) ?? botsOf(after?.bots);
}
