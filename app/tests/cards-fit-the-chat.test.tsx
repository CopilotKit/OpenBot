import {
  afterAll,
  beforeAll,
  describe,
  expect,
  setDefaultTimeout,
} from "bun:test";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { Browser, Page } from "playwright-core";
import type {
  MorningBrief,
  MorningBriefEntry,
  TaskListEntry,
  TaskListPage,
} from "@/lib/api/generated/model";
import { expectSettled } from "../../tests/support/settled-read";
import { endWaitsAfterAll } from "../../tests/support/wait-until";
import { ME_PATH, meBody } from "./accounts-api";
import {
  APPS_SETTING_PATH,
  DEPLOYMENT_PATH,
  deploymentBody,
} from "./admin-settings-api";
import { appAccess } from "./app-access-fixture";
import {
  bundle,
  ORIGIN,
  packageDir,
  packageStylesheet,
  restyle,
  shoot,
  shots,
  THEMES,
  type Theme,
} from "./artifacts-screens.harness";
import { botAppBody, botAppPath } from "./bot-grants-api";
import { BOTS_PATH } from "./bots-api";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";
import {
  COLUMNS,
  CONVERSATION_CARD_FOLDERS,
  CONVERSATION_CARDS,
  GALLERY_FIXTURES,
  REFUSALS,
} from "./cards-fit-the-chat.data";
import {
  connectionBody,
  MY_CONNECTIONS_PATH,
  myConnectionPath,
} from "./connections-api";
import { still } from "./page-still";
import { test } from "./renderer-crash";

// A card in each column, light and dark, in a real browser: 5x its slowest on a loaded runner.
setDefaultTimeout(60_000);

/**
 * EVERY CARD A BOT DRAWS FITS THE CHAT IT IS DRAWN IN.
 *
 * Reported on 2026-12-11 (P1, "Product Experience is broken when opening Chief of Staff"): "components
 * are too large and most of the time out of the viewport". The morning brief's card stood taller than
 * the Chief of Staff's Chat tab; a table of 100 rows, a checklist of 30 or a dozen choices did the
 * same anywhere. Built-in Bots and connected AG-UI Bots draw the same components, so the rule is held
 * on the components.
 *
 * THE RULE, from the leaders' published guidance (cited in the pull request): an inline card is never
 * taller than the chat shows (OpenAI's Apps SDK: "up to the height of the mobile display area", no
 * scrolling inside the card); what is longer is disclosed with Show all (OpenAI's "Show more",
 * Microsoft's "Show more/Show less"), and it is all still there once opened. And a card is never wider
 * than its column, in a narrow window as in a wide one.
 *
 * So each card below is drawn in a real browser with a LARGE fixture (a dozen things, long titles), in
 * the transcript's own column, at each width and visible height a conversation is read at (`COLUMNS`:
 * the whole window's conversation, the Chief of Staff's Chat tab, a narrow window and a phone-width
 * column), and must:
 *
 * - stand no taller than the conversation shows;
 * - stand no wider than its column, with nothing past its edges;
 * - once every fold in it is opened (its button found by `aria-expanded`), show the end of what it
 *   was given, with nothing folded left.
 *
 * And the list is the app's: every component a gallery file registers, and every `*-card.tsx` in the
 * folders a conversation draws cards from, has a fixture here, or the first test fails and names it.
 * An interface a Bot generates itself (A2UI, what a connected AG-UI Bot draws) is drawn through the
 * real transcript and held to the same rule.
 *
 *   OPENBOT_APP_BROWSER=1 bun test app/tests/cards-fit-the-chat.test.tsx
 *
 * Chromium by default; OPENBOT_APP_ENGINES=webkit draws it in Safari's engine, as CI's WebKit job
 * does. With OPENBOT_APP_SHOTS=<dir> each card is saved as cards-<card>-<column>-<engine>-<theme>-
 * <folded|open>.png, light and dark.
 */
const asked = process.env.OPENBOT_APP_BROWSER === "1";
const engine =
  (process.env.OPENBOT_APP_ENGINES ?? "chromium").split(",")[0]?.trim() ===
  "webkit"
    ? "webkit"
    : "chromium";

const COMPONENTS = join(import.meta.dir, "..", "src", "components");
const FIXTURE = readFileSync(
  join(import.meta.dir, "cards-fit-the-chat.fixture.tsx"),
  "utf8",
);

const COPILOTKIT_CSS = readFileSync(
  packageStylesheet("@copilotkit/react-core/v2/styles.css"),
  "utf8",
);

