import { afterAll, beforeAll, beforeEach, describe, expect } from "bun:test";
import type { Browser, Page } from "playwright-core";
import { atTestEnd } from "../../tests/support/wait-until";
import { launchBrowserEngines } from "./browser-engines";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";
import {
  BOT,
  BOT_ID,
  box,
  CONVERSATION,
  type ConversationServer,
  shoot,
  startConversationServer,
  styleConversation,
} from "./conversation-browser-scene";
import { setDefaultTimeout, test } from "./renderer-crash";

setDefaultTimeout(60_000);

/**
 * A TALL CARD IN THE DECISION DOCK KEEPS ITS ANSWERS IN VIEW, IN A REAL BROWSER.
 *
 * The dock's card scrolls inside a box of bounded height above the pager (Later, Take over, the
 * count). A card taller than that box (a "stop everything" over many jobs, a long question, a file a
 * Bot asks for with a long reason) once left Allow and Deny, or the question's answers and Write a
 * reply, below the box's fold, behind the pager: on a phone the main action couldn't be seen without
 * scrolling inside the card. Every answer control of every kind of card stays whole inside the box's
 * visible area, above the pager and the message box, and is the element a press at its centre reaches,
 * at a phone's size and a laptop's, light and dark. Each card is checked to really overflow its box,
 * so a card that happens to fit can't pass for one that is held.
 *
 *   OPENBOT_APP_BROWSER=1 bun test app/tests/dock-fit-browser.test.tsx
 *
 * OPENBOT_APP_ENGINES=chromium,webkit adds WebKit; OPENBOT_APP_SHOTS=<dir> saves each state.
 */
const asked = process.env.OPENBOT_APP_BROWSER === "1";
const shots = process.env.OPENBOT_APP_SHOTS;
const engines = (process.env.OPENBOT_APP_ENGINES ?? "chromium")
  .split(",")
  .map((engine) => engine.trim());

const PHONE = { width: 390, height: 844 };
const LAPTOP = { width: 1440, height: 900 };

const ORG = "/api/v2/organizations/default";
const REQUESTS = `${ORG}/people/me/requests`;

type Request = Record<string, unknown> & { id: string; state: string };

function request(over: Partial<Request> & { id: string }): Request {
  const at = "2026-12-31T10:00:00.000Z";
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
    source: { kind: over.kind ?? "question", id: over.id },
    job: null,
    later: null,
    receipt: null,
    ...over,
  };
}

/** The jobs a "stop everything" names: more than any dock's box holds. */
const JOBS = [
  "Review the signup flow",
  "Check the billing emails",
  "Write up the launch notes",
  "Draft the Q4 board report",
  "Compare the pricing pages",
  "Tidy the onboarding checklist",
].map((title, at) => ({ taskId: `task-${at + 1}`, title }));

