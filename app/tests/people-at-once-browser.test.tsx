import { afterAll, describe, expect } from "bun:test";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Browser, Page, Route } from "playwright-core";
import { compile } from "tailwindcss";
import {
  GetOrganizationPlanResponse,
  ListOrganizationMembersResponse,
  ListOrganizationsResponse,
  UpdateOrganizationMemberResponse,
} from "@/lib/api/generated/organizations/organizations.zod";
import {
  ListPeopleResponse,
  RevokePersonAccessResponse,
  UpdatePersonResponse,
} from "@/lib/api/generated/people/people.zod";
import { atTestEnd, waitUntil } from "../../tests/support/wait-until";
import { ME_PATH, meBody, PEOPLE_PATH, personBody } from "./accounts-api";
import {
  DEPLOYMENT_PATH,
  deploymentBody,
  SHARED_CONVERSATIONS_SETTING_PATH,
  sharedConversationsSettingBody,
} from "./admin-settings-api";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";
import { still } from "./page-still";
import { test } from "./renderer-crash";
import { expectSettled } from "../../tests/support/settled-read";
import { browserBuild } from "./browser-bundle";

/**
 * A person's role and membership answer the press, not the network: Admin's People and Organization
 * settings' Members, in a real browser, with the server's answers held as long as the test likes.
 *
 * The Admin switch on People and the Role menu on Members show the new role from the frame they are
 * pressed in, wait (disabled) while the server decides, and go back with the server's sentence when
 * it refuses. With the write answered and the read after it still held, the new role stays: nothing
 * flickers back. Removing somebody from People closes its dialog and says they were removed when the
 * server answers, not a second round trip later when the whole list has been read again.
 *
 * It used to be write then read: the switch stayed where it was until the server had answered AND the
 * list had been read again, about three seconds at 1.5 s each, and so did the dialog's "Removing…".
 *
 *   OPENBOT_APP_BROWSER=1 bun test app/tests/people-at-once-browser.test.tsx
 *
 * Chromium by default, as CI has it. OPENBOT_APP_ENGINES=chromium,webkit adds WebKit. With
 * OPENBOT_APP_SHOTS=<dir> each screen is saved as <screen>-<engine>-<theme>.png. With
 * OPENBOT_APP_TIMINGS=1 the press-to-screen times with a 1.5 s write and a 1.5 s read are printed.
 */
const asked = process.env.OPENBOT_APP_BROWSER === "1";
const shots = process.env.OPENBOT_APP_SHOTS;
const timings = process.env.OPENBOT_APP_TIMINGS === "1";
const engines = (process.env.OPENBOT_APP_ENGINES ?? "chromium")
  .split(",")
  .map((engine) => engine.trim())
  .filter((engine) => engine === "chromium" || engine === "webkit") as (
  | "chromium"
  | "webkit"
)[];

const APP = join(import.meta.dir, "..");
const ORIGIN = "http://openbot.test";
const ORGANIZATION = "/api/v2/organizations/default";
const MEMBERS_PATH = `${ORGANIZATION}/members`;
const THEMES = ["light", "dark"] as const;

async function bundle(): Promise<string> {
  const built = await browserBuild({
    entrypoints: [join(import.meta.dir, "people-at-once-browser.fixture.tsx")],
    target: "browser",
    external: ["maplibre-gl"],
    // `@/lib/marks` is Vite's `import.meta.glob`, so no brand marks, as in the other browser tests.
    plugins: [
      {
        name: "no-marks",
        setup(build) {
          build.onResolve({ filter: /^@\/lib\/marks$/ }, () => ({
            path: "marks",
            namespace: "no-marks",
          }));
          build.onLoad({ filter: /.*/, namespace: "no-marks" }, () => ({
            contents: "export const markFor = () => null;",
            loader: "js",
          }));
        },
      },
    ],
    define: {
      "process.env.NODE_ENV": JSON.stringify("production"),
      "import.meta.env.DEV": "false",
      "import.meta.env.PROD": "true",
      "import.meta.env.MODE": JSON.stringify("production"),
    },
  });
  if (!built.success) throw new AggregateError(built.logs, "bundle failed");
  const script = built.outputs.find((output) => output.kind === "entry-point");
  if (!script) throw new Error("bundle has no entry point");
  return script.text();
}

/** The directory of an installed package, from the app or the repository root. */
function packageDir(name: string): string {
  const dir = [
    join(APP, "node_modules", name),
    join(APP, "..", "node_modules", name),
  ].find(existsSync);
  if (!dir) throw new Error(`no package ${name}`);
  return dir;
}

