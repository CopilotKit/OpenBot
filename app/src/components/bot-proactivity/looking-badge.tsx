import {
  type BotLookingState,
  botLookingBadge,
} from "@openbot/shared/bot-looking";
import { Badge } from "@/components/ui/badge";

const VARIANT = { on: "success", paused: "warning", off: "muted" } as const;

/**
 * Whether a Bot looks, beside its name in a row that names it: "Proactivity on", "Proactivity paused" or
 * "Proactivity off", from the one rule (shared/bot-looking.ts). Nothing while proactivity is off for all
 * the person's Bots, which the notice above the list says once. `data-looking` carries the state.
 */
export function LookingBadge({ state }: { state: BotLookingState | null }) {
  const badge = state ? botLookingBadge(state) : null;
  if (!state || !badge) return null;
  return (
    <Badge data-looking={state} variant={VARIANT[badge.tone]}>
      {badge.label}
    </Badge>
  );
}
