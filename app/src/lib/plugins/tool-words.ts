import { appToolName } from "@openbot/shared/tool-name";
import { TOOL_VERBS as VERBS } from "@openbot/shared/tool-name-words";

/** What a list says a tool by: its stored name, the app's own title for it where it has one, and what it does. */
type ListedTool = {
  name: string;
  /** The app's own title ("Query Calendar Availability"). Missing from an app or a server without one. */
  title?: string;
  description: string;
};

/**
 * One of an app's tools as a person reads it in a list of tools, on the app's page and on a Bot's
 * What it can do: what it does, in words ("Add label to email", not `GMAIL_ADD_LABEL_TO_EMAIL`), and
 * what its description says it does.
 *
 * EVERY LIST OF AN APP'S TOOLS, Admin's too. FOUND IN DOGFOODING (9 Dec 2026): pickers listed
 * hundreds of stored names ("GITHUB_ACTIONS_DOWNLOAD_STEP_LOGS_FOR_WORKFLOW_RUN_JOB") with the
 * vendor's paragraph under each, and David: "This needs human readable AND explanation." The stored
 * name is still on the tool's own page, and a search finds a tool by it (`toolMatches`).
 */
export function toolInWords(
  serverId: string,
  tool: ListedTool,
): { label: string; summary: string | null } {
  return {
    label: listedToolName(serverId, tool),
    summary: toolSummary(tool.description),
  };
}

/**
 * Whether a search typed over a list of an app's tools finds this one: every word typed is in the
 * words the row shows (its name and what it does), or in its stored name read as words
 * (`GMAIL_SETTINGS_GET_IMAP` as "gmail settings get imap"), in any order. The row reads "Get IMAP
 * settings", so "imap settings" has to find it, and so does the stored name, pasted whole, for an
 * admin who has it from somewhere else. The vendor's whole description only when it holds what was
 * typed as one phrase ("weekly pipeline"): word by word through a paragraph that names other tools
 * and their arguments would answer a typed name with a screenful of rows that do not carry it. The
 * server searches an app's tools by the same rule (`serverToolsPage`).
 */
export function toolMatches(
  serverId: string,
  tool: ListedTool,
  typed: string,
): boolean {
  const phrase = typed.trim().toLowerCase().replace(/\s+/g, " ");
  if (!phrase) return true;
  if (tool.description.toLowerCase().includes(phrase)) return true;
  const { label, summary } = toolInWords(serverId, tool);
  const haystack = [
    label,
    // Titled by its app, it is still found by the words Activity says for it.
    toolName(serverId, tool.name),
    summary ?? "",
    tool.name,
    storedNameInWords(tool.name),
  ]
    .join(" ")
    .toLowerCase();
  return phrase.split(" ").every((word) => haystack.includes(word));
}

/**
 * How well a search finds a tool, best first, for the order of what it found: 0 when every word typed
 * is in the tool's name as the row shows it, 1 when they are in what it does or its stored name, 2
 * when only the vendor's description holds the phrase. FOUND IN THE END-TO-END TEST: "issues" listed
 * "Check if user can be assigned" and "List assignees" first, by the alphabet, and "List issues
 * assigned to the authenticated user" seventh. A person looks for a tool by its name, as a search in
 * any app ranks a title above a body.
 */
export function toolMatchRank(
  serverId: string,
  tool: ListedTool,
  typed: string,
): number {
  const words = typed.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const { label, summary } = toolInWords(serverId, tool);
  const has = (text: string) =>
    words.every((word) => text.toLowerCase().includes(word));
  if (has(label)) return 0;
  if (has(`${summary ?? ""} ${tool.name} ${storedNameInWords(tool.name)}`))
    return 1;
  return 2;
}

