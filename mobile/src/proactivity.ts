/**
 * Proactivity on the phone, the part the screens share and the tests read: what a Bot raised (its kind, the Bots it
 * came from, what became of it), Useful and Not useful, the Chief of Staff's coverage, and how its last run went. It
 * imports nothing that needs a phone.
 *
 * The words are the web app's, so an item reads the same on both: a card in a conversation, a row in Notifications,
 * and the screen a notification opens.
 */
import type {
  CheckInItem,
  CheckInItemFeedback,
  CheckInItemFeedbackRequest,
  CheckInItemOriginBot,
  CheckInItemWork,
  ChiefOfStaffClosedItem,
  ChiefOfStaffCoverageChange,
  ChiefOfStaffCoveredBot,
  ChiefOfStaffInstructionsSource,
  ChiefOfStaffOffBy,
  EventWakeUp,
  LastCheckIn,
  MorningBriefSettings,
  ProactivityLook,
  ProactivityWake,
} from "./api/generated/model";
import type { ChecksWords } from "./checks-words";
import {
  activityLookRun,
  CHIEF_OF_STAFF_DEFAULT,
  CHIEF_OF_STAFF_SCHEDULES,
  formatDate,
  formatTime,
  lookSentences,
  lookWaitsOnYou,
  lookWakeSentence,
  withoutOpenBotNotes,
  zoneName,
} from "./shared-copy/tool-name";
import { momentWhen, shortWhen } from "./when";

/**
 * What Work on it sends in the person's name: nothing, when the server started the Bot on the item itself
 * (`conversation.started`, David, 2026-12-08). A server from before answers with the item as a message to send as
 * theirs, and it still is sent. A task's conversation sends nothing either.
 */
export function workOnMessage(work: CheckInItemWork): string | null {
  if (!work.conversation || work.conversation.started) return null;
  return work.conversation.message;
}

/** The tool a Bot raises an item with. Its call, in a conversation the person watches, is drawn as the item's card. */
export const SUGGEST_NEXT_STEP_TOOL = "suggest_next_step";

/** The server's answer to a call, decoded however many times it was encoded as JSON text. */
function decoded(result: unknown): unknown {
  // Without OpenBot's notes to the model (shared/openbot-notes.ts), which would leave the answer no JSON at all.
  let value = typeof result === "string" ? withoutOpenBotNotes(result) : result;
  for (let depth = 0; depth < 3 && typeof value === "string"; depth++) {
    try {
      value = JSON.parse(value);
    } catch {
      return value;
    }
  }
  return value;
}

/**
 * The id of the item a `suggest_next_step` call opened (`{"suggested": "<id>"}`), or undefined for a refusal or any
 * other step's answer. A step read back carries only its answer, so this is how its card is told apart.
 */
export function suggestedItemOf(result: unknown): string | undefined {
  const value = decoded(result);
  if (!value || typeof value !== "object" || Array.isArray(value))
    return undefined;
  const { suggested } = value as Record<string, unknown>;
  return typeof suggested === "string" &&
    suggested.trim() &&
    suggested.length <= 200
    ? suggested
    : undefined;
}

/** What an item asks of the person, as the Chief of Staff's instructions have every detail start. */
export type ItemKind = "Decision" | "Action" | "For information";

const KIND =
  /^\s*(?:\*\*)?(decision|action|for information)(?:\*\*)?\s*(?::|\.|-|–|—)(?:\*\*)?\s*/i;

/**
 * The kind a detail starts with, and the detail after it. A detail that starts with none of the three has no kind, and
 * is kept whole.
 */
export function kindOf(detail: string): {
  kind: ItemKind | null;
  rest: string;
} {
  const match = KIND.exec(detail);
  if (!match?.[1]) return { kind: null, rest: detail };
  const word = match[1].toLowerCase();
  const kind: ItemKind =
    word === "decision"
      ? "Decision"
      : word === "action"
        ? "Action"
        : "For information";
  return { kind, rest: detail.slice(match[0].length) };
}

/** "From Sales, Support": the Bots an item came from, in the order the server gave them. Empty for none. */
export function originWords(
  bots: readonly Pick<CheckInItemOriginBot, "name">[] | undefined,
): string {
  return bots?.length ? `From ${bots.map((bot) => bot.name).join(", ")}` : "";
}

