import type { ChangeLine } from "./admin-tool-results";
import { type BotRef, botRefOf, changeLinesOf } from "./bot-tool-results";

/**
 * `manage_agents`'s answer, read for its card: the agents a person's Bots work on or hand work to,
 * and which of them a Bot works with, in order. Read defensively, from the JSON the server sent, so a
 * card drawn again after a reload reads exactly what it read live.
 */

export type ManageAgentsAction =
  | "list"
  | "read"
  | "delegation"
  | "change"
  | "delete"
  | "set_delegation";

export const MANAGE_AGENTS_ACTIONS: readonly ManageAgentsAction[] = [
  "list",
  "read",
  "delegation",
  "change",
  "delete",
  "set_delegation",
];

export type AgentView = {
  id: string;
  name: string;
  description: string;
  /** OpenBot runs it, or it runs at its own address. */
  kind: "openbot" | "address";
  visibility: "public" | "private";
  endpoint: string | null;
  model: string | null;
  hasKey: boolean;
  builtIn: boolean;
  mine: boolean;
  botCount: number;
};

export type DelegatedAgent = {
  id: string;
  name: string;
  description: string;
  kind: "openbot" | "address";
  available: boolean;
};

export type DelegationView = {
  bot: BotRef;
  mode: "self" | "orchestrate";
  /**
   * Whether a person chose how it works. False: nobody did, or it was put back to the default. An
   * answer from a server that predates it reads as chosen, as it was drawn then.
   */
  chosen: boolean;
  agents: DelegatedAgent[];
};

export type ManageAgentsResult = {
  action: ManageAgentsAction;
  agents?: AgentView[];
  total?: number;
  agent?: AgentView;
  deleted?: boolean;
  delegation?: DelegationView;
  summary?: string;
  changes: ChangeLine[];
  affected?: string;
  screen?: { label: string; path: string };
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const text = (value: unknown): string | undefined =>
  typeof value === "string" ? value : undefined;

export function manageAgentsActionOf(
  value: unknown,
): ManageAgentsAction | undefined {
  return typeof value === "string" &&
    (MANAGE_AGENTS_ACTIONS as readonly string[]).includes(value)
    ? (value as ManageAgentsAction)
    : undefined;
}

export function agentViewOf(value: unknown): AgentView | undefined {
  if (!isRecord(value)) return undefined;
  const id = text(value.id);
  const name = text(value.name);
  if (!id || name === undefined) return undefined;
  return {
    id,
    name,
    description: text(value.description) ?? "",
    kind: value.kind === "address" ? "address" : "openbot",
    visibility: value.visibility === "public" ? "public" : "private",
    endpoint: text(value.endpoint) ?? null,
    model: text(value.model) ?? null,
    hasKey: value.hasKey === true,
    builtIn: value.builtIn === true,
    mine: value.mine === true,
    botCount: typeof value.botCount === "number" ? value.botCount : 0,
  };
}

function delegationOf(value: unknown): DelegationView | undefined {
  if (!isRecord(value)) return undefined;
  const bot = botRefOf(value.bot);
  if (!bot) return undefined;
  const agents = Array.isArray(value.agents)
    ? value.agents.flatMap((one): DelegatedAgent[] => {
        if (!isRecord(one)) return [];
        const id = text(one.id);
        const name = text(one.name);
        if (!id || name === undefined) return [];
        return [
          {
            id,
            name,
            description: text(one.description) ?? "",
            kind: one.kind === "address" ? "address" : "openbot",
            available: one.available !== false,
          },
        ];
      })
    : [];
  return {
    bot,
    mode: value.mode === "orchestrate" ? "orchestrate" : "self",
    chosen: value.chosen !== false,
    agents,
  };
}

export function manageAgentsResultOf(
  value: unknown,
): ManageAgentsResult | undefined {
  if (!isRecord(value) || value.kind !== "agents") return undefined;
  const action = manageAgentsActionOf(value.action);
  if (!action) return undefined;
  const agents = Array.isArray(value.agents)
    ? value.agents.flatMap((one) => {
        const read = agentViewOf(one);
        return read ? [read] : [];
      })
    : undefined;
  const agent = agentViewOf(value.agent);
  const delegation = delegationOf(value.delegation);
  const screen =
    isRecord(value.screen) &&
    typeof value.screen.label === "string" &&
    typeof value.screen.path === "string" &&
    value.screen.path.startsWith("/")
      ? { label: value.screen.label, path: value.screen.path }
      : undefined;
  return {
    action,
    ...(agents ? { agents } : {}),
    ...(typeof value.total === "number" ? { total: value.total } : {}),
    ...(agent ? { agent } : {}),
    ...(value.deleted === true ? { deleted: true } : {}),
    ...(delegation ? { delegation } : {}),
    ...(typeof value.summary === "string" ? { summary: value.summary } : {}),
    changes: changeLinesOf(value.changes),
    ...(typeof value.affected === "string" && value.affected
      ? { affected: value.affected }
      : {}),
    ...(screen ? { screen } : {}),
  };
}

/**
 * The agents a change lists, in order, read back from one of its rows: the server writes a Bot's
 * agents one a line, numbered ("1. Researcher").
 */
export function orderedNamesOf(line: string | null): string[] {
  if (!line) return [];
  return line
    .split("\n")
    .map((one) => one.replace(/^\d+\.\s*/, "").trim())
    .filter(Boolean);
}
