import type { ModelGateway } from "@/lib/agents/queries";
import type { Affected, ChangeLine } from "./admin-tool-results";
import {
  affectedOf,
  type BotRef,
  botRefOf,
  changeLinesOf,
} from "./bot-tool-results";
import { type Protection, protectionOf } from "./governance-tool-results";

/**
 * What `manage_bot_model_gateway` answers with, read tolerantly: whether a connected Bot runs on this
 * OpenBot's models, as the switch on its Setup says it, and for a change what it was and is now. A
 * field this app doesn't know is ignored, and an answer that isn't one is not drawn as one. Everything
 * the card draws is in the answer, so it is the same live and after a reload.
 */

export type ModelGatewayAction = "read" | "turn_on" | "turn_off";

export type ModelGatewayResult = {
  kind: "model_gateway";
  action: ModelGatewayAction;
  bot: BotRef;
  /** The API's `BotModelGateway`, as the server answered it. */
  gateway: ModelGateway;
  screen: { label: string; path: string };
  /** Absent on a read, which changes nothing. */
  summary?: string;
  changes: ChangeLine[];
  affected?: Affected;
  protection: Protection | null;
};

const ACTIONS = new Set<string>(["read", "turn_on", "turn_off"]);

const isRecord = (value: unknown): value is Record<string, unknown> =>
  Boolean(value) && typeof value === "object" && !Array.isArray(value);

export const modelGatewayActionOf = (
  value: unknown,
): ModelGatewayAction | undefined =>
  typeof value === "string" && ACTIONS.has(value)
    ? (value as ModelGatewayAction)
    : undefined;

/** The switch's state, or undefined when the answer doesn't carry the four verdicts. */
function gatewayOf(value: unknown): ModelGateway | undefined {
  if (!isRecord(value)) return undefined;
  const { on, applies, declared, inUse } = value;
  if (
    typeof on !== "boolean" ||
    typeof applies !== "boolean" ||
    typeof inUse !== "boolean"
  )
    return undefined;
  const by = isRecord(value.changedBy) ? value.changedBy : null;
  return {
    on,
    applies,
    declared: typeof declared === "boolean" ? declared : null,
    inUse,
    changedBy:
      by && typeof by.id === "string"
        ? { id: by.id, name: typeof by.name === "string" ? by.name : null }
        : null,
    changedAt: typeof value.changedAt === "string" ? value.changedAt : null,
  };
}

function screenOf(
  value: unknown,
  bot: BotRef,
): { label: string; path: string } {
  if (isRecord(value)) {
    const { label, path } = value;
    if (
      typeof label === "string" &&
      typeof path === "string" &&
      path.startsWith("/")
    )
      return { label, path };
  }
  return { label: "Setup", path: `/bots/${bot.id}/setup` };
}

export function modelGatewayResultOf(
  value: unknown,
): ModelGatewayResult | undefined {
  if (!isRecord(value) || value.kind !== "model_gateway") return undefined;
  const action = modelGatewayActionOf(value.action);
  const bot = botRefOf(value.bot);
  const gateway = gatewayOf(value.gateway);
  if (!action || !bot || !gateway) return undefined;
  const summary = typeof value.summary === "string" ? value.summary : undefined;
  const affected = affectedOf(value.affected);
  return {
    kind: "model_gateway",
    action,
    bot,
    gateway,
    screen: screenOf(value.screen, bot),
    ...(summary ? { summary } : {}),
    changes: changeLinesOf(value.changes),
    ...(affected ? { affected } : {}),
    protection: protectionOf(value.protection),
  };
}
