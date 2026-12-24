import type { WhatIfVocabulary } from "@openbot/shared/what-if";
import { infiniteQueryOptions, queryOptions } from "@tanstack/react-query";
import { olderOpenBot } from "@/lib/account-deletion/queries";
import type { WhatIfVocabularyBot } from "@/lib/api/generated/model";
import {
  getWhatIfVocabulary,
  listWhatIfVocabularyBots,
} from "@/lib/api/generated/what-if/what-if";
import { organizationId } from "@/lib/api/request";

export const whatIfKeys = {
  all: ["what-if"] as const,
  vocabulary: ["what-if", "vocabulary"] as const,
  vocabularyBots: (search = "") =>
    ["what-if", "vocabulary", "bots", { search }] as const,
};

/**
 * What an action may name on this OpenBot: its teams, directory groups, and its apps with their
 * tools. The only values an action's chips hold, and the only ones the model may pick.
 *
 * Asked without its Bots and people, which the Bot and Runs as pickers page and search instead
 * (`whatIfVocabularyBotPagesQueryOptions`, the members list): in an organization of tens of
 * thousands, the whole list was every Bot. An OpenBot older than that option ignores it and answers
 * the whole vocabulary, Bots and people included, which is what the chips fall back to there.
 */
export function whatIfVocabularyQueryOptions() {
  return queryOptions({
    queryKey: whatIfKeys.vocabulary,
    queryFn: ({ signal }): Promise<WhatIfVocabulary> =>
      getWhatIfVocabulary(
        organizationId(),
        { omit: "bots,people" },
        {
          signal,
          fallback: "Couldn't load this OpenBot's Bots and connectors",
        },
      ),
  });
}

/**
 * One Bot an action names, by its id, with whose it is (listWhatIfVocabularyBots with id): how the
 * page names a Bot it hasn't met, handed over in a link without its name. Undefined when this
 * OpenBot has no such Bot.
 */
export function whatIfVocabularyBotQueryOptions(botId: string) {
  return queryOptions({
    queryKey: [...whatIfKeys.vocabulary, "bot", botId] as const,
    queryFn: async ({ signal }): Promise<WhatIfVocabularyBot | null> => {
      const page = await listWhatIfVocabularyBots(
        organizationId(),
        { id: botId, limit: 1 },
        { signal, fallback: "Couldn't load the Bot. Try again in a moment." },
      );
      return page.bots[0] ?? null;
    },
    staleTime: 30_000,
    retry: (count, error) => !olderOpenBot(error) && count < 2,
  });
}

/** One page of the Bots an action can name, each with the owner it runs as. */
export type WhatIfVocabularyBotPage = {
  bots: WhatIfVocabularyBot[];
  nextCursor: string | null;
};
export type { WhatIfVocabularyBot };

/**
 * The Bots an action can name, a page at a time, searched by the server by the Bot's name and by its
 * owner's name or address (listWhatIfVocabularyBots). A cursor belongs to the search that made it,
 * which is why each search is its own entry. An OpenBot older than this answers 404, and the chips
 * then read the whole vocabulary as before.
 */
export function whatIfVocabularyBotPagesQueryOptions(search = "") {
  return infiniteQueryOptions({
    queryKey: whatIfKeys.vocabularyBots(search),
    initialPageParam: "",
    queryFn: async ({
      pageParam,
      signal,
    }): Promise<WhatIfVocabularyBotPage> => {
      const page = await listWhatIfVocabularyBots(
        organizationId(),
        {
          ...(search ? { search } : {}),
          ...(pageParam ? { cursor: pageParam } : {}),
        },
        { signal, fallback: "Couldn't load the Bots. Try again in a moment." },
      );
      return { bots: page.bots, nextCursor: page.nextCursor };
    },
    getNextPageParam: (page: WhatIfVocabularyBotPage) =>
      page.nextCursor ?? undefined,
    staleTime: 30_000,
    // A 404 is the answer from an older OpenBot, not a failure to try again.
    retry: (count, error) => !olderOpenBot(error) && count < 2,
  });
}
