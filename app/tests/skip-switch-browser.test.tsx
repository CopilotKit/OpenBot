import { afterAll, beforeAll, describe, expect } from "bun:test";
import type { Browser, Page } from "playwright-core";
import { SWITCH_REFUSED } from "@/components/organizations/switch-guard";
import { getListConversationsResponseMock } from "@/lib/api/generated/conversations/conversations.msw";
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
import { still } from "./page-still";
import { setDefaultTimeout, test } from "./renderer-crash";

setDefaultTimeout(90_000);

/**
 * THE NEW DESIGN'S SKIP LINKS, AND ITS ORGANIZATION SWITCH THAT WAITS FOR UNSENT FILES AND A CALL.
 *
 * The real frame (`RedesignFrame`) around the app's own Home, conversation and Inbox, and Settings'
 * real frame, in a real browser, against a server that answers as the API and the runtime do
 * (skip-switch.fixture.tsx, conversation-browser-scene.ts):
 *
 * - Tab from the top of each screen reaches its skip link first, and the link moves the focus to its
 *   target without writing a fragment into the address (WCAG 2.2, 2.4.1 Bypass Blocks, technique G1;
 *   the design's keyboard map): Home to the message box; a conversation to its messages, then its
 *   requests, then its message box; Settings and Inbox to their heading.
 * - Switching organization from Settings' Switch organization page (the account menu's organization
 *   row opens it) while a message box holds a file says why it can't, under the list, with the draft
 *   and its file untouched and nothing asked of the server; once the file is removed the same switch
 *   goes through. During a live call the account menu's row says so in place, as Settings would end
 *   the call, and the call stays.
 *
 *   OPENBOT_APP_BROWSER=1 bun test app/tests/skip-switch-browser.test.tsx
 *
 * OPENBOT_APP_ENGINES=chromium,webkit adds WebKit; OPENBOT_APP_SHOTS=<dir> saves the focused skip
 * link and the switch's refusal at 1440x900 and 390x844, light and dark.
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

const QUESTION = {
  id: "req_drafts",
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
  raisedAt: "2026-12-31T10:00:00.000Z",
  updatedAt: "2026-12-31T10:00:00.000Z",
  expiresAt: null,
  interruptId: null,
  toolCallId: null,
  responseSchema: null,
  source: { kind: "question", id: "req_drafts" },
  job: null,
  later: null,
  receipt: null,
};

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
  if (
    path === `${ORGANIZATION}/people/me/requests` &&
    url.searchParams.get("conversationId") === CONVERSATION
  )
    return Response.json({
      requests: [QUESTION],
      counts: { open: 1, later: 0 },
      nextCursor: null,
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
  if (path === `${ORGANIZATION}/conversations` && method === "GET")
    return Response.json({
      conversations: getListConversationsResponseMock().conversations.map(
        (conversation) => ({
          ...conversation,
          id: CONVERSATION,
          botIds: [BOT_ID],
          threadId: "launch-thread",
          // Nothing said yet, as the thread's messages have it.
          lastMessageBotId: null,
          lastMessage: null,
          lastMessageAt: "2026-12-31T10:00:00.000Z",
        }),
      ),
      nextCursor: null,
    });
  // The conversation's Bot, the person and the runtime are the conversation scene's.
  if (
    path.startsWith("/api/copilotkit") ||
    path.startsWith(`${ORGANIZATION}/bots`) ||
    path === `${ORGANIZATION}/people/me`
  )
    return undefined;
  // The frame around the page and the Inbox, as inbox-scene.ts answers them.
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

/** The focus back at the top of the page, as it is when the page has just opened. */
async function fromTheTop(page: Page) {
  await page.evaluate(() => {
    const body = document.body;
    body.tabIndex = -1;
    body.focus();
    body.removeAttribute("tabindex");
  });
}

