import { afterAll, beforeAll, describe } from "bun:test";
import type { Browser, Page } from "playwright-core";
import { getGetBotResponseMock } from "@/lib/api/generated/bots/bots.msw";
import { getGetChiefOfStaffResponseMock } from "@/lib/api/generated/chief-of-staff/chief-of-staff.msw";
import { expectSettled } from "../../tests/support/settled-read";
import { steadyBox } from "../../tests/support/steady-box";
import { atTestEnd } from "../../tests/support/wait-until";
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
import { setDefaultTimeout, test } from "./renderer-crash";

setDefaultTimeout(120_000);

/**
 * A SIDE PANEL OVER THE CHAT SHADES THE CHAT; BESIDE IT, IT DOESN'T.
 *
 * Found on staging at 1024px: a chat's side panel (Routines & triggers) opened over the chat, the chat
 * behind it took no clicks, and nothing showed it was shaded, so the chat read as cut off mid-word.
 * The modal side sheet's scrim is the standard: shadcn's Sheet draws an overlay behind it, and
 * Material 3 dims the page behind a modal side sheet and closes the sheet on a tap on the scrim.
 *
 * Drawn by the real conversation route in the app's frame, with the app's stylesheet, at the width the
 * panel switches from beside the chat to over it (COMPACT_PANEL in side-panel.tsx) and a pixel either
 * side, in light and in dark. Over: the design's shade covers the chat, a click on it
 * closes the panel, and focus is back on the control that opened it. Beside: no shade, and the chat
 * takes a click.
 *
 *   OPENBOT_APP_BROWSER=1 bun test app/tests/side-panel-shade-browser.test.tsx
 *
 * In Chromium, unless OPENBOT_APP_ENGINES names others. OPENBOT_APP_SHOTS=<dir> saves the screens.
 */
const asked = process.env.OPENBOT_APP_BROWSER === "1";
const shots = process.env.OPENBOT_APP_SHOTS;
const engines = (process.env.OPENBOT_APP_ENGINES ?? "chromium")
  .split(",")
  .map((name) => name.trim())
  .filter(Boolean);

const ORGANIZATION = "/api/v2/organizations/default";
const NAME = "General Assistant";
/** The widest window the panel opens over the chat at (COMPACT_PANEL in side-panel.tsx). */
const SWITCH = 1119;

const lead = () => ({
  ...getGetBotResponseMock().bot,
  id: BOT_ID,
  name: NAME,
  avatarSeed: BOT_ID,
  finish: null,
  mine: true,
  canManage: true,
  systemOwned: false,
  hidden: false,
  packageBotId: BOT_ID as string | null,
  runsOnOpenBotModel: true,
  defaultModel: null,
  visibility: "private" as const,
});

const json = (body: unknown) =>
  Response.json(body, { headers: { "cache-control": "private, no-store" } });

/** The new design, with main chats, so the chat's head carries Bot settings. */
async function shadeServer(request: Request): Promise<Response | undefined> {
  const path = new URL(request.url).pathname;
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
    });
  if (path === `${ORGANIZATION}/bots`)
    return json({ bots: [lead()], nextCursor: null });
  if (path === `${ORGANIZATION}/bots/${BOT_ID}`) return json({ bot: lead() });
  // A person with no Chief of Staff, as the real server answers: the chat's head waits for it.
  if (path === `${ORGANIZATION}/people/me/chief-of-staff`)
    return json({ ...getGetChiefOfStaffResponseMock(), chiefOfStaff: null });
  return undefined;
}

let server: ConversationServer;
const browsers: [string, Browser][] = [];

beforeAll(async () => {
  if (!asked) return;
  server = await startConversationServer({
    answer: "On it.",
    fixture: "phone-team-chat.fixture.tsx",
    also: shadeServer,
  });
  await launchBrowserEngines(
    await import("playwright-core"),
    engines.join(","),
    browsers,
  );
}, 180_000);

afterAll(async () => {
  for (const [, browser] of browsers) await browser.close();
  await server?.stop();
}, BROWSER_TEARDOWN_MS);

type Scheme = "light" | "dark";

const opener = (page: Page) =>
  page
    .locator('[data-slot="conversation-header"]')
    .getByRole("button", { name: "Bot settings" });

const panel = (page: Page) => page.locator("#side-panel");

/** The conversation at `width`, with its Bot's settings opened from the chat's head. */
async function openPanel(engine: string, width: number, scheme: Scheme) {
  const browser = browsers.find(([name]) => name === engine)?.[1];
  if (!browser) throw new Error(`no ${engine}`);
  const page = await browser.newPage({
    viewport: { width, height: 900 },
    colorScheme: scheme,
    reducedMotion: "reduce",
  });
  atTestEnd(() => page.close());
  page.on("pageerror", (error) => console.error(error));
  const address = new URL(`/channel/${CONVERSATION}`, server.origin);
  address.searchParams.set("theme", scheme);
  await page.goto(address.href);
  await page.evaluate(() =>
    document.documentElement.setAttribute("data-redesign", ""),
  );
  await page
    .getByRole("heading", { name: `Chat with ${NAME}` })
    .waitFor({ timeout: 20_000 });
  await styleConversation(page);
  await opener(page).click();
  await panel(page)
    .locator(".bot-settings-intro")
    .getByText(NAME, { exact: true })
    .waitFor({ timeout: 20_000 });
  await styleConversation(page);
  return page;
}

