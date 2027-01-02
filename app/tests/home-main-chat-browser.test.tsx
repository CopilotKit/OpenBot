import { afterAll, beforeAll, describe, expect } from "bun:test";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Browser, Locator, Page } from "playwright-core";
import { getGetBotResponseMock } from "@/lib/api/generated/bots/bots.msw";
import type { ModelCatalogue } from "@/lib/models/queries";
import { expectSettled } from "../../tests/support/settled-read";
import { atTestEnd } from "../../tests/support/wait-until";
import { approvalInboxResponse, SkipApprovalsServer } from "./approvals-api";
import { launchBrowserEngines } from "./browser-engines";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";
import {
  BOT_ID,
  box,
  CONVERSATION,
  type ConversationServer,
  shoot,
  startConversationServer,
  styleConversation,
} from "./conversation-browser-scene";
import { catalogueBody, catalogueView } from "./models-api";
import { setDefaultTimeout, test } from "./renderer-crash";

setDefaultTimeout(120_000);

/**
 * HOME SENDS INTO THE BOT'S MAIN CHAT, AND NEW SUBTHREAD MAKES A SUBTHREAD OF IT, IN A REAL BROWSER.
 *
 * The new design's Home (HANDOFF "Home"): the lockup and one box, whose pill says which Bot it goes
 * to and picks another (Send to, Search Bots). Sending opens that Bot's main chat. The Bot's list
 * there has New Subthread, which opens a subthread of the main chat, headed Back to the Bot. Drawn by
 * the real Home, frame and conversation, with the app's stylesheet, against a server that keeps main
 * chats.
 *
 *   OPENBOT_APP_BROWSER=1 bun test app/tests/home-main-chat-browser.test.tsx
 *
 * OPENBOT_APP_SHOTS=<dir> saves each screen, light and dark, at a laptop's width and a phone's.
 */
const asked = process.env.OPENBOT_APP_BROWSER === "1";
const shots = process.env.OPENBOT_APP_SHOTS;
const engines = (process.env.OPENBOT_APP_ENGINES ?? "chromium")
  .split(",")
  .map((name) => name.trim())
  .filter(Boolean);

const ORGANIZATION = "/api/v2/organizations/default";
const LEAD = {
  ...getGetBotResponseMock().bot,
  id: BOT_ID,
  name: "General Assistant",
  avatarSeed: "general",
  finish: null,
  roleDescription: "Plans, drafts and looks things up",
  mine: true,
  canManage: true,
  systemOwned: false,
  hidden: false,
  pinned: false,
  packageBotId: BOT_ID as string | null,
  runsOnOpenBotModel: true,
  defaultModel: null,
  visibility: "private" as const,
};
const SALES = {
  ...LEAD,
  id: "sales",
  name: "Sales",
  avatarSeed: "sales",
  roleDescription: "Drafts renewal notes",
  packageBotId: null,
};

let roster = [LEAD, SALES];

const json = (body: unknown, status = 200) =>
  Response.json(body, {
    status,
    headers: { "cache-control": "private, no-store" },
  });

type Wire = Record<string, unknown> & { id: string };
const conversations = new Map<string, Wire>();
const sent: { path: string; body: Record<string, unknown> }[] = [];

/** The main chat of each Bot (the lead's is the scene's conversation), made on first open. */
function mainOf(botId: string): Wire {
  const id = botId === BOT_ID ? CONVERSATION : `main-${botId}`;
  return {
    id,
    name: "Chat",
    botIds: [botId],
    threadId: botId === BOT_ID ? "launch-thread" : `thread-${id}`,
    active: true,
    lastMessageAt: null,
    main: true,
    originConversationId: null,
    work: [],
  };
}

/**
 * A subthread the lead Bot started from its main chat for work it was asked for, as the server lists it to the
 * person: driven by the Bot, under the main chat, opening on the Bot's own first message.
 */
const BOT_SUBTHREAD: Wire = {
  id: "sub-by-bot",
  name: "Reconcile the March accounts",
  botIds: [BOT_ID],
  threadId: "thread-sub-by-bot",
  active: true,
  lastMessageAt: "2026-12-31T16:05:00.000Z",
  main: false,
  originConversationId: CONVERSATION,
  driver: "bot",
  run: 1,
  work: [],
  // Its subject, as the server titles it.
  summary: "Reconcile the March accounts",
  opening: null,
  lastMessage: "I'm matching the March statements against the ledger.",
  lastMessageBotId: BOT_ID,
  createdAt: "2026-12-31T16:00:00.000Z",
  pinned: false,
  pinRank: null,
  archivedAt: null,
  lastReadAt: "2026-12-31T16:05:00.000Z",
  canRename: true,
  task: true,
};
/** What the Bot said in it, as its thread has it stored. */
const BOT_SUBTHREAD_SAID = [
  {
    id: "by-bot-1",
    role: "assistant",
    content:
      "I'm matching the March statements against the ledger. Two card payments don't match yet; I'll list them here when I'm done.",
  },
];

/** The models on offer, so Home's box has its model picker, as the app has it. */
const CATALOGUE: ModelCatalogue = {
  provider: "openai",
  source: "openai",
  exposure: "all",
  default: "gpt-6.1-terra",
  choosable: true,
  models: [
    {
      id: "gpt-6.1-terra",
      label: "GPT-6.1 Terra",
      vendor: "openai",
      efforts: ["low", "medium", "high"],
      defaultEffort: "medium",
    },
    {
      id: "gpt-6.1-mini",
      label: "GPT-6.1 Mini",
      vendor: "openai",
      efforts: ["low", "medium"],
      defaultEffort: "low",
    },
  ],
};
/** Skip approvals offered, so Home's box has its approvals choice. */
const skip = new SkipApprovalsServer(() => BOT_ID);
/**
 * Whether the runtime says this OpenBot has no CopilotKit license (`licenseStatus: "none"`), so
 * CopilotKit's provider draws its "Powered by CopilotKit" badge at the foot of the window.
 */
let unlicensed = false;

/** A subthread of `origin`'s chat, as the server makes one. */
function subthreadOf(id: string, origin: string, botIds: unknown): Wire {
  return {
    id,
    name: "New subthread",
    botIds,
    threadId: `thread-${id}`,
    active: true,
    lastMessageAt: null,
    main: false,
    originConversationId: origin,
    driver: "person",
    work: [],
    summary: null,
    opening: null,
    lastMessage: null,
    lastMessageBotId: null,
    createdAt: new Date().toISOString(),
    pinned: false,
    pinRank: null,
    archivedAt: null,
    lastReadAt: null,
    canRename: true,
    task: false,
  };
}

