import { expect, setDefaultTimeout, test } from "bun:test";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";

// It reads a directory tree, which grows with the repository (scripts/test-timeouts.ts).
setDefaultTimeout(15_000);

/*
 * EVERY PROACTIVITY SETTING ON ONE SCREEN (Proactivity 2). Before, the switch for all of a person's
 * Bots was in Settings → Notifications, the Chief of Staff's schedule and coverage under Settings →
 * Chief of Staff, and a Bot's own choices on its Proactivity tab, with nothing to stop the same
 * choice turning up in two places and the two drifting apart. Now each lives on exactly one screen,
 * and anywhere else that mentions it says so and links there.
 *
 * Each control that changes a proactivity setting carries `data-proactivity-setting="<id>"`. This
 * walks every route file under app/src/routes and everything it imports (the code that can draw on
 * that screen), and fails when one id is reachable from two routes, or when an id has no home listed
 * below. A screen that only says a setting's state reads it through a hook with no control in it
 * (`lib/settings/proactivity-on.ts`), so it never pulls the control in.
 *
 * A row that only opens a setting's own screen (a summary and a chevron) is not its control: it
 * carries `data-opens-setting="<id>"` instead.
 *
 * Adding a proactivity setting: mark its control and list it here with the one route it lives on.
 */

/** Each proactivity setting, and the one route file (under app/src/routes) that holds its control. */
export const PROACTIVITY_SETTINGS: Record<string, string> = {
  // The person's switch for all their Bots, moved here from Settings → Notifications.
  proactivity: "_authed/_app/chief-of-staff.settings.index.tsx",
  // Which Bots the Chief of Staff covers, one switch per Bot.
  "chief-of-staff-coverage": "_authed/_app/chief-of-staff.settings.index.tsx",
  // The morning brief: on or off, and when (the Chief of Staff's first look of the workday).
  "morning-brief": "_authed/_app/chief-of-staff.settings.index.tsx",
  // How often the Chief of Staff looks.
  "chief-of-staff-schedule":
    "_authed/_app/chief-of-staff.settings.schedule.tsx",
  // The Chief of Staff's instructions.
  "chief-of-staff-instructions":
    "_authed/_app/chief-of-staff.settings.instructions.tsx",
  // Pause: it stops looking until switched off again.
  "chief-of-staff-pause": "_authed/_app/chief-of-staff.settings.index.tsx",
  // Which Bot is the Chief of Staff: OpenBot's own, or one of the person's own.
  "chief-of-staff-bot": "_authed/_app/chief-of-staff.settings.index.tsx",
  // Which of the person's apps it reads, one switch per app.
  "chief-of-staff-apps": "_authed/_app/chief-of-staff.settings.apps.tsx",
  // A Bot's own Proactive switch, on its Proactivity tab (slice 2).
  proactive: "_authed/_app/bots.$agentId.proactivity.tsx",
  // The app events that wake a Bot between looks, each removable there; Add event adds one.
  "wakes-when": "_authed/_app/bots.$agentId.proactivity.tsx",
  // Where a Bot's findings go, through the Chief of Staff or straight to the person, on its Reports
  // to screen. Settings' Bots row says it and opens the Bot's tab.
  "reports-to": "_authed/_app/bots.$agentId.proactivity_.reports-to.tsx",
  // How often a Bot looks, on its Schedule screen.
  schedule: "_authed/_app/bots.$agentId.proactivity_.schedule.tsx",
};

const SRC = resolve(import.meta.dir, "../src");
const ROUTES = join(SRC, "routes");

/** Every route file: each is a screen (or a frame around screens) of its own. */
function routeFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return routeFiles(path);
    return /\.tsx?$/.test(name) ? [path] : [];
  });
}

/** The file an import names, if it is one of the app's own: `@/…` or relative. */
function resolveImport(from: string, specifier: string): string | undefined {
  const base = specifier.startsWith("@/")
    ? join(SRC, specifier.slice(2))
    : specifier.startsWith(".")
      ? resolve(dirname(from), specifier)
      : undefined;
  if (!base) return undefined;
  for (const candidate of [
    base,
    `${base}.tsx`,
    `${base}.ts`,
    join(base, "index.tsx"),
    join(base, "index.ts"),
  ])
    if (existsSync(candidate) && statSync(candidate).isFile()) return candidate;
  return undefined;
}