/** The reasons offered for Not useful, in the web app's order, and what each says. */
export const NOT_USEFUL_REASONS = [
  { value: "already_knew", label: "I already knew" },
  { value: "not_my_job", label: "Not my job" },
  { value: "too_small", label: "Too small to raise" },
] as const;
export type NotUsefulReason = (typeof NOT_USEFUL_REASONS)[number]["value"];

/** As long as the server keeps a person's own words for Not useful. */
export const OWN_WORDS_MAX = 280;

/**
 * Whether the server takes Useful and Not useful on items: one from before them leaves `feedback` out of every item,
 * and the buttons stay off.
 */
export function offersFeedback(item: CheckInItem): boolean {
  return "feedback" in item;
}

/** What Not useful sends: the reasons picked, in the order offered, and the person's own words when they wrote any. */
export function notUsefulRequest(
  reasons: readonly string[],
  ownWords: string,
): CheckInItemFeedbackRequest {
  const picked = NOT_USEFUL_REASONS.map((reason) => reason.value).filter(
    (value) => reasons.includes(value),
  );
  const words = Array.from(ownWords.trim())
    .slice(0, OWN_WORDS_MAX)
    .join("")
    .trim();
  return {
    verdict: "not_useful",
    ...(picked.length ? { reasons: picked } : {}),
    ...(words ? { ownWords: words } : {}),
  };
}

/** What the person said of an item, in a line, or empty before they said. A reason this app doesn't know is left out. */
export function feedbackLine(
  feedback: CheckInItemFeedback | null | undefined,
): string {
  if (!feedback) return "";
  if (feedback.verdict === "useful") return "You said this was useful.";
  if (feedback.verdict !== "not_useful") return "";
  const why = [
    ...NOT_USEFUL_REASONS.filter((reason) =>
      feedback.reasons.includes(reason.value),
    ).map((reason) => reason.label.toLowerCase()),
    ...(feedback.ownWords?.trim() ? [`"${feedback.ownWords.trim()}"`] : []),
  ];
  return why.length
    ? `You said this wasn't useful: ${why.join(", ")}.`
    : "You said this wasn't useful.";
}

/**
 * What became of an item once it isn't open, said in place of its buttons, or null while it is open and can be acted
 * on. A status this app doesn't know reads as no longer needing the person, with nothing to press.
 */
export function itemOutcome(
  item: Pick<CheckInItem, "status" | "feedback">,
): { text: string; done: boolean } | null {
  if (item.status === "open") return null;
  if (item.status === "started")
    return { text: "Started. Any change asks you first.", done: true };
  if (item.status === "dismissed")
    return item.feedback?.verdict === "not_useful"
      ? { text: "Marked not useful.", done: false }
      : { text: "Hidden. It won't be raised again for 30 days.", done: false };
  if (item.status === "superseded")
    return { text: "Cleared. This is no longer for review.", done: false };
  return { text: "This is no longer for review.", done: false };
}

/**
 * The conversation Open takes a started item back to: the one the server made for this item alone (`conversationId`),
 * never another item's. None while it isn't started, from a server from before that names none, or when the person is
 * already in it (`here`).
 */
export function itemConversationToOpen(
  item: Pick<CheckInItem, "status" | "conversationId">,
  here?: string,
): string | null {
  if (item.status !== "started" || !item.conversationId) return null;
  return item.conversationId === here ? null : item.conversationId;
}

/**
 * Where a covered Bot's items go: the two a person can pick, in the words of the design they see (./checks-words.ts).
 * A route the server names that this app doesn't know is "other".
 */
export type Route = "reports" | "direct";
export function routes(
  words: ChecksWords,
): readonly { value: Route; label: string }[] {
  return [
    { value: "reports", label: words.reportsTo },
    { value: "direct", label: "Reaches me directly" },
  ];
}
export function routeOf(route: string): Route | "other" {
  return route === "reports" || route === "direct" ? route : "other";
}
export function routeLabel(route: string, words: ChecksWords): string {
  return (
    routes(words).find((each) => each.value === route)?.label ??
    "Set on the web app"
  );
}

/** One Bot on the setup screen as the person has it now: switched on or off, and where its items go. */
export type CoverageDraft = Record<string, { enabled: boolean; route: string }>;