const ORGANIZATION = "/api/v2/organizations/default";
const PEOPLE = `${ORGANIZATION}/people/me`;
const NOW = "2026-12-11T09:40:00.000Z";

const COS = { id: "cos", name: "Chief of Staff", avatarSeed: null };
const SALES = { id: "sales", name: "Sales", avatarSeed: null };

/** The things the morning brief and the look name: twelve, long titles, the last one named. */
const TITLES = Array.from({ length: 12 }, (_, index) =>
  index === 11
    ? "Last thing: book the offsite"
    : `Thing ${index + 1}: send the Acme renewal to Dana before her Friday board meeting, with the revised seat count`,
);

function entry(index: number): TaskListEntry {
  return {
    id: `item:${index + 1}`,
    kind: "item",
    sourceId: `item:${index + 1}`,
    state: "needs_you",
    speed: index === 0 ? "now" : "today",
    rank: index + 1,
    title: TITLES[index] ?? "",
    detail: null,
    ask: "Decision",
    bots: [
      { ...COS, role: "holder" },
      { ...SALES, role: "origin" },
    ],
    taskId: null,
    conversationId: `conv_${index + 1}`,
    link: null,
    sourceApp: null,
    waitingOn: null,
    looksDone: null,
    returnedAt: null,
    raisedAt: NOW,
    updatedAt: NOW,
    doneAt: null,
  };
}

const LIST: TaskListPage = {
  entries: TITLES.map((_, index) => entry(index)),
  counts: { needsYou: 12, beingHandled: 0, done: 0, now: 1 },
  nextCursor: null,
};

const BRIEF: MorningBrief = {
  id: "brief_1",
  botId: "cos",
  conversationId: "conv_cos",
  localDate: "2026-12-11",
  summary:
    "Ben's keep-or-close call on 14 old PRs, a call with Atai and Sam that isn't confirmed yet, and Travis's SEO question on the Solutions pages. Release Notes found nothing new, but the Claude Agent SDK Bot couldn't run because its address isn't found.",
  counts: { needsYou: 15, beingHandled: 0, done: 0, now: 1 },
  needsYou: TITLES.map(
    (title, index): MorningBriefEntry => ({
      entryId: `item:${index + 1}`,
      title,
      speed: index === 0 ? "now" : "today",
      bots: [
        { ...COS, role: "holder" },
        { ...SALES, role: "origin" },
      ],
      firstStep:
        "Hi Dana, the renewal is attached with the seat count we agreed on Tuesday. Can you sign by Friday so it goes to your board?",
      current: entry(index),
    }),
  ),
  beingHandled: [],
  createdAt: NOW,
};

/** A tall picture, for the cards that show one. */
const POSTER = `<svg xmlns="http://www.w3.org/2000/svg" width="1024" height="1792" viewBox="0 0 1024 1792"><rect width="1024" height="1792" fill="#0f766e"/><circle cx="512" cy="600" r="260" fill="#fde68a"/></svg>`;

/** The Bot the app-access card asks about, as `getBot` answers it. */
const SALES_BOT = {
  id: "sales",
  name: "Sales",
  title: "Sales",
  roleDescription: "Renewals and the calendar around them.",
  avatarSeed: null,
  visibility: "private",
  hidden: false,
  pinned: false,
  systemOwned: false,
  packageBotId: null,
  endpoint: null,
  hasAuth: false,
  hasCallbackToken: false,
  isolated: false,
  canManage: true,
  mine: true,
  ownerless: false,
  withheld: false,
  assignedToMe: false,
  builtIn: false,
  runsOnOpenBotModel: false,
  keyFromOpenBot: false,
  isolationActive: false,
  isolationOffReason: null,
};

/**
 * The API's answer to one request, as the server's routes give it, or undefined where this test's
 * server has no answer (and the test fails, naming it).
 */
