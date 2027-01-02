/**
 * An approval in the words the person reads on the web: what the Bot wants to do, the change it would
 * make (before, after, and who it reaches), why it asks, and which answers it takes.
 *
 * The phone listed every approval as "general-assistant asks to use
 * openbot-settings/update_organization_settings" over its arguments as JSON (`{"settings":
 * {"proactiveDailyRuns": 22}}`), and offered "Always allow this scope" on a change the organization
 * set to ask every time, which the server refuses. These are copies of what the web reads
 * (shared/tool-name.ts `approvalPhrase` and `approvalDetails`, shared/standing-rule.ts
 * `offersStandingRule`, app/src/components/settings-tools/settings-change-card.tsx
 * `settingsChangeOf` and `changeRows`): the phone is its own package and does not import shared/.
 * tests/approval-words.test.ts holds each copy to the original. Apart from the screen so it is
 * testable without React Native.
 */
import { APPROVAL_CHOICES, choiceWords } from "./shared-copy/approval-choices";
import { withoutTitle } from "./shared-copy/title-once";
import {
  approvalPhrase,
  formatDateTime,
  settingsAsk,
  appName as sharedAppName,
  shareWords,
} from "./shared-copy/tool-name";

/** What an approval is about, as the API sends it. Only what is read here. */
export type ApprovalActionWords = {
  botId: string;
  toolRef: string;
  scope: string;
  args?: unknown;
  target?: unknown;
  account?: string;
  /** The screenshots it sends, drawn on its card (./approval-pictures.tsx). */
  pictures?: readonly { id: string }[];
  policy?: {
    source: string;
    behaviour?: string;
    reason?: string;
    closed?: boolean;
    /** A link the Bot found: the website "Allow all for this website" allows in this conversation. */
    site?: string;
  };
};

/*
 * EVERY APPROVAL IN THE WEB'S OWN WORDS. `approvalPhrase`, `shareWords` and `settingsAsk` come from the phone's written
 * copy of shared/tool-name.ts (`bun run mobile:shared`), never a list kept here: the phone kept one, and a tool added
 * after it was written (`manage_shared_conversation`, `manage_bot`, `share_bot`) read as its raw name, "manage shared
 * conversation on OpenBot settings", on the phone's approval card.
 */

/** OpenBot's own settings app (`SETTINGS_APP` on the server). */
const SETTINGS_APP = "openbot-settings";
/** The Routines app (`routines/<tool>`), whose screen tools are named by what they act on. */
const ROUTINES_APP = "routines";

/** `send_email` as "send email", `getRequest` as "get request". */
function words(name: string): string {
  return name
    .replace(/[_-]+/g, " ")
    .replace(/([a-z\d])([A-Z])/g, "$1 $2")
    .trim()
    .toLowerCase();
}

/**
 * An app by its key, as a person says it: "composio-googlesheets" as "Google Sheets", "github" as
 * "GitHub". The web's one naming rule (shared/app-name.ts), from the phone's generated copy: this
 * kept a rule of its own and read "Github" where the web said "GitHub".
 */
export function appName(server: string): string {
  return sharedAppName(server);
}

/**
 * What the Bot asks to do, in the words every web card, Slack and Teams ping and Tasks line uses:
 * the phone's copy of `approvalPhrase` (shared/tool-name.ts), never a list of its own. "Change your
 * organization's settings", "send email on Gmail", "share private information with Sam Rivera's
 * Bot “Pipeline”". The line names the Bot first, so a command on its computer is "on its computer".
 *
 * FOUND IN DOGFOODING (18 Dec 2026): the phone kept its own copy, which knew settings, Routines and
 * an app's own tools, and named everything else by its raw ref on its raw scope. A Chief of Staff's
 * share with a colleague's Bot read "Chief of Staff wants to share private information on
 * handoff:1Mt7tF67ptV6GXI3SaG6ZWuKXJ8TZ4si"; a folder read by its grant's id, a hand-off by the
 * tool's name.
 */
export function approvalAsk(action: ApprovalActionWords): string {
  return approvalPhrase(action);
}

/**
 * A saved rule's title, in the words its approval card used for the action it covers: "Send email
 * on Gmail", "Any action on Gmail". The list titled each rule by its stored ref
 * (`composio-gmail/GMAIL_SEND_EMAIL`). `place` says the title already names where the rule applies.
 * A pattern a person typed that matches several actions some other way is kept as they wrote it. A
 * copy of `ruleTitle` in shared/tool-name.ts, for the app's own tools.
 */
