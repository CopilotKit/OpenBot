/**
 * The types of ./tool-name.js, the phone's copy of `readToolName`, `knowShortenedToolNames` and `knowToolTitles` in
 * shared/tool-name.ts, of
 * `researchRoleOfToolName` in shared/research.ts, and of `readConnectPrompt`, `readAnotherAccountPrompt` and
 * `SHOW_APP_ACCESS_TOOL` in shared/connect-prompt.ts, of `readLiveCheckIn` in shared/live-check-in.ts, and of
 * the Chief of Staff's default timing in shared/chief-of-staff-schedule.ts, and of `appName` and `eventName` in
 * shared/app-name.ts and shared/event-name.ts, and of the look sentences, clocks and zones in
 * shared/proactivity-look-words.ts, shared/scheduled-time.ts and shared/person-time-zone.ts, and of
 * `withoutOpenBotNotes` in shared/openbot-notes.ts, and of `desktopStepEnding` in shared/desktop-step.ts with
 * `ownToolAttempt` and `ownToolFailedLabel`, and of `settingsAsk`, `routinesAsk`, `approvalPhrase` and `shareWords` in
 * shared/tool-name.ts, of the headers `TIME_ZONE_HEADER` and `CAPABILITIES_HEADER` in shared/person-time-zone.ts
 * and shared/client-capabilities.ts, and of `approvalBodyOf` in shared/approval-body.ts
 * (scripts/generate-mobile-shared.ts).
 */

/** A tool call's name in words. */
export type ToolName = {
  /** What was done, for the line itself. */
  label: string;
  /** Which app it was done with, muted beside the label. Absent for anything that is not an app's tool. */
  detail?: string;
};

/**
 * `given`, a tool call's name as the Bot's run names it, in words: what is being done while `running`
 * ("Searching the web"), and what was done once it is over ("Searched the web").
 */
export function readToolName(given: string, running?: boolean): ToolName;

/**
 * Learn what shortened tool names stand for (the server's getShortenedToolNames `names`), so a step is read by the
 * action's whole name. Adds to what is known.
 */
export function knowShortenedToolNames(
  names: Readonly<Record<string, string>>,
): void;

/**
 * Learn app actions' own titles, by whole tool name (getShortenedToolNames `titles`), so a step says "Open new issue"
 * as its approval card does. Adds to what is known, and replaces a changed one.
 */
export function knowToolTitles(titles: Readonly<Record<string, string>>): void;

/** What one of OpenBot's own steps asked for, for a step that did not happen ("Open program"), or null. */
export function ownToolAttempt(name: string): string | null;

/** What one of OpenBot's own steps says when it did not work ("Didn't open program"), or null. */
export function ownToolFailedLabel(name: string): string | null;

/**
 * What a change to OpenBot's settings asks to do, said whole, by the settings tool's name, what it was asked
 * (`args.action`) and what its preview names (`target.change`): "add someone to a shared conversation", "change
 * Scout's settings". Undefined for a tool the copy has no words for.
 */
export function settingsAsk(
  tool: string,
  args: unknown,
  target: unknown,
): string | undefined;

/**
 * What a Routines tool that does what a Routines screen does asks to do, by what its preview names
 * (`target.change.subject`): "run “Morning brief” now". Undefined for the other Routines tools.
 */
export function routinesAsk(tool: string, target: unknown): string | undefined;

/**
 * What an approval asks to do and where, as one phrase, in the words every card and line uses (shared/tool-name.ts):
 * "send email on Gmail", "share private information with Sam Rivera's Bot “Pipeline”". `whose` names the Bot for a
 * phrase with no subject; without it, a command on its computer is "on its computer".
 */
export function approvalPhrase(
  action: {
    toolRef: string;
    scope: string;
    target?: unknown;
    account?: string;
    args?: unknown;
  },
  whose?: string,
  titleOf?: (key: string) => string | null | undefined,
): string;

/**
 * What a request to share something private says under its title: what is shared, who reads it and why, and the text
 * itself, which is instructions for another Bot when `forBot` (shared/tool-name.ts). Undefined for any other request.
 */
export function shareWords(action: {
  toolRef: string;
  scope?: string;
  target?: unknown;
  args?: unknown;
}):
  | { caption: string | undefined; text: string | undefined; forBot: boolean }
  | undefined;