/** The coverage as the server answered it, as a draft to change. */
export function coverageDraft(
  coverage: readonly ChiefOfStaffCoveredBot[],
): CoverageDraft {
  return Object.fromEntries(
    coverage.map((bot) => [
      bot.botId,
      { enabled: bot.enabled, route: bot.route },
    ]),
  );
}

/**
 * What Save sends: only the Bots the person changed, and only what changed on each. A route this app doesn't know is
 * never sent back: a Bot keeps it until the person picks one of the two.
 */
export function coverageChanges(
  saved: readonly ChiefOfStaffCoveredBot[],
  draft: CoverageDraft,
): ChiefOfStaffCoverageChange[] {
  const changes: ChiefOfStaffCoverageChange[] = [];
  for (const bot of saved) {
    const now = draft[bot.botId];
    if (!now) continue;
    const route = routeOf(now.route);
    const change: ChiefOfStaffCoverageChange = { botId: bot.botId };
    if (now.enabled !== bot.enabled) change.enabled = now.enabled;
    if (route !== "other" && route !== bot.route) change.route = route;
    if (change.enabled !== undefined || change.route !== undefined)
      changes.push(change);
  }
  return changes;
}

/** How many Bots the draft covers. */
export function coveredCount(draft: CoverageDraft): number {
  return Object.values(draft).filter((bot) => bot.enabled).length;
}

/**
 * Who turned proactivity off, as the web app's notice says it: the Chief of Staff doesn't run, and can't be set up,
 * until it is back on. An admin's choice is only said; the person's own has the way back beside it.
 */
export function offLine(
  off: ChiefOfStaffOffBy | string,
  words: ChecksWords,
): {
  title: string;
  detail: string;
  mine: boolean;
} {
  return off === "admin"
    ? {
        title: "Your admin turned off proactivity for you.",
        detail: words.adminOff,
        mine: false,
      }
    : {
        title: "You turned off proactivity.",
        detail: words.personOff,
        mine: true,
      };
}

/** How often the Chief of Staff looks, as the web app offers it: the four a check-in's how often has. */
export const SCHEDULES = CHIEF_OF_STAFF_SCHEDULES;

/**
 * What the server does when no schedule is sent, from the one default every surface reads. An OpenBot from
 * before Proactivity 2 used another.
 */
export const DEFAULT_SCHEDULE_MINUTES = CHIEF_OF_STAFF_DEFAULT.intervalMinutes;

/**
 * The schedule to set once set-up has answered, or undefined to keep what the server made.
 *
 * Only a schedule the person picked is ever sent, and only when it differs from the one the server
 * made: a pick left alone keeps the server's own default, whichever OpenBot version it is, so the
 * phone never turns the default into a choice the person didn't make. A server from before schedules
 * says no `intervalMinutes`, and is sent nothing.
 */
export function scheduleToSend(
  picked: number | null,
  made: number | undefined,
): number | undefined {
  if (picked === null || made === undefined || picked === made)
    return undefined;
  return picked;
}

/** A schedule in words: "Every hour", or the minutes for one this app doesn't know. */
export function scheduleLabel(minutes: number): string {
  return (
    SCHEDULES.find((schedule) => schedule.minutes === minutes)?.label ??
    `Every ${minutes} minutes`
  );
}

/** What the Schedule row says under its title. */
export const SCHEDULE_REACHES =
  "The Bots that report to it look on this schedule too.";

/**
 * The Chief of Staff's row in Notifications, once set up: how many Bots it covers, and how often it
 * looks. A server from before schedules doesn't say how often (`intervalMinutes` absent).
 */
export function coversLine(covered: number, intervalMinutes?: number): string {
  const covers = `Covers ${covered === 1 ? "1 Bot" : `${covered} Bots`}.`;
  return intervalMinutes === undefined
    ? covers
    : `${covers} Looks ${scheduleLabel(intervalMinutes).toLowerCase()}.`;
}

/**
 * Whether a Bot's proactivity looks on the Chief of Staff's schedule: any of its check-ins that says it
 * follows it. A server from before sends no `followsChiefOfStaff`, which is its own schedule.
 */
