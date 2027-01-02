import { expect, setDefaultTimeout, test } from "bun:test";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import ts from "typescript";
import { appName, catalogueName, vendorName } from "./app-name";
import { approvalWords, appToolName, connectorName } from "./tool-name";

// It reads a directory tree, which grows with the repository (scripts/test-timeouts.ts).
setDefaultTimeout(15_000);

/*
 * ONE NAMING RULE FOR AN APP, ON EVERY SURFACE.
 *
 * Found in the end-to-end test of Proactivity 2 (2026-12-10): a Bot's Proactivity tab listed its apps
 * as "Composio Gmail" and "Openbot Settings". The tab put the grant's key in words itself, while the
 * Apps screens used the catalogue's name. Four functions named apps; now there is one, `appName`,
 * and every surface that names an app asks it.
 *
 * The inputs are the real keys and titles a deployment holds: a Composio-brokered Gmail
 * (`composio-gmail`, stored title "Gmail"), OpenBot's own settings tools (`openbot-settings`), an
 * Arcade toolkit, a custom MCP server added by its address, and catalogue names Composio publishes
 * lowercased (captured 2026-11-08).
 */

/** Every way a name has gone wrong: the broker named, a key shown as it is, a brand cased wrong. */
function wrong(name: string): string | null {
  if (/composio|arcade/i.test(name)) return "names the broker";
  if (/^[a-z0-9]+([-_][a-z0-9]+)+$/i.test(name)) return "is a raw key";
  if (/\bOpenbot\b|\bopenbot\b/.test(name)) return "spells OpenBot wrong";
  for (const [bad, good] of [
    ["Github", "GitHub"],
    ["Hubspot", "HubSpot"],
    ["Googlesheets", "Google Sheets"],
    ["Googlecalendar", "Google Calendar"],
    ["Linkedin", "LinkedIn"],
    ["Posthog", "PostHog"],
    ["1password", "1Password"],
  ] as const)
    if (name.includes(bad)) return `says ${bad}, not ${good}`;
  return null;
}

const CASES: { key: string; title?: string; name: string }[] = [
  // The two rows the end-to-end test found.
  { key: "composio-gmail", name: "Gmail" },
  { key: "openbot-settings", name: "OpenBot settings" },
  // The same Gmail by its stored title, and by a title that carried the broker.
  { key: "composio-gmail", title: "Gmail", name: "Gmail" },
  { key: "composio-gmail", title: "Composio Gmail", name: "Gmail" },
  {
    key: "openbot-settings",
    title: "OpenBot settings",
    name: "OpenBot settings",
  },
  { key: "routines", name: "Routines" },
  // Brokered apps whose slug is not their brand.
  { key: "composio-googlesheets", name: "Google Sheets" },
  { key: "composio-googlecalendar", name: "Google Calendar" },
  { key: "composio-github", name: "GitHub" },
  { key: "composio-hubspot", name: "HubSpot" },
  { key: "composio-linkedin", name: "LinkedIn" },
  { key: "composio-_1password", name: "1Password" },
  { key: "arcade-Gmail", name: "Gmail" },
  { key: "arcade-GoogleCalendar", name: "Google Calendar" },
  { key: "arcade-Slack", name: "Slack" },
  // A broker's slug with no title names the vendor: capitalised.
  { key: "composio-mailfloss", name: "Mailfloss" },
  { key: "composio-mailfloss", title: "mailfloss", name: "Mailfloss" },
  // A custom MCP server, by its address: its own title, or its id in words.
  { key: "acme-crm", title: "Acme CRM", name: "Acme CRM" },
  { key: "acme-crm", name: "acme crm" },
  { key: "google-drive", title: "Google Drive", name: "Google Drive" },
  { key: "notion", title: "Notion", name: "Notion" },
  // A name stored where a key was expected (an older activity row): kept, never re-cased.
  { key: "OpenBot settings", name: "OpenBot settings" },
  { key: "Gmail", name: "Gmail" },
  { key: "OpenBot", name: "OpenBot" },
  { key: "Google Calendar", name: "Google Calendar" },
];

