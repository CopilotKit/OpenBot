import { afterAll, beforeAll, describe, expect } from "bun:test";
import type { Browser, Page } from "playwright-core";
import type { Team, TeamMember } from "@/lib/api/generated/model";
import { atTestEnd, waitUntil } from "../../tests/support/wait-until";
import { personBody } from "./accounts-api";
import { bundle } from "./artifacts-screens.harness";
import { launchBrowserEngines } from "./browser-engines";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";
import {
  alerts,
  deferred,
  engines,
  HeldServer,
  ORGANIZATION,
  openScreen,
  shoot,
  shows,
  style,
  THEMES,
} from "./press-at-once.harness";
import { test } from "./renderer-crash";
import { expectSettled } from "../../tests/support/settled-read";

/**
 * A team's page answers a press in the frame it is made in, in a real browser.
 *
 * FOUND IN THE WHOLE-APP SWEEP: Remove and Leave kept every Remove, Leave and role control on the
 * page disabled until the server and a read of every team's page, people and models had answered;
 * changing one person's role did the same; and the Models dialog stayed on "Saving…" until every
 * teams read and the model catalogue had been read again.
 *
 * So, with the server held: someone taken out is off the list from the press and back with the
 * server's reason if it refuses; a role picked shows at once on that row alone; and Leave team
 * closes on the server's answer, with every read after it still out. The Models dialog closing on
 * the server's answer is held in team-models.test.tsx.
 *
 *   OPENBOT_APP_BROWSER=1 bun test app/tests/teams-presses-at-once-browser.test.tsx
 *
 * Chromium by default; OPENBOT_APP_ENGINES=chromium,webkit adds WebKit. With OPENBOT_APP_SHOTS=<dir>
 * the page is saved before, during and after each press, light and dark.
 */
const asked = process.env.OPENBOT_APP_BROWSER === "1";

const person = (id: string, name: string, email: string) => ({
  id,
  name,
  email,
});
const DANA = person(
  "dana",
  "Dana Whitfield",
  "dana.whitfield@northwind.example",
);
const SAM = person("sam", "Sam Ortiz", "sam.ortiz@northwind.example");
const PRIYA = person("priya", "Priya Nair", "priya.nair@northwind.example");
const PEOPLE = [DANA, SAM, PRIYA];

const member = (
  who: (typeof PEOPLE)[number],
  role: TeamMember["role"],
): TeamMember => ({
  id: who.id,
  email: who.email,
  name: who.name,
  image: null,
  role,
  isCaller: who.id === DANA.id,
  joinedAt: "2026-11-15T09:13:02.000Z",
});

const SALES: Team = {
  id: "team_sales",
  name: "Sales",
  description: "Everybody who sells.",
  parentTeamId: null,
  source: "openbot",
  memberCount: 3,
  role: "maintainer",
  canManage: true,
  canMove: true,
  canDelete: true,
  createdAt: "2026-11-15T09:12:40.000Z",
};

class Server extends HeldServer {
  members = [
    member(DANA, "maintainer"),
    member(SAM, "member"),
    member(PRIYA, "member"),
  ];
  models: string[] | null = null;

  write(method: string, url: URL, body: unknown) {
    const path = url.pathname;
    const one = /\/teams\/team_sales\/members\/([^/]+)$/.exec(path);
    if (one && method === "DELETE") {
      this.members = this.members.filter((each) => each.id !== one[1]);
      return new Response(null, { status: 204 });
    }
    if (one && method === "PUT") {
      const role = (body as { role: TeamMember["role"] }).role;
      this.members = this.members.map((each) =>
        each.id === one[1] ? { ...each, role } : each,
      );
      const changed = this.members.find((each) => each.id === one[1]);
      return Response.json({ member: changed });
    }
    if (path.endsWith("/teams/team_sales/models")) {
      this.models =
        method === "DELETE" ? null : (body as { models: string[] }).models;
      return method === "DELETE"
        ? new Response(null, { status: 204 })
        : Response.json({
            models: this.models,
            updatedBy: DANA.id,
            updatedAt: "2026-11-19T09:00:00.000Z",
          });
    }
    return undefined;
  }

