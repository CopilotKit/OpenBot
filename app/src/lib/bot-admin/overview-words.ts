import type {
  BotAccess,
  BotConnectorSummary,
  BotRoutineOrTrigger,
} from "@/lib/api/generated/model";

/**
 * What each row of a Bot's Overview in Bot admin says, from the answer of the slice that owns it:
 * Skills "3 skills", Routines & triggers "2 routines · 1 trigger" over "All on", Connectors "3 connectors"
 * over "2 actions ask first", Sharing "1 team, 3 people" over "Conversations private · Learning
 * shared", and Audit log and traces "Kept 1 year". A count of none says "No skills", never "0
 * skills" (17 Dec 2026: Skills read "0 determined"). Nothing here works out a rule the server keeps:
 * every count is of what the server answered.
 */

const plural = (count: number, one: string, many = `${one}s`) =>
  `${count} ${count === 1 ? one : many}`;

/** A count as a row says it: "No skills", "1 skill", "3 skills". */
export function countWords(count: number, one: string, many = `${one}s`) {
  return count === 0 ? `No ${many}` : plural(count, one, many);
}

/** Skills: the ones Bot admins wrote (determined/) and what it learned, where the caller may read it. */
export function skillsValue(
  determined: number,
  learned: number | null,
): string {
  return countWords(determined + (learned ?? 0), "skill");
}

/** An item that starts the Bot when something happens, rather than on a schedule or toward a goal. */
function isTrigger(item: Pick<BotRoutineOrTrigger, "kind">): boolean {
  return item.kind === "trigger" || item.kind === "event_wake_up";
}

/**
 * "2 routines · 1 trigger", "1 routine", or "No routines or triggers": everything that starts it on
 * its own, whoever set it up. A kind it has none of is left out.
 */
export function routinesValue(
  items: readonly Pick<BotRoutineOrTrigger, "kind">[],
): string {
  if (items.length === 0) return "No routines or triggers";
  const triggers = items.filter(isTrigger).length;
  const routines = items.length - triggers;
  return [
    routines > 0 ? plural(routines, "routine") : null,
    triggers > 0 ? plural(triggers, "trigger") : null,
  ]
    .filter((part) => part !== null)
    .join(" · ");
}

/**
 * Under it: "All on" or "1 paused"; with none, what the row is for, since the count above already
 * says there are none. A met goal is done, not paused.
 */
export function routinesNote(
  items: readonly Pick<BotRoutineOrTrigger, "state">[],
): string {
  if (items.length === 0) return "Work it starts by itself.";
  const paused = items.filter(
    (item) => item.state !== "on" && item.state !== "completed",
  ).length;
  return paused === 0 ? "All on" : `${paused} paused`;
}

/** "3 connectors", "1 connector", or "No connectors". */
export function connectorsValue(connectors: readonly unknown[]): string {
  return countWords(connectors.length, "connector");
}

/** Under it: how many of their actions ask first, with the organization's own level applied. */
export function connectorsNote(
  connectors: readonly {
    counts: Pick<BotConnectorSummary["counts"], "askFirst">;
  }[],
): string {
  if (connectors.length === 0)
    return "The connectors it can use, and when it asks first.";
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
