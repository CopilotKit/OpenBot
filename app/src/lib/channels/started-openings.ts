import { personalMemory } from "@/lib/personal-memory";
import { plainWords } from "@/lib/shared-conversations/mention-parts";

/**
 * The words this page started each conversation with, until the server's own `opening` for it is in
 * the conversation lists (`untitledLine`, lib/channels/label.ts).
 *
 * A conversation exists before its first message has reached the server, and the lists hear of it
 * first: for that moment its row had nothing to say but "New conversation", which under a Bot in the
 * Bots panel stood right below that Bot's New conversation row, two rows of one name. The person's
 * own words are what the row says once the server has them, so they are said from the start.
 *
 * Only this page's own starts, in memory: a reload reads the server's lines, which by then have them.
 */
// The person's words: theirs alone (`personalMemory`), and forgotten with the page when they sign out.
const openings = personalMemory<string>("openbot:started-opening:");

/**
 * Note the words a conversation was started with, a Bot picked by id as "@Name", as the server's
 * opening reads it (`plainWords`). Blank words, a file alone, note nothing.
 */
export function noteStartedOpening(channelId: string, words: string): void {
  const opening = plainWords(words).trim();
  if (opening) openings.set(channelId, opening);
}

/** The words this page started a conversation with, if it started it. */
export function startedOpening(channelId: string): string | undefined {
  return openings.get(channelId);
}
