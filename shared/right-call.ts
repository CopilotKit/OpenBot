import { CALL_FOUND_TOOL, SEARCH_TOOLS } from "./tool-search";

/**
 * THE RIGHT CALL, SAID AT EVERY WRONG DOOR. One home, for the server and the app, for the sentence a
 * Bot is given when it names a tool it holds at a door that can't run it: the skill loader, the skill
 * reader, a call of a name it holds the tool by under another, a found call that doesn't fit. Each
 * door says what happened in its own words, then this: the tool's name and the exact call that
 * reaches it.
 *
 * WHY. FOUND IN THE LIVE RE-RECORDINGS OF THE STOCK PYDANTIC AI LANES (16 Dec 2026, gpt-4o-mini).
 * After the person answered its question, the Bot reached for the seed shop's tool through the skill
 * tools: `read_skill("fernhill-seed-shop__look_up_seed_stock")`, `openbot_load_skill("look_up_seed_stock")`.
 * Answered "there is no skill called that, call list_skills", it listed skills and asked the person
 * again, and never searched (0 of 5 live replays of that step). Answered with the tool's name and the
 * search that loads it, it searched with the exact `select:` (5 of 5). The run itself had lost
 * nothing: the resumed request held the same tools and guidance, byte for byte, as the run's start.
 *
 * CLAUDE CODE'S WAY (measured from its own transcripts on this Mac, 17 Dec 2026). A wrong door names
 * the right one: "No such tool available: Grep. Grep is not available in this session — search file
 * contents with `grep` via the Bash tool instead."; and a deferred tool called before it was loaded
 * is told "Load the tool first: call ToolSearch with query "select:Monitor", then retry this call."
 */

/**
 * The tool a name stands for among the names a run holds tools by, where the Bot gave it another way:
 * the whole name, that name without `mcp__` (what an endpoint is sent), or the action alone. Undefined
 * where none answers to it, or where two do: an action two apps share is never guessed.
 */
export function heldToolNamed(
  asked: string,
  held: Iterable<string>,
): string | undefined {
  const given = asked.trim().toLowerCase();
  if (!given) return undefined;
  // And the action of a name joined to its app's another way ("Fernhill Orders.look_up_order",
  // "fernhill-orders/look_up_order"), as a Bot told the two apart has written it.
  const joined = /[./]/.test(given) ? given.split(/[./]/).at(-1) : undefined;
  const wanted = new Set([given, ...(joined ? [joined] : [])]);
  const matches = new Set<string>();
  for (const name of held) {
    const bare = name.replace(/^mcp__/, "");
    const action = bare.includes("__")
      ? bare.slice(bare.lastIndexOf("__") + 2)
      : bare;
    if ([name, bare, action].some((form) => wanted.has(form.toLowerCase())))
      matches.add(name);
  }
  return matches.size === 1 ? [...matches][0] : undefined;
}

/** How a Bot reaches a tool it holds, as far as the door that answers knows. */
export type ReachedBy = {
  /** What finds a waiting tool: `search_tools`, or the provider's own search. */
  search?: string;
  /**
   * Whether the tool is in front of the Bot (called by name), waiting behind the search, or not
   * known at this door (both are said).
   */
  inFront?: boolean;
  /**
   * The tool's arguments as the JSON text the call carries, where the door knows them (a found call
   * that didn't fit: the fields its definition takes, what the Bot sent, a `<placeholder>` for each
   * required one it left out). Then the call is written out whole ({@link foundCallLine}), not
   * described.
   */
  args?: string;
};

/**
 * One call of a found tool through `call_found_tool`, written out whole: its exact name, and its
 * arguments as JSON text. A line a Bot can copy as it stands, and a test can read back as JSON after
 * `call_found_tool `.
 *
 * FOUND LIVE (#2665, 16 Dec 2026): a Bot told only to "call it again with its arguments" sent the
 * same bad call or asked the person; given this line, it retried at once. Claude Code's wrong doors
 * end the same way: the exact next call ("call ToolSearch with query \"select:Monitor\", then retry
 * this call"), and the tool's input schema beside it.
 */
export function foundCallLine(tool: string, args: string): string {
  return `${CALL_FOUND_TOOL} ${JSON.stringify({ name: tool, arguments: args })}`;
}

/** The call that reaches a tool the Bot holds, written out. */
export function rightCallFor(tool: string, reached: ReachedBy = {}): string {
  if (reached.args !== undefined && reached.inFront !== true)
    return `To use it, call ${CALL_FOUND_TOOL} with its exact name and its arguments as JSON text, like this:\n${foundCallLine(tool, reached.args)}`;
  const search = reached.search ?? SEARCH_TOOLS;
  const load =
    search === SEARCH_TOOLS
      ? `call ${SEARCH_TOOLS} with "select:${tool}" for its arguments, then call it as that answer says (through ${CALL_FOUND_TOOL} with its name and arguments, unless it is then in front of you)`
      : `search for "${tool}" with ${search}, then call it by name with the arguments its definition gives`;
  if (reached.inFront === true)
    return `Call ${tool} directly, with the arguments its definition gives.`;
  if (reached.inFront === false) return `To use it, ${load}.`;
  return `To use it, call ${tool} directly if it is in front of you; otherwise ${load}.`;
}

/**
 * The answer at a door that was handed the name of a tool the Bot holds: what the door is not, the
 * tool it named, and the call that reaches it. `door` says what the name was taken for ("a skill").
 */
export function wrongDoorAnswer(input: {
  asked: string;
  tool: string;
  door: string;
  reached?: ReachedBy;
}): string {
  const { asked, tool, door, reached } = input;
  const named = asked.trim() === tool ? tool : `${asked.trim()} (${tool})`;
  return `${named} is not ${door}: it is a tool, so nothing was loaded or run here. ${rightCallFor(tool, reached)}`;
}
