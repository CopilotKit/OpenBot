import { afterAll, beforeAll, describe, expect } from "bun:test";
import type { Page, Request } from "playwright-core";
import { expectSettled } from "../../tests/support/settled-read";
import { problemBody } from "./conversations-api";
import {
  asked,
  cutOff,
  engines,
  FakeServer,
  go,
  LOOKS,
  type Look,
  NORTHWIND,
  OWN,
  open,
  shoot,
  start,
  stop,
} from "./organization-notices-browser";
import { test } from "./renderer-crash";

/**
 * ASKING TO JOIN AN ORGANIZATION, AND ANSWERING, in a real browser with the real signed-in gate and
 * the real Organization settings page, at the desktop width and a phone's, light and dark:
 *
 *   - a link to an organization the person isn't in offers Request access, in the new design's card
 *     and on today's page: it opens the ask in place, sends the link's organization and the message
 *     with an idempotency key, says it was sent, and never names the organization, before or after;
 *     a refusal (more than 10 asks an hour) is said in the server's own words with the message kept;
 *   - an owner sees the requests waiting above the people on Organization settings, with a count on
 *     the way there; Approve and Decline post to their own addresses, the row goes and the page says
 *     so; a request somebody else answered says so and goes; one that needs a seat offers Add a seat.
 *     The rows and their buttons keep the design's values (prototype.html `.setBtn`, `.setActions`).
 *
 *   OPENBOT_APP_BROWSER=1 bun test app/tests/request-access-browser.test.tsx
 *
 * With OPENBOT_APP_SHOTS=<dir> each step is saved as request-access-<step>-<engine>-<width>-<theme>.png.
 */

/** An organization the person isn't in, named only by the link. */
const ELSEWHERE = "org_elsewhere";

/** What the server says past 10 asks an hour, with when to come back. */
const TOO_MANY =
  "You've asked to join organizations 10 times in the last hour. Try again in 40 minutes.";

const SAM = {
  id: "jr_sam",
  person: {
    id: "sam",
    email: "sam.ortiz@example.com",
    name: "Sam Ortiz",
    image: null,
  },
  message: "I run the Tuesday ops review and need the routines.",
  requestedAt: "2026-12-31T09:00:00.000Z",
};
const ANA = {
  id: "jr_ana",
  person: { id: "ana", email: "ana@example.com", name: null, image: null },
  message: null,
  requestedAt: "2026-12-30T09:00:00.000Z",
};
/** A request another admin answers while the page is open. */
const LEE = {
  id: "jr_lee",
  person: {
    id: "lee",
    email: "lee.park@example.com",
    name: "Lee Park",
    image: null,
  },
  message: null,
  requestedAt: "2026-12-29T09:00:00.000Z",
};
/** A request that needs a seat the plan doesn't have free. */
const KIM = {
  id: "jr_kim",
  person: {
    id: "kim",
    email: "kim@example.com",
    name: "Kim Adler",
    image: null,
  },
  message: null,
  requestedAt: "2026-12-28T09:00:00.000Z",
};

type JoinRequestRow = {
  id: string;
  person: { id: string; email: string; name: string | null; image: null };
  message: string | null;
  requestedAt: string;
};

/** Dana's OpenBot, offering the new design or today's, and the requests to join her own organization. */
class Server extends FakeServer {
  redesign = true;
  /** Refuse the next ask to join as the server does past 10 an hour. */
  tooMany = false;
  /** Each ask to join, as the server was sent it, with its idempotency key. */
  asks: { body: unknown; key: string | undefined }[] = [];
  /** The requests waiting for Dana's own organization. */
  joinRequests: JoinRequestRow[] = [];
  /** Each answer asked for, as `approve <id>` or `decline <id>`. */
  answered: string[] = [];