async function mainChatServer(request: Request): Promise<Response | undefined> {
  const url = new URL(request.url);
  const path = url.pathname;
  const method = request.method;
  if (unlicensed && path === "/api/copilotkit/info")
    return json({
      version: "fixture",
      agents: { [BOT_ID]: { description: "Fixture", capabilities: {} } },
      mode: "intelligence",
      intelligence: { wsUrl: `${server.origin.replace("http", "ws")}/client` },
      telemetryDisabled: true,
      licenseStatus: "none",
    });
  if (method === "GET" && catalogueView(url) === "offered")
    return json(catalogueBody(CATALOGUE));
  const approvals =
    skip.answer(method, request.url, null) ??
    (method === "GET"
      ? approvalInboxResponse(request.url, { team: skip.team() })
      : undefined);
  if (approvals) return approvals;
  if (path === `${ORGANIZATION}/deployment`)
    return json({
      generativeUi: true,
      selfHostBanner: false,
      localEvaluation: false,
      edition: "team",
      authProviders: [],
      ssoConfigured: false,
      ssoRequired: false,
      redesign: true,
      mainConversations: true,
      attachmentsSentWithMessage: true,
    });
  if (path === `${ORGANIZATION}/bots`) {
    const start = Number(url.searchParams.get("cursor") ?? 0);
    const end = start + Number(url.searchParams.get("limit") ?? 100);
    return json({
      bots: roster.slice(start, end),
      nextCursor: end < roster.length ? String(end) : null,
    });
  }
  if (method === "GET" && path.startsWith(`${ORGANIZATION}/bots/`)) {
    const bot = roster.find((one) => path === `${ORGANIZATION}/bots/${one.id}`);
    if (bot) return json({ bot });
  }
  const main = path.match(/\/bots\/([^/]+)\/main-conversation$/);
  if (main && method === "POST") {
    const chat = mainOf(main[1] ?? "");
    const created = !conversations.has(chat.id);
    conversations.set(chat.id, chat);
    return json({ conversation: chat, created });
  }
  const sub = path.match(/\/conversations\/([^/]+)\/subthreads$/);
  if (sub && method === "POST") {
    const origin = conversations.get(sub[1] ?? "");
    const id = `sub-${conversations.size}`;
    const chat = subthreadOf(id, sub[1] ?? "", origin?.botIds ?? [BOT_ID]);
    conversations.set(id, chat);
    sent.push({ path, body: {} });
    return json({ conversation: chat }, 201);
  }
  const message = path.match(/\/conversations\/([^/]+)\/messages$/);
  if (message && method === "POST") {
    const body = (await request.json()) as Record<string, unknown>;
    sent.push({ path, body });
    return json({ id: body.id, queued: true }, 202);
  }
  if (path === `${ORGANIZATION}/conversations` && method === "GET")
    return json({
      /*
       * A Bot's list (its subthreads) and a main chat's subthreads: the subthreads made here. As the
       * server lists them, a subthread is under the Bot it was started with alone, its first Bot,
       * whoever was added to it later.
       */
      conversations: [...conversations.values()].filter(
        (chat) =>
          chat.originConversationId &&
          (url.searchParams.get("subthreadsOf") ??
            url.searchParams.get("botId")) &&
          (chat.originConversationId === url.searchParams.get("subthreadsOf") ||
            (chat.botIds as string[])[0] === url.searchParams.get("botId")),
      ),
      nextCursor: null,
    });
  const one = path.match(/\/conversations\/([^/]+)$/);
  if (one && method === "GET") {
    const chat =
      conversations.get(one[1] ?? "") ??
      (one[1] === CONVERSATION ? mainOf(BOT_ID) : undefined);
    return chat
      ? json({ conversation: { ...chat, members: [] } })
      : json({ detail: "No such conversation." }, 404);
  }
  // The Bot's subthread's history, as the runtime's store keeps it.
  if (path === `/api/copilotkit/threads/${BOT_SUBTHREAD.threadId}/messages`)
    return json({ messages: BOT_SUBTHREAD_SAID });
  if (path === `${ORGANIZATION}/people/me/requests`)
    return json({
      requests: [],
      counts: { open: 0, later: 0 },
      nextCursor: null,
    });
  return undefined;
}

let server: ConversationServer;
const browsers: [string, Browser][] = [];

beforeAll(async () => {
  if (!asked) return;
  server = await startConversationServer({
    answer: "On it.",
    fixture: "home-main-chat.fixture.tsx",
    also: mainChatServer,
  });
  await launchBrowserEngines(
    await import("playwright-core"),
    process.env.OPENBOT_APP_ENGINES,
    browsers,
  );
}, 180_000);

afterAll(async () => {
  for (const [, browser] of browsers) await browser.close();
  await server?.stop();
}, BROWSER_TEARDOWN_MS);

const LAPTOP = { width: 1280, height: 800 };
const PHONE = { width: 390, height: 844 };

/** How many runs the runtime took whose last words from the person are `text`. */
const ran = (text: string) =>
  server
    .scene()
    .posted.filter((run) =>
      JSON.stringify(
        (run.messages as { role: string }[] | undefined)
          ?.filter((message) => message.role === "user")
          .at(-1) ?? null,
      ).includes(text),
    ).length;

/**
 * Press a Bot in New Subthread's chooser. A press that can't land (seen once on a loaded machine: the
 * button "outside of the viewport" for the whole wait) fails with what tells layout from load: the
 * viewport, the chooser's and the button's boxes, and the screen, saved as `<name>.png`.
 */
async function pickInChooser(
  page: Page,
  chooser: Locator,
  bot: string,
  name: string,
) {
  const button = chooser.getByRole("button", { name: bot });
  try {
    await button.click({ timeout: 30_000 });
  } catch (error) {
    const measured = {
      viewport: page.viewportSize(),
      chooser: await chooser.boundingBox().catch(() => null),
      button: await button.boundingBox().catch(() => null),
      scrolled: await page.evaluate(() => ({ x: scrollX, y: scrollY })),
    };
    await page
      .screenshot({
        path: join(shots ?? tmpdir(), `${name}.png`),
      })
      .catch(() => {});
    throw new Error(
      `${bot} in the chooser couldn't be pressed: ${JSON.stringify(measured)}; screen at ${join(shots ?? tmpdir(), `${name}.png`)}`,
      { cause: error },
    );
  }
}

/**
 * Each scene starts from a runtime that has run nothing: a run one scene sent is stored in the one
 * thread the runtime plays, and a main chat opened after it was not empty, so it never greeted.
 */
function freshScene() {
  roster = [LEAD, SALES];
  conversations.clear();
  sent.length = 0;
  server.reset();
}

async function open(
  engine: string,
  window: { width: number; height: number },
  theme: "light" | "dark",
  path: string,
  /** The page's clock, pinned here, for a scene whose messages carry their day. */
  at?: Date,
): Promise<Page> {
  const browser = browsers.find(([name]) => name === engine)?.[1];
  if (!browser) throw new Error(`no ${engine}`);
  const phone = window.width < 600;
  const page = await browser.newPage({
    viewport: window,
    colorScheme: theme,
    reducedMotion: "reduce",
    ...(phone ? { hasTouch: true, isMobile: engine === "chromium" } : {}),
  });
  atTestEnd(() => page.close());
  page.on("pageerror", (error) => console.error(error));
  if (at) await page.clock.setFixedTime(at);
  const joiner = path.includes("?") ? "&" : "?";
  await page.goto(`${server.origin}${path}${joiner}theme=${theme}`);
  return page;
}

