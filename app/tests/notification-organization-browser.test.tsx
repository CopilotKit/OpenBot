import { afterAll, beforeAll, describe, expect } from "bun:test";
import type { Page, Request } from "playwright-core";
import { GetConversationResponse } from "@/lib/api/generated/conversations/conversations.zod";
import { expectSettled } from "../../tests/support/settled-read";
import { conversationOf, problemBody } from "./conversations-api";
import {
  asked,
  cutOff,
  engines,
  FakeServer,
  LOOKS,
  type Look,
  NORTHWIND,
  OWN,
  open,
  shoot,
  shots,
  start,
  stop,
} from "./organization-notices-browser";
import { test } from "./renderer-crash";

/**
 * A notification, or a link, from one of the person's organizations opens there, whichever of their
 * organizations the app was working in.
 *
 * FOUND ON OPENBOT CLOUD, 14 Dec 2026. Travis is in four organizations, and each one's Chief of Staff
 * sent him "Your morning brief" at the same minute. He was working in one and opened the other's: the
 * conversation page asked the organization he was working in for it, the server answered 404, and the
 * page said "Couldn't find that conversation." No notification said which organization it was about,
 * and no page moved to it.
 *
 * Here, in a real browser, Chromium and WebKit, with the real signed-in gate, the real frame and the
 * real conversation page, Dana is in Northwind Freight and her own organization. Every address a web
 * push opens (`/channel/<id>`, `/bots`, `/admin/plugins?request=<id>`) is opened:
 *
 *   - naming its organization (`?organization=`, as the server writes them now), from the same
 *     organization and from her other one: it opens on the thing itself, in its organization, and the
 *     address drops the name;
 *   - naming none (a server or a link from before): a conversation her organization doesn't have is
 *     looked for in her other one and opened there; a list opens where she works;
 *   - clicked while the app is already open (OpenBot Desktop's event, which the service worker's
 *     message does the same as): the same;
 *   - a conversation that is in none of hers: a plain state that says it was deleted, with the way
 *     home, never an error;
 *   - naming an organization she isn't in: a plain page that says so, with the way home.
 *
 *   OPENBOT_APP_BROWSER=1 OPENBOT_APP_ENGINES=chromium,webkit bun test app/tests/notification-organization-browser.test.tsx
 *
 * With OPENBOT_APP_SHOTS=<dir> each step is saved as notification-organization-<step>-<engine>-<width>-<theme>.png.
 */

/** Northwind's Chief of Staff's morning brief, a conversation with one Bot. */
const BRIEF = {
  id: "conv_morning_brief",
  name: "Chief of Staff",
  agentIds: ["general-assistant"],
  threadId: "thread-morning-brief",
  active: true,
  lastMessageAt: "2026-12-14T16:23:00.000Z",
};

/** A conversation that is in none of Dana's organizations. */
const GONE = "conv_deleted";

/** Two looks per engine, the desktop width light and a phone dark; all four when screenshots are asked for. */
const SHOWN: readonly Look[] = shots
  ? LOOKS
  : [
      { width: 1440, height: 900, theme: "light" },
      { width: 390, height: 844, theme: "dark" },
    ];
const DESKTOP: Look = { width: 1440, height: 900, theme: "light" };

/** The test's OpenBot, which also answers one conversation by its organization. */
class Server extends FakeServer {
  /** Each organization's conversations, by id. */
  conversations: Record<string, string[]> = { [NORTHWIND.id]: [BRIEF.id] };

  override answer(request: Request) {
    const url = new URL(request.url());
    const one = url.pathname.match(
      /^\/api\/v2\/organizations\/([^/]+)\/conversations\/([^/]+)$/,
    );
    if (one && request.method() === "GET") {
      const [, organization = "", id = ""] = one;
      return this.conversations[organization]?.includes(decodeURIComponent(id))
        ? {
            status: 200,
            json: GetConversationResponse.parse({
              conversation: conversationOf(BRIEF),
            }),
          }
        : {
            status: 404,
            json: problemBody(
              404,
              "Couldn't find that conversation.",
              "NOT_FOUND",
            ),
            contentType: "application/problem+json",
          };
    }
    return super.answer(request);
  }
}

function workingIn(organization: string): Server {
  const server = new Server();
  server.active = organization;
  return server;
}

const header = (page: Page) =>
  page.locator('[data-slot="conversation-header"]');
const gone = (page: Page) => page.locator('[data-slot="conversation-gone"]');
const otherOrganization = (page: Page) =>
  page.locator('[data-slot="other-organization"]');
const routine = (page: Page) =>
  page.locator('[data-slot="organization-routine"]');

