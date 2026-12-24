import type {
  WhatIfAction,
  WhatIfLabels,
  WhatIfVocabulary,
} from "@openbot/shared/what-if";
import { GONE_BOT } from "@/lib/agents/bot-names";

/**
 * The Bots and people What would happen has met, where this OpenBot pages its Bots and people and
 * the vocabulary lists none of them: each picked from a search, read from a question, handed over
 * from Audit's "Try a change", or named by a check. The chips name the action's Bot and person from
 * these, and the page knows the action names something before it asks for the check. Whether it
 * names something real is the server's check to say, as it always was.
 */
export type Known = {
  bots: Record<string, { id: string; name: string; owner: string | null }>;
  people: Record<string, { id: string; name: string | null; email: string }>;
};

/** The Bot and person an action names, by the names an answer gave them. */
export function knownFrom(
  action: WhatIfAction | null,
  labels: WhatIfLabels | undefined,
): Known {
  const known: Known = { bots: {}, people: {} };
  if (action?.bot && labels?.bot)
    known.bots[action.bot] = { id: action.bot, name: labels.bot, owner: null };
  if (action?.person && labels?.person)
    known.people[action.person] = {
      id: action.person,
      name: labels.person,
      email: "",
    };
  return known;
}

/** What is known now, with `later`'s names; whose a Bot is stays known once it was. */
export function merged(now: Known, later: Known): Known {
  const bots = { ...now.bots };
  for (const [id, bot] of Object.entries(later.bots))
    bots[id] = { ...bot, owner: bot.owner ?? now.bots[id]?.owner ?? null };
  const people = { ...now.people };
  for (const [id, person] of Object.entries(later.people))
    people[id] = {
      ...person,
      email: person.email || now.people[id]?.email || "",
    };
  return { bots, people };
}

/**
 * The vocabulary the chips and the page's own check read: as the server answered it where it lists
 * every Bot and person ("whole"), and otherwise with the action's Bot and person added as they are
 * known. A Bot not met yet is named by the Bots list's name for it (`nameFor`, lib/agents/bot-names),
 * and a person not met yet by nothing more than that somebody is chosen, until a check names them.
 */
export function withKnown(
  vocabulary: WhatIfVocabulary | undefined,
  action: WhatIfAction,
  known: Known,
  kind: "paged" | "whole",
  nameFor: (botId: string) => string,
): WhatIfVocabulary | undefined {
  if (!vocabulary || kind === "whole") return vocabulary;
  const bots = [...vocabulary.bots];
  if (action.bot && !bots.some((bot) => bot.id === action.bot)) {
    const met = known.bots[action.bot];
    const listed = nameFor(action.bot);
    bots.push({
      id: action.bot,
      name: met?.name ?? (listed && listed !== GONE_BOT ? listed : "A Bot"),
      owner: met?.owner ?? null,
    });
  }
  const people = [...vocabulary.people];
  if (action.person && !people.some((person) => person.id === action.person)) {
    const met = known.people[action.person];
    people.push({
      id: action.person,
      name: met?.name ?? null,
      email: met?.email || (met?.name ? "" : "Someone"),
    });
  }
  return { ...vocabulary, bots, people };
}