  override answer(request: Request) {
    const path = new URL(request.url()).pathname;
    const method = request.method();
    if (path.endsWith("/deployment"))
      return {
        status: 200,
        json: {
          generativeUi: true,
          selfHostBanner: false,
          localEvaluation: false,
          edition: "team",
          authProviders: [],
          ssoConfigured: false,
          ssoRequired: false,
          hostedSignIn: false,
          redesign: this.redesign,
          redesignBeforeSignIn: this.redesign,
        },
      };
    if (path === "/api/v2/people/me/join-requests" && method === "POST") {
      this.asks.push({
        body: request.postDataJSON(),
        key: request.headers()["idempotency-key"],
      });
      if (this.tooMany)
        return {
          status: 429,
          json: problemBody(429, TOO_MANY, "RATE_LIMITED"),
          contentType: "application/problem+json",
          headers: { "Retry-After": "2400" },
        };
      // No body at all, as the server answers (JSON.stringify(undefined) sends none).
      return { status: 202, json: undefined };
    }
    if (path.endsWith("/join-requests") && method === "GET")
      this.asked.push(path);
    // The owner's page reads the invitations sent too: none, so the page around the requests is whole.
    if (path === `/api/v2/organizations/${OWN.id}/invitations`)
      return { status: 200, json: { invitations: [], nextCursor: null } };
    const base = `/api/v2/organizations/${OWN.id}/join-requests`;
    if (path === base && method === "GET")
      return {
        status: 200,
        json: { joinRequests: this.joinRequests, nextCursor: null },
      };
    const answer = path.match(
      new RegExp(`^${base}/([^/]+)/(approve|decline)$`),
    );
    if (answer && method === "POST") {
      const [, id = "", verb = ""] = answer;
      this.answered.push(`${verb} ${id}`);
      if (id === LEE.id) {
        // Another admin got there first: gone from the list, and refused as already answered.
        this.joinRequests = this.joinRequests.filter((one) => one.id !== id);
        return {
          status: 409,
          json: problemBody(
            409,
            "This request was already answered.",
            "CONFLICT",
          ),
          contentType: "application/problem+json",
        };
      }
      if (id === KIM.id && verb === "approve")
        return {
          status: 402,
          json: {
            ...problemBody(
              402,
              "Your plan has no free seat for another member. Add a seat to let them in.",
              "SEAT_REQUIRED",
            ),
            addSeatUrl: "/settings/billing/seats",
          },
          contentType: "application/problem+json",
        };
      const asking = this.joinRequests.find((one) => one.id === id);
      this.joinRequests = this.joinRequests.filter((one) => one.id !== id);
      return verb === "approve"
        ? {
            status: 200,
            json: {
              member: {
                id: asking?.person.id ?? id,
                email: asking?.person.email ?? "",
                name: asking?.person.name ?? null,
                image: null,
                role: "member",
                joinedAt: "2026-12-31T10:00:00.000Z",
                removable: true,
                assignableRoles: [],
              },
            },
          }
        : { status: 204, json: undefined };
    }
    return super.answer(request);
  }
}

const card = (page: Page) => page.locator("[data-first-visit][data-gate]");
const todays = (page: Page) => page.locator('[data-slot="other-organization"]');

/** The page for the link, in the design the server offers, opened from a page of their own. */
async function openLink(
  engine: string,
  look: Look,
  server: Server,
): Promise<Page> {
  server.active = NORTHWIND.id;
  const page = await open(engine, look, server, `/?organization=${ELSEWHERE}`);
  await page
    .getByRole("button", { name: "Request access" })
    .waitFor({ timeout: 15_000 });
  return page;
}

/** Everything the page says: never the organization the link names. */
async function words(page: Page): Promise<string> {
  // at once: what the page says at this moment is what's checked, whatever it says next.
  return (await page.locator("body").innerText()) ?? "";
}

beforeAll(async () => {
  if (asked) await start("request-access.fixture.tsx");
}, 120_000);

afterAll(async () => {
  await stop();
});