const sources = new Map<string, string>();
const read = (file: string) => {
  let text = sources.get(file);
  if (text === undefined) {
    text = readFileSync(file, "utf8");
    sources.set(file, text);
  }
  return text;
};

/*
 * What a file imports: `import … from`, `export … from`, a bare `import "…"`, and `import("…")`.
 * `import type` and `export type` are left out, as they are from the built app.
 */
const FROM =
  /^\s*(?:import|export)\s+(type\s+)?[^"';]*?\bfrom\s+["']([^"']+)["']/gm;
const BARE = /^\s*import\s+["']([^"']+)["']/gm;
const DYNAMIC = /\bimport\(\s*["']([^"']+)["']\s*\)/g;

const imported = new Map<string, string[]>();

/** The app's own files `file` imports, read once. */
function importedBy(file: string): string[] {
  let files = imported.get(file);
  if (!files) {
    files = importsOf(read(file)).flatMap(
      (path) => resolveImport(file, path) ?? [],
    );
    imported.set(file, files);
  }
  return files;
}

function importsOf(text: string): string[] {
  return [
    ...[...text.matchAll(FROM)]
      .filter((match) => match[1] === undefined)
      .map((match) => match[2] as string),
    ...[...text.matchAll(BARE)].map((match) => match[1] as string),
    ...[...text.matchAll(DYNAMIC)].map((match) => match[1] as string),
  ];
}

/** Every file of the app's own a route draws from: its imports, theirs, and so on. Types left out. */
function reachable(entry: string): Set<string> {
  const seen = new Set<string>();
  const stack = [entry];
  while (stack.length > 0) {
    const file = stack.pop() as string;
    if (seen.has(file)) continue;
    seen.add(file);
    if (!/\.tsx?$/.test(file)) continue;
    for (const next of importedBy(file)) if (!seen.has(next)) stack.push(next);
  }
  return seen;
}

const MARKED = /data-proactivity-setting=("([^"]*)"|\{)/g;

/** The setting ids a file's controls carry, and whether any is computed rather than written out. */
function settingsIn(file: string): { ids: string[]; computed: boolean } {
  const ids: string[] = [];
  let computed = false;
  for (const match of read(file).matchAll(MARKED)) {
    if (match[2] === undefined) computed = true;
    else ids.push(match[2]);
  }
  return { ids, computed };
}

test("every proactivity setting is on exactly one screen, the one listed for it", () => {
  const routes = routeFiles(ROUTES).filter(
    (file) => !file.endsWith("routeTree.gen.ts"),
  );
  const homes = new Map<string, Set<string>>();
  const computed = new Set<string>();
  for (const route of routes) {
    for (const file of reachable(route)) {
      const found = settingsIn(file);
      if (found.computed) computed.add(relative(SRC, file));
      for (const id of found.ids) {
        const at = homes.get(id) ?? new Set<string>();
        at.add(relative(ROUTES, route));
        homes.set(id, at);
      }
    }
  }
  // An id must be written out, so this test can see it.
  expect([...computed]).toEqual([]);
  const found = Object.fromEntries(
    [...homes].map(([id, at]) => [id, [...at].sort()]),
  );
  const listed = Object.fromEntries(
    Object.entries(PROACTIVITY_SETTINGS).map(([id, route]) => [id, [route]]),
  );
  // One screen each, the listed one, and nothing marked that isn't listed.
  expect(found).toEqual(listed);
});

test("the walk sees a setting a route pulls in through another file", () => {
  // The screen the Chief of Staff's settings are drawn on reaches the switch for all Bots, which is
  // drawn by a component in another folder: the walk follows imports, not just the route file.
  const settings = join(
    ROUTES,
    "_authed/_app/chief-of-staff.settings.index.tsx",
  );
  const files = [...reachable(settings)].map((file) => relative(SRC, file));
  expect(files).toContain("components/settings/check-ins.tsx");
  // Notifications only says whether it is on, through a hook with no control in it.
  const notifications = join(ROUTES, "_authed/settings/notifications.tsx");
  expect(
    [...reachable(notifications)].map((file) => relative(SRC, file)),
  ).not.toContain("components/settings/check-ins.tsx");
});