export function ruleTitle(rule: { toolRef: string; scope: string }): {
  title: string;
  place: boolean;
} {
  const upper = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);
  if (rule.toolRef === "*") return { title: "Any action", place: false };
  if (rule.toolRef === "host/*")
    return { title: "Any action in your folders", place: false };
  const ref = rule.toolRef.replace(/^mcp\//, "");
  const slash = ref.indexOf("/");
  if (slash > 0 && !ref.startsWith("host/")) {
    const app = ref.slice(0, slash);
    const tool = ref.slice(slash + 1);
    if (app.includes("*") || (tool !== "*" && tool.includes("*")))
      return { title: rule.toolRef, place: false };
    const named = rule.scope === "*" || rule.scope === app;
    if (tool === "*")
      return { title: `Any action on ${appName(app)}`, place: named };
    if (app === SETTINGS_APP) {
      const ask = settingsAsk(tool, undefined, undefined);
      if (ask) return { title: upper(ask), place: named };
    }
    return {
      title: upper(approvalAsk({ botId: "*", toolRef: ref, scope: app })),
      place: named,
    };
  }
  return { title: rule.toolRef, place: false };
}

/** The card's title: "General Assistant wants to change your organization's settings". */
export function approvalTitle(
  action: ApprovalActionWords,
  botName: string | undefined,
): string {
  return `${botName?.trim() || "Your Bot"} wants to ${approvalAsk(action)}`;
}

/**
 * Whether an approval may be answered "Always allow": not when the organization set its kind to ask
 * every time (`closed`), not for a check-in task's, not for a hand-off. A copy of shared/standing-rule.ts.
 */
export function offersStandingRule(action: ApprovalActionWords): boolean {
  const policy = action.policy;
  return (
    policy?.source !== "task" &&
    policy?.closed !== true &&
    policy?.behaviour !== "hand_off"
  );
}

/** The answers a request takes, as the web app's card offers them (app/src/components/approvals/inline-approval.tsx). */
export type PhoneDecision =
  | "allow_once"
  | "allow_conversation"
  | "allow_always"
  | "deny"
  | "handled";

/**
 * What each answer is called, what it does, and what the answered line says: the web app's words, from the phone's
 * copy of shared/approval-choices.ts, each naming how far it reaches as the server saves it.
 */
export const DECISION_WORDS: Record<
  PhoneDecision,
  { label: string; description: string; done: string }
> = APPROVAL_CHOICES;

export const DECISION_LABELS: Record<PhoneDecision, string> = {
  allow_once: DECISION_WORDS.allow_once.label,
  allow_conversation: DECISION_WORDS.allow_conversation.label,
  allow_always: DECISION_WORDS.allow_always.label,
  deny: DECISION_WORDS.deny.label,
  handled: DECISION_WORDS.handled.label,
};

/** A step the person is asked to do themselves, not to allow (`hand_off`). */
export function handsOff(action: ApprovalActionWords): boolean {
  return action.policy?.behaviour === "hand_off";
}

const PHONE_DECISIONS: readonly string[] = Object.keys(DECISION_LABELS);

/**
 * The answers offered, in order: exactly the ones the server takes on the request (`allowedDecisions`), as the web
 * card offers them (shared/standing-rule.ts `offeredChoices`, of which this is a copy). A link a Bot found offered
 * Always allow, which the server refused (dogfooding, 18 Dec 2026): the phone worked its answers out for itself, and a
 * build older than the server's rule offered what it refused. A value the phone doesn't know is left off. From a
 * server from before the list: for a hand-off, I did it myself and Don't do it; otherwise Allow once, the two
 * standing answers where the server takes them, and Deny.
 */
export function approvalChoices(
  action: ApprovalActionWords,
  allowedDecisions?: readonly string[],
): PhoneDecision[] {
  if (allowedDecisions)
    return allowedDecisions.filter((choice): choice is PhoneDecision =>
      PHONE_DECISIONS.includes(choice),
    );
  if (handsOff(action)) return ["handled", "deny"];
  return ["allow_once", ...standingChoices(action), "deny"];
}

