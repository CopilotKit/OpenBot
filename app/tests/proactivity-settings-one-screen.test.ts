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

/*
 * ONE SCREEN FOR EACH PERSON, WHERE THE NEW DESIGN MOVES A SETTING. With the new design on, the Chief
 * of Staff's settings are under Settings → Notifications (Checks across Bots, Morning brief, and the
 * switch for all Bots on Notifications itself), and each of its old screens sends to the new one
 * before drawing anything (chief-of-staff-old-addresses, checks-across-bots tests). With it off, the
 * new screens send to the old ones. So each person reaches each setting on exactly one screen either
 * way: the one listed above, or the one listed here.
 */
export const REDESIGN_MOVES_TO: Record<string, string> = {
  // A Bot's own choices: the side panel's Proactivity, opened from Bot settings (REDESIGN_PANELS).
  proactive: "panel: a Bot's Proactivity",
  "wakes-when": "panel: a Bot's Proactivity",
  // Its Reports to and Schedule pages, opened from Proactivity's rows in the same panel.
  "reports-to": "panel: a Bot's Proactivity",
  schedule: "panel: a Bot's Proactivity",
  proactivity: "_authed/settings/notifications.tsx",
  "chief-of-staff-coverage": "_authed/settings/notifications_.checks_.bots.tsx",
  "morning-brief": "_authed/settings/notifications_.brief.tsx",
  "chief-of-staff-schedule":
    "_authed/settings/notifications_.checks_.frequency.tsx",
  "chief-of-staff-instructions":
    "_authed/settings/notifications_.checks_.instructions.tsx",
  "chief-of-staff-pause": "_authed/settings/notifications_.checks.tsx",
  // "chief-of-staff-bot" has no new home: the new design's checks are a service, not a Bot, so no
  // screen of it asks which Bot runs them (checks-across-bots-no-bot.test.tsx). Today's design only.
  "chief-of-staff-apps":
    "_authed/settings/notifications_.checks_.connections.tsx",
};

/*
 * THE NEW DESIGN'S SIDE PANEL: A SCREEN OF ITS OWN. A panel view (components/planning/openers.tsx) has
 * no address: the frame around every page can open it, so every route that draws the frame imports
 * it. It is one screen all the same, the one the design puts those settings on. So the walk from a
 * route stops at a panel's view, and each view is walked as the screen named here. Each page that
 * held the view's settings draws, in the new design, a row that opens the panel instead of the
 * controls (`BotProactivity`, held to it below).
 */
export const REDESIGN_PANELS: Record<string, string> = {
  "components/planning/proactivity-view.tsx": "panel: a Bot's Proactivity",
  // The pages Proactivity's rows open (Reports to, Schedule, Add focus, Add event, What it has
  // learned, a focus's page) are steps of the same panel, with Back to Proactivity: one screen.
  "components/planning/proactivity-pages.tsx": "panel: a Bot's Proactivity",
};

/** What a page that held a panel's settings draws in their place: the controls today, else the panel. */
const HANDS_OVER = "components/bot-proactivity/bot-proactivity.tsx";

/*
 * ONE SCREEN FOR EACH PERSON, WHERE BOT ADMIN TAKES A BOT'S PAGE OVER. In Bot admin, whoever sets a
 * Bot up has its pages as tabs there: the Bot's own page sends them to its tab (`openInBotAdmin`,
 * lib/bot-admin/redirect.ts), and everybody else keeps the page. So a setting listed on such a page
 * is drawn on its Bot admin tab too, by the same component: each person still reaches it on exactly
 * one screen, and the two can't drift apart, because they are one control. Each entry names the
 * page, the tab's route file and the address the page sends to; the tests below hold the page to
 * really sending there, and the tab to drawing the very same controls.
 */
export const BOT_ADMIN_TAKES_OVER: Record<
  string,
  { tab: string; address: string }