describe.skipIf(!asked)("asking to join an organization, and answering", () => {
  for (const engine of engines)
    for (const look of LOOKS) {
      test(`the access-lost card asks to join in place, sends the link's organization and the message, and never names it, in ${engine}, ${look.width}, ${look.theme}`, async () => {
        const server = new Server();
        const page = await openLink(engine, look, server);
        try {
          await shoot(page, "request-access", "closed", engine, look);
          expect(await words(page)).not.toContain(ELSEWHERE);
          const ask = card(page).getByRole("button", {
            name: "Request access",
          });
          expect(await ask.evaluate((one) => one.tagName)).toBe("BUTTON");
          await ask.click();
          const message = card(page).getByRole("textbox");
          await expectSettled(() => message.count()).toBe(1);
          await expectSettled(() =>
            message.evaluate((one) => one === document.activeElement),
          ).toBe(true);
          await message.fill("I run the Tuesday ops review.");
          await shoot(page, "request-access", "form", engine, look);
          expect(await cutOff(page)).toEqual({ sideways: false, cut: [] });
          await card(page)
            .getByRole("button", { name: "Send request" })
            .click();
          await expectSettled(() => server.asks.map((one) => one.body)).toEqual(
            [
              {
                organizationId: ELSEWHERE,
                message: "I run the Tuesday ops review.",
              },
            ],
          );
          expect(server.asks[0]?.key).toBeTruthy();
          // Sent: the ask is closed, the page says so, and there's nothing more to press but the way home.
          await expectSettled(() =>
            card(page).getByRole("textbox").count(),
          ).toBe(0);
          await expectSettled(() =>
            card(page).getByRole("button", { name: "Request access" }).count(),
          ).toBe(0);
          await expectSettled(() =>
            card(page).getByRole("status").count(),
          ).toBe(1);
          await shoot(page, "request-access", "sent", engine, look);
          expect(await words(page)).not.toContain(ELSEWHERE);
          expect(server.switched).toEqual([]);
          expect(await cutOff(page)).toEqual({ sideways: false, cut: [] });
        } finally {
          await page.close();
        }
      }, 60_000);

      test(`a refusal past 10 asks an hour is said in the server's words, with the message kept, in ${engine}, ${look.width}, ${look.theme}`, async () => {
        const server = new Server();
        server.tooMany = true;
        const page = await openLink(engine, look, server);
        try {
          await card(page)
            .getByRole("button", { name: "Request access" })
            .click();
          await card(page).getByRole("textbox").fill("Please let me in.");
          await card(page)
            .getByRole("button", { name: "Send request" })
            .click();
          await expectSettled(async () =>
            (await card(page).getByRole("alert").innerText()).trim(),
          ).toBe(TOO_MANY);
          await expectSettled(() =>
            card(page).getByRole("textbox").inputValue(),
          ).toBe("Please let me in.");
          await shoot(page, "request-access", "refused", engine, look);
          expect(await cutOff(page)).toEqual({ sideways: false, cut: [] });
          // Asking again is fine: the same press sends again.
          server.tooMany = false;
          await card(page)
            .getByRole("button", { name: "Send request" })
            .click();
          await expectSettled(() => server.asks.length).toBe(2);
          await expectSettled(() =>
            card(page).getByRole("textbox").count(),
          ).toBe(0);
        } finally {
          await page.close();
        }
      }, 60_000);

      test(`today's page asks to join the same way, in ${engine}, ${look.width}, ${look.theme}`, async () => {
        const server = new Server();
        server.redesign = false;
        const page = await openLink(engine, look, server);
        try {
          await expectSettled(() => card(page).count()).toBe(0);
          await shoot(page, "request-access", "today-closed", engine, look);
          await todays(page)
            .getByRole("button", { name: "Request access" })
            .click();
          await todays(page).getByRole("textbox").fill("For the ops review.");
          await shoot(page, "request-access", "today-form", engine, look);
          await todays(page)
            .getByRole("button", { name: "Send request" })
            .click();
          await expectSettled(() => server.asks.map((one) => one.body)).toEqual(
            [{ organizationId: ELSEWHERE, message: "For the ops review." }],
          );
          await expectSettled(() =>
            todays(page).getByRole("textbox").count(),
          ).toBe(0);
          await shoot(page, "request-access", "today-sent", engine, look);
          expect(await words(page)).not.toContain(ELSEWHERE);
          expect(await cutOff(page)).toEqual({ sideways: false, cut: [] });
        } finally {
          await page.close();
        }
      }, 60_000);

      test(`an owner answers the requests above the people, with a count on the way there, in ${engine}, ${look.width}, ${look.theme}`, async () => {
        const server = new Server();
        server.active = OWN.id;
        server.joinRequests = [SAM, ANA, LEE, KIM];
        const page = await open(engine, look, server, "/");
        try {
          // The way there carries the count, said as part of its name.
          const count = page.locator('[data-slot="invitation-count"]');
          await expectSettled(() => count.getAttribute("aria-label")).toBe(
            "4 requests to join",
          );
          await go(page, "/settings/organization");
          const section = page.locator("section#join-requests");
          await expectSettled(() =>
            section.locator("[data-join-request]").count(),
          ).toBe(4);
          await shoot(page, "request-access", "requests", engine, look);
          // Above the people.
          expect(
            await page.evaluate(() => {
              const sections = [
                ...document.querySelectorAll('[data-slot="page-section"]'),
              ];
              const requests = sections.findIndex(
                (one) => one.id === "join-requests",
              );
              const members = sections.findIndex((one) =>
                one.querySelector('[data-member], [data-slot="member-row"]'),
              );
              return members === -1 || requests < members;
            }),
          ).toBe(true);
          await expectLayout(page, look);
          expect(await cutOff(page)).toEqual({ sideways: false, cut: [] });

          const membersRead = () =>
            server.asked.filter((one) => one === `${OWN.id} /members`).length;
          const readBefore = membersRead();
          await section
            .getByRole("button", { name: "Approve Sam Ortiz" })
            .click();
          await expectSettled(() => server.answered).toEqual([
            `approve ${SAM.id}`,
          ]);
          await expectSettled(() =>
            section.locator(`[data-join-request="${SAM.id}"]`).count(),
          ).toBe(0);
          await expectSettled(() => section.getByRole("status").count()).toBe(
            1,
          );
          // A new member: the members are read again.
          await expectSettled(() => membersRead()).toBeGreaterThan(readBefore);
          await shoot(page, "request-access", "approved", engine, look);

          await section
            .getByRole("button", { name: `Decline ${ANA.person.email}` })
            .click();
          await expectSettled(() => server.answered.at(-1)).toBe(
            `decline ${ANA.id}`,
          );
          await expectSettled(() =>
            section.locator(`[data-join-request="${ANA.id}"]`).count(),
          ).toBe(0);

          // Answered by somebody else meanwhile: said, and the row goes.
          await section
            .getByRole("button", { name: "Decline Lee Park" })
            .click();
          await expectSettled(() =>
            section.locator(`[data-join-request="${LEE.id}"]`).count(),
          ).toBe(0);
          await expectSettled(() =>
            section.locator('[role="status"]:not([data-done])').count(),
          ).toBe(1);
          await expectSettled(() => section.getByRole("alert").count()).toBe(0);

          // No seat free: the way to add one, beside the server's sentence.
          await section
            .getByRole("button", { name: "Approve Kim Adler" })
            .click();
          await expectSettled(() =>
            section.locator('a[data-answer="add-seat"]').count(),
          ).toBe(1);
          await expectSettled(() =>
            section.locator('a[data-answer="add-seat"]').getAttribute("href"),
          ).toStartWith("/settings/billing/seats");
          await expectSettled(() => section.getByRole("alert").count()).toBe(1);
          await expectSettled(() =>
            section.locator(`[data-join-request="${KIM.id}"]`).count(),
          ).toBe(1);
          await shoot(page, "request-access", "seat", engine, look);
          expect(await cutOff(page)).toEqual({ sideways: false, cut: [] });
          // at once: settled above; the sentence starts where the person's words do.
          const lefts = await page.evaluate(() => {
            const row = document.querySelector("[data-join-request]");
            const title = row?.querySelector('[data-slot="item-title"]');
            const said = document.querySelector(
              '[data-slot="join-request-error"]',
            );
            if (!title || !said) return null;
            const indent = Number.parseFloat(
              getComputedStyle(said).paddingLeft,
            );
            return {
              title: title.getBoundingClientRect().left,
              said: said.getBoundingClientRect().left + indent,
            };
          });
          expect(lefts).not.toBeNull();
          expect(
            Math.abs((lefts?.title ?? 0) - (lefts?.said ?? 99)),
          ).toBeLessThan(2);
        } finally {
          await page.close();
        }
      }, 90_000);
    }

  test("a member who isn't an owner or an admin sees no requests and reads none", async () => {
    const engine = engines[0] ?? "chromium";
    const look = LOOKS[0];
    const server = new Server();
    server.active = NORTHWIND.id;
    server.joinRequests = [SAM];
    const page = await open(engine, look, server, "/settings/organization");
    try {
      await page
        .locator('[data-slot="page-section"]')
        .first()
        .waitFor({ timeout: 15_000 });
      await expectSettled(() =>
        page.locator("section#join-requests").count(),
      ).toBe(0);
      await expectSettled(() =>
        page.locator('[data-slot="invitation-count"]').count(),
      ).toBe(0);
      expect(server.asked.some((one) => one.endsWith("/join-requests"))).toBe(
        false,
      );
    } finally {
      await page.close();
    }
  }, 60_000);
});