/**
 * Sideways scroll, or a control a person can reach past the window's edge. The conversation page's
 * shut detail pane is inert and clipped to nothing at the right edge (layout/detail-panel.tsx), so
 * its close button is no control anybody can see or reach.
 */
async function cutOffReachable(page: Page) {
  return page.evaluate(() => ({
    sideways: document.documentElement.scrollWidth > innerWidth,
    cut: [...document.querySelectorAll("button, a")]
      .filter((control) => !control.closest("[inert]"))
      .filter((control) => {
        const rect = control.getBoundingClientRect();
        return (
          rect.width > 0 &&
          rect.height > 0 &&
          (rect.left < -0.5 || rect.right > innerWidth + 0.5)
        );
      })
      .filter((control) => !control.matches("[data-sidebar=rail]"))
      .map((control) => control.textContent?.trim() || control.tagName),
  }));
}

/** Until the page has drawn what an address came to: the conversation, a state, or a page's routine. */
async function landed(page: Page): Promise<void> {
  await header(page)
    .filter({ hasText: BRIEF.name })
    .or(gone(page))
    .or(otherOrganization(page))
    .or(page.getByRole("alert"))
    .or(routine(page).filter({ hasText: /\S/ }))
    .first()
    .waitFor({ timeout: 15_000 });
}

/** The conversation, open in Northwind, with nothing in its place. */
async function expectBriefInNorthwind(page: Page, server: Server) {
  await expectSettled(() =>
    header(page).filter({ hasText: BRIEF.name }).count(),
  ).toBe(1);
  await expectSettled(() => gone(page).count()).toBe(0);
  await expectSettled(() => otherOrganization(page).count()).toBe(0);
  expect(server.active).toBe(NORTHWIND.id);
  const at = new URL(page.url());
  expect(at.pathname).toBe(`/channel/${BRIEF.id}`);
  expect(at.searchParams.get("organization")).toBeNull();
}

beforeAll(async () => {
  if (asked) await start("notification-organization.fixture.tsx");
}, 120_000);

afterAll(async () => {
  await stop();
});

