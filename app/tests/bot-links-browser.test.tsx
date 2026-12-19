import { afterAll, beforeAll, describe, expect } from "bun:test";
import { existsSync, mkdirSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { Browser, BrowserType, Page } from "playwright-core";
import { getGetBotResponseMock } from "@/lib/api/generated/bots/bots.msw";
import { personBody, PREFERENCES_PATH } from "./accounts-api";
import { bundle, packageDir, stylesheet } from "./artifacts-screens.harness";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";
import { botGrantsBody } from "./bot-grants-api";
import {
  CONVERSATIONS_PATH,
  ORGANIZATION_PATH,
  ROUTE_PATH,
} from "./conversations-api";
import { still } from "./page-still";
import { setDefaultTimeout, test } from "./renderer-crash";

// Each test opens a page and sends from it: about 2 s in CI, so 5x that, and never under 30 s.
setDefaultTimeout(30_000);

/**
 * A LINK THAT NAMES A BOT OPENS THAT BOT, WITH ITS WORDS TYPED IN AND NOTHING SENT.
 *
 * Reported by Sam, 18 Dec 2026, a P1 for an email campaign: Onboarding Email 1's button opens Home
 * with "Chief of Staff, plan my week with me…" in the box (`/?ask=`). Until 1.2.25 the server's route
 * matched the name the words speak to before it asked its model, and the message reached the
 * person's Chief of Staff. 1.2.25 took the call away to start chats faster, the name match went with
 * it, and every new person who pressed the button met their General Assistant. Emails already sent
 * carry that link, so it has to work as it is. And a link that can't know each person's own Chief of
 * Staff's id names it the same way for everyone (`/?bot=chief-of-staff`), or opens it at its own
 * address with the words (`/chief-of-staff?ask=`), as Home's `?ask=` puts them in Home's box.
 *
 * Teams' bot deep links put `message=` in the bot's box unsent, Claude's `?q=` prefills the box for
 * review, and Slack's `app_redirect?app=` names an app by an id that is the same for everyone.
 *
 * Each link is opened as a new person whose Bots are their General Assistant and their Chief of
 * Staff, in a real browser through the app's own routes (bot-links.fixture.tsx), against a server
 * that answers at the API's addresses and shapes and records what was made and run.
 *
 *   OPENBOT_APP_BROWSER=1 OPENBOT_APP_ENGINES=chromium,webkit bun test app/tests/bot-links-browser.test.tsx
 *
 * OPENBOT_APP_SHOTS=<dir> saves each screen as the link opens it.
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
/** Onboarding Email 1's words, as the emails already sent carry them. */
const EMAIL_ONE =
  "Chief of Staff, plan my week with me. Look at my calendar and tell me what needs me.";
const WORDS = "plan my week with me";
const CHIEF_CONVERSATION = "chief-conversation";

const GENERAL = {
  ...getGetBotResponseMock().bot,
  id: "general",
  name: "General Assistant",
  title: "Everyday help",
  mine: true,
  canManage: true,
  systemOwned: false,
  hidden: false,
  visibility: "private" as const,
  runsOnOpenBotModel: false,
  packageBotId: "general-assistant" as string | null,
  lastTalkedToAt: undefined,
  lastConversationAt: undefined,
};
const CHIEF = {
  ...GENERAL,
  id: "chief",
  name: "Chief of Staff",
  title: "Chief of Staff",
  packageBotId: null,
};

/** What the server was asked to make, by the Bots each conversation is with, and which runs started. */
let made: string[][] = [];
let runs: string[] = [];

function reset() {
  made = [];
  runs = [];
}

function sse(events: Record<string, unknown>[]) {
  const encoder = new TextEncoder();
  return new Response(
    new ReadableStream<Uint8Array>({
      start(controller) {
        for (const event of events)
          controller.enqueue(
            encoder.encode(`data: ${JSON.stringify(event)}\n\n`),
          );
        controller.close();
      },
    }),
    { headers: { "content-type": "text/event-stream" } },
  );
}

function conversationBody(id: string, botIds: string[]) {
  return {
    id,
    name: botIds[0] === CHIEF.id ? CHIEF.name : GENERAL.name,
    botIds,
    threadId: `thread-${id}`,
    active: true,
    lastMessageAt: null,
  };
}

const chiefOfStaffState = {
  chiefOfStaff: {
    botId: CHIEF.id,
    name: CHIEF.name,
    conversationId: CHIEF_CONVERSATION,
    checkInId: "chief-check-in",
    createdAt: "2026-12-18T09:00:00.000Z",
    lastRun: null,
    nextSweepAt: null,
    covered: 1,
    hasLooked: true,
  },
  off: null,
};

async function answer(request: Request, path: string): Promise<Response> {
  const json = (body: unknown, status = 200) => Response.json(body, { status });
  if (path === "/api/copilotkit/info")
    return json({
      version: "fixture",
      agents: Object.fromEntries(
        [GENERAL, CHIEF].map((bot) => [
          bot.id,
          { description: bot.name, capabilities: {} },
        ]),
      ),
      mode: "sse",
      telemetryDisabled: true,
    });
  if (/\/agent\/[^/]+\/run$/.test(path)) {
    const body = (await request.json()) as { threadId: string; runId: string };
    runs.push(body.threadId);
    return sse([
      { type: "RUN_STARTED", threadId: body.threadId, runId: body.runId },
      { type: "RUN_FINISHED", threadId: body.threadId, runId: body.runId },
    ]);
  }
  if (/\/agent\/[^/]+\/connect$/.test(path)) {
    const body = (await request.json()) as { threadId: string };
    return sse([
      { type: "RUN_STARTED", threadId: body.threadId, runId: "replay" },
      { type: "MESSAGES_SNAPSHOT", messages: [] },
      { type: "RUN_FINISHED", threadId: body.threadId, runId: "replay" },
    ]);
  }
  if (path === ROUTE_PATH && request.method === "POST") {
    // Only ever a choice already made, for the trail: the Bot is named, nothing is picked.
    const body = (await request.json()) as { botId?: string };
    const bot = body.botId === CHIEF.id ? CHIEF : GENERAL;
    return json({
      botId: bot.id,
      name: bot.name,
      reason: "named by the person asking",
      fallback: false,
      viaMention: true,
    });
  }
  if (path === CONVERSATIONS_PATH && request.method === "POST") {
    const body = (await request.json()) as { botIds: string[] };
    made.push(body.botIds);
    return json(
      { conversation: conversationBody(`made-${made.length}`, body.botIds) },
      201,
    );
  }
  const one = path.match(/\/conversations\/([^/]+)$/);
  if (one?.[1] === CHIEF_CONVERSATION)
    return json({
      conversation: conversationBody(CHIEF_CONVERSATION, [CHIEF.id]),
    });
  const madeOne = one?.[1]?.match(/^made-(\d+)$/);
  if (madeOne)
    return json({
      conversation: conversationBody(
        `made-${madeOne[1]}`,
        made[Number(madeOne[1]) - 1] ?? [GENERAL.id],
      ),
    });
  if (path === CONVERSATIONS_PATH)
    return json({ conversations: [], nextCursor: null });
  if (/\/conversations\/[^/]+\/(activity|signal-busy)$/.test(path))
    return new Response(null, { status: 204 });
  if (/\/conversations\/[^/]+\/voice-sessions$/.test(path))
    return json({ sessions: [], nextCursor: null });
  if (/\/threads\/[^/]+\/messages$/.test(path)) return json({ messages: [] });
  if (path === `${ORGANIZATION_PATH}/people/me/chief-of-staff`)
    return json(chiefOfStaffState);
  if (path === `${ORGANIZATION_PATH}/bots`)
    return json({ bots: [GENERAL, CHIEF], nextCursor: null });
  for (const bot of [GENERAL, CHIEF])
    if (path === `${ORGANIZATION_PATH}/bots/${bot.id}`) return json({ bot });
  if (/\/bots\/[^/]+\/grants$/.test(path)) return json(botGrantsBody());
  if (/\/bots\/[^/]+\/components$/.test(path))
    return json({ components: [], nextCursor: null });
  if (path === PREFERENCES_PATH) return json({});
  if (path === `${ORGANIZATION_PATH}/people/me/capabilities`)
    return json({ capabilities: {}, enforced: false });
  if (path === `${ORGANIZATION_PATH}/people/me`)
    return json({
      person: personBody({
        id: "nia",
        name: "Nia Okafor",
        email: "nia.okafor@northwind.example",
        role: "member",
      }),
      openbotVersion: "v1.2.25",
    });
  if (path === `${ORGANIZATION_PATH}/deployment`)
    return json({
      generativeUi: true,
      selfHostBanner: false,
      localEvaluation: false,
      edition: "team",
      authProviders: [],
      ssoConfigured: false,
      ssoRequired: false,
    });
  return Response.json(
    { status: 404, detail: "Not found." },
    { status: 404, headers: { "content-type": "application/problem+json" } },
  );
}

function sources(dir: string): string[] {
  return readdirSync(join(APP, "src", dir), { withFileTypes: true }).flatMap(
    (entry) =>
      entry.isDirectory()
        ? sources(join(dir, entry.name))
        : entry.name.endsWith(".tsx")
          ? [join(dir, entry.name)]
          : [],
  );
}

let port = 0;
let server: ReturnType<typeof Bun.serve> | undefined;
const browsers = new Map<string, Browser>();
let script: string;
let css: string;

async function reply(request: Request): Promise<Response> {
  const path = new URL(request.url).pathname;
  if (path === "/screens.js")
    return new Response(script, {
      headers: { "content-type": "text/javascript" },
    });
  if (path.startsWith("/files/")) {
    const font = join(
      packageDir("@fontsource-variable/inter"),
      "files",
      path.split("/").pop() ?? "",
    );
    if (existsSync(font)) return new Response(Bun.file(font));
  }
  if (path.startsWith("/api/")) return answer(request, path);
  return new Response(
    `<!doctype html><html lang="en" class="light" style="color-scheme: light"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1.0"><style>${css}</style></head><body><div id="root"></div><script type="module" src="/screens.js"></script></body></html>`,
    { headers: { "content-type": "text/html" } },
  );
}

beforeAll(async () => {
  if (!asked) return;
  server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    idleTimeout: 60,
    fetch: reply,
  });
  port = server.port ?? 0;
  const classes = [
    ...sources("components"),
    "routes/_authed/_app/index.tsx",
    "routes/_authed/_app/start.$startId.tsx",
    "routes/_authed/_app/channel/$channelId.tsx",
  ].flatMap((file) =>
    readFileSync(join(APP, "src", file), "utf8").split(/[\s"'`{}]+/),
  );
  [script, css] = await Promise.all([
    bundle("bot-links.fixture.tsx"),
    stylesheet([...new Set(classes)]),
  ]);
  const playwright = await import("playwright-core");
  for (const engine of engines) {
    const type: BrowserType = playwright[engine];
    browsers.set(
      engine,
      await type.launch(engine === "chromium" ? { channel: "chromium" } : {}),
    );
  }
}, 180_000);

afterAll(async () => {
  for (const browser of browsers.values()) await browser.close();
  server?.stop(true);
}, BROWSER_TEARDOWN_MS);

async function open(engine: string, path: string): Promise<Page> {
  const browser = browsers.get(engine);
  if (!browser) throw new Error(`no ${engine}`);
  const page = await browser.newPage({
    viewport: { width: 1280, height: 860 },
    colorScheme: "light",
  });
  page.on("pageerror", (error) => console.error(error));
  await page.goto(`http://127.0.0.1:${port}${path}`);
  await page.getByRole("textbox", { name: "Message" }).waitFor();
  return page;
}

async function shoot(page: Page, name: string) {
  if (!shots) return;
  mkdirSync(shots, { recursive: true });
  await page.screenshot({ path: join(shots, `${name}.png`) });
}

/** The words in the box, without a locked Bot's chip. */
async function boxSays(page: Page): Promise<string> {
  return (
    (await page.getByRole("textbox", { name: "Message" }).textContent()) ?? ""
  );
}

/**
 * Send what the box holds, as a person does: the caret at its end, then Enter. Done once the new
 * conversation is open and its first run has reached the server, so no run of this test's arrives
 * during the next one.
 */
async function send(page: Page) {
  const ran = page.waitForResponse((response) =>
    /\/agent\/[^/]+\/run$/.test(new URL(response.url()).pathname),
  );
  const box = page.getByRole("textbox", { name: "Message" });
  await box.click();
  await page.keyboard.press("End");
  await page.keyboard.press("Enter");
  await page.waitForURL(/\/channel\/made-1$/);
  await ran;
}

describe.skipIf(!asked)("A link that names a Bot", () => {
  for (const engine of engines) {
    test(`Email 1's link as sent (/?ask= naming the Chief of Staff): its words wait in the box, and go to the Chief of Staff when sent, in ${engine}`, async () => {
      reset();
      const page = await open(engine, `/?ask=${encodeURIComponent(EMAIL_ONE)}`);
      try {
        await still(page);
        expect(await boxSays(page)).toBe(EMAIL_ONE);
        // The line above the box names the Bot the message will go to: waited for, so a line that
        // names another Bot fails the test when it runs out of time.
        await page
          .locator(`[data-answers="${CHIEF.id}"]`)
          .waitFor({ timeout: 5_000 });
        expect(made).toEqual([]);
        expect(runs).toEqual([]);
        await shoot(page, `email-one-${engine}`);
        await send(page);
        expect(made).toEqual([[CHIEF.id]]);
      } finally {
        await page.close();
      }
    });

    test(`/?bot=chief-of-staff&ask=: the box is the person's own Chief of Staff's, with the words in it, unsent, in ${engine}`, async () => {
      reset();
      const page = await open(
        engine,
        `/?bot=chief-of-staff&ask=${encodeURIComponent(WORDS)}`,
      );
      try {
        await still(page);
        expect(await boxSays(page)).toContain(WORDS);
        expect(made).toEqual([]);
        expect(runs).toEqual([]);
        await shoot(page, `bot-chief-of-staff-${engine}`);
        await send(page);
        expect(made).toEqual([[CHIEF.id]]);
      } finally {
        await page.close();
      }
    });

    test(`/chief-of-staff?ask=: the Chief of Staff's own conversation opens with the words in its box, unsent, in ${engine}`, async () => {
      reset();
      const page = await open(
        engine,
        `/chief-of-staff?ask=${encodeURIComponent(WORDS)}`,
      );
      try {
        await page.waitForURL(
          (url) =>
            url.pathname === `/channel/${CHIEF_CONVERSATION}` &&
            !url.searchParams.has("ask"),
        );
        await still(page);
        expect(await boxSays(page)).toBe(WORDS);
        expect(made).toEqual([]);
        expect(runs).toEqual([]);
        await shoot(page, `chief-of-staff-ask-${engine}`);
      } finally {
        await page.close();
      }
    });
  }
});
