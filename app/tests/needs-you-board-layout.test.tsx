import { afterAll, beforeAll, describe, expect } from "bun:test";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Browser, BrowserType, Page } from "playwright-core";
import { compile } from "tailwindcss";
import { getGetBotResponseMock } from "@/lib/api/generated/bots/bots.msw";
import { approvalInboxResponse } from "./approvals-api";
import { answerBotAttention, answerBotsList, attentionOf } from "./bots-api";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";
import {
  CONVERSATIONS_PATH,
  conversationPage,
  taskOf,
} from "./conversations-api";
import { still } from "./page-still";
import { test } from "./renderer-crash";
import { answerScheduleLists, pathOf } from "./schedules-api";
import { browserBuild } from "./browser-bundle";

/**
 * A row of the Needs you board is read whole at a phone's width and a chat's.
 *
 * FOUND LIVE at 390px: a task waiting on a question, answered from its row, drew its Answer, Dismiss,
 * Mark done and Open beside its words, and the words had what was left: the title read "P..", and
 * "Needs input · 39 seconds ago · Your choice determines where to plan the dinner." ran down the row
 * a word to a line. A row now stacks where it is narrow: its title and status in full across the
 * row, its answers on a line of their own under them, and what is left of its actions (Mark done,
 * Open) in a menu when they do not fit on that line too.
 *
 * Drawn in a real browser, in the app's real frame, because where a row wraps is the browser's
 * layout to decide. The Bots page and a Bot's page each hold: a task waiting on a question, a task
 * waiting on an approval, a task that couldn't finish, and a question asked outside any task. Each
 * is checked at a phone's width (390), a chat's (650) and a narrow window's (768, where the sidebar
 * is beside the page): no row's words are cut or squeezed, no button sits on them or outside its
 * row, a row's buttons keep to one line, and every action is still on the row or in its menu.
 *
 *   OPENBOT_APP_BROWSER=1 bun test app/tests/needs-you-board-layout.test.tsx
 *
 * Chromium by default, as CI has it. OPENBOT_APP_ENGINES=chromium,webkit adds WebKit. With
 * OPENBOT_APP_SHOTS=<dir> each page is saved as <page>-<engine>-<theme>-<width>.png, light and dark.
 */
const asked = process.env.OPENBOT_APP_BROWSER === "1";
const shots = process.env.OPENBOT_APP_SHOTS;
const engines = (process.env.OPENBOT_APP_ENGINES ?? "chromium")
  .split(",")
  .map((engine) => engine.trim())
  .filter((engine) => engine === "chromium" || engine === "webkit") as (
  | "chromium"
  | "webkit"
)[];

const APP = join(import.meta.dir, "..");
const ORIGIN = "http://openbot.test";
const ORGANIZATION = "/api/v2/organizations/default";
const TASKS = `${ORGANIZATION}/tasks`;

const WIDTHS = [390, 650, 768] as const;
const THEMES = ["light", "dark"] as const;
type Theme = (typeof THEMES)[number];

const NOW = new Date().toISOString();

const DINNER = "Plan a Seattle team dinner for twelve people next Friday";
const SEEDS = "Order the basil and tomato seeds from Fernhill Garden Supply";
const CATERERS = "Compare quotes from the three caterers";
/*
 * A task the person stopped. Its line says what stopping did; cut to one line at 390 it read "You
 * stopped this. Anything it had already..." (found in the big test's fix pass).
 */
const STOPPED = "Draft the EU customer refunds guide";
const ASKED =
  "Which Seattle neighbourhood would you prefer for the team dinner: Capitol Hill, Ballard or Fremont?";
const REPORT =
  "Should I send the weekly report to the whole team or only to Dana?";

const task = (
  id: string,
  title: string,
  status: string,
  rest: Record<string, unknown> = {},
) =>
  taskOf({
    id,
    agentId: "inbox",
    channelId: `c-${id}`,
    threadId: `t-${id}`,
    title,
    why: null,
    origin: "delegated",
    suggestionId: null,
    sourceApp: null,
    sourceLink: null,
    originChannelId: "c-main",
    status,
    failure: null,
    failedAt: null,
    next: null,
    resolvedAt: null,
    createdAt: NOW,
    updatedAt: NOW,
    ...rest,
  });

