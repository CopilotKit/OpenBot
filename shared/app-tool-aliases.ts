/**
 * One app tool, whichever connector provides the app. Shared by the server and the app.
 *
 * WHY IT EXISTS. A skill names the tools it needs as `serverId/toolName` refs, and the skills OpenBot
 * ships name them in OpenBot's own connectors' words: `google-drive/search_files`. The same app
 * reached through a broker publishes the same tool under that broker's name: Composio's Google Drive
 * offers `GOOGLEDRIVE_FIND_FILE`, Arcade's offers `GoogleDrive.SearchFiles`. Matching a declaration
 * only by its exact ref meant "Find a document" loaded nothing for anybody whose Drive came through
 * a broker: an offered feature that did nothing for them.
 *
 * HOW IT RESOLVES. Like a research role (`./research.ts`), and like an MCP client, which finds a tool
 * by what the connected servers list at the time, never by a name fixed in advance: a declared tool
 * matches its own ref, and the same tool under any connector's name below. Still only among what a
 * Bot was granted; a declaration grants nothing.
 *
 * ONE LIST, READ BY BOTH SIDES. The server loads tools from it (`selection.ts`) and the app shows a
 * declaration as available from it (skill overview, tool picker), so what a skill is shown to use is
 * what it loads.
 *
 * EVERY CONNECTOR, OR IT DOES NOT COMPILE. Each entry names its tool on every broker in
 * {@link BROKER_ID_PREFIXES}, so a broker added there is a type error until every entry says what it
 * is called on it. Tests hold every app tool a shipped skill names to an entry, every broker OpenBot
 * runs to {@link BROKER_ID_PREFIXES}, and every name here to that broker's recorded catalogue.
 */

/**
 * The brokers OpenBot connects apps through, by how a server id they mint starts: `composio-<slug>`
 * and `arcade-<Toolkit>`. The server's own table (`BROKERED_PROFILE`) is held to this by a test.
 */
export const BROKER_ID_PREFIXES = Object.freeze({
  composio: "composio-",
  arcade: "arcade-",
} as const);

export type Broker = keyof typeof BROKER_ID_PREFIXES;

/**
 * One tool's name on each broker. Composio's is its action slug, which carries the toolkit
 * (`GOOGLEDRIVE_FIND_FILE`). Arcade's is its qualified name (`GoogleDrive.SearchFiles`): the toolkit
 * is the server id (`arcade-GoogleDrive`) and the rest is the tool's name there (`SearchFiles`).
 * Several of OpenBot's tools may be one broker tool, where the broker folds them into one.
 */
export type BrokerNames = { readonly [broker in Broker]: readonly string[] };

export const APP_TOOLS: Readonly<Record<string, BrokerNames>> = Object.freeze({
  // Google Drive: OpenBot's own Drive connector (Google's Drive MCP names), Composio's `googledrive`,
  // Arcade's `GoogleDrive`.
  "google-drive/search_files": {
    composio: ["GOOGLEDRIVE_FIND_FILE"],
    arcade: ["GoogleDrive.SearchFiles"],
  },
  "google-drive/list_recent_files": {
    composio: ["GOOGLEDRIVE_LIST_FILES"],
    // Arcade has no listing of recent files; its search orders by last modified.
    arcade: ["GoogleDrive.SearchFiles"],
  },
  "google-drive/get_file_metadata": {
    composio: ["GOOGLEDRIVE_GET_FILE_METADATA"],
    // Arcade's GetFile answers a file's details and its text in one call.
    arcade: ["GoogleDrive.GetFile"],
  },
  "google-drive/read_file_content": {
    composio: ["GOOGLEDRIVE_DOWNLOAD_FILE", "GOOGLEDRIVE_PARSE_FILE"],
    arcade: ["GoogleDrive.GetFile"],
  },
  // Notion: Notion's own MCP server, Composio's `notion`, Arcade's `Notion`.
  "notion/notion-search": {
    composio: ["NOTION_SEARCH_NOTION_PAGE"],
    arcade: ["Notion.SearchObjects"],
  },
  "notion/notion-fetch": {
    composio: ["NOTION_GET_PAGE_MARKDOWN"],
    arcade: ["Notion.GetPageContent"],
  },
});

/** @deprecated Composio's names alone, as this list first held them. Read {@link APP_TOOLS}. */
export const APP_TOOL_ALIASES: Readonly<Record<string, readonly string[]>> =
  Object.freeze(
    Object.fromEntries(
      Object.entries(APP_TOOLS).map(([ref, names]) => [ref, names.composio]),
    ),
  );

function split(ref: string): { server: string; tool: string } | null {
  const slash = ref.indexOf("/");
  return slash <= 0
    ? null
    : { server: ref.slice(0, slash), tool: ref.slice(slash + 1) };
}

/** Whether this entry is the tool `ref` names: its own ref, or its name on a broker. */
function holds(key: string, names: BrokerNames, ref: string): boolean {
  if (ref === key) return true;
  const parts = split(ref);
  if (parts === null) return false;
  // Composio's names carry their toolkit, so the name alone says which app, on whatever server id.
  if (names.composio.includes(parts.tool)) return true;
  const arcade = BROKER_ID_PREFIXES.arcade;
  return (
    parts.server.startsWith(arcade) &&
    names.arcade.includes(`${parts.server.slice(arcade.length)}.${parts.tool}`)
  );
}

/** The entries `ref` is one of. Empty for a ref no entry knows, which then matches only itself. */
function entriesOf(ref: string): string[] {
  return Object.entries(APP_TOOLS)
    .filter(([key, names]) => holds(key, names, ref))
    .map(([key]) => key);
}

/**
 * Every connector's tool name for what this ref declares, for a lookup by name: `search_files`,
 * Composio's `GOOGLEDRIVE_FIND_FILE` and Arcade's `SearchFiles` for `google-drive/search_files`.
 * Just the ref's own tool name for a ref no entry knows. A row found by one of these names is the
 * tool only when {@link isDeclaredTool} says so: `search_files` on another server is not Drive's.
 */
export function toolNamesOf(ref: string): readonly string[] {
  const entries = entriesOf(ref);
  const own = split(ref)?.tool;
  if (entries.length === 0) return own === undefined ? [] : [own];
  const names = entries.flatMap((key) => {
    const entry = APP_TOOLS[key];
    return [
      split(key)?.tool ?? key,
      ...(entry?.composio ?? []),
      ...(entry?.arcade ?? []).map((name) => name.slice(name.indexOf(".") + 1)),
    ];
  });
  return [...new Set(names)];
}

/**
 * Whether a granted tool (`held`) is the tool a skill declared (`declared`): the same ref, or the
 * same app tool under another connector's name. Either side may be written in any connector's words.
 */
export function isDeclaredTool(declared: string, held: string): boolean {
  if (declared === held) return true;
  const wanted = entriesOf(declared);
  return (
    wanted.length > 0 && entriesOf(held).some((one) => wanted.includes(one))
  );
}