  read(url: URL) {
    const path = url.pathname;
    if (path === `${ORGANIZATION}/deployment`)
      return Response.json({
        generativeUi: true,
        selfHostBanner: false,
        localEvaluation: false,
        edition: "team",
        authProviders: [],
        ssoConfigured: false,
        ssoRequired: false,
      });
    if (path === `${ORGANIZATION}/people/me`)
      return Response.json({
        person: personBody({ ...DANA, role: "admin" }),
        openbotVersion: "v1.2.12",
      });
    if (path === `${ORGANIZATION}/members`)
      return Response.json({
        members: PEOPLE.map((one) => ({
          id: one.id,
          email: one.email,
          name: one.name,
          image: null,
          role: one === DANA ? "admin" : "member",
          joinedAt: "2026-11-01T09:00:00.000Z",
          removable: false,
          assignableRoles: [],
        })),
        nextCursor: null,
      });
    if (path === `${ORGANIZATION}/teams`)
      return Response.json({
        teams: [{ ...SALES, memberCount: this.members.length }],
        canCreate: true,
        nextCursor: null,
      });
    if (path === `${ORGANIZATION}/teams/team_sales`)
      return Response.json({
        team: { ...SALES, memberCount: this.members.length },
      });
    if (path === `${ORGANIZATION}/teams/team_sales/members`)
      return Response.json({ members: this.members, nextCursor: null });
    if (path === `${ORGANIZATION}/teams/team_sales/models`)
      return Response.json({
        models: this.models,
        updatedBy: this.models ? DANA.id : null,
        updatedAt: this.models ? "2026-11-19T09:00:00.000Z" : null,
      });
    return undefined;
  }
}

const browsers: [string, Browser][] = [];
let script: string;