describe.skipIf(!asked)("a notification's address", () => {
  for (const engine of engines) {
    for (const from of [OWN, NORTHWIND])
      test(`to a conversation, naming its organization, opens it there from ${from.name}, in ${engine}`, async () => {
        const server = workingIn(from.id);
        const page = await open(
          engine,
          DESKTOP,
          server,
          `/channel/${BRIEF.id}?organization=${NORTHWIND.id}`,
        );
        try {
          await landed(page);
          await expectBriefInNorthwind(page, server);
          expect(server.switched).toEqual(
            from.id === NORTHWIND.id ? [] : [NORTHWIND.id],
          );
        } finally {
          await page.close();
        }
      }, 60_000);

    for (const look of SHOWN)
      test(`to a conversation, naming no organization, opens it in the one that has it, in ${engine}, ${look.width}, ${look.theme}`, async () => {
        const server = workingIn(OWN.id);
        const page = await open(engine, look, server, `/channel/${BRIEF.id}`);
        try {
          await landed(page);
          await shoot(page, "notification-organization", "found", engine, look);
          await expectBriefInNorthwind(page, server);
          expect(server.switched).toEqual([NORTHWIND.id]);
          // The conversation itself, with its composer: not a page that couldn't find it.
          await expectSettled(() =>
            page.getByRole("textbox", { name: "Message" }).count(),
          ).toBe(1);
          expect(await cutOffReachable(page)).toEqual({
            sideways: false,
            cut: [],
          });
        } finally {
          await page.close();
        }
      }, 60_000);

    test(`clicked while the app is open in another organization, opens the conversation in its own, in ${engine}`, async () => {
      const server = workingIn(OWN.id);
      const page = await open(engine, DESKTOP, server, "/");
      try {
        await landed(page);
        await expectSettled(() => routine(page).textContent()).toBe(
          "Morning briefing",
        );
        // As OpenBot Desktop asks an open window, and as the service worker's message does.
        await page.evaluate(
          (path) =>
            window.dispatchEvent(
              new CustomEvent("openbot:open", {
                detail: { path },
                cancelable: true,
              }),
            ),
          `/channel/${BRIEF.id}?organization=${NORTHWIND.id}`,
        );
        await header(page)
          .filter({ hasText: BRIEF.name })
          .waitFor({ timeout: 15_000 });
        await expectBriefInNorthwind(page, server);
        expect(server.switched).toEqual([NORTHWIND.id]);
      } finally {
        await page.close();
      }
    }, 60_000);

    for (const address of [
      { name: "Bots", path: "/bots", request: undefined },
      {
        name: "an app request",
        path: "/admin/plugins?request=req_9",
        request: "req_9",
      },
    ]) {
      const joiner = address.path.includes("?") ? "&" : "?";
      test(`to ${address.name}, naming its organization, opens it there, in ${engine}`, async () => {
        const server = workingIn(OWN.id);
        const page = await open(
          engine,
          DESKTOP,
          server,
          `${address.path}${joiner}organization=${NORTHWIND.id}`,
        );
        try {
          await landed(page);
          await expectSettled(() => routine(page).textContent()).toBe(
            "Northwind check",
          );
          expect(server.switched).toEqual([NORTHWIND.id]);
          const at = new URL(page.url());
          expect(at.pathname).toBe(address.path.split("?")[0] ?? "");
          expect(at.searchParams.get("organization")).toBeNull();
          expect(at.searchParams.get("request")).toBe(address.request ?? null);
        } finally {
          await page.close();
        }
      }, 60_000);

      test(`to ${address.name}, naming no organization, opens where the person works, in ${engine}`, async () => {
        const server = workingIn(OWN.id);
        const page = await open(engine, DESKTOP, server, address.path);
        try {
          await landed(page);
          await expectSettled(() => routine(page).textContent()).toBe(
            "Morning briefing",
          );
          expect(server.switched).toEqual([]);
          expect(new URL(page.url()).pathname).toBe(
            address.path.split("?")[0] ?? "",
          );
        } finally {
          await page.close();
        }
      }, 60_000);
    }

    for (const look of SHOWN) {
      test(`to a conversation in none of the person's organizations says it was deleted, with the way home, in ${engine}, ${look.width}, ${look.theme}`, async () => {
        const server = workingIn(OWN.id);
        const page = await open(engine, look, server, `/channel/${GONE}`);
        try {
          await landed(page);
          await shoot(page, "notification-organization", "gone", engine, look);
          await expectSettled(() => gone(page).count()).toBe(1);
          await expectSettled(() => gone(page).getAttribute("role")).toBe(
            "status",
          );
          await expectSettled(() =>
            gone(page).getByRole("heading", { level: 2 }).count(),
          ).toBe(1);
          await expectSettled(() =>
            gone(page).locator('a[href="/"]').count(),
          ).toBe(1);
          // Not an error, and nothing to type into.
          await expectSettled(() => page.getByRole("alert").count()).toBe(0);
          await expectSettled(() => page.getByRole("textbox").count()).toBe(0);
          expect(server.switched).toEqual([]);
          expect(server.active).toBe(OWN.id);
          expect(new URL(page.url()).pathname).toBe(`/channel/${GONE}`);
          expect(await cutOffReachable(page)).toEqual({
            sideways: false,
            cut: [],
          });
          // The way home goes home, where she works.
          await gone(page).locator('a[href="/"]').click();
          await expectSettled(() => new URL(page.url()).pathname).toBe("/");
          await expectSettled(() => routine(page).textContent()).toBe(
            "Morning briefing",
          );
        } finally {
          await page.close();
        }
      }, 60_000);

      test(`naming an organization the person isn't in says so, with the way home, in ${engine}, ${look.width}, ${look.theme}`, async () => {
        const server = workingIn(OWN.id);
        const page = await open(
          engine,
          look,
          server,
          `/channel/${BRIEF.id}?organization=org_elsewhere`,
        );
        try {
          await landed(page);
          await shoot(
            page,
            "notification-organization",
            "not-theirs",
            engine,
            look,
          );
          await expectSettled(() => otherOrganization(page).count()).toBe(1);
          await expectSettled(() =>
            otherOrganization(page).getByRole("heading", { level: 1 }).count(),
          ).toBe(1);
          await expectSettled(() => page.getByRole("alert").count()).toBe(0);
          expect(server.switched).toEqual([]);
          expect(new URL(page.url()).searchParams.get("organization")).toBe(
            "org_elsewhere",
          );
          expect(await cutOff(page)).toEqual({ sideways: false, cut: [] });
          await otherOrganization(page).locator('a[href="/"]').click();
          await expectSettled(() => routine(page).textContent()).toBe(
            "Morning briefing",
          );
          expect(server.switched).toEqual([]);
          expect(server.active).toBe(OWN.id);
          expect(new URL(page.url()).pathname).toBe("/");
          expect(
            new URL(page.url()).searchParams.get("organization"),
          ).toBeNull();
        } finally {
          await page.close();
        }
      }, 60_000);
    }
  }
});
