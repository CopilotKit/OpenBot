/**
 * Public-web research by role rather than by provider, shared by the server and the app.
 *
 * A skill declares `@research/search` and `@research/fetch` instead of one provider's tool names,
 * and the server matches each to that role's tool on every research connector. So a research skill
 * keeps working when a deployment switches provider, and the transcript can say "Search the web"
 * instead of naming whichever vendor answered.
 */
import { WEB_FETCH_TOOL } from "./web-fetch";

export type ResearchRole = "search" | "fetch";

/**
 * One provider's public-web research tools.
 *
 * `search` finds sources for a query and `fetch` reads pages by URL. Both are required, because a
 * Bot that can find a page and cannot read it has links and no evidence.
 */
export type ResearchTools = {
  search: string;
  fetch: string;
  /** How this provider's own parameters are best used, added to the shared guidance verbatim. */
  notes?: readonly string[];
};

const PARALLEL: ResearchTools = Object.freeze({
  search: "web_search",
  fetch: "web_fetch",
  notes: Object.freeze([
    "Generate one session_id for the conversation and reuse it on related search and fetch calls.",
    "Omit model_name unless the exact configured model identifier is known.",
  ]),
});

const EXA: ResearchTools = Object.freeze({
  search: "web_search_exa",
  fetch: "web_fetch_exa",
});

const FIRECRAWL: ResearchTools = Object.freeze({
  search: "firecrawl_search",
  fetch: "firecrawl_scrape",
});

/**
 * The research tools on each catalogue entry, by the entry's key.
 *
 * Here rather than on the entries in the server because the app labels these
 * tools too, and it cannot import the server. A key here that is not a catalogue entry is a test
 * failure, so the two lists cannot drift.
 */
export const RESEARCH_TOOLS: Readonly<Record<string, ResearchTools>> =
  Object.freeze({
    parallel: PARALLEL,
    "parallel-authenticated": PARALLEL,
    exa: EXA,
    "exa-authenticated": EXA,
    firecrawl: FIRECRAWL,
    "firecrawl-authenticated": FIRECRAWL,
  });

/** What a research call is called on screen, whichever provider made it. */
export const RESEARCH_ROLE_LABELS: Readonly<Record<ResearchRole, string>> =
  Object.freeze({ search: "Search the web", fetch: "Read web pages" });

/** The research role a tool on this server plays, or null when it plays none. */
export function researchRoleOfTool(
  server: string,
  tool: string,
): ResearchRole | null {
  const research = Object.hasOwn(RESEARCH_TOOLS, server)
    ? RESEARCH_TOOLS[server]
    : undefined;
  if (research?.search === tool) return "search";
  if (research?.fetch === tool) return "fetch";
  return null;
}

/**
 * Shaped like a `serverId/toolName` ref so a declaration passes the same check as any other, and
 * starting with a character no server id may contain, so it can never be mistaken for one.
 */
export const RESEARCH_ROLE_PREFIX = "@research";

export const RESEARCH_ROLES: readonly { ref: string; label: string }[] = [
  { ref: `${RESEARCH_ROLE_PREFIX}/search`, label: RESEARCH_ROLE_LABELS.search },
  { ref: `${RESEARCH_ROLE_PREFIX}/fetch`, label: RESEARCH_ROLE_LABELS.fetch },
];

/** The research role a skill's tool ref names, or null when it names a server's own tool. */
export function researchRoleOf(ref: string): ResearchRole | null {
  const [prefix, role, extra] = ref.split("/");
  if (prefix !== RESEARCH_ROLE_PREFIX || extra !== undefined) return null;
  return role === "search" || role === "fetch" ? role : null;
}

/**
 * The research role a tool plays, from the name a model is offered it under, or null.
 *
 * Granted tools reach a model as `mcp__<server>__<tool>`. A Bot running its own loop sees only those
 * names, not the refs the server holds, so this is how it learns whether it was offered a search
 * tool on this run.
 *
 * OpenBot's own page read (`openbot_web_fetch`, ./web-fetch.ts) reads pages by URL too, so it is a
 * fetch wherever a step is sorted by what it does: drawn as the pages it read, and a page it read
 * vouching for links on its own site as a research app's read does.
 */
export function researchRoleOfToolName(name: string): ResearchRole | null {
  if (name === WEB_FETCH_TOOL) return "fetch";
  if (!name.startsWith("mcp__")) return null;
  const rest = name.slice("mcp__".length);
  const separator = rest.indexOf("__");
  if (separator <= 0) return null;
  return researchRoleOfTool(
    rest.slice(0, separator),
    rest.slice(separator + 2),
  );
}

/**
 * A PAGE A RESEARCH APP COULD NOT READ IS NEVER A SOURCE.
 *
 * FOUND IN THE PER-MODEL ROUND (18 Dec 2026). A Bot cited a source whose read had failed: the fetch
 * said the page was unreadable, and a name from it still appeared as a source. Read live the same
 * day, each research app answers a failed read as a call that worked: Firecrawl's scrape of a page
 * that answers 404 sends the site's not-found page whole, its markdown, its title ("Exa | Search API
 * for AI Agents") and its site name, with `metadata.statusCode: 404`; Parallel's fetch lists the page
 * under `errors` beside `results`; Exa's says `Error fetching <url>: CRAWL_NOT_FOUND` after the pages
 * it read. None sets `isError`, so the server wrote each asked address down as a site read, and a
 * title from an error page reached the model as if it were the page.
 *
 * THE LEADERS (read 18 Dec 2026). Claude's `web_fetch` answers a failed read with an error code and no
 * content (`web_fetch_tool_result_error`, `url_not_accessible`), and its citations point into a
 * document that was returned (platform.claude.com/docs/en/agents-and-tools/tool-use/web-fetch-tool);
 * Gemini's URL context gives each address its own retrieval status (`url_retrieval_status`,
 * docs.cloud.google.com/vertex-ai/generative-ai/docs/url-context); OpenAI's citations are annotations
 * on content it retrieved (developers.openai.com/api/docs/guides/tools-web-search). So a page that
 * failed has nothing to cite, and is never listed as read.
 */