/** What a search found among an app's tools, those it finds by name first, in their order otherwise. */
export function byToolMatch<T extends ListedTool>(
  serverId: string,
  found: readonly T[],
  typed: string,
): T[] {
  if (!typed.trim()) return [...found];
  return found
    .map((tool, at) => ({
      tool,
      at,
      rank: toolMatchRank(serverId, tool, typed),
    }))
    .sort((a, b) => a.rank - b.rank || a.at - b.at)
    .map(({ tool }) => tool);
}

/** A stored name as plain words: `GMAIL_SEND_EMAIL` and `sendEmail` as "GMAIL SEND EMAIL", "send Email". */
function storedNameInWords(name: string): string {
  return name
    .replace(/([a-z\d])([A-Z])/g, "$1 $2")
    .replace(/[_\-.]+/g, " ")
    .trim();
}

/**
 * A tool's name in a list of tools: the words a conversation and Activity give it (`appToolName`,
 * which says a stored name the way a person would; see `nameInWords`), always as a command ("Create
 * goal", where a conversation says what was done, "Created a goal").
 */
export function toolName(serverId: string, name: string): string {
  return appToolName(serverId, name).label;
}

/**
 * A tool's name in a list, from the tool itself: the app's own title for it where it has one, and
 * otherwise the words made from its stored name ({@link toolName}). Every list and the tool's own page
 * use this, so an action reads the same on each.
 */
export function listedToolName(
  serverId: string,
  tool: { name: string; title?: string },
): string {
  return tool.title?.trim() || toolName(serverId, tool.name);
}

/**
 * The first sentence of a tool's description, or null when there is none a person can read.
 *
 * A description is written for the model. Its first sentence says what the tool does, and the rest
 * tells the model how to call it, by the ids of its parameters and of other tools (`message_id`,
 * `GMAIL_FETCH_EMAILS`, `listLabels`). The first clause before a semicolon is where the vendor's
 * summary ends and that advice starts, so it ends the sentence too. A sentence that still names an
 * id is not shown at all: a row with the tool's words and no sentence says less, but nothing wrong.
 */
export function toolSummary(description: string): string | null {
  const first = firstClause(description.trim()).trim();
  if (!first || NAMES_AN_ID.test(first)) return null;
  const plain = inPlainWords(first);
  if (!plain) return null;
  return /[.!?]$/.test(plain) ? plain : `${plain}.`;
}

/*
 * NO LOOKBEHIND IN THIS FILE, NOR ANYWHERE THE APP SHIPS. Safari reads `(?<=` and `(?<!` only from
 * 16.4, and the build is for 16.0: one here was compiled as its chunk loaded, and every Admin page
 * drew "This page couldn't be shown" in Safari 16.0 to 16.3 and in OpenBot Desktop on macOS before
 * 13.3. app/tests/older-safari-build.test.ts holds the built app to it.
 */

/** Where a description's first clause ends: a sentence's end, or a semicolon and a space. */
const CLAUSE_END = /[.!?]\s+(?=[A-Z])|;\s/;

/**
 * The text up to the first sentence's end ("." "!" or "?", then spaces and a capital, the stop kept)
 * or its first "; ", whichever comes first, or all of it.
 */
export function firstClause(text: string): string {
  const end = CLAUSE_END.exec(text);
  if (!end) return text;
  return text.slice(0, end[0].startsWith(";") ? end.index : end.index + 1);
}

/**
 * Text that names an id rather than says a thing: code in backticks, words joined by an underscore
 * (`user_id`, `GMAIL_SEND_DRAFT`), a word that starts lower case and carries a capital
 * (`listLabels`, `historyId`), or one of three or more capitalised parts (`CalendarListGet`), which
 * is longer than a brand name runs (GitHub, HubSpot).
 */
