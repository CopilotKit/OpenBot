import { afterAll, beforeAll, beforeEach, describe, expect } from "bun:test";
import type { Browser, Page } from "playwright-core";
import { expectSettled } from "../../tests/support/settled-read";
import { steadyBox } from "../../tests/support/steady-box";
import { atTestEnd } from "../../tests/support/wait-until";
import { launchBrowserEngines } from "./browser-engines";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";
import {
  BOT,
  BOT_ID,
  box,
  CONVERSATION,
  type ConversationServer,
  sendable,
  shoot,
  startConversationServer,
  styleConversation,
  typed,
} from "./conversation-browser-scene";
import { setDefaultTimeout, test } from "./renderer-crash";

setDefaultTimeout(60_000);

/**
 * THE DECISION DOCK, IN A REAL BROWSER, ON THE REAL CONVERSATION.
 *
 * Where the new design is offered and the server serves requests, what a conversation's Bot waits on
 * the person for sits in one dock above the message box, and is answered there, by its id and at
 * the version shown, and nowhere else. Against a server that answers as the requests API does
 * (listRequests, answerRequest, deferRequest), with the app's stylesheet:
 *
 * - exactly the waiting requests show, and no answerable card repeats in the conversation;
 * - an answer goes by id with its version and an Idempotency-Key. A bare "yes" stays in the box.
 *   A longer message sends without answering either request.
 * - a reply is kept apart from the conversation's draft, and a reply to a request that closed is
 *   offered to copy or discard, never sent;
 * - the dock stays put while the conversation scrolls, keeps its selection across a reload, folds
 *   itself in a short landscape window, and gives every target 44px on a phone;
 * - its measures are the design's (the handoff's geometry, `approval`, `requestList`, `reply`,
 *   `collapsed` and `separate` scenes), at a laptop's width and a phone's.
 *
 *   OPENBOT_APP_BROWSER=1 bun test app/tests/request-dock-browser.test.tsx
 *
 * OPENBOT_APP_ENGINES=chromium,webkit adds WebKit; OPENBOT_APP_SHOTS=<dir> saves each state, light
 * and dark, at both widths.
 */
const asked = process.env.OPENBOT_APP_BROWSER === "1";
const shots = process.env.OPENBOT_APP_SHOTS;
const engines = (process.env.OPENBOT_APP_ENGINES ?? "chromium")
  .split(",")
  .map((engine) => engine.trim());

const LAPTOP = { width: 1280, height: 800 };
const WIDE = { width: 1440, height: 900 };
const PHONE = { width: 390, height: 844 };
const SHORT_LANDSCAPE = { width: 844, height: 390 };

const REQUESTS = "/api/v2/organizations/default/people/me/requests";

type Request = Record<string, unknown> & {
  id: string;
  version: number;
  state: string;
  later: { at: string } | null;
};

let raised = 0;
function request(over: Partial<Request> & { id: string }): Request {
  raised += 1;
  const at = new Date(Date.UTC(2026, 11, 31, 10, raised)).toISOString();
  return {
    version: 1,
    kind: "question",
    state: "open",
    botId: BOT_ID,
    askingBotId: BOT_ID,
    conversationId: CONVERSATION,
    askedFor: "sam",
    canAnswer: true,
    answeredIn: "here",
    subject: "Include drafts?",
    message: null,
    raisedAt: at,
    updatedAt: at,
    expiresAt: null,
    interruptId: null,
    toolCallId: null,
    responseSchema: null,
    source: { kind: "question", id: over.id },
    job: null,
    later: null,
    receipt: null,
    ...over,
  };
}

const approval = (id: string, subject: string) =>
  request({
    id,
    kind: "approval",
    subject,
    message: "Sending something to other people asks you first.",
    allowedDecisions: ["allow_once", "allow_conversation", "deny"],
    source: { kind: "approval", id },
  });

/** An approval of an OpenBot settings tool, with its preview as the server writes it in the target. */
function settingsApproval(
  id: string,
  subject: string,
  tool: string,
  args: Record<string, unknown>,
  change: Record<string, unknown>,
): Request {
  const action = {
    botId: BOT_ID,
    toolRef: `openbot-settings/${tool}`,
    effect: "write",
    scope: "openbot-settings",
    threadId: `thread-${id}`,
    toolCallId: `call-${id}`,
    args,
    target: {
      serverId: "openbot-settings",
      toolName: tool,
      effect: "write",
      change,
    },
    policy: {
      behaviour: "ask",
      source: "safety",
      reason: "You asked to approve changes before they're made.",
      closed: false,
    },
  };
  return request({
    id,
    kind: "approval",
    subject,
    message: null,
    allowedDecisions: ["allow_once", "deny"],
    source: { kind: "approval", id },
    approval: {
      id,
      status: "pending",
      decision: null,
      result: null,
      createdAt: "2026-12-31T10:00:00.000Z",
      decidedAt: null,
      consumedAt: null,
      completedAt: null,
      action,
      allowedDecisions: ["allow_once", "deny"],
    },
  });
}

/** Two settings tools that draw their own approval body, and the mark each body carries. */
const SETTINGS_APPROVALS = [
  {
    name: "finish",
    mark: '[data-slot="finish-change"]',
    count: 1,
    request: () =>
      settingsApproval(
        "finish",
        "Draw Scout in Gold",
        "update_my_bot",
        { finish: "gold" },
        {
          bot: { id: "bot-scout", name: "Scout" },
          before: { finish: null, avatarSeed: "scout" },
          after: { finish: "gold", avatarSeed: "scout" },
          summary: 'Draw "Scout" in Gold.',
          changes: [{ label: "Finish", before: null, after: "Gold" }],
        },
      ),
  },
  {
    name: "task-stop",
    mark: '[data-testid="before-after"]',
    count: 1,
    request: () =>
      settingsApproval(
        "task-stop",
        "Stop the board report",
        "manage_tasks_list",
        { action: "stop", taskId: "t-report" },
        {
          before: { standing: "working" },
          after: { standing: "stopped" },
          summary:
            'Stop "Draft the Q4 board report". What it finished stays done',
          changes: [
            {
              label: "Draft the Q4 board report",
              before: "Working",
              after: "Stopped",
            },
          ],
        },
      ),
  },
];

/** The screenshots a Bot would send with a file it posts: each a page drawn in the engine itself. */
const SHOTS = [
  { id: "screenshot-1f0c", name: "status-page.png", heading: "Acme status" },
  { id: "screenshot-2a7d", name: "checkout.png", heading: "Checkout" },
];

/** An app's action that sends screenshots, asked of the person, as listApprovals gives it. */
function picturedApproval(id: string, subject: string, bytes: number): Request {
  const action = {
    botId: BOT_ID,
    toolRef: "composio-slack/SLACK_UPLOAD_OR_CREATE_A_FILE_IN_SLACK",
    effect: "write",
    scope: "composio-slack",
    threadId: `thread-${id}`,
    toolCallId: `call-${id}`,
    args: {
      channels: "#ops",
      initial_comment: "Checkout is slower than usual",
    },
    target: {},
    pictures: SHOTS.map((shot) => ({
      id: shot.id,
      name: shot.name,
      mimeType: "image/png",
      sizeBytes: bytes,
      width: 1280,
      height: 800,
    })),
    policy: {
      behaviour: "ask",
      source: "safety",
      reason: "Sending something to other people asks you first.",
      kind: "sending",
    },
  };
  return request({
    id,
    kind: "approval",
    subject,
    message: "Sending something to other people asks you first.",
    allowedDecisions: ["allow_once", "deny"],
    source: { kind: "approval", id },
    approval: {
      id,
      status: "pending",
      decision: null,
      result: null,
      createdAt: "2026-12-31T10:00:00.000Z",
      decidedAt: null,
      consumedAt: null,
      completedAt: null,
      action,
      allowedDecisions: ["allow_once", "deny"],
    },
  });
}

