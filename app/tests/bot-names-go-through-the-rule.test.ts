import { expect, setDefaultTimeout, test } from "bun:test";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";

// It reads a directory tree (scripts/test-timeouts.ts): bun's 5 s default is too close.
setDefaultTimeout(15_000);

/**
 * EVERY NAME THE NEW DESIGN SAYS FOR A BOT GOES THROUGH THE ONE RULE.
 *
 * In OpenBot 1.5 the Chief of Staff became the Inbox (docs/proactivity.md, "Where the Chief of Staff
 * went"), but the server still makes its Bot, named "Chief of Staff", for everyone who uses a Bot.
 * The lists hid it through one rule (shared/coordinator.ts, read in by
 * app/src/lib/chief-of-staff/coordinator.ts), yet on staging (1.5, build 328) a finding's subthread
 * said "Chief of Staff is driving", with Back to Chief of Staff over it: the driver bar and the
 * heading took the name straight from the Bot list, past the rule. Fixing the two screens would
 * leave the next one to do the same.
 *
 * So two checks, over the new design's conversation, Inbox, shell and Bot-tool code, and the phone's:
 *
 * 1. A file that holds a Bot as the server named it (the Bot list, one Bot's read, a panel's Bot, a
 *    read whose rows carry Bots' names: see READS_BOT_LIST) and says a Bot's `.name` reads the rule
 *    too (`useListedBot`, `useNamedBot`, `useNamedBots`, `useListedBots`, or the shared rule itself).
 * 2. A file that says "{Bot} is driving" says the rule's words for the checks too (`CHECKS_SAID`).
 *
 * And a third over the whole app: a settings or Routines card is drawn only from a tool's answer
 * that went through the rule (`useNamedAnswer`), since the answer names its Bots as the server wrote
 * them.
 *
 * Each exception below says why, and the list only shrinks: an exception that no longer needs to be
 * here fails until it is taken off. This is how the screen guide's route list is held
 * (app/tests/screen-guide-routes.test.ts).
 */

const repo = join(import.meta.dir, "..", "..");

/** The new design's code that names Bots: conversations, the Inbox, the shell, Bot tools, the phone. */
const SCANNED = [
  "app/src/components/main-chat",
  "app/src/components/redesign-shell",
  "app/src/components/inbox",
  "app/src/components/channels",
  "app/src/components/settings-tools",
  // The Tasks list's entries and a look's card in chat, the plan panel and Routines & triggers in it,
  // and the checks' suggestions: found naming "Chief of Staff" in 1.5 (E2E, build 357).
  "app/src/components/tasks-list",
  "app/src/components/planning",
  "app/src/components/plan-admin",
  "app/src/components/suggestions",
  "app/src/routes/_authed/_app/channel",
  "app/src/routes/_authed/_app/group",
  "mobile/src/main-chat",
  "mobile/app/conversation.tsx",
];

/**
 * Holds a Bot as the server named it: the Bot list, one Bot's read, a panel handed a Bot, or a read
 * whose rows carry their Bots' names (a task's Bots, the Bots a finding came from, a Bot gone from the
 * list). The server writes the coordinator's stored name, "Chief of Staff", into every one of them.
 */
const READS_BOT_LIST =
  /agentListQueryOptions|agentQueryOptions|\bagentProfiles\b|\bscopeBots\(|\bPlanBot\b|\bTaskListBot\b|\bCheckInItemOriginBot\b|\boriginBots\b|\bLostBotItems\b|\bbot:\s*Bot\b/;
/** Says a Bot's name. */
const SAYS_A_NAME = /\.name\b|\.botName\b/;
/** Reads the one rule. */
const READS_THE_RULE =
  /@\/lib\/chief-of-staff\/coordinator|@openbot\/shared\/coordinator|\.\.?\/(?:\.\.\/)*(?:src\/)?(?:coordinator|use-listed-bots)"/;
/** Says "{Bot} is driving", in code rather than in a comment. */
const SAYS_BOT_DRIVING =
  /(?:\.name\}?|\]\s*\?\?\s*"[^"]*"\}?|\}) is driving|^\s*" is driving/;
/** The rule's words for the checks across Bots. */
const SAYS_CHECKS = /\bCHECKS_SAID\b/;

/**
 * Files that read the Bot list and name a Bot without the rule, or say "{Bot} is driving" without its
 * words for the checks, each with why. ONLY SHRINKS.
 */