> = {
  // Bot admin's Routines & triggers tab has the Bot's proactivity under its routines.
  "_authed/_app/bots.$agentId.proactivity.tsx": {
    tab: "_authed/_app/bot-admin.$botId.routines.tsx",
    address: "/bot-admin/$botId/routines",
  },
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

/**
 * Every file of the app's own a screen draws from: its imports, theirs, and so on. Types left out. A
 * side panel's view is a screen of its own (REDESIGN_PANELS), so the walk stops short of one it meets.
 */
function reachable(entry: string): Set<string> {
  const seen = new Set<string>();
  const stack = [entry];
  while (stack.length > 0) {
    const file = stack.pop() as string;
    if (seen.has(file)) continue;
    if (file !== entry && REDESIGN_PANELS[relative(SRC, file)]) continue;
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
  const screens: [string, string][] = [
    ...routes.map((route): [string, string] => [
      route,
      relative(ROUTES, route),
    ]),
    ...Object.entries(REDESIGN_PANELS).map(([view, name]): [string, string] => [
      join(SRC, view),
      name,
    ]),
  ];
  for (const [entry, screen] of screens) {
    for (const file of reachable(entry)) {
      const found = settingsIn(file);
      if (found.computed) computed.add(relative(SRC, file));
      for (const id of found.ids) {
        const at = homes.get(id) ?? new Set<string>();
        at.add(screen);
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
    Object.entries(PROACTIVITY_SETTINGS).map(([id, route]) => {
      const takenOver = BOT_ADMIN_TAKES_OVER[route];
      const moved = REDESIGN_MOVES_TO[id];
      return [
        id,
        [
          route,
          ...(takenOver ? [takenOver.tab] : []),
          ...(moved ? [moved] : []),
        ].sort(),
      ];
    }),
  );
  // One screen each, the listed one (and its Bot admin tab, for whoever it sends there, and the new
  // design's screen, which the old one sends to with it on), and nothing marked that isn't listed.
  expect(found).toEqual(listed);
});

test("a page Bot admin takes over sends there, and its tab draws the same controls", () => {
  for (const [page, { tab, address }] of Object.entries(BOT_ADMIN_TAKES_OVER)) {
    const source = read(join(ROUTES, page));
    // The page sends whoever sets the Bot up to the tab, by the shared redirect.
    expect({ page, sends: /\bopenInBotAdmin\(/.test(source) }).toEqual({
      page,
      sends: true,
    });
    expect({ page, to: source.includes(`"${address}"`) }).toEqual({
      page,
      to: true,
    });
    // The tab is the route at that address.
    expect({
      tab,
      address: read(join(ROUTES, tab)).includes(`"/_authed/_app${address}"`),
    }).toEqual({ tab, address: true });
    // The same files draw each of the page's settings on both: one control, two ways in.
    const drawing = (route: string) =>
      [...reachable(join(ROUTES, route))]
        .filter((file) => settingsIn(file).ids.length > 0)
        .map((file) => relative(SRC, file))
        .sort();
    expect({ tab, drawing: drawing(tab) }).toEqual({
      tab,
      drawing: drawing(page),
    });
  }
});

test("in the new design, a page that held a panel's settings opens the panel instead of drawing them", () => {
  // The panel's view draws the controls; each page that held them (a Bot's Proactivity page, and its
  // Bot admin tab) reaches them only through the handover, which draws them only outside the new
  // design's frame and otherwise opens the panel.
  const handover = read(join(SRC, HANDS_OVER));
  expect(handover).toMatch(/\buseSidePanelIfAny\(/);
  expect(handover).toMatch(/\.openProactivity\(/);
  for (const page of [
    "_authed/_app/bots.$agentId.proactivity.tsx",
    "_authed/_app/bot-admin.$botId.routines.tsx",
  ]) {
    const files = [...reachable(join(ROUTES, page))].map((file) =>
      relative(SRC, file),
    );
    expect({ page, handsOver: files.includes(HANDS_OVER) }).toEqual({
      page,
      handsOver: true,
    });
    // Nothing else on the page imports the controls past the handover.
    const direct = files.filter(
      (file) =>
        file !== HANDS_OVER &&
        importedBy(join(SRC, file)).some((next) =>
          next.endsWith("bot-proactivity/proactivity-tab.tsx"),
        ),
    );
    expect({ page, direct }).toEqual({ page, direct: [] });
  }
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
  // Today's Notifications only says whether it is on, through a hook with no control in it; the new
  // design's has its own switch (REDESIGN_MOVES_TO), never today's.
  const notifications = join(ROUTES, "_authed/settings/notifications.tsx");
  expect(
    [...reachable(notifications)].map((file) => relative(SRC, file)),
  ).not.toContain("components/settings/check-ins.tsx");
});