/** Where `@import "<package>[/<file>]"` lands, by the package's `style` export as Vite reads it. */
function packageStylesheet(id: string): string {
  const parts = id.split("/");
  const name = id.startsWith("@") ? parts.slice(0, 2).join("/") : parts[0];
  const dir = packageDir(name);
  const pkg = JSON.parse(readFileSync(join(dir, "package.json"), "utf8"));
  const subpath = `.${id.slice(name.length)}`;
  const entry = pkg.exports?.[subpath];
  const file =
    typeof entry === "string"
      ? entry
      : (entry?.style ?? entry?.default ?? pkg.main ?? "index.css");
  return join(dir, file);
}

/** The app's stylesheet, built by Tailwind for these classes, as the app's build does. */
async function stylesheet(classes: string[]): Promise<string> {
  const tailwind = dirname(Bun.resolveSync("tailwindcss/package.json", APP));
  const entry = join(APP, "src", "styles.css");
  const compiler = await compile(readFileSync(entry, "utf8"), {
    base: dirname(entry),
    loadStylesheet: async (id, base) => {
      const path =
        id === "tailwindcss"
          ? join(tailwind, "index.css")
          : id.startsWith(".")
            ? join(base, id)
            : packageStylesheet(id);
      return { path, base: dirname(path), content: readFileSync(path, "utf8") };
    },
  });
  return compiler.build(classes);
}

let script: string;
if (asked) script = await bundle();
const browsers = new Map<string, Browser>();

afterAll(async () => {
  await Promise.all([...browsers.values()].map((browser) => browser.close()));
}, BROWSER_TEARDOWN_MS);

async function browserFor(name: "chromium" | "webkit"): Promise<Browser> {
  const known = browsers.get(name);
  if (known) return known;
  const playwright = await import("playwright-core");
  const browser =
    name === "chromium"
      ? // The CI job installs full Chromium without the headless shell.
        await playwright.chromium.launch({ channel: "chromium" })
      : await playwright.webkit.launch();
  browsers.set(name, browser);
  return browser;
}

type Role = "owner" | "admin" | "member";

/** What this organization's server holds, changed by the writes the page makes. */
function server() {
  const people = [
    {
      id: "dana",
      email: "dana@acme.test",
      name: "Dana Whitfield",
      role: "admin" as Role,
      revoked: false,
    },
    {
      id: "sam",
      email: "sam@acme.test",
      name: "Sam Ortiz",
      role: "member" as Role,
      revoked: false,
    },
    {
      id: "lee",
      email: "lee@acme.test",
      name: "Lee Park",
      role: "member" as Role,
      revoked: false,
    },
  ];
  const others = (role: Role) =>
    (["admin", "member"] as Role[]).filter((one) => one !== role);
  const person = (one: (typeof people)[number]) => ({
    ...personBody(one),
    revoked: one.revoked,
  });
  const member = (one: (typeof people)[number]) => ({
    id: one.id,
    email: one.email,
    name: one.name,
    image: null,
    role: one.role,
    joinedAt: "2026-11-02T09:00:00.000Z",
    removable: one.id !== "dana",
    // Dana is an admin: she moves people between admin and member, and changes nobody's to owner.
    assignableRoles: one.id === "dana" ? [] : others(one.role),
  });
  const find = (id: string) => {
    const one = people.find((each) => each.id === id);
    if (!one) throw new Error(`nobody called ${id}`);
    return one;
  };
  return {
    people,
    find,
    list: () =>
      ListPeopleResponse.parse({
        people: people.map(person),
        nextCursor: null,
      }),
    members: () =>
      ListOrganizationMembersResponse.parse({
        members: people.filter((one) => !one.revoked).map(member),
        nextCursor: null,
      }),
    setRole: (id: string, role: Role) => {
      find(id).role = role;
      return UpdatePersonResponse.parse({ person: person(find(id)) });
    },
    setMemberRole: (id: string, role: Role) => {
      find(id).role = role;
      return UpdateOrganizationMemberResponse.parse({
        member: member(find(id)),
      });
    },
    revoke: (id: string) => {
      find(id).revoked = true;
      return RevokePersonAccessResponse.parse({ person: person(find(id)) });
    },
  };
}