export function followsChiefOfStaff(
  checkIns: readonly { botId: string; followsChiefOfStaff?: boolean }[],
  botId: string,
): boolean {
  return checkIns.some(
    (checkIn) =>
      checkIn.botId === botId && checkIn.followsChiefOfStaff === true,
  );
}
export const NEW_BOTS_JOIN = "New Bots you start using join switched on.";

/**
 * A Bot's Proactivity switch, said in the present tense as the web app's tab says it: how often it looks while it is
 * on, on the Chief of Staff's schedule or its own.
 */
export function proactiveLine(
  on: boolean,
  follows: boolean,
  words: ChecksWords,
  intervalMinutes?: number,
  /** Its Proactivity paused: nothing it raised got an answer for 14 days (`checksPause`). */
  paused = false,
): string {
  if (!on) return "Off. It doesn't look until you turn it on.";
  // The web app's Status line for a paused Bot: never how often it looks, which it doesn't.
  if (paused) return "Paused. It doesn't look until you turn it back on.";
  // On the shared schedule it says what the web app's Proactivity tab says, in either design.
  if (follows) return words.looksOnSchedule;
  const when =
    intervalMinutes === undefined
      ? "on its schedule"
      : scheduleLabel(intervalMinutes).toLowerCase();
  return `Looks ${when} and tells you when something needs your input.`;
}

/**
 * A Bot's Proactivity pause as its checks carry it (`pause`, on every check of the Bot), or null:
 * none, or a server from before it, where the Bot's own pause read still says it.
 */
export function checksPause<Pause>(
  checks: readonly { botId: string; pause?: Pause | null }[],
  botId: string,
): Pause | null {
  return (
    checks.find((check) => check.botId === botId && check.pause)?.pause ?? null
  );
}

/**
 * The Chief of Staff's own pause (nothing it raised got an answer for 14 days), read from its check-in among the
 * person's checks, or null. The morning brief is its first look of the workday, so while it is paused no brief comes.
 * Null before either read is in, with no Chief of Staff, or from a server that sends no `pause`.
 */
export function briefPause<Pause>(
  state:
    | { chiefOfStaff: { botId: string; checkInId: string } | null }
    | null
    | undefined,
  checks: readonly { id: string; pause?: Pause | null }[] | undefined,
): { botId: string; pause: Pause } | null {
  const chief = state?.chiefOfStaff;
  if (!chief || !checks) return null;
  const pause = checks.find((check) => check.id === chief.checkInId)?.pause;
  return pause ? { botId: chief.botId, pause } : null;
}

/** What a check watches, as its row says it: its subject, or everything the Bot reads. */
export function watchesLine(check: { subject: string; focus: string }): {
  title: string;
  description?: string;
} {
  const subject = check.subject.trim();
  const focus = check.focus.trim();
  return {
    title: subject || "Everything it can read",
    ...(focus ? { description: focus } : {}),
  };
}

/**
 * Whether OpenBot stopped a check's last run before its Bot finished: its outcome is failed, and
 * `stopReason` set is what says it was a stop and not a failure.
 */
export function checkStopped(
  run: Pick<LastCheckIn, "outcome" | "stopReason"> | null | undefined,
): boolean {
  return run?.outcome === "failed" && Boolean(run.stopReason);
}

/**
 * How a check-in last went, as the web app says it, or null before the first. Its time on the person's kept clock
 * (`zone`, getMorningBriefSettings' `timeZone`), named when the phone keeps another.
 */
export function lastRunLine(
  run: LastCheckIn | null | undefined,
  now = new Date(),
  zone?: string | null,
): string | null {
  if (!run) return null;
  const when = momentWhen(run.startedAt, now, zone);
  /*
   * OpenBot stopped it before the Bot finished looking. Its outcome is failed, since the outcome is a
   * closed list, but it is a stop, said as one, with the server's sentence on why.
   */
  if (checkStopped(run))
    return run.why ? `Stopped ${when}. ${run.why}` : `Stopped ${when}.`;
  // Paused at its limit: its outcome reads running, and it waits on the person's answer.
  if (lookWaitsOnYou(run))
    return `Started ${when}. Paused at its limit, waiting for you in Tasks.`;
  switch (run.outcome) {
    case "running":
      return `Started ${when}.`;
    case "quiet":
      return `Checked ${when}. Nothing needed you.`;
    case "raised":
      return `Checked ${when}. Found ${run.itemsRaised === 1 ? "1 thing" : `${run.itemsRaised} things`} for you.`;
    case "failed":
      return `Checked ${when}. ${run.why ?? "Couldn't finish."}`;
    case "skipped":
      return run.why ? `Skipped ${when}. ${run.why}` : `Skipped ${when}.`;
    default:
      return `Checked ${when}.`;
  }
}