const TASK_LIST = [
  task("q", DINNER, "needs_input", {
    next: `Waiting for your answer: ${ASKED}`,
  }),
  task("a", SEEDS, "needs_input", {
    next: "Waiting for your approval: click the button “Place order” on shop.example",
  }),
  task("s", STOPPED, "failed", {
    failure: "you stopped it",
    failedAt: NOW,
    stoppedAt: NOW,
  }),
  task("f", CATERERS, "failed", {
    failure: "the caterers' site didn't answer",
    failedAt: NOW,
  }),
];

const INBOX = {
  enabled: true,
  questions: [
    {
      id: "question-q",
      botId: "inbox",
      threadId: "t-q",
      channelId: "c-q",
      question: ASKED,
      why: "Your choice determines where to plan the dinner.",
    },
    {
      id: "question-x",
      botId: "inbox",
      threadId: "t-x",
      channelId: "c-x",
      question: REPORT,
      why: "Dana asked for it by Friday.",
    },
  ],
  requests: [
    {
      id: "r-a",
      action: {
        botId: "inbox",
        toolRef: "computer_click",
        effect: "write",
        scope: "shop.example",
        threadId: "t-a",
        args: { element: "Place order" },
        target: null,
        policy: {
          behaviour: "ask",
          source: "kind",
          reason: "Paying, buying or moving money asks you first.",
        },
      },
    },
  ],
};

const BOT = {
  ...getGetBotResponseMock().bot,
  id: "inbox",
  name: "Inbox Bot",
  mine: true,
  canManage: true,
};

/*
 * A LONG BOARD, as found on a test stack (161 rows): 120 more questions from the Inbox Bot beside its
 * four tasks and its one question, and questions from four more Bots: 166 rows in all.
 */
const MORE_BOTS = [
  { id: "ops", name: "Ops Bot", questions: 20 },
  { id: "research", name: "Research Bot", questions: 9 },
  { id: "travel", name: "Travel Bot", questions: 5 },
  { id: "finance", name: "Finance Bot", questions: 7 },
] as const;
const INBOX_QUESTIONS = 120;
const questionsFrom = (botId: string, count: number) =>
  Array.from({ length: count }, (_, index) => ({
    id: `${botId}-question-${index}`,
    botId,
    threadId: `${botId}-t${index}`,
    channelId: `${botId}-c${index}`,
    question: `Should I pay invoice ${index + 1} from ${botId === "inbox" ? "Fernhill Garden Supply" : "the March batch"}?`,
    why: "The vendor asked for it by the end of the month.",
  }));
const BIG_INBOX = {
  ...INBOX,
  questions: [
    ...INBOX.questions,
    ...questionsFrom("inbox", INBOX_QUESTIONS),
    ...MORE_BOTS.flatMap((bot) => questionsFrom(bot.id, bot.questions)),
  ],
};
const BIG_BOTS = [
  BOT,
  ...MORE_BOTS.map((bot) => ({ ...BOT, id: bot.id, name: bot.name })),
];
/** Every row the long board holds: the small board's five, and the questions added to it. */
const BIG_ROWS =
  5 + INBOX_QUESTIONS + MORE_BOTS.reduce((sum, bot) => sum + bot.questions, 0);

/*
 * WHAT PROACTIVITY FOUND, under a Chief of Staff. Found in the end-to-end test: the Chief of Staff's
 * check-in had its own name as its subject, so its header read "Chief of Staff · watching Chief of
 * Staff". Here it has that subject still (as a Chief of Staff set up before the fix does), the Inbox
 * Bot's check-in watches only its own name, and the Ops Bot's watches a thing of its own.
 */
