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
 * A LINK THAT SWITCHES ORGANIZATION ASKS THE SWITCH'S ONE RULE FIRST.
 *
 * The whole app, in a real browser, against a server that answers as the API and the runtime do
 * (skip-switch.fixture.tsx, conversation-browser-scene.ts), with the new design offered and the person
 * in two organizations. A link whose address names the other one (`?organization=`, as every
 * notification and link OpenBot writes does) is a switch:
 *
 * - Followed in the open app (a notification's click, as OpenBot Desktop and the browser's notices
 *   hand it over) while Home's box holds a file, or during a call, it doesn't leave the page: the
 *   draft, its file and the call stay, nothing is asked of the server, and the pop-up note says the
 *   design's words with Open. Once the file is removed or the call ended, Open goes through.
 * - Opened afresh (a new tab, an email) while a kept draft holds a file, it switches nothing and the
 *   page says which organization the link is in and why it waits, never a page of the one the person
 *   works in; once the file is gone, the same link goes through.
 *
 *   OPENBOT_APP_BROWSER=1 bun test app/tests/switch-by-link-browser.test.tsx
 *
 * OPENBOT_APP_ENGINES=chromium,webkit adds WebKit; OPENBOT_APP_SHOTS=<dir> saves the held link's note
 * and page at 1440x900 and 390x844, light and dark.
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
const LINK = `/inbox?organization=${OTHER}`;
const ELSEWHERE = "c_elsewhere";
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
      canCreate: false,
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
  // A conversation in the other organization, at an address that names none (an old email's link).
  if (path === `${ORGANIZATION}/conversations/${ELSEWHERE}`)
    return Response.json(
      { code: "NOT_FOUND", message: "Couldn't find that conversation." },
      { status: 404 },
    );
  if (path === `/api/v2/organizations/${OTHER}/conversations/${ELSEWHERE}`)
    return Response.json({
      conversation: {
        id: ELSEWHERE,
        name: "Freight",
        botIds: [BOT_ID],
        threadId: "freight-thread",
        active: true,
        lastMessageAt: "2026-12-31T10:00:00.000Z",
        work: [],
      },
    });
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
  await page.goto(`${server.origin}${withTheme(path, theme)}`);
  return page;
}

const withTheme = (path: string, theme: string) =>
  `${path}${path.includes("?") ? "&" : "?"}theme=${theme}`;