function answer(path: string, method: string): unknown {
  if (method === "GET" && path === `${PEOPLE}/morning-briefs/brief_1`)
    return BRIEF;
  if (method === "GET" && path === `${PEOPLE}/task-list`) return LIST;
  if (method === "POST" && path.endsWith("/components/showActivityReport/call"))
    return { allowed: true, data: REFUSALS };
  if (method === "POST" && path.endsWith("/bots/read")) return { bots: [] };
  // The app-access card: Google Calendar, which this member hasn't connected, on their own Bot.
  if (method === "GET" && path === botAppPath("sales", "googlecalendar"))
    return botAppBody(
      appAccess({
        key: "googlecalendar",
        displayName: "Google Calendar",
        state: "not_connected",
        accountHolder: "you",
        needsConnect: true,
      }),
    );
  if (method === "GET" && path === `${BOTS_PATH}/sales`)
    return { bot: SALES_BOT };
  if (method === "GET" && path === DEPLOYMENT_PATH)
    return deploymentBody({ edition: "team" });
  if (method === "GET" && path === ME_PATH)
    return meBody({
      user: {
        id: "dana",
        name: "Dana Whitfield",
        email: "dana.whitfield@northwind.example",
        role: "member",
      },
    });
  if (method === "GET" && path === APPS_SETTING_PATH)
    return { lockedDown: false };
  // The Connect card: the person's connections, Google Calendar not among them.
  if (method === "GET" && path === MY_CONNECTIONS_PATH)
    return { connections: [], nextCursor: null };
  // Another account: the one Google Calendar account they hold, and room for another.
  if (method === "GET" && path === myConnectionPath("googlecalendar"))
    return connectionBody({ serverId: "googlecalendar", canAddAccount: true });
  if (
    method === "GET" &&
    path === myConnectionPath("googlecalendar", "accounts")
  )
    return {
      accounts: [
        {
          id: "acct_work",
          identity: "dana.whitfield@northwind.example",
          label: "Work",
          isDefault: true,
          connectedAt: "2026-11-01T09:00:00.000Z",
        },
      ],
      nextCursor: null,
    };
  // The activity report names the Bots it read.
  if (method === "GET" && path === BOTS_PATH)
    return {
      bots: [SALES_BOT, { ...SALES_BOT, id: "cos", name: "Chief of Staff" }],
      nextCursor: null,
    };
  // A look: when the morning brief comes, on by default.
  if (method === "GET" && path === `${PEOPLE}/morning-brief`)
    return {
      enabled: true,
      time: "08:00",
      timeZone: "UTC",
      weekdays: [1, 2, 3, 4, 5],
      nextAt: "2026-12-14T08:12:00.000Z",
      lastAt: "2026-12-11T08:12:00.000Z",
      lastBriefId: "brief_1",
    };
  // A generated interface: the runtime the transcript is drawn under, with no agents of its own.
  if (method === "GET" && path === "/api/copilotkit/info")
    return {
      version: "fixture",
      agents: {},
      mode: "sse",
      telemetryDisabled: true,
    };
  return undefined;
}

let browser: Browser | undefined;
let script: string;
/** What each page reported as a page error. */
const pageErrors = new WeakMap<Page, string[]>();
/**
 * The requests each page made that this test's server had no answer for. A card is measured as a
 * person sees it, from the server's answers, so every one fails the test, by name (as Mock Service
 * Worker's `onUnhandledRequest: "error"` does). FOUND IN CI: the app-access card's reads went
 * unanswered, the card was measured while they were retried, and a second later it fell back to the
 * Connect card under the test's hands (issues #3740, #3742, #3745).
 */
const unansweredReads = new WeakMap<Page, string[]>();

beforeAll(async () => {
  if (!asked) return;
  script = await bundle("cards-fit-the-chat.fixture.tsx");
  const playwright = await import("playwright-core");
  // The CI job installs full Chromium without the headless shell.
  browser = await playwright[engine].launch(
    engine === "chromium" ? { channel: "chromium" } : {},
  );
}, 120_000);

afterAll(async () => {
  await browser?.close();
}, BROWSER_TEARDOWN_MS);

