import type { EventWakeUp } from "@/lib/bot-proactivity/queries";

/**
 * The event in plain words, then its condition, as one line: "A Gmail arrives · only if …". On a
 * file of its own so a screen that only says a wake-up (Add event) doesn't pull in the rows that
 * change them (proactivity-settings-one-screen.test.ts).
 */
export function wakeUpLine(
  wakeUp: Pick<EventWakeUp, "eventName" | "condition">,
) {
  const condition = wakeUp.condition?.trim().replace(/\.$/, "");
  if (!condition) return wakeUp.eventName;
  const lowered = condition.charAt(0).toLowerCase() + condition.slice(1);
  return `${wakeUp.eventName} · ${lowered.startsWith("only") ? lowered : `only if ${lowered}`}`;
}