/**
 * When it looks next, at whatever time its schedule lands, on the person's kept clock (`zone`) and named when the
 * phone keeps another, or that it doesn't while proactivity is off.
 */
export function nextLookLine(
  at: string | null | undefined,
  now = new Date(),
  zone?: string | null,
) {
  if (!at) return "None while proactivity is off.";
  // A time already past is one the scheduler hasn't picked up yet: it is due, as on the web app.
  return Date.parse(at) <= now.getTime()
    ? "Due now"
    : momentWhen(at, now, zone);
}

/** A covered Bot's line: whose it is, and when the person last used it. */
export function usedLine(
  bot: Pick<ChiefOfStaffCoveredBot, "owned" | "lastUsedAt">,
  now = new Date(),
): string {
  const whose = bot.owned ? "Yours" : "Shared with you";
  if (!bot.lastUsedAt) return `${whose} · Not used yet`;
  const when = shortWhen(bot.lastUsedAt, now);
  return `${whose} · Used ${when === "Yesterday" ? "yesterday" : when}`;
}

/** The longest learned note the server keeps, in characters. */
export const NOTE_MAX = 2000;

/** One thing the Chief of Staff closed of a Bot's: raised or held back, and when, on the person's kept clock. */
export function closedLine(
  closed: Pick<ChiefOfStaffClosedItem, "outcome" | "closedAt">,
  now = new Date(),
  zone?: string | null,
): string {
  const when = momentWhen(closed.closedAt, now, zone);
  return closed.outcome === "raised"
    ? `Raised · ${when}`
    : closed.outcome === "held"
      ? `Held back · ${when}`
      : when;
}

/** How the instructions read in their row: OpenBot's own, or which of the person's versions. */
export function instructionsTitle(said: {
  isDefault: boolean;
  version: number;
}): string {
  return said.isDefault ? "OpenBot's default" : `Your version ${said.version}`;
}