/** A click on a notification, as OpenBot Desktop hands it to the open page (lib/desktop/open-requests.ts). */
async function clickNotification(page: Page, path: string) {
  await page.evaluate((to) => {
    window.dispatchEvent(
      new CustomEvent("openbot:open", {
        detail: { path: to },
        cancelable: true,
      }),
    );
  }, path);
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

const note = (page: Page) =>
  page.locator('[data-slot="toast"]').filter({
    has: page.locator('[data-slot="toast-action"]'),
  });

/**
 * The note's Open, pressed. A high-priority toast is announced through Base UI's own live region and
 * its card is `aria-hidden` until focused, so the button is found by its slot, not its role.
 */
const openFromNote = (page: Page) =>
  note(page)
    .locator('[data-slot="toast-action"]')
    .filter({ hasText: "Open" })
    .click();

/** Whether a draft this browser keeps holds a file: uploaded for it, or held here for a box with no conversation. */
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

/** A call started from the conversation's head, where the new design puts Call (header-call.tsx). */
const startCall = (page: Page) =>
  page.getByRole("button", { name: "Call", exact: true }).click();

const heldPage = (page: Page) => page.locator('[data-slot="switch-held"]');

describe.skipIf(!asked)("a link that switches organization", () => {
  for (const engine of engines) {
    test(`followed in the open app with a file on the box, it stays on the page with the draft, then goes once the file is gone, in ${engine}`, async () => {
      for (const theme of ["light", "dark"] as const) {
        const page = await open(engine, "/", DESKTOP, theme);
        const remove = await draftWithFile(page);
        const before = new URL(page.url()).pathname;

        await clickNotification(page, LINK);
        await note(page).waitFor();
        await expectSettled(() =>
          note(page).locator('[data-slot="toast-title"]').innerText(),
        ).toBe(SWITCH_REFUSED.files);
        // Still on the page, with the draft and its file, and nothing asked of the server.
        await expectSettled(() => new URL(page.url()).pathname).toBe(before);
        await expectSettled(() =>
          new URL(page.url()).searchParams.get("organization"),
        ).toBeNull();
        await expectSettled(() => remove.isVisible()).toBe(true);
        await expectSettled(async () =>
          (await box(page).innerText()).trim(),
        ).toBe("Send Northwind the freight summary");
        await expectSettled(() => switched).toEqual([]);
        await styleConversation(page);
        await shoot(page, shots, `link-held-note-1440-${theme}-${engine}`);

        // The file removed, Open follows the same link, and the app works there.
        await remove.click();
        await expectSettled(() =>
          page.getByRole("button", { name: /^Remove / }).count(),
        ).toBe(0);
        await openFromNote(page);
        await expectSettled(() => switched).toEqual([OTHER]);
        await expectSettled(() => new URL(page.url()).pathname).toBe("/inbox");
        await page.close();
      }
    });

    test(`followed during a call, it says to end the call first and keeps the call, in ${engine}`, async () => {
      const page = await open(engine, `/channel/${CONVERSATION}`, PHONE);
      await box(page).waitFor();
      await startCall(page);
      const end = page.getByRole("button", { name: "End voice call" }).first();
      await end.waitFor();

      await clickNotification(page, LINK);
      await note(page).waitFor();
      await expectSettled(() =>
        note(page).locator('[data-slot="toast-title"]').innerText(),
      ).toBe(SWITCH_REFUSED.call);
      await expectSettled(() => new URL(page.url()).pathname).toBe(
        `/channel/${CONVERSATION}`,
      );
      await expectSettled(() => end.isVisible()).toBe(true);
      await expectSettled(() => switched).toEqual([]);
      await styleConversation(page);
      await shoot(page, shots, `link-held-call-390-light-${engine}`);

      await end.click();
      await openFromNote(page);
      await expectSettled(() => switched).toEqual([OTHER]);
    });

    test(`opened afresh while a kept draft holds a file, the page says where the link is and why it waits, never this organization's page, in ${engine}`, async () => {
      for (const size of [DESKTOP, PHONE])
        for (const theme of ["light", "dark"] as const) {
          const page = await open(engine, "/", size, theme);
          await draftWithFile(page);
          // The draft and its file kept in this browser, for the way back.
          await expectSettled(() => keptWithFile(page)).toBe(true);

          // The link opened as a new page would be.
          await page.goto(`${server.origin}${withTheme(LINK, theme)}`);
          await heldPage(page).waitFor();
          await expectSettled(() =>
            page.locator('[data-slot="switch-held-reason"]').innerText(),
          ).toBe(SWITCH_REFUSED.files);
          await expectSettled(() =>
            page
              .locator('[data-slot="switch-held-reason"]')
              .getAttribute("role"),
          ).toBe("alert");
          // The Inbox of the organization the person works in is never drawn for the link.
          await expectSettled(() =>
            page.locator("h1#inbox-title").count(),
          ).toBe(0);
          await expectSettled(() =>
            new URL(page.url()).searchParams.get("organization"),
          ).toBe(OTHER);
          // Switch, pressed while it still waits, switches nothing.
          await page.locator('[data-slot="switch-held-switch"]').click();
          await heldPage(page).waitFor();
          await expectSettled(() => switched).toEqual([]);
          await styleConversation(page);
          await shoot(
            page,
            shots,
            `link-held-page-${size.width}-${theme}-${engine}`,
          );

          // Home, the file removed there, and the same link goes through.
          await page.getByRole("link", { name: "Go home" }).click();
          const remove = page.getByRole("button", { name: "Remove brief.txt" });
          await remove.waitFor();
          await remove.click();
          await expectSettled(() =>
            page.getByRole("button", { name: /^Remove / }).count(),
          ).toBe(0);
          await expectSettled(() => keptWithFile(page)).toBe(false);
          await page.goto(`${server.origin}${withTheme(LINK, theme)}`);
          await expectSettled(() => switched).toEqual([OTHER]);
          await expectSettled(() =>
            new URL(page.url()).searchParams.get("organization"),
          ).toBeNull();
          await page.close();
        }
    });

    test(`a conversation's address that names no organization, found in the other one while a kept draft holds a file, waits there too, in ${engine}`, async () => {
      const page = await open(engine, "/");
      await draftWithFile(page);
      await expectSettled(() => keptWithFile(page)).toBe(true);

      await page.goto(`${server.origin}/channel/${ELSEWHERE}`);
      await heldPage(page).waitFor();
      await expectSettled(() =>
        page.locator('[data-slot="switch-held-reason"]').innerText(),
      ).toBe(SWITCH_REFUSED.files);
      // The organization it was found in is named in the address, and nothing was switched.
      await expectSettled(() =>
        new URL(page.url()).searchParams.get("organization"),
      ).toBe(OTHER);
      await expectSettled(() => switched).toEqual([]);
    });
  }
});
