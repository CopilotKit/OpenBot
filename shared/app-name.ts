/**
 * An app's name as a person reads it: "Gmail", "OpenBot settings", "Google Sheets", "HubSpot".
 *
 * THE ONE NAMING RULE FOR AN APP, ON EVERY SURFACE. A Bot's apps reach a screen, a card, a log line
 * or a model's tool result as a key (`composio-gmail`, `openbot-settings`, `arcade-GoogleCalendar`,
 * a custom server's own id) and sometimes a published or stored title beside it. Four places used to
 * turn that into words, each its own way, and two of them put the key in words as it stood: the
 * Proactivity tab said "Composio Gmail", naming the company OpenBot connects through, and
 * "Openbot Settings", spelling OpenBot wrong (end-to-end test of Proactivity 2, 2026-12-10). Every
 * one of them now asks this.
 *
 * In order:
 * 1. OpenBot's own apps, as the catalogue titles them.
 * 2. A broker's namespace (`composio-`, `arcade-`) is never part of the name. The broker is never
 *    named to a person (see .claude/skills/openbot-copy).
 * 3. A brand whose spelling is not its key with a capital (`googlesheets`, `hubspot`, `_1password`)
 *    is spelled as its maker spells it. Each one checked against the brand's own site.
 * 4. A title somebody published or stored is used, with a broker's name taken off its front and an
 *    all-lowercase word given a capital ("mailfloss" reads "Mailfloss"). A name with a dot is left
 *    alone: domain-style brands are written lowercase on purpose ("incident.io").
 * 5. Otherwise the key in words, each capitalised: `google-drive` reads "Google Drive".
 */

/** OpenBot's own apps, by key, as the catalogue titles them (`server/src/plugins/catalogue.ts`). */
const OWN_APPS: Readonly<Record<string, string>> = {
  "openbot-settings": "OpenBot settings",
  routines: "Routines",
};

/** The brokers whose apps a deployment keys `<broker>-<app>` (`server/src/plugins/access.ts`). */
const BROKER_PREFIXES = ["composio-", "arcade-"] as const;

/** A broker's name at the front of a title ("Composio Gmail"), taken off. */
const BROKER_IN_TITLE = /^(composio|arcade)\b[\s:_-]*/i;

/**
 * Brands whose spelling is not their key with a capital first letter, keyed by the broker's slug in
 * lowercase. A slug that only needs its first letter capitalised ("slack", "notion") needs no entry.
 */
const BRANDS: Readonly<Record<string, string>> = {
  _1password: "1Password",
  "1password": "1Password",
  agent_mail: "AgentMail",
  clickup: "ClickUp",
  docusign: "DocuSign",
  github: "GitHub",
  gitlab: "GitLab",
  gmail: "Gmail",
  googlecalendar: "Google Calendar",
  googledocs: "Google Docs",
  googledrive: "Google Drive",
  googlemeet: "Google Meet",
  googlesheets: "Google Sheets",
  googleslides: "Google Slides",
  // Composio's one toolkit for Gmail, Drive, Calendar, Sheets and the rest together.
  googlesuper: "Google Workspace",
  googletasks: "Google Tasks",
  hubspot: "HubSpot",
  launch_darkly: "LaunchDarkly",
  launchdarkly: "LaunchDarkly",
  line: "LINE",
  linkedin: "LinkedIn",
  mailchimp: "Mailchimp",
  mailerlite: "MailerLite",
  monday: "monday.com",
  microsoft_teams: "Microsoft Teams",
  microsoftteams: "Microsoft Teams",
  one_drive: "OneDrive",
  onedrive: "OneDrive",
  pagerduty: "PagerDuty",
  posthog: "PostHog",
  sharepoint: "SharePoint",
  share_point: "SharePoint",
  timelinesai: "TimelinesAI",
  whatsapp: "WhatsApp",
  youtube: "YouTube",
};

/** The app a broker's key names (`composio-gmail` is `gmail`), or null for a key no broker made. */
export function brokeredApp(key: string): string | null {
  for (const prefix of BROKER_PREFIXES) {
    if (!key.startsWith(prefix)) continue;
    const app = key.slice(prefix.length);
    return app.length > 0 ? app : null;
  }
  return null;
}

/** A key's words: `google-drive`, `google_drive` and `GoogleDrive` all read "google drive". */
function wordsOf(text: string): string[] {
  return text
    .replace(/[_-]+/g, " ")
    .replace(/([a-z\d])([A-Z])/g, "$1 $2")
    .replace(/([A-Z]+)([A-Z][a-z])/g, "$1 $2")
    .trim()
    .split(/\s+/)
    .filter((word) => word.length > 0);
}

/**
 * An app's name as a person reads it, from its key and, where there is one, the title its maker
 * published or OpenBot stored for it. See the rule at the top of this file.
 */
export function appName(key: string, title?: string | null): string {
  const own = OWN_APPS[key];
  if (own) return own;
  const slug = brokeredApp(key) ?? key;
  // A key with a space in it is a name already ("Google Calendar", from a row that stored one).
  const given = (title ?? (/\s/.test(key) ? key : ""))
    .trim()
    .replace(BROKER_IN_TITLE, "")
    .trim();
  // A title that is only the key again (a row stored before it had one) says nothing the key doesn't.
  if (given && (/\s/.test(given) || (given !== key && given !== slug))) {
    const brand = OWN_APPS[given] ?? BRANDS[given.toLowerCase()];
    if (brand) return brand;
    if (given !== given.toLowerCase() || given.includes(".")) return given;
    return given.charAt(0).toUpperCase() + given.slice(1);
  }
  const brand = BRANDS[slug.toLowerCase()];
  if (brand) return brand;
  if (slug.includes(".")) return slug;
  // A word its maker already cased ("OpenBot", "PostHog"), not a key: kept. A broker's toolkit
  // ("GoogleCalendar") is a key, split below.
  if (slug === key && !/[-_]/.test(slug) && slug !== slug.toLowerCase())
    return slug;
  const words = wordsOf(slug);
  if (words.length === 0) return key;
  return words
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
    .join(" ");
}
