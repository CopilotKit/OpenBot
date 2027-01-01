import { afterAll, beforeAll, describe } from "bun:test";
import type { Browser, Page } from "playwright-core";
import { SWITCH_REFUSED } from "@/components/organizations/switch-guard";
import { expectSettled } from "../../tests/support/settled-read";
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
import { answerFrame, answerInbox, type World } from "./inbox-scene";
import { setDefaultTimeout, test } from "./renderer-crash";

setDefaultTimeout(90_000);

/**
 * THE NEW DESIGN'S SWITCH ORGANIZATION PAGE, WHERE THE SWITCH'S WARNING IS SAID.
 *
 * The whole app, in a real browser, against a server that answers as the API and the runtime do
 * (skip-switch.fixture.tsx, conversation-browser-scene.ts), with the new design offered and the person
 * in two organizations:
 *
 * - The account menu's organization row opens Settings' Switch organization page, as the design's
 *   account panel does: every organization, the current one marked, the others a row each.
 * - Pressing another one while a box holds a file says the design's words under the list, read at
 *   once, with nothing asked of the server and the person still on the page; once the file is removed
 *   the same press switches. (During a call, the account menu says so in place: skip-switch-browser.)
 * - A page only the new design has (this one, Account access, Every Bot, an update kind's channels)
 *   stays put when opened afresh, rather than leaving before the frame has drawn.
 * - The page and its warning at 1440x900 and 390x844, light and dark, the warning 24px under the
 *   list and in the design's hint type (13px, the muted colour).
 *
 *   OPENBOT_APP_BROWSER=1 bun test app/tests/switch-settings-browser.test.tsx
 *
 * OPENBOT_APP_ENGINES=chromium,webkit adds WebKit; OPENBOT_APP_SHOTS=<dir> saves the pages.
 */
const asked = process.env.OPENBOT_APP_BROWSER === "1";
const shots = process.env.OPENBOT_APP_SHOTS;
const engines = (process.env.OPENBOT_APP_ENGINES ?? "chromium")
  .split(",")
  .map((engine) => engine.trim())
  .filter(Boolean);

const DESKTOP = { width: 1440, height: 900 };
const PHONE = { width: 390, height: 844 };
const ORGANIZATION = "/api/v2/organizations/default";
const OTHER = "org_personal";
const INBOX_WORLD: World = { scene: "inbox", usedUp: false, redesign: true };

let server: ConversationServer;
const browsers: [string, Browser][] = [];
/** Every organization the app asked the session to work in. */
let switched: string[] = [];

async function also(request: Request): Promise<Response | undefined> {
  const url = new URL(request.url);
  const path = url.pathname;
  const method = request.method;
  if (path === "/api/v2/people/me/organizations")
    return Response.json({
      organizations: [
        {
          id: "default",
          slug: "default",
          name: "Northwind",
          role: "member",
          active: true,
          personal: false,
        },
        {
          id: OTHER,
          slug: "sam",
          name: "Sam's organization",
          role: "owner",
          active: false,
          personal: true,
        },
      ],
      canCreate: true,
      nextCursor: null,
    });
  if (path === "/api/v2/people/me/invitations")
    return Response.json({ invitations: [], nextCursor: null });
  if (path === "/api/auth/organization/set-active" && method === "POST") {
    const { organizationId } = (await request.json()) as {
      organizationId: string;
    };
    switched.push(organizationId);
    return Response.json({ id: organizationId });
  }
  if (path === `${ORGANIZATION}/deployment`)
    return Response.json({
      generativeUi: true,
      selfHostBanner: false,
      localEvaluation: false,
      edition: "team",
      authProviders: [],
      ssoConfigured: false,
      ssoRequired: false,
      redesign: true,
      requests: true,
      inbox: true,
      voice: true,
    });
  // The call stays connecting for as long as the test looks: its configuration never comes.
  if (path === `${ORGANIZATION}/voice-configuration`)
    return new Promise<Response>(() => {});
  if (path === `${ORGANIZATION}/conversations/${CONVERSATION}`)
    return Response.json({
      conversation: {
        id: CONVERSATION,
        name: "General Assistant",
        botIds: [BOT_ID],
        threadId: "launch-thread",
        active: true,
        lastMessageAt: "2026-12-31T10:00:00.000Z",
        work: [],
      },
    });
  if (
    path.startsWith("/api/copilotkit") ||
    path.startsWith(`${ORGANIZATION}/bots`) ||
    path === `${ORGANIZATION}/people/me`
  )
    return undefined;
  return (
    answerInbox(INBOX_WORLD, method, url) ??
    answerFrame(INBOX_WORLD, method, url)
  );
}

