import { afterAll, beforeAll, beforeEach, describe, expect } from "bun:test";
import type { Browser, Page } from "playwright-core";
import { expectSettled } from "../../tests/support/settled-read";
import { atTestEnd } from "../../tests/support/wait-until";
import {
  ONBOARDING_ADVANCE_PATH,
  ONBOARDING_COMPLETE_PATH,
} from "./accounts-api";
import { DEPLOYMENT_PATH } from "./admin-settings-api";
import { launchBrowserEngines } from "./browser-engines";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";
import {
  type ConversationServer,
  shoot,
  startConversationServer,
  styleConversation,
} from "./conversation-browser-scene";
import {
  GENERAL_ASSISTANT,
  ONBOARDING_EVENTS_PATH,
  type OnboardingServer,
  type OnboardingSetup,
  serveOnboarding,
} from "./onboarding-api";
import { setDefaultTimeout, test } from "./renderer-crash";

// A walk through every step, each drawn and saved twice, takes longer than one screen.
setDefaultTimeout(90_000);

/**
 * THE FIRST VISIT IN THE NEW DESIGN, IN A REAL BROWSER: the app's own signed-in gate and onboarding
 * route, with the server offering the new design (`redesign`).
 *
 * - Welcome is drawn to the design's measures ("Simulation · First visit": the card 884 by 632 over
 *   the tinted page, the OpenBot side at 38%, the step's bars, heading and button where the design
 *   puts them), at a computer (1440 by 900) and on a phone (390 by 844, the card the whole screen),
 *   in light and dark. The Bots on it are the ones the server lists, in their saved finishes.
 * - The gates hold under the new design: a deep link while signed out goes to sign-in and keeps
 *   where it was headed, with no card drawn; somebody who finished onboarding and opens it goes
 *   where they were headed; somebody who hasn't, sent by a deep link, gets the card and keeps the link.
 * - The design's close (the X at the header's right, "Close setup") finishes setup from any step and
 *   lands on Home, which a reload keeps; on the first task it sends nothing. There is none on the
 *   terms. A name still to give is kept from the sign-in (or the email). Where OpenBot Cloud waits
 *   for an AI, it finishes setup but for Your AI, which has none. Sign out is at the card's foot.
 *
 * The server is onboarding's own fake (onboarding-api.ts), answering at the API's address.
 *
 *   OPENBOT_APP_BROWSER=1 bun test app/tests/first-visit-browser.test.tsx
 *
 * With OPENBOT_APP_SHOTS=<dir>: first-visit-welcome-<engine>-<theme>-<width>.png, and the About step.
 */
const asked = process.env.OPENBOT_APP_BROWSER === "1";
const shots = process.env.OPENBOT_APP_SHOTS;

const DESKTOP = { width: 1440, height: 900 };
const PHONE = { width: 390, height: 844 };
type Theme = "light" | "dark";
type Size = typeof DESKTOP;

/** Three Bots the server lists for the person, each with a finish saved on it. */
const BOTS = [
  { ...GENERAL_ASSISTANT, finish: "cobalt" },
  {
    ...GENERAL_ASSISTANT,
    id: "research",
    name: "Research desk",
    avatarSeed: "research-desk",
    packageBotId: null,
    builtIn: false,
    finish: "ruby",
  },
  {
    ...GENERAL_ASSISTANT,
    id: "launch",
    name: "Launch notes",
    avatarSeed: "launch-notes",
    packageBotId: null,
    builtIn: false,
    finish: "citron",
  },
  {
    ...GENERAL_ASSISTANT,
    id: "travel",
    name: "Travel desk",
    avatarSeed: "travel-desk",
    packageBotId: null,
    builtIn: false,
  },
];

const original = globalThis.fetch;
/** Onboarding's fake server, as `serveOnboarding` answers in this process. */
let fake: typeof fetch = original;
let signedIn = true;

function serve(
  setup: OnboardingSetup,
  overrides: Parameters<typeof serveOnboarding>[1] = {},
): OnboardingServer {
  const api = serveOnboarding(setup, {
    organizationName: "Northwind",
    bots: BOTS,
    ...overrides,
  });
  fake = globalThis.fetch;
  globalThis.fetch = original;
  return api;
}

/**
 * Whatever the app asked the server to do beyond setup's own saves: a first message sent, a
 * conversation started. Reads go unsaid.
 */
const beyondSetup = (api: OnboardingServer) =>
  api.requests.filter(
    (request) =>
      !request.startsWith("GET ") &&
      ![
        `POST ${ONBOARDING_COMPLETE_PATH}`,
        `POST ${ONBOARDING_ADVANCE_PATH}`,
        `POST ${ONBOARDING_EVENTS_PATH}`,
      ].includes(request),
  );