/** A refusal as the API sends one: problem details with the sentence a person reads. */
const refusal = (status: number, detail: string) => ({
  status,
  contentType: "application/problem+json",
  body: JSON.stringify({
    type: "about:blank",
    title: "Refused",
    status,
    detail,
  }),
});

/**
 * A request the test holds until it says: `arrived` once the page has sent it, and it is answered
 * when `release` is called. `after` holds it a set time instead, for the timings.
 */
type Hold = {
  method: string;
  path: string;
  arrived: Promise<void>;
  release: () => void;
};

function hold(
  method: string,
  path: string,
  after?: number,
): Hold & {
  wait: Promise<void>;
  arrive: () => void;
} {
  let release = () => {};
  let arrive = () => {};
  const wait = new Promise<void>((done) => {
    release = done;
  });
  const arrived = new Promise<void>((done) => {
    arrive = () => {
      done();
      if (after !== undefined) setTimeout(release, after);
    };
  });
  return { method, path, arrived, release: () => release(), wait, arrive };
}

/**
 * The app's stylesheet for every class on the page now, as the app's build styles it: again after a
 * dialog or a menu opens, whose classes were not on the page before.
 */
async function restyle(page: Page) {
  const classes = await page.evaluate(() =>
    [...document.querySelectorAll("[class]")].flatMap((element) => [
      ...element.classList,
    ]),
  );
  const content = await stylesheet([...new Set(classes)]);
  await page.evaluate((css) => {
    const tag =
      document.getElementById("app-styles") ??
      document.head.appendChild(document.createElement("style"));
    tag.id = "app-styles";
    tag.textContent = css;
  }, content);
  await page.evaluate(() => document.fonts.ready);
  await still(page);
}

type Open = {
  page: Page;
  state: ReturnType<typeof server>;
  /** Hold the next request with this method to this address. */
  holdNext: (method: string, path: string, after?: number) => Hold;
  /** Refuse the next write to this address with this sentence. */
  refuseNext: (path: string, detail: string) => void;
  unanswered: string[];
};

