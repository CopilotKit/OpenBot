import { expect, setDefaultTimeout, test } from "bun:test";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative } from "node:path";

// It reads a directory tree, which grows with the repository (scripts/test-timeouts.ts).
setDefaultTimeout(15_000);

/**
 * Guard: every full-page screen of the app that is reached from inside another section has a Back
 * link, so the left rail is never its only way out.
 *
 * FOUND ON A DOGFOOD: Teach a Bot is opened from Skills, and had no Back. Its browser takes the
 * pane, so it is not a `PageShell` and could not take `PageShell`'s `backButton`, and nothing
 * checked that a screen under a section had one. The Back link is now one component,
 * `PageBackLink` (components/layout/page-shell.tsx), which `PageShell` draws and a page that is not
 * a `PageShell` draws itself; this test holds every screen to it.
 *
 * Read: every route under `_authed/_app`, the app's own pages (Settings and Admin have their own
 * sidebar, which is their way around). A route that only redirects draws nothing. Any other route
 * is a screen with a way back when it, or a component it draws (two imports deep), passes
 * `backButton` or draws `PageBackLink`. The screens with none are the places the rail and the
 * section tabs lead to, listed below with why; a new screen that is not one of them needs a Back.
 */
const APP = join(import.meta.dir, "..", "src");
const ROUTES = join(APP, "routes", "_authed", "_app");

/**
 * The places a person reaches from the left rail, from a section's own tabs, or that are a
 * conversation: they are where a Back would lead, so they have none of their own.
 */
const NO_BACK_NEEDED: Record<string, string> = {
  "index.tsx": "Home",
  "bots.index.tsx": "Bots, in the rail",
  "bots.templates.index.tsx": "a tab of Bots (Your Bots, Templates)",
  "bots.$agentId.index.tsx":
    "a Bot's Overview tab, reached from the rail's Bots",
  "bots.$agentId.proactivity.tsx": "a Bot's Proactivity tab",
  "bots.$agentId.settings.tsx": "a Bot's Settings tab",
  "bots.$agentId.instructions.tsx": "a Bot's Instructions & skills tab",
  "bot-admin.tsx":
    "Bot admin's frame, its sidebar beside the page; Bot admin is in the rail",
  "bot-admin.index.tsx": "Bot admin's home, in the rail",
  // A Bot in Bot admin is opened from Bot admin's own sidebar, and each of its pages is one of its
  // tabs. Its close (X) beside Open chat goes back to Bot admin's home.
  "bot-admin.$botId.index.tsx": "a Bot's Overview tab in Bot admin",
  "bot-admin.$botId.skills.tsx":
    "a Bot's Instructions & skills tab in Bot admin",
  "bot-admin.$botId.routines.tsx":
    "a Bot's Routines & triggers tab in Bot admin",
  "bot-admin.$botId.connectors.tsx": "a Bot's Connectors tab in Bot admin",
  "bot-admin.$botId.sharing.tsx": "a Bot's Sharing tab in Bot admin",
  "bot-admin.$botId.activity.tsx": "a Bot's Activity tab in Bot admin",
  "chief-of-staff.index.tsx": "the Chief of Staff's Chat tab, in the rail",
  "chief-of-staff.tasks.tsx": "the Chief of Staff's Tasks tab",
  "chief-of-staff.made.tsx": "the Chief of Staff's Made tab",
  "inbox.tsx": "Inbox, in the rail and the phone's tab bar",
  // Has a Back, the design's arrow in the bar over its title, with every Back's history behaviour
  // (`useBackTo`), not drawn by `PageBackLink`.
  "inbox_.findings.$itemId.tsx":
    "a finding opened from Inbox: `FindingPage` draws its own Back to Inbox in the design's bar",
  "connections.index.tsx": "Apps, in the rail",
  "skills.tsx": "Skills, in the rail",
  "memory.tsx": "Memory, in the rail",
  "routines.tsx": "Routines, in the rail",
  "artifacts.tsx":
    "Artifacts, in the rail; an artifact opened full page has its Back",
  "bot.tsx": "a conversation with a Bot",
  "channel/$channelId.tsx": "a conversation",
  "channel/new.tsx": "a new conversation",
  "group/$channelId.tsx": "a group conversation",
  "group/new.tsx": "a new group conversation",
  "start.$startId.tsx": "a conversation being started",
  "items.$itemId.tsx":
    "something a Bot found, read as a conversation until the first reply starts one",
  "s/$screen.tsx": "a skin's own top-level screen, in its rail",
  "reconnect.tsx":
    "a task list after a move or an import, whose way out is its own Go to OpenBot",
  "reconnect_.$appId.tsx":
    "a step on the way to one app's page, drawing the Reconnect list while it opens",
  "windows-computer.tsx":
    "opened only from a conversation's computer panel; its Back returns to that conversation (`usePageBack`)",
  // Has a Back, drawn in the viewer's own header beside the artifact's title, not by `PageBackLink`.
  "artifacts_.$artifactId.tsx":
    "an artifact full page: `ArtifactFullPage` draws its own Back to Artifacts in the viewer's header",
};

function routeFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return routeFiles(path);
    return name.endsWith(".tsx") && !/\.(test|spec)\.tsx$/.test(name)
      ? [path]
      : [];
  });
}

/** The files `source` imports from the app: `@/…` and relative paths that resolve to a .tsx or .ts. */
function importsOf(file: string, source: string): string[] {
  const found: string[] = [];
  for (const [, spec] of source.matchAll(/from "((?:@\/|\.\.?\/)[^"]+)"/g)) {
    if (!spec) continue;
    const base = spec.startsWith("@/")
      ? join(APP, spec.slice(2))
      : join(dirname(file), spec);
    for (const candidate of [
      `${base}.tsx`,
      `${base}.ts`,
      join(base, "index.tsx"),
    ]) {
      if (existsSync(candidate)) {
        found.push(candidate);
        break;
      }
    }
  }
  return found;
}

/**
 * A Back drawn: `PageShell`'s `backButton`, `PageBackLink`, or the new design's Back in a
 * conversation's own head, the button marked `data-phone-back` (lib/phone/edge-back.ts: the
 * conversation's Back, which a phone's swipe presses). New Subthread draws "Back to {Bot}" that way;
 * it was found only through an eager import of Bot settings' panel, which went lazy.
 */
const DRAWS_BACK = /backButton[=:]|<PageBackLink\b|\sdata-phone-back=/;
/** Where the Back link is made, not drawn: importing it says nothing about whether a screen draws it. */
const DEFINES_BACK = join(APP, "components", "layout", "page-shell.tsx");

function hasWayBack(file: string, depth: number): boolean {
  if (file === DEFINES_BACK) return false;
  const source = readFileSync(file, "utf8");
  if (DRAWS_BACK.test(source)) return true;
  if (depth === 0) return false;
  return importsOf(file, source).some((next) => hasWayBack(next, depth - 1));
}

test("every screen reached from inside a section has a Back link", () => {
  const missing: string[] = [];
  for (const file of routeFiles(ROUTES)) {
    const name = relative(ROUTES, file);
    if (name in NO_BACK_NEEDED) continue;
    const source = readFileSync(file, "utf8");
    // A route that only sends the person elsewhere draws no screen.
    if (/throw redirect\(/.test(source) && !/component:/.test(source)) continue;
    if (!hasWayBack(file, 2)) missing.push(name);
  }
  expect(missing).toEqual([]);
});

test("every screen listed as needing no Back still exists", () => {
  const names = new Set(
    routeFiles(ROUTES).map((file) => relative(ROUTES, file)),
  );
  expect(
    Object.keys(NO_BACK_NEEDED).filter((name) => !names.has(name)),
  ).toEqual([]);
});