/**
 * What a shared conversation's card offers: Allow once and Deny at most, since an approval there covers one action,
 * and of those only what the server takes from this reader (`allowedDecisions`, worked out per person). A member who
 * may only read the conversation is offered Deny alone. From a server from before the list, both. A copy of
 * shared/standing-rule.ts `sharedChoices`.
 */
export function sharedApprovalChoices(
  allowedDecisions?: readonly string[],
): ("allow_once" | "deny")[] {
  const takes = allowedDecisions ?? ["allow_once", "deny"];
  return (["allow_once", "deny"] as const).filter((choice) =>
    takes.includes(choice),
  );
}

/**
 * The standing answers a request takes beside Allow once and Deny. A link the Bot found is allowed by
 * its website, as "Allow all for this website", where the server names one, and never always. A copy
 * of shared/standing-rule.ts `standingChoices`.
 */
export function standingChoices(
  action: ApprovalActionWords,
): ("allow_conversation" | "allow_always")[] {
  if (!offersStandingRule(action)) return [];
  if (action.policy?.source === "link")
    return action.policy.site ? ["allow_conversation"] : [];
  return ["allow_conversation", "allow_always"];
}

/** An answer's name on this request: Deny reads "Don't do it" on a hand-off, as on the web app. */
export function decisionLabel(
  action: ApprovalActionWords,
  choice: PhoneDecision,
): string {
  return handsOff(action) && choice === "deny"
    ? "Don't do it"
    : choiceWords(choice, action.policy?.site).label;
}

/** What an answer does on this request: a link's website is named, as on the web card. */
export function decisionDescription(
  action: ApprovalActionWords,
  choice: PhoneDecision,
): string {
  return choiceWords(choice, action.policy?.site, action).description;
}

/**
 * Under the request's title, as the web card says it: for a share with another person's Bot, what it
 * shares, who reads it and why (shared/tool-name.ts `shareWords`); otherwise why it asks, or for a
 * hand-off that it is the person's to do.
 */
export function approvalCaption(
  action: ApprovalActionWords,
): string | undefined {
  return (
    shareWords(action)?.caption ??
    action.policy?.reason ??
    (handsOff(action) ? "This one is yours to do." : undefined)
  );
}

/** Whether a share's text is instructions for another person's Bot, shown only when asked. */
export function shareForBot(action: ApprovalActionWords): boolean {
  return shareWords(action)?.forBot === true;
}

/** Whether a request is one to share something private with other people (`openbot/share_private_information`). */
export function isShare(action: ApprovalActionWords): boolean {
  return shareWords(action) !== undefined;
}

/**
 * The text a request to share something private would send, whole, as the web card shows it under
 * its sentence. Undefined for any other request, and for a share that carries no text.
 */
export function approvalShareText(
  action: ApprovalActionWords,
): string | undefined {
  return shareWords(action)?.text;
}

/** One row of a change: the setting's name on its screen, and its value before and after, in words. */
export type ChangeRow = {
  label: string;
  before: string | null;
  after: string | null;
};

/** A settings change as the approval carries it (`target.change`). */
export type ApprovalChange = {
  summary: string;
  rows: ChangeRow[];
  /**
   * The rows are values, each with nothing before it: running a routine now changes nothing about
   * the routine, so what the run does and where it posts are drawn as they are, as the web card's
   * `RunRoutineApproval` draws them, never as "Not set" over the value.
   */
  values?: true;
  /** Who it reaches: the sentence, up to 12 people by name, and how many more. */
  affected?: { summary: string; people: string[]; more: number };
};

/** A key as a label: `standingInstructions` reads "Standing instructions". */
function labelOf(key: string): string {
  const said = words(key);
  return said.charAt(0).toUpperCase() + said.slice(1);
}

/** A value in words, as the web card says it. */
function inWords(value: unknown): string | null {
  if (value === null || value === undefined || value === "") return null;
  if (typeof value === "boolean") return value ? "On" : "Off";
  if (typeof value === "string" || typeof value === "number")
    return String(value);
  if (Array.isArray(value))
    return value.length === 0 ? null : value.map(inWords).join(", ");
  return JSON.stringify(value);
}

/** Running a routine now, by the ref its approval names it by. */
const RUN_ROUTINE_REF = `${ROUTINES_APP}/run_routine`;