beforeAll(async () => {
  if (!asked) return;
  server = await startConversationServer({
    answer: "Here is the plan.",
    fixture: "skip-switch.fixture.tsx",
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
}, BROWSER_TEARDOWN_MS);

async function open(
  engine: string,
  path: string,
  size = DESKTOP,
  theme: "light" | "dark" = "light",
): Promise<Page> {
  const browser = browsers.find(([name]) => name === engine)?.[1];
  if (!browser) throw new Error(`no ${engine}`);
  server.reset();
  switched = [];
  const page = await browser.newPage({
    viewport: size,
    colorScheme: theme,
    reducedMotion: "reduce",
  });
  atTestEnd(() => page.close());
  page.on("pageerror", (error) => console.error(error));
  const join = path.includes("?") ? "&" : "?";
  await page.goto(`${server.origin}${path}${join}theme=${theme}`);
  return page;
}

/** Home's box with a draft and a file on it; returns the file's Remove button. */
async function draftWithFile(page: Page) {
  await box(page).waitFor();
  await box(page).click();
  await page.keyboard.type("Send Northwind the freight summary");
  await page.locator('input[type="file"]').setInputFiles([
    {
      name: "brief.txt",
      mimeType: "text/plain",
      buffer: Buffer.from("freight"),
    },
  ]);
  const remove = page.getByRole("button", { name: "Remove brief.txt" });
  await remove.waitFor();
  return remove;
}

const warning = (page: Page) =>
  page.locator('[data-slot="organization-switch-refused"]');
const choice = (page: Page, id: string) =>
  page.locator(`[data-slot="page-body"] [data-organization-id="${id}"]`);

/** Whether a kept draft holds a file: Home keeps its files' count, a conversation its staged files. */
const keptWithFile = (page: Page) =>
  page.evaluate(() =>
    Object.keys(localStorage).some((key) => {
      if (!key.startsWith("openbot:composer-draft:")) return false;
      const draft = JSON.parse(localStorage.getItem(key) ?? "null") as {
        heldFiles?: number;
        staged?: unknown[];
      } | null;
      return (draft?.heldFiles ?? 0) > 0 || (draft?.staged?.length ?? 0) > 0;
    }),
  );

/** Where the warning sits under the list, its type size and colour, and whether the page overflows. */
const hintLook = (page: Page) =>
  page.evaluate(() => {
    const hint = document.querySelector(
      '[data-slot="organization-switch-refused"]',
    );
    // The group of organizations is the section just above the warning.
    const list = hint?.previousElementSibling;
    if (!hint || !list)
      return { missing: hint ? "list" : "hint", at: location.pathname };
    const style = getComputedStyle(hint);
    // The muted colour as the page resolves it, from a probe drawn with the token.
    const probe = document.createElement("span");
    probe.style.color = "var(--muted-foreground)";
    hint.parentElement?.append(probe);
    const muted = getComputedStyle(probe).color;
    probe.remove();
    return {
      gap: Math.round(
        hint.getBoundingClientRect().top - list.getBoundingClientRect().bottom,
      ),
      size: style.fontSize,
      muted: style.color === muted,
      overflowing: document.documentElement.scrollWidth > innerWidth,
    };
  });

/** The account menu's organization row, which opens Switch organization in Settings. */
async function openFromAccountMenu(page: Page) {
  await page.locator("#railAccount").click();
  await page.locator('[data-slot="organization-switcher"]').click();
  await expectSettled(() => new URL(page.url()).pathname).toBe(
    "/settings/organizations",
  );
}

describe.skipIf(!asked)("Switch organization in Settings", () => {
  for (const engine of engines) {
    test(`the account menu opens it; with a file on a box the switch says why under the list, then goes once the file is gone, in ${engine}`, async () => {
      const page = await open(engine, "/");
      const remove = await draftWithFile(page);
      await openFromAccountMenu(page);
      // The one the person works in is marked, and is no button.
      await expectSettled(() =>
        choice(page, "default").getAttribute("aria-current"),
      ).toBe("true");
      await expectSettled(() => warning(page).isVisible()).toBe(false);

      await choice(page, OTHER).click();
      await expectSettled(() => warning(page).innerText()).toBe(
        SWITCH_REFUSED.files,
      );
      await expectSettled(() => warning(page).getAttribute("role")).toBe(
        "alert",
      );
      await expectSettled(() => new URL(page.url()).pathname).toBe(
        "/settings/organizations",
      );
      await expectSettled(() => switched).toEqual([]);

      // Home again: the draft and its file are where they were. Removed, the same switch goes.
      await page.goBack();
      await expectSettled(() => remove.isVisible()).toBe(true);
      await remove.click();
      await expectSettled(() =>
        page.getByRole("button", { name: /^Remove / }).count(),
      ).toBe(0);
      await openFromAccountMenu(page);
      await expectSettled(() => warning(page).isVisible()).toBe(false);
      await choice(page, OTHER).click();
      await expectSettled(() => switched).toEqual([OTHER]);
    });

    test(`a page only the new design has stays put when opened afresh (a reload, a bookmark, a link), in ${engine}`, async () => {
      // Each one once sent a fresh load to its parent, before the frame had drawn.
      for (const [path, title] of [
        ["/settings/account-access", "Account access"],
        ["/settings/every-bot", "Every Bot"],
        ["/settings/notifications/progress", "Progress"],
        ["/settings/organizations", "Switch organization"],
      ] as const) {
        const page = await open(engine, path);
        await page.locator("h1").filter({ hasText: title }).first().waitFor();
        await expectSettled(() => new URL(page.url()).pathname).toBe(path);
        await page.close();
      }
    });

    test(`the page and its warning, at a computer's and a phone's width, light and dark, in ${engine}`, async () => {
      for (const size of [DESKTOP, PHONE])
        for (const theme of ["light", "dark"] as const) {
          const page = await open(engine, "/", size, theme);
          await draftWithFile(page);
          // Opened afresh, the kept draft's file holds the switch, as the box's did.
          await expectSettled(() => keptWithFile(page)).toBe(true);
          await page.goto(
            `${server.origin}/settings/organizations?theme=${theme}`,
          );
          await choice(page, OTHER).click();
          await expectSettled(() => warning(page).innerText()).toBe(
            SWITCH_REFUSED.files,
          );
          // Styled as the app's build styles it, the design's hint: 24px under the list, 13px, muted.
          await styleConversation(page);
          await expectSettled(() => hintLook(page)).toEqual({
            gap: 24,
            size: "13px",
            muted: true,
            overflowing: false,
          });
          await shoot(
            page,
            shots,
            `settings-switch-warning-${size.width}-${theme}-${engine}`,
          );
          await page.close();
        }
    });
  }
});