/** A page as a Bot's browser shows it, taken for real in the engine, so a thumbnail has something to show. */
async function screenshotOf(
  browser: Browser,
  heading: string,
): Promise<Buffer> {
  const page = await browser.newPage({
    viewport: { width: 1280, height: 800 },
  });
  try {
    await page.setContent(`<body style="margin:0;font:20px sans-serif;color:#1c2430;background:#f6f7f9">
      <header style="background:#fff;border-bottom:1px solid #dde1e7;padding:28px 64px;font-size:28px;font-weight:700">${heading}</header>
      <main style="padding:48px 64px">
        <p style="background:#fdf0d5;border-radius:12px;padding:28px;font-size:28px;font-weight:600">Checkout is slower than usual</p>
        ${["API", "Checkout", "Search"].map((name) => `<p style="background:#fff;border:1px solid #dde1e7;border-radius:12px;padding:24px 28px"><b>${name}</b></p>`).join("")}
      </main></body>`);
    return await page.screenshot();
  } finally {
    await page.close();
  }
}

/** What the requests API holds, and every write it was sent. */
const api = {
  requests: [] as Request[],
  /** The screenshots it holds for a waiting approval, by picture id, and how often each was read. */
  pictures: new Map<string, Buffer>(),
  pictureReads: 0,
  answers: [] as { id: string; key: string | null; body: unknown }[],
  /** The next answer to this request is refused as closed: it was answered in another tab. */
  closedElsewhere: null as string | null,
  holdAnswer: null as { id: string; until: Promise<void> } | null,
  /** The finish somebody chose for the conversation's Bot; null: none chosen. */
  finish: null as string | null,
  /** The apps added here, as listApps gives them. */
  apps: [] as { id: string; title: string }[],
  /** The person's waiting approvals, as listApprovals gives them (the card's, where no dock is drawn). */
  approvals: [] as unknown[],
  /** Whether the server serves requests, so the dock is drawn; off, each approval is a card in chat. */
  dock: true,
};

const json = (body: unknown, status = 200) =>
  Response.json(body, {
    status,
    headers: { "cache-control": "private, no-store" },
  });

/** What the server answers for the requests API and the deployment; undefined leaves it to the scene. */
async function requestsAt(
  path: string,
  incoming: globalThis.Request,
): Promise<Response | undefined> {
  if (path === "/api/v2/organizations/default/deployment")
    return json({
      generativeUi: true,
      selfHostBanner: false,
      localEvaluation: false,
      edition: "team",
      authProviders: [],
      ssoConfigured: false,
      ssoRequired: false,
      redesign: api.dock,
      requests: api.dock,
    });
  if (path === "/api/v2/organizations/default/apps")
    return json({ apps: api.apps, nextCursor: null });
  // The Bot as the server sends it, with the finish somebody chose for it, or none.
  const bot = { ...BOT, finish: api.finish ?? undefined };
  if (path === "/api/v2/organizations/default/bots")
    return json({ bots: [bot], nextCursor: null });
  if (path === `/api/v2/organizations/default/bots/${BOT_ID}`)
    return json({ bot });
  if (path === "/api/v2/organizations/default/people/me/approvals")
    return json({ approvals: api.approvals, nextCursor: null });
  // A screenshot, held while its approval waits (getApprovalPicture).
  const picture =
    /^\/api\/v2\/organizations\/default\/people\/me\/approvals\/([^/]+)\/pictures\/([^/]+)$/.exec(
      path,
    );
  if (picture) {
    const waits = api.requests.some(
      (one) => one.id === picture[1] && one.state === "open",
    );
    const bytes = api.pictures.get(decodeURIComponent(picture[2] ?? ""));
    if (!waits || !bytes) return new Response(null, { status: 404 });
    api.pictureReads += 1;
    return new Response(new Uint8Array(bytes), {
      headers: { "content-type": "image/png", "cache-control": "private" },
    });
  }
  if (path === "/api/v2/organizations/default/people/me/questions")
    return json({ questions: [], nextCursor: null });
  if (path === REQUESTS) {
    const open = api.requests
      .filter((one) => one.state === "open")
      .sort((a, b) => String(b.raisedAt).localeCompare(String(a.raisedAt)));
    return json({
      requests: open,
      counts: {
        open: open.filter((one) => !one.later).length,
        later: open.filter((one) => one.later).length,
      },
      nextCursor: null,
    });
  }
  const one = path.match(/\/requests\/([^/]+)(\/answer|\/later)?$/);
  if (!one || !path.startsWith(REQUESTS)) return undefined;
  const found = api.requests.find((each) => each.id === one[1]);
  if (!found) return json({ title: "No such request.", status: 404 }, 404);
  if (one[2] === "/answer") {
    const body = (await incoming.json()) as { version: number };
    api.answers.push({
      id: found.id,
      key: incoming.headers.get("Idempotency-Key"),
      body,
    });
    if (api.holdAnswer?.id === found.id) await api.holdAnswer.until;
    if (api.closedElsewhere === found.id) {
      found.state = "answered";
      return json(
        {
          type: "about:blank",
          title: "This request no longer waits.",
          status: 409,
          code: "REQUEST_CLOSED",
          request: found,
          unsent: { response: (body as { response?: unknown }).response },
        },
        409,
      );
    }
    found.state = "answered";
    return json(found);
  }
  if (one[2] === "/later") {
    found.later =
      incoming.method === "PUT" ? { at: new Date().toISOString() } : null;
    return json(found);
  }
  return json(found);
}

let server: ConversationServer;
const browsers: [string, Browser][] = [];