/**
 * The change a settings approval would make, or null when it isn't one. `toolRef` names the tool:
 * a routine's Run now carries values, not a change. `titled` is the approval the card heads with its
 * action: the summary under it never says that action again (shared/title-once.ts, as the web's
 * `approvalChangeOf`). The stop-all card read "Stop 2 jobs in this conversation" over "Stop 2 jobs in
 * this conversation. What each finished stays done".
 */
export function approvalChange(
  target: unknown,
  toolRef?: string,
  titled?: ApprovalActionWords,
): ApprovalChange | null {
  const value =
    target && typeof target === "object"
      ? (target as { change?: unknown }).change
      : undefined;
  if (!value || typeof value !== "object") return null;
  const sent = value as Record<string, unknown>;
  const said = sent.summary;
  if (typeof said !== "string") return null;
  const change: Record<string, unknown> & { summary: string } = {
    ...sent,
    summary: titled ? withoutTitle(approvalPhrase(titled), said) : said,
  };
  const given = Array.isArray(change.changes)
    ? change.changes.flatMap((row): ChangeRow[] => {
        if (!row || typeof row !== "object") return [];
        const { label, before, after } = row as Record<string, unknown>;
        if (typeof label !== "string") return [];
        return [
          {
            label,
            before: typeof before === "string" ? before : null,
            after: typeof after === "string" ? after : null,
          },
        ];
      })
    : [];
  if (toolRef === RUN_ROUTINE_REF)
    return {
      summary: change.summary,
      rows: given.filter((row) => row.after?.trim()),
      values: true,
      ...affectedOf(change.affected),
    };
  const rows =
    given.length > 0 ? given : differing(change.before, change.after);
  return {
    summary: change.summary,
    rows,
    ...affectedOf(change.affected),
  };
}

/** The top-level values of before and after that differ, when the server sent no rows. */
function differing(beforeValue: unknown, afterValue: unknown): ChangeRow[] {
  const before =
    beforeValue && typeof beforeValue === "object"
      ? (beforeValue as Record<string, unknown>)
      : {};
  const after =
    afterValue && typeof afterValue === "object"
      ? (afterValue as Record<string, unknown>)
      : {};
  return [...new Set([...Object.keys(before), ...Object.keys(after)])]
    .filter((key) => inWords(before[key]) !== inWords(after[key]))
    .map((key) => ({
      label: labelOf(key),
      before: inWords(before[key]),
      after: inWords(after[key]),
    }));
}

function affectedOf(value: unknown): Pick<ApprovalChange, "affected"> {
  if (typeof value === "string")
    return { affected: { summary: value, people: [], more: 0 } };
  if (!value || typeof value !== "object") return {};
  const { summary, count, people } = value as Record<string, unknown>;
  if (typeof summary !== "string") return {};
  const named = Array.isArray(people)
    ? people.flatMap((person) =>
        person &&
        typeof person === "object" &&
        typeof (person as { name?: unknown }).name === "string"
          ? [(person as { name: string }).name]
          : [],
      )
    : [];
  const total = typeof count === "number" ? count : named.length;
  return {
    affected: {
      summary,
      people: named,
      more: Math.max(0, total - named.length),
    },
  };
}

/** Handles the model cites and the run carries, which name nothing a person could check. */
const INTERNAL_ARGS = new Set([
  "ref",
  "snapshotId",
  "toolCallId",
  "signal",
  "contentDigest",
]);

/** OpenBot's or the run's argument, never the app's: a handle, or a reserved `__` key. */
function internalArg(key: string): boolean {
  return INTERNAL_ARGS.has(key) || key.startsWith("__");
}

/** Argument words a person reads in capitals, and Slack's `ts`, which is the message it names. */
const ACRONYMS: Record<string, string> = {
  url: "URL",
  id: "ID",
  html: "HTML",
  ts: "message",
};

/**
 * An argument that only stands for the person's own default (`user_id: "me"`, `calendar_id:
 * "primary"`): left off the card. A copy of `placeholderArg` in shared/tool-name.ts.
 */
function placeholderArg(key: string, value: unknown): boolean {
  if (typeof value !== "string") return false;
  const said = value.trim().toLowerCase();
  const keyed = keyWords(key).toLowerCase().split(" ");
  if (said === "me" || said === "self" || said === "@me")
    return keyed.some((word) =>
      ["user", "owner", "account", "person", "sender", "author", "id"].includes(
        word,
      ),
    );
  return said === "primary" && keyed.includes("calendar");
}

