/**
 * The name of the tool a Bot calls to find the tools it holds but has not been shown.
 *
 * Shared because two places must agree on it: the server, which offers the tool and reads its
 * answers back (`server/src/agents/tool-search.ts`), and the conversation, which draws a call to it
 * in words rather than as the identifier (`OWN_TOOLS` in `tool-name.ts`).
 */
export const SEARCH_TOOLS = "search_tools";

/**
 * The name of the tool a connected Bot calls to run a tool its search found, by that tool's name.
 *
 * A search's answer says the tools it found can be called from the next step, and the next step is
 * sent them. An AG-UI agent that keeps the tools it started its reply with never holds them. FOUND
 * LIVE: the stock Claude Agent SDK adapter (ag-ui-claude-sdk 0.2.4) gives a reply it resumes the
 * tools of its first step, so a Bot that found Slack's tools was told "No such tool available" three
 * times and asked the person to paste their Slack messages instead.
 *
 * This one is sent from the first step, beside the search, so any Bot can call what it found in the
 * same reply. The server turns each call into a call of the tool it names, so approvals, cards, the
 * Activity record and the conversation all see that tool. A call it can't turn is answered with a
 * refusal under this name, which is the only time the conversation draws it.
 */
export const CALL_FOUND_TOOL = "call_found_tool";

/**
 * The first line of every answer the search gives, naming the tools it found, and the only line
 * anything reads names from: the server, to send those tools next, and the conversation, to say
 * which tools were found in words. The lines under it are an app's own descriptions, which must
 * not name a tool into either.
 */
export const TOOLS_FOUND_LINE = "Tools found:";

/** The tool names on a search answer's {@link TOOLS_FOUND_LINE}, and nothing from below it. */
export function toolsFound(answer: string): string[] {
  const first = answer.split("\n", 1)[0] ?? "";
  if (!first.startsWith(TOOLS_FOUND_LINE)) return [];
  return first
    .slice(TOOLS_FOUND_LINE.length)
    .split(",")
    .map((name) => name.trim())
    .filter(Boolean);
}