/*
 * A NAME SOMEBODY GAVE IS SHOWN AS THEY GAVE IT. Backend CI on the fused branch found the rule
 * re-casing them: a custom app a person titled "atlas" came back "Atlas", an app request's "seen
 * 24a9f082" came back "Seen 24a9f082", and the guidance every Bot is sent listed a server keyed
 * "orders" as "Orders". Claude and ChatGPT show a connector's name as its provider or the person
 * gave it.
 */
const GIVEN: { key: string; title?: string; name: string }[] = [
  { key: "6f1c2b0e-atlas", title: "atlas", name: "atlas" },
  { key: "seen 24a9f082", name: "seen 24a9f082" },
  { key: "orders", name: "orders" },
  { key: "orders", title: "Order desk", name: "Order desk" },
  { key: "my-crm", title: "my crm (staging)", name: "my crm (staging)" },
  // A brand's slug as the title somebody gave is still their name, not corrected.
  { key: "custom-1", title: "github mirror", name: "github mirror" },
  // Only the broker is taken off a given title.
  { key: "composio-gmail", title: "Composio: work inbox", name: "work inbox" },
];

test("a name a person, an admin or an MCP server gave is shown exactly as given", () => {
  expect(GIVEN.map(({ key, title }) => appName(key, title))).toEqual(
    GIVEN.map(({ name }) => name),
  );
});

test("a vendor's own slug is spelled as its maker spells it; an OpenBot catalogue key by its title", () => {
  expect([
    vendorName("slack"),
    vendorName("linear"),
    vendorName("github"),
    vendorName("googlesheets"),
    vendorName("composio-mailfloss"),
    vendorName("arcade-GoogleCalendar"),
    appName("notion"),
    appName("google-drive"),
    appName("parallel"),
  ]).toEqual([
    "Slack",
    "Linear",
    "GitHub",
    "Google Sheets",
    "Mailfloss",
    "Google Calendar",
    "Notion",
    "Google Drive",
    "Parallel Search",
  ]);
});

test("the broker's catalogue listing is spelled by brand: lowercase names, a domain-style brand", () => {
  expect([
    catalogueName("_1password", "1password"),
    catalogueName("mailfloss", "mailfloss"),
    catalogueName("incident_io", "incident.io"),
    catalogueName("posthog", "PostHog"),
    catalogueName("hubspot", "hubspot"),
    catalogueName("gmail", "Composio Gmail"),
  ]).toEqual([
    "1Password",
    "Mailfloss",
    "incident.io",
    "PostHog",
    "HubSpot",
    "Gmail",
  ]);
});

test("every app is named by its brand, never by the broker or its key", () => {
  const failures = CASES.flatMap(({ key, title, name }) => {
    const said = appName(key, title);
    const why = wrong(said);
    return said === name && why === null
      ? []
      : [
          `${key}${title ? ` (${title})` : ""}: "${said}"${why ? ` ${why}` : ""}`,
        ];
  });
  expect(failures).toEqual([]);
});

test("the shared readers name apps by the same rule: tool lines, approvals, and any connector", () => {
  const said = [
    connectorName("composio-gmail"),
    connectorName("openbot-settings"),
    connectorName("composio-hubspot"),
    appToolName("composio-gmail", "GMAIL_FETCH_EMAILS").detail,
    appToolName("openbot-settings", "how_do_i").detail,
    appToolName("acme-crm", "list_deals").detail,
    approvalWords({
      toolRef: "composio-gmail/GMAIL_SEND_EMAIL",
      scope: "composio-gmail",
    }).place,
  ];
  expect(said).toEqual([
    "Gmail",
    "OpenBot settings",
    "HubSpot",
    "Gmail",
    "OpenBot settings",
    "acme crm",
    "Gmail",
  ]);
  expect(said.map((name) => (name ? wrong(name) : "missing"))).toEqual(
    said.map(() => null),
  );
});