async function open(
  card: string,
  column: (typeof COLUMNS)[number],
  theme: Theme,
): Promise<Page> {
  if (!browser) throw new Error("no browser");
  const page = await browser.newPage({
    viewport: { width: column.width, height: column.visible + 120 },
    colorScheme: theme,
    reducedMotion: "reduce",
    timezoneId: "UTC",
  });
  const errors: string[] = [];
  pageErrors.set(page, errors);
  const unanswered: string[] = [];
  unansweredReads.set(page, unanswered);
  page.on("pageerror", (error) => {
    errors.push(error.message);
    console.error(error);
  });
  const inter = join(packageDir("@fontsource-variable/inter"), "files");
  await page.route(`${ORIGIN}/**`, async (route) => {
    const url = new URL(route.request().url());
    const at = url.pathname;
    if (at === "/cards.js")
      return route.fulfill({ contentType: "text/javascript", body: script });
    const font = join(inter, at.split("/").pop() ?? "");
    if (at.startsWith("/files/") && existsSync(font))
      return route.fulfill({ path: font });
    // The picture a card shows, read from the conversation's attachment address.
    if (/\/attachments\/[^/]+$/.test(at))
      return route.fulfill({
        contentType: "image/svg+xml",
        body: route.request().method() === "HEAD" ? "" : POSTER,
      });
    if (at.startsWith("/api/")) {
      const method = route.request().method();
      const served = answer(at, method);
      if (served !== undefined) return route.fulfill({ json: served });
      // Not a request the real server leaves unanswered: the card would be measured in the state
      // it falls back to on a failure, not the one a person sees.
      unanswered.push(`${method} ${at}`);
      return route.fulfill({ status: 404, json: { detail: "Not found." } });
    }
    return route.fulfill({
      contentType: "text/html",
      body: `<!doctype html><html lang="en" class="${theme}" style="color-scheme: ${theme}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1.0"></head><body><div id="root"></div><script type="module" src="/cards.js"></script></body></html>`,
    });
  });
  // Waited on by what it draws, not the load event: the bundle is the app's conversation, and on a
  // loaded runner its load alone ran past Playwright's 30 seconds.
  await page.goto(
    `${ORIGIN}/?card=${encodeURIComponent(card)}&visible=${column.visible}`,
    { waitUntil: "commit" },
  );
  await page
    .locator("[data-card-under-test]")
    .getByText(lastOf(card))
    .first()
    .waitFor({ state: "attached", timeout: 40_000 });
  // CopilotKit's stylesheet first, then the app's, as main.tsx imports them.
  await page.addStyleTag({ content: COPILOTKIT_CSS });
  await restyle(page);
  // Styled, the card lays out again, and a fold measures what it now holds.
  await restyle(page);
  await still(page);
  return page;
}

function lastOf(card: string): string {
  const last = GALLERY_FIXTURES[card]?.last ?? CONVERSATION_CARDS[card]?.last;
  if (!last) throw new Error(`no fixture for ${card}`);
  return last;
}

/** The card's size against its column and the conversation's visible height, and what sticks out. */
function measure(page: Page) {
  return page.evaluate(() => {
    const under = document.querySelector(
      "[data-card-under-test]",
    ) as HTMLElement;
    // A generated interface is drawn by the real transcript: the card is its row, not the transcript.
    const card =
      under.querySelector<HTMLElement>("[data-slot=generated-interface]") ??
      under.querySelector<HTMLElement>("[data-generative-ui-chat-surface]") ??
      under;
    // What the conversation shows: the nearest viewport that scrolls, as the fold reads it.
    let viewport: HTMLElement | null = card.parentElement;
    while (
      viewport &&
      !/(auto|scroll)/.test(getComputedStyle(viewport).overflowY)
    )
      viewport = viewport.parentElement;
    if (!viewport) throw new Error("no conversation viewport around the card");
    const box = card.getBoundingClientRect();
    /** What shows of an element: its box, cut by every ancestor in the card that clips it. */
    const shownOf = (element: Element) => {
      const rect = element.getBoundingClientRect();
      let left = rect.left;
      let right = rect.right;
      for (
        let at = element.parentElement;
        at && at !== card;
        at = at.parentElement
      ) {
        if (getComputedStyle(at).overflowX === "visible") continue;
        const clip = at.getBoundingClientRect();
        left = Math.max(left, clip.left);
        right = Math.min(right, clip.right);
      }
      return { left, right, width: right - left, height: rect.height };
    };
    const outside = [...card.querySelectorAll("*")]
      // Inside a scroller that scrolls sideways on purpose (a table), what is past the edge is
      // reached by scrolling it.
      .filter((element) => !element.parentElement?.closest(".overflow-x-auto"))
      .filter((element) => {
        const shown = shownOf(element);
        return (
          shown.width > 0 &&
          shown.height > 0 &&
          (shown.left < box.left - 0.5 || shown.right > box.right + 0.5)
        );
      })
      .map(
        (element) =>
          element.getAttribute("aria-label") ||
          element.textContent?.trim().slice(0, 40) ||
          element.tagName,
      );
    return {
      height: Math.round(box.height),
      visible: viewport.clientHeight,
      sideways:
        card.scrollWidth > card.clientWidth + 1 ||
        document.documentElement.scrollWidth > innerWidth,
      outside,
    };
  });
}

