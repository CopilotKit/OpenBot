import { afterAll, beforeAll, describe, expect } from "bun:test";
import type { Browser, Page } from "playwright-core";
import { ME_PATH, meResponse } from "./accounts-api";
import { bundle } from "./artifacts-screens.harness";
import { launchBrowserEngines } from "./browser-engines";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";
import {
  answerGroupRead,
  conversationPath,
  type GroupFixture,
} from "./conversations-api";
import {
  AT_ONCE_MS,
  alerts,
  deferred,
  engines,
  HeldServer,
  ORGANIZATION,
  openScreen,
  pressUntil,
  shoot,
  shows,
  style,
  THEMES,
} from "./press-at-once.harness";
import { test } from "./renderer-crash";
import { expectSettled } from "../../tests/support/settled-read";

/**
 * Who is in a group, added and taken out from its People dialog, answers in the frame it is pressed
 * in, in a real browser.
 *
 * FOUND IN THE WHOLE-APP SWEEP: adding someone waited for the server and then for the whole group to
 * be read again before they were listed, and taking someone out greyed out every Remove for as long
 * as the server and the read of the group and every conversation list took.
 *
 * So, with the server held: someone chosen is listed at once, saying "Adding…" until the server has
 * added them, and leaves again with the server's reason if it refuses; someone taken out stays
 * listed, their Remove waiting and nobody else's, until the server has taken them out, and then
 * leaves without waiting for the group to be read again.
 *
 *   OPENBOT_APP_BROWSER=1 bun test app/tests/group-people-at-once-browser.test.tsx
 *
 * Chromium by default; OPENBOT_APP_ENGINES=chromium,webkit adds WebKit. With OPENBOT_APP_SHOTS=<dir>
 * the dialog is saved before, during and after each press, light and dark.
 */
const asked = process.env.OPENBOT_APP_BROWSER === "1";

const person = (userId: string, email: string, name: string | null) => ({
  userId,
  email,
  name,
  creator: false,
});
const ME = { ...person("me", "me@example.test", null), creator: true };
const ALEX = person("u2", "alex@example.test", "Alex Rivera");
const SAM = person("u3", "sam@example.test", "Sam Okafor");

const member = (id: string, email: string, name: string | null) => ({
  id,
  email,
  name,
  image: null,
  role: "member" as const,
  joinedAt: "2026-11-01T09:00:00.000Z",
  removable: true,
  assignableRoles: [],
});
const MEMBERS = [
  member("me", "me@example.test", null),
  member("u2", "alex@example.test", "Alex Rivera"),
  member("u3", "sam@example.test", "Sam Okafor"),
];

class Server extends HeldServer {
  people: GroupFixture["people"];
  constructor(people: GroupFixture["people"]) {
    super();
    this.people = people;
  }
  write(method: string, url: URL) {
    if (
      method === "POST" &&
      url.pathname === conversationPath("group-1", "/members")
    ) {
      this.people = [...this.people, SAM];
      return Response.json({ personId: SAM.userId }, { status: 201 });
    }
    const gone = this.people.find(
      (one) =>
        url.pathname === conversationPath("group-1", `/members/${one.userId}`),
    );
    if (method === "DELETE" && gone) {
      this.people = this.people.filter((one) => one !== gone);
      return new Response(null, { status: 204 });
    }
    return undefined;
  }
  read(url: URL) {
    if (url.pathname === ME_PATH)
      return meResponse({
        user: { id: "me", role: "user", email: "me@example.test" },
      });
    if (url.pathname === `${ORGANIZATION}/members`) {
      const typed = (url.searchParams.get("search") ?? "").toLowerCase();
      return Response.json({
        members: MEMBERS.filter(
          (one) =>
            one.email.includes(typed) ||
            one.name?.toLowerCase().includes(typed),
        ),
        nextCursor: null,
      });
    }
    return answerGroupRead(url.href, { method: "GET" }, "group-1", {
      bots: [],
      people: this.people,
      messages: [],
    });
  }
}

const browsers: [string, Browser][] = [];
let script: string;

beforeAll(async () => {
  if (!asked) return;
  script = await bundle("group-people-at-once.fixture.tsx");
  const playwright = await import("playwright-core");
  await launchBrowserEngines(
    playwright,
    process.env.OPENBOT_APP_ENGINES,
    browsers,
  );
}, 120_000);

afterAll(async () => {
  for (const [, browser] of browsers) await browser.close();
}, BROWSER_TEARDOWN_MS);

