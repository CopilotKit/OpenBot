/**
 * What shortened app action names stand for, and the titles actions gave themselves, so the phone draws a step by the
 * action's own name, the one its approval card says ("Open new issue", not "Create issue"), as the web app does
 * (app/src/lib/plugins/tool-names.ts). One table from the server (getShortenedToolNames), learned into the same
 * naming the web app uses (./tool-names-learn.ts), for every Bot alike: built-in or connected.
 *
 * A screen that draws steps reads it with `useToolNames`, so it is drawn again once the names are learned.
 *
 * NEVER IN THE WAY. A server that does not answer, or does not know the question, leaves the names as they are: steps
 * read as they did.
 */
import { ORGANIZATION_ID } from "./api";
import { getShortenedToolNames } from "./api/generated/apps/apps";
import { learnToolNames } from "./tool-names-learn";
import { useLoad } from "./use-load";

/** An app added later brings its own long names and titles; a minute is soon enough to learn them. */
const TOOL_NAMES_FRESH_MS = 60_000;

/** Reads the table and learns it; a failed read learns nothing and is never an error. */
async function readToolNames(signal: AbortSignal): Promise<number> {
  try {
    return learnToolNames(
      await getShortenedToolNames(ORGANIZATION_ID, { signal }),
    );
  } catch {
    return 0;
  }
}

/** For a screen that draws steps: learns the names, and is drawn again once they are learned. */
export function useToolNames(): number {
  return (
    useLoad({
      queryKey: ["apps", "toolNames"],
      queryFn: ({ signal }) => readToolNames(signal),
      staleTime: TOOL_NAMES_FRESH_MS,
    }).data ?? 0
  );
}