/**
 * How a step on a person's Windows computer ended when it didn't simply happen, read from its answer as text
 * (shared/desktop-step.ts): waiting for the computer to start, didn't happen, or nobody knows. Null otherwise.
 */
export function desktopStepEnding(
  name: string,
  answer: string | undefined,
): "starting" | "failed" | "unknown" | null;

/**
 * The research a tool call does, from its name as a run names it (`mcp__<server>__<tool>`): searching the web,
 * reading pages, or neither.
 */
export function researchRoleOfToolName(name: string): "search" | "fetch" | null;

/**
 * Why a Bot's step put an app in front of the person: no account, an account to connect again, a shared account
 * nobody connected, what the app is for them (`show_app_access`), or actions of it the Bot wasn't given. A hint: the
 * card reads the app's state from the server.
 */
export type ConnectReason =
  | "connect"
  | "reconnect"
  | "shared"
  | "access"
  | "tools";

/** An app a Bot's step couldn't use, or asked about, as the step's answer names it. */
export type ConnectPrompt = {
  /** The app's id, as getBotApp names it. */
  serverId: string;
  /** The app's own name. */
  title: string;
  /** What the Bot was told, for a reader with no card to draw. */
  message: string;
  /** The Bot whose step it was. */
  agentId?: string;
  reason?: ConnectReason;
  /** When the server refused, as an ISO instant. */
  at?: string;
  /** Whether the app couldn't be used when the Bot asked. */
  blocked?: boolean;
  /** On a `tools` prompt, the actions the Bot needs, written `<app id>/<action name>`. */
  actions?: string[];
  /** On a `tools` prompt, what those actions let the Bot do, in its own few words. */
  need?: string;
};

/** One more account at an app the person already connected, as `show_app_access` answers it. */
export type AnotherAccountPrompt = {
  serverId: string;
  title: string;
  message: string;
  agentId?: string;
  /** How many accounts the person held at the app when the Bot asked. */
  held?: number;
};

/** The tool every Bot holds for showing what an app is for the person asking. */
export const SHOW_APP_ACCESS_TOOL: "show_app_access";

/** The app a step's answer names, or null for any other text. */
export function readConnectPrompt(
  text: string | undefined | null,
): ConnectPrompt | null;

/** The account a `show_app_access` answer asks to connect one more of, or null for any other text. */
export function readAnotherAccountPrompt(
  text: string | undefined | null,
): AnotherAccountPrompt | null;

/**
 * The instruction back out of a check-in the person watches (shared/live-check-in.ts), or null for any other message:
 * the turn is drawn as that check-in, not as something they typed.
 */
export function readLiveCheckIn(text: string): string | null;

/** The Chief of Staff's default timing (shared/chief-of-staff-schedule.ts). */
export const CHIEF_OF_STAFF_DEFAULT: {
  readonly briefTime: string;
  readonly briefWeekdays: readonly (1 | 2 | 3 | 4 | 5 | 6 | 7)[];
  readonly intervalMinutes: number;
};

/** "a morning brief at 8:00 your time on weekdays, then every 4 hours". */
export const CHIEF_OF_STAFF_DEFAULT_WORDS: string;

/** The four schedules a person can pick, with their words. */
export const CHIEF_OF_STAFF_SCHEDULES: readonly {
  readonly minutes: number;
  readonly label: string;
}[];

/** What a Chief of Staff is, with its default timing. */
export const CHIEF_OF_STAFF_WHAT_IT_IS: string;

/** A schedule's words in a picker's list, with the default marked: "Every 4 hours (default)". */
export function scheduleChoiceLabel(minutes: number): string;

/** An app by its key, as a person says it: "composio-googlesheets" as "Google Sheets" (shared/app-name.ts). */
export function appName(key: string, title?: string | null): string;

/** An event in plain words that name its app: "A new email arrives in Gmail" (shared/event-name.ts). */
export function eventName(
  from: string | null | undefined,
  eventType: string,
  published?: string | null,
): string;

/** A stored event in plain words; a row already holding words keeps them (shared/event-name.ts). */
export function eventWords(
  from: string | null | undefined,
  stored: string,
): string;

/** A look, as its sentences need it (shared/proactivity-look-words.ts). */
export type LookForWords = {
  kind?: string;
  wake: {
    source: string;
    event?: { app: string; name: string } | null;
    fromBots?: readonly { name: string }[] | null;
    inFlight?: { title?: string | null } | null;
  };
  reads: { total: number; apps: readonly { app: string; count: number }[] };
  looks: number;
  runNow?: boolean;
  round?: { lead: boolean } | null;
  chiefOfStaff?: boolean;
};

