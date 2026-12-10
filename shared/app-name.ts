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
 * 4. A title a person, an admin or an MCP server gave is shown exactly as given ("atlas" stays
 *    "atlas"), with only a broker's name taken off its front. Claude and ChatGPT show a connector's
 *    name as its provider or the person gave it. This comes before 3: a brand's spelling is for a
 *    slug, never a correction of somebody's name. (The broker's own catalogue listing is not a
 *    given name: `catalogueName` below spells it, and the title stored from it is shown as is.)
 * 5. Otherwise a broker's slug in words, each capitalised (`composio-mailfloss` reads "Mailfloss"),
 *    and any other key in words in its own case: a custom server keyed `orders` reads "orders".
 *
 * A VENDOR'S SLUG IS NOT A GIVEN NAME. Code that holds a vendor's own slug rather than an app's key
 * (the toolkit an event came from, "slack"; one of OpenBot's own senders, "linear") asks
 * `vendorName`, which spells the vendor: "Slack", "Linear". `appName` can't tell "slack" the vendor
 * from "orders" a person named, so it never guesses.
 */

/**
 * OpenBot's own apps, by key, as the catalogue titles them (`server/src/plugins/catalogue.ts` in
 * OpenBot's server, `BUILT_IN_CATALOGUE`). A catalogue key is OpenBot's, never somebody's name.
 */
const OWN_APPS: Readonly<Record<string, string>> = {
  "openbot-settings": "OpenBot settings",
  routines: "Routines",
  notion: "Notion",
  "google-drive": "Google Drive",
  parallel: "Parallel Search",
  "parallel-authenticated": "Parallel Search (API key)",
  exa: "Exa Search",
  "exa-authenticated": "Exa Search (API key)",
  firecrawl: "Firecrawl",
  "firecrawl-authenticated": "Firecrawl (API key)",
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

/**
 * Vendors whose brand is their slug with a capital ("slack" is "Slack"), for a key that is only the
 * vendor's own slug: a vendor's hosted MCP server keyed `slack`, or one of OpenBot's own senders
 * (`linear`, `sentry`). A known vendor's slug is spelled by its brand; any other bare key is a name
 * somebody gave and is shown as given. Common vendors only; a brokered key needs no entry, since the
 * broker's prefix already says it is a vendor.
 */
const VENDORS: ReadonlySet<string> = new Set([
  "airtable",
  "asana",
  "attio",
  "bitbucket",
  "box",
  "calendly",
  "confluence",
  "discord",
  "dropbox",
  "figma",
  "fireflies",
  "freshdesk",
  "gong",
  "granola",
  "intercom",
  "jira",
  "klaviyo",
  "linear",
  "miro",
  "notion",
  "outlook",
  "pipedrive",
  "quickbooks",
  "salesforce",
  "sentry",
  "shopify",
  "slack",
  "stripe",
  "todoist",
  "trello",
  "twilio",
  "typeform",
  "vercel",
  "webflow",
  "xero",
  "zendesk",
  "zoom",
]);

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
 * An app's name from the broker's catalogue, by its slug and the name the catalogue publishes. Not a
 * name anybody gave: the broker's own listing, which spells most brands right ("PostHog") but
 * publishes a few all lowercase (12 of 1,723 on 2026-11-08, "1password" the one met first). So a
 * known brand gets its maker's spelling, an all-lowercase name a capital, and a dotted name
 * ("incident.io") is left as it is. Enabling an app stores its title from this, so the stored title
 * is the one `appName` then shows as given.
 */
export function catalogueName(slug: string, published: string): string {
  const name = published.trim().replace(BROKER_IN_TITLE, "").trim();
  if (!name) return vendorName(slug);
  const brand = OWN_APPS[name] ?? BRANDS[name.toLowerCase()];
  if (brand) return brand;
  if (name !== name.toLowerCase() || name.includes(".")) return name;
  return name.charAt(0).toUpperCase() + name.slice(1);
}

/**
 * An app's name as a person reads it, from its key and, where there is one, the title its maker
 * published or OpenBot stored for it. See the rule at the top of this file.
 */
export function appName(key: string, title?: string | null): string {
  const own = OWN_APPS[key];
  if (own) return own;
  const brokered = brokeredApp(key);
  const slug = brokered ?? key;
  // A key with a space in it is a name already ("seen 24a9f082", from a row that stored one).
  const given = (title ?? (/\s/.test(key) ? key : ""))
    .trim()
    .replace(BROKER_IN_TITLE, "")
    .trim();
  // A name a person, an admin or an MCP server gave is shown as they gave it ("atlas" stays "atlas"),
  // as Claude and ChatGPT show a connector's name. Only a broker's name is taken off its front. A
  // title that is only the key again (a row stored before it had one) says nothing the key doesn't.
  if (given && (/\s/.test(given) || (given !== key && given !== slug)))
    return given;
  // A broker's slug names the vendor, with nobody's own spelling to keep.
  if (brokered) return vendorName(brokered);
  // A known vendor's own slug ("github", a vendor's hosted server keyed "slack"): its brand.
  if (BRANDS[slug.toLowerCase()] || VENDORS.has(slug.toLowerCase()))
    return vendorName(slug);
  // Any other key is a name somebody gave the app (a custom server's "orders", "OpenBot"): as given,
  // with only a key's separators read as spaces ("acme-crm" reads "acme crm").
  const words = slug.replace(/[_-]+/g, " ").trim();
  return words || key;
}

/**
 * A vendor by its own slug, as its maker spells it: "slack" reads "Slack", "googlesheets" "Google
 * Sheets", "composio-mailfloss" "Mailfloss". For code that holds a vendor's slug rather than an app's
 * key (the toolkit an event came from, one of OpenBot's own senders), where there is no name
 * somebody gave to keep.
 */
export function vendorName(slug: string): string {
  const key = brokeredApp(slug) ?? slug;
  const own = OWN_APPS[key];
  if (own) return own;
  const brand = BRANDS[key.toLowerCase()];
  if (brand) return brand;
  if (key.includes(".") || /\s/.test(key)) return key;
  // A word its maker already cased ("PostHog"), not a slug: kept. A broker's toolkit
  // ("GoogleCalendar") is split below.
  if (key === slug && !/[-_]/.test(key) && key !== key.toLowerCase())
    return key;
  const words = wordsOf(key);
  if (words.length === 0) return slug;
  return words
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
    .join(" ");
}
