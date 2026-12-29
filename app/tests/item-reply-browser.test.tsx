import { afterAll, beforeAll, describe, expect } from "bun:test";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Server } from "bun";
import type { Browser, BrowserType, Page } from "playwright-core";
import { compile } from "tailwindcss";
import { getGetBotResponseMock } from "@/lib/api/generated/bots/bots.msw";
import type {
  CheckInItem,
  TaskListEntry,
  TaskListPage,
} from "@/lib/api/generated/model";
import { expectSettled } from "../../tests/support/settled-read";
import { personBody } from "./accounts-api";
import { botGrantsBody } from "./bot-grants-api";
import { browserBuild } from "./browser-bundle";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";
import { still } from "./page-still";
import { test } from "./renderer-crash";

/**
 * SOMETHING A BOT FOUND OPENS ON ITS OWN PAGE, AND THE FIRST REPLY STARTS ITS CONVERSATION
 * (docs/proactivity.md, "Your Tasks list"). From Needs you, the found item opens its page, which reads
 * as its Bot's message with the replies it suggests and a box labelled for that Bot. A reply typed in
 * the box goes to the server as the item's reply, the page opens the item's conversation, and Needs
 * you no longer lists it. In a real browser, Chromium and WebKit, light and dark.
 *
 * Run with OPENBOT_APP_BROWSER=1 (and OPENBOT_APP_ENGINES=chromium,webkit for both engines);
 * OPENBOT_APP_SHOTS=<dir> keeps a screenshot of each step.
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
const ORGANIZATION = "/api/v2/organizations/default";
const INBOX = "inbox-bot";

const BOT = {
  ...getGetBotResponseMock().bot,
  id: INBOX,
  name: "Inbox Bot",
  mine: true,
  canManage: true,
  systemOwned: false,
  visibility: "private" as const,
};

const RAISED = "2026-12-21T08:00:00.000Z";
const ITEM: CheckInItem = {
  id: "acme",
  botId: INBOX,
  checkInId: "inbox-check",
  title: "Acme renews in 9 days and their last email has no reply",
  detail:
    "Dana at Acme asked on Tuesday whether the 2027 renewal can move to annual billing. Nobody has replied, and their contract renews on 30 Dec.",
  sourceApp: "Gmail",
  sourceRef: "gmail/search",
  sourceLink: "https://mail.google.com/mail/u/0/#inbox/acme",
  status: "open",
  pingId: null,
  deliveredAt: null,
  resolvedAt: null,
  createdAt: RAISED,
  feedback: null,
  conversationId: null,
  nextSteps: [
    "Draft a reply saying yes to annual billing",
    "Ask Sam in Slack first",
    "Remind me on Monday",
  ],
  replyBotId: INBOX,
  foundBy: "Watching my inbox",
};

const ENTRY: TaskListEntry = {
  id: "item:acme",
  kind: "item",
  sourceId: "acme",
  state: "needs_you",
  speed: "today",
  rank: 1,
  title: ITEM.title,
  detail: ITEM.detail,
  ask: "action",
  bots: [{ id: INBOX, name: "Inbox Bot", avatarSeed: null, role: "holder" }],
  taskId: null,
  conversationId: null,
  link: ITEM.sourceLink,
  sourceApp: "Gmail",
  waitingOn: null,
  looksDone: null,
  returnedAt: null,
  raisedAt: RAISED,
  updatedAt: RAISED,
  doneAt: null,
};

/** Whether the item still needs the person, and what the app sent. */
let open = true;
let sent: string[] = [];

function list(): TaskListPage {
  const entries = open ? [ENTRY] : [];
  return {
    entries,
    counts: { needsYou: entries.length, beingHandled: 0, done: 0, now: 0 },
    nextCursor: null,
  };
}

const json = (body: unknown, status = 200) =>
  Response.json(body, {
    status,
    headers: { "cache-control": "private, no-store" },
  });

/** What the server answers at the API's addresses, and what a reply does. */
async function answer(request: Request): Promise<Response | undefined> {
  const path = new URL(request.url).pathname;
  if (request.method !== "GET") {
    const body = await request.clone().text();
    sent.push(`${path} ${body}`);
    if (path === `${ORGANIZATION}/check-in-items/acme/work-on`) {
      open = false;
      return json({
        checkInItem: {
          ...ITEM,
          status: "started",
          conversationId: "acme-conversation",
        },
        task: null,
        conversation: {
          id: "acme-conversation",
          message: "the ask",
          started: true,
        },
      });
    }
  }
  if (path === `${ORGANIZATION}/people/me/task-list`) return json(list());
  if (path === `${ORGANIZATION}/check-in-items/acme`)
    return json({
      checkInItem: open
        ? ITEM
        : { ...ITEM, status: "started", conversationId: "acme-conversation" },
    });
  if (path === `${ORGANIZATION}/approvals`)
    return json({ approvals: [], nextCursor: null });
  if (path === "/api/copilotkit/info")
    return json({
      version: "fixture",
      agents: { [INBOX]: { description: "Fixture", capabilities: {} } },
      mode: "sse",
      telemetryDisabled: true,
    });
  if (path === `${ORGANIZATION}/bots/${INBOX}`) return json({ bot: BOT });
  if (path === `${ORGANIZATION}/bots`)
    return json({ bots: [BOT], nextCursor: null });
  if (path === `${ORGANIZATION}/bots/${INBOX}/grants`)
    return json(botGrantsBody());
  if (path === `${ORGANIZATION}/people/me/capabilities`)
    return json({ capabilities: {}, enforced: false });
  if (path === `${ORGANIZATION}/people/me`)
    return json({
      person: personBody({
        id: "mark",
        name: "Mark Ellis",
        email: "mark.ellis@northwind.example",
        role: "member",
      }),
      openbotVersion: "v1.3.1",
    });
  if (path === `${ORGANIZATION}/deployment`)
    return json({
      generativeUi: true,
      selfHostBanner: false,
      localEvaluation: false,
      edition: "team",
      authProviders: [],
      ssoConfigured: false,
      ssoRequired: false,
      itemConversations: true,
    });
  return undefined;
}