/** Why an object in a research answer stands for a page that was not read, or undefined. */
export function notReadReason(value: unknown): string | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return;
  const entry = value as Record<string, unknown>;
  // Already marked by OpenBot (`withUnreadPagesMarked`).
  if (typeof entry.not_read === "string") return entry.not_read;
  const metadata =
    entry.metadata &&
    typeof entry.metadata === "object" &&
    !Array.isArray(entry.metadata)
      ? (entry.metadata as Record<string, unknown>)
      : {};
  const status = [
    entry.http_status_code,
    entry.statusCode,
    entry.status_code,
    metadata.statusCode,
    metadata.status_code,
  ].find((code): code is number => typeof code === "number");
  if (status !== undefined && status >= 400)
    return `the site answered ${status}${typeof metadata.error === "string" ? ` ${metadata.error}` : typeof entry.error === "string" ? ` ${entry.error}` : ""}`;
  if (typeof entry.error_type === "string") return entry.error_type;
  if (
    typeof entry.status === "string" &&
    /^(?:error|failed|failure)$/i.test(entry.status)
  )
    return typeof entry.error === "string" ? entry.error : entry.status;
  return undefined;
}

/** The address an entry of a research answer is about: its own, or its metadata's. */
function addressOf(entry: Record<string, unknown>): string | undefined {
  const metadata =
    entry.metadata &&
    typeof entry.metadata === "object" &&
    !Array.isArray(entry.metadata)
      ? (entry.metadata as Record<string, unknown>)
      : {};
  for (const value of [
    entry.url,
    entry.link,
    entry.id,
    metadata.sourceURL,
    metadata.url,
  ])
    if (typeof value === "string" && /^https?:\/\//i.test(value)) return value;
  return undefined;
}

/** A page a research answer says it could not read, and why. */
export type UnreadPage = { url: string; reason: string };

/** Exa's line for a page it could not read: `Error fetching <url>: CRAWL_NOT_FOUND`. */
const EXA_NOT_READ = /^Error fetching (https?:\/\/\S+?):\s*(.+)$/gm;

function parsed(text: string): unknown {
  const trimmed = text.trim();
  if (!trimmed.startsWith("{") && !trimmed.startsWith("[")) return undefined;
  try {
    return JSON.parse(trimmed);
  } catch {
    return undefined;
  }
}

/**
 * A research answer with every page it could not read marked as such and holding nothing from that
 * page: in JSON, each such entry (a not-found page's markdown and title, an error under `errors`)
 * becomes `{ url, not_read }`; in text, Exa's own line already holds nothing of the page. With the
 * pages it could not read, and whether it read none at all.
 */
export function withUnreadPagesMarked(answer: string): {
  text: string;
  unread: UnreadPage[];
  readNone: boolean;
} {
  const unread: UnreadPage[] = [];
  const json = parsed(answer);
  if (json === undefined) {
    for (const match of answer.matchAll(EXA_NOT_READ))
      if (match[1] && match[2])
        unread.push({ url: match[1], reason: match[2].trim() });
    const rest = answer.replace(EXA_NOT_READ, "").trim();
    return { text: answer, unread, readNone: unread.length > 0 && !rest };
  }
  let read = 0;
  const marked = (value: unknown, depth: number): unknown => {
    if (depth > 6) return value;
    if (Array.isArray(value))
      return value.map((item) => marked(item, depth + 1));
    if (!value || typeof value !== "object") return value;
    const entry = value as Record<string, unknown>;
    const url = addressOf(entry);
    const reason = url ? notReadReason(entry) : undefined;
    if (url && reason) {
      unread.push({ url, reason });
      return { url, not_read: reason };
    }
    if (url) read += 1;
    return Object.fromEntries(
      Object.entries(entry).map(([key, inner]) => [
        key,
        key === "metadata" ? inner : marked(inner, depth + 1),
      ]),
    );
  };
  const result = marked(json, 0);
  if (unread.length === 0) return { text: answer, unread, readNone: false };
  return {
    text: JSON.stringify(result, null, answer.includes("\n") ? 2 : undefined),
    unread,
    readNone: read === 0,
  };
}

/**
 * The search apps a Bot holding none may offer the person, by a name the app card resolves.
 *
 * Titles of the free catalogue entries, because `show_app_access` resolves an app's key or title and
 * nothing more general: there is no app called "search". All of them rather than one, because which
 * search app a deployment uses is the administrator's choice. A name here that is not a research
 * entry's title is a test failure, so the list cannot drift from the catalogue.
 */
export const RESEARCH_APP_NAMES: readonly string[] = Object.freeze([
  "Parallel Search",
  "Exa Search",
  "Firecrawl",
]);