/** "Looked because you pressed Look now.": what woke a look, in one sentence. */
export function lookWakeSentence(
  look: Pick<LookForWords, "kind" | "wake" | "chiefOfStaff">,
): string;

/** What woke a look, what it read and what it cost, each a whole sentence. */
export function lookSentences(look: LookForWords): string;

/** The time zone this device is set to; undefined when it can't say (shared/person-time-zone.ts). */
export function deviceTimeZone(): string | undefined;

/** Whether this device keeps a different clock from the person's kept zone, all year round. */
export function deviceZoneDiffers(
  kept: string | null | undefined,
  device: string | null | undefined,
  now?: Date,
): boolean;

/** A zone as a person reads it: "Pacific Time", "UTC". */
export function zoneName(zone: string, locale?: string): string;

/** The header every request names the device's IANA zone in (shared/person-time-zone.ts). */
export const TIME_ZONE_HEADER: string;

/** The header an app lists the newer answers it understands in (shared/client-capabilities.ts). */
export const CAPABILITIES_HEADER: string;

/**
 * Which clock a scheduled time is said on (shared/scheduled-time.ts): the zone its schedule is kept in (the person's
 * kept zone, or a routine's own), this device's, the moment "today" is counted from, and the language.
 */
export type ScheduleClock = {
  zone?: string | null | undefined;
  device?: string | null | undefined;
  now?: Date | undefined;
  locale?: string | undefined;
};

/** The zone's name when this device keeps a different clock from the schedule's, else null. */
export function scheduleZoneNamed(clock?: ScheduleClock): string | null;

/** "Today at 3:00 PM", "Tomorrow at 9:00 AM Pacific Time", or "Due now" for a time already past. */
export function sayNext(iso: string, clock?: ScheduleClock): string;

/** "10:02 AM" today, "Tue 2:00 PM" another day, with the zone named when the device keeps another clock. */
export function sayClock(iso: string, clock?: ScheduleClock): string;

/** Only the time of day, "9:48 PM", with the zone named when the device keeps another clock. */
export function sayTimeOfDay(
  iso: string | null | undefined,
  clock?: ScheduleClock,
): string;

/** "Today, 8:42 AM", "Yesterday, 5:42 PM", "Monday, 5:42 PM", "Dec 1, 5:42 PM", zone named when it differs. */
export function sayMoment(
  iso: string | null | undefined,
  clock?: ScheduleClock,
): string;

/** "today", "tomorrow", "Monday": the day, counted on the schedule's clock. */
export function sayDay(iso: string, clock?: ScheduleClock): string;

/** A schedule's own words with its zone named when the device keeps another clock: "Weekdays at 09:00 · Eastern Time". */
export function sayScheduleIn(schedule: string, clock?: ScheduleClock): string;
/**
 * A tool's result without the notes OpenBot wrote onto it for the model: "Already fetched earlier in this run…" above
 * a read answered again, and the run guard's "[OpenBot: you are repeating yourself]…" after a step's last result.
 */
export function withoutOpenBotNotes(text: string): string;

/**
 * A job's acknowledgement and its outcome are one message: the ids of the acknowledgements (a Stop's "I got your
 * Stop…") whose own job has its outcome after them, in a conversation's message ids in order. Drawn, the
 * acknowledgement gives way to its outcome, as on the web (`supersededAcknowledgements` in shared/orchestration.ts).
 */
export function supersededAcknowledgements(
  messageIds: readonly string[],
): Set<string>;

/** The job report a message is, by its id, or null for every other message (shared/orchestration.ts). */
export function readTaskReport(
  messageId: string,
): { kind: "result" | "needs" | "failed" | "steer"; taskId: string } | null;

/**
 * Where "You told it" is drawn: each job's latest steer, in a conversation's message ids in order, so the line sits
 * where the person said it, once per job (`latestSteers` in shared/orchestration.ts).
 */
export function latestSteers(messageIds: readonly string[]): Set<string>;

/** The words before what the person told a job, on its steer's line. */
export const TOLD_IT: string;

/**
 * A date, a time, or both, never broken across lines inside the date or inside the time: "10:23 AM", never "10:23"
 * over "AM" (shared/time-text.ts). Each writes what `toLocaleString`, `toLocaleDateString` and `toLocaleTimeString`
 * do for the same options, or "" for a value that isn't a date.
 */