/**
 * The rows and their answers at the design's values (prototype.html): Approve filled in ink and
 * Decline outlined, 36px tall, 13px at weight 540, 7px apart, on the row's right at the desktop
 * width; under the person, 44px tall, on a phone.
 */
async function expectLayout(page: Page, look: Look) {
  const measured = await page.evaluate(() => {
    const row = document.querySelector("[data-join-request]");
    const approve = row?.querySelector('[data-answer="approve"]');
    const decline = row?.querySelector('[data-answer="decline"]');
    const title = row?.querySelector('[data-slot="item-title"]');
    if (!row || !approve || !decline || !title) return null;
    const box = (element: Element) => element.getBoundingClientRect();
    const style = getComputedStyle(approve);
    const ink = document.createElement("span");
    // The ink itself, not a utility class the test's own build may leave out.
    ink.style.backgroundColor = "var(--foreground)";
    document.body.append(ink);
    const inkColor = getComputedStyle(ink).backgroundColor;
    ink.remove();
    return {
      approve: {
        height: box(approve).height,
        fontSize: style.fontSize,
        fontWeight: style.fontWeight,
        background: style.backgroundColor,
        right: box(approve).right,
        left: box(approve).left,
        top: box(approve).top,
      },
      decline: {
        height: box(decline).height,
        border: getComputedStyle(decline).borderTopWidth,
        left: box(decline).left,
        right: box(decline).right,
        top: box(decline).top,
      },
      title: {
        top: box(title).top,
        bottom: box(title).bottom,
        left: box(title).left,
      },
      row: { right: box(row).right, height: box(row).height },
      inkColor,
    };
  });
  expect(measured).not.toBeNull();
  if (!measured) return;
  expect(measured.approve.fontSize).toBe("13px");
  expect(measured.approve.fontWeight).toBe("540");
  expect(measured.approve.background).toBe(measured.inkColor);
  expect(measured.decline.border).toBe("1px");
  expect(Math.round(measured.decline.left - measured.approve.right)).toBe(7);
  expect(measured.row.height).toBeGreaterThanOrEqual(44);
  if (look.width >= 1024) {
    expect(Math.round(measured.approve.height)).toBe(36);
    expect(Math.round(measured.decline.height)).toBe(36);
    // On the row's right, beside the person.
    expect(measured.decline.top).toBeLessThan(measured.title.bottom + 24);
    expect(Math.abs(measured.row.right - measured.decline.right)).toBeLessThan(
      12,
    );
  } else {
    expect(Math.round(measured.approve.height)).toBe(44);
    // Under the person, on a line of their own.
    expect(measured.approve.top).toBeGreaterThan(measured.title.bottom);
    // In line with the person's words.
    expect(Math.abs(measured.approve.left - measured.title.left)).toBeLessThan(
      2,
    );
  }
}
