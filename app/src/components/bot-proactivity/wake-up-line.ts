import { wakeUpTitle } from "@openbot/shared/proactivity-words";
import type { EventWakeUp } from "@/lib/bot-proactivity/queries";

/**
 * The event in plain words, then its condition, as one line: "A Gmail arrives · only if …", named
 * one way with OpenBot Mobile (shared/proactivity-words.ts). On a file of its own so a screen that
 * only says a wake-up (Add event) doesn't pull in the rows that change them
 * (proactivity-settings-one-screen.test.ts).
 */
export function wakeUpLine(
  wakeUp: Pick<EventWakeUp, "eventName" | "condition">,
) {
  return wakeUpTitle(wakeUp);
}