const CHIEF = { ...BOT, id: "chief", name: "Chief of Staff" };
const OPS = { ...BOT, id: "ops", name: "Ops Bot" };
const MERGED = "Move Friday's review to make room for the launch";
const checkIn = (id: string, botId: string, subject: string) => ({
  id,
  botId,
  conversationId: `c-${botId}`,
  focus: "",
  subject,
  sourceLink: null,
  enabled: true,
  intervalMinutes: 60,
  nextRunAt: NOW,
  lastRunAt: null,
  lastStatus: "idle",
  lastError: null,
  lastRun: null,
  createdAt: NOW,
  updatedAt: NOW,
});
const found = (
  id: string,
  botId: string,
  checkInId: string,
  title: string,
  rest: Record<string, unknown> = {},
) => ({
  id,
  botId,
  checkInId,
  title,
  detail: `${title}. Dana asked this morning.`,
  sourceApp: "Gmail",
  sourceRef: "gmail/list_messages",
  sourceLink: null,
  status: "open",
  pingId: null,
  deliveredAt: null,
  resolvedAt: null,
  createdAt: NOW,
  ...rest,
});
const PROACTIVITY = {
  checkIns: [
    checkIn("check-in-chief", "chief", "Chief of Staff"),
    checkIn("check-in-inbox", "inbox", "Inbox Bot"),
    checkIn("check-in-ops", "ops", "the launch doc"),
  ],
  checkInItems: [
    found("i-chief", "chief", "check-in-chief", MERGED, {
      sourceRef: "openbot_read_bot_findings",
      originBots: [
        { id: "inbox", name: "Inbox Bot" },
        { id: "ops", name: "Ops Bot" },
      ],
    }),
    found("i-inbox", "inbox", "check-in-inbox", "Send Dana the Q3 numbers"),
    found("i-ops", "ops", "check-in-ops", "The launch doc lost its owner"),
  ],
};
const CHIEF_OF_STAFF = {
  chiefOfStaff: {
    botId: "chief",
    name: "Chief of Staff",
    conversationId: "c-chief",
    checkInId: "check-in-chief",
    createdAt: NOW,
    lastRun: null,
    nextSweepAt: NOW,
    covered: 2,
  },
  off: null,
};

/** The API's answer to one request, as the routes of a real server would give it. */
async function answer(
  url: string,
  method: string,
  big = false,
  proactive = false,
): Promise<{ status: number; body: string } | undefined> {
  const path = pathOf(url);
  const json = (value: unknown) => ({
    status: 200,
    body: JSON.stringify(value),
  });
  const bots = big ? BIG_BOTS : proactive ? [BOT, OPS, CHIEF] : [BOT];
  // The Bots on the board, read by id (readBots): a read, though a POST.
  if (method === "POST" && path.endsWith("/bots/read")) return json({ bots });
  if (method !== "GET") return json({});
  if (path === TASKS) return json({ tasks: TASK_LIST, nextCursor: null });
  if (path === CONVERSATIONS_PATH) return json(conversationPage([]));
  if (path === `${ORGANIZATION}/people/me/chief-of-staff`)
    return json(proactive ? CHIEF_OF_STAFF : { chiefOfStaff: null, off: null });
  const served =
    approvalInboxResponse(url, big ? BIG_INBOX : INBOX) ??
    answerScheduleLists(url, { method }, proactive ? PROACTIVITY : {}) ??
    answerBotsList(url, { method }, { visible: bots }) ??
    answerBotAttention(
      url,
      { method },
      {
        bots: [
          attentionOf("inbox", "Inbox Bot", {
            questions: big ? 1 + INBOX_QUESTIONS : 1,
            tasks: { needsInput: 2, ready: 0, failed: 1 },
          }),
          ...(big
            ? MORE_BOTS.map((bot) =>
                attentionOf(bot.id, bot.name, { questions: bot.questions }),
              )
            : []),
        ],
      },
    );
  return served
    ? { status: served.status, body: await served.text() }
    : undefined;
}

async function bundle(): Promise<string> {
  const built = await browserBuild({
    entrypoints: [join(import.meta.dir, "needs-you-board.fixture.tsx")],
    target: "browser",
    define: { "process.env.NODE_ENV": JSON.stringify("production") },
  });
  if (!built.success) throw new AggregateError(built.logs, "bundle failed");
  const script = built.outputs.find((output) => output.kind === "entry-point");
  if (!script) throw new Error("bundle has no entry point");
  return script.text();
}