beforeAll(async () => {
  if (!asked) return;
  server = await startConversationServer({
    answer: "On it.",
    also: (incoming) => requestsAt(new URL(incoming.url).pathname, incoming),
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

beforeEach(() => {
  server?.reset();
  api.requests = [];
  api.pictures = new Map();
  api.pictureReads = 0;
  api.answers = [];
  api.closedElsewhere = null;
  api.holdAnswer = null;
  api.finish = null;
  api.apps = [];
  api.approvals = [];
  api.dock = true;
});

type Window = { width: number; height: number };

async function open(
  engine: string,
  window: Window,
  theme: "light" | "dark" = "light",
  phone = false,
): Promise<Page> {
  const browser = browsers.find(([name]) => name === engine)?.[1];
  if (!browser) throw new Error(`no ${engine}`);
  const page = await browser.newPage({
    viewport: window,
    colorScheme: theme,
    reducedMotion: "reduce",
    ...(phone ? { hasTouch: true, isMobile: engine === "chromium" } : {}),
  });
  atTestEnd(() => page.close());
  page.on("pageerror", (error) => console.error(error));
  await page.goto(`${server.origin}/channel/${CONVERSATION}?theme=${theme}`);
  // The new design's mark on the page, as the app sets it while the switch is on.
  await page.evaluate(() =>
    document.documentElement.setAttribute("data-redesign", ""),
  );
  await box(page).waitFor();
  return page;
}

const dock = (page: Page) =>
  page.getByRole("region", { name: "Pending requests" });

const heading = (page: Page) => dock(page).getByRole("heading", { level: 3 });

/** The message box while it holds a reply to a request: named for the request. */
const replying = (page: Page) =>
  page.locator('[contenteditable="true"][aria-label^="Reply to "]');

/** The dock, drawn with the app's stylesheet, once it holds what the server says waits. */
async function docked(page: Page) {
  await dock(page).waitFor({ timeout: 20_000 });
  await styleConversation(page);
}

/** The message box's placeholder as drawn: its words, and whether it stays one line inside its row. */
const placeholderOf = (page: Page) =>
  page
    .locator(
      '[data-slot="composer-input"] .prompt-area-editor ~ div[aria-hidden="true"]',
    )
    .last()
    .evaluate((element) => {
      const row = element.parentElement
        ?.querySelector(".prompt-area-editor")
        ?.getBoundingClientRect();
      const drawn = element.getBoundingClientRect();
      // The lines its words take, as the browser laid them out.
      const words = document.createRange();
      words.selectNodeContents(element);
      const lines = new Set(
        [...words.getClientRects()].map((line) => Math.round(line.top)),
      );
      return {
        text: element.textContent,
        oneLine: lines.size === 1,
        inside: row ? drawn.right <= row.right + 0.5 : false,
        cut: element.scrollWidth > element.clientWidth + 0.5,
      };
    });

/** A box's measures, as the handoff's geometry gives them. */
const measured = (page: Page, selector: string) =>
  page
    .locator(selector)
    .first()
    .evaluate((element) => {
      const style = getComputedStyle(element);
      const rect = element.getBoundingClientRect();
      return {
        height: Math.round(rect.height * 10) / 10,
        padding: [
          style.paddingTop,
          style.paddingRight,
          style.paddingBottom,
          style.paddingLeft,
        ].join(" "),
        font: `${style.fontSize}/${style.fontWeight}`,
        radius: style.borderTopLeftRadius,
      };
    });

describe.skipIf(!asked)("the decision dock", () => {
  for (const engine of engines) {
    for (const theme of ["light", "dark"] as const) {
      test(`draws Allow once in the finish somebody chose for the Bot, not its seed's, in ${engine}, ${theme}`, async () => {
        api.finish = "gold";
        api.requests = [approval("invite", "Send the invite to Sam")];
        const page = await open(engine, LAPTOP, theme);
        await docked(page);
        const allow = page.locator(".request-dock .rd-primary");
        await allow.waitFor();
        const drawn = await allow.evaluate((button) => {
          const card = button.closest("[data-finish]");
          const probe = document.createElement("i");
          probe.style.background = "var(--bot-action)";
          card?.append(probe);
          const finish = getComputedStyle(probe).backgroundColor;
          probe.remove();
          return {
            finish: card?.getAttribute("data-finish") ?? null,
            fill: getComputedStyle(button).backgroundColor === finish,
          };
        });
        expect(drawn).toEqual({ finish: "gold", fill: true });
        await shoot(
          page,
          shots,
          `dock-approval-gold-${engine}-${theme}-${LAPTOP.width}`,
        );
      });
    }

    test(`shows exactly what waits, answered there by id and never by typing, in ${engine}`, async () => {
      api.requests = [
        request({
          id: "drafts",
          subject: "Include drafts?",
          options: ["Yes", "No"],
        }),
        approval("invite", "Send the invite to Sam"),
      ];
      const page = await open(engine, LAPTOP);
      await docked(page);
      // Newest first: the approval, one of two.
      await expectSettled(() => heading(page).textContent()).toBe(
        "Send the invite to Sam",
      );
      await dock(page)
        .getByRole("button", { name: /1 \/ 2, show all requests/ })
        .waitFor();
      // No answerable card repeats in the conversation.
      await expectSettled(() =>
        page.getByRole("region", { name: "Waiting for your approval" }).count(),
      ).toBe(0);
      // Exactly the two waiting requests, listed.
      await dock(page)
        .getByRole("button", { name: /show all requests/ })
        .click();
      await expectSettled(() =>
        dock(page).locator("[data-select-request]").count(),
      ).toBe(2);
      await shoot(page, shots, `dock-list-${engine}-light-${LAPTOP.width}`);
      await dock(page).locator('[data-select-request="invite"]').click();

      // After choosing a request from the list, a bare "yes" still needs the dock's decision.
      await box(page).click();
      await page.keyboard.insertText("yes");
      await sendable(page);
      await page.keyboard.press("Enter");
      await expectSettled(() =>
        page.locator('[role="status"][aria-atomic="true"]').textContent(),
      ).toContain("Send the invite to Sam");
      expect((await typed(page)).trim()).toBe("yes");
      expect(server.scene().runs).toEqual([]);
      expect(api.answers).toEqual([]);

      // Keep typing in the same box. The complete message sends once and decides neither request.
      await page.keyboard.insertText(", but check the date first");
      await sendable(page);
      await page.keyboard.press("Enter");
      await expectSettled(() => server.scene().runs).toEqual([
        "yes, but check the date first",
      ]);
      expect(api.answers).toEqual([]);

      // Allowed in the dock: by id, at its version, once.
      await dock(page).getByRole("button", { name: "Allow once" }).click();
      await expectSettled(() => api.answers.length).toBe(1);
      expect(api.answers[0]?.id).toBe("invite");
      expect(api.answers[0]?.body).toEqual({
        version: 1,
        decision: "allow_once",
      });
      expect(api.answers[0]?.key).toBeTruthy();
      // The other request is what's left.
      await expectSettled(() => heading(page).textContent()).toBe(
        "Include drafts?",
      );
    }, 120_000);

    test(`keeps a reply apart from the message draft, and never sends one that closed, in ${engine}`, async () => {
      api.requests = [
        request({ id: "billing", subject: "Which team owns billing PRs?" }),
      ];
      const page = await open(engine, LAPTOP);
      await docked(page);
      await box(page).click();
      await page.keyboard.insertText("Check the mobile build too");

      await dock(page).getByRole("button", { name: "Write a reply" }).click();
      // The message box is the reply's now, named for it, and empty.
      await expectSettled(() => replying(page).innerText()).toBe("");
      await replying(page).click();
      await page.keyboard.insertText("Only the payments team");
      await shoot(page, shots, `dock-reply-${engine}-light-${LAPTOP.width}`);

      // Closed and kept: the conversation's own draft comes back, untouched.
      await dock(page)
        .getByRole("button", { name: "Close and keep draft" })
        .click();
      await expectSettled(() => typed(page)).toBe("Check the mobile build too");
      await dock(page).getByRole("button", { name: "Resume reply" }).click();
      await expectSettled(() => replying(page).innerText()).toBe(
        "Only the payments team",
      );

      // Answered in another tab meanwhile: nothing is applied, and the words are the person's to copy.
      api.closedElsewhere = "billing";
      await replying(page).click();
      await page.keyboard.press("Enter");
      await expectSettled(() => api.answers.length).toBe(1);
      await dock(page).getByRole("button", { name: "Copy reply" }).waitFor();
      await expectSettled(() =>
        page.getByRole("button", { name: "Try again", exact: true }).count(),
      ).toBe(0);
      // Sending is off: the words stay only to copy.
      await expectSettled(() =>
        page.locator('[data-slot="composer-send"]').isDisabled(),
      ).toBe(true);
      await shoot(page, shots, `dock-closed-${engine}-light-${LAPTOP.width}`);
      await dock(page).getByRole("button", { name: "Discard" }).click();
      await expectSettled(() => typed(page)).toBe("Check the mobile build too");
      expect(server.scene().runs).toEqual([]);
    }, 120_000);

    for (const phone of [false, true])
      for (const outcome of ["answered", "closed elsewhere"]) {
        test(`a late answer (${outcome}) leaves the next reply with its own words in ${engine}, ${phone ? "phone" : "desktop"}`, async () => {
          api.requests = [
            request({ id: "venue", subject: "Which venue?" }),
            request({ id: "date", subject: "Which date?" }),
          ];
          const page = await open(
            engine,
            phone ? PHONE : LAPTOP,
            "dark",
            phone,
          );
          const send = () =>
            phone
              ? page.locator('[data-slot="composer-send"]').tap()
              : page.keyboard.press("Enter");
          await docked(page);
          const gate = Promise.withResolvers<void>();
          api.holdAnswer = { id: "date", until: gate.promise };
          if (outcome === "closed elsewhere") api.closedElsewhere = "date";
          const write = dock(page).getByRole("button", {
            name: "Write a reply",
          });
          try {
            await write.click();
            await replying(page).click();
            await page.keyboard.insertText("Friday");
            await send();
            await expectSettled(() => api.answers[0]?.id).toBe("date");
            await dock(page)
              .getByRole("button", { name: /show all requests/ })
              .click();
            await dock(page).locator('[data-select-request="venue"]').click();
            await write.click();
            await replying(page).click();
            await page.keyboard.insertText("Civic Hall");
            await expectSettled(() => replying(page).innerText()).toBe(
              "Civic Hall",
            );
            // The first answer causes the list to be read again. Wait for that acknowledgement
            // before looking at the editor and trying the second answer.
            const refreshed = page.waitForResponse(
              (r) => new URL(r.url()).pathname === REQUESTS,
            );
            gate.resolve();
            await refreshed;
            await dock(page)
              .getByRole("button", { name: /show all requests/ })
              .waitFor({ state: "detached" });
            if (outcome === "closed elsewhere") {
              await page.getByRole("button", { name: "Copy reply" }).waitFor();
              await dock(page)
                .getByRole("alert")
                .filter({ hasText: "Which date?" })
                .waitFor();
            }
            await shoot(
              page,
              shots,
              `dock-late-${engine}-${outcome.split(" ")[0]}${phone ? "-phone" : ""}`,
            );
            await expectSettled(() =>
              page
                .locator(
                  '[contenteditable="true"][aria-label="Reply to Which venue?"]',
                )
                .allTextContents(),
            ).toEqual(["Civic Hall"]);
            // Trying the earlier send again must not submit the new answer or put it in chat.
            await expectSettled(() =>
              page
                .getByRole("button", { name: "Try again", exact: true })
                .count(),
            ).toBe(0);
            expect(api.answers).toHaveLength(1);
            // A notice about the old question cannot cover the current Send button.
            expect(
              await page
                .locator('[data-slot="composer-send"]')
                .evaluate((button) => {
                  const { left, top, width, height } =
                    button.getBoundingClientRect();
                  return button.contains(
                    document.elementFromPoint(
                      left + width / 2,
                      top + height / 2,
                    ),
                  );
                }),
            ).toBe(true);
            if (outcome === "closed elsewhere" && engine === "chromium") {
              await page
                .context()
                .grantPermissions(["clipboard-read", "clipboard-write"], {
                  origin: server.origin,
                });
              await page.getByRole("button", { name: "Copy reply" }).click();
              await expectSettled(() =>
                page.evaluate(() => navigator.clipboard.readText()),
              ).toBe("Friday");
              await dock(page).getByRole("button", { name: "Discard" }).click();
              await expectSettled(() =>
                replying(page).evaluate(
                  (box) => box === document.activeElement,
                ),
              ).toBe(true);
            }
            await send();
            await expectSettled(() => api.answers[1]?.id).toBe("venue");
            expect(api.answers[1]?.body).toEqual({
              version: 1,
              response: "Civic Hall",
            });
          } finally {
            gate.resolve();
          }
        }, 120_000);
      }

    test(`stays put while the conversation scrolls, and keeps its place across a reload, in ${engine}`, async () => {
      api.requests = [
        request({ id: "one", subject: "First question?" }),
        request({ id: "two", subject: "Second question?" }),
        request({ id: "three", subject: "Third question?" }),
      ];
      const page = await open(engine, LAPTOP);
      await docked(page);
      await expectSettled(() => heading(page).textContent()).toBe(
        "Third question?",
      );
      await dock(page).getByRole("button", { name: "Next request" }).click();
      await expectSettled(() => heading(page).textContent()).toBe(
        "Second question?",
      );
      // The heading takes the focus, never an answer.
      expect(await page.evaluate(() => document.activeElement?.tagName)).toBe(
        "H3",
      );

      const before = await steadyBox(dock(page));
      await page.mouse.move(LAPTOP.width / 2, 200);
      await page.mouse.wheel(0, -600);
      await page.mouse.wheel(0, 600);
      expect(await steadyBox(dock(page))).toEqual(before);

      // Saved for Later: it goes last, and the next waiting request is shown.
      await dock(page).getByRole("button", { name: "Later" }).click();
      await expectSettled(
        () => api.requests.find((one) => one.id === "two")?.later !== null,
      ).toBe(true);

      await page.reload();
      await box(page).waitFor();
      await docked(page);
      await expectSettled(() => heading(page).textContent()).toBe(
        "Third question?",
      );
      await dock(page)
        .getByRole("button", { name: /show all requests/ })
        .click();
      await expectSettled(() =>
        dock(page)
          .locator("[data-select-request]")
          .evaluateAll((rows) =>
            rows.map((row) => row.getAttribute("data-select-request")),
          ),
      ).toEqual(["three", "one", "two"]);
    }, 120_000);

    test(`the same review asked twice keeps one question, and an empty dock takes no room, in ${engine}`, async () => {
      // The design's `duplicate` scene: nothing waits yet, so the stack is the message box alone.
      const empty = await open(engine, LAPTOP);
      await styleConversation(empty);
      await expectSettled(() =>
        empty.locator('[data-slot="request-dock"]').count(),
      ).toBe(0);

      // The original review's one question waits; the person asks for the same review again.
      api.requests = [
        request({
          id: "signup-drafts",
          subject: "Include drafts?",
          options: ["Yes", "No"],
          job: {
            taskId: "signup-prs",
            runId: "run-1",
            title: "Signup PRs",
            state: "waiting",
            canStop: true,
          },
        }),
      ];
      const page = await open(engine, LAPTOP);
      await docked(page);
      await box(page).click();
      await page.keyboard.insertText(
        "Review open pull requests for the signup fix.",
      );
      await sendable(page);
      await page.keyboard.press("Enter");
      await expectSettled(() => server.scene().runs.length).toBe(1);
      // Still the one question, from the original work: no count to page, no second card.
      await expectSettled(() =>
        dock(page).evaluate((element) => element.getAttribute("data-count")),
      ).toBe("1");
      await expectSettled(() =>
        dock(page)
          .getByRole("button", { name: /show all requests/ })
          .count(),
      ).toBe(0);
      await expectSettled(() => dock(page).locator("article").count()).toBe(1);
      expect(api.answers).toEqual([]);
      await shoot(
        page,
        shots,
        `dock-duplicate-${engine}-light-${LAPTOP.width}`,
      );
    }, 120_000);

    /*
     * A card's body cut short by the dock's room says so: its bottom edge fades while more lies below,
     * its top once scrolled, and neither when it fits or is scrolled to its end (lib/edge-fades.ts).
     */
    for (const theme of ["light", "dark"] as const)
      test(`a card's body cut short fades at the edge with more, and not once it fits, ${theme}, in ${engine}`, async () => {
        const jobs = Array.from(
          { length: 30 },
          (_, index) =>
            `- Job ${index + 1}: weekly report for region ${index + 1}`,
        ).join("\n");
        api.requests = [
          request({
            id: "stop-all",
            // As the server sends a question: the Bot's words whole as the subject. The card heads it
            // with the first paragraph and draws the rest, the long list, in its body.
            subject: `Stop all 30 running jobs?\n\nThese jobs are running now:\n${jobs}`,
            message: null,
            options: ["Stop all", "Keep them"],
          }),
        ];
        const page = await open(engine, PHONE, theme, true);
        await docked(page);
        const said = dock(page).locator(".rd-said");
        const flags = () =>
          said.evaluate((box) => [
            box.hasAttribute("data-more-above"),
            box.hasAttribute("data-more-below"),
          ]);
        // Cut short: more below, nothing above, and the mask is drawn.
        await expectSettled(flags).toEqual([false, true]);
        expect(
          await said.evaluate(
            (box) =>
              getComputedStyle(box).maskImage ||
              getComputedStyle(box).getPropertyValue("-webkit-mask-image"),
          ),
        ).toContain("gradient");
        await shoot(page, shots, `dock-fade-below-${engine}-${theme}-390`);
        // Scrolled part way: more both ways.
        await said.evaluate((box) => {
          box.scrollTop = 40;
        });
        await expectSettled(flags).toEqual([true, true]);
        // Scrolled to its end: only the top fades.
        await said.evaluate((box) => {
          box.scrollTop = box.scrollHeight;
        });
        await expectSettled(flags).toEqual([true, false]);
        await shoot(page, shots, `dock-fade-above-${engine}-${theme}-390`);
        await page.close();

        // A card that fits is drawn as before: no flag, no mask.
        api.requests = [
          request({
            id: "short",
            subject: "Include drafts?",
            options: ["Yes", "No"],
          }),
        ];
        const fits = await open(engine, PHONE, theme, true);
        await docked(fits);
        const box = dock(fits).locator(".rd-said");
        await expectSettled(() =>
          box.evaluate((one) => [
            one.hasAttribute("data-more-above"),
            one.hasAttribute("data-more-below"),
            getComputedStyle(one).maskImage || "none",
          ]),
        ).toEqual([false, false, "none"]);
        await fits.close();
      }, 120_000);

    /*
     * A Bot that asks two questions in one step has both waiting together: the dock shows one at a
     * time (R45), with its counter, never one with a count of 1 while two wait.
     */
    for (const theme of ["light", "dark"] as const)
      test(`two questions asked in one step read 1 of 2, and each answered brings the next into its place, ${theme}, in ${engine}`, async () => {
        const CITY = "Which city should the offsite be in?";
        const DAY = "Which day should the offsite start?";
        const answerTo = (question: string) =>
          question === CITY ? "Lisbon" : "Monday";
        const step = {
          taskId: null,
          runId: "run-offsite",
          title: null,
          state: "waiting",
          canStop: false,
        };
        for (const window of [WIDE, PHONE]) {
          api.answers = [];
          api.requests = [
            request({
              id: "offsite-city",
              subject: CITY,
              options: ["Lisbon", "Porto"],
              toolCallId: "call-city",
              job: step,
            }),
            request({
              id: "offsite-day",
              subject: DAY,
              options: ["Monday", "Friday"],
              toolCallId: "call-day",
              job: step,
            }),
          ];
          const phone = window === PHONE;
          const page = await open(engine, window, theme, phone);
          await docked(page);
          const count = () =>
            dock(page).evaluate((element) =>
              element.getAttribute("data-count"),
            );
          // The counter that pages the dock, by what it controls: the list of every request.
          const counter = dock(page).locator(
            'button[aria-controls="request-rows"]',
          );
          // Both wait, one shown at a time, with its counter.
          await expectSettled(count).toBe("2");
          await expectSettled(() => counter.getAttribute("aria-label")).toBe(
            "1 / 2, show all requests",
          );
          await expectSettled(() => counter.getAttribute("aria-expanded")).toBe(
            "false",
          );
          const shown = (await heading(page).textContent()) ?? "";
          expect([CITY, DAY]).toContain(shown);
          const next = shown === CITY ? DAY : CITY;
          await shoot(
            page,
            shots,
            `dock-two-questions-${engine}-${theme}-${window.width}`,
          );

          // The first answered: the other takes its place, and the counter is gone.
          await dock(page)
            .getByRole("button", { name: answerTo(shown), exact: true })
            .click();
          await expectSettled(() => api.answers.length).toBe(1);
          await expectSettled(count).toBe("1");
          await expectSettled(() => counter.count()).toBe(0);
          await expectSettled(() => heading(page).textContent()).toBe(next);
          await shoot(
            page,
            shots,
            `dock-two-questions-second-${engine}-${theme}-${window.width}`,
          );

          // The second answered: nothing waits, and the dock takes no room.
          await dock(page)
            .getByRole("button", { name: answerTo(next), exact: true })
            .click();
          await expectSettled(() => api.answers.length).toBe(2);
          await expectSettled(() =>
            page.locator('[data-slot="request-dock"]').count(),
          ).toBe(0);
          expect(api.answers.map((one) => one.body)).toEqual([
            { version: 1, response: answerTo(shown) },
            { version: 1, response: answerTo(next) },
          ]);
          await page.close();
        }
      }, 150_000);

    test(`an approval shows its tool's own body, as the conversation's card does, light and dark, in ${engine}`, async () => {
      // A settings change asked of the person carries its preview in the approval's target, as the
      // server writes it; the dock draws the same body the conversation's card draws for that tool.
      for (const theme of ["light", "dark"] as const) {
        for (const asked of SETTINGS_APPROVALS) {
          api.requests = [asked.request()];
          const page = await open(engine, LAPTOP, theme);
          await docked(page);
          const body = dock(page).locator("[data-approval-body]");
          await body.locator(asked.mark).first().waitFor();
          await styleConversation(page);
          await expectSettled(() => body.locator(asked.mark).count()).toBe(
            asked.count,
          );
          await shoot(
            page,
            shots,
            `dock-body-${asked.name}-${engine}-${theme}-${LAPTOP.width}`,
          );
          await page.close();
        }
      }
      expect(api.answers).toEqual([]);
    }, 120_000);

    /*
     * AN APPROVAL THAT SENDS SCREENSHOTS SHOWS THEM IN THE DOCK, as the conversation's card and the
     * Inbox do. The dock drew the approval's body without them, and where the dock is drawn the card
     * isn't, so a person allowed screenshots to be sent that nothing on the page had shown them. In the
     * dock they are a row of thumbnails, named as the card names them, each opening full size, and
     * the dock keeps to its open and folded heights, a short window's too.
     */
    const pictured = async () => {
      const browser = browsers.find(([name]) => name === engine)?.[1];
      if (!browser) throw new Error(`no ${engine}`);
      for (const shot of SHOTS)
        api.pictures.set(shot.id, await screenshotOf(browser, shot.heading));
      const size = api.pictures.get(SHOTS[0]?.id ?? "")?.byteLength ?? 0;
      api.requests = [
        picturedApproval("upload", "Post the status page to #ops", size),
      ];
    };

    const screenshotsIn = (page: Page) =>
      dock(page).getByRole("list", { name: "Screenshots it would send" });

    /** Where the row stands in the dock: one line, inside the dock, and the dock within its open height. */
    const rowFit = (page: Page) =>
      dock(page).evaluate((docked) => {
        const contents = docked.querySelector(".rd-contents");
        const list = docked.querySelector('[data-slot="approval-pictures"]');
        if (!contents || !list) return null;
        const around = docked.getBoundingClientRect();
        const row = list.getBoundingClientRect();
        const tops = new Set(
          [...list.querySelectorAll("li")].map((item) =>
            Math.round(item.getBoundingClientRect().top),
          ),
        );
        const page = document.scrollingElement ?? document.documentElement;
        return {
          oneRow: tops.size === 1,
          inside:
            row.left >= around.left - 0.5 && row.right <= around.right + 0.5,
          thumbnail: row.height <= 72,
          withinOpenHeight:
            contents.getBoundingClientRect().height <=
            Number.parseFloat(getComputedStyle(contents).maxHeight) + 0.5,
          pageScrollsSideways: page.scrollWidth > page.clientWidth + 0.5,
        };
      });

    /** Pressing a thumbnail opens that screenshot full size over the page; Escape puts it away. */
    async function opensFullSize(page: Page, shotName: string) {
      await screenshotsIn(page)
        .getByRole("button", { name: `Open ${shotName}` })
        .click();
      const full = page.getByRole("dialog", { name: shotName });
      await full.waitFor({ timeout: 15_000 });
      const image = full.getByRole("img", { name: shotName });
      await expectSettled(() =>
        image.evaluate((drawn) => (drawn as HTMLImageElement).naturalWidth),
      ).toBe(1280);
      const drawnWidth = await image.evaluate(
        (drawn) => drawn.getBoundingClientRect().width,
      );
      return {
        full,
        // Larger than its thumbnail: the screenshot itself, not the thumbnail again.
        larger: drawnWidth > 96,
        close: async () => {
          await page.keyboard.press("Escape");
          await full.waitFor({ state: "detached", timeout: 15_000 });
        },
      };
    }

    for (const theme of ["light", "dark"] as const)
      for (const window of [LAPTOP, PHONE])
        test(`an approval's screenshots show as thumbnails named as the card names them, opening full size, ${theme}, ${window.width}px, in ${engine}`, async () => {
          await pictured();
          const page = await open(engine, window, theme, window === PHONE);
          await docked(page);
          const row = screenshotsIn(page);
          await row.waitFor({ timeout: 20_000 });
          await styleConversation(page);
          // The card's names (approval-pictures.tsx): each picture by its file's name, and Open it.
          for (const shot of SHOTS) {
            const thumbnail = row.getByRole("img", { name: shot.name });
            await expectSettled(() =>
              thumbnail.evaluate(
                (drawn) => (drawn as HTMLImageElement).naturalWidth,
              ),
            ).toBe(1280);
            await row
              .getByRole("button", { name: `Open ${shot.name}` })
              .waitFor();
          }
          await expectSettled(() => rowFit(page)).toEqual({
            oneRow: true,
            inside: true,
            thumbnail: true,
            withinOpenHeight: true,
            pageScrollsSideways: false,
          });
          await shoot(
            page,
            shots,
            `dock-shots-${engine}-${theme}-${window.width}`,
          );
          const opened = await opensFullSize(page, SHOTS[0]?.name ?? "");
          expect(opened.larger).toBe(true);
          await shoot(
            page,
            shots,
            `dock-shots-full-${engine}-${theme}-${window.width}`,
          );
          await opened.close();
          // Looking at them answers nothing.
          await screenshotsIn(page).waitFor();
          expect(api.answers).toEqual([]);
        }, 120_000);

    test(`in a short window the screenshots fold away with the dock, and fit it opened, in ${engine}`, async () => {
      // Folded, the dock is the same one line it is for an approval with no screenshots.
      api.requests = [approval("invite", "Send the invite to Sam")];
      const plain = await open(engine, SHORT_LANDSCAPE, "light", true);
      await docked(plain);
      const foldedOf = (page: Page) =>
        dock(page).evaluate((element) => ({
          folded: element.hasAttribute("data-folded"),
          height: Math.round(element.getBoundingClientRect().height),
        }));
      await expectSettled(async () => (await foldedOf(plain)).folded).toBe(
        true,
      );
      const plainFolded = await foldedOf(plain);
      await plain.close();

      await pictured();
      const page = await open(engine, SHORT_LANDSCAPE, "light", true);
      await docked(page);
      await expectSettled(() => foldedOf(page)).toEqual(plainFolded);
      await expectSettled(() => screenshotsIn(page).isVisible()).toBe(false);
      await shoot(
        page,
        shots,
        `dock-shots-folded-${engine}-light-${SHORT_LANDSCAPE.width}`,
      );

      // Opened by the person: the row is there, inside the dock's short box, and opens full size.
      await dock(page).getByRole("button", { expanded: false }).click();
      const row = screenshotsIn(page);
      await row.waitFor({ timeout: 15_000 });
      await styleConversation(page);
      await expectSettled(() => rowFit(page)).toEqual({
        oneRow: true,
        inside: true,
        thumbnail: true,
        withinOpenHeight: true,
        pageScrollsSideways: false,
      });
      await row
        .getByRole("button", { name: `Open ${SHOTS[1]?.name}` })
        .scrollIntoViewIfNeeded();
      await shoot(
        page,
        shots,
        `dock-shots-short-${engine}-light-${SHORT_LANDSCAPE.width}`,
      );
      const opened = await opensFullSize(page, SHOTS[1]?.name ?? "");
      expect(opened.larger).toBe(true);
      await opened.close();
      expect(api.answers).toEqual([]);
    }, 120_000);

    /*
     * AN APP'S ACTION HAS ONE NAME EVERYWHERE: the step line in chat, the dock and the card say the
     * same words, the tool's own title, or its name in words, on the app's added name. FOUND IN THE
     * END-TO-END RUN ON STAGING (1 Jan 2027): the step read "Post message on E2E Chat" while the card
     * and the dock read "post message on e2e chat", the raw tool name and the app's key.
     */
    const E2E_CHAT = { id: "e2e-chat", title: "E2E Chat" };
    const POSTING = {
      id: "post",
      toolCallId: "call-post",
      name: "mcp__e2e-chat__post_message",
      words: "Post message on E2E Chat",
    };
    /** The conversation as the thread holds it: the person's ask, and the Bot's call waiting on them. */
    const asking = () => {
      server.scene().stored = [
        { id: "ask", role: "user", content: "Say hello in the E2E channel." },
        {
          id: "posting",
          role: "assistant",
          content: "",
          toolCalls: [
            {
              id: POSTING.toolCallId,
              type: "function",
              function: {
                name: POSTING.name,
                arguments: JSON.stringify({ text: "Hello" }),
              },
            },
          ],
        },
      ];
      const waiting = {
        id: POSTING.id,
        status: "pending",
        decision: null,
        result: null,
        createdAt: "2026-12-31T10:00:00.000Z",
        decidedAt: null,
        consumedAt: null,
        completedAt: null,
        action: {
          botId: BOT_ID,
          toolRef: "e2e-chat/post_message",
          effect: "write",
          scope: "e2e-chat",
          threadId: "launch-thread",
          toolCallId: POSTING.toolCallId,
          args: { text: "Hello" },
          target: {},
          // As the server keeps it: no title from this tool, and the app by its added name.
          appTitle: E2E_CHAT.title,
          policy: {
            behaviour: "ask",
            source: "safety",
            reason: "Sending something to other people asks you first.",
            kind: "sending",
          },
        },
        allowedDecisions: ["allow_once", "deny"],
      };
      api.apps = [E2E_CHAT];
      api.approvals = [waiting];
      api.requests = [
        request({
          id: POSTING.id,
          kind: "approval",
          // The server heads the request as the card does (`approvalTitle`).
          subject: POSTING.words,
          message: "Sending something to other people asks you first.",
          allowedDecisions: ["allow_once", "deny"],
          toolCallId: POSTING.toolCallId,
          source: { kind: "approval", id: POSTING.id },
          approval: waiting,
        }),
      ];
    };
    /**
     * The step line in chat, opened: "Used E2E Chat", and its row the action in the same words,
     * "Post message", beside the app's logo, which names the app (app-step-rows.test.tsx).
     */
    async function stepSays(page: Page) {
      const line = page.getByText("Used E2E Chat", { exact: true }).first();
      await line.waitFor({ timeout: 20_000 });
      const steps = page.getByRole("list", { name: "Tool steps" }).first();
      if (!(await steps.isVisible())) await line.click();
      const row = steps.getByText("Post message", { exact: true }).first();
      await row.waitFor({ timeout: 15_000 });
      return row;
    }

    for (const theme of ["light", "dark"] as const)
      for (const window of [LAPTOP, PHONE])
        test(`an app's action reads the same on its step, the dock and the card, ${theme}, ${window.width}px, in ${engine}`, async () => {
          asking();
          const page = await open(engine, window, theme, window === PHONE);
          await docked(page);
          await expectSettled(() => heading(page).textContent()).toBe(
            POSTING.words,
          );
          // The step says the same action on the same app: its row, under "Used E2E Chat".
          await stepSays(page);
          await styleConversation(page);
          await shoot(
            page,
            shots,
            `tool-title-dock-${engine}-${theme}-${window.width}`,
          );
          await page.close();

          // Where no dock is drawn, the card in the conversation says the same words.
          api.dock = false;
          const carded = await open(engine, window, theme, window === PHONE);
          const card = carded.getByRole("region", {
            name: "Waiting for your approval",
          });
          await card.waitFor({ timeout: 20_000 });
          await styleConversation(carded);
          await expectSettled(
            async () =>
              (await card.getByText(POSTING.words, { exact: true }).count()) >
              0,
          ).toBe(true);
          await expectSettled(() =>
            card.getByText(/post message on e2e chat/).count(),
          ).toBe(0);
          await stepSays(carded);
          await shoot(
            carded,
            shots,
            `tool-title-card-${engine}-${theme}-${window.width}`,
          );
          expect(api.answers).toEqual([]);
        }, 120_000);

    test(`folds itself in a short landscape window, in ${engine}`, async () => {
      api.requests = [approval("invite", "Send the invite to Sam")];
      /*
       * A phone on its side, 390px tall: under the dock's 500px by the window's own height, with no
       * mark set by hand. It was read from the phone shell's `data-short` (under 360px), so it never
       * folded here; a mark set by hand hid that, and WebKit's shell put the real one back.
       */
      const page = await open(engine, SHORT_LANDSCAPE, "light", true);
      await docked(page);
      const folded = () =>
        dock(page).evaluate((element) => element.hasAttribute("data-folded"));
      await expectSettled(folded).toBe(true);
      await dock(page).getByRole("button", { expanded: false }).waitFor();
      await shoot(
        page,
        shots,
        `dock-short-${engine}-light-${SHORT_LANDSCAPE.width}`,
      );
      // Taller again: the fold it made itself opens by itself.
      await page.setViewportSize({ width: SHORT_LANDSCAPE.width, height: 700 });
      await expectSettled(folded).toBe(false);
    }, 90_000);

    test(`folds for the phone's keyboard, never over a reply, and opens again after it, in ${engine}`, async () => {
      api.requests = [
        request({ id: "one", subject: "First question?" }),
        request({ id: "two", subject: "Second question?" }),
      ];
      const page = await open(engine, PHONE, "light", true);
      await docked(page);
      const folded = () =>
        dock(page).evaluate((element) => element.hasAttribute("data-folded"));
      // What the phone shell marks on the page while the keyboard is up.
      const keyboard = (up: boolean) =>
        page.evaluate((on) => {
          if (on) document.documentElement.setAttribute("data-typing", "");
          else document.documentElement.removeAttribute("data-typing");
        }, up);

      await keyboard(true);
      await expectSettled(folded).toBe(true);
      await keyboard(false);
      await expectSettled(folded).toBe(false);

      // A reply being written stays open under the keyboard.
      await dock(page).getByRole("button", { name: "Write a reply" }).click();
      await keyboard(true);
      // The keyboard's fold is drawn by the next frame, as the first one above was.
      await page.evaluate(
        () =>
          new Promise((done) =>
            requestAnimationFrame(() => requestAnimationFrame(done)),
          ),
      );
      expect(await folded()).toBe(false);
      await replying(page).waitFor();
    }, 90_000);

    for (const theme of ["light", "dark"] as const) {
      test(`a card a Bot drew, and a Bot's own pause, show what they ask and a way to answer, ${theme}, in ${engine}`, async () => {
        // Found on staging: both read "Waiting for your answer" with a button that did nothing.
        api.requests = [
          request({
            id: "refund",
            answeredIn: "conversation",
            canAnswer: false,
            subject: "Refund the customer?",
            message: "The customer was charged twice.",
            options: ["Refund", "Decline"],
            toolCallId: "call-refund",
            conversationId: "conversation-elsewhere",
            source: { kind: "card", id: "thread:call-refund" },
          }),
          request({
            id: "migrate",
            answeredIn: "conversation",
            canAnswer: false,
            subject: "Go ahead with the migration?",
            interruptId: "interrupt-migrate",
            source: { kind: "interrupt", id: "thread:run:interrupt-migrate" },
          }),
        ];
        for (const window of [WIDE, PHONE]) {
          const page = await open(engine, window, theme, window === PHONE);
          await docked(page);
          // The newest first: the Bot's own pause, here, answered by a reply.
          await expectSettled(() => heading(page).textContent()).toBe(
            "Go ahead with the migration?",
          );
          await shoot(
            page,
            shots,
            `dock-interrupt-${engine}-${theme}-${window.width}`,
          );
          await dock(page)
            .getByRole("button", { name: "Write a reply" })
            .click();
          await replying(page).waitFor();
          expect(await placeholderOf(page)).toMatchObject({
            text: "Write your answer",
            oneLine: true,
            inside: true,
          });
          await dock(page)
            .getByRole("button", { name: "Close and keep draft" })
            .click();
          // The card drawn in another conversation: what it asks, and the way to it.
          await dock(page)
            .getByRole("button", { name: "Next request" })
            .click();
          await expectSettled(() => heading(page).textContent()).toBe(
            "Refund the customer?",
          );
          await dock(page)
            .getByText("The customer was charged twice.")
            .waitFor();
          await styleConversation(page);
          await shoot(
            page,
            shots,
            `dock-card-${engine}-${theme}-${window.width}`,
          );
          await dock(page)
            .getByRole("button", { name: "Open conversation" })
            .click();
          await page.waitForURL(/\/channel\/conversation-elsewhere/);
          await page.close();
        }
      }, 150_000);

      test(`measures as the design does, laptop and phone, ${theme}, in ${engine}`, async () => {
        api.requests = [
          request({
            id: "drafts",
            subject: "Include drafts?",
            options: ["Yes", "No"],
          }),
          approval("invite", "Send the invite to Sam"),
        ];
        // approval: the dock 12/21/7, its top row 32 tall, Allow 36 tall at 13.44px/570, 3px corners.
        const laptop = await open(engine, LAPTOP, theme);
        await docked(laptop);
        await expectSettled(() => heading(laptop).textContent()).toBe(
          "Send the invite to Sam",
        );
        await shoot(
          laptop,
          shots,
          `dock-approval-${engine}-${theme}-${LAPTOP.width}`,
        );
        expect((await measured(laptop, ".request-dock")).padding).toBe(
          "12px 21px 7px 21px",
        );
        expect((await measured(laptop, ".request-dock .rd-top")).height).toBe(
          32,
        );
        const allow = await measured(laptop, ".request-dock .rd-primary");
        expect(allow).toMatchObject({
          height: 36,
          padding: "8px 15px 8px 15px",
          font: "13.44px/570",
          radius: "3px",
        });
        // Allow once is in the finish of the Bot that asks: its card names one, and the fill is it.
        expect(
          await laptop
            .locator(".request-dock .rd-primary")
            .evaluate((button) => {
              const card = button.closest("[data-finish]");
              const probe = document.createElement("i");
              probe.style.background = "var(--bot-action)";
              card?.append(probe);
              const finish = getComputedStyle(probe).backgroundColor;
              probe.remove();
              const scheme = getComputedStyle(document.body).color;
              return {
                finish: card?.getAttribute("data-finish") ?? null,
                fill: getComputedStyle(button).backgroundColor === finish,
                ownColour: finish !== scheme,
              };
            }),
        ).toMatchObject({ fill: true, ownColour: true });
        // requestList: rows 32 tall at 13.5px/455.
        await dock(laptop)
          .getByRole("button", { name: /show all requests/ })
          .click();
        const row = await measured(laptop, ".request-dock .rd-row");
        expect(row).toMatchObject({ height: 32, font: "13.5px/455" });
        await shoot(
          laptop,
          shots,
          `dock-list-${engine}-${theme}-${LAPTOP.width}`,
        );
        // separate: a question's choices 34 tall at 13px/550, 7px 13px.
        await dock(laptop).locator('[data-select-request="drafts"]').click();
        // Its choices are new on the page: style them as the app's build would, from their classes.
        await dock(laptop)
          .locator('[data-kind="question"] .rd-choices [data-slot="button"]')
          .first()
          .waitFor();
        await styleConversation(laptop);
        const choice = await measured(
          laptop,
          '.request-dock [data-kind="question"] .rd-choices button',
        );
        expect(choice).toMatchObject({
          height: 34,
          padding: "7px 13px 7px 13px",
          font: "13px/550",
        });
        // collapsed: one line, 6px above and below.
        await dock(laptop)
          .getByRole("button", { name: /^Minimize/ })
          .click();
        expect((await measured(laptop, ".request-dock")).padding).toBe(
          "6px 21px 6px 21px",
        );
        await shoot(
          laptop,
          shots,
          `dock-collapsed-${engine}-${theme}-${LAPTOP.width}`,
        );

        // On a phone: 10/16/4, a 44px top row, and every answer 44px tall.
        const phone = await open(engine, PHONE, theme, true);
        await docked(phone);
        await expectSettled(() => heading(phone).textContent()).toBe(
          "Send the invite to Sam",
        );
        await shoot(
          phone,
          shots,
          `dock-approval-${engine}-${theme}-${PHONE.width}`,
        );
        expect((await measured(phone, ".request-dock")).padding).toBe(
          "10px 16px 4px 16px",
        );
        expect((await measured(phone, ".request-dock .rd-top")).height).toBe(
          44,
        );
        const small = [];
        for (const target of await dock(phone).getByRole("button").all()) {
          const size = await steadyBox(target);
          if (size && (size.height < 44 || size.width < 44))
            small.push(
              `${(await target.getAttribute("aria-label")) ?? (await target.innerText())}: ${size.width}x${size.height}`,
            );
        }
        expect(small).toEqual([]);
        // The message box's placeholder: one line inside its row, never wrapped under it and cut off;
        // the design's short "Message…" in a row too narrow for its own words, and back again.
        // Its own words are the box's name, said as a placeholder: found by the name, not by the words.
        const own = await placeholderOf(phone);
        const name = await box(phone).getAttribute("aria-label");
        expect(name).toStartWith("Message");
        expect(own).toEqual({
          text: `${name}…`,
          oneLine: true,
          inside: true,
          cut: false,
        });
        // A box whose row is just too narrow for its own words on one line.
        await phone
          .locator('form[data-slot="composer"]')
          .evaluate((form, text) => {
            const editor = form.querySelector<HTMLElement>(
              ".prompt-area-editor",
            );
            const pen = document.createElement("canvas").getContext("2d");
            if (!editor || !pen) return;
            const style = getComputedStyle(editor);
            pen.font = `${style.fontStyle} ${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
            const words = pen.measureText(text).width;
            const sized = form as HTMLElement;
            sized.style.width = `${sized.offsetWidth - (editor.clientWidth - words) - 4}px`;
          }, own.text ?? "");
        await expectSettled(async () => (await placeholderOf(phone)).text).toBe(
          "Message…",
        );
        expect(await placeholderOf(phone)).toMatchObject({
          oneLine: true,
          inside: true,
          cut: false,
        });
        await phone.locator('form[data-slot="composer"]').evaluate((form) => {
          (form as HTMLElement).style.width = "";
        });
        await expectSettled(async () => (await placeholderOf(phone)).text).toBe(
          own.text,
        );
        // reply: 9/16/11 on a phone.
        await dock(phone).getByRole("button", { name: "Next request" }).click();
        await dock(phone)
          .getByRole("button", { name: "Write a reply" })
          .click();
        expect((await measured(phone, ".request-dock")).padding).toBe(
          "9px 16px 11px 16px",
        );
        await shoot(
          phone,
          shots,
          `dock-reply-${engine}-${theme}-${PHONE.width}`,
        );
      }, 150_000);
    }
  }
});