/** What has the focus: its tag, its role's name as a person hears it, and a mark of what it is. */
function focused(page: Page) {
  return page.evaluate(() => {
    const element = document.activeElement as HTMLElement | null;
    return {
      tag: element?.tagName.toLowerCase() ?? "",
      name: element?.getAttribute("aria-label") ?? element?.textContent?.trim(),
      slot: element?.getAttribute("data-slot") ?? null,
      inDock: Boolean(element?.closest("[data-slot=request-dock]")),
      visible: element
        ? element.getBoundingClientRect().width > 1 &&
          getComputedStyle(element).clipPath === "none"
        : false,
    };
  });
}

/**
 * The key that moves to the next link. Safari, as it ships, leaves links out of Tab's stops (Settings
 * → Advanced → "Press Tab to highlight each item" is off): there, Option-Tab reaches them, a skip
 * link as any other.
 */
const tab = (page: Page) =>
  page.context().browser()?.browserType().name() === "webkit"
    ? "Alt+Tab"
    : "Tab";

/** Tab from the top: each of `labels`, in order, is a link in sight while it has the focus. */
async function tabsThrough(page: Page, labels: string[]) {
  await fromTheTop(page);
  for (const label of labels) {
    await page.keyboard.press(tab(page));
    expect(await focused(page)).toMatchObject({
      tag: "a",
      name: label,
      visible: true,
    });
  }
}

/** Tab from the top to the `index`th skip link and press it. */
async function follow(page: Page, index: number) {
  await fromTheTop(page);
  for (let step = 0; step <= index; step++)
    await page.keyboard.press(tab(page));
  const before = page.url();
  await page.keyboard.press("Enter");
  await still(page);
  // The focus moved; the address did not, so Back is not a step longer.
  expect(page.url()).toBe(before);
  expect(new URL(page.url()).hash).toBe("");
}

/**
 * The account menu's organization row, which opens Settings' Switch organization page, as the design's
 * account panel does, and `name` pressed there by the keyboard.
 */
async function chooseOrganization(page: Page, name: string) {
  await page.locator("#railAccount").press("Enter");
  await page.locator('[data-slot="organization-switcher"]').press("Enter");
  await page
    .locator('[data-slot="page-body"] button[data-organization-id]')
    .filter({ hasText: name })
    .press("Enter");
}

const refusal = (page: Page) =>
  page.locator('[data-slot="organization-switch-refused"][role="alert"]');

describe.skipIf(!asked)("skip links in the new design", () => {
  for (const engine of engines) {
    test(`Home: the first Tab reaches Skip to composer, which puts the caret in the box, in ${engine}`, async () => {
      const page = await open(engine, "/");
      await box(page).waitFor();
      await styleConversation(page);
      await tabsThrough(page, ["Skip to composer"]);
      await follow(page, 0);
      expect(await focused(page)).toMatchObject({ name: "Message" });
    });

    test(`a conversation: messages, requests, then the box, each where it says, in ${engine}`, async () => {
      const page = await open(engine, `/channel/${CONVERSATION}`);
      await box(page).waitFor();
      await page.locator("[data-slot=request-dock]").waitFor();
      await styleConversation(page);
      await tabsThrough(page, [
        "Skip to messages",
        "Skip to requests",
        "Skip to composer",
      ]);
      await follow(page, 0);
      expect(await focused(page)).toMatchObject({
        slot: "message-scroller-viewport",
      });
      await follow(page, 1);
      expect((await focused(page)).inDock).toBe(true);
      await follow(page, 2);
      expect(await focused(page)).toMatchObject({ name: "Message" });
    });

    test(`Settings and Inbox: the first Tab reaches the skip to their content, which takes the focus to its heading, in ${engine}`, async () => {
      const settings = await open(engine, "/settings");
      await settings.getByRole("heading", { level: 1 }).waitFor();
      await styleConversation(settings);
      await tabsThrough(settings, ["Skip to settings"]);
      await follow(settings, 0);
      expect(await focused(settings)).toMatchObject({ tag: "h1" });

      const inbox = await open(engine, "/inbox");
      await inbox.locator("h1#inbox-title").waitFor();
      await styleConversation(inbox);
      await tabsThrough(inbox, ["Skip to inbox"]);
      await follow(inbox, 0);
      expect(await focused(inbox)).toMatchObject({ tag: "h1" });
    });

    test(`the focused skip link, at a computer's and a phone's width, light and dark, in ${engine}`, async () => {
      for (const size of [DESKTOP, PHONE])
        for (const theme of ["light", "dark"] as const) {
          const page = await open(engine, "/", size, theme);
          await box(page).waitFor();
          await styleConversation(page);
          await tabsThrough(page, ["Skip to composer"]);
          // Drawn at the top left, 8px in, over everything.
          const where = await page.evaluate(() => {
            const rect = document.activeElement?.getBoundingClientRect();
            return rect ? { left: rect.left, top: rect.top } : null;
          });
          expect(where).toEqual({ left: 8, top: 8 });
          await shoot(
            page,
            shots,
            `skip-link-${size.width}-${theme}-${engine}`,
          );
          await page.close();
        }
    });
  }
});

