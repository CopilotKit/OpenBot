import {
  knowShortenedToolNames,
  knowToolTitles,
} from "@openbot/shared/tool-name";
import { type QueryClient, queryOptions } from "@tanstack/react-query";
import { getShortenedToolNames } from "@/lib/api/generated/apps/apps";
import { organizationId } from "@/lib/api/request";
import { tooManyRequests } from "@/lib/load-failure";
import { KEPT_WHILE_OPEN } from "@/lib/route-data";

/**
 * What shortened tool names stand for, and the titles actions gave themselves, so a step is drawn by
 * the action's own name, the one its approval card says.
 *
 * A long app action travels under a name cut to 64 characters and ended with a hash, and its step
 * read "Update dimensi 82883606". The server pairs each cut name with the whole one
 * (getShortenedToolNames); they are learned before the first conversation is drawn (`_authed`'s
 * `beforeLoad`), so no step is ever drawn by its cut name first.
 *
 * NEVER IN THE WAY. A server that does not answer, or does not know the question, leaves the names
 * as they are: steps read as they did, and the app opens.
 */
export const shortenedToolNamesQueryOptions = () =>
  queryOptions({
    queryKey: ["plugins", "tool-names"] as const,
    // An app added later brings its own long names; a minute is soon enough to learn them.
    staleTime: 60_000,
    // The gate waits on it at every move: kept, it is learned again behind the move (route-data.ts).
    gcTime: KEPT_WHILE_OPEN,
    queryFn: async ({ signal }): Promise<Record<string, string>> => {
      try {
        const body = await getShortenedToolNames(organizationId(), { signal });
        const names =
          body.names && typeof body.names === "object" ? body.names : {};
        knowShortenedToolNames(names);
        // Actions' own titles, so a step says "Open new issue" as its approval card does.
        if (body.titles && typeof body.titles === "object")
          knowToolTitles(body.titles);
        return names;
      } catch (error) {
        /*
         * Refused 429 ("try again shortly"): thrown, so the query client waits it out and asks
         * again, as every read is (query-client.ts). Taken as no names, the empty answer stood for a
         * minute and steps read by their cut names meanwhile. The gate still waits no longer than
         * it did (`learnShortenedToolNames`).
         */
        if (tooManyRequests(error)) throw error;
        return {};
      }
    },
  });

/** Learn the names, waiting no longer than `withinMs` for them. */
export async function learnShortenedToolNames(
  queryClient: QueryClient,
  withinMs = 3_000,
): Promise<void> {
  await Promise.race([
    queryClient
      .ensureQueryData({
        ...shortenedToolNamesQueryOptions(),
        revalidateIfStale: true,
      })
      .catch(() => undefined),
    new Promise<void>((resolve) => setTimeout(resolve, withinMs)),
  ]);
}
