/**
 * Written by scripts/generate-mobile-shared.ts from shared/proactivity-words.ts, word for word. Do not edit: change shared/
 * and run `bun run mobile:shared`.
 */
/**
 * PROACTIVITY'S WORDS AND ITS SMALL RULES, ONCE FOR EVERY APP: the reasons Not useful offers, where a
 * Bot the Chief of Staff covers sends what it raises, what the Bots section says of new Bots, and how
 * an event that wakes a check is named. The web app reads this file and OpenBot Mobile a copy of it
 * (`bun run mobile:shared`), so an item, a covered Bot and a wake-up read the same on both. Each app
 * kept its own copy, and the phone's said "I already knew" where the web's said "Already knew".
 *
 * It imports nothing.
 */

/** The reasons offered for Not useful, in the order they are offered, and what each says. */
export const NOT_USEFUL_REASONS = [
  { value: "already_knew", label: "Already knew" },
  { value: "not_my_job", label: "Not my job" },
  { value: "too_small", label: "Too small" },
] as const;

/** Where what a covered Bot raises goes: to the Chief of Staff, or straight to the person. */
export type CoverageRoute = "reports" | "direct";

/** A route a newer server sends that the app doesn't know reads as the default, reporting. */
export function routeOf(route: string): CoverageRoute {
  return route === "direct" ? "direct" : "reports";
}

/** What the Bots section says under its list: what starting to use a Bot does to it. */
export const NEW_BOTS_JOIN = "Bots you start using join switched on.";

/**
 * An event that wakes a check, as its row names it: the event in plain words, then the person's
 * condition, as one line ("A new email arrives in Gmail · only if it's from my manager"). Just the
 * event when there is no condition: every such event wakes it.
 */
export function wakeUpTitle(wakeUp: {
  eventName: string;
  condition?: string | null;
}): string {
  const condition = wakeUp.condition?.trim().replace(/\.$/, "");
  if (!condition) return wakeUp.eventName;
  const lowered = condition.charAt(0).toLowerCase() + condition.slice(1);
  return `${wakeUp.eventName} · ${lowered.startsWith("only") ? lowered : `only if ${lowered}`}`;
}
