/**
 * An event that can wake a Bot, in plain words: "A new email arrives in Gmail", "Someone comments on
 * GitHub", "Event created in Google Calendar".
 *
 * THE ONE NAMING RULE FOR AN EVENT, ON EVERY SURFACE. An event reaches OpenBot as an identifier: a
 * connected app's trigger slug from Composio (`GMAIL_NEW_GMAIL_MESSAGE`) with Composio's own name for
 * it ("New Gmail Message Received Trigger"), or one of OpenBot's own senders' event types
 * (`issue_comment.created` from GitHub, `Issue.create` from Linear). The end-to-end test of
 * Proactivity 2 (2026-12-10) found Add event and a Bot's event rows saying Composio's name as it
 * stood, and Recent looks saying "github: issue_comment.created". Add event, the event rows, Recent
 * looks, the Chief of Staff's activity log, the change cards and what a Bot's tools answer now all
 * ask this, and `shared/event-name.test.ts` and the backend's walk over every trigger Composio
 * offers keep it that way.
 *
 * In order:
 * 1. An event a person is likely to pick has words written for it here, below.
 * 2. Another of a connected app's events reads as Composio names it, made plain: no "Trigger", no
 *    app name said twice, sentence case, and the app named once at the end ("Event created in
 *    Google Calendar").
 * 3. Without that name, its identifier in words, never the identifier itself ("New message in
 *    Gmail").
 * 4. Another of OpenBot's own senders' events reads "An event from GitHub", never its identifier;
 *    `*` is "Any event from GitHub".
 *
 * The identifier itself stays what is stored and what a Bot's tools take.
 */
import { vendorName } from "./app-name";

/** OpenBot's own senders, by the names a person knows them by. */
const SOURCES: Readonly<Record<string, string>> = {
  github: "GitHub",
  linear: "Linear",
  sentry: "Sentry",
  pagerduty: "PagerDuty",
  slack: "Slack",
  email: "Email",
  webhook: "Webhook",
  manual: "Manual",
  schedule: "Schedule",
};

/**
 * OpenBot's own senders' events, by the identifier each source's webhook produces
 * (`server/src/responsibilities`): GitHub's `X-GitHub-Event` and the payload's `action`
 * (`issues.opened`), Linear's entity and action (`Issue.create`), Sentry's resource and action
 * (`issue.created`), PagerDuty's `event_type` (`incident.triggered`), Slack's event type, and an
 * email's `received`. Only what the identifier says: a finished check is not a passing one.
 */
const OWN_EVENTS: Readonly<Record<string, Readonly<Record<string, string>>>> = {
  github: {
    "check_run.completed": "A GitHub check finishes",
    "check_suite.completed": "GitHub checks finish",
    "workflow_run.completed": "A GitHub workflow run finishes",
    "issues.opened": "A GitHub issue opens",
    "issues.closed": "A GitHub issue closes",
    "issues.reopened": "A GitHub issue reopens",
    "issues.labeled": "A GitHub issue is labeled",
    "issues.assigned": "A GitHub issue is assigned",
    "issue_comment.created": "Someone comments on GitHub",
    "pull_request.opened": "A GitHub pull request opens",
    "pull_request.closed": "A GitHub pull request closes",
    "pull_request.reopened": "A GitHub pull request reopens",
    "pull_request.ready_for_review":
      "A GitHub pull request is ready for review",
    "pull_request.review_requested": "Someone asks for a GitHub review",
    "pull_request_review.submitted": "Someone reviews a GitHub pull request",
    push: "Someone pushes to GitHub",
    "release.published": "A GitHub release is published",
  },
  slack: {
    message: "A Slack message arrives",
    app_mention: "Someone mentions the Bot in Slack",
    reaction_added: "Someone reacts in Slack",
  },
  linear: {
    "Issue.create": "A Linear issue is created",
    "Issue.update": "A Linear issue changes",
    "Comment.create": "Someone comments in Linear",
  },
  sentry: {
    "issue.created": "Sentry finds a new issue",
    "issue.resolved": "A Sentry issue is resolved",
    "error.created": "Sentry records an error",
  },
  pagerduty: {
    "incident.triggered": "A PagerDuty incident starts",
    "incident.acknowledged": "A PagerDuty incident is acknowledged",
    "incident.resolved": "A PagerDuty incident is resolved",
  },
  email: { received: "An email arrives" },
  manual: { requested: "You ask" },
};

/**
 * A connected app's events a person is likely to pick, by Composio's trigger slug, written for
 * them. Every other trigger reads by rule 2 above.
 */
