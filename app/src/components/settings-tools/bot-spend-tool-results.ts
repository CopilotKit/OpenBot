import { type SpendState, spendStateOf } from "@/lib/bot-spend/words";
import { type BotLook, botLookOf } from "./card-bot";

/**
 * What `manage_bot_spend_limit` answers, as its card reads it: the Bot, its monthly limit, its
 * estimated spend this month and where that stands, after a read or a change. The server's shape,
 * read leniently: anything missing or of the wrong kind is zero or left out, never a crash in the
 * conversation.
 */
export type BotSpendResult = BotLook & {
  action: "read" | "set" | "remove";
  botId: string;
  name: string;
  monthlyLimitUsd: number | null;
  spentUsd: number;
  /** Requests this month with no known price (an organization's own models): 0 from an older server. */
  unpricedRequests: number;
  resetsAt: string;
  state: SpendState;
  screens: { label: string; path: string }[];
};

type Loose = Record<string, unknown>;

const isObject = (value: unknown): value is Loose =>
  !!value && typeof value === "object" && !Array.isArray(value);
const text = (value: unknown): string =>
  typeof value === "string" ? value : "";
const amount = (value: unknown): number =>
  typeof value === "number" && Number.isFinite(value) ? Math.max(0, value) : 0;

/** The tool's output as the card draws it, or undefined when it isn't one. */
export function botSpendResultOf(
  output: Record<string, unknown> | null,
): BotSpendResult | undefined {
  if (output?.kind !== "bot_spend_limit") return undefined;
  const limit = output.limit;
  if (!isObject(limit)) return undefined;
  const action =
    output.action === "set" || output.action === "remove"
      ? output.action
      : "read";
  const monthly = limit.monthlyLimitUsd;
  return {
    action,
    botId: text(limit.botId),
    name: text(limit.name),
    ...botLookOf(limit),
    monthlyLimitUsd:
      typeof monthly === "number" && Number.isFinite(monthly) ? monthly : null,
    spentUsd: amount(limit.spentUsd),
    unpricedRequests: amount(limit.unpricedRequests),
    resetsAt: text(limit.resetsAt),
    state: spendStateOf(limit.state),
    screens: Array.isArray(output.screens)
      ? output.screens.flatMap((screen) =>
          isObject(screen) &&
          typeof screen.label === "string" &&
          typeof screen.path === "string"
            ? [{ label: screen.label, path: screen.path }]
            : [],
        )
      : [],
  };
}