/** The People dialog open, answered by `server`. */
async function dialog(
  engine: string,
  server: Server,
  theme: (typeof THEMES)[number],
): Promise<Page> {
  const browser = browsers.find(([name]) => name === engine)?.[1];
  if (!browser) throw new Error(`no ${engine}`);
  const count = `${server.people.length} people`;
  const page = await openScreen({
    browser,
    script,
    server,
    path: "/",
    ready: count,
    theme,
  });
  await page.getByRole("button", { name: count }).click();
  await page.getByText("People in this group").waitFor();
  // Styled for what the dialog draws, which the page's first stylesheet was not built for.
  await style(page);
  return page;
}

/** Type into the dialog's search and wait for `name`'s option, styled as it is drawn. */
async function find(page: Page, typed: string, name: RegExp) {
  await page.getByRole("combobox", { name: "Name or email" }).fill(typed);
  const option = page.getByRole("option", { name });
  await option.waitFor();
  await style(page);
  return option;
}

describe.skipIf(!asked)("who is in a group answers at once", () => {
  for (const engine of engines)
    for (const theme of THEMES) {
      test(`someone added is listed at once, said to be on the way, in ${engine}, ${theme}`, async () => {
        const server = new Server([ME, ALEX]);
        const page = await dialog(engine, server, theme);
        try {
          await shoot(page, `group-add-before-${engine}-${theme}`);
          const sam = await find(page, "sam", /^Sam Okafor,/);
          server.writes = deferred();
          const start = Date.now();
          await sam.click();
          expect(
            await shows(page, { text: "Adding…", present: true }, 1_000),
          ).toBe(true);
          console.log(
            `[${engine}] Sam listed, adding: within ${Date.now() - start} ms of the click`,
          );
          await expectSettled(() =>
            page.getByText("Sam Okafor").count(),
          ).toBeGreaterThan(0);
          await shoot(page, `group-add-pending-${engine}-${theme}`);
          server.reads = deferred();
          server.writes.release();
          expect(await shows(page, { text: "Adding…", present: false })).toBe(
            true,
          );
          expect(await alerts(page)).toEqual([]);
          server.reads.release();
          await shoot(page, `group-add-after-${engine}-${theme}`);
        } finally {
          server.releaseAll();
          await page.close();
        }
      }, 30_000);

      test(`someone the server refuses to add leaves again and the dialog says why, in ${engine}, ${theme}`, async () => {
        const server = new Server([ME, ALEX]);
        const page = await dialog(engine, server, theme);
        try {
          const sam = await find(page, "sam", /^Sam Okafor,/);
          server.writes = deferred();
          server.refuse = "Sam can't be added to this group.";
          await sam.click();
          expect(
            await shows(page, { text: "Adding…", present: true }, 1_000),
          ).toBe(true);
          server.writes.release();
          expect(await shows(page, { text: "Adding…", present: false })).toBe(
            true,
          );
          expect(await alerts(page)).toContain(
            "Sam can't be added to this group.",
          );
          await shoot(page, `group-add-refused-${engine}-${theme}`);
        } finally {
          server.releaseAll();
          await page.close();
        }
      }, 30_000);

      test(`someone taken out waits on their own row, then leaves on the server's answer, in ${engine}, ${theme}`, async () => {
        const server = new Server([ME, ALEX, SAM]);
        const page = await dialog(engine, server, theme);
        try {
          await shoot(page, `group-remove-before-${engine}-${theme}`);
          server.writes = deferred();
          const ms = await pressUntil(
            page,
            { button: "Remove alex@example.test" },
            { button: "Remove alex@example.test", disabled: true },
          );
          console.log(`[${engine}] Remove waiting: ${ms.toFixed(1)} ms`);
          expect(ms).toBeLessThan(AT_ONCE_MS);
          // Still listed, and Sam's Remove as it was.
          await expectSettled(() => page.getByText("Alex Rivera").count()).toBe(
            1,
          );
          expect(
            await shows(
              page,
              { button: "Remove sam@example.test", disabled: false },
              0,
            ),
          ).toBe(true);
          await shoot(page, `group-remove-pending-${engine}-${theme}`);
          server.reads = deferred();
          server.writes.release();
          expect(
            await shows(page, { text: "Alex Rivera", present: false }),
          ).toBe(true);
          server.reads.release();
          await shoot(page, `group-remove-after-${engine}-${theme}`);
        } finally {
          server.releaseAll();
          await page.close();
        }
      }, 30_000);
    }
});