async function open(
  engine: "chromium" | "webkit",
  theme: (typeof THEMES)[number],
  screen: "people" | "organization",
): Promise<Open> {
  const browser = await browserFor(engine);
  const page = await browser.newPage({
    viewport: { width: 1280, height: 900 },
    colorScheme: theme,
    reducedMotion: "reduce",
  });
  // Closed once the test ends, however it ends: a wait that never comes true never reaches the
  // test's own `finally`. A page already closed closes again quietly.
  atTestEnd(() => page.close());
  page.on("pageerror", (error) => console.error(error));
  const state = server();
  const holds: ReturnType<typeof hold>[] = [];
  const refusals = new Map<string, string>();
  const unanswered: string[] = [];

  const answer = async (route: Route) => {
    const request = route.request();
    const method = request.method();
    const url = new URL(request.url());
    const path = url.pathname;
    const held = holds.findIndex(
      (one) => one.method === method && one.path === path,
    );
    if (held >= 0) {
      const [one] = holds.splice(held, 1);
      one?.arrive();
      await one?.wait;
    }
    const json = (body: unknown) =>
      route.fulfill({
        contentType: "application/json",
        body: JSON.stringify(body),
      });
    const refused = method !== "GET" ? refusals.get(path) : undefined;
    if (refused !== undefined) {
      refusals.delete(path);
      return route.fulfill(refusal(403, refused));
    }
    if (method === "GET" && path === ME_PATH)
      return json(
        meBody({
          user: {
            id: "dana",
            email: "dana@acme.test",
            name: "Dana Whitfield",
            role: "admin",
          },
        }),
      );
    if (method === "GET" && path === "/api/v2/people/me/organizations")
      return json(
        ListOrganizationsResponse.parse({
          organizations: [
            {
              id: "default",
              slug: "acme",
              name: "Acme Freight",
              role: "admin",
              personal: false,
              active: true,
            },
          ],
          canCreate: true,
          nextCursor: null,
        }),
      );
    // People reads what this OpenBot offers and the shared conversations switch, for its Working
    // together row: not offered here, so the row stays away and the page is the one under test.
    if (method === "GET" && path === DEPLOYMENT_PATH)
      return json(deploymentBody({ edition: "team" }));
    if (method === "GET" && path === SHARED_CONVERSATIONS_SETTING_PATH)
      return json(sharedConversationsSettingBody());
    if (method === "GET" && path === PEOPLE_PATH) return json(state.list());
    if (method === "GET" && path === MEMBERS_PATH) return json(state.members());
    if (method === "GET" && path === `${ORGANIZATION}/invitations`)
      return json({ invitations: [], nextCursor: null });
    // A self-hosted OpenBot needs no plan.
    if (method === "GET" && path === `${ORGANIZATION}/plan`)
      return json(
        GetOrganizationPlanResponse.parse({
          required: false,
          status: "not_required",
          trialEndsAt: null,
          renewsAt: null,
          addCardUrl: null,
        }),
      );
    const person = path.match(
      /^\/api\/v2\/organizations\/default\/people\/([^/]+)$/,
    );
    if (method === "PATCH" && person?.[1]) {
      const body = request.postDataJSON() as { role: Role };
      return json(state.setRole(person[1], body.role));
    }
    const revoke = path.match(
      /^\/api\/v2\/organizations\/default\/people\/([^/]+)\/revoke-access$/,
    );
    if (method === "POST" && revoke?.[1]) return json(state.revoke(revoke[1]));
    const member = path.match(
      /^\/api\/v2\/organizations\/default\/members\/([^/]+)$/,
    );
    if (method === "PATCH" && member?.[1]) {
      const body = request.postDataJSON() as { role: Role };
      return json(state.setMemberRole(member[1], body.role));
    }
    unanswered.push(`${method} ${path}`);
    return route.fulfill(refusal(404, "Not served here."));
  };

  await page.route(`${ORIGIN}/**`, async (route) => {
    const url = new URL(route.request().url());
    if (url.pathname === "/app.js")
      return route.fulfill({ contentType: "text/javascript", body: script });
    if (url.pathname.startsWith("/api/")) return answer(route);
    if (url.pathname.includes("."))
      return route.fulfill({ status: 404, body: "" });
    return route.fulfill({
      contentType: "text/html",
      body: `<!doctype html><html lang="en" class="${theme}" style="color-scheme: ${theme}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1.0"></head><body><div id="root"></div><script type="module" src="/app.js"></script></body></html>`,
    });
  });
  await page.goto(`${ORIGIN}/?screen=${screen}`, {
    waitUntil: "domcontentloaded",
  });
  // Attached, not visible: unstyled, a switch has no size until the stylesheet below lands.
  await (screen === "people"
    ? page.getByRole("switch", { name: "Admin: sam@acme.test" })
    : page.getByRole("button", { name: "Change role for Sam Ortiz" })
  ).waitFor({ state: "attached" });
  await restyle(page);
  return {
    page,
    state,
    unanswered,
    holdNext: (method, path, after) => {
      const one = hold(method, path, after);
      holds.push(one);
      return one;
    },
    refuseNext: (path, detail) => refusals.set(path, detail),
  };
}

/** The Admin switch for one address, as People draws it. */
const adminSwitch = (page: Page, email: string) =>
  page.getByRole("switch", { name: `Admin: ${email}` });

/** Whether a switch is on, as the page says it to a screen reader. */
const checked = (page: Page, email: string) =>
  adminSwitch(page, email).getAttribute("aria-checked");

/** A Member's line on Organization settings, which says their role. */
const memberLine = (page: Page, email: string) =>
  page.getByText(`${email} · `, { exact: false });

/**
 * Milliseconds from a press to the screen saying what was pressed, measured in the page: the clock
 * starts where the click is made, and a frame-by-frame check stops it once `done` holds.
 */
async function pressToScreen(
  page: Page,
  press: { selector: string; text?: string },
  done:
    | { checked: { label: string; value: string } }
    | { bodyHas: string; noDialog?: boolean },
): Promise<number> {
  return page.evaluate(
    ({ press, done }) =>
      new Promise<number>((resolve) => {
        const target = [
          ...document.querySelectorAll<HTMLElement>(press.selector),
        ].find(
          (one) =>
            press.text === undefined || one.textContent?.trim() === press.text,
        );
        if (!target) throw new Error(`nothing to press at ${press.selector}`);
        const holds = () => {
          if ("checked" in done)
            return (
              document
                .querySelector(`[aria-label="${done.checked.label}"]`)
                ?.getAttribute("aria-checked") === done.checked.value
            );
          return (
            document.body.innerText.includes(done.bodyHas) &&
            (!done.noDialog || !document.querySelector("[role=dialog]"))
          );
        };
        const start = performance.now();
        target.click();
        const tick = () => {
          if (holds()) resolve(performance.now() - start);
          else requestAnimationFrame(tick);
        };
        tick();
      }),
    { press, done },
  );
}

