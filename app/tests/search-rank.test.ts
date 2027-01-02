import { expect, test } from "bun:test";
import { SEARCH_KEYWORDS } from "@/components/navigation/search-keywords";
import { actionMatches, namesAPlace, searchSections } from "@/lib/search/match";

/**
 * Every word the search menu finds a place by puts that place above a conversation that only holds
 * the word in a message, so Enter opens the place (`searchSections`, the order the menu lists).
 *
 * FOUND ON STAGING (1.5): "brief" and "needs you" listed Inbox under Actions, below conversations
 * where a message said "briefly" or "needs your answer", and Enter opened the conversation. The rule
 * held only for the few words the design's place pattern spells out. Here every entry's every word
 * runs through the menu's own rules: the same match, the same place pattern, the same order.
 */

type Row = { label: string; aliases?: readonly string[] };

/** Every place the menu finds by its words, named by its entry. */
const PLACES: Row[] = Object.entries(SEARCH_KEYWORDS).map(([id, aliases]) => ({
  label: id,
  aliases,
}));

const WORDS = Object.entries(SEARCH_KEYWORDS).flatMap(([id, words]) =>
  words.map((word) => [id, word] as const),
);

/** The order the menu lists for the words, over a conversation found by its message only. */
function listed(words: string, conversations: Row[]) {
  const actions = PLACES.filter((place) => actionMatches(place, words));
  const direct = namesAPlace(
    words,
    PLACES.map((place) => place.label),
  );
  const rows = searchSections(words, direct, {
    bots: [],
    actions,
    conversations,
    more: [],
    files: [],
  }).flatMap((section) => section.results);
  return { actions, rows };
}

test.each(WORDS)(
  'the %s entry\'s "%s" comes before a conversation whose message holds it',
  (id, word) => {
    // Found by the server in its last message: its title doesn't hold the word.
    const mention: Row = { label: "Weekly sync" };
    const { actions, rows } = listed(word, [mention]);
    expect(actions.map((one) => one.label)).toContain(id);
    // The first row is a place the words name, the one Enter opens; the conversation is below them.
    expect(actions).toContain(rows[0]);
    expect(rows.indexOf(mention)).toBeGreaterThan(
      Math.max(...actions.map((one) => rows.indexOf(one))),
    );
  },
);

test.each(WORDS)(
  'a conversation titled with the %s entry\'s "%s" stays above the places, unless the words name one outright',
  (_id, word) => {
    const titled: Row = { label: `Notes on ${word}` };
    const mention: Row = { label: "Weekly sync" };
    const { actions, rows } = listed(word, [mention, titled]);
    const direct = namesAPlace(
      word,
      PLACES.map((place) => place.label),
    );
    const firstPlace = Math.min(...actions.map((one) => rows.indexOf(one)));
    if (direct) expect(rows.indexOf(titled)).toBeGreaterThan(firstPlace);
    else expect(rows.indexOf(titled)).toBe(0);
    expect(rows.indexOf(mention)).toBeGreaterThan(firstPlace);
  },
);
