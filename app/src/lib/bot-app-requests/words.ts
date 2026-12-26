import type {
  BotAppRequestDecision,
  BotAppRequestPerson,
} from "@/lib/api/generated/model";
import { isDeletedUser, personLabel } from "@/lib/people/deleted-user";
import { type BotAppRequestGroup, statusOf } from "./queries";

/**
 * Connector requests in words, the same on the Connectors tab, Bot Admin's home and the chat cards: who
 * asked ("Omar Haddad and 2 others"), what was decided ("Notion declined, Dev was told") and what a
 * decision did ("Salesforce approved for Deal Desk: on for the organization, changes ask first.").
 */

/** A person by name or address, or "Deleted user". */
export function requesterName(person: BotAppRequestPerson): string {
  return isDeletedUser(person.id) ? personLabel(null) : personLabel(person);
}

/** A person by first name, for a sentence ("Omar was told"); by address where they have no name. */
function firstName(person: BotAppRequestPerson): string {
  const name = requesterName(person);
  return person.name?.trim() && !isDeletedUser(person.id)
    ? (name.split(/\s+/)[0] ?? name)
    : name;
}

/** "Omar Haddad", "Omar Haddad and 1 other", "Omar Haddad and 2 others". */
export function whoAsked(
  group: Pick<BotAppRequestGroup, "requesters">,
  short = false,
): string {
  const [first] = group.requesters;
  if (!first) return "Somebody";
  const name = short ? firstName(first.person) : requesterName(first.person);
  const others = group.requesters.length - 1;
  if (others <= 0) return name;
  return `${name} and ${others} ${others === 1 ? "other" : "others"}`;
}

/** What the people who asked said they need it for: the earliest note anybody wrote. */
export function whyAsked(
  group: Pick<BotAppRequestGroup, "requesters">,
): string | null {
  for (const requester of group.requesters) {
    const note = requester.note?.trim();
    if (note) return note;
  }
  return null;
}

/** ", Omar Haddad and 2 others were told", or nothing where they weren't. */
function toldClause(
  group: Pick<BotAppRequestGroup, "requesters" | "requestersTold">,
  short = false,
): string {
  if (!group.requestersTold || group.requesters.length === 0) return "";
  const verb = group.requesters.length === 1 ? "was told" : "were told";
  return `${whoAsked(group, short)} ${verb}`;
}

/** One decided group, as its line under the waiting ones: "Notion declined, Dev was told". */
export function handledInWords(group: BotAppRequestGroup): string {
  const told = toldClause(group);
  const what =
    statusOf(group) === "approved"
      ? `${group.appTitle} approved and added`
      : `${group.appTitle} declined`;
  return told ? `${what}, ${told}` : what;
}

/** What an approval did, for its chat card. */
export function approvedInWords(
  decision: Pick<BotAppRequestDecision, "group" | "enabled">,
  bot: string,
): string {
  const { group } = decision;
  const what = decision.enabled ? "on for the organization" : "added";
  const told = toldClause(group, true);
  return `${group.appTitle} approved for ${bot}: ${what}, changes ask first.${told ? ` ${told}.` : ""}`;
}

/** What a decline did, for its chat card, with the note the people who asked were given. */
export function declinedInWords(
  group: BotAppRequestGroup,
  bot: string,
): string {
  const told = toldClause(group, true);
  const note = group.decisionNote?.trim();
  const head = `Declined ${group.appTitle} for ${bot}.`;
  if (!told) return head;
  if (!note) return `${head} ${told}.`;
  // The note's own full stop ends the sentence: never “…instead.”.
  return `${head} ${told}: “${note}”${/[.!?]$/.test(note) ? "" : "."}`;
}

/** A group's stable key: one app on one Bot at one step. */
export function groupKey(
  group: Pick<BotAppRequestGroup, "bot" | "appId" | "kind">,
): string {
  return `${group.bot.id}:${group.appId}:${group.kind}`;
}