export function formatDateTime(
  at: Date | string | number,
  options?: Intl.DateTimeFormatOptions,
  locale?: string | string[],
): string;
export function formatDate(
  at: Date | string | number,
  options?: Intl.DateTimeFormatOptions,
  locale?: string | string[],
): string;
export function formatTime(
  at: Date | string | number,
  options?: Intl.DateTimeFormatOptions,
  locale?: string | string[],
): string;

/** Every run of spaces as one no-break space, so the text never breaks across lines. */
export function unbreakable(text: string): string;

/** Whether a Bot looks for the person now, and when it doesn't, why (shared/bot-looking.ts). */
export type BotLookingState = "off" | "off-for-all" | "paused" | "on";

/** The one rule every screen, card and row that says whether a Bot looks reads (shared/bot-looking.ts). */
export function botLookingState(input: {
  on: boolean;
  offForAll: boolean;
  paused: boolean;
}): BotLookingState;

/** "Proactivity on", "Proactivity paused" or "Proactivity off" beside a Bot's name; null while off for all. */
export function botLookingBadge(
  state: BotLookingState,
): { label: string; tone: "on" | "paused" | "off" } | null;

/** A look's run, as much of it as says whether it waits on the person (shared/paused-look.ts). */
export type LookRun = { outcome: string; pausedRunId?: string | null };

/** Whether the look is paused at its limit, waiting on the person (shared/paused-look.ts). */
export function lookWaitsOnYou(run: LookRun | null | undefined): boolean;

/** Whether the look is under way now: running, and not waiting on the person (shared/paused-look.ts). */
export function lookRunning(run: LookRun | null | undefined): boolean;

/** An Activity look (`ProactivityLook`) as the same rule reads it (shared/paused-look.ts). */
export function activityLookRun(look: {
  outcome: { state: string; pausedRunId?: string | null };
}): LookRun;

/** A labelled line of an approval's body: "To: sam@example.test" (shared/approval-body.ts). */
export type ApprovalLine = { label: string; value: string };

/** One row of a change: the setting's name, and its value before and after in words (null when not set). */
export type SettingsChangeRow = {
  label: string;
  before: string | null;
  after: string | null;
};

/** How one person is affected by a change, each with the word its badge says ("Gains", "Loses"…). */
export const AFFECTED_EFFECTS: {
  readonly gains: "Gains";
  readonly loses: "Loses";
  readonly changes: "Changes";
  readonly joins: "Joins";
  readonly leaves: "Leaves";
};

/** Who a change reaches: a sentence, how many in all, and up to 12 of them by name. */
export type SettingsAffected = {
  summary: string;
  count: number;
  people: {
    name: string;
    email: string;
    effect?: keyof typeof AFFECTED_EFFECTS;
  }[];
};

/** A change to OpenBot's settings, as an approval carries it, its summary never the title again. */
export type SettingsChange = {
  summary: string;
  before?: unknown;
  after?: unknown;
  changes?: SettingsChangeRow[];
  affected?: string | SettingsAffected;
  protection?: unknown;
};

/** A file a share would send, with what its card says under its name ("CSV · 96 bytes"). */
export type ApprovalFile = {
  id: string;
  name: string;
  mimeType: string;
  sizeBytes: number;
  said: string;
};

/** What an approval shows under its question, by kind (shared/approval-body.ts `ApprovalBodyShape`). */
export type ApprovalBodyShape =
  | {
      kind: "change";
      change: SettingsChange;
      rows: SettingsChangeRow[];
      values: boolean;
    }
  | {
      kind: "share";
      item: ApprovalLine[];
      text: string | undefined;
      forBot: boolean;
      files: ApprovalFile[];
    }
  | { kind: "command"; command: string }
  | {
      kind: "action";
      lines: ApprovalLine[];
      message: string | undefined;
      preview: boolean;
    }
  | { kind: "details"; lines: ApprovalLine[] }
  | { kind: "none" };

/**
 * What an approval shows under its question, in every app (shared/approval-body.ts): a change's before and after, a
 * share's words and files, a command, an app's action, or anything else's arguments.
 */
export function approvalBodyOf(action: {
  toolRef: string;
  scope: string;
  args?: unknown;
  target?: unknown;
  pictures?: readonly { id: string }[];
}): ApprovalBodyShape;