const APP_EVENTS: Readonly<Record<string, string>> = {
  GMAIL_NEW_GMAIL_MESSAGE: "A new email arrives in Gmail",
  GMAIL_EMAIL_SENT_TRIGGER: "An email is sent from Gmail",
  OUTLOOK_MESSAGE_TRIGGER: "A new email arrives in Outlook",
  OUTLOOK_SENT_MESSAGE_TRIGGER: "An email is sent from Outlook",
  OUTLOOK_EVENT_TRIGGER: "An event is added to the Outlook calendar",
  SLACK_RECEIVE_MESSAGE: "A new message arrives in Slack",
  SLACK_CHANNEL_MESSAGE_RECEIVED: "A message is posted in a Slack channel",
  SLACK_DIRECT_MESSAGE_RECEIVED: "Someone sends a direct message in Slack",
  SLACK_REACTION_ADDED: "Someone reacts to a message in Slack",
  GOOGLECALENDAR_GOOGLE_CALENDAR_EVENT_CREATED_TRIGGER:
    "An event is added to Google Calendar",
  GOOGLECALENDAR_GOOGLE_CALENDAR_EVENT_UPDATED_TRIGGER:
    "An event changes in Google Calendar",
  GOOGLECALENDAR_EVENT_STARTING_SOON_TRIGGER:
    "An event is about to start in Google Calendar",
  GOOGLECALENDAR_EVENT_CANCELED_DELETED_TRIGGER:
    "An event is canceled in Google Calendar",
  GOOGLECALENDAR_ATTENDEE_RESPONSE_CHANGED_TRIGGER:
    "Someone answers an invitation in Google Calendar",
  GOOGLEDRIVE_FILE_CREATED_TRIGGER: "A new file is added to Google Drive",
  GOOGLEDRIVE_FILE_UPDATED_TRIGGER: "A file changes in Google Drive",
  GOOGLEDRIVE_COMMENT_ADDED_TRIGGER:
    "Someone comments on a file in Google Drive",
  GOOGLESHEETS_NEW_ROWS_TRIGGER: "New rows are added in Google Sheets",
  GITHUB_ISSUE_COMMENT_CREATED_TRIGGER: "Someone comments on a GitHub issue",
  GITHUB_ISSUE_CREATED_TRIGGER: "A GitHub issue opens",
  GITHUB_ISSUE_ASSIGNED_TO_ME_TRIGGER: "A GitHub issue is assigned to you",
  GITHUB_PULL_REQUEST_CREATED: "A GitHub pull request opens",
  GITHUB_PULL_REQUEST_REVIEW_SUBMITTED_TRIGGER:
    "Someone reviews a GitHub pull request",
  GITHUB_COMMIT_EVENT: "Someone pushes a commit to GitHub",
  HUBSPOT_CONTACT_CREATED_TRIGGER: "A new contact is added in HubSpot",
  HUBSPOT_DEAL_STAGE_UPDATED_TRIGGER: "A deal moves stage in HubSpot",
  LINEAR_ISSUE_CREATED_TRIGGER: "A Linear issue is created",
  LINEAR_ISSUE_UPDATED_TRIGGER: "A Linear issue changes",
  LINEAR_COMMENT_EVENT_TRIGGER: "Someone comments in Linear",
  JIRA_ISSUE_CREATED: "A Jira issue is created",
  JIRA_ISSUE_UPDATED: "A Jira issue changes",
  JIRA_COMMENT_CREATED: "Someone comments in Jira",
  NOTION_PAGE_CREATED: "A page is created in Notion",
  NOTION_COMMENT_CREATED: "Someone comments in Notion",
  ASANA_TASK_CREATED: "A new task is created in Asana",
  ASANA_TASK_COMMENT_ADDED: "Someone comments on a task in Asana",
};

/** A broker's trigger slug: capitals, digits and underscores (`GMAIL_NEW_GMAIL_MESSAGE`). */
const TRIGGER_SLUG = /^[A-Z0-9]+(_[A-Z0-9]+)+$/;

/** "google calendar", "Google Calendar", "googlecalendar" and "google_calendar" all read "googlecalendar". */
const squashed = (text: string) => text.toLowerCase().replace(/[^a-z0-9]/g, "");

/**
 * The app a trigger came from: its key and its name. `from` is a broker's slug (`googlecalendar`),
 * an app's name already put in words ("Google Calendar", which a stored look carries), or absent,
 * when the slug's first word is the app.
 */
function appOf(from: string | null | undefined, slug: string) {
  const words = slug.split("_");
  const wanted = from ? squashed(from) : null;
  let taken = 1;
  if (wanted)
    for (let count = 1; count <= words.length; count += 1)
      if (squashed(words.slice(0, count).join("")) === wanted) {
        taken = count;
        break;
      }
  const key =
    from && !/[A-Z\s]/.test(from) ? from : (words[0] ?? "").toLowerCase();
  const name = from && /[A-Z\s]/.test(from) ? from : vendorName(from ?? key);
  return { name, rest: words.slice(taken) };
}

/** A word kept as written: a brand or acronym ("GitHub", "PR", "README", "Docs/Sheets/Slides"). */
const keepsCase = (word: string) =>
  /[A-Z].*[A-Z]/.test(word) || /\d/.test(word) || word.includes("/");

/** Brands a trigger's name mentions besides its own app's ("New Gmail Message" in Google Workspace). */
const BRAND_WORDS = new Set([
  "google",
  "microsoft",
  "gmail",
  "outlook",
  "slack",
]);
/** Abbreviations a slug spells in capitals and a person reads in capitals. */
const ABBREVIATIONS = new Set([
  "pr",
  "readme",
  "sms",
  "cql",
  "url",
  "hris",
  "api",
  "ci",
  "crm",
]);