beforeAll(async () => {
  if (!asked) return;
  script = await bundle("teams-screens.fixture.tsx");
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

/** The Sales team's page, answered by `server`. */
async function salesPage(
  engine: string,
  server: Server,
  theme: (typeof THEMES)[number],
): Promise<Page> {
  const browser = browsers.find(([name]) => name === engine)?.[1];
  if (!browser) throw new Error(`no ${engine}`);
  return openScreen({
    browser,
    script,
    server,
    path: "/settings/teams/team_sales",
    ready: "Priya Nair",
    theme,
  });
}

/** Whether a control named `name` is disabled now. */
const disabled = (page: Page, name: string) =>
  page.evaluate(
    (name) =>
      [...document.querySelectorAll("button")].some(
        (button) =>
          (button.getAttribute("aria-label") === name ||
            button.textContent?.trim() === name) &&
          (button.disabled || button.getAttribute("data-disabled") !== null),
      ),
    name,
  );

describe.skipIf(!asked)("a team's page answers at once", () => {
  for (const engine of engines)
    for (const theme of THEMES) {
      test(`someone taken out is off the list from the press, in ${engine}, ${theme}`, async () => {
        const server = new Server();
        const page = await salesPage(engine, server, theme);
        try {
          await shoot(page, `team-remove-before-${engine}-${theme}`);
          server.writes = deferred();
          const start = Date.now();
          await page.getByRole("button", { name: "Remove Sam Ortiz" }).click();
          expect(
            await shows(page, { text: "Sam Ortiz", present: false }, 1_000),
          ).toBe(true);
          console.log(
            `[${engine}] Sam off the list: within ${Date.now() - start} ms of the click`,
          );
          expect(await disabled(page, "Remove Priya Nair")).toBe(false);
          expect(await disabled(page, "Leave team")).toBe(false);
          await shoot(page, `team-remove-pending-${engine}-${theme}`);
          server.reads = deferred();
          server.writes.release();
          expect(await shows(page, { text: "Sam Ortiz", present: false })).toBe(
            true,
          );
          server.reads.release();
          await shoot(page, `team-remove-after-${engine}-${theme}`);
        } finally {
          server.releaseAll();
          await page.close();
        }
      }, 30_000);

      test(`someone the server won't take out is back with its reason, in ${engine}, ${theme}`, async () => {
        const server = new Server();
        const page = await salesPage(engine, server, theme);
        try {
          server.writes = deferred();
          server.refuse = "Only a maintainer can take people out of Sales.";
          await page.getByRole("button", { name: "Remove Sam Ortiz" }).click();
          expect(
            await shows(page, { text: "Sam Ortiz", present: false }, 1_000),
          ).toBe(true);
          server.writes.release();
          expect(await shows(page, { text: "Sam Ortiz", present: true })).toBe(
            true,
          );
          expect(await alerts(page)).toContain(
            "Only a maintainer can take people out of Sales.",
          );
          await shoot(page, `team-remove-refused-${engine}-${theme}`);
        } finally {
          server.releaseAll();
          await page.close();
        }
      }, 30_000);

      test(`a role picked shows at once on its own row, in ${engine}, ${theme}`, async () => {
        const server = new Server();
        const page = await salesPage(engine, server, theme);
        // In a hook, not a `finally`: a wait below that never ends never reaches a `finally`.
        atTestEnd(async () => {
          server.releaseAll();
          await page.close();
        });
        await page.getByRole("combobox", { name: "Role of Sam Ortiz" }).click();
        const maintainer = page.getByRole("option", { name: "Maintainer" });
        await maintainer.waitFor();
        await style(page);
        server.writes = deferred();
        await maintainer.click();
        const role = page.getByRole("combobox", {
          name: "Role of Sam Ortiz",
        });
        // Shown while the write is still held: that the server has not answered is what makes it at
        // once, so the test's own limit, not a clock here, ends a role that never shows.
        await waitUntil(
          async () => (await role.textContent())?.includes("Maintainer"),
          "Maintainer on Sam Ortiz's row while the write is held",
        );
        await expectSettled(async () => await role.textContent()).toContain(
          "Maintainer",
        );
        expect(await disabled(page, "Remove Priya Nair")).toBe(false);
        await shoot(page, `team-role-pending-${engine}-${theme}`);
        server.writes.release();
        await waitUntil(
          async () => (await role.getAttribute("data-disabled")) === null,
          "Sam Ortiz's role picker to be enabled once the write is answered",
        );
        await expectSettled(
          async () => await role.getAttribute("data-disabled"),
        ).toBeNull();
        await expectSettled(async () => await role.textContent()).toContain(
          "Maintainer",
        );
        await shoot(page, `team-role-after-${engine}-${theme}`);
      }, 30_000);

      test(`Leave team closes when the server has taken you out, in ${engine}, ${theme}`, async () => {
        const server = new Server();
        const page = await salesPage(engine, server, theme);
        try {
          await page.getByRole("button", { name: "Leave team" }).click();
          const leave = page
            .getByRole("dialog")
            .getByRole("button", { name: "Leave team" });
          await leave.waitFor();
          await style(page);
          await shoot(page, `team-leave-before-${engine}-${theme}`);
          server.writes = deferred();
          await leave.click();
          expect(
            await shows(page, { text: "Leaving…", present: true }, 1_000),
          ).toBe(true);
          await shoot(page, `team-leave-pending-${engine}-${theme}`);
          server.reads = deferred();
          server.writes.release();
          await page.getByRole("dialog").waitFor({ state: "detached" });
          server.reads.release();
          await shoot(page, `team-leave-after-${engine}-${theme}`);
        } finally {
          server.releaseAll();
          await page.close();
        }
      }, 30_000);
    }
});