const NAMES_AN_ID =
  /`|\w_\w|\b[a-z]+[A-Z]\w*|\b[A-Z][a-z]+(?:[A-Z][a-z]+){2,}\b/;

/**
 * The vendor's sentence with the habits of text written for a model taken out, and nothing else
 * changed: the "Tool to" it opens with, how it finds a thing ("by its ID", which a person has no ID
 * to give), and words in capitals ("Permanently DELETES"). It says what the tool does, as most
 * vendors' sentences already do: "Tool to create a filter" and "Create a filter" read "Creates a
 * filter".
 */
function inPlainWords(sentence: string): string {
  const bare = sentence.replace(/^_(.*)_(\.?)$/, "$1$2");
  const command = COMMAND.test(bare);
  const plain = withoutFindingByIdIn(
    bare.replace(COMMAND, "").replace(/^tool that\s+/i, ""),
  )
    .replace(/\b[A-Z]{2,}\b(:?)/g, (word: string, label: string) => {
      const bare = word.slice(0, word.length - label.length);
      if (!shouted(bare)) return word;
      // A label keeps its capital: "CRITICAL: content" reads "Critical: content".
      return label
        ? `${bare.charAt(0)}${bare.slice(1).toLowerCase()}${label}`
        : bare.toLowerCase();
    })
    .trim();
  const said = whatItDoes(plain, command);
  return said.charAt(0).toUpperCase() + said.slice(1);
}

/**
 * What a vendor writes before the command that says what a tool does: "Tool to", "Use this tool to",
 * "Use to", "Action to", "Call this to", "Call this action to".
 */
const COMMAND =
  /^(?:(?:use this )?tool to|use to|action to|call this (?:action |tool )?to)\s+/i;

/**
 * A sentence that opens on a command, opened on what the tool does instead: "Permanently delete a
 * filter" as "Permanently deletes a filter". Past any adverbs before the verb. `command` says the
 * sentence is one whatever its first word, because "Tool to" came off it; otherwise only a verb this
 * file knows counts, and not one that names a thing ("List of").
 */
function whatItDoes(sentence: string, command: boolean): string {
  const words = sentence.split(" ");
  let at = 0;
  while (
    at < words.length - 1 &&
    ((/^[a-z]+ly$/i.test(words[at] ?? "") &&
      !VERBS.has(words[at]?.toLowerCase() ?? "")) ||
      (at > 0 && words[at]?.toLowerCase() === "and"))
  )
    at++;
  // A verb with something before it, "Batch-read" or "Sparse-update", is said by its last part.
  const word = words[at] ?? "";
  const hyphen = word.lastIndexOf("-") + 1;
  const verb = word.slice(hyphen);
  if (
    !/^[a-z]+$/i.test(verb) ||
    words[at + 1]?.toLowerCase() === "of" ||
    !(command || VERBS.has(verb.toLowerCase()))
  )
    return sentence;
  words[at] = word.slice(0, hyphen) + saysIt(verb);
  // And a second command it goes on to, on a thing of its own: "and return its state" as "and
  // returns its state". Not a word for a thing ("or archive status", "create and update events").
  for (let next = at + 1; next < words.length - 1; next++) {
    if (!/^(?:and|or)$/i.test(words[next] ?? "")) continue;
    if (VERBS.has((words[next - 1] ?? "").toLowerCase())) continue;
    let then = next + 1;
    while (/^[a-z]+ly$/i.test(words[then] ?? "") && then < words.length - 1)
      then++;
    if (
      VERBS.has(words[then] ?? "") &&
      /^(?:a|an|the|it|its|them|their)$/i.test(words[then + 1] ?? "")
    )
      words[then] = saysIt(words[then] ?? "");
  }
  return words.join(" ");
}

/** "create" as "creates", "fetch" as "fetches", "query" as "queries", "lookup" as "looks up". */
function saysIt(verb: string): string {
  const lower = verb.toLowerCase();
  const said =
    lower === "lookup"
      ? "looks up"
      : lower === "have"
        ? "has"
        : /[^aeiou]y$/.test(lower)
          ? `${lower.slice(0, -1)}ies`
          : /(?:s|sh|ch|x|z|o)$/.test(lower)
            ? `${lower}es`
            : `${lower}s`;
  return verb.charAt(0) === verb.charAt(0).toUpperCase()
    ? said.charAt(0).toUpperCase() + said.slice(1)
    : said;
}

/**
 * How a tool finds a thing by its ID: "by ID", "by its ID", "by thread ID", "using its ID", "by
 * message and attachment IDs", and "identified by its ID" or "specified by its ID", with the commas
 * around it. Never where it orders or filters rather than finds ("sorted by ID": {@link ORDERS_BY}).
 * The spaces before "by" are a group of their own, so where "by" starts is known.
 */
const BY_ITS_ID =
  /(,?\s+(?:identified|specified))?(\s+)(?:by|using)\s+(?:its\s+|their\s+|the\s+)?(?:[a-z]+\s+(?:and\s+[a-z]+\s+)?)?IDs?\b(,)?/g;

/** The text before a "by" or "using" that orders or filters rather than finds: "sorted by ID". */
const ORDERS_BY = /\b(?:sorted|ordered|filterable|filtered|filtering)\s+$/;

/**
 * `sentence` with each {@link BY_ITS_ID} that finds a thing taken out ({@link withoutFindingById}).
 *
 * One that orders or filters is not a match at all, and the search goes on from the next character,
 * just as a regular expression looks past a place its lookbehind refuses: the same matches, found
 * without a lookbehind.
 */
export function withoutFindingByIdIn(sentence: string): string {
  let out = "";
  let from = 0;
  BY_ITS_ID.lastIndex = 0;
  for (
    let match = BY_ITS_ID.exec(sentence);
    match;
    match = BY_ITS_ID.exec(sentence)
  ) {
    const [found, named, spaces, comma] = match;
    const by = match.index + (named?.length ?? 0) + (spaces?.length ?? 0);
    if (ORDERS_BY.test(sentence.slice(0, by))) {
      BY_ITS_ID.lastIndex = match.index + 1;
      continue;
    }
    out +=
      sentence.slice(from, match.index) +
      withoutFindingById(found, named, comma, match.index, sentence);
    from = match.index + found.length;
  }
  return out + sentence.slice(from);
}

/**
 * One {@link BY_ITS_ID} taken out, or left where the ID is one of the things a tool finds by, which a
 * person can give the others of: "by its ID or name", "by its channel ID and timestamp", "by their IDs
 * (or a specified unique property)", "by ID, email, name, or other text". An "and" that goes on to
 * what the tool does is not one of them: "by ID and removes it from messages".
 */
export function withoutFindingById(
  found: string,
  named: string | undefined,
  comma: string | undefined,
  at: number,
  sentence: string,
): string {
  const rest = sentence.slice(at + found.length);
  const oneOfSeveral = comma
    ? /^\s+(?!\w+ing\b)[^,.]+,/.test(rest)
    : /^\s*\(?or\b|^\s+and\s+(?!\w+(?:s|ing)\b)/.test(rest);
  if (oneOfSeveral) return found;
  // "policy, identified by its ID, from" reads "policy from".
  return named?.startsWith(",") ? "" : (comma ?? "");
}

/**
 * Whether a word in capitals is a word said loudly ("DELETES", "PENDING") or a name written that way
 * (ID, CRM, HTML, IMAP). Five letters or more is a word, but for the few longer names vendors use;
 * four or fewer is a name, but for the few short words they capitalise. Both lists are what Composio's
 * Gmail, GitHub, HubSpot, Slack, Google Calendar, Google Drive and Notion descriptions use.
 */
function shouted(word: string): boolean {
  return word.length >= 5 ? !LONG_NAMES.has(word) : SHORT_WORDS.has(word);
}
const LONG_NAMES = new Set([
  "ASCII",
  "CNAME",
  "GRAPHQL",
  "HTTPS",
  "LICENSE",
  "OAUTH",
  "README",
  "SARIF",
]);
const SHORT_WORDS = new Set([
  "ALL",
  "ANY",
  "CALL",
  "MUST",
  "NEW",
  "NOT",
  "NOTE",
  "ONLY",
  "TASK",
]);