/** The API, as the fake answers it, with the new design offered and nobody signed in when so. */
async function also(request: Request): Promise<Response | undefined> {
  const url = new URL(request.url);
  const path = url.pathname;
  if (!signedIn && path !== DEPLOYMENT_PATH)
    return Response.json(
      { status: 401, code: "UNAUTHENTICATED", detail: "Sign in to OpenBot." },
      { status: 401, headers: { "content-type": "application/problem+json" } },
    );
  const body =
    request.method === "GET" || request.method === "HEAD"
      ? undefined
      : await request.text();
  const answered = await fake(`${path}${url.search}`, {
    method: request.method,
    headers: request.headers,
    body,
  });
  // A sign-out the server answered ends the session, as the real one does.
  if (path === "/api/auth/sign-out" && answered.ok) signedIn = false;
  if (path !== DEPLOYMENT_PATH) return answered;
  // The new design, offered to the person signed in.
  return Response.json({ ...(await answered.json()), redesign: true });
}

let server: ConversationServer;
const browsers: [string, Browser][] = [];

beforeAll(async () => {
  if (!asked) return;
  server = await startConversationServer({
    answer: "",
    fixture: "first-visit.fixture.tsx",
    also,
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
  globalThis.fetch = original;
}, BROWSER_TEARDOWN_MS);

beforeEach(() => {
  signedIn = true;
  fake = original;
});

async function open(
  engine: string,
  path: string,
  { theme = "light", size = DESKTOP }: { theme?: Theme; size?: Size } = {},
): Promise<Page> {
  const browser = browsers.find(([name]) => name === engine)?.[1];
  if (!browser) throw new Error(`no ${engine}`);
  const page = await browser.newPage({
    viewport: size,
    colorScheme: theme,
    reducedMotion: "reduce",
  });
  atTestEnd(() => page.close());
  page.on("pageerror", (error) => console.error(error));
  await page.goto(`${server.origin}${path}`);
  return page;
}

/** Each part of the card, where it is drawn and how, once the page is styled and still. */
async function measured(page: Page) {
  await styleConversation(page);
  return page.evaluate(() => {
    const box = (selector: string) => {
      const found = document.querySelector(selector);
      if (!found) return null;
      const { x, y, width, height, right, bottom } =
        found.getBoundingClientRect();
      return { x, y, width, height, right, bottom };
    };
    const style = (selector: string) => {
      const found = document.querySelector(selector);
      return found ? getComputedStyle(found) : null;
    };
    const card = style("[data-first-visit]");
    const heading = style("#first-visit-heading");
    const preview = style("[data-first-visit-preview]");
    const backdrop = style("[data-first-visit-backdrop]");
    const orbs = [
      ...document.querySelectorAll("[data-first-visit-bots] .bot-orb"),
    ]
      .map((orb) => orb.getBoundingClientRect())
      .map(({ x, width }) => ({ x, width }));
    return {
      redesign: document.documentElement.hasAttribute("data-redesign"),
      finish: document
        .querySelector("[data-first-visit]")
        ?.getAttribute("data-finish"),
      card: box("[data-first-visit]"),
      cardStyle: card && {
        background: card.backgroundColor,
        radius: card.borderTopLeftRadius,
        shadow: card.boxShadow,
      },
      preview:
        preview?.display === "none" ? null : box("[data-first-visit-preview]"),
      backdrop: backdrop && {
        display: backdrop.display,
        background: backdrop.backgroundColor,
      },
      // The design's blur over the app, and what it blurs.
      blur: backdrop?.backdropFilter ?? null,
      behind: (() => {
        const found = document.querySelector("[data-first-visit-behind]");
        if (!found || getComputedStyle(found).display === "none") return null;
        const { width, height } = found.getBoundingClientRect();
        return {
          width,
          height,
          hidden: found.getAttribute("aria-hidden"),
          inert: found.hasAttribute("inert"),
          orbs: found.querySelectorAll(".bot-orb").length,
          // Nothing to press or read: no link, button, field or words.
          pressable: found.querySelectorAll("a, button, input, textarea")
            .length,
          words: (found.textContent ?? "").trim(),
        };
      })(),
      // A gate never draws the app's rails, nor anything standing for the app while it loads.
      rails: document.querySelectorAll(
        '[data-slot="sidebar"], .redesign-shell, .bot-rail, #chatListRail',
      ).length,
      placeholders: document.querySelectorAll(
        '[data-slot="skeleton"], .animate-pulse',
      ).length,
      // Setup's dashes: how many, which are reached, which is the step on screen, and what is said.
      steps: (() => {
        const bar = document.querySelector("[data-first-visit-steps]");
        if (!bar) return null;
        const dashes = [...bar.querySelectorAll("i")];
        const first = dashes[0]?.getBoundingClientRect();
        const second = dashes[1]?.getBoundingClientRect();
        return {
          role: bar.getAttribute("role"),
          now: bar.getAttribute("aria-valuenow"),
          max: bar.getAttribute("aria-valuemax"),
          text: bar.getAttribute("aria-valuetext"),
          count: dashes.length,
          reached: dashes.filter((dash) => dash.hasAttribute("data-reached"))
            .length,
          current: dashes.findIndex((dash) =>
            dash.hasAttribute("data-current"),
          ),
          width: first?.width,
          height: first?.height,
          gap: first && second ? second.x - first.right : undefined,
          ink: dashes[0] && getComputedStyle(dashes[0]).backgroundColor,
          rule:
            dashes.at(-1) &&
            getComputedStyle(dashes.at(-1) as Element).backgroundColor,
          radius: dashes[0] && getComputedStyle(dashes[0]).borderTopLeftRadius,
        };
      })(),
      heading: box("#first-visit-heading"),
      headingStyle: heading && {
        size: heading.fontSize,
        weight: heading.fontWeight,
      },
      bars: box(".fv-steps"),
      firstBar: box(".fv-steps i"),
      mini:
        style(".fv-mini")?.display === "none" ? null : box(".fv-mini .fv-logo"),
      next: box("[data-first-next]"),
      nextText: document.querySelector("[data-first-next]")?.textContent ?? "",
      signOut: box("[data-onboarding-sign-out]"),
      close: box("[data-first-visit-close]"),
      closeName:
        document
          .querySelector("[data-first-visit-close]")
          ?.getAttribute("aria-label") ?? null,
      fine: style(".fv-fine")?.fontSize ?? null,
      orbs,
      count:
        document.querySelector("[data-first-visit-bots] small")?.textContent ??
        "",
      countX: box("[data-first-visit-bots] small")?.x ?? null,
      sideways: document.documentElement.scrollWidth > innerWidth,
    };
  });
}

/** The step on screen, once one is. */
const stepNow = (page: Page) =>
  page.evaluate(
    () =>
      document
        .querySelector("[data-onboarding-step]")
        ?.getAttribute("data-onboarding-step") ?? "",
  );

/**
 * Onboarding from where it is to the first task, a step at a time: each drawn in the card where the
 * design puts it, saved at a computer and on a phone, then its way on pressed (OpenBot for
 * Business's Not now, after its calendar opened in the card). The steps seen, in order.
 */
async function walk(page: Page, engine: string, name: string) {
  const seen: string[] = [];
  await page.locator("[data-onboarding-step]").waitFor();
  for (let step = await stepNow(page); step !== "task"; ) {
    seen.push(step);
    const here = page.locator(`[data-onboarding-step="${step}"]`);
    await here.locator("[data-first-visit]").waitFor();
    // Every step after the first has Back, at the left of the card's header.
    if (seen.length > 1)
      await page.locator("[data-first-visit-back]").waitFor();
    const at = await measured(page);
    near(at.card?.x, 278);
    near(at.card?.y, 134);
    near(at.card?.width, 884);
    near(at.next?.right, 1117);
    near(at.next?.bottom, 732);
    expect(at.sideways).toBe(false);
    await shoot(page, shots, `first-visit-${step}-${engine}-${name}-1440`);
    await page.setViewportSize(PHONE);
    await shoot(page, shots, `first-visit-${step}-${engine}-${name}-390`);
    await page.setViewportSize(DESKTOP);
    if (step === "business") {
      await here.getByRole("button", { name: "Book a demo" }).click();
      await page.locator("[data-booking-panel]").waitFor();
      await shoot(page, shots, `first-visit-booking-${engine}-${name}-1440`);
      await page.getByRole("button", { name: "Not now" }).click();
    } else {
      const next = here.locator("[data-first-next]");
      await expectSettled(() => next.isEnabled()).toBe(true);
      await next.click();
    }
    await page.waitForFunction(
      (was) =>
        document
          .querySelector("[data-onboarding-step]")
          ?.getAttribute("data-onboarding-step") !== was,
      step,
    );
    step = await stepNow(page);
  }
  return seen;
}

/** Within a pixel, as the design measures. */
const near = (actual: number | undefined, wanted: number) =>
  expect(Math.abs((actual ?? Number.NaN) - wanted)).toBeLessThanOrEqual(1);

const PAPER = { light: "rgb(255, 255, 255)", dark: "rgb(23, 23, 25)" };
/** The design's ink and rule (`--ink`, `--rule`): a reached dash, and one still to come. */
const INK = { light: "rgb(16, 17, 22)", dark: "rgb(242, 242, 244)" };
const RULE = {
  light: "rgba(16, 17, 22, 0.1)",
  dark: "rgba(242, 242, 244, 0.13)",
};

type Measured = Awaited<ReturnType<typeof measured>>;

/**
 * Setup's dashes as the design draws them (`obSteps`) on the first step: one 3px dash per step, 5
 * apart across 114, the first, the step on screen, in ink and the rest in the rule's colour, read as
 * a progress bar at step 1.
 */
function dashesAreTheDesigns(at: Measured, theme: Theme) {
  const steps = at.steps;
  expect(steps).not.toBeNull();
  if (!steps) return;
  const count = Number(steps.max);
  expect(count).toBeGreaterThan(2);
  expect(steps.role).toBe("progressbar");
  expect(steps.now).toBe("1");
  expect(steps.text).toBe(`Step 1 of ${count}`);
  expect(steps.count).toBe(count);
  expect(steps.reached).toBe(1);
  expect(steps.current).toBe(0);
  near(steps.width, (114 - 5 * (count - 1)) / count);
  near(steps.height, 3);
  near(steps.gap, 5);
  expect(steps.radius).toBe("3px");
  expect(steps.ink).toBe(INK[theme]);
  expect(steps.rule).toBe(RULE[theme]);
}

/**
 * What the card sits over at a computer (`#firstVisit::backdrop`): a still picture of the app's
 * frame, the whole window, blurred 15px under the tint; the person's Bots as orbs on its rail, and
 * nothing to press or read. Never the app's rails, nor anything standing for the app while it loads.
 */
function behindIsTheFrame(at: Measured, bots = 4) {
  expect(at.blur).toBe("blur(15px)");
  expect(at.behind).toEqual({
    width: DESKTOP.width,
    height: DESKTOP.height,
    hidden: "true",
    inert: true,
    orbs: bots,
    pressable: 0,
    words: "",
  });
  expect(at.rails).toBe(0);
  expect(at.placeholders).toBe(0);
}

describe.skipIf(!asked)("the first visit in the new design", () => {
  for (const engine of (process.env.OPENBOT_APP_ENGINES ?? "chromium")
    .split(",")
    .map((name) => name.trim())) {
    for (const theme of ["light", "dark"] as const) {
      test(`${engine} ${theme}: Welcome at a computer is the design's card, with the server's Bots`, async () => {
        serve("company-member");
        const page = await open(engine, "/onboarding", { theme });
        await page.locator("#first-visit-heading").waitFor();
        await page.locator("[data-first-visit-bots]").waitFor();
        const at = await measured(page);
        expect(at.redesign).toBe(true);
        // The card: 884 by 632, centred in 1440 by 900, the design's corner, paper and shadow.
        near(at.card?.x, 278);
        near(at.card?.y, 134);
        near(at.card?.width, 884);
        near(at.card?.height, 632);
        expect(at.cardStyle).toEqual({
          background: PAPER[theme],
          radius: "3px",
          shadow: "rgba(0, 0, 0, 0.2) 0px 12px 80px 0px",
        });
        expect(at.backdrop).toEqual({
          display: "block",
          background: "rgba(16, 16, 24, 0.29)",
        });
        behindIsTheFrame(at);
        dashesAreTheDesigns(at, theme);
        // The OpenBot side, 38% of the card.
        near(at.preview?.x, 278);
        near(at.preview?.width, 336);
        // The step's bars, 114 wide, 19 in from the shell's edge, on the header's middle.
        near(at.bars?.x, 647);
        near(at.bars?.width, 114);
        near(at.firstBar?.height, 3);
        near((at.firstBar?.y ?? 0) + 1.5, 168);
        // The heading, 45 in, at 28px and 600.
        near(at.heading?.x, 659);
        expect(at.headingStyle).toEqual({ size: "28px", weight: "600" });
        // Get started, at the foot's right: 45 from the side, 34 from the foot, 44 tall.
        expect(at.nextText).toBe("Get started");
        near(at.next?.right, 1117);
        near(at.next?.bottom, 732);
        near(at.next?.height, 44);
        expect(at.fine).toBe("12.5px");
        // The design's close at the header's right: 44 square, 14 from the card's side, 12 from its top.
        expect(at.closeName).toBe("Close setup");
        near(at.close?.right, 1148);
        near(at.close?.y, 146);
        near(at.close?.width, 44);
        near(at.close?.height, 44);
        // Sign out at the card's foot, under the OpenBot side, on the line of Get started.
        near(at.signOut?.x, 294);
        near(at.signOut?.bottom, 732);
        // The Bots the server lists, the first three drawn 34 across and 2 apart, and how many.
        expect(at.orbs).toHaveLength(3);
        for (const orb of at.orbs) near(orb.width, 34);
        near(at.orbs[0]?.x, 659);
        near((at.orbs[1]?.x ?? 0) - (at.orbs[0]?.x ?? 0), 36);
        near(at.countX ?? undefined, 778);
        expect(at.count).toBe("4 Bots in this workspace");
        // The card wears the first Bot's saved finish, not its seed's.
        expect(at.finish).toBe("cobalt");
        expect(at.sideways).toBe(false);
        await shoot(page, shots, `first-visit-welcome-${engine}-${theme}-1440`);
      });

      test(`${engine} ${theme}: Welcome on a phone is the whole screen, the orb over its heading`, async () => {
        serve("company-member");
        const page = await open(engine, "/onboarding", { theme, size: PHONE });
        await page.locator("#first-visit-heading").waitFor();
        await page.locator("[data-first-visit-bots]").waitFor();
        const at = await measured(page);
        near(at.card?.x, 0);
        near(at.card?.y, 0);
        near(at.card?.width, 390);
        near(at.card?.height, 844);
        expect(at.cardStyle?.radius).toBe("3px");
        expect(at.preview).toBeNull();
        expect(at.backdrop?.display).toBe("none");
        // The card is the screen: nothing drawn behind it, the app's rails least of all.
        expect(at.behind).toBeNull();
        expect(at.rails).toBe(0);
        expect(at.placeholders).toBe(0);
        dashesAreTheDesigns(at, theme);
        // The orb above the heading, 22 in, 62 across.
        near(at.mini?.x, 22);
        near(at.mini?.width, 62);
        near(at.heading?.x, 22);
        expect(at.headingStyle).toEqual({ size: "26px", weight: "600" });
        near(at.bars?.x, 29);
        // Get started 22 from the side and 18 from the foot.
        near(at.next?.right, 368);
        near(at.next?.bottom, 826);
        near(at.next?.height, 44);
        expect(at.fine).toBe("12px");
        // The close at the header's right, 10 in; Sign out at the footer's left, on Get started's line.
        expect(at.closeName).toBe("Close setup");
        near(at.close?.right, 380);
        near(at.close?.width, 44);
        near(at.signOut?.x, 22);
        near(at.signOut?.bottom, 826);
        expect(at.orbs).toHaveLength(3);
        expect(at.sideways).toBe(false);
        await shoot(page, shots, `first-visit-welcome-${engine}-${theme}-390`);
      });
    }

    for (const [setup, theme] of [
      ["company-member", "light"],
      ["cloud-member", "dark"],
    ] as const) {
      test(`${engine} ${setup}: every step after Welcome keeps the card, with Back in its header and what is set up so far`, async () => {
        serve(setup);
        const page = await open(engine, "/onboarding", { theme });
        const seen = await walk(page, engine, `${setup}-${theme}`);
        expect(seen.length).toBeGreaterThan(2);
        // The walk ends on the first task, the card's last step, as the design's "Start your first task".
        await page
          .locator('[data-onboarding-step="task"] [data-first-visit]')
          .waitFor();
        await page.locator("[data-first-visit-back]").waitFor();
      });
    }

    for (const theme of ["light", "dark"] as const) {
      test(`${engine} ${theme}: the first task is the card's last step, with no app drawn behind it`, async () => {
        // A new account: one Bot, no conversations yet.
        serve("company-member", { bots: [BOTS[0]] });
        const page = await open(engine, "/onboarding?step=task", { theme });
        await page
          .locator('[data-onboarding-step="task"] [data-first-visit]')
          .waitFor();
        await page.locator("[data-first-task-choice]").first().waitFor();
        for (const size of [DESKTOP, PHONE]) {
          await page.setViewportSize(size);
          const at = await measured(page);
          const task = await page.evaluate(() => ({
            heading:
              document.querySelector("#first-visit-heading")?.textContent ?? "",
            // Anything standing for the app while it loads: a gate never draws the app's rails.
            placeholders: document.querySelectorAll('[data-slot="skeleton"]')
              .length,
            sidebars: document.querySelectorAll('[data-slot="sidebar"]').length,
            progress: [
              ...document.querySelectorAll('[role="progressbar"]'),
            ].map((bar) => [
              bar.getAttribute("aria-valuenow"),
              bar.getAttribute("aria-valuemax"),
            ]),
            picked: [
              ...document.querySelectorAll("[data-first-task-choice]"),
            ].map((row) => row.getAttribute("aria-pressed")),
            message:
              (
                document.querySelector(
                  "#first-task-message",
                ) as HTMLTextAreaElement | null
              )?.value ?? "",
            signOut: document.querySelectorAll("[data-onboarding-sign-out]")
              .length,
            // The first row's orb, words and tick, as the design lays a choice out.
            row: (() => {
              const row = document.querySelector("[data-first-task-choice]");
              const part = (selector: string) =>
                row?.querySelector(selector)?.getBoundingClientRect();
              const box = row?.getBoundingClientRect();
              return {
                x: box?.x,
                height: box?.height,
                orb: part(".bot-orb")?.x,
                orbWidth: part(".bot-orb")?.width,
                text: part(".fv-choice-text")?.x,
                mark: part(".fv-choice-mark")?.right,
                right: box?.right,
              };
            })(),
            messageHeight:
              document
                .querySelector("#first-task-message")
                ?.getBoundingClientRect().height ?? 0,
          }));
          expect(task.heading).toBe("Start your first task");
          expect(task.placeholders).toBe(0);
          expect(task.sidebars).toBe(0);
          // The last of setup's bars reached.
          expect(task.progress).toHaveLength(1);
          expect(task.progress[0]?.[0]).toBe(task.progress[0]?.[1]);
          // The first row picked, its task in the message.
          expect(task.picked[0]).toBe("true");
          expect(task.picked.slice(1).every((on) => on === "false")).toBe(true);
          expect(task.message.length).toBeGreaterThan(0);
          expect(at.nextText).toBe("Start task");
          expect(at.sideways).toBe(false);
          expect(task.signOut).toBe(1);
          if (size === DESKTOP) {
            near(at.card?.x, 278);
            near(at.card?.width, 884);
            near(at.next?.right, 1117);
            near(at.next?.bottom, 732);
            // The close at the header's right; Sign out at the card's foot, never out in the page.
            near(at.close?.right, 1148);
            near(at.close?.y, 146);
            near(at.signOut?.x, 294);
            near(at.signOut?.bottom, 732);
            // A row: 13 in, the 24 orb, 14 to the words, the 19 tick 13 from the right.
            near(task.row.orb, (task.row.x ?? 0) + 13);
            near(task.row.orbWidth, 24);
            near(task.row.text, (task.row.orb ?? 0) + 24 + 14);
            near(task.row.mark, (task.row.right ?? 0) - 13);
            expect(task.row.height ?? 0).toBeGreaterThanOrEqual(53);
            // The message two lines tall: 2 x 16 x 1.42, its 12 padding and 1 border each side.
            near(task.messageHeight, 71);
          } else {
            near(at.card?.width, 390);
            near(at.next?.right, 368);
            near(at.next?.bottom, 826);
            near(at.close?.right, 380);
            near(at.signOut?.x, 22);
            near(at.signOut?.bottom, 826);
          }
          await shoot(
            page,
            shots,
            `first-visit-task-${engine}-${theme}-${size.width}`,
          );
        }
      });
    }

    test(`${engine}: Start task finishes setup and hands off to the app's own address, which stays`, async () => {
      serve("company-member", { bots: [BOTS[0]] });
      const page = await open(engine, "/onboarding?step=task");
      await page.locator("[data-first-task-choice]").first().waitFor();
      // A row picked fills in the message; the message is what is sent.
      await page.locator("[data-first-task-choice]").nth(1).click();
      await expectSettled(() =>
        page
          .locator("[data-first-task-choice]")
          .nth(1)
          .getAttribute("aria-pressed"),
      ).toBe("true");
      await page.locator("[data-first-next]").click();
      await page.locator("[data-app-home]").waitFor();
      expect(new URL(page.url()).pathname).toBe("/");
      // Opening the app again lands in it: setup is done, nothing sends the person back.
      await page.goto(`${server.origin}/`);
      await page.locator("[data-app-home]").waitFor();
      expect(new URL(page.url()).pathname).toBe("/");
      await expectSettled(() =>
        page.locator("[data-first-visit]").count(),
      ).toBe(0);
    });

    for (const [theme, size] of [
      ["light", DESKTOP],
      ["dark", PHONE],
    ] as const) {
      test(`${engine} ${theme} ${size.width}: Close setup on the first task skips it: setup is done, nothing is sent, and Home stays`, async () => {
        const api = serve("company-member", { bots: [BOTS[0]] });
        const page = await open(engine, "/onboarding?step=task", {
          theme,
          size,
        });
        await page.locator("[data-first-task-choice]").first().waitFor();
        await page.getByRole("button", { name: "Close setup" }).click();
        await page.locator("[data-app-home]").waitFor();
        expect(new URL(page.url()).pathname).toBe("/");
        expect(api.completions).toBe(1);
        // Nothing beyond setup's own saves: no first message, no conversation started.
        expect(beyondSetup(api)).toEqual([]);
        await shoot(
          page,
          shots,
          `first-visit-closed-home-${engine}-${theme}-${size.width}`,
        );
        // Opening the app again lands in it: setup is done, nothing sends the person back.
        await page.reload();
        await page.locator("[data-app-home]").waitFor();
        expect(new URL(page.url()).pathname).toBe("/");
        await expectSettled(() =>
          page.locator("[data-first-visit]").count(),
        ).toBe(0);
        expect(beyondSetup(api)).toEqual([]);
      });
    }

    for (const [profile, kept] of [
      ["Maya Lopez", "Maya Lopez"],
      ["maya@example.com", "maya"],
    ] as const) {
      test(`${engine}: Close setup on About you, with no name chosen, keeps "${kept}" and Home stays`, async () => {
        // A name still to give: the sign-in's own, or only the email.
        const api = serve("company-member", {
          user: { needsName: true, name: profile },
        });
        const page = await open(engine, "/onboarding?step=about");
        await page.locator('[data-onboarding-step="about"]').waitFor();
        const at = await measured(page);
        // The close where the design draws it, on setup's first step as on every other.
        near(at.close?.right, 1148);
        near(at.close?.y, 146);
        await page.getByRole("button", { name: "Close setup" }).click();
        await page.locator("[data-app-home]").waitFor();
        expect(new URL(page.url()).pathname).toBe("/");
        expect(api.names).toEqual([kept]);
        expect(api.completions).toBe(1);
        await page.reload();
        await page.locator("[data-app-home]").waitFor();
        expect(new URL(page.url()).pathname).toBe("/");
      });
    }

    test(`${engine}: on OpenBot Cloud with no AI, About you has the close, which finishes setup but for Your AI; Sign out signs out`, async () => {
      const api = serve("cloud-owner");
      const page = await open(engine, "/onboarding");
      await page.locator('[data-onboarding-step="about"]').waitFor();
      const at = await measured(page);
      // The design's close, at its place, on setup's first step.
      expect(at.closeName).toBe("Close setup");
      near(at.close?.right, 1148);
      near(at.close?.y, 146);
      near(at.signOut?.x, 294);
      near(at.signOut?.bottom, 732);
      await shoot(page, shots, `first-visit-cloud-about-${engine}-light-1440`);
      await page.getByRole("button", { name: "Close setup" }).click();
      // Setup is done but for the one thing OpenBot can't run without: Your AI, its one step.
      await page.locator('[data-onboarding-step="ai"]').waitFor();
      await expectSettled(() =>
        new URL(page.url()).searchParams.get("step"),
      ).toBe("ai");
      expect(api.completions).toBe(1);
      // Your AI is where it holds: no close there, and no way on without an AI.
      await expectSettled(() =>
        page.locator("[data-first-visit-close]").count(),
      ).toBe(0);
      await shoot(page, shots, `first-visit-cloud-ai-${engine}-light-1440`);
      // A reload keeps them on it: not setup again, not the app without an AI.
      await page.reload();
      await page.locator('[data-onboarding-step="ai"]').waitFor();
      expect(new URL(page.url()).pathname).toBe("/onboarding");
      expect(api.completions).toBe(1);
      await page.getByRole("button", { name: "Sign out" }).click();
      await page.locator("[data-sign-in]").waitFor();
      expect(new URL(page.url()).pathname).toBe("/sign");
      expect(api.signOuts).toBe(1);
    });

    for (const theme of ["light", "dark"] as const) {
      test(`${engine} ${theme}: the terms on OpenBot Cloud are Welcome and the agreement, in the card, setup's first dash, over the blurred frame`, async () => {
        const api = serve("cloud-owner", {
          terms: { version: "2026-11-01", accepted: null },
        });
        const page = await open(engine, "/connections/gmail", { theme });
        await page.locator("[data-terms-screen] [data-first-visit]").waitFor();
        expect(new URL(page.url()).pathname).toBe("/terms");
        await page.locator("#first-visit-heading").waitFor();
        // Attached: its dashes have no size until the page is styled, as `measured` does.
        await page
          .locator("[data-first-visit-steps]")
          .waitFor({ state: "attached" });
        await page.locator("[data-first-visit-bots]").waitFor();
        let at = await measured(page);
        near(at.card?.x, 278);
        expect(at.nextText).toBe("Get started");
        near(at.next?.right, 1117);
        // The terms must be agreed to: no close, and Sign out is the way out, at the card's foot.
        expect(at.close).toBeNull();
        near(at.signOut?.x, 294);
        near(at.signOut?.bottom, 732);
        // The first of setup's dashes, where onboarding's Welcome puts them, over the frame blurred.
        dashesAreTheDesigns(at, theme);
        near(at.bars?.x, 647);
        near(at.bars?.width, 114);
        behindIsTheFrame(at);
        const total = at.steps?.max;
        await shoot(
          page,
          shots,
          `first-visit-terms-welcome-${engine}-${theme}-1440`,
        );
        await page.setViewportSize(PHONE);
        at = await measured(page);
        dashesAreTheDesigns(at, theme);
        expect(at.behind).toBeNull();
        await shoot(
          page,
          shots,
          `first-visit-terms-welcome-${engine}-${theme}-390`,
        );
        await page.setViewportSize(DESKTOP);
        await page.locator("[data-first-next]").click();
        // Attached: its classes are only styled once the page is measured.
        await page.locator("[data-terms-agree]").waitFor({ state: "attached" });
        await page.locator("[data-first-visit-back]").waitFor();
        at = await measured(page);
        expect(at.nextText).toBe("Agree and continue");
        near(at.next?.right, 1117);
        near(at.next?.bottom, 732);
        // The agreement is the same step: the same dash, of the same count.
        dashesAreTheDesigns(at, theme);
        expect(at.steps?.max).toBe(total);
        behindIsTheFrame(at);
        await shoot(
          page,
          shots,
          `first-visit-terms-agree-${engine}-${theme}-1440`,
        );
        await page.setViewportSize(PHONE);
        await shoot(
          page,
          shots,
          `first-visit-terms-agree-${engine}-${theme}-390`,
        );
        await page.setViewportSize(DESKTOP);
        // Agreed, onboarding's next step counts the same steps, and stands at the second.
        await page.locator("[data-terms-agree]").click();
        await page.locator("[data-first-next]").click();
        await page.locator("[data-onboarding-step]").waitFor();
        await expectSettled(() =>
          page
            .locator("[data-first-visit-steps]")
            .evaluate((bar) => [
              bar.getAttribute("aria-valuenow"),
              bar.getAttribute("aria-valuemax"),
            ]),
        ).toEqual(["2", total ?? ""]);
        expect(api.completions).toBe(0);
      });
    }

    test(`${engine}: a deep link while signed out goes to sign-in, keeping the link, and draws no card`, async () => {
      serve("company-member");
      signedIn = false;
      const page = await open(engine, "/connections/gmail");
      await page.locator("[data-sign-in]").waitFor();
      const where = new URL(page.url());
      expect(where.pathname).toBe("/sign");
      expect(where.searchParams.get("next")).toBe("/connections/gmail");
      await expectSettled(() =>
        page.locator("[data-first-visit]").count(),
      ).toBe(0);
    });

    test(`${engine}: somebody who finished onboarding and opens it goes where they were headed`, async () => {
      serve("company-member", {
        user: { step: 15, completedAt: "2026-12-10T00:00:00Z" },
      });
      const page = await open(
        engine,
        `/onboarding?next=${encodeURIComponent("/connections/gmail")}`,
      );
      await page.locator('[data-app-connect="gmail"]').waitFor();
      expect(new URL(page.url()).pathname).toBe("/connections/gmail");
      await expectSettled(() =>
        page.locator("[data-first-visit]").count(),
      ).toBe(0);
    });

    test(`${engine}: somebody who hasn't, sent by a deep link, gets the card and keeps the link`, async () => {
      serve("company-member");
      const page = await open(engine, "/connections/gmail");
      await page.locator("[data-first-visit]").waitFor();
      const where = new URL(page.url());
      expect(where.pathname).toBe("/onboarding");
      expect(where.searchParams.get("next")).toBe("/connections/gmail");
    });
  }
});