/**
 * Until the box's button `slot` is open, and the popup it names (when it names one) is drawn and
 * done moving: the moment a picture of the open picker shows it whole. Only the popup's own
 * animations count; Home's backdrop may move for as long as it is shown.
 */
async function openAndStill(page: Page, slot: string): Promise<void> {
  await page.waitForFunction((name) => {
    const trigger = document.querySelector(
      `[data-slot="${name}"][aria-expanded="true"]`,
    );
    if (!trigger) return false;
    const controls = trigger.getAttribute("aria-controls");
    // The popup it names, or else the one popup open on the page.
    const popup = controls
      ? document.getElementById(controls)
      : document.querySelector(
          '[role="menu"], [role="dialog"], [role="listbox"]',
        );
    if (!popup || popup.getBoundingClientRect().height === 0) return false;
    return popup
      .getAnimations({ subtree: true })
      .every((animation) => animation.playState !== "running");
  }, slot);
}

describe.skipIf(!asked)("Home and a Bot's main chat, in the new design", () => {
  for (const engine of engines)
    test(`Home controls stay reachable on a phone and tablet with doubled text in ${engine}`, async () => {
      freshScene();
      const page = await open(engine, PHONE, "dark", "/");
      await box(page).waitFor();
      await page.addStyleTag({ content: "html {font-size: 200%;}" });
      await box(page).fill("Draft a reply");
      const send = page.getByRole("button", { name: "Send message" });
      const recipient = page.getByRole("combobox", { name: /^Send to/ });
      for (const width of [390, 320]) {
        await page.setViewportSize({ width, height: PHONE.height });
        await styleConversation(page);
        await shoot(page, shots, `home-double-text-${width}-${engine}`);
        expect(
          await page.evaluate(() => document.documentElement.scrollWidth),
        ).toBeLessThanOrEqual(width);
        const head = page.locator(
          ".shell-rails-toggle, .shell-home-billing, .shell-workspace, [data-head-search]",
        );
        const rects = await head.evaluateAll((rows) =>
          rows
            .filter((r) => r.getClientRects().length)
            .map((r) => r.getBoundingClientRect())
            .sort((a, b) => a.left - b.left)
            .map((r) => ({
              left: r.left,
              right: r.right,
              center: r.top + r.height / 2,
            })),
        );
        expect(rects.length).toBeGreaterThanOrEqual(3);
        // Keep the corner controls on the same 48px bar, with separate tap targets.
        for (const [index, rect] of rects.entries()) {
          expect(rect.center).toBe(24);
          expect(rect.left).toBeGreaterThanOrEqual(
            rects[index - 1]?.right ?? 0,
          );
        }
        // Playwright scrolls a target into view for a click. Check it is already inside the window.
        for (const control of [send, recipient]) {
          const rect = await control.boundingBox();
          if (!rect) throw new Error("Missing Home control");
          expect(rect.x).toBeGreaterThanOrEqual(0);
          expect(rect.x + rect.width).toBeLessThanOrEqual(width);
          await control.click({ trial: true });
        }
      }
      await page.setViewportSize({ width: 844, height: PHONE.height });
      const topic = page.getByRole("button", { name: "New Subthread" });
      await topic.waitFor();
      await styleConversation(page);
      await shoot(page, shots, `topic-double-text-${engine}`);
      expect(
        await topic.evaluate(
          (el) =>
            el.scrollHeight <= el.clientHeight + 1 &&
            parseFloat(getComputedStyle(el).lineHeight) >=
              parseFloat(getComputedStyle(el).fontSize),
        ),
      ).toBe(true);
      await page.close();
    });

  for (const engine of engines)
    test(`Send to stays in order until reopened, with the keyboard or touch in ${engine}`, async () => {
      freshScene();
      const page = await open(engine, { width: 320, height: 568 }, "dark", "/");
      await page.emulateMedia({ reducedMotion: "no-preference" });
      const pill = page.locator("[data-slot=home-recipient]");
      const search = page.getByRole("combobox", { name: "Search Bots" });
      const rows = page.getByRole("option");
      await pill.waitFor();
      await styleConversation(page);
      await box(page).click();
      await page.keyboard.type("Keep this.");
      await pill.press("Enter");
      await search.waitFor();
      await styleConversation(page);
      const stayed = await search.evaluateHandle((input) => {
        const menu = input.closest("[data-slot=combobox-content]");
        if (!menu) throw new Error("Missing picker");
        // Check the actual order from selection until the closing menu disappears.
        const order = () =>
          Array.from(
            menu.querySelectorAll("[role=option]"),
            (row) => row.textContent,
          ).join("|");
        const before = order();
        let stable = true;
        const observer = new MutationObserver(() => {
          if (menu.isConnected && order() !== before) stable = false;
        });
        observer.observe(menu, {
          childList: true,
          subtree: true,
          characterData: true,
        });
        return () => {
          observer.disconnect();
          return stable;
        };
      });
      await page.getByRole("option", { name: "Sales" }).tap();
      const held = await stayed.evaluate((read) => read());
      // Reopen without waiting out the close. The new recipient now leads and is selected.
      await pill.press("Enter");
      await styleConversation(page);
      expect(
        await search.evaluate((field) => field === document.activeElement),
      ).toBe(true);
      await expectSettled(() =>
        rows.first().getAttribute("aria-selected"),
      ).toBe("true");
      await expectSettled(() => rows.first().innerText()).toBe("Sales");
      expect(held).toBe(true);
      // The next key moves from the selected first row to the second, exactly once.
      await search.press("ArrowDown");
      await expectSettled(() =>
        search.getAttribute("aria-activedescendant"),
      ).toBe(await rows.nth(1).getAttribute("id"));
      await search.press("Escape");
      await search.waitFor({ state: "hidden" });
      await page.emulateMedia({ reducedMotion: "reduce" });
      await pill.tap();
      await search.waitFor();
      await page.setViewportSize({ width: 320, height: 340 });
      await search.fill("gen");
      await styleConversation(page);
      const clear = page.getByRole("button", { name: "Clear search" });
      const menu = page.locator(".home-recipient-menu");
      expect(
        await menu.evaluate((el) => getComputedStyle(el).animationName),
      ).toBe("none");
      for (const control of [clear, rows.first()]) {
        const target = await control.boundingBox();
        expect(target?.height ?? 0).toBeGreaterThanOrEqual(44);
        expect(target?.width ?? 0).toBeGreaterThanOrEqual(44);
      }
      await clear.tap();
      expect(
        await search.evaluate((field) => field === document.activeElement),
      ).toBe(true);
      await page.getByRole("option", { name: "General Assistant" }).tap();
      await expectSettled(() =>
        box(page).evaluate((editor) => editor === document.activeElement),
      ).toBe(true);
      await expectSettled(() => box(page).innerText()).toBe("Keep this.");
      await page.close();
    });

  for (const engine of engines)
    test(`Send to reaches all 1,000 Bots without mounting them all in ${engine}`, async () => {
      freshScene();
      roster = [
        LEAD,
        ...Array.from({ length: 999 }, (_, index) => ({
          ...SALES,
          id: `team-${index + 1}`,
          name: `Team ${String(index + 1).padStart(3, "0")}`,
        })),
      ];
      const page = await open(engine, LAPTOP, "light", "/");
      const pill = page.locator("[data-slot=home-recipient]");
      const search = page.getByRole("combobox", { name: "Search Bots" });
      const options = page.getByRole("option");
      await pill.waitFor();
      await styleConversation(page);
      await pill.press("Enter");
      await search.waitFor();
      await styleConversation(page);
      await options.first().waitFor();
      await shoot(page, shots, `home-picker-${engine}`);

      // The active option must both exist and be visible in the scroller, even after
      // a jump beyond the rows drawn at open. Focus stays in the search box.
      const active = () =>
        search.evaluate((input) => {
          const id = input.getAttribute("aria-activedescendant");
          const row = id ? document.getElementById(id) : null;
          const list = row?.closest("[role=listbox]");
          if (!row || !list || input !== document.activeElement) return null;
          const item = row.getBoundingClientRect();
          const view = list.getBoundingClientRect();
          if (item.top < view.top - 1 || item.bottom > view.bottom + 1)
            return null;
          return row.textContent;
        });
      const monitor = await search.evaluateHandle((input) => {
        const stale: string[] = [];
        const check = () => {
          const id = input.getAttribute("aria-activedescendant");
          if (input.isConnected && id && !document.getElementById(id))
            stale.push(id);
        };
        const observer = new MutationObserver(check);
        observer.observe(input.closest(".home-recipient-menu") ?? input, {
          subtree: true,
          childList: true,
          attributeFilter: ["aria-activedescendant", "id"],
        });
        return () => {
          observer.disconnect();
          return stale;
        };
      });
      // at once: check how many rows are mounted now, before the first key can change them.
      expect(await options.count()).toBeLessThan(60);
      await expectSettled(() =>
        options.first().getAttribute("aria-setsize"),
      ).toBe("1000");
      await search.press("ArrowDown");
      await expectSettled(active).toBe("Team 001");
      // Scroll independently of keyboard focus. The next arrow still moves one row.
      await page.getByRole("listbox").evaluate((list) => {
        list.scrollTop = list.scrollHeight / 2;
      });
      await page.getByRole("option", { name: "Team 500" }).waitFor();
      await search.press("ArrowDown");
      await expectSettled(active).toBe("Team 002");
      await search.press("End");
      await expectSettled(active).toBe("Team 999");
      await expectSettled(() =>
        options.last().getAttribute("aria-posinset"),
      ).toBe("1000");
      await search.press("ArrowUp");
      await expectSettled(active).toBe("Team 998");
      await search.press("Home");
      await expectSettled(active).toBe(LEAD.name);
      await search.press("End");
      await expectSettled(active).toBe("Team 999");
      await search.fill("Team 67");
      await expectSettled(() => options.count()).toBe(10);
      await expectSettled(() =>
        options.first().getAttribute("aria-setsize"),
      ).toBe("10");
      await search.press("ArrowDown");
      await expectSettled(active).toBe("Team 670");
      await search.fill("no match");
      await expectSettled(() => options.count()).toBe(0);
      await expectSettled(() =>
        search.getAttribute("aria-activedescendant"),
      ).toBeNull();
      await search.press("Escape");
      await search.press("End");
      await expectSettled(active).toBe("Team 999");
      await shoot(page, shots, `home-picker-end-${engine}`);
      expect(await monitor.evaluate((read) => read())).toEqual([]);
      await search.press("Enter");
      await expectSettled(() => pill.innerText()).toBe("Team 999");
      await pill.press("Enter");
      await expectSettled(() => options.first().innerText()).toBe("Team 999");
      await expectSettled(() =>
        options.first().getAttribute("aria-selected"),
      ).toBe("true");
      await page.close();
    });

  for (const engine of engines)
    test(`the message box travels from Home, grows on wrap and keeps typing in ${engine}`, async () => {
      for (const [size, reduce] of [
        [PHONE, false],
        [LAPTOP, false],
        [LAPTOP, true],
      ] as const) {
        freshScene();
        const page = await open(engine, size, "dark", "/");
        if (!reduce)
          await page.emulateMedia({ reducedMotion: "no-preference" });
        await box(page).waitFor();
        await styleConversation(page);
        // Sample the live editor each frame. A page fade alone doesn't count as the box
        // moving, and typing a second line shouldn't replay the controls' entrance.
        const watch = () =>
          page.evaluateHandle(() => {
            const moves = new Set<number>();
            const before = document
              .querySelector("form[data-glass]")
              ?.getBoundingClientRect().top;
            let origin: number | undefined;
            let next = 0;
            const sample = () => {
              const form = document.querySelector("form[data-glass]");
              for (const animation of form?.getAnimations({ subtree: true }) ??
                []) {
                const effect = animation.effect as KeyframeEffect;
                const first = effect.getKeyframes()[0];
                if (
                  form &&
                  effect.target === form &&
                  first?.transform &&
                  origin === undefined
                ) {
                  const top =
                    form
                      .closest("[data-slot=message-box-stack]")
                      ?.getBoundingClientRect().top ?? 0;
                  origin = top + new DOMMatrix(String(first.transform)).m42;
                }
                if (
                  effect.target === form ||
                  effect.target?.matches("[data-slot=composer-bar]")
                ) {
                  if (
                    effect
                      .getKeyframes()
                      .some((frame) => frame.transform || frame.opacity != null)
                  ) {
                    moves.add(Number(effect.getTiming().duration));
                  }
                }
              }
            };
            // The box starts its animations during layout, after that frame's callbacks.
            // Linux WebKit can finish the 165 ms fade before its next frame. Observe
            // each live form after the box has registered its own resize observer so
            // the first sample sees the actual start, including on a route change.
            let current: Element | null = null;
            let resize: ResizeObserver | undefined;
            const observeForm = () => {
              const form = document.querySelector("form[data-glass]");
              if (!form || form === current) return;
              current = form;
              resize?.disconnect();
              resize = new ResizeObserver(sample);
              resize.observe(form);
            };
            const mounted = new MutationObserver(observeForm);
            mounted.observe(document.body, { childList: true, subtree: true });
            observeForm();
            // Keep sampling between resizes too. A fade on each key would change no size.
            const frame = () => {
              sample();
              next = requestAnimationFrame(frame);
            };
            frame();
            return () => {
              mounted.disconnect();
              resize?.disconnect();
              cancelAnimationFrame(next);
              return { times: [...moves].sort(), before, origin };
            };
          });
        await box(page).click();
        await page.keyboard.type("First note");
        const travel = await watch();
        await page.locator('[data-slot="composer-send"]').click();
        await page
          .locator('[data-place="conversation"] [contenteditable=true]')
          .waitFor();
        await styleConversation(page);
        const trip = await travel.evaluate((read) => read());
        expect(trip.times).toEqual(reduce ? [] : [165, 300]);
        // The phone tabs leave during navigation. Start at the position seen before Send.
        if (!reduce) expect(trip.origin).toBeCloseTo(trip.before ?? 0, 0);
        await box(page).click();
        await page.keyboard.type("One line");
        const wrap = await watch();
        await page.keyboard.press("Shift+Enter");
        await page.locator("[data-slot=composer][data-full]").waitFor();
        await styleConversation(page);
        expect(await wrap.evaluate((read) => read().times)).toEqual(
          reduce || size === PHONE ? [] : [180],
        );
        const typing = await watch();
        await page.keyboard.type("Another line");
        expect(await typing.evaluate((read) => read().times)).toHaveLength(0);
        expect(
          await box(page).evaluate(
            (editor) => document.activeElement === editor,
          ),
        ).toBe(true);
        await expectSettled(() => box(page).innerText()).toContain(
          "One line\nAnother line",
        );
        await page.close();
      }
    });

  for (const engine of engines)
    for (const [size, window] of [
      ["laptop", LAPTOP],
      ["phone", PHONE],
    ] as const)
      test(`Home's pill picks the Bot and sends into its main chat, on a ${size} in ${engine}`, async () => {
        for (const theme of ["light", "dark"] as const) {
          conversations.clear();
          sent.length = 0;
          const page = await open(engine, window, theme, "/");
          const pill = page.getByRole("combobox", {
            name: "Send to General Assistant, choose a Bot",
          });
          await pill.waitFor({ timeout: 30_000 });
          await styleConversation(page);
          // The pill sits in the box, under the words, at its start.
          const frame = await page
            .locator('[data-slot="composer"]')
            .first()
            .boundingBox();
          const placed = await pill.boundingBox();
          expect(frame && placed).toBeTruthy();
          if (frame && placed) {
            expect(placed.y).toBeGreaterThan(frame.y);
            expect(placed.y + placed.height).toBeLessThanOrEqual(
              frame.y + frame.height + 0.5,
            );
            expect(placed.x - frame.x).toBeLessThan(24);
          }
          await shoot(page, shots, `home-${size}-${theme}-${engine}`);

          await box(page).click();
          await page.keyboard.type("Draft the note.");
          for (let i = 0; i < 5; i++) await page.keyboard.press("ArrowLeft");
          await pill.click();
          const search = page.getByRole("combobox", { name: "Search Bots" });
          // A text field gets :focus-visible even when the popup gave it focus after a click.
          // Its quiet pointer edge leaves room for the full ring when the keyboard takes over.
          const focus = () =>
            search.evaluate((field) => {
              const group = field.closest("[data-slot=input-group]");
              if (!group) throw new Error("Search has no field");
              return {
                active: document.activeElement === field,
                shadow: getComputedStyle(group).boxShadow,
                ring:
                  getComputedStyle(group).outlineStyle === "solid" &&
                  getComputedStyle(group).outlineWidth === "2px",
                room:
                  group.getBoundingClientRect().left -
                  (group.parentElement?.getBoundingClientRect().left ?? 0),
                font: Number.parseFloat(getComputedStyle(field).fontSize),
              };
            });
          await expectSettled(async () => (await focus()).active).toBe(true);
          const pointer = await focus();
          expect(pointer).toMatchObject({ ring: false, shadow: "none" });
          expect(pointer.room).toBeGreaterThanOrEqual(8);
          expect(pointer.font).toBeGreaterThanOrEqual(16);
          await search.press("ArrowDown");
          expect(await focus()).toMatchObject({
            active: true,
            ring: true,
            shadow: "none",
          });
          await search.fill("sal");
          await page.getByRole("option", { name: "Sales" }).waitFor();
          await shoot(page, shots, `home-send-to-${size}-${theme}-${engine}`);
          await page.getByRole("option", { name: "Sales" }).click();
          await page
            .getByRole("combobox", { name: "Send to Sales, choose a Bot" })
            .waitFor();

          await expectSettled(() =>
            box(page).evaluate((editor) => document.activeElement === editor),
          ).toBe(true);
          await page.keyboard.type("renewal ");
          await expectSettled(() => box(page).innerText()).toBe(
            "Draft the renewal note.",
          );
          // Send, as a phone's Return adds a line.
          await page.getByRole("button", { name: "Send message" }).click();
          await page.waitForURL(/\/channel\/main-sales/);
          // Sent as the conversation's own run, with its tools, never through the server's send.
          await expectSettled(() => ran("Draft the renewal note.")).toBe(1);
          expect(sent).toEqual([]);
          await page.close();
        }
      });

  for (const engine of engines)
    for (const [size, window] of [
      ["laptop", LAPTOP],
      ["phone", PHONE],
    ] as const)
      test(`Home draws the design's field of dots around its box, and New Subthread from Home keeps Home chosen, on a ${size} in ${engine}`, async () => {
        for (const theme of ["light", "dark"] as const) {
          conversations.clear();
          sent.length = 0;
          const page = await open(engine, window, theme, "/");
          await page
            .getByRole("combobox", {
              name: "Send to General Assistant, choose a Bot",
            })
            .waitFor({ timeout: 30_000 });
          await styleConversation(page);
          // The field: two rings of dots, placed around the box once it is measured.
          const field = page.locator('[data-slot="home-dots"][data-placed]');
          await field.waitFor({ state: "attached" });
          await expectSettled(() => field.isVisible()).toBe(true);
          await expectSettled(
            async () => (await field.locator("circle").count()) > 40,
          ).toBe(true);
          await shoot(page, shots, `home-field-${size}-${theme}-${engine}`);
          if (size === "phone") {
            await page.close();
            continue;
          }

          // New Subthread on Home asks which Bot, then opens its draft with Home still chosen.
          await page.locator("#newTopic").click();
          const chooser = page.getByRole("dialog", { name: "New Subthread" });
          await chooser.getByRole("button", { name: "Sales" }).waitFor();
          await shoot(page, shots, `home-new-subthread-${theme}-${engine}`);
          await pickInChooser(
            page,
            chooser,
            "Sales",
            `home-new-subthread-unclickable-${theme}-${engine}`,
          );
          await page.waitForURL(/\/new-subthread\?agent=sales/);
          await page
            .getByRole("combobox", { name: "Send to Sales, choose a Bot" })
            .waitFor();
          const home = page.getByRole("link", { name: "Home" });
          await expectSettled(() => home.getAttribute("aria-current")).toBe(
            "page",
          );
          await page
            .locator('#topicList [data-draft] [aria-current="page"]')
            .waitFor();
          await expectSettled(() =>
            page.locator("#botConversation").count(),
          ).toBe(0);
          expect(sent).toEqual([]);
          await shoot(page, shots, `home-draft-laptop-${theme}-${engine}`);

          // Its first send makes it a subthread of Sales's chat, still in Home's list.
          await box(page).click();
          await page.keyboard.type("Draft the renewal note.");
          await page.getByRole("button", { name: "Send message" }).click();
          await page.waitForURL(/\/channel\/sub-/);
          await page.getByRole("link", { name: "Back to Sales" }).waitFor();
          await expectSettled(() => home.getAttribute("aria-current")).toBe(
            "page",
          );
          await expectSettled(() =>
            page.locator("#botConversation").count(),
          ).toBe(0);
          await page.close();
        }
      });

  for (const engine of engines)
    test(`a narrow Home moves the model and approvals into the message options, as the design's narrow box does, in ${engine}`, async () => {
      for (const theme of ["light", "dark"] as const) {
        // A laptop: beside the pill, in the row, and + attaches a file.
        const wide = await open(engine, LAPTOP, theme, "/");
        await wide.locator('[data-slot="composer-model"]').waitFor();
        await expectSettled(() =>
          wide.locator('[data-slot="composer-approvals"]').isVisible(),
        ).toBe(true);
        await expectSettled(() =>
          wide.getByRole("button", { name: "Attach a file" }).count(),
        ).toBe(1);
        await wide.close();

        // A phone: the pill, +, the microphone and Send; the model and approvals are in +.
        const page = await open(engine, PHONE, theme, "/");
        await page
          .getByRole("combobox", {
            name: "Send to General Assistant, choose a Bot",
          })
          .waitFor({ timeout: 30_000 });
        await styleConversation(page);
        await page
          .locator('[data-slot="home-pickers"][data-narrow]')
          .waitFor({ state: "attached" });
        await expectSettled(() =>
          page.locator('[data-slot="composer-model"]').isVisible(),
        ).toBe(false);
        await expectSettled(() =>
          page.locator('[data-slot="composer-approvals"]').isVisible(),
        ).toBe(false);
        await shoot(page, shots, `home-narrow-phone-${theme}-${engine}`);

        // On a phone the options open as a sheet from the bottom.
        const options = page.getByRole("dialog", { name: "Message options" });
        await page.getByRole("button", { name: "Message options" }).click();
        await options.getByRole("button", { name: "Model" }).waitFor();
        await options.getByRole("button", { name: "Approvals" }).waitFor();
        await shoot(
          page,
          shots,
          `home-narrow-options-phone-${theme}-${engine}`,
        );

        // Model opens the model picker, where the box's own button would have.
        await options.getByRole("button", { name: "Model" }).click();
        await options.waitFor({ state: "detached" });
        const modelOpen = page.locator(
          '[data-slot="composer-model"][aria-expanded="true"]',
        );
        await modelOpen.waitFor({ state: "attached" });
        await openAndStill(page, "composer-model");
        await shoot(page, shots, `home-narrow-model-phone-${theme}-${engine}`);
        await page.keyboard.press("Escape");
        await modelOpen.waitFor({ state: "detached" });

        // Approvals opens the approvals choice.
        await page.getByRole("button", { name: "Message options" }).click();
        await options.getByRole("button", { name: "Approvals" }).click();
        await options.waitFor({ state: "detached" });
        await page
          .locator('[data-slot="composer-approvals"][aria-expanded="true"]')
          .waitFor({ state: "attached" });
        await openAndStill(page, "composer-approvals");
        await shoot(
          page,
          shots,
          `home-narrow-approvals-phone-${theme}-${engine}`,
        );
        await page.close();
      }
    });

  for (const engine of engines)
    for (const [size, window] of [
      ["laptop", LAPTOP],
      ["phone", PHONE],
    ] as const)
      test(`the empty main chat greets, and New Subthread opens a draft made into a subthread on its first send, on a ${size} in ${engine}`, async () => {
        for (const theme of ["light", "dark"] as const) {
          freshScene();
          conversations.set(CONVERSATION, mainOf(BOT_ID));
          const page = await open(
            engine,
            window,
            theme,
            `/channel/${CONVERSATION}`,
          );
          await page
            .getByText("Hi Sam Rivera, what would you like to work on?")
            .waitFor({ timeout: 30_000 });
          await shoot(
            page,
            shots,
            `main-chat-first-${size}-${theme}-${engine}`,
          );
          if (size === "laptop") {
            // The Bot's list beside the chat has New Subthread: a draft, which makes nothing.
            await page.getByRole("button", { name: "New Subthread" }).click();
            await page.waitForURL(/\/new-subthread\?agent=/);
            await page
              .getByRole("button", { name: "Back to General Assistant" })
              .waitFor();
            await page.getByRole("button", { name: "Use a skill" }).waitFor();
            await page.getByRole("button", { name: "Explore Bots" }).waitFor();
            // Listed as the design lists it while open, selected, from the page alone.
            const draftRow = page.locator(
              '#topicList [data-draft] [aria-current="page"]',
            );
            await draftRow.waitFor();
            expect(sent).toEqual([]);
            await shoot(
              page,
              shots,
              `subthread-draft-${size}-${theme}-${engine}`,
            );
            // Left untouched: back in the main chat, nothing was made and no row is left.
            await page
              .getByRole("button", { name: "Back to General Assistant" })
              .click();
            await page.waitForURL(new RegExp(`/channel/${CONVERSATION}`));
            await expectSettled(() => draftRow.count()).toBe(0);
            expect(sent).toEqual([]);

            await page.getByRole("button", { name: "New Subthread" }).click();
            await page.waitForURL(/\/new-subthread\?agent=/);
            await box(page).click();
            await page.keyboard.type("Outline the launch.");
            await page.getByRole("button", { name: "Send message" }).click();
            await page.waitForURL(/\/channel\/sub-/);
            await page
              .getByRole("link", { name: "Back to General Assistant" })
              .waitFor();
            // The subthread is made, and its first message goes as its own run, once.
            await expectSettled(() => ran("Outline the launch.")).toBe(1);
            expect(sent.map((one) => one.path)).toEqual([
              `${ORGANIZATION}/conversations/${CONVERSATION}/subthreads`,
            ]);
            // Listed in the Bot's Subthreads once it opens: the list reads on no timer of its own, so
            // the row comes from the subthread just made, not from a later read.
            await page
              .locator("#topicList")
              .getByText("New subthread")
              .waitFor();
            await shoot(
              page,
              shots,
              `subthread-new-${size}-${theme}-${engine}`,
            );
          } else {
            // A phone's draft: Back (an arrow), New Subthread, the first view; no Bot pill in the box.
            await page.goto(
              `${server.origin}/new-subthread?agent=${BOT_ID}&theme=${theme}`,
            );
            // A fresh load of the draft's address stays on it, once OpenBot's answers are in.
            await page.getByRole("button", { name: "Explore Bots" }).waitFor();
            await styleConversation(page);
            await expectSettled(() =>
              page
                .getByRole("combobox", { name: /^Send to .*, choose a Bot$/ })
                .isVisible(),
            ).toBe(false);
            expect(sent).toEqual([]);
            // Home's narrow box: the model and approvals leave the row for +, never cut to a letter.
            await page
              .locator('[data-slot="home-pickers"][data-narrow]')
              .waitFor({ state: "attached" });
            await expectSettled(() =>
              page.locator('[data-slot="composer-model"]').isVisible(),
            ).toBe(false);
            await shoot(
              page,
              shots,
              `subthread-draft-${size}-${theme}-${engine}`,
            );
            const options = page.getByRole("dialog", {
              name: "Message options",
            });
            await page.getByRole("button", { name: "Message options" }).click();
            await options.getByRole("button", { name: "Model" }).click();
            await options.waitFor({ state: "detached" });
            await page
              .locator('[data-slot="composer-model"][aria-expanded="true"]')
              .waitFor({ state: "attached" });
            await page.keyboard.press("Escape");
          }
          await page.close();
        }
      });

  /*
   * SEEN IN REAL USE: a subthread a Bot started opened with the Bot's big
   * introduction above its first message. The design heads it with its subject, Back to its Bot, and
   * its messages (the handoff's takeover scene), never the main chat's introduction.
   */
  for (const engine of engines)
    for (const [size, window] of [
      ["laptop", LAPTOP],
      ["phone", PHONE],
    ] as const)
      test(`a subthread a Bot started opens on its subject and its messages, with no introduction of the Bot, on a ${size} in ${engine}`, async () => {
        for (const theme of ["light", "dark"] as const) {
          freshScene();
          conversations.set(CONVERSATION, mainOf(BOT_ID));
          conversations.set(BOT_SUBTHREAD.id, BOT_SUBTHREAD);
          const page = await open(
            engine,
            window,
            theme,
            `/channel/${BOT_SUBTHREAD.id}`,
            new Date("2026-12-31T17:00:00.000Z"),
          );
          // Its messages, in the transcript named for the subthread, under Back to its Bot.
          const transcript = page.getByLabel(
            `Subthread, ${BOT_SUBTHREAD.name}`,
          );
          await transcript
            .getByText(
              "I'm matching the March statements against the ledger.",
              {
                exact: false,
              },
            )
            .waitFor({ timeout: 30_000 });
          await page
            .getByRole("link", { name: "Back to General Assistant" })
            .waitFor();
          await styleConversation(page);
          // Nothing in it introduces the Bot: no heading named for it, and not what it does.
          await expectSettled(() =>
            transcript
              .getByRole("heading", { name: "General Assistant" })
              .count(),
          ).toBe(0);
          await expectSettled(() =>
            transcript.getByText(LEAD.roleDescription).count(),
          ).toBe(0);
          await shoot(
            page,
            shots,
            `subthread-by-bot-${size}-${theme}-${engine}`,
          );
          await page.close();
        }
      });

  /*
   * SEEN IN REAL USE: a person added a second Bot to a subthread they had started from
   * a Bot's main chat, and it then opened under the Bot they added ("Chat with" it, Back to it). A
   * subthread stays under the conversation and the Bot it was started from, whoever is added: the
   * server lists that Bot first (botIds), and the heading, Back and the list beside it read it there.
   * Started from Sales's chat, with General Assistant added, whose id and name both sort first.
   */
  for (const engine of engines)
    test(`a subthread with a Bot added stays under the Bot it was started from, in ${engine}`, async () => {
      for (const theme of ["light", "dark"] as const) {
        freshScene();
        const salesMain = mainOf(SALES.id);
        conversations.set(salesMain.id, salesMain);
        const together = {
          ...subthreadOf("sub-with-added-bot", salesMain.id, [
            SALES.id,
            BOT_ID,
          ]),
          summary: "Plan the offsite",
        };
        conversations.set(together.id, together);
        // Opened at its address; with two Bots it opens as the group it became.
        const page = await open(
          engine,
          LAPTOP,
          theme,
          `/channel/${together.id}`,
        );
        // Its heading: Back to the Bot it was started from, then its title.
        const back = page.getByLabel("Back to Sales", { exact: true });
        await back.waitFor({ timeout: 30_000 });
        await styleConversation(page);
        await page.getByRole("heading", { name: "Plan the offsite" }).waitFor();
        await expectSettled(() =>
          page.getByLabel("Back to General Assistant", { exact: true }).count(),
        ).toBe(0);
        // The list beside it is Sales's, with the subthread in it: never the added Bot's.
        await page.getByRole("link", { name: "Chat with Sales" }).waitFor();
        await page
          .locator("#topicList")
          .getByText("Plan the offsite")
          .waitFor();
        await expectSettled(() =>
          page
            .getByRole("link", { name: "Chat with General Assistant" })
            .count(),
        ).toBe(0);
        await shoot(
          page,
          shots,
          `subthread-bot-added-laptop-${theme}-${engine}`,
        );
        // Back goes to the chat it was started from.
        await back.click();
        await page.waitForURL(new RegExp(`/channel/${salesMain.id}`));
        await page.close();
      }
    });

  /*
   * A CONTROL'S NAME HOLDS AT EVERY WIDTH. On a narrow list the design hides the words "Chat with"
   * and draws the Bot's name alone; the words a control hides that way drop out of its name, so a
   * screen reader and voice control heard "Sales" for "Chat with Sales" on every laptop. Each
   * control of the Bot rail and the subthread list keeps its whole name at a laptop's width, where
   * a subthread's list hides the words beside its Bot's settings, and at a wide window's.
   */
  for (const engine of engines)
    test(`the Bot rail and the subthread list keep their controls' names at a laptop's width and a wide window's, in ${engine}`, async () => {
      for (const width of [1280, 1600]) {
        freshScene();
        const salesMain = mainOf(SALES.id);
        conversations.set(salesMain.id, salesMain);
        const sub = {
          ...subthreadOf("sub-of-sales", salesMain.id, [SALES.id]),
          summary: "Renewal notes",
        };
        conversations.set(sub.id, sub);
        const page = await open(
          engine,
          { width, height: 800 },
          "light",
          `/channel/${sub.id}`,
        );
        await page
          .getByLabel("Back to Sales", { exact: true })
          .waitFor({ timeout: 30_000 });
        const chatWith = page.getByRole("link", {
          name: "Chat with Sales",
          exact: true,
        });
        await chatWith.waitFor();
        // On a laptop the words are hidden (the Bot's name alone is drawn): the case under test.
        if (width === 1280)
          await expectSettled(() =>
            page
              .locator("#botConversation .chatWith")
              .evaluate((words) => getComputedStyle(words).display),
          ).toBe("none");
        const list = page.getByRole("navigation", { name: "Subthreads" });
        for (const [role, name] of [
          ["button", "Sales settings"],
          ["button", "New Subthread"],
        ] as const)
          await list.getByRole(role, { name, exact: true }).waitFor();
        // The rail: its places (Inbox says its count after its name) and each Bot by its own name.
        await page.getByRole("link", { name: /^Inbox\b/ }).waitFor();
        for (const [role, name] of [
          ["link", "Home"],
          ["link", "General Assistant"],
          ["link", "Sales"],
          ["button", "New Bot"],
        ] as const)
          await page.getByRole(role, { name, exact: true }).first().waitFor();
        await page.close();
      }
    });

  /*
   * An unlicensed OpenBot: CopilotKit's provider draws its badge ("Powered by CopilotKit · Get a
   * license") fixed at the foot of the window, and says how much room it needs
   * (`--copilotkit-license-banner-offset`). The frame keeps that room for it, so the badge stands
   * below the frame, on nothing: not on the box, the last message, or a phone's tab bar.
   */
  for (const engine of engines)
    for (const [size, window] of [
      ["laptop", LAPTOP],
      ["phone", PHONE],
    ] as const)
      test(`an unlicensed OpenBot's badge has its own room under the frame, at Home, in the main chat and in a subthread, on a ${size} in ${engine}`, async () => {
        unlicensed = true;
        atTestEnd(() => {
          unlicensed = false;
        });
        conversations.clear();
        conversations.set(CONVERSATION, mainOf(BOT_ID));
        const sub = subthreadOf("sub-badge", CONVERSATION, [BOT_ID]);
        conversations.set(sub.id, sub);
        sent.length = 0;
        const places = [
          ["home", "/", "combobox", "Send to General Assistant, choose a Bot"],
          ["main-chat", `/channel/${CONVERSATION}`, "button", "Send message"],
          ["subthread", `/channel/${sub.id}`, "button", "Send message"],
        ] as const;
        const wrong: string[] = [];
        for (const [place, path, role, name] of places) {
          const page = await open(engine, window, "light", path);
          await page.getByRole(role, { name }).waitFor({ timeout: 30_000 });
          await styleConversation(page);
          if (place === "main-chat") {
            // Something said, so there is a last message for the badge to keep off.
            await box(page).click();
            await page.keyboard.type("Outline the launch.");
            await page.getByRole("button", { name: "Send message" }).click();
            await page
              .locator("[data-message-id]")
              .first()
              .waitFor({ timeout: 30_000 });
          }
          const badge = page.getByRole("link", { name: "Get a license" });
          await badge.waitFor({ timeout: 30_000 });
          const measure = () =>
            badge.evaluate((link) => {
              const rect = (one: Element | null | undefined) => {
                if (!one) return null;
                const { x, y, width, height } = one.getBoundingClientRect();
                return width && height ? { x, y, width, height } : null;
              };
              // The badge: the window-fixed box the link sits in.
              let shell: HTMLElement | null = link as HTMLElement;
              while (shell && getComputedStyle(shell).position !== "fixed")
                shell = shell.parentElement;
              const messages = document.querySelectorAll("[data-message-id]");
              return {
                badge: rect(shell),
                frame: rect(document.querySelector(".redesign-shell")),
                covered: {
                  box: rect(document.querySelector("[data-slot=composer]")),
                  "last message": rect(messages[messages.length - 1]),
                  "tab bar": rect(document.querySelector(".phone-tabs-dock")),
                },
              };
            });
          await expectSettled(async () => {
            const { badge: at, frame } = await measure();
            return Boolean(at && frame);
          }).toBe(true);
          const { badge: at, frame, covered } = await measure();
          if (!at || !frame) throw new Error("no badge or frame");
          await shoot(page, shots, `badge-${place}-${size}-${engine}`);
          // Under the frame, which ends where the badge's room begins.
          if (at.y < frame.y + frame.height - 0.5)
            wrong.push(`${place}: inside the frame`);
          for (const [what, one] of Object.entries(covered))
            if (
              one &&
              at.x < one.x + one.width &&
              one.x < at.x + at.width &&
              at.y < one.y + one.height &&
              one.y < at.y + at.height
            )
              wrong.push(`${place}: over the ${what}`);
          await page.close();
        }
        expect(wrong).toEqual([]);
      });

  /*
   * A BROWSER WITH ROOM FOR ONE COPY OF THE WORDS KEEPS THEM ALL THE SAME. Home's box and New
   * Subthread's hold the words until their conversation has them, so the conversation's own copy was
   * refused for want of room, and then the box's was let go: a page reloaded before the message went
   * had neither. Every save of the words is refused, as a full storage refuses it, while another copy
   * is there, until the window's name says there is room. And the page goes at once, as a closed tab
   * does: nothing it does as it goes is saved.
   */
  const starts = [
    { from: "Home into the Bot's chat", path: "/", chat: true },
    { from: "Home into a chat it starts", path: "/", chat: false },
    {
      from: "New Subthread",
      path: `/new-subthread?agent=${BOT_ID}`,
      chat: true,
    },
  ];
  for (const engine of engines)
    for (const { from, path, chat } of starts)
      test(`a message sent from ${from}, with room for one copy of it, is back in the box after a reload before it went, in ${engine}`, async () => {
        freshScene();
        if (chat) conversations.set(CONVERSATION, mainOf(BOT_ID));
        const text = "Outline the launch plan.";
        const page = await open(engine, LAPTOP, "light", "/blank");
        await page.addInitScript((words) => {
          if (window.name === "has-room") return;
          const set = Storage.prototype.setItem;
          Storage.prototype.setItem = function (key: string, value: string) {
            if (document.documentElement.dataset.pageGone) return;
            const taken =
              value.includes(words) &&
              Object.entries(localStorage).some(
                ([name, kept]) => name !== key && kept.includes(words),
              );
            if (taken) {
              document.documentElement.dataset.refused = "yes";
              throw new DOMException("No room left.", "QuotaExceededError");
            }
            set.call(this, key, value);
          };
        }, text);
        // The browser holds the run's request, so it never reaches the server; the reload stops it.
        let asked: () => void = () => {};
        const runAsked = new Promise<void>((resolve) => {
          asked = resolve;
        });
        await page.route("**/api/copilotkit/agent/*/run", () => asked());
        await page.goto(
          `${server.origin}${path}${path.includes("?") ? "&" : "?"}theme=light`,
        );
        await box(page).click({ timeout: 30_000 });
        await page.keyboard.type(text);
        await page.getByRole("button", { name: "Send message" }).click();
        await page.waitForURL(/\/channel\//);
        await runAsked;
        await page.locator("html[data-refused]").waitFor({ timeout: 30_000 });
        // The box it was typed in has let go of the words.
        await expectSettled(() =>
          page.evaluate(
            () =>
              Object.keys(localStorage).filter((key) =>
                /composer-draft:.*:(home|new-subthread)$/.test(key),
              ).length,
          ),
        ).toBe(0);
        await page.evaluate(() => {
          document.documentElement.dataset.pageGone = "yes";
          window.name = "has-room";
        });
        await page.reload();
        await box(page).waitFor({ timeout: 30_000 });
        await expectSettled(async () =>
          (await box(page).innerText()).trim(),
        ).toBe(text);
        await page
          .getByRole("button", { name: "Try again" })
          .waitFor({ timeout: 30_000 });
        expect(ran(text)).toBe(0);
      });
});
