import type {
  BotAccess,
  BotConnectorSummary,
  BotRoutineOrTrigger,
} from "@/lib/api/generated/model";

/**
 * What each row of a Bot's Overview in Bot admin says, from the answer of the slice that owns it, as
 * the prototype words them: Skills "2 determined · 3 learned", Routines & triggers "2 routines ·
 * 1 trigger" over "All on", Connectors "3 apps" over "2 actions ask first", Sharing "1 team,
 * 3 people" over "Conversations private · Learning shared", and Audit log and traces "Kept 1 year".
 * Nothing here works out a rule the server keeps: every count is of what the server answered.
 */

const plural = (count: number, one: string, many = `${one}s`) =>
  `${count} ${count === 1 ? one : many}`;

/** Skills: the ones Bot admins wrote (determined/), then what it learned, where the caller may read it. */
export function skillsValue(
  determined: number,
  learned: number | null,
): string {
  const written = `${determined} determined`;
  return learned === null ? written : `${written} · ${learned} learned`;
}

/** An item that starts the Bot when something happens, rather than on a schedule or toward a goal. */
function isTrigger(item: Pick<BotRoutineOrTrigger, "kind">): boolean {
  return item.kind === "trigger" || item.kind === "event_wake_up";
}

/** "2 routines · 1 trigger": everything that starts it on its own, whoever set it up. */
export function routinesValue(
  items: readonly Pick<BotRoutineOrTrigger, "kind">[],
): string {
  const triggers = items.filter(isTrigger).length;
  return `${plural(items.length - triggers, "routine")} · ${plural(triggers, "trigger")}`;
}

/** Under it: "All on", "1 paused", or "None yet". A met goal is done, not paused. */
export function routinesNote(
  items: readonly Pick<BotRoutineOrTrigger, "state">[],
): string {
  if (items.length === 0) return "None yet";
  const paused = items.filter(
    (item) => item.state !== "on" && item.state !== "completed",
  ).length;
  return paused === 0 ? "All on" : `${paused} paused`;
}

/** "3 apps", or "None yet". */
export function connectorsValue(
  connectors: readonly BotConnectorSummary[],
): string {
  return connectors.length === 0
    ? "None yet"
    : plural(connectors.length, "app");
}

/** Under it: how many of their actions ask first, with the organization's own level applied. */
export function connectorsNote(
  connectors: readonly BotConnectorSummary[],
): string {
  if (connectors.length === 0)
    return "The apps it can use, and when it asks first.";
  const ask = connectors.reduce((all, one) => all + one.counts.askFirst, 0);
  return ask === 0
    ? "No action asks first"
    : `${plural(ask, "action")} ${ask === 1 ? "asks" : "ask"} first`;
}

/** Who can use it: everyone, the people and teams it is shared with, or only its owner. */
export function sharingValue(
  access: Pick<BotAccess, "openToEveryone" | "grants">,
): string {
  if (access.openToEveryone) return "Everyone in the organization";
  const teams = access.grants.filter(
    (grant) => grant.principal.type === "team",
  ).length;
  const people = access.grants.length - teams;
  const parts = [
    teams > 0 ? plural(teams, "team") : null,
    people > 0 ? plural(people, "person", "people") : null,
  ].filter((part) => part !== null);
  return parts.length === 0 ? "Only the owner" : parts.join(", ");
}

/** Under it: whether conversations and what it learns are shared among them. */
export function sharingNote(
  access: Pick<BotAccess, "shareConversations" | "shareLearning">,
): string {
  return `Conversations ${access.shareConversations ? "shared" : "private"} · Learning ${access.shareLearning ? "shared" : "private"}`;
}

/** How long its audit log and traces are kept: "Kept 1 year", "Kept 90 days". */
export function keptWords(auditDays: number | null): string {
  if (auditDays === null) return "Kept as long as your audit trail";
  if (auditDays >= 365 && auditDays % 365 === 0)
    return `Kept ${plural(auditDays / 365, "year")}`;
  return `Kept ${plural(auditDays, "day")}`;
}