describe.skipIf(!asked)(
  "the organization switch waits for unsent files and a call",
  () => {
    for (const engine of engines) {
      test(`with a file on Home's box the switch says why, keeps the draft, and goes through once the file is gone, in ${engine}`, async () => {
        for (const theme of ["light", "dark"] as const) {
          const page = await open(engine, "/", DESKTOP, theme);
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

          await chooseOrganization(page, "Personal");
          await refusal(page).waitFor();
          await expectSettled(() => refusal(page).innerText()).toBe(
            SWITCH_REFUSED.files,
          );
          // Still on Switch organization, with the words under its list, and nothing asked of the server.
          await expectSettled(() => new URL(page.url()).pathname).toBe(
            "/settings/organizations",
          );
          await styleConversation(page);
          await shoot(
            page,
            shots,
            `switch-refused-files-1440-${theme}-${engine}`,
          );
          await expectSettled(() => switched).toEqual([]);

          // Back home: the draft and its file are where they were.
          await page.goBack();
          await expectSettled(() => remove.isVisible()).toBe(true);
          await expectSettled(async () =>
            (await box(page).innerText()).trim(),
          ).toBe("Send Northwind the freight summary");

          // The file removed, the same switch goes through.
          await remove.click();
          await expectSettled(() =>
            page.getByRole("button", { name: /^Remove / }).count(),
          ).toBe(0);
          await chooseOrganization(page, "Personal");
          await expectSettled(() => switched).toEqual([OTHER]);
          await page.close();
        }
      });

      test(`during a call the account menu says to end the call first, and the call stays, in ${engine}`, async () => {
        const page = await open(engine, `/channel/${CONVERSATION}`);
        await box(page).waitFor();
        // Call is in the conversation's head in the new design (header-call.tsx).
        await page.getByRole("button", { name: "Call", exact: true }).click();
        const end = page
          .getByRole("button", { name: "End voice call" })
          .first();
        await end.waitFor();
        // Settings would end the call, so the organization row says the words where it is.
        await page.locator("#railAccount").press("Enter");
        await page
          .locator('[data-slot="organization-switcher"]')
          .press("Enter");
        await refusal(page).waitFor();
        await expectSettled(() => refusal(page).innerText()).toBe(
          SWITCH_REFUSED.call,
        );
        await expectSettled(() => new URL(page.url()).pathname).toBe(
          `/channel/${CONVERSATION}`,
        );
        await styleConversation(page);
        await shoot(page, shots, `switch-refused-call-1440-light-${engine}`);
        await expectSettled(() => switched).toEqual([]);
        // Ended, the row opens Switch organization.
        await page.keyboard.press("Escape");
        await end.click();
        await page.locator("#railAccount").press("Enter");
        await page
          .locator('[data-slot="organization-switcher"]')
          .press("Enter");
        await expectSettled(() => new URL(page.url()).pathname).toBe(
          "/settings/organizations",
        );
      });
    }
  },
);