/** A message's timestamp as the time it was sent. A copy of `messageTime` in shared/tool-name.ts. */
function messageTime(key: string, value: unknown): string | undefined {
  if (typeof value !== "string" || !/^\d{9,11}\.\d{1,9}$/.test(value.trim()))
    return undefined;
  const last = wordList(key).at(-1);
  if (last !== "ts" && last !== "timestamp") return undefined;
  // Through the one way a time is written (shared/time-text.ts), never broken inside.
  return (
    formatDateTime(Number.parseFloat(value) * 1000, MESSAGE_TIME, "en-US") ||
    undefined
  );
}
/** A message's time, as its card writes it: "Dec 12, 2026, 9:24 AM". */
const MESSAGE_TIME: Intl.DateTimeFormatOptions = {
  month: "short",
  day: "numeric",
  year: "numeric",
  hour: "numeric",
  minute: "2-digit",
};

/** What a structured message carries for its shape, not its words: a block's `type`, a run's `style`. */
const STRUCTURE_KEYS = new Set(["type", "style", "emoji", "verbatim"]);

/** Argument words that name text: copies of `MESSAGE_WORDS` and `TITLE_WORDS` in shared/tool-name.ts. */
const TEXT_WORDS = new Set([
  "text",
  "message",
  "body",
  "content",
  "markdown",
  "html",
  "comment",
  "blocks",
  "subject",
  "title",
  "summary",
  "name",
]);

/** What the server shows in place of a value too deep to put on a card. */
const CUT = "…";

const wordList = (text: string) => words(text).split(" ").filter(Boolean);
const upperFirst = (text: string) =>
  text.charAt(0).toUpperCase() + text.slice(1);
const keyWords = (key: string) =>
  wordList(key)
    .map((word) => ACRONYMS[word] ?? word)
    .join(" ");

/**
 * A value as a person reads it, never as JSON: text wherever it sits, a list of words as a list, a
 * yes or no as one, and a structure with no words in it by its settings' names, a list of edits by
 * what each changes. A copy of `readableValue` in shared/tool-name.ts, and of what it calls.
 */
function readableValue(value: unknown, depth = 0): string {
  if (value === undefined || value === null || depth > 6) return "";
  if (typeof value === "string") return value === CUT ? "" : value;
  if (typeof value === "boolean") return value ? "Yes" : "No";
  if (typeof value === "number") return String(value);
  if (Array.isArray(value)) {
    if (value.length > 0 && value.every(operationOf))
      return operationLines(value, depth).join("\n");
    const flat = value.every(
      (entry) => typeof entry !== "object" || entry === null,
    );
    return value
      .map((entry) => readableValue(entry, depth + 1))
      .filter(Boolean)
      .join(flat ? ", " : "\n");
  }
  if (typeof value === "object") {
    if (!carriesWords(value, undefined, depth))
      return settingLines(value as Record<string, unknown>, depth).join("\n");
    return Object.entries(value)
      .filter(([key]) => !STRUCTURE_KEYS.has(key) && !internalArg(key))
      .map(([, entry]) => amongWords(entry, depth))
      .filter(Boolean)
      .join("\n");
  }
  return "";
}

/**
 * One part of a structure read as its words: its text, never a bare yes, no or number, which shapes the
 * message and says nothing without its name (staging 349). A copy of `amongWords` in shared/tool-name.ts.
 */
function amongWords(entry: unknown, depth: number): string {
  if (typeof entry === "boolean" || typeof entry === "number") return "";
  return readableValue(entry, depth + 1);
}

function carriesWords(
  value: unknown,
  key: string | undefined,
  depth: number,
): boolean {
  if (depth > 6) return false;
  if (typeof value === "string")
    return (
      /\s/.test(value.trim()) ||
      (key !== undefined &&
        value !== CUT &&
        wordList(key).some((word) => TEXT_WORDS.has(word)))
    );
  if (Array.isArray(value))
    return value.some((entry) => carriesWords(entry, key, depth + 1));
  if (value && typeof value === "object")
    return Object.entries(value).some(
      ([name, entry]) =>
        !STRUCTURE_KEYS.has(name) &&
        !internalArg(name) &&
        carriesWords(entry, name, depth + 1),
    );
  return false;
}

