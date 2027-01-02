import { expect, test } from "bun:test";
import { join } from "node:path";

/*
 * EVERY ROW OF TODAY'S SETTINGS HAS A HOME IN THE NEW DESIGN. The new design's screens were drawn
 * from the design's own rows, and a row today's screen has and the design doesn't draw was left on
 * the old screen, which nobody in the new design sees: Chief of Staff settings' Where pings go, and
 * the Bot page's offer to turn on browser notifications. So every row today's screen draws (a
 * settings row's slot, or a row it takes from another part of the app) names where the new design
 * draws it, and that file draws it. A row added to today's screen fails here until it has a home.
 */

const SRC = join(import.meta.dir, "../src");
const read = (file: string) => Bun.file(join(SRC, file)).text();

type Home = {
  /** The new design's file that draws it. */
  file: string;
  /** What that file says, which is the row: its slot, or the piece it draws. */
  draws: string;
};

/** Today's Chief of Staff settings, a row per `slot`: each one's home in Checks across Bots. */
const CHIEF_OF_STAFF_SETTINGS = "components/chief-of-staff/settings-page.tsx";
const CHECKS = "components/checks-across-bots/checks-page.tsx";
const CHECKS_ACTIVITY = "components/checks-across-bots/activity-page.tsx";
const SLOT_HOMES: Record<string, Home> = {
  activity: { file: CHECKS, draws: 'slot="recent-checks"' },
  instructions: { file: CHECKS, draws: 'slot="instructions"' },
  learned: { file: CHECKS, draws: 'slot="learned"' },
  schedule: { file: CHECKS, draws: 'slot="frequency"' },
  "usage-bot": { file: CHECKS_ACTIVITY, draws: 'data-row="usage"' },
  "usage-not-woken": { file: CHECKS_ACTIVITY, draws: 'data-row="usage"' },
  "usage-total": { file: CHECKS_ACTIVITY, draws: 'data-row="usage"' },
  "usage-wake": { file: CHECKS_ACTIVITY, draws: 'data-row="usage"' },
  "wakes-when": { file: CHECKS, draws: 'slot="wakes-when"' },
  "where-pings-go": { file: CHECKS, draws: 'slot="where-pings-go"' },
  "your-apps": { file: CHECKS, draws: 'slot="connections"' },
};

/** Today's Bot page: each row it takes from elsewhere, and where the new design draws it. */
const BOT_PAGE = "components/bot-profile/profile.tsx";
const BOT_PAGES = "components/bot-settings/bot-pages.tsx";
const PIECE_HOMES: Record<string, Home> = {
  // Its questions, approvals and tasks: the Bot's For review in its subthread list, and Inbox.
  BotNeedsYou: {
    file: "components/redesign-shell/subthread-list/use-review.ts",
    draws: "review",
  },
  // Done this week: the Bot's plan panel, Tasks, Done.
  DoneTasks: { file: "components/planning/tasks-view.tsx", draws: "Done" },
  NotificationsOfferRow: {
    file: BOT_PAGES,
    draws: '<BrowserNotifications look="panel" />',
  },
  SharedAppNotice: {
    file: "components/bot-settings/bot-settings-panel.tsx",
    draws: "SharedAppNotice",
  },
  // Its activity and routines: Bot settings, Activity.
  BotActivityRow: { file: BOT_PAGES, draws: "BotActivitySections" },
  BotRoutinesSummary: {
    file: "components/bot-profile/activity.tsx",
    draws: "BotRoutinesSummary",
  },
  BotFindings: {
    file: "components/bot-proactivity/proactivity-tab.tsx",
    draws: "BotFindings",
  },
  // Paused: over the Bot's conversation.
  BotPausedBanner: {
    file: "routes/_authed/_app/channel/$channelId.tsx",
    draws: "BotPausedBanner",
  },
};

/** What a file imports from elsewhere in the app that isn't a primitive (ui, layout, icons, avatar). */
function piecesImported(text: string): string[] {
  const pieces: string[] = [];
  for (const [, names, from] of text.matchAll(
    /^import \{([^}]*)\} from "((?:@\/components\/|\.\/)[^"]+)";$/gm,
  )) {
    if (
      !from ||
      /@\/components\/(ui|layout|icons|agents\/abstract-avatar)\b/.test(from)
    )
      continue;
    for (const name of (names ?? "").split(",")) {
      const piece = name.replace(/^\s*type\s+/, "").trim();
      // A component: a capital first letter. A hook (useNeedsYou) reads, and draws nothing.
      if (/^[A-Z]/.test(piece)) pieces.push(piece);
    }
  }
  return pieces;
}

test("every row of today's Chief of Staff settings has a home in Checks across Bots", async () => {
  const today = await read(CHIEF_OF_STAFF_SETTINGS);
  const slots = [...today.matchAll(/slot="([a-z-]+)"/g)].map(([, s]) => s);
  expect(slots.length).toBeGreaterThan(5);
  const homeless = slots.filter((slot) => !((slot ?? "") in SLOT_HOMES));
  expect(homeless).toEqual([]);
  for (const slot of new Set(slots)) {
    const home = SLOT_HOMES[slot ?? ""];
    if (!home) continue;
    expect({
      slot,
      drawn: (await read(home.file)).includes(home.draws),
    }).toEqual({ slot, drawn: true });
  }
});

test("every row today's Bot page takes from elsewhere has a home in the new design", async () => {
  const pieces = piecesImported(
    (await read(BOT_PAGE)).replaceAll(
      /import \{\n([\s\S]*?)\n\} from/g,
      (_, n) => `import {${String(n).replaceAll("\n", " ")}} from`,
    ),
  );
  expect(pieces).toContain("NotificationsOfferRow");
  const homeless = pieces.filter((piece) => !(piece in PIECE_HOMES));
  expect(homeless).toEqual([]);
  for (const piece of pieces) {
    const home = PIECE_HOMES[piece];
    if (!home) continue;
    expect({
      piece,
      drawn: (await read(home.file)).includes(home.draws),
    }).toEqual({ piece, drawn: true });
  }
});

test("a home named for a row today's screens no longer draw is out of date", async () => {
  const slots = new Set(
    [
      ...(await read(CHIEF_OF_STAFF_SETTINGS)).matchAll(/slot="([a-z-]+)"/g),
    ].map(([, s]) => s),
  );
  expect(Object.keys(SLOT_HOMES).filter((slot) => !slots.has(slot))).toEqual(
    [],
  );
  const bot = await read(BOT_PAGE);
  expect(
    Object.keys(PIECE_HOMES).filter(
      (piece) => !new RegExp(`\\b${piece}\\b`).test(bot),
    ),
  ).toEqual([]);
});