/** Words in sentence case: the first capitalised, the rest lowercase unless kept as written. */
function sentence(words: readonly string[]): string {
  return words
    .map((word, index) => {
      const lower = word.toLowerCase();
      const previous = (words[index - 1] ?? "").toLowerCase();
      if (ABBREVIATIONS.has(lower)) return word.toUpperCase();
      const plain =
        keepsCase(word) ||
        BRAND_WORDS.has(lower) ||
        previous === "google" ||
        previous === "microsoft"
          ? word.charAt(0).toUpperCase() + word.slice(1)
          : lower;
      return index === 0
        ? plain.charAt(0).toUpperCase() + plain.slice(1)
        : plain;
    })
    .join(" ");
}

/** The words of `text` with the app's own name taken out, wherever it stands. */
function withoutApp(words: string[], app: string): string[] {
  const named = app.split(/\s+/).map(squashed);
  const out: string[] = [];
  for (let index = 0; index < words.length; ) {
    const run = words.slice(index, index + named.length).map(squashed);
    const singular = run.map((word) => word.replace(/s$/, ""));
    const same = (list: string[]) =>
      list.length === named.length &&
      list.every(
        (word, at) =>
          word === named[at] || word === named[at]?.replace(/s$/, ""),
      );
    if (same(run) || same(singular)) index += named.length;
    else {
      out.push(words[index] as string);
      index += 1;
    }
  }
  return out;
}

/** A connected app's event, from Composio's name for it or else its slug, made plain. */
function appEvent(
  from: string | null | undefined,
  slug: string,
  published?: string,
) {
  const { name: app, rest } = appOf(from, slug);
  const given = published?.trim() ?? "";
  let words =
    given && !TRIGGER_SLUG.test(given)
      ? given
          // "Deal Stage UpdatedTrigger", "New Message Received Trigger".
          .replace(/\s*trigger$/i, "")
          .split(/\s+/)
      : rest
          .filter((word) => word !== "TRIGGER")
          .map((word) => word.toLowerCase());
  words = withoutApp(
    words.filter((word) => !/^(composio|trigger)$/i.test(word)),
    app,
  );
  if (words.length > 1 && /^event$/i.test(words.at(-1) as string)) words.pop();
  // "New Rows in Google Sheet" lost its app; "in" no longer says where.
  while (
    words.length > 0 &&
    /^(in|on|to|from|for|at)$/i.test(words.at(-1) as string)
  )
    words.pop();
  if (words.length === 0) return `An event in ${app}`;
  return `${sentence(words)} in ${app}`;
}

/**
 * An event in plain words.
 *
 * - `from`: where it comes from. A connected app's slug (`gmail`) or its name ("Gmail"), or one of
 *   OpenBot's own senders (`github`, `linear`, `email`). `app` and `connector` say only "a connected
 *   app", so the trigger slug names the app.
 * - `eventType`: its identifier, as stored and as a Bot's tools take it.
 * - `published`: the name the broker publishes for it, where one was read ("New Gmail Message
 *   Received Trigger").
 */
export function eventName(
  from: string | null | undefined,
  eventType: string,
  published?: string | null,
): string {
  const type = eventType.trim();
  const origin = from && !/^(app|connector)$/i.test(from) ? from : null;
  if (Object.hasOwn(APP_EVENTS, type)) return APP_EVENTS[type] as string;
  if (TRIGGER_SLUG.test(type))
    return appEvent(origin, type, published ?? undefined);
  if (!origin)
    return !type || type === "*"
      ? "Any event from a connected app"
      : "An event from a connected app";
  const source = squashed(origin);
  const name = SOURCES[source] ?? vendorName(origin);
  if (!type || type === "*") return `Any ${name} event arrives`;
  const own = OWN_EVENTS[source]?.[type];
  if (own) return own;
  return `${/^[AEIOU]/i.test(name) ? "An" : "A"} ${name} event arrives`;
}

/**
 * An event a stored look or check carries, in plain words. Those rows hold the event's identifier
 * beside the app's name or slug (a look the server recorded before this rule says
 * "GMAIL_NEW_GMAIL_MESSAGE" or "issue_comment.created"); a row already holding words keeps them.
 */
export function eventWords(
  from: string | null | undefined,
  stored: string,
): string {
  return /\s/.test(stored.trim()) ? stored : eventName(from, stored);
}

/** The same event after "when": "When a new email arrives in Gmail". */
export function whenEvent(name: string): string {
  const first = name.split(" ")[0] ?? "";
  // A brand keeps its capital: "When GitHub checks finish", "When Sentry finds a new issue".
  const brand =
    keepsCase(first) ||
    Object.values(SOURCES).includes(first) ||
    new RegExp(`\\b(in|from|to) ${first}\\b`).test(name);
  return `When ${brand ? name : name.charAt(0).toLowerCase() + name.slice(1)}`;
}