function known(value: unknown, depth = 0): boolean {
  if (value === undefined || value === null || depth > 6) return false;
  if (typeof value === "string") return value !== CUT && value !== "";
  if (Array.isArray(value))
    return value.some((entry) => known(entry, depth + 1));
  if (typeof value === "object")
    return Object.entries(value).some(
      ([key, entry]) => !internalArg(key) && known(entry, depth + 1),
    );
  return true;
}

function codeWords(text: string): string {
  return /^[A-Z][A-Z\d]*(?:_[A-Z\d]+)+$/.test(text) ? words(text) : text;
}

function namesFields(key: string): boolean {
  return wordList(key).some((word) => word === "fields" || word === "mask");
}

function fieldNames(text: string): string {
  let flat = text.replace(/\s+/g, "");
  for (let pass = 0; pass < 4 && flat.includes("("); pass++)
    flat = flat.replace(/[\w.]+\(([^()]*)\)/g, "$1");
  if (!/^[A-Za-z*][\w.*]*(?:,[A-Za-z*][\w.*]*)*$/.test(flat)) return text;
  const names = flat
    .split(",")
    .map((path) => path.split(".").pop() ?? "")
    .map((leaf) => (leaf === "*" ? "everything" : words(leaf)))
    .filter(Boolean);
  return [...new Set(names)].join(", ");
}

type Setting = { label: string; detail: string; nested: boolean };

function settingOf(
  key: string,
  value: unknown,
  depth: number,
  keepUnknown: boolean,
): Setting | undefined {
  if (internalArg(key) || value === undefined || value === null) return;
  if (key === "type")
    return typeof value === "string" && known(value)
      ? { label: codeWords(value), detail: "", nested: false }
      : undefined;
  if (STRUCTURE_KEYS.has(key)) return;
  const label = keyWords(key);
  if (!known(value) && !keepUnknown) return;
  const leaves =
    typeof value !== "object" ||
    Object.values(value).every(
      (entry) => typeof entry !== "object" || entry === null,
    );
  if (depth > 6 || (leaves && !known(value)))
    return { label, detail: "", nested: false };
  if (typeof value === "string")
    return {
      label,
      detail: namesFields(key)
        ? fieldNames(value)
        : /\s/.test(value.trim())
          ? `“${value.trim()}”`
          : codeWords(value),
      nested: false,
    };
  if (typeof value === "boolean")
    return { label, detail: value ? "yes" : "no", nested: false };
  if (typeof value === "number")
    return { label, detail: String(value), nested: false };
  return {
    label,
    detail: settingsPhrase(value, depth, keepUnknown),
    nested: true,
  };
}

function phraseOf(setting: Setting | undefined): string {
  if (!setting) return "";
  if (!setting.detail) return setting.label;
  if (!setting.label) return setting.detail;
  return setting.nested
    ? `${setting.label} (${setting.detail})`
    : `${setting.label} ${setting.detail}`;
}

function settingsPhrase(
  value: unknown,
  depth: number,
  keepUnknown: boolean,
): string {
  if (depth > 6) return "";
  if (Array.isArray(value))
    return value
      .map((entry) => settingsPhrase(entry, depth + 1, keepUnknown))
      .filter(Boolean)
      .join("; ");
  if (value && typeof value === "object")
    return Object.entries(value)
      .map(([key, entry]) =>
        phraseOf(settingOf(key, entry, depth + 1, keepUnknown)),
      )
      .filter(Boolean)
      .join(", ");
  if (!known(value)) return "";
  if (typeof value === "string") return codeWords(value);
  if (typeof value === "boolean") return value ? "yes" : "no";
  return String(value);
}

function settingLines(value: Record<string, unknown>, depth: number): string[] {
  return Object.entries(value).flatMap(([key, entry]) => {
    const setting = settingOf(key, entry, depth + 1, true);
    if (!setting) return [];
    const label = upperFirst(setting.label);
    return [setting.detail ? `${label}: ${setting.detail}` : label];
  });
}

function operationOf(
  entry: unknown,
): [string, Record<string, unknown>] | undefined {
  if (!entry || typeof entry !== "object" || Array.isArray(entry)) return;
  const keys = Object.keys(entry);
  if (keys.length !== 1) return;
  const name = keys[0] ?? "";
  const body = (entry as Record<string, unknown>)[name];
  if (
    wordList(name).length < 2 ||
    !body ||
    typeof body !== "object" ||
    Array.isArray(body)
  )
    return;
  return [name, body as Record<string, unknown>];
}