async function shoot(page: Page, name: string) {
  if (!shots) return;
  mkdirSync(shots, { recursive: true });
  await still(page);
  await page.screenshot({ path: join(shots, `${name}.png`), fullPage: true });
}

describe.skipIf(!asked)(
  "a person's role and membership answer the press",
  () => {
    for (const engine of engines)
      for (const theme of THEMES) {
        test(`People's Admin switch is on from the press, waits for the server, and stays on through the read after, in ${engine}, ${theme}`, async () => {
          const { page, holdNext, unanswered } = await open(
            engine,
            theme,
            "people",
          );
          try {
            await shoot(page, `people-${engine}-${theme}`);
            const write = holdNext("PATCH", `${PEOPLE_PATH}/sam`);
            await adminSwitch(page, "sam@acme.test").click();
            await write.arrived;
            // The server has not answered: the switch says what was pressed, dimmed while it waits.
            await waitUntil(
              async () => (await checked(page, "sam@acme.test")) === "true",
              "the Admin switch on while the server decides",
            );
            await expectSettled(() =>
              adminSwitch(page, "sam@acme.test").isDisabled(),
            ).toBe(true);
            await shoot(page, `people-pending-${engine}-${theme}`);

            // Answered, and the list read again after it held: on, and no longer waiting.
            const read = holdNext("GET", PEOPLE_PATH);
            write.release();
            await read.arrived;
            await waitUntil(
              async () =>
                !(await adminSwitch(page, "sam@acme.test").isDisabled()),
              "the Admin switch let go once the server answered, before the list is read again",
            );
            expect(await checked(page, "sam@acme.test")).toBe("true");
            read.release();
            await page.waitForLoadState("networkidle");
            expect(await checked(page, "sam@acme.test")).toBe("true");
            expect(unanswered).toEqual([]);
          } finally {
            await page.close();
          }
        }, 60_000);

        test(`People's Admin switch goes back with the server's sentence when it refuses, in ${engine}, ${theme}`, async () => {
          const { page, refuseNext, unanswered } = await open(
            engine,
            theme,
            "people",
          );
          try {
            refuseNext(
              `${PEOPLE_PATH}/lee`,
              "Only an owner can make Lee an admin here.",
            );
            await adminSwitch(page, "lee@acme.test").click();
            await page
              .getByRole("alert")
              .getByText("Only an owner can make Lee an admin here.")
              .waitFor();
            expect(await checked(page, "lee@acme.test")).toBe("false");
            await expectSettled(() =>
              adminSwitch(page, "lee@acme.test").isDisabled(),
            ).toBe(false);
            await shoot(page, `people-refused-${engine}-${theme}`);
            expect(unanswered).toEqual([]);
          } finally {
            await page.close();
          }
        }, 60_000);

        test(`Removing somebody on People closes its dialog and says so when the server answers, in ${engine}, ${theme}`, async () => {
          const { page, holdNext, unanswered } = await open(
            engine,
            theme,
            "people",
          );
          try {
            await page
              .getByRole("button", { name: "Remove Sam Ortiz" })
              .click();
            const dialog = page.getByRole("dialog");
            await dialog.waitFor();
            await restyle(page);
            const write = holdNext("POST", `${PEOPLE_PATH}/sam/revoke-access`);
            await dialog
              .getByRole("button", { name: "Remove", exact: true })
              .click();
            await write.arrived;
            // Not removed until the server says so.
            await dialog.getByRole("button", { name: "Removing…" }).waitFor();
            await expectSettled(() =>
              page.getByText(/^Removed from Acme Freight/).count(),
            ).toBe(0);

            const read = holdNext("GET", PEOPLE_PATH);
            write.release();
            await read.arrived;
            // Answered, with the list's read still out: the dialog is gone and the row says it.
            await waitUntil(
              async () =>
                (await page.getByRole("dialog").count()) === 0 &&
                (await page
                  .getByText(/^sam@acme\.test · Removed from Acme Freight/)
                  .count()) === 1,
              "the dialog closed and the row saying Removed, before the list is read again",
            );
            await shoot(page, `people-removed-${engine}-${theme}`);
            read.release();
            await page.waitForLoadState("networkidle");
            expect(unanswered).toEqual([]);
          } finally {
            await page.close();
          }
        }, 60_000);

        test(`Organization settings' Role menu says the new role from the press, and keeps it through the read after, in ${engine}, ${theme}`, async () => {
          const { page, holdNext, unanswered } = await open(
            engine,
            theme,
            "organization",
          );
          try {
            await shoot(page, `members-${engine}-${theme}`);
            await page
              .getByRole("button", { name: "Change role for Sam Ortiz" })
              .click();
            const write = holdNext("PATCH", `${MEMBERS_PATH}/sam`);
            await page.getByRole("menuitem", { name: "Admin" }).click();
            await write.arrived;
            await waitUntil(
              async () =>
                (await memberLine(page, "sam@acme.test").textContent()) ===
                "sam@acme.test · Admin",
              "Sam's row saying Admin while the server decides",
            );
            await expectSettled(() =>
              page
                .getByRole("button", { name: "Change role for Sam Ortiz" })
                .isDisabled(),
            ).toBe(true);

            const read = holdNext("GET", MEMBERS_PATH);
            write.release();
            await read.arrived;
            await waitUntil(
              async () =>
                !(await page
                  .getByRole("button", { name: "Change role for Sam Ortiz" })
                  .isDisabled()),
              "the Role menu let go once the server answered, before the list is read again",
            );
            await expectSettled(() =>
              memberLine(page, "sam@acme.test").textContent(),
            ).toBe("sam@acme.test · Admin");
            read.release();
            await page.waitForLoadState("networkidle");
            await expectSettled(() =>
              memberLine(page, "sam@acme.test").textContent(),
            ).toBe("sam@acme.test · Admin");
            expect(unanswered).toEqual([]);
          } finally {
            await page.close();
          }
        }, 60_000);

        test(`Organization settings' Role menu goes back with the server's sentence when it refuses, in ${engine}, ${theme}`, async () => {
          const { page, refuseNext, unanswered } = await open(
            engine,
            theme,
            "organization",
          );
          try {
            refuseNext(
              `${MEMBERS_PATH}/lee`,
              "Lee's role is set by this OpenBot's settings.",
            );
            await page
              .getByRole("button", { name: "Change role for Lee Park" })
              .click();
            await page.getByRole("menuitem", { name: "Admin" }).click();
            await page
              .getByRole("alert")
              .getByText("Lee's role is set by this OpenBot's settings.")
              .waitFor();
            await expectSettled(() =>
              memberLine(page, "lee@acme.test").textContent(),
            ).toBe("lee@acme.test · Member");
            await shoot(page, `members-refused-${engine}-${theme}`);
            expect(unanswered).toEqual([]);
          } finally {
            await page.close();
          }
        }, 60_000);
      }

    if (timings)
      for (const engine of engines)
        test(`press-to-screen with a 1.5 s write and a 1.5 s read, in ${engine}`, async () => {
          const said: Record<string, number> = {};
          {
            const { page, holdNext } = await open(engine, "light", "people");
            holdNext("PATCH", `${PEOPLE_PATH}/sam`, 1500);
            holdNext("GET", PEOPLE_PATH, 1500);
            said["People, Admin switch"] = await pressToScreen(
              page,
              { selector: '[aria-label="Admin: sam@acme.test"]' },
              { checked: { label: "Admin: sam@acme.test", value: "true" } },
            );
            await page.getByRole("button", { name: "Remove Lee Park" }).click();
            await page.getByRole("dialog").waitFor();
            await restyle(page);
            holdNext("POST", `${PEOPLE_PATH}/lee/revoke-access`, 1500);
            holdNext("GET", PEOPLE_PATH, 1500);
            said["People, Remove"] = await pressToScreen(
              page,
              { selector: "[role=dialog] button", text: "Remove" },
              {
                bodyHas: "lee@acme.test · Removed from Acme Freight",
                noDialog: true,
              },
            );
            await page.close();
          }
          {
            const { page, holdNext } = await open(
              engine,
              "light",
              "organization",
            );
            await page
              .getByRole("button", { name: "Change role for Sam Ortiz" })
              .click();
            await page.getByRole("menuitem", { name: "Admin" }).waitFor();
            holdNext("PATCH", `${MEMBERS_PATH}/sam`, 1500);
            holdNext("GET", MEMBERS_PATH, 1500);
            said["Members, Role menu"] = await pressToScreen(
              page,
              { selector: "[role=menuitem]", text: "Admin" },
              { bodyHas: "sam@acme.test · Admin" },
            );
            await page.close();
          }
          console.log(
            `press-to-screen in ${engine} (ms):`,
            JSON.stringify(said),
          );
        }, 60_000);
  },
);