/** The directory of an installed package, from the app or the repository root. */
function packageDir(name: string): string {
  const dir = [
    join(APP, "node_modules", name),
    join(APP, "..", "node_modules", name),
  ].find(existsSync);
  if (!dir) throw new Error(`no package ${name}`);
  return dir;
}

/** Where `@import "<package>[/<file>]"` lands, by the package's `style` export as Vite reads it. */
function packageStylesheet(id: string): string {
  const parts = id.split("/");
  const name = id.startsWith("@") ? parts.slice(0, 2).join("/") : parts[0];
  const dir = packageDir(name);
  const pkg = JSON.parse(readFileSync(join(dir, "package.json"), "utf8"));
  const subpath = `.${id.slice(name.length)}`;
  const entry = pkg.exports?.[subpath];
  const file =
    typeof entry === "string"
      ? entry
      : (entry?.style ?? entry?.default ?? pkg.main ?? "index.css");
  return join(dir, file);
}

/** The app's stylesheet, built by Tailwind for these classes, as the app's build does. */
async function stylesheet(classes: string[]): Promise<string> {
  const tailwind = dirname(Bun.resolveSync("tailwindcss/package.json", APP));
  const entry = join(APP, "src", "styles.css");
  const compiler = await compile(readFileSync(entry, "utf8"), {
    base: dirname(entry),
    loadStylesheet: async (id, base) => {
      const path =
        id === "tailwindcss"
          ? join(tailwind, "index.css")
          : id.startsWith(".")
            ? join(base, id)
            : packageStylesheet(id);
      return { path, base: dirname(path), content: readFileSync(path, "utf8") };
    },
  });
  return compiler.build(classes);
}

const browsers = new Map<string, Browser>();
let script: string;

beforeAll(async () => {
  if (!asked) return;
  script = await bundle();
  const playwright = await import("playwright-core");
  for (const engine of engines) {
    const type: BrowserType = playwright[engine];
    browsers.set(
      engine,
      // The CI job installs full Chromium without the headless shell.
      await type.launch(engine === "chromium" ? { channel: "chromium" } : {}),
    );
  }
}, 120_000);

afterAll(async () => {
  for (const browser of browsers.values()) await browser.close();
}, BROWSER_TEARDOWN_MS);

const PAGES = [
  { name: "every-bot-board", path: "/every-bot" },
  { name: "bot-page", path: "/bots/inbox" },
] as const;

/** Every class the page draws with, styled by one stylesheet built from them. */
async function style(page: Page) {
  const classes = await page.evaluate(() =>
    [...document.querySelectorAll("[class]")].flatMap((element) => [
      ...element.classList,
    ]),
  );
  await page.addStyleTag({
    content: await stylesheet([...new Set(classes)]),
  });
}

/** Each "Show N more" on the board pressed, until every row of every Bot is drawn. */
async function unfold(page: Page) {
  const more = page.getByRole("button", { name: /^Show \d+ more( Bots?)?$/ });
  while ((await more.count()) > 0) await more.first().click();
}