function operationLines(value: unknown[], depth: number): string[] {
  const counted = new Map<string, number>();
  for (const entry of value) {
    const operation = operationOf(entry);
    if (!operation) continue;
    const [name, body] = operation;
    const fields = Object.entries(body).find(
      ([key, field]) => namesFields(key) && typeof field === "string",
    );
    const detail =
      typeof fields?.[1] === "string"
        ? fieldNames(fields[1])
        : settingsPhrase(body, depth + 2, false);
    const said = upperFirst(words(name));
    const line = detail ? `${said}: ${detail}` : said;
    counted.set(line, (counted.get(line) ?? 0) + 1);
  }
  return [...counted].map(([line, times]) =>
    times > 1 ? `${line} (${times} times)` : line,
  );
}

/**
 * What an action would send, as labelled lines, for an approval that carries no change: "Text: hello",
 * "To: sam@example.test". A copy of `approvalDetails` in shared/tool-name.ts.
 */
export function approvalDetails(
  args: unknown,
): { label: string; value: string }[] {
  if (!args || typeof args !== "object" || Array.isArray(args)) return [];
  return Object.entries(args).flatMap(([key, value]) => {
    if (
      internalArg(key) ||
      value === undefined ||
      value === null ||
      placeholderArg(key, value)
    )
      return [];
    const text = messageTime(key, value) ?? readableValue(value);
    if (!text) return [];
    const said = keyWords(key);
    const label = said ? upperFirst(said) : key;
    return [{ label, value: text }];
  });
}

/**
 * An app action's lines, with what its id names first: who a draft goes to, its subject, a file's
 * name, as the server described it (`target.item`; `approvalItemOf` in shared/tool-name.ts). A
 * "Send draft on Gmail" card showed only the draft's id (staging, 12 Dec 2026).
 */
export function actionDetails(
  target: unknown,
  args: unknown,
  pictures: ApprovalActionWords["pictures"] = [],
): { label: string; value: string }[] {
  const item =
    target && typeof target === "object" && !Array.isArray(target)
      ? (target as { item?: unknown }).item
      : undefined;
  return [...approvalDetails(item), ...approvalDetails(args)].filter(
    (line, index, all) =>
      all.findIndex((other) => other.label === line.label) === index &&
      !onlyNamesPictures(line.value, pictures),
  );
}

/** Whether a line says nothing but which pictures go with it: the card draws them (`withoutPictureNames` on the web). */
function onlyNamesPictures(
  value: string,
  pictures: readonly { id: string }[],
): boolean {
  let left = value;
  for (const { id } of pictures) left = left.split(id).join("");
  return left !== value && !/[\p{L}\p{N}]/u.test(left);
}

/**
 * What the decision card in a chat shows under the request's title. `caption` is why it asks, or
 * the change's summary when nothing says why. `lead` is the summary when the caption is taken: a
 * routine's Run now never drops "…now, for real", which Needs you shows too. `lines` are what the
 * run does and where it posts for a Run now, labelled values for an action that carries no change,
 * none for a settings change. `stacked` puts each label over its value, as Needs you does: a Run
 * now's labels ("Where it posts") don't fit beside the value in the narrow card.
 */
export function approvalCard(action: ApprovalActionWords): {
  caption?: string;
  lead?: string;
  lines: { label: string; value: string }[];
  stacked?: true;
  /** What a share would send, whole: drawn as the text it is, never as "Preview", "Audience" and "Recipients". */
  text?: string;
  /** The text is instructions for another person's Bot, shown only when asked. */
  forBot?: true;
} {
  const caption = approvalCaption(action);
  if (isShare(action)) {
    const text = approvalShareText(action);
    return {
      caption,
      lines: [],
      ...(text ? { text } : {}),
      ...(shareForBot(action) ? { forBot: true as const } : {}),
    };
  }
  const change = approvalChange(action.target, action.toolRef, action);
  if (!change)
    return {
      caption,
      lines: actionDetails(action.target, action.args, action.pictures),
    };
  // A summary that only said the title again is empty: nothing is drawn for it.
  const summary = change.summary || undefined;
  if (!change.values) return { caption: caption ?? summary, lines: [] };
  return {
    caption: caption ?? summary,
    ...(caption && summary ? { lead: summary } : {}),
    stacked: true,
    lines: change.rows.map((row) => ({
      label: row.label,
      value: row.after ?? "",
    })),
  };
}