/**
 * What covers the chat, read at a point of the chat left of the panel: whether a shade is drawn, and
 * drawn as the design's shade (the `--backdrop` tint and a blur, glass.css), whether it is what a
 * click there lands on, and whether the panel is a modal dialog.
 *
 * SCREENSHOTS: Playwright's WebKit screenshots leave out backdrop-filter (WebKit bug 221662), so the
 * shade's blur is missing from them. In dark, the tint alone barely changes the page, and a WebKit
 * shot of a sheet looks unshaded though Safari draws the shade on screen. Judge the shade from this
 * read, or from a Chromium shot.
 */
const chatAsSeen = (page: Page) =>
  page.evaluate(() => {
    const panelBox = document
      .getElementById("side-panel")
      ?.getBoundingClientRect();
    const x = Math.round((panelBox?.left ?? innerWidth) - 120);
    const y = Math.round(innerHeight / 2);
    const shade = document.querySelector<HTMLElement>(
      '[data-slot="sheet-overlay"]',
    );
    const hit = document.elementFromPoint(x, y);
    const style = shade ? getComputedStyle(shade) : null;
    const tint = style?.backgroundColor.match(/[\d.]+/g)?.map(Number);
    return {
      shade: shade !== null && shade.getClientRects().length > 0,
      designShade:
        style !== null &&
        tint !== undefined &&
        tint.length === 4 &&
        (tint[3] ?? 0) > 0 &&
        /blur\(/.test(
          style.backdropFilter ||
            style.getPropertyValue("-webkit-backdrop-filter"),
        ),
      shadeCoversChat: shade !== null && hit === shade,
      hitInPanel: !!hit?.closest("#side-panel"),
      modal:
        document.getElementById("side-panel")?.getAttribute("aria-modal") ===
        "true",
    };
  });

/** The control that has focus, by its name. */
const focused = (page: Page) =>
  page.evaluate(() => {
    const element = document.activeElement as HTMLElement | null;
    return element?.getAttribute("aria-label") ?? element?.tagName ?? null;
  });

describe.skipIf(!asked)("a side panel over the chat shades it", () => {
  for (const engine of engines)
    for (const scheme of ["light", "dark"] as const) {
      for (const width of [SWITCH - 1, SWITCH])
        test(`over the chat at ${width}px in ${scheme}, ${engine}: shaded, a click on the shade closes it, focus back on its opener`, async () => {
          const page = await openPanel(engine, width, scheme);
          await expectSettled(() => chatAsSeen(page)).toEqual({
            shade: true,
            designShade: true,
            shadeCoversChat: true,
            hitInPanel: false,
            modal: true,
          });
          if (width === SWITCH)
            await shoot(page, shots, `shade-over-${width}-${scheme}-${engine}`);
          // The sheet slides in: press the shade beside where it has come to rest.
          const panelBox = await steadyBox(panel(page));
          if (!panelBox) throw new Error("no panel");
          await page.mouse.click(panelBox.x - 120, 450);
          await panel(page).waitFor({ state: "detached" });
          await expectSettled(() => focused(page)).toBe("Bot settings");
          await expectSettled(async () => (await chatAsSeen(page)).shade).toBe(
            false,
          );
        });

      for (const width of [SWITCH + 1, SWITCH + 2])
        test(`beside the chat at ${width}px in ${scheme}, ${engine}: no shade, and the chat takes a click`, async () => {
          const page = await openPanel(engine, width, scheme);
          await expectSettled(() => chatAsSeen(page)).toEqual({
            shade: false,
            designShade: false,
            shadeCoversChat: false,
            hitInPanel: false,
            modal: false,
          });
          if (width === SWITCH + 1)
            await shoot(
              page,
              shots,
              `shade-beside-${width}-${scheme}-${engine}`,
            );
          await box(page).click();
          await expectSettled(() =>
            page.evaluate(() =>
              document.activeElement
                ?.getAttribute("aria-label")
                ?.startsWith("Message"),
            ),
          ).toBe(true);
          await expectSettled(() => panel(page).isVisible()).toBe(true);
        });
    }

  for (const engine of engines)
    for (const [way, close] of [
      ["Escape", (page: Page) => page.keyboard.press("Escape")],
      [
        "its Close",
        (page: Page) =>
          panel(page).getByRole("button", { name: "Close panel" }).click(),
      ],
    ] as const)
      test(`closed over the chat by ${way} in ${engine}: focus back on its opener`, async () => {
        const page = await openPanel(engine, SWITCH, "light");
        await close(page);
        await panel(page).waitFor({ state: "detached" });
        await expectSettled(() => focused(page)).toBe("Bot settings");
      });
});