const EXCEPTIONS: Readonly<Record<string, string>> = {
  "app/src/components/settings-tools/manage-shared-conversation-card.tsx":
    "Its Bots' names are the tool's answer's, renamed by the rule before any card reads it (settings-tool-card.tsx, `useNamedAnswer`), which the third test holds.",
  "app/src/components/tasks-list/look-card.tsx":
    "Its `.name` is an event's (`args.event.name`); its entries' Bots are named by `EntryBots` (tasks-list/parts.tsx), which reads the rule.",
  "app/src/components/planning/plan-heading.tsx":
    "Its `.name` is the side panel's (`current.name`); it names no Bot, only opens the panel, whose title and views name it by the rule.",
};

function files(path: string): string[] {
  const full = join(repo, path);
  if (!existsSync(full)) return [];
  if (statSync(full).isFile()) return [path];
  return readdirSync(full, { recursive: true, encoding: "utf8" })
    .filter((name) => /\.tsx?$/.test(name) && !/\.test\.tsx?$/.test(name))
    .map((name) => join(path, name));
}

/** The file's code, with its comments taken out, so a comment that says the words doesn't count. */
function code(path: string): string {
  return readFileSync(join(repo, path), "utf8")
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .split("\n")
    .filter((line) => !/^\s*\/\//.test(line))
    .join("\n");
}

function offenders(): Map<string, string> {
  const found = new Map<string, string>();
  for (const path of SCANNED.flatMap(files)) {
    const text = code(path);
    const rel = relative(repo, join(repo, path));
    if (
      READS_BOT_LIST.test(text) &&
      SAYS_A_NAME.test(text) &&
      !READS_THE_RULE.test(text)
    )
      found.set(rel, "reads the Bot list and names a Bot without the rule");
    else if (
      text.split("\n").some((line) => SAYS_BOT_DRIVING.test(line)) &&
      !SAYS_CHECKS.test(text)
    )
      found.set(rel, 'says "{Bot} is driving" without the checks\' words');
  }
  return found;
}

test("every name the new design says for a Bot goes through the one rule", () => {
  const unexplained = [...offenders()]
    .filter(([path]) => !(path in EXCEPTIONS))
    .map(([path, why]) => `${path}: ${why}`);
  expect(unexplained).toEqual([]);
});

/** Looks up the card or approval body that draws a settings or Routines tool's answer. */
const DRAWS_A_CARD = /\bsettings(?:ToolCard|ApprovalBody)For\(/;
/** Reads the one rule for a tool's answer. */
const NAMES_THE_ANSWER = /\buseNamedAnswer\(/;
/** Hands the card the answer as the server wrote it, past the rule. */
const RAW_ANSWER =
  /\b(?:output|args|change)=\{(?:read\.output|settingsArgs\(args\)|args|change)\}/;

/**
 * Every file that draws a settings or Routines card, and the card's approval body: the one place a
 * card gets the server's answer, whose Bots it names under the server's names.
 */
function drawsCards(): string[] {
  return files("app/src").filter((path) =>
    code(path)
      .split("\n")
      .some(
        (line) => DRAWS_A_CARD.test(line) && !/^export function/.test(line),
      ),
  );
}

test("a card says every Bot the tool's answer names through the one rule, never the server's name for it", () => {
  // Found after the first fix: a card named the coordinator's Bot as the server's answer wrote it
  // ("Chief of Staff"), from `{id, name}` or `{botId, botName}` in the output, past the list's rule.
  // Every card and approval body is drawn in one place (settings-tool-card.tsx), which renames the
  // answer's Bots by the rule (`useNamedAnswer`) before any card reads it.
  const drawing = drawsCards();
  expect(drawing.length).toBeGreaterThan(0);
  const raw = drawing.flatMap((path) => {
    const text = code(path);
    const problems: string[] = [];
    if (!NAMES_THE_ANSWER.test(text))
      problems.push(
        `${path}: draws a card without naming its answer by the rule`,
      );
    if (RAW_ANSWER.test(text))
      problems.push(`${path}: hands a card the answer as the server wrote it`);
    return problems;
  });
  expect(raw).toEqual([]);
});

test("the exceptions only shrink: each one still needs to be there", () => {
  const found = offenders();
  const scanned = new Set(SCANNED.flatMap(files));
  const stale = Object.keys(EXCEPTIONS).filter(
    (path) => scanned.has(path) && !found.has(path),
  );
  expect(stale).toEqual([]);
});