async function open(
  path: string,
  engine: string,
  theme: Theme,
  width: number,
  { big = false, folded = false, proactive = false } = {},
): Promise<Page> {
  const browser = browsers.get(engine);
  if (!browser) throw new Error(`no ${engine}`);
  const page = await browser.newPage({
    viewport: { width, height: 1100 },
    colorScheme: theme,
    reducedMotion: "reduce",
  });
  page.on("pageerror", (error) => console.error(error));
  const inter = join(packageDir("@fontsource-variable/inter"), "files");
  await page.route(`${ORIGIN}/**`, async (route) => {
    const url = route.request().url();
    const path = new URL(url).pathname;
    if (path === "/board.js")
      return route.fulfill({ contentType: "text/javascript", body: script });
    const font = join(inter, path.split("/").pop() ?? "");
    if (path.startsWith("/files/") && existsSync(font))
      return route.fulfill({ path: font });
    if (path.startsWith("/api/")) {
      const served = await answer(
        url,
        route.request().method(),
        big,
        proactive,
      );
      return served
        ? route.fulfill({
            status: served.status,
            contentType: "application/json",
            body: served.body,
          })
        : route.fulfill({ status: 404, json: { detail: "Not found." } });
    }
    return route.fulfill({
      contentType: "text/html",
      body: `<!doctype html><html lang="en" class="${theme}" style="color-scheme: ${theme}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1.0"></head><body><div id="root"></div><script type="module" src="/board.js"></script></body></html>`,
    });
  });
  await page.goto(`${ORIGIN}${path}`);
  if (proactive) {
    // Every Bot's finds, under its header, once the Bots' names and the Chief of Staff have come.
    await page.getByText(REPORT, { exact: true }).first().waitFor();
    await page.getByText(MERGED, { exact: true }).first().waitFor();
    await unfold(page);
    await page
      .getByText("· looking across your Bots", { exact: true })
      .first()
      .waitFor();
  } else if (folded) {
    // The board as it first opens, once its Bots' names have come: a Bot's first rows.
    await page.getByText(REPORT, { exact: true }).first().waitFor();
    await page
      .locator("[data-needs-you-bot]")
      .getByText("Inbox Bot", { exact: true })
      .first()
      .waitFor();
  } else {
    // A Bot's card opens on its first rows; every row is measured, so each is opened.
    await page.getByText(REPORT, { exact: true }).first().waitFor();
    await unfold(page);
    // Every row is drawn: the tasks, and the question outside any of them.
    for (const words of [DINNER, SEEDS, CATERERS, STOPPED, REPORT])
      await page.getByText(words, { exact: true }).first().waitFor();
  }
  await style(page);
  await page.evaluate(() => document.fonts.ready);
  // Styled, the rows lay out again; a row that folds its actions does so once it is measured.
  await still(page);
  await style(page);
  await still(page);
  return page;
}

type RowLook = {
  title: string;
  /** The title is cut (an ellipsis, or a line hidden). */
  titleCut: boolean;
  /** The words' column, narrower than a phone line can be read in. */
  squeezed: boolean;
  /** A button sits on the title or the status line. */
  onWords: boolean;
  /** A button is outside the row, or the window. */
  outside: boolean;
  /** The row's buttons run onto more than one line. */
  buttonLines: number;
  /** Each of these is a button on the row, or (Mark done, Open) in the row's menu. */
  missing: string[];
  /** Mark done is not a button on the row: it is in the row's last menu. */
  inMenu: boolean;
  /** What the row waits on, its detail line, is cut: a line hidden, or an ellipsis. */
  detailCut: boolean;
};