/** The fixture bundled for the browser. `@/lib/marks` is Vite's `import.meta.glob`, so no marks. */
async function bundle(): Promise<string> {
  const built = await browserBuild({
    entrypoints: [join(import.meta.dir, "item-reply.fixture.tsx")],
    target: "browser",
    define: { "process.env.NODE_ENV": JSON.stringify("production") },
    plugins: [
      {
        name: "no-marks",
        setup(build) {
          build.onResolve({ filter: /^@\/lib\/marks$/ }, () => ({
            path: "marks",
            namespace: "no-marks",
          }));
          build.onLoad({ filter: /.*/, namespace: "no-marks" }, () => ({
            contents: "export const markFor = () => null;",
            loader: "js",
          }));
        },
      },
    ],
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
let server: Server<undefined> | undefined;
let origin = "";

beforeAll(async () => {
  if (!asked) return;
  const script = await bundle();
  const inter = join(packageDir("@fontsource-variable/inter"), "files");
  server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    idleTimeout: 0,
    async fetch(request) {
      const path = new URL(request.url).pathname;
      if (path === "/item-reply.js")
        return new Response(script, {
          headers: { "content-type": "text/javascript" },
        });
      const font = join(inter, path.split("/").pop() ?? "");
      if (path.startsWith("/files/") && existsSync(font))
        return new Response(Bun.file(font));
      if (path.startsWith("/api/"))
        return (await answer(request)) ?? json({ detail: "Not found." }, 404);
      const theme = new URL(request.url).searchParams.get("theme") ?? "light";
      return new Response(
        `<!doctype html><html lang="en" class="${theme}" style="color-scheme: ${theme}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1.0"></head><body><div id="root"></div><script type="module" src="/item-reply.js"></script></body></html>`,
        { headers: { "content-type": "text/html" } },
      );
    },
  });
  origin = `http://127.0.0.1:${server.port}`;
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
  await server?.stop(true);
}, BROWSER_TEARDOWN_MS);

/** Styled for everything now on the page. */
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

/**
 * Lays the page out as the app does, then takes a picture when asked for one.
 * Always styled, pictures or not: an unstyled sheet sits under its own modal
 * backdrop, which takes every click, where a person's styled sheet sits above it.
 */
async function shoot(page: Page, name: string) {
  await style(page);
  await still(page);
  if (!shots) return;
  mkdirSync(shots, { recursive: true });
  await page.screenshot({
    path: join(shots, `item-reply-${name}.png`),
  });
}

/** The Needs you sheet. */
const sheet = (page: Page) => page.getByRole("dialog", { name: /Needs you/ });

describe.skipIf(!asked)(
  "A found item opens on its own page, and a reply starts its conversation",
  () => {
    for (const engine of engines)
      for (const theme of ["light", "dark"] as const) {
        const shot = (step: string) => `${step}-${engine}-${theme}`;

        test(`from Needs you to the item's page, a typed reply, and its conversation, in ${engine}, ${theme}`, async () => {
          open = true;
          sent = [];
          const browser = browsers.get(engine);
          if (!browser) throw new Error(`no ${engine}`);
          const page = await browser.newPage({
            viewport: { width: 1280, height: 800 },
            colorScheme: theme,
            reducedMotion: "reduce",
          });
          page.on("pageerror", (error) => console.error(error));
          try {
            await page.goto(`${origin}/?theme=${theme}`);
            await page.locator("[data-page=home]").waitFor({ timeout: 20_000 });
            await page.getByRole("button", { name: /^Needs you/ }).click();
            const row = sheet(page).getByRole("link", { name: ITEM.title });
            await expectSettled(() => row.getAttribute("href")).toBe(
              "/items/acme",
            );
            await shoot(page, shot("1-needs-you"));
            await row.click();

            await page.getByRole("heading", { name: ITEM.title }).waitFor();
            await page.getByText(/Dana at Acme asked on Tuesday/).waitFor();
            await page
              .getByRole("button", { name: "Ask Sam in Slack first" })
              .waitFor();
            const box = page.getByRole("textbox", {
              name: "Reply to Inbox Bot",
            });
            await box.waitFor();
            await shoot(page, shot("2-item-page"));
            // Opening it wrote nothing.
            expect(sent).toEqual([]);

            await box.click();
            await page.keyboard.type("Say yes, and attach the new quote");
            await page.keyboard.press("Enter");
            await page.waitForURL(`${origin}/channel/acme-conversation`);
            expect(sent).toEqual([
              `${ORGANIZATION}/check-in-items/acme/work-on ${JSON.stringify({
                startInConversation: true,
                reply: "Say yes, and attach the new quote",
              })}`,
            ]);
            await shoot(page, shot("3-conversation"));

            await page.getByRole("button", { name: /^Needs you/ }).click();
            await sheet(page).getByText("Nothing needs you").waitFor();
          } finally {
            await page.close();
          }
        }, 90_000);
      }
  },
);