/** Opens every fold in the card, by its button: the one that says, by `aria-expanded`, it is closed. */
async function openFolds(page: Page) {
  const closed = page.locator(
    "[data-card-under-test] button[aria-controls][aria-expanded=false]",
  );
  for (let tries = 0; tries < 10; tries += 1) {
    const index = await closed.evaluateAll((buttons) =>
      buttons.findIndex((button) =>
        document
          .getElementById(button.getAttribute("aria-controls") ?? "")
          ?.matches("[data-slot=chat-fold]"),
      ),
    );
    if (index < 0) return;
    await closed.nth(index).click();
    await still(page);
  }
  throw new Error("a fold that would not open");
}

const themes = shots ? THEMES : (["light"] as const);

describe("every card a Bot draws is measured here", () => {
  test("every gallery file is drawn by the fixture", () => {
    const files = readdirSync(join(COMPONENTS, "gallery")).filter(
      (file) =>
        file.endsWith(".tsx") &&
        /export const GALLERY\b/.test(
          readFileSync(join(COMPONENTS, "gallery", file), "utf8"),
        ),
    );
    expect(files.length).toBeGreaterThan(0);
    expect(
      files.filter(
        (file) =>
          !FIXTURE.includes(`"@/components/gallery/${file.slice(0, -4)}"`),
      ),
    ).toEqual([]);
  });

  test("every conversation card file has a large fixture", () => {
    const files = CONVERSATION_CARD_FOLDERS.flatMap((folder) =>
      readdirSync(join(COMPONENTS, folder))
        .filter((file) => file.endsWith("-card.tsx"))
        .map((file) => `${folder}/${file.slice(0, -4)}`),
    );
    expect(files.filter((file) => !CONVERSATION_CARDS[file])).toEqual([]);
    expect(files.filter((file) => !FIXTURE.includes(`"${file}"`))).toEqual([]);
  });
});

// Side by side: each test opens its own page in the one browser and closes it, and shares nothing
// else. One after another its 111 tests took 4.5 minutes, the whole of Chromium's second shard and
// most of WebKit's (main run 48925409621), against the 2.5 a file may take (scripts/browser-timings.ts).
describe.concurrent.skipIf(!asked)(
  "a card a Bot draws fits the chat it is drawn in",
  () => {
    endWaitsAfterAll();
    test("every component the gallery registers has a large fixture", async () => {
      const page = await open("showRecord", COLUMNS[0], "light");
      try {
        const names = (await page.evaluate(
          () => (window as { galleryNames?: string[] }).galleryNames ?? [],
        )) as string[];
        expect(names.length).toBeGreaterThan(0);
        expect(names.filter((name) => !GALLERY_FIXTURES[name])).toEqual([]);
      } finally {
        await page.close();
      }
    }, 60_000);

    for (const card of [
      ...Object.keys(GALLERY_FIXTURES),
      ...Object.keys(CONVERSATION_CARDS),
    ])
      for (const column of COLUMNS)
        test(`${card}, ${column.name}: no taller than the chat shows, no wider than its column, all of it reachable`, async () => {
          for (const theme of themes) {
            const page = await open(card, column, theme);
            try {
              expect({
                card,
                unanswered: unansweredReads.get(page) ?? [],
              }).toEqual({ card, unanswered: [] });
              const folded = await measure(page);
              await shoot(
                page,
                `cards-${card.replace("/", "-")}-${column.name}-${engine}-${theme}-folded`,
              );
              expect({
                column: column.name,
                taller:
                  folded.height > folded.visible &&
                  `${folded.height}px in ${folded.visible}px`,
                sideways: folded.sideways,
                outside: folded.outside,
              }).toEqual({
                column: column.name,
                taller: false,
                sideways: false,
                outside: [],
              });

              await openFolds(page);
              const whole = page
                .locator("[data-card-under-test]")
                .getByText(lastOf(card))
                .first();
              await whole.scrollIntoViewIfNeeded();
              await still(page);
              await shoot(
                page,
                `cards-${card.replace("/", "-")}-${column.name}-${engine}-${theme}-open`,
              );
              await expectSettled(() =>
                page.locator("[data-card-under-test] [data-folded]").count(),
              ).toBe(0);
              await expectSettled(() => whole.isVisible()).toBe(true);
              const opened = await measure(page);
              expect(opened.sideways).toBe(false);
              expect(opened.outside).toEqual([]);
              // A fold that measures inside its own observer's callback loops it: a page error.
              expect(
                (pageErrors.get(page) ?? []).filter((message) =>
                  message.includes("ResizeObserver loop"),
                ),
              ).toEqual([]);
            } finally {
              await page.close();
            }
          }
        }, 60_000);
  },
);