/** How each row of the board is drawn, as a person would judge it. */
async function rows(page: Page): Promise<RowLook[]> {
  return page.evaluate(() => {
    const shown = (element: Element) => {
      const rect = element.getBoundingClientRect();
      return (
        rect.width > 0 &&
        rect.height > 0 &&
        getComputedStyle(element).visibility !== "hidden"
      );
    };
    const apart = (a: DOMRect, b: DOMRect) =>
      a.right <= b.left + 0.5 ||
      b.right <= a.left + 0.5 ||
      a.bottom <= b.top + 0.5 ||
      b.bottom <= a.top + 0.5;
    const looks: RowLook[] = [];
    for (const row of document.querySelectorAll(
      "[data-needs-you-bot] [data-slot=item]",
    )) {
      if (!shown(row)) continue;
      const title = row.querySelector("[data-slot=item-title]") as HTMLElement;
      const name = title?.textContent?.trim() ?? "";
      const words = title.getBoundingClientRect();
      // The quiet line under the title: the task's status and when.
      const status = [...row.querySelectorAll("div")].find(
        (element) =>
          element.classList.contains("text-xs") &&
          element.classList.contains("flex-wrap"),
      );
      const buttons = [...row.querySelectorAll("button, a")].filter(
        (control) =>
          shown(control) &&
          // The words themselves are a button that opens the row.
          !control.contains(title),
      );
      const card = row.getBoundingClientRect();
      const lines = new Set(
        buttons.map((button) =>
          Math.round(button.getBoundingClientRect().top / 8),
        ),
      );
      const names = buttons.map(
        (button) =>
          button.getAttribute("aria-label") ?? button.textContent?.trim() ?? "",
      );
      const menu = buttons.some(
        (button) => button.getAttribute("aria-haspopup") === "menu",
      );
      // A task that waits on the person can be stopped from its row, as from its card.
      const wanted = name.startsWith("Should I")
        ? ["Answer"]
        : name.startsWith("Compare") || name.startsWith("Draft the EU")
          ? ["Try again", "Mark done", "Open"]
          : ["Stop", "Mark done", "Open"];
      // The line under the title: what the row waits on.
      const detail = title.nextElementSibling;
      looks.push({
        title: name,
        titleCut:
          title.scrollWidth > title.clientWidth + 1 ||
          title.scrollHeight > title.clientHeight + 1,
        squeezed:
          words.width < 200 ||
          (status ? status.getBoundingClientRect().width < 200 : false),
        onWords: buttons.some(
          (button) =>
            !apart(button.getBoundingClientRect(), words) ||
            (status
              ? !apart(
                  button.getBoundingClientRect(),
                  status.getBoundingClientRect(),
                )
              : false),
        ),
        outside: buttons.some((button) => {
          const rect = button.getBoundingClientRect();
          return (
            rect.left < card.left - 0.5 ||
            rect.right > card.right + 0.5 ||
            rect.right > innerWidth + 0.5
          );
        }),
        buttonLines: lines.size,
        missing: wanted.filter(
          (label) =>
            !names.includes(label) &&
            !(
              menu &&
              (label === "Stop" || label === "Mark done" || label === "Open")
            ),
        ),
        inMenu: wanted.includes("Mark done") && !names.includes("Mark done"),
        detailCut: detail
          ? detail.scrollHeight > detail.clientHeight + 1 ||
            detail.scrollWidth > detail.clientWidth + 1
          : false,
      });
    }
    return looks;
  });
}

/** The open menu: whether every item reads on one line, and the menu is inside the window. */
async function menuLook(page: Page) {
  return page.evaluate(async () => {
    // Measured once it has opened: it grows in from its corner.
    await new Promise((resolve) => setTimeout(resolve, 300));
    const menu = document.querySelector("[role=menu]");
    if (!menu) throw new Error("no menu open");
    // How many lines an item's words run to: its height inside its padding, in lines of its text.
    const lines = [...menu.querySelectorAll("[role=menuitem]")].map((item) => {
      const css = getComputedStyle(item);
      const inner =
        item.getBoundingClientRect().height -
        Number.parseFloat(css.paddingTop) -
        Number.parseFloat(css.paddingBottom);
      const line =
        Number.parseFloat(css.lineHeight) ||
        Number.parseFloat(css.fontSize) * 1.43;
      return Math.round(inner / line);
    });
    const box = menu.getBoundingClientRect();
    return {
      oneLine: lines.every((count) => count <= 1),
      inside: box.left >= -0.5 && box.right <= innerWidth + 0.5,
    };
  });
}

describe.skipIf(!asked)("a row of the Needs you board", () => {
  for (const { name, path } of PAGES)
    for (const engine of engines)
      for (const width of WIDTHS)
        test(`is read whole on the ${name} in ${engine} at ${width}px`, async () => {
          for (const theme of shots ? THEMES : (["light"] as const)) {
            const page = await open(path, engine, theme, width);
            try {
              if (shots) {
                mkdirSync(shots, { recursive: true });
                await page.screenshot({
                  path: join(shots, `${name}-${engine}-${theme}-${width}.png`),
                  fullPage: true,
                });
              }
              const looks = await rows(page);
              expect(looks.map((look) => look.title).sort()).toEqual(
                [DINNER, SEEDS, CATERERS, STOPPED, REPORT].sort(),
              );
              for (const look of looks)
                expect(look).toEqual({
                  title: look.title,
                  titleCut: false,
                  squeezed: false,
                  onWords: false,
                  outside: false,
                  buttonLines: 1,
                  missing: [],
                  inMenu: look.inMenu,
                  // A task waiting on the person says what it waits on in full, at every width.
                  detailCut: false,
                });
              // What a row folded into its menu is there: Mark done and Open.
              for (const look of looks.filter((one) => one.inMenu)) {
                await page
                  .locator("[data-needs-you-bot] [data-slot=item]")
                  .filter({ hasText: look.title })
                  .locator("[aria-haspopup=menu]")
                  .last()
                  .click();
                await page
                  .getByRole("menuitem", { name: "Mark done" })
                  .waitFor();
                await page.getByRole("menuitem", { name: "Open" }).waitFor();
                if (look.title !== CATERERS && look.title !== STOPPED)
                  await page.getByRole("menuitem", { name: "Stop" }).waitFor();
                // The menu's own classes, which were not on the page until it opened.
                await style(page);
                // Each item on one line, the menu inside the window.
                expect(await menuLook(page)).toEqual({
                  oneLine: true,
                  inside: true,
                });
                await page.keyboard.press("Escape");
                await page.getByRole("menu").waitFor({ state: "detached" });
              }
            } finally {
              await page.close();
            }
          }
        }, 120_000);
});