/*
 * NO SECOND NAMING RULE. The bug came from four places naming apps, each its own way. A module that
 * keeps its own brand list (a `googlecalendar:` or `hubspot:` key) or its own spelling of OpenBot's
 * own apps is the start of a fifth; it asks `appName` instead.
 */
const REPO = join(import.meta.dir, "..");
const ROOTS = ["app/src", "shared", "desktop/src", "mobile/src"];
const NAME_KEYS = new Set([
  "googlecalendar",
  "googlesheets",
  "hubspot",
  "openbot-settings",
]);
const CANDIDATE = new RegExp([...NAME_KEYS].join("|"));

/** A key can pick artwork or a suggested task. Check its value, never exempt the whole file. */
function listsAppNames(source: string, path = "apps.tsx"): boolean {
  if (!CANDIDATE.test(source)) return false;
  const file = ts.createSourceFile(path, source, ts.ScriptTarget.Latest);
  const pictures = new Set<string>();
  for (const statement of file.statements) {
    if (!ts.isImportDeclaration(statement)) continue;
    const name = statement.importClause?.name;
    const asset = statement.moduleSpecifier;
    if (name && ts.isStringLiteral(asset) && asset.text.endsWith(".svg"))
      pictures.add(name.text);
  }

  function visit(node: ts.Node): true | undefined {
    if (ts.isPropertyAssignment(node)) {
      const key = ts.isComputedPropertyName(node.name)
        ? node.name.expression
        : node.name;
      if (
        (ts.isIdentifier(key) || ts.isStringLiteralLike(key)) &&
        NAME_KEYS.has(key.text)
      ) {
        const value = node.initializer;
        const picture = ts.isIdentifier(value) && pictures.has(value.text);
        const glyph =
          ts.isPropertyAccessExpression(value) &&
          ts.isIdentifier(value.expression) &&
          value.expression.text === "ChatIcon";
        const task =
          ts.isObjectLiteralExpression(value) &&
          value.properties.every(
            (part) =>
              ts.isPropertyAssignment(part) &&
              ts.isIdentifier(part.name) &&
              ["text", "needsComputer", "interactive"].includes(part.name.text),
          );
        if (!picture && !glyph && !task) return true;
      }
    }
    return ts.forEachChild(node, visit);
  }
  return visit(file) === true;
}

test("marks and suggested tasks are allowed, but names in the same file still count", () => {
  const marks = `
    import googleCalendar from "./google-calendar.svg";
    const marks = { googlecalendar: googleCalendar, "openbot-settings": ChatIcon.globalSettings };
    const suggestions = { hubspot: { text: "Summarize my open deals" } };
  `;
  expect(listsAppNames(marks)).toBe(false);
  for (const entry of [
    'googlecalendar: "Google Calendar"',
    '["openbot-settings"]: "Openbot Settings"',
    "hubspot: anotherSpelling",
    'googlesheets: /* old title */ "Composio Google Sheets"',
  ])
    expect(listsAppNames(`${marks} const titles = { ${entry} };`)).toBe(true);
});

function* sources(directory: string): Generator<string> {
  let names: string[];
  try {
    names = readdirSync(directory);
  } catch {
    return;
  }
  for (const name of names) {
    if (["node_modules", "dist", "generated", "tests", "gen"].includes(name))
      continue;
    const path = join(directory, name);
    if (statSync(path).isDirectory()) yield* sources(path);
    else if (/\.tsx?$/.test(name) && !/\.test\.tsx?$/.test(name)) yield path;
  }
}

test("only the one naming rule keeps a list of app names", () => {
  const offenders = ROOTS.flatMap((root) => [
    ...sources(join(REPO, root)),
  ]).filter(
    (path) =>
      path !== join(REPO, "shared", "app-name.ts") &&
      listsAppNames(readFileSync(path, "utf8"), path),
  );
  expect(offenders.map((path) => relative(REPO, path))).toEqual([]);
});