/** "Stop everything" over six jobs, as the server asks it: the tool's preview in the approval's target. */
function stopAll(): Request {
  const id = "stop-all";
  const before = Object.fromEntries(JOBS.map((job) => [job.taskId, "at_work"]));
  const action = {
    botId: BOT_ID,
    toolRef: "openbot-settings/stop_jobs",
    effect: "write",
    scope: "openbot-settings",
    threadId: `thread-${id}`,
    toolCallId: `call-${id}`,
    args: { tasks: JOBS.map((job) => job.taskId) },
    target: {
      serverId: "openbot-settings",
      toolName: "stop_jobs",
      effect: "write",
      change: {
        before,
        after: Object.fromEntries(JOBS.map((job) => [job.taskId, "stopped"])),
        pins: { tasks: JOBS.map((job) => job.taskId) },
        summary: `Stop ${JOBS.length} jobs in this conversation. Work they already finished stays done`,
        changes: JOBS.map((job) => ({
          label: job.title,
          before: "Working",
          after: "Stopped",
        })),
      },
    },
    policy: {
      behaviour: "ask",
      source: "safety",
      reason: "This stops several jobs at once, so it asks you every time.",
      closed: false,
    },
  };
  return request({
    id,
    kind: "approval",
    subject: `Stop ${JOBS.length} jobs in this conversation`,
    message: "This stops several jobs at once, so it asks you every time.",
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

const LONG_WHY = [
  "The launch review covers the signup flow, the billing emails, the onboarding checklist and the pricing pages.",
  "Drafts are still changing, and two of them were opened by people outside the launch group, so counting them could double the findings.",
  "Leaving them out keeps the review to what is ready, but the drafts hold the fixes for the two checkout bugs from last week.",
  "Whichever you choose, the review notes which pull requests it left out and why, so nothing is lost.",
  // Long enough to overflow the dock's box in a laptop's wide column too.
  ...[
    "signup copy",
    "billing retries",
    "checkout totals",
    "pricing table",
    "onboarding steps",
    "invoice emails",
    "refund flow",
    "tax rounding",
  ].map(
    (area, at) =>
      `Draft ${at + 1} changes the ${area}: it is still under review, has open comments from the launch group, and would add findings that may change before launch day.`,
  ),
].join(" ");

/** A question with a long reason and several answers. */
const longQuestion = () =>
  request({
    id: "long-question",
    subject: "Include draft pull requests in the launch review?",
    message: LONG_WHY,
    options: ["Include drafts", "Leave drafts out", "Only the checkout fixes"],
  });

/** A Bot asking for a file, with a long reason: answered with Add a source or a reply. */
const fileAsk = () =>
  request({
    id: "file-ask",
    subject: "Add the Q4 pricing sheet",
    message: LONG_WHY,
    question: {
      question: "Add the Q4 pricing sheet",
      wants: "file",
    },
  });

const CARDS = [
  { name: "stop-all", make: stopAll, ready: '[data-stop-jobs="waiting"]' },
  { name: "question", make: longQuestion, ready: null },
  { name: "file", make: fileAsk, ready: null },
] as const;

const api = { requests: [] as Request[] };

const json = (body: unknown, status = 200) =>
  Response.json(body, {
    status,
    headers: { "cache-control": "private, no-store" },
  });

/** The requests API and the deployment, as the server answers them; anything else is the scene's. */
async function answered(
  incoming: globalThis.Request,
): Promise<Response | undefined> {
  const path = new URL(incoming.url).pathname;
  if (path === `${ORG}/deployment`)
    return json({
      generativeUi: true,
      selfHostBanner: false,
      localEvaluation: false,
      edition: "team",
      authProviders: [],
      ssoConfigured: false,
      ssoRequired: false,
      redesign: true,
      requests: true,
    });
  if (path === `${ORG}/bots`) return json({ bots: [BOT], nextCursor: null });
  if (path === `${ORG}/bots/${BOT_ID}`) return json({ bot: BOT });
  if (path === `${ORG}/people/me/approvals`)
    return json({ approvals: [], nextCursor: null });
  if (path === `${ORG}/people/me/questions`)
    return json({ questions: [], nextCursor: null });
  if (path === REQUESTS) {
    const open = api.requests.filter((one) => one.state === "open");
    return json({
      requests: open,
      counts: { open: open.length, later: 0 },
      nextCursor: null,
    });
  }
  const one = path.match(/\/requests\/([^/]+)$/);
  if (one && path.startsWith(REQUESTS)) {
    const found = api.requests.find((each) => each.id === one[1]);
    return found
      ? json(found)
      : json({ title: "No such request.", status: 404 }, 404);
  }
  return undefined;
}

let server: ConversationServer;
const browsers: [string, Browser][] = [];

beforeAll(async () => {
  if (!asked) return;
  server = await startConversationServer({ answer: "On it.", also: answered });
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
});

type Window = { width: number; height: number };

async function open(
  engine: string,
  window: Window,
  theme: "light" | "dark",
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
  await page.goto(`${server.origin}/channel/${CONVERSATION}?theme=${theme}`);
  await page.evaluate(() =>
    document.documentElement.setAttribute("data-redesign", ""),
  );
  await box(page).waitFor();
  return page;
}

const dock = (page: Page) =>
  page.getByRole("region", { name: "Pending requests" });

/**
 * Every answer control of the card shown, measured as drawn: whole inside the visible area of the box
 * the card scrolls in, above the pager and the message box, and reached by a press at its centre.
 * Also whether the card really overflows that box.
 */
const held = (page: Page) =>
  page.evaluate(() => {
    const region = document.querySelector('[aria-label="Pending requests"]');
    const card = region?.querySelector("article");
    if (!region || !card) return { found: false } as const;
    // The box the card scrolls in: its nearest ancestor that scrolls.
    let scroller: HTMLElement | null = card.parentElement;
    while (scroller && scroller !== region) {
      const overflow = getComputedStyle(scroller).overflowY;
      if (overflow === "auto" || overflow === "scroll") break;
      scroller = scroller.parentElement;
    }
    if (!scroller || scroller === region) return { found: false } as const;
    const room = scroller.getBoundingClientRect();
    // The pager below the box, and the message box below the dock: nothing may sit under either.
    const pager = [...region.querySelectorAll("button")]
      .filter((button) => !scroller.contains(button))
      .map((button) => button.getBoundingClientRect().top);
    const composer = document
      .querySelector('[contenteditable="true"][aria-label^="Message"]')
      ?.getBoundingClientRect().top;
    const floor = Math.min(
      room.bottom,
      ...pager,
      composer ?? Number.POSITIVE_INFINITY,
      window.innerHeight,
    );
    const answers = [
      ...card.querySelectorAll<HTMLElement>(
        '[role="group"] button, fieldset button, [data-slot="questionnaire-actions"] button',
      ),
    ];
    return {
      found: true,
      // More than the room holds: the box itself, or a part of the card inside it, scrolls.
      overflows: [
        scroller,
        ...scroller.querySelectorAll<HTMLElement>("*"),
      ].some(
        (element) =>
          ["auto", "scroll"].includes(getComputedStyle(element).overflowY) &&
          element.scrollHeight > element.clientHeight + 1,
      ),
      answers: answers.map((button) => {
        const at = button.getBoundingClientRect();
        const hit = document.elementFromPoint(
          at.left + at.width / 2,
          at.top + at.height / 2,
        );
        // Whole inside every box that scrolls around it, not only the dock's: none has it out of view.
        let shownInAll = true;
        for (
          let around = button.parentElement;
          around && around !== scroller;
          around = around.parentElement
        ) {
          if (!["auto", "scroll"].includes(getComputedStyle(around).overflowY))
            continue;
          const box = around.getBoundingClientRect();
          if (at.top < box.top - 0.5 || at.bottom > box.bottom + 0.5)
            shownInAll = false;
        }
        return {
          name:
            button.getAttribute("aria-label") ??
            button.textContent?.trim() ??
            "",
          inside:
            shownInAll &&
            at.width > 0 &&
            at.height > 0 &&
            at.top >= room.top - 0.5 &&
            at.bottom <= floor + 0.5 &&
            at.left >= room.left - 0.5 &&
            at.right <= room.right + 0.5,
          reached: hit !== null && button.contains(hit),
        };
      }),
    } as const;
  });

describe.skipIf(!asked)("a tall card in the dock", () => {
  for (const engine of engines)
    for (const window of [PHONE, LAPTOP])
      for (const theme of ["light", "dark"] as const)
        test(`keeps every answer in view, in ${engine} at ${window.width}x${window.height}, ${theme}`, async () => {
          // Every card is drawn and measured first, then held to the rule, so each says how it stands.
          const measures: {
            card: string;
            seen: Awaited<ReturnType<typeof held>>;
          }[] = [];
          for (const card of CARDS) {
            api.requests = [card.make()];
            const page = await open(engine, window, theme);
            await dock(page).waitFor({ timeout: 20_000 });
            if (card.ready)
              await dock(page).locator(card.ready).waitFor({ timeout: 20_000 });
            await dock(page)
              .getByRole("heading", { level: 3 })
              .waitFor({ timeout: 20_000 });
            await styleConversation(page);
            await shoot(
              page,
              shots,
              `dock-fit-${card.name}-${engine}-${theme}-${window.width}`,
            );
            measures.push({ card: card.name, seen: await held(page) });
            await page.close();
          }
          for (const { card, seen } of measures) {
            expect({ card, found: seen.found }).toEqual({ card, found: true });
            if (!seen.found) continue;
            // Only a card taller than its box says anything here.
            expect({ card, overflows: seen.overflows }).toEqual({
              card,
              overflows: true,
            });
            expect(seen.answers.length).toBeGreaterThan(0);
            for (const answer of seen.answers)
              expect({ card, ...answer }).toEqual({
                card,
                name: answer.name,
                inside: true,
                reached: true,
              });
          }
        });
});