/** The window made as tall as the page's scrolling column, so a full-page picture holds all of it. */
async function wholePage(page: Page, width: number) {
  const height = await page.evaluate(() =>
    Math.max(
      document.documentElement.scrollHeight,
      ...[...document.querySelectorAll<HTMLElement>("body *")]
        .filter((element) =>
          ["auto", "scroll"].includes(getComputedStyle(element).overflowY),
        )
        .map((element) => element.scrollHeight),
    ),
  );
  await page.setViewportSize({ width, height: Math.min(height + 48, 16_000) });
  await still(page);
}

/** The board's rows drawn on the page, its Bots' cards in order, and whether it scrolls sideways. */
async function boardLook(page: Page) {
  return page.evaluate(() => {
    const board = [...document.querySelectorAll("section")].find(
      (section) =>
        section.querySelector("[data-slot=page-section-title]")?.textContent ===
        "Needs you",
    );
    if (!board) throw new Error("no Needs you board");
    return {
      rows: board.querySelectorAll("[data-needs-you-bot] [data-slot=item]")
        .length,
      cards: [...board.querySelectorAll("[data-needs-you-bot]")].map((card) =>
        card.getAttribute("data-needs-you-bot"),
      ),
      sideways:
        [...document.querySelectorAll<HTMLElement>("body *")].some(
          (element) =>
            element.scrollWidth > element.clientWidth + 1 &&
            ["auto", "scroll"].includes(getComputedStyle(element).overflowX),
        ) || document.documentElement.scrollWidth > innerWidth + 1,
    };
  });
}

/*
 * A LONG BOARD STAYS SHORT. Found on a test stack: 161 rows drawn at once, the Bots themselves pages
 * below them. With 166 rows waiting, the Bots page opens on three Bots' cards of three rows each, and
 * a Bot's page on its first three; "Show N more" and "Show N more Bots" draw every one of them, read
 * whole, and the page never scrolls sideways. Drawn at a phone's width and a desktop window's.
 */
describe.skipIf(!asked)("a long Needs you board", () => {
  const cases = [
    {
      name: "every-bot-board",
      path: "/every-bot",
      rows: 9,
      cards: ["inbox", "ops", "research"],
      all: BIG_ROWS,
    },
    {
      name: "bot-page",
      path: "/bots/inbox",
      rows: 3,
      cards: ["inbox"],
      all: 5 + INBOX_QUESTIONS,
    },
  ] as const;
  for (const { name, path, rows: first, cards, all } of cases)
    for (const engine of engines)
      for (const width of [400, 1280])
        test(`opens short and reaches every row on the ${name} in ${engine} at ${width}px`, async () => {
          // The whole page as it first opens, light and dark, before anything is measured.
          for (const theme of shots ? THEMES : []) {
            const page = await open(path, engine, theme, width, {
              big: true,
              folded: true,
            });
            try {
              mkdirSync(shots as string, { recursive: true });
              await wholePage(page, width);
              await page.screenshot({
                path: join(
                  shots as string,
                  `long-${name}-${engine}-${theme}-${width}.png`,
                ),
                fullPage: true,
              });
            } finally {
              await page.close();
            }
          }
          const page = await open(path, engine, "light", width, {
            big: true,
            folded: true,
          });
          try {
            expect(await boardLook(page)).toEqual({
              rows: first,
              cards: [...cards],
              sideways: false,
            });
            await unfold(page);
            await style(page);
            await still(page);
            const opened = await boardLook(page);
            expect(opened.rows).toBe(all);
            expect(opened.sideways).toBe(false);
            // Opened, each row still reads whole.
            for (const look of await rows(page)) {
              expect(look.titleCut).toBe(false);
              expect(look.outside).toBe(false);
            }
          } finally {
            await page.close();
          }
        }, 180_000);
});

