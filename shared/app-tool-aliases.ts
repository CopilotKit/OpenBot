/**
 * One app tool, whichever connector provides the app. Shared by the server and the app.
 *
 * WHY IT EXISTS. A skill names the tools it needs as `serverId/toolName` refs, and the skills OpenBot
 * ships name them in OpenBot's own connectors' words: `google-drive/search_files`. The same app
 * reached through another connector publishes the same tool under that connector's name: Composio's
 * Google Drive offers `GOOGLEDRIVE_FIND_FILE`, on a server whose id this deployment chose. Matching a
 * declaration only by its exact ref meant "Find a document" loaded nothing for anybody whose Drive
 * came through Composio: an offered feature that did nothing for them.
 *
 * HOW IT RESOLVES. Like a research role (`./research.ts`), and like an MCP client, which finds a tool
 * by what the connected servers list at the time, never by a name fixed in advance: a declared tool
 * matches its own ref, and the same tool under any connector's name below. Still only among what a
 * Bot was granted; a declaration grants nothing.
 *
 * ONE LIST, READ BY BOTH SIDES. The server loads tools from it (`selection.ts`) and the app shows a
 * declaration as available from it (skill overview, tool picker), so what a skill is shown to use is
 * what it loads. A test holds every app tool a shipped skill names to an entry here.
 *
 * A CONNECTOR'S NAME, NOT ITS SERVER. Composio's names carry their toolkit (`GOOGLEDRIVE_`,
 * `NOTION_`), so a name alone says which app it is, on whatever server id it was added under.
 */
export const APP_TOOL_ALIASES: Readonly<Record<string, readonly string[]>> =
  Object.freeze({
    // Google Drive: OpenBot's own Drive connector, and Composio's `googledrive`.
    "google-drive/search_files": Object.freeze(["GOOGLEDRIVE_FIND_FILE"]),
    "google-drive/list_recent_files": Object.freeze(["GOOGLEDRIVE_LIST_FILES"]),
    "google-drive/get_file_metadata": Object.freeze([
      "GOOGLEDRIVE_GET_FILE_METADATA",
    ]),
    "google-drive/read_file_content": Object.freeze([
      "GOOGLEDRIVE_DOWNLOAD_FILE",
      "GOOGLEDRIVE_PARSE_FILE",
    ]),
    // Notion: Notion's own MCP server, and Composio's `notion`.
    "notion/notion-search": Object.freeze(["NOTION_SEARCH_NOTION_PAGE"]),
    "notion/notion-fetch": Object.freeze(["NOTION_GET_PAGE_MARKDOWN"]),
  });

function toolNameOf(ref: string): string | null {
  const slash = ref.indexOf("/");
  return slash <= 0 ? null : ref.slice(slash + 1);
}

/**
 * The entry a ref belongs to: its own key, or the key whose aliases hold its tool name. Null for a
 * ref no entry knows, which then matches only itself.
 */
function entryOf(ref: string): string | null {
  if (Object.hasOwn(APP_TOOL_ALIASES, ref)) return ref;
  const name = toolNameOf(ref);
  if (name === null) return null;
  for (const [key, aliases] of Object.entries(APP_TOOL_ALIASES))
    if (aliases.includes(name)) return key;
  return null;
}

/**
 * Every connector's name for the tool this ref declares, for a lookup by name: `search_files` and
 * Composio's `GOOGLEDRIVE_FIND_FILE` for `google-drive/search_files`, and the same for either. Just
 * the ref's own tool name for a ref no entry knows. A row found by one of these names is the tool
 * only when {@link isDeclaredTool} says so: `search_files` on another server is not Drive's.
 */
export function toolNamesOf(ref: string): readonly string[] {
  const entry = entryOf(ref);
  const own = toolNameOf(ref);
  if (entry === null) return own === null ? [] : [own];
  return [toolNameOf(entry) ?? entry, ...(APP_TOOL_ALIASES[entry] ?? [])];
}

/**
 * Whether a granted tool (`held`) is the tool a skill declared (`declared`): the same ref, or the
 * same app tool under another connector's name. Either side may be written in either connector's
 * words.
 */
export function isDeclaredTool(declared: string, held: string): boolean {
  if (declared === held) return true;
  const entry = entryOf(declared);
  return entry !== null && entry === entryOf(held);
}
