import type { AgentProfile } from "@/lib/agents/queries";
import { orderBots } from "@/lib/bots/panel";
import type { ChannelSummary } from "@/lib/channels/queries";

/**
 * Who a new conversation's card offers to start with.
 *
 * Bots in the sidebar's order (newest conversation first, `orderBots`), so the first rows are the
 * Bots the person sees at the top of the sidebar. With people to offer: three Bots, then two people.
 * Without: up to five Bots. The card's rows are numbered for Option and a digit, so there are never
 * more than five, and nothing is offered when there is nothing to choose (one Bot, nobody else).
 */

/** How many rows the card offers, one per digit key. */
export const SUGGESTION_ROWS = 5;
/** How many of the rows go to Bots when people are offered too. */
const BOT_ROWS_WITH_PEOPLE = 3;

/** Somebody in the organization a new conversation may start with. */
export type SuggestedPerson = {
  userId: string;
  name: string | null;
  email: string;
};

export type Suggestion =
  | { kind: "bot"; bot: AgentProfile }
  | { kind: "person"; person: SuggestedPerson };

/** One row's identity, the same for a Bot or person however they were found. */
export function suggestionKey(suggestion: Suggestion): string {
  return suggestion.kind === "bot"
    ? `bot:${suggestion.bot.id}`
    : `person:${suggestion.person.email.toLowerCase()}`;
}

export function suggestionRows(input: {
  bots: readonly AgentProfile[];
  roster: readonly ChannelSummary[];
  people: readonly SuggestedPerson[];
  peopleOffered: boolean;
}): Suggestion[] {
  const ordered = orderBots(input.bots, input.roster);
  const people = input.peopleOffered ? input.people : [];
  const botRows = people.length > 0 ? BOT_ROWS_WITH_PEOPLE : SUGGESTION_ROWS;
  const rows: Suggestion[] = [
    ...ordered.slice(0, botRows).map((bot) => ({ kind: "bot" as const, bot })),
    ...people.map((person) => ({ kind: "person" as const, person })),
  ].slice(0, SUGGESTION_ROWS);
  const onlyOneBot = rows.length === 1 && rows[0]?.kind === "bot";
  return onlyOneBot ? [] : rows;
}