/*
 * What proactivity found, under each Bot's header: what its check-ins watch, never the Bot's own name
 * again, and the Chief of Staff's says it looks across the person's Bots. Each header's note reads
 * whole beside its Bot's name, at a phone's width and a desktop window's.
 */
describe.skipIf(!asked)("what proactivity found on the Needs you board", () => {
  for (const engine of engines)
    for (const width of [390, 1280])
      test(`names what each Bot watches, never the Bot again, on the every-Bot board in ${engine} at ${width}px`, async () => {
        for (const theme of shots ? THEMES : (["light"] as const)) {
          const page = await open("/every-bot", engine, theme, width, {
            proactive: true,
          });
          try {
            if (shots) {
              mkdirSync(shots, { recursive: true });
              await wholePage(page, width);
              await page.screenshot({
                path: join(
                  shots,
                  `proactivity-every-bot-board-${engine}-${theme}-${width}.png`,
                ),
                fullPage: true,
              });
            }
            const headers = await page.evaluate(() =>
              [...document.querySelectorAll("[data-needs-you-bot]")].map(
                (card) => {
                  const head = card.firstElementChild as HTMLElement;
                  const [name, note] = [
                    ...head.querySelectorAll<HTMLElement>("span"),
                  ].slice(-2);
                  return {
                    bot: card.getAttribute("data-needs-you-bot"),
                    name: name?.textContent ?? "",
                    note: note?.textContent ?? "",
                    noteCut: note
                      ? note.scrollWidth > note.clientWidth + 1
                      : false,
                  };
                },
              ),
            );
            const of = (bot: string) =>
              headers.filter((header) => header.bot === bot);
            expect(of("chief")).toEqual([
              {
                bot: "chief",
                name: "Chief of Staff",
                note: "· looking across your Bots",
                noteCut: false,
              },
            ]);
            expect(of("ops")).toEqual([
              {
                bot: "ops",
                name: "Ops Bot",
                note: "· watching the launch doc",
                noteCut: false,
              },
            ]);
            // The Inbox Bot's check-in watches only its own name: its finds say where they're from.
            expect(of("inbox").map((header) => header.note)).toContain(
              "· from its proactivity",
            );
            for (const header of headers)
              expect(header.note).not.toContain(`watching ${header.name}`);
          } finally {
            await page.close();
          }
        }
      }, 120_000);
});

/*
 * The approval's own menu, with its standing answers: "Allow for this conversation" reads on one
 * line, and the menu stays inside the window. At the trigger's 128px it broke in two at every width.
 */
describe.skipIf(!asked)("a row's menu on the Needs you board", () => {
  for (const { name, path } of PAGES)
    for (const engine of engines)
      for (const width of WIDTHS)
        test(`reads each item on one line on the ${name} in ${engine} at ${width}px`, async () => {
          for (const theme of shots ? THEMES : (["light"] as const)) {
            const page = await open(path, engine, theme, width);
            try {
              await page
                .locator("[data-needs-you-bot] [data-slot=item]")
                .filter({ hasText: SEEDS })
                .locator("[aria-haspopup=menu]")
                .last()
                .click();
              await page
                .getByRole("menuitem", { name: "Allow for this conversation" })
                .waitFor();
              // The menu's own classes, which were not on the page until it opened.
              await style(page);
              const look = await menuLook(page);
              if (shots)
                await page.screenshot({
                  path: join(
                    shots,
                    `${name}-${engine}-${theme}-${width}-menu.png`,
                  ),
                });
              expect(look).toEqual({ oneLine: true, inside: true });
            } finally {
              await page.close();
            }
          }
        }, 120_000);
});