/** The first line of the instructions, which their row shows as a summary. */
export function firstLine(text: string): string {
  return (
    text
      .split("\n")
      .map((line) => line.replace(/^[#>*\-\s]+/, "").trim())
      .find((line) => line !== "") ?? ""
  );
}

/** How a version of the instructions came to be, in a word. */
export function versionSource(source: ChiefOfStaffInstructionsSource | string) {
  return source === "default"
    ? "Default"
    : source === "edited"
      ? "Edited"
      : source === "reset"
        ? "Reset to default"
        : "Saved";
}

/**
 * When the morning brief comes (getMorningBriefSettings), as the person's clock reads it: "8:00 AM on weekdays". The
 * days are ISO numbered, 1 Monday to 7 Sunday.
 */
export function briefLine(
  brief: Pick<MorningBriefSettings, "time" | "weekdays"> &
    Partial<Pick<MorningBriefSettings, "timeZone">>,
): string {
  const clock = briefClock(brief.time);
  // The zone it is kept in, always, as the web app's Morning brief row says it: "8:00 AM Pacific Time".
  const time = brief.timeZone ? `${clock} ${zoneName(brief.timeZone)}` : clock;
  return `${time} ${briefDays(brief.weekdays)}`;
}

/** A brief's 24-hour HH:MM on the person's clock: "8:00 AM". One the phone can't read is said as it is. */
export function briefClock(time: string): string {
  const [hours, minutes] = time.split(":").map(Number);
  return hours === undefined || Number.isNaN(hours)
    ? time
    : formatTime(new Date(2026, 0, 5, hours, minutes || 0), {
        hour: "numeric",
        minute: "2-digit",
      });
}

/** A brief's ISO days (1 Monday to 7 Sunday): "on weekdays", "every day", or "on Mon, Wed". */
function briefDays(weekdays: readonly number[]): string {
  const sorted = [...new Set(weekdays)].sort((a, b) => a - b);
  const days = sorted.join(",");
  return days === "1,2,3,4,5"
    ? "on weekdays"
    : days === "1,2,3,4,5,6,7"
      ? "every day"
      : `on ${sorted
          // 2026-01-05 is a Monday, so day n is the 4th plus n.
          .map((day) =>
            formatDate(new Date(2026, 0, 4 + day), { weekday: "short" }),
          )
          .join(", ")}`;
}

/**
 * When the morning brief comes, as the new design's Notifications row says it and the web app's does: "Weekdays · 8:00
 * AM", "Every day · 7:30 AM", "Mon, Wed · 9:00 AM", or "Off".
 */
export function briefSummary(
  brief: Pick<MorningBriefSettings, "enabled" | "time" | "weekdays">,
  /** Its Chief of Staff paused itself (`briefPause`): no brief comes, so no days and time. */
  paused = false,
): string {
  if (!brief.enabled) return "Off";
  if (paused) return "Paused";
  // The same clock and days as the brief's own line, without the zone.
  const days = briefDays(brief.weekdays).replace(/^on /, "");
  return `${days.charAt(0).toUpperCase()}${days.slice(1)} · ${briefClock(brief.time)}`;
}

/** The times the new design's Morning brief offers, half an hour apart from 6:00 to 11:00, as 24-hour HH:MM. */
export const BRIEF_TIMES = Array.from(
  { length: 11 },
  (_, n) =>
    `${String(6 + Math.floor(n / 2)).padStart(2, "0")}:${n % 2 ? "30" : "00"}`,
);

/**
 * One event that wakes a check (listEventWakeUps), as its row says it: the event in the server's plain words ("A new
 * email arrives in Gmail"), and under it the person's condition as they wrote it, or that every such event wakes it.
 */
export function wakeUpLine(
  wakeUp: Pick<
    EventWakeUp,
    "eventName" | "condition" | "enabled" | "waitingForSecret"
  >,
): { title: string; description: string } {
  return {
    title: wakeUp.eventName.trim() || "A connector event",
    description: [
      wakeUp.condition?.trim() || "Every time",
      wakeUp.enabled ? null : "Off",
      wakeUp.waitingForSecret ? "Waiting for its signing secret" : null,
    ]
      .filter(Boolean)
      .join(" · "),
  };
}

/**
 * What woke a look (listProactivityActivity), in one sentence: "Looked because you pressed Look now." The web
 * app's words, from shared/proactivity-look-words.ts.
 */
export function wakeWords(wake: ProactivityWake): string {
  return lookWakeSentence({ wake });
}

/** How a look came out, in a sentence. A state this app doesn't know says nothing more. */
function outcomeWords(look: ProactivityLook): string | null {
  const { outcome } = look;
  const why = outcome.why?.trim();
  const things = (count: number) =>
    count === 1 ? "1 thing" : `${count} things`;
  // Paused at its limit: its state reads running, and it waits on the person's answer (shared/paused-look.ts).
  if (lookWaitsOnYou(activityLookRun(look)))
    return "Paused at its limit, waiting for you in Tasks.";
  switch (outcome.state) {
    case "running":
      return "Looking now.";
    case "quiet":
      return "Nothing needed you.";
    case "raised":
      return `Raised ${things(outcome.raised)}.`;
    case "held_back":
      return outcome.heldBack
        ? `Held back ${things(outcome.heldBack)}.`
        : "Held back what it found.";
    case "skipped":
      return why ? `Skipped. ${why}` : "Skipped.";
    case "failed":
      return why ? `Couldn't finish. ${why}` : "Couldn't finish.";
    case "not_woken":
      return why || "It didn't match, so it didn't look.";
    default:
      return null;
  }
}

/**
 * A look's row: when, then what woke it, what it read and what it cost, and how it came out, each a whole sentence
 * (shared/proactivity-look-words.ts), as the web app's Activity says them.
 */
export function lookLine(
  look: ProactivityLook,
  zone?: string | null,
): {
  title: string;
  description: string;
} {
  return {
    // On the person's kept clock, named when the phone keeps another.
    title: momentWhen(look.startedAt, new Date(), zone),
    description: [
      lookSentences(look),
      look.wake.event?.summary?.trim()
        ? `It was "${look.wake.event.summary.trim()}".`
        : null,
      outcomeWords(look),
    ]
      .filter(Boolean)
      .join(" "),
  };
}
