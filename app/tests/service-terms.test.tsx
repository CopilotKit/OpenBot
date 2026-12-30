import { afterAll, beforeAll, describe, expect } from "bun:test";
import { existsSync, mkdirSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Browser, BrowserType, Page, Request } from "playwright-core";
import { compile } from "tailwindcss";
import { parse } from "yaml";
import type { AiConnection, ServiceTerms } from "@/lib/api/generated/model";
import {
  AcceptServiceTermsBody,
  AcceptServiceTermsResponse,
  GetServiceTermsResponse,
} from "@/lib/api/generated/people/people.zod";
import { RecordOnboardingEventBody } from "@/lib/api/generated/product-events/product-events.zod";
import { afterTerms } from "@/lib/service-terms/queries";
import { expectSettled } from "../../tests/support/settled-read";
import { endWaitsAfterAll, waitUntil } from "../../tests/support/wait-until";
import { personBody } from "./accounts-api";
import { approvalPreferencesBody, approvalSettingsBody } from "./approvals-api";
import {
  type AppsFixture,
  appBody,
  appDirectoryEntries,
  appSetupBody,
  popularCloudApps,
} from "./apps-api";
import { browserBuild } from "./browser-bundle";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";
import { still } from "./page-still";
import { addStyle } from "./page-style";
import { setDefaultTimeout, test } from "./renderer-crash";

// It reads a directory tree, which grows with the repository (scripts/test-timeouts.ts).
setDefaultTimeout(15_000);

/**
 * The terms of service, on OpenBot Cloud and everywhere else.
 *
 * In a real browser, through the app's own signed-in gate (`_authed`), the terms screen and
 * onboarding:
 *
 * - A new person on OpenBot Cloud is sent to the terms from anywhere. The box starts unticked and
 *   Continue waits for it. Ticking it and Continue agree to the version shown, and onboarding
 *   follows, as it always has.
 * - Somebody who agreed to an older version is asked again, told the terms changed, and once they
 *   agree goes on to the page they were headed to.
 * - Terms that change while the screen is open (409 SERVICE_TERMS_CHANGED) show the new version,
 *   unticked, with the server's sentence; agreeing then sends the new version.
 * - A self-hosted OpenBot has no terms and never shows the screen, and neither does an OpenBot
 *   older than the question. A read that fails holds a person at the screen, with Try again.
 *
 * The server is served as routes at the API's address, answering as api/openapi.yaml says: the
 * spec's own examples for the terms, every body the page sends checked against the generated
 * request schema, every answer against the response schema.
 *
 *   OPENBOT_APP_BROWSER=1 bun test app/tests/service-terms.test.tsx
 *
 * Chromium by default; OPENBOT_APP_ENGINES=chromium,webkit adds the engine the Mac window draws
 * with, as CI runs it. With OPENBOT_APP_SHOTS=<dir> each screen is saved as
 * terms-<screen>-<engine>-<theme>-<width>.png, beside onboarding's Welcome to compare.
 */
const asked = process.env.OPENBOT_APP_BROWSER === "1";
const shots = process.env.OPENBOT_APP_SHOTS;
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
const ME = `${ORGANIZATION}/people/me`;
const TERMS = `${ME}/terms`;

const WIDE = { width: 1440, height: 900 };
const PHONE = { width: 390, height: 844 };
const THEMES = ["light", "dark"] as const;
type Theme = (typeof THEMES)[number];
type Window = { width: number; height: number };

type Example = { value: Record<string, unknown> };
const spec = parse(
  readFileSync(join(APP, "..", "api", "openapi.yaml"), "utf8"),
) as {
  components: {
    examples: Record<string, Example>;
    responses: Record<
      string,
      {
        content: {
          "application/problem+json": { examples: Record<string, Example> };
        };
      }
    >;
  };
};
/** One of the spec's examples, as the server would send it. */
function example(name: string): Record<string, unknown> {
  const found = spec.components.examples[name]?.value;
  if (!found) throw new Error(`the spec has no ${name} example`);
  return structuredClone(found);
}
const CHANGED_PROBLEM =
  spec.components.responses.ServiceTermsConflict?.content[
    "application/problem+json"
  ].examples.changed?.value;
if (!CHANGED_PROBLEM) throw new Error("the spec has no changed example");

type Start = "toAgree" | "changed" | "none";
const START_EXAMPLE: Record<Start, string> = {
  toAgree: "ServiceTermsToAgreeExample",
  changed: "ServiceTermsChangedExample",
  none: "ServiceTermsNoneExample",
};

/** One OpenBot's server, as far as these screens ask it. */
class FakeServer {
  terms: ServiceTerms;
  onboarding: { step: number; completedAt: string | null };
  accepts: unknown[] = [];
  onboardingEvents: ReturnType<typeof RecordOnboardingEventBody.parse>[] = [];
  termsReads = 0;
  allowPersonalAi = false;
  personalAiConnection: AiConnection | null = null;
  apps: AppsFixture = {};
  personImage: string | null = null;
  /** What reading the terms answers instead, while set: a failure, or a route an older OpenBot lacks. */
  termsAnswer: { status: number; json: unknown } | null = null;

  constructor(start: Start, onboarded = false) {
    this.terms = GetServiceTermsResponse.parse(
      example(START_EXAMPLE[start]),
    ) as ServiceTerms;
    this.onboarding = onboarded
      ? { step: 1, completedAt: "2026-11-01T09:00:00.000Z" }
      : { step: 0, completedAt: null };
  }

  /** A new version is published while the person has the screen open. */
  publish(version: string) {
    const current = this.terms.current;
    if (!current) throw new Error("no terms to change");
    this.terms = { ...this.terms, current: { ...current, version } };
    this.terms.acceptanceNeeded = this.terms.accepted?.version !== version;
  }

  answer(request: Request): { status: number; json: unknown } {
    const url = new URL(request.url());
    const path = url.pathname;
    const method = request.method();
    if (path === `${ORGANIZATION}/onboarding-events` && method === "POST") {
      this.onboardingEvents.push(
        RecordOnboardingEventBody.parse(request.postDataJSON()),
      );
      return { status: 204, json: undefined };
    }
    if (path === TERMS && method === "GET") {
      this.termsReads += 1;
      if (this.termsAnswer) return this.termsAnswer;
      return { status: 200, json: GetServiceTermsResponse.parse(this.terms) };
    }
    if (path === `${TERMS}/accept` && method === "POST") {
      expect(request.headers()["idempotency-key"]?.length ?? 0).toBeGreaterThan(
        0,
      );
      const body = request.postDataJSON() as Record<string, unknown>;
      this.accepts.push(body);
      const input = AcceptServiceTermsBody.parse(body);
      for (const key of Object.keys(body))
        expect(Object.keys(input)).toContain(key);
      if (input.version !== this.terms.current?.version)
        return { status: 409, json: CHANGED_PROBLEM };
      this.terms = AcceptServiceTermsResponse.parse({
        ...this.terms,
        accepted: {
          version: input.version,
          acceptedAt: "2026-11-21T18:04:00.000Z",
        },
        acceptanceNeeded: false,
      }) as ServiceTerms;
      return { status: 200, json: this.terms };
    }
    if (path === ME && method === "GET")
      return {
        status: 200,
        json: {
          person: personBody({
            id: "dana",
            name: "Dana Whitfield",
            email: "dana@example.com",
            image: this.personImage,
            role: "admin",
            onboarding: this.onboarding,
          }),
          openbotVersion: "v1.1.3",
        },
      };
    if (path === `${ME}/onboarding/advance` && method === "POST") {
      const { step } = request.postDataJSON() as { step: number };
      this.onboarding = { ...this.onboarding, step };
      return { status: 200, json: { onboarding: this.onboarding } };
    }
    if (
      this.allowPersonalAi &&
      path === `${ME}/ai-connection` &&
      method === "GET"
    )
      return {
        status: 200,
        json: {
          connection: this.personalAiConnection,
          organization: { ready: false, provider: null },
          uses: this.personalAiConnection?.ready ? "personal" : "none",
          required: true,
          available: true,
          signIns: [],
        },
      };
    if (path === `${ORGANIZATION}/deployment`)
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
        },
      };
    // What onboarding reads to decide its steps: this person's switches and the apps to offer.
    if (path === `${ME}/capabilities`)
      return {
        status: 200,
        json: { capabilities: { customRules: true }, enforced: true },
      };
    if (path === `${ORGANIZATION}/apps`)
      return {
        status: 200,
        json: {
          apps: (this.apps.servers ?? []).map(appBody),
          nextCursor: null,
        },
      };
    if (path === `${ORGANIZATION}/app-setup`)
      return { status: 200, json: appSetupBody(this.apps) };
    if (path === `${ORGANIZATION}/app-directory`)
      return {
        status: 200,
        json: {
          entries: appDirectoryEntries(
            this.apps,
            url.searchParams.get("source") === "directory"
              ? "directory"
              : "catalogue",
            url.searchParams.get("search") ?? "",
          ),
          nextCursor: null,
        },
      };
    if (path === `${ME}/approval-preferences`)
      return { status: 200, json: approvalPreferencesBody({}) };
    if (path === `${ORGANIZATION}/approval-settings`)
      return { status: 200, json: approvalSettingsBody({}) };
    if (
      path === `${ME}/approval-rules` ||
      path === `${ORGANIZATION}/approval-rules`
    )
      return {
        status: 200,
        json: { approvalRules: [], nextCursor: null },
      };
    if (path === `${ME}/preferences`)
      return {
        status: 200,
        json: {
          messageListEmphasis: "thread",
          selfHostBannerDismissed: false,
          narration: null,
          skin: "openbot",
          proactive: "on",
        },
      };
    return { status: 404, json: { detail: "Not found." } };
  }
}

/** The vendored marks as data URIs, as Vite's `import.meta.glob` hands them to `@/lib/marks`. */
function marksModule(): string {
  const dir = join(APP, "..", "shared", "marks");
  const marks = Object.fromEntries(
    readdirSync(dir)
      .filter((file) => file.endsWith(".svg"))
      .map((file) => [
        file.replace(".svg", ""),
        `data:image/svg+xml;base64,${readFileSync(join(dir, file)).toString("base64")}`,
      ]),
  );
  return `const marks = ${JSON.stringify(marks)}; export const markFor = (id) => (id && marks[id]) || null;`;
}

async function bundle(): Promise<string> {
  const built = await browserBuild({
    entrypoints: [join(import.meta.dir, "service-terms.fixture.tsx")],
    target: "browser",
    define: { "process.env.NODE_ENV": JSON.stringify("production") },
    // The gate's module brings the app behind it, whose chat loads a map library only when a Bot
    // draws a map. Nothing here does.
    external: ["maplibre-gl"],
    plugins: [
      {
        name: "marks",
        setup(build) {
          build.onResolve({ filter: /^@\/lib\/marks$/ }, () => ({
            path: "marks",
            namespace: "marks",
          }));
          build.onLoad({ filter: /.*/, namespace: "marks" }, () => ({
            contents: marksModule(),
            loader: "js",
          }));
        },
      },
    ],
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

const browsers = new Map<string, Browser>();
let script: string;

beforeAll(async () => {
  if (!asked) return;
  script = await bundle();
  const playwright = await import("playwright-core");
  for (const engine of engines) {
    const type: BrowserType = playwright[engine];
    browsers.set(
      engine,
      // The CI job installs full Chromium without the headless shell.
      await type.launch(engine === "chromium" ? { channel: "chromium" } : {}),
    );
  }
}, 120_000);

afterAll(async () => {
  for (const browser of browsers.values()) await browser.close();
}, BROWSER_TEARDOWN_MS);

/** The page at `path`, its server answering from `server`. */
async function open(
  path: string,
  server: FakeServer,
  engine: string,
  theme: Theme,
  window: Window,
  motion: "reduce" | "no-preference" = "reduce",
): Promise<Page> {
  const browser = browsers.get(engine);
  if (!browser) throw new Error(`no ${engine}`);
  const page = await browser.newPage({
    viewport: window,
    colorScheme: theme,
    reducedMotion: motion,
  });
  page.on("pageerror", (error) => console.error(error));
  const inter = join(packageDir("@fontsource-variable/inter"), "files");
  await page.route(`${ORIGIN}/**`, (route) => {
    const where = new URL(route.request().url()).pathname;
    if (where === "/screens.js")
      return route.fulfill({ contentType: "text/javascript", body: script });
    const font = join(inter, where.split("/").pop() ?? "");
    if (where.startsWith("/files/") && existsSync(font))
      return route.fulfill({ path: font });
    if (where.startsWith("/api/")) {
      const { status, json } = server.answer(route.request());
      return route.fulfill({
        status,
        json,
        headers:
          status >= 400 ? { "content-type": "application/problem+json" } : {},
      });
    }
    return route.fulfill({
      contentType: "text/html",
      body: `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1.0"></head><body><div id="root"></div><script type="module" src="/screens.js"></script></body></html>`,
    });
  });
  await page.goto(`${ORIGIN}${path}`);
  return page;
}

/** Style the page for every class it draws now: what just opened brings classes of its own. */
async function style(page: Page) {
  const classes = await page.evaluate(() =>
    [...document.querySelectorAll("[class]")].flatMap((element) => [
      ...element.classList,
    ]),
  );
  await addStyle(page, await stylesheet([...new Set(classes)]));
  await page.evaluate(() => document.fonts.ready);
  await still(page);
}

async function shoot(
  page: Page,
  screen: string,
  engine: string,
  theme: Theme,
  window: Window,
) {
  if (!shots) return;
  await style(page);
  mkdirSync(shots, { recursive: true });
  await page.screenshot({
    path: join(shots, `terms-${screen}-${engine}-${theme}-${window.width}.png`),
    fullPage: true,
  });
}

/** The screen as a phone shows it scrolled to the end: the viewport, not the whole page. */
async function shootEnd(
  page: Page,
  screen: string,
  engine: string,
  theme: Theme,
  window: Window,
) {
  if (!shots) return;
  await style(page);
  await page.evaluate(() => {
    const root = document.documentElement;
    root.scrollTop = root.scrollHeight;
  });
  await still(page);
  mkdirSync(shots, { recursive: true });
  await page.screenshot({
    path: join(
      shots,
      `terms-${screen}-end-${engine}-${theme}-${window.width}.png`,
    ),
  });
}

/** What a person would see wrong: sideways scroll, or a control cut off at the side. */
async function measured(page: Page) {
  await style(page);
  return page.evaluate(() => {
    const inside = (rect: DOMRect) =>
      rect.left >= -0.5 && rect.right <= innerWidth + 0.5;
    const cut = [...document.querySelectorAll("button, a, input")]
      .filter((control) => {
        const rect = control.getBoundingClientRect();
        // A tickbox's own input is a 1px box out of sight; its control is what shows.
        return rect.width > 1 && rect.height > 1;
      })
      .filter((control) => !inside(control.getBoundingClientRect()))
      .map(
        (control) =>
          control.textContent?.trim() ||
          control.getAttribute("aria-label") ||
          control.tagName,
      );
    return { sideways: document.documentElement.scrollWidth > innerWidth, cut };
  });
}

const FINE = { sideways: false, cut: [] };

const getStarted = (page: Page) =>
  page.getByRole("button", { name: "Get started" }).click();
const primary = (page: Page) => page.locator("[data-onboarding-primary]");
const agree = (page: Page) =>
  page.getByRole("checkbox", {
    name: "I agree to the Terms of Service and Acceptable Use Policy",
  });
/** Tick the box as a person does, by pressing its sentence (not one of the links in it). */
const tick = (page: Page) =>
  page.locator("label[for=terms-agree]").click({ position: { x: 4, y: 4 } });
const heading = (page: Page, name: string) =>
  page.getByRole("heading", { level: 1, name }).waitFor();
const at = (page: Page) => new URL(page.url()).pathname;

describe.concurrent("where agreeing to the terms goes on to", () => {
  endWaitsAfterAll();
  test("a page of this app, and nowhere else", () => {
    expect(afterTerms("/settings?tab=ai")).toBe("/settings?tab=ai");
    expect(afterTerms("/invitations/abc123")).toBe("/invitations/abc123");
    expect(afterTerms(undefined)).toBe("/");
    expect(afterTerms("https://example.com/")).toBe("/");
    expect(afterTerms("//example.com/")).toBe("/");
    expect(afterTerms("/\\example.com")).toBe("/");
    expect(afterTerms("/terms?next=%2F")).toBe("/");
  });
});

describe.concurrent.skipIf(!asked)("The terms on OpenBot Cloud", () => {
  endWaitsAfterAll();
  for (const engine of engines)
    test(`keyboard focus follows Welcome and the agreement, in ${engine}`, async () => {
      const page = await open(
        "/",
        new FakeServer("toAgree"),
        engine,
        "dark",
        PHONE,
        "no-preference",
      );
      try {
        await heading(page, "Welcome to OpenBot");
        const start = page.getByRole("button", { name: "Get started" });
        await start.focus();
        await page.keyboard.press("Enter");
        await expectSettled(() => page.locator(":focus").textContent()).toBe(
          "Before you get started",
        );
        await page.keyboard.press("Tab");
        await expectSettled(() =>
          agree(page).evaluate((box) => box === document.activeElement),
        ).toBe(true);
        await page.getByRole("button", { name: "Back" }).focus();
        await page.keyboard.press("Enter");
        await expectSettled(() =>
          start.evaluate((button) => button === document.activeElement),
        ).toBe(true);
      } finally {
        await page.close();
      }
    }, 60_000);

  for (const engine of engines)
    test(`a new person agrees before anything else, then onboarding follows, in ${engine}`, async () => {
      const server = new FakeServer("toAgree");
      const page = await open("/settings", server, engine, "light", WIDE);
      try {
        await heading(page, "Welcome to OpenBot");
        expect(at(page)).toBe("/terms");
        expect(new URL(page.url()).searchParams.get("next")).toBe("/settings");
        await getStarted(page);
        // The agreement starts unchecked and submission waits for consent.
        await expectSettled(() => agree(page).isChecked()).toBe(false);
        await expectSettled(() => primary(page).isDisabled()).toBe(true);
        await expectSettled(() =>
          page.locator("[data-onboarding-sign-out]").textContent(),
        ).toBe("Sign out");
        await expectSettled(() =>
          page.locator("[data-terms-card] [data-onboarding-sign-out]").count(),
        ).toBe(0);
        // Both names link to their page, in a new tab.
        for (const [name, href] of [
          ["Terms of Service", "https://open.bot/legal/terms"],
          ["Acceptable Use Policy", "https://open.bot/legal/acceptable-use"],
        ]) {
          const link = page.getByRole("link", { name });
          await expectSettled(() => link.getAttribute("href")).toBe(href);
          await expectSettled(() => link.getAttribute("target")).toBe("_blank");
        }
        // Pressing Continue while unticked does nothing.
        await primary(page).click({ force: true });
        expect(server.accepts).toEqual([]);

        // Onboarding and home are behind it too.
        await page.goto(`${ORIGIN}/onboarding`);
        await heading(page, "Welcome to OpenBot");
        expect(at(page)).toBe("/terms");
        await page.goto(`${ORIGIN}/`);
        await heading(page, "Welcome to OpenBot");

        // The sentence is the box's label.
        await getStarted(page);
        await tick(page);
        await expectSettled(() => agree(page).isChecked()).toBe(true);
        await expectSettled(() => primary(page).isDisabled()).toBe(false);
        await primary(page).click();
        await page.waitForURL((url) => url.pathname === "/onboarding");
        expect(server.accepts).toEqual([{ version: "2026-11-21" }]);
        // Agreed: the terms screen sends them on.
        await page.goto(`${ORIGIN}/terms`);
        await page.waitForURL((url) => url.pathname === "/onboarding");
      } finally {
        await page.close();
      }
    }, 90_000);

  /*
   * The terms are onboarding's first screen, as in the prototype: agreeing fades them out and the
   * first step comes in, with never a frame of empty page in between.
   */
  for (const engine of engines)
    test(`agreeing hands over to onboarding's first step with no empty page between, in ${engine}`, async () => {
      const server = new FakeServer("toAgree");
      const page = await open(
        "/",
        server,
        engine,
        "light",
        WIDE,
        "no-preference",
      );
      try {
        await heading(page, "Welcome to OpenBot");
        await getStarted(page);
        await tick(page);
        await primary(page).waitFor();
        // Every frame from the press on: is a heading on the page, and how visible is the terms'.
        await page.evaluate(() => {
          const frames: { heading: boolean; terms: number | null }[] = [];
          (window as unknown as { frames_: typeof frames }).frames_ = frames;
          const look = () => {
            const terms = document.querySelector("[data-terms-card]");
            frames.push({
              heading: document.querySelector("h1") !== null,
              terms: terms
                ? Number(
                    getComputedStyle(
                      terms.closest("[data-terms-screen]") ?? terms,
                    ).opacity,
                  )
                : null,
            });
            if (frames.length < 600) requestAnimationFrame(look);
          };
          requestAnimationFrame(look);
        });
        await primary(page).click();
        await page
          .getByRole("heading", { name: "Tell us about yourself." })
          .waitFor();
        const reports = () =>
          server.onboardingEvents.filter(
            (event) =>
              (event.step === "terms" &&
                ["shown", "left"].includes(event.action)) ||
              (event.step === "about" && event.action === "shown"),
          );
        await expectSettled(() => reports().length).toBe(3);
        const [shown, left, about] = reports();
        const attempt = shown?.properties?.onboardingAttemptId;
        expect(attempt).toEqual(expect.any(String));
        expect(shown).toMatchObject({
          step: "terms",
          action: "shown",
          properties: {
            updated: false,
            position: 1,
            role: "admin",
            edition: "team",
            returning: false,
            inDesktop: false,
            onboardingVersion: "split_v1",
          },
        });
        expect(left).toMatchObject({
          step: "terms",
          action: "left",
          properties: {
            way: "continue",
            secondsOnStep: expect.any(Number),
            onboardingAttemptId: attempt,
          },
        });
        expect(about?.properties?.onboardingAttemptId).toBe(attempt);
        const frames = await page.evaluate(
          () =>
            (
              window as unknown as {
                frames_: { heading: boolean; terms: number | null }[];
              }
            ).frames_,
        );
        expect(frames.filter((frame) => !frame.heading)).toEqual([]);
        // The terms fade out rather than vanish.
        expect(
          frames.some(
            (frame) =>
              frame.terms !== null && frame.terms > 0 && frame.terms < 1,
          ),
        ).toBe(true);
      } finally {
        await page.close();
      }
    }, 60_000);

  for (const engine of engines)
    test(`terms that changed are asked again, then the page they were headed to, in ${engine}`, async () => {
      const server = new FakeServer("changed", true);
      const page = await open("/settings", server, engine, "light", WIDE);
      try {
        await heading(page, "The terms have changed");
        expect(at(page)).toBe("/terms");
        await expectSettled(() => agree(page).isChecked()).toBe(false);
        await tick(page);
        await primary(page).click();
        await page.locator("[data-app-settings]").waitFor();
        expect(at(page)).toBe("/settings");
        const termsReports = () =>
          server.onboardingEvents.filter((event) => event.step === "terms");
        await expectSettled(() =>
          termsReports().some((event) => event.action === "left"),
        ).toBe(true);
        expect(
          termsReports().find((event) => event.action === "shown")?.properties,
        ).toMatchObject({
          updated: true,
          returning: true,
          position: 1,
          total: 1,
        });
        expect(server.accepts).toEqual([{ version: "2027-03-01" }]);
      } finally {
        await page.close();
      }
    }, 60_000);

  for (const engine of engines)
    test(`terms that change while the screen is open show the new version, in ${engine}`, async () => {
      const server = new FakeServer("toAgree", true);
      const page = await open("/", server, engine, "light", WIDE);
      try {
        await heading(page, "Welcome to OpenBot");
        await getStarted(page);
        await tick(page);
        server.publish("2027-03-01");
        await primary(page).click();
        const alert = page.getByRole("alert");
        await alert.waitFor();
        await expectSettled(() => alert.textContent()).toBe(
          "The terms have changed since you opened them. Read the new version and agree again.",
        );
        await expectSettled(() =>
          server.onboardingEvents.some(
            (event) =>
              event.step === "terms" &&
              event.action === "failed" &&
              event.properties?.reason === "agree_failed",
          ),
        ).toBe(true);
        expect(
          server.onboardingEvents.filter(
            (event) => event.step === "terms" && event.action === "left",
          ),
        ).toHaveLength(0);
        // The new version, unticked: the tick was for the one they saw.
        await page.waitForFunction(
          () =>
            document
              .querySelector("[data-terms-agree]")
              ?.getAttribute("aria-checked") === "false",
        );
        await expectSettled(() => primary(page).isDisabled()).toBe(true);
        await tick(page);
        await expectSettled(() => alert.count()).toBe(0);
        await primary(page).click();
        await page.locator("[data-app-home]").waitFor();
        expect(server.accepts).toEqual([
          { version: "2026-11-21" },
          { version: "2027-03-01" },
        ]);
      } finally {
        await page.close();
      }
    }, 60_000);

  for (const engine of engines)
    test(`a forged address to go on to is never followed off the app, in ${engine}`, async () => {
      for (const forged of ["https://evil.example/", "//evil.example/"]) {
        const server = new FakeServer("toAgree", true);
        const page = await open(
          `/terms?next=${encodeURIComponent(forged)}`,
          server,
          engine,
          "light",
          WIDE,
        );
        try {
          await heading(page, "Welcome to OpenBot");
          await getStarted(page);
          await tick(page);
          await primary(page).click();
          await page.locator("[data-app-home]").waitFor();
          expect(new URL(page.url()).origin).toBe(ORIGIN);
          expect(at(page)).toBe("/");
          // Opened again once agreed, the terms send them on, never back to the forged address.
          await page.goto(`${ORIGIN}/terms?next=${encodeURIComponent(forged)}`);
          await page.locator("[data-app-home]").waitFor();
          expect(new URL(page.url()).origin).toBe(ORIGIN);
        } finally {
          await page.close();
        }
      }
    }, 60_000);

  for (const engine of engines)
    test(`a read that fails holds the person at the terms, with Try again, in ${engine}`, async () => {
      const server = new FakeServer("toAgree", true);
      server.termsAnswer = {
        status: 503,
        json: { detail: "Service unavailable.", status: 503 },
      };
      const page = await open("/settings", server, engine, "light", WIDE);
      try {
        await heading(page, "Before you get started");
        expect(at(page)).toBe("/terms");
        await page
          .getByText("Couldn't load the terms. Try again to continue.")
          .waitFor();
        await expectSettled(() => agree(page).count()).toBe(0);
        await expectSettled(() => primary(page).isDisabled()).toBe(true);
        server.termsAnswer = null;
        await page.getByRole("button", { name: "Try again" }).click();
        await getStarted(page);
        await page.locator("label[for=terms-agree]").waitFor();
        await tick(page);
        await primary(page).click();
        await page.locator("[data-app-settings]").waitFor();
        expect(server.accepts).toEqual([{ version: "2026-11-21" }]);
      } finally {
        await page.close();
      }
    }, 60_000);
});

/**
 * What a page translator says for the screens' words, in Thai: a person on OpenBot Cloud with Chrome
 * on iOS set to Thai hit the error screen on the terms, 8 December 2026. Anything not here is
 * rewritten all the same, in its own words, so the router's error screen still reads as itself.
 */
const THAI: Record<string, string> = {
  "Agree to the terms": "ยอมรับข้อกำหนด",
  "Read the terms for using OpenBot, then agree to them to continue.":
    "อ่านข้อกำหนดการใช้ OpenBot แล้วยอมรับเพื่อดำเนินการต่อ",
  "I agree to the": "ฉันยอมรับ",
  "Terms of Service": "ข้อกำหนดในการให้บริการ",
  and: "และ",
  "Acceptable Use Policy": "นโยบายการใช้งานที่ยอมรับได้",
  "Agree and continue": "ยอมรับและดำเนินการต่อ",
  "Sign out": "ออกจากระบบ",
  "Welcome to OpenBot": "ยินดีต้อนรับสู่ OpenBot",
  "Get started": "เริ่มต้นใช้งาน",
};

/**
 * Translate the page as Google Translate does (Chrome's own translation, and Chrome on iOS): `<html>`
 * marked `translated-ltr` in the new language, and every text node taken out of the page and put back
 * as the translation in two `<font style="vertical-align: inherit">`, the original left detached;
 * then whatever the page draws later, as it is drawn.
 */
async function translate(page: Page) {
  await page.evaluate((thai) => {
    const html = document.documentElement;
    html.lang = "th";
    html.classList.add("translated-ltr");
    const rewrite = (text: Text) => {
      const said = text.data.trim();
      const parent = text.parentElement;
      if (!said || !parent || parent.closest("font, script, style")) return;
      const outer = document.createElement("font");
      const inner = document.createElement("font");
      outer.style.verticalAlign = "inherit";
      inner.style.verticalAlign = "inherit";
      inner.textContent = text.data.replace(said, thai[said] ?? said);
      outer.append(inner);
      text.replaceWith(outer);
    };
    const walk = (root: Node) => {
      const found: Text[] = [];
      const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
      for (let node = walker.nextNode(); node; node = walker.nextNode())
        found.push(node as Text);
      for (const text of found) rewrite(text);
    };
    walk(document.body);
    new MutationObserver((records) => {
      for (const record of records)
        for (const added of record.addedNodes)
          if (added.nodeType === Node.TEXT_NODE) rewrite(added as Text);
          else if (added.nodeType === Node.ELEMENT_NODE) walk(added);
    }).observe(document.body, { childList: true, subtree: true });
  }, THAI);
}

/** What React throws when a translator has moved its text: Chrome's and WebKit's words. */
const TRANSLATOR_CRASH =
  /NotFoundError|removeChild|insertBefore|object can not be found/i;
/** The router's own error screen, which a page that throws shows. */
const ERROR_SCREEN = "Something went wrong!";

describe.concurrent("The app's start", () => {
  endWaitsAfterAll();
  test("is ready for a page translator before anything draws, as this fixture is", () => {
    const main = readFileSync(join(APP, "src", "main.tsx"), "utf8");
    const ready = main.indexOf("\nsurviveTranslators();");
    expect(ready).toBeGreaterThan(0);
    expect(ready).toBeLessThan(main.indexOf("createRoot(rootElement)"));
    expect(ready).toBeLessThan(main.indexOf('import("./artifacts-host/boot")'));
  });
});

describe.concurrent.skipIf(!asked)("A page the browser translated", () => {
  endWaitsAfterAll();
  /*
   * FOUND ON OPENBOT CLOUD, 8 December 2026. A new person, in Chrome on iOS set to Thai, had the page
   * translated and got the error screen on the terms, so could not get into OpenBot: pressing
   * Continue draws its spinner before the word "Continue", and the translator had taken that word's
   * text out of the page, so the browser refused (NotFoundError) and React gave up on the screen.
   * PostHog had the same from /terms, /onboarding, a channel, a Bot and /desktop-return, every one
   * on a translated page. The translation stays: people need it. OpenBot survives it.
   */
  for (const engine of engines)
    for (const theme of THEMES)
      for (const window of [WIDE, PHONE])
        test(`the terms and onboarding go on, translated, in ${engine}, ${theme}, ${window.width}px`, async () => {
          const server = new FakeServer("toAgree");
          const page = await open("/", server, engine, theme, window);
          const crashes: string[] = [];
          const warnings: string[] = [];
          page.on("pageerror", (error) => {
            if (TRANSLATOR_CRASH.test(`${error.name} ${error.message}`))
              crashes.push(error.message);
          });
          page.on("console", (message) => {
            if (
              message.type() === "error" &&
              TRANSLATOR_CRASH.test(message.text())
            )
              crashes.push(message.text());
            if (message.type() === "warning") warnings.push(message.text());
          });
          const shown = async () => ({
            errorScreen: await page.getByText(ERROR_SCREEN).count(),
            crashes,
          });
          try {
            await heading(page, "Welcome to OpenBot");
            await getStarted(page);
            await shoot(page, "untranslated", engine, theme, window);
            // Until a translator has been at the page, a node that isn't where it's said to be is
            // still refused, as the browser refuses it: a bug of OpenBot's is never hidden.
            expect(
              await page.evaluate(() => {
                try {
                  document.body.removeChild(document.createElement("i"));
                  return "removed";
                } catch (error) {
                  return (error as Error).name;
                }
              }),
            ).toBe("NotFoundError");

            await translate(page);
            // Word by word now, so the button's own word is what shows it was translated.
            await page
              .getByText(THAI["Agree and continue"] ?? "")
              .first()
              .waitFor();
            await shoot(page, "translated", engine, theme, window);

            // Tick, and Continue: its spinner goes in beside the word the translator moved.
            // The box's name is in Thai now: found by the mark the screen gives it.
            await tick(page);
            await expectSettled(() =>
              page.locator("[data-terms-agree]").getAttribute("aria-checked"),
            ).toBe("true");
            await primary(page).click();
            await page
              .locator("[data-onboarding-step]")
              .or(page.getByText(ERROR_SCREEN))
              .first()
              .waitFor();
            await shoot(page, "translated-welcome", engine, theme, window);
            expect(await shown()).toEqual({ errorScreen: 0, crashes: [] });
            expect(at(page)).toBe("/onboarding");
            expect(server.accepts).toEqual([{ version: "2026-11-21" }]);

            // And into onboarding's first step, still translated, which saves where they are.
            await waitUntil(
              () => server.onboarding.step !== 0,
              "the server to be told onboarding's first step",
            );
            await still(page);
            await shoot(page, "translated-onboarding", engine, theme, window);
            expect(server.onboarding.step).toBe(11);
            expect(await shown()).toEqual({ errorScreen: 0, crashes: [] });
            // Said at most once in the console, for whoever is looking, never once a change. The
            // walk may not need it: nothing a translator moved is changed by React on the way.
            expect(
              warnings.filter((said) => said.includes("translat")).length,
            ).toBeLessThanOrEqual(1);
          } finally {
            await page.close();
          }
        }, 60_000);
});

describe.concurrent.skipIf(!asked)(
  "A refusal is never read as no terms",
  () => {
    endWaitsAfterAll();
    /*
     * Only the API's plain not found is an OpenBot older than the terms. Any other 404 is a refusal
     * about this request, the organization it names included, and says nothing about whether the
     * person has agreed: read as no terms, it let them past the terms on OpenBot Cloud.
     */
    for (const engine of engines)
      test(`an organization not found holds the person at the terms, in ${engine}`, async () => {
        const server = new FakeServer("toAgree", true);
        server.termsAnswer = {
          status: 404,
          json: {
            status: 404,
            code: "ORGANIZATION_NOT_FOUND",
            detail: "That organization wasn't found.",
          },
        };
        const page = await open("/settings", server, engine, "light", WIDE);
        try {
          // Wherever the gate sends them, the first page they see is the terms.
          const first = page.getByRole("heading", { level: 1 }).first();
          await first.waitFor();
          await expectSettled(() => first.textContent()).toBe(
            "Before you get started",
          );
          expect(at(page)).toBe("/terms");
          // Once the read answers, the person agrees and goes on, as after any failed read.
          server.termsAnswer = null;
          await page.getByRole("button", { name: "Try again" }).click();
          await getStarted(page);
          await tick(page);
          await primary(page).click();
          await page.locator("[data-app-settings]").waitFor();
          expect(server.accepts).toEqual([{ version: "2026-11-21" }]);
        } finally {
          await page.close();
        }
      }, 60_000);
  },
);

describe.concurrent.skipIf(!asked)("On a phone", () => {
  endWaitsAfterAll();
  for (const engine of engines)
    test(`nothing on the terms or on Welcome runs off the side, in ${engine}`, async () => {
      const welcome = await open(
        "/",
        new FakeServer("none"),
        engine,
        "light",
        PHONE,
      );
      try {
        await heading(welcome, "Welcome to OpenBot");
        await welcome.getByRole("button", { name: "Get started" }).waitFor();
        expect(await measured(welcome)).toEqual(FINE);
      } finally {
        await welcome.close();
      }
      const page = await open(
        "/",
        new FakeServer("toAgree"),
        engine,
        "light",
        PHONE,
      );
      try {
        await heading(page, "Welcome to OpenBot");
        await getStarted(page);
        await primary(page).waitFor();
        expect(await measured(page)).toEqual(FINE);
      } finally {
        await page.close();
      }
    }, 60_000);
});

describe.skipIf(!asked)("Onboarding after accepting terms", () => {
  for (const engine of engines) {
    for (const window of [WIDE, PHONE]) {
      test(`the ten Cloud apps and preferences fit at ${window.width}, in ${engine}`, async () => {
        const server = new FakeServer("toAgree");
        server.terms.acceptanceNeeded = false;
        server.apps = { composioConfigured: true, directory: popularCloudApps };
        const page = await open(
          "/onboarding?step=apps",
          server,
          engine,
          "light",
          window,
        );
        try {
          await heading(page, "Connect your accounts");
          await expectSettled(() =>
            page.locator("[data-app]").allTextContents(),
          ).toEqual(popularCloudApps.map(({ name }) => name));
          expect((await measured(page)).sideways).toBe(false);
          await shoot(page, "apps", engine, "light", window);
          await page.getByRole("button", { name: "Continue" }).click();
          await heading(page, "Your preferences");
          await expectSettled(() =>
            page
              .getByRole("switch", { name: "Ask before every change" })
              .isEnabled(),
          ).toBe(true);
          expect((await measured(page)).sideways).toBe(false);
          await shoot(page, "preferences", engine, "light", window);
        } finally {
          await page.close();
        }
      }, 30_000);
    }
    for (const window of [{ width: 1024, height: 640 }, PHONE]) {
      test(`a tall Business calendar has one scroll area at ${window.width}, in ${engine}`, async () => {
        const server = new FakeServer("toAgree");
        server.terms.acceptanceNeeded = false;
        const page = await open(
          "/onboarding?step=business",
          server,
          engine,
          "dark",
          window,
          "no-preference",
        );
        const resizeErrors: string[] = [];
        page.on("pageerror", (error) => {
          if (error.message.includes("ResizeObserver loop"))
            resizeErrors.push(error.message);
        });
        try {
          await page.route("https://calendly.com/**", (route) =>
            route.fulfill({
              contentType: "text/html",
              body: '<body style="margin:0"><main style="height:1100px;padding:24px;box-sizing:border-box;background:#171719;color:white"><h2>Choose a time</h2><button style="margin-top:960px">Next</button></main></body>',
            }),
          );
          const openCalendar = page.getByRole("button", {
            name: "Book a demo",
          });
          await openCalendar.waitFor();
          await style(page);
          const left = page.locator("[data-business-offer]");
          const before = await left.boundingBox();
          const back = left.getByRole("button", { name: "Back" });
          const frame = page.getByTitle("Booking calendar");
          await openCalendar.click();
          await back.press("Enter");
          await expectSettled(() => frame.count()).toBe(0);
          expect(
            await openCalendar.evaluate(
              (button) => button === document.activeElement,
            ),
          ).toBe(true);
          await openCalendar.press("Enter");
          const pane = page.locator("[data-booking-panel]");
          const content = page.frameLocator('iframe[title="Booking calendar"]');
          await content
            .getByRole("heading", { name: "Choose a time" })
            .evaluate((_, origin) => {
              parent.postMessage(
                { event: "calendly.page_height", payload: { height: 1100 } },
                origin,
              );
            }, ORIGIN);
          await expectSettled(() =>
            pane.locator("[data-booking-calendar]").getAttribute("data-ready"),
          ).toBe("");
          await style(page);
          const sizes = await pane.evaluate((element) => ({
            documentHeight: document.documentElement.scrollHeight,
            paneHeight: element.clientHeight,
            paneContent: element.scrollHeight,
            documentOverflowX:
              document.documentElement.scrollWidth > innerWidth,
          }));
          expect(sizes.documentOverflowX).toBe(false);
          const notNow = left.getByRole("button", { name: "Not now" });
          await notNow.waitFor();
          const actions = await notNow.boundingBox();
          expect(actions).not.toBeNull();
          expect(actions!.y + actions!.height).toBeLessThanOrEqual(
            window.height,
          );
          if (window.width >= 1024) {
            expect(sizes.documentHeight).toBe(window.height);
            expect(sizes.paneContent).toBe(sizes.paneHeight);
            const after = await left.boundingBox();
            expect(after?.width).toBe(before?.width);
            expect(after?.y).toBe(before?.y);
            const nextTime = content.getByRole("button", { name: "Next" });
            await nextTime.click();
            expect(
              await nextTime.evaluate(() => globalThis.scrollY),
            ).toBeGreaterThan(0);
            expect(await page.evaluate(() => scrollY)).toBe(0);
            expect(await pane.evaluate((element) => element.scrollTop)).toBe(0);
            await nextTime.evaluate(() => globalThis.scrollTo(0, 0));
          } else {
            expect(sizes.documentHeight).toBeGreaterThan(window.height);
            expect(sizes.paneContent).toBe(sizes.paneHeight);
            expect((await frame.boundingBox())?.height).toBe(1100);
          }
          expect((await frame.boundingBox())?.width).toBeGreaterThanOrEqual(
            320,
          );
          await shoot(page, "business-booking", engine, "dark", window);
          expect(resizeErrors).toEqual([]);
        } finally {
          await page.close();
        }
      }, 30_000);
    }
    for (const theme of THEMES) {
      test(`the AI picker and workspace preview show their artwork in ${theme}, in ${engine}`, async () => {
        const server = new FakeServer("toAgree");
        server.terms.acceptanceNeeded = false;
        server.allowPersonalAi = true;
        const page = await open(
          "/onboarding?step=ai",
          server,
          engine,
          theme,
          WIDE,
        );
        try {
          const provider = (name: string) =>
            page.getByRole("button", { name, exact: true });
          await provider("ChatGPT").locator("img[data-mark]").waitFor();
          await provider("Claude").locator("img[data-mark]").waitFor();
          await provider("More providers").click();
          await style(page);
          // These three publish no mark we may show (shared/marks/README.md): OpenBot's neutral
          // icon in the tile, as on every other screen, never a letter or a logo (OB-DESIGN-11).
          for (const name of ["Gemini", "Grok", "Amazon Bedrock"]) {
            await expectSettled(() =>
              provider(name).locator("[data-provider-no-mark] svg").count(),
            ).toBe(1);
            await expectSettled(() =>
              provider(name).locator("[data-provider-no-mark]").textContent(),
            ).toBe("");
            await expectSettled(() =>
              provider(name).locator("img[data-mark]").count(),
            ).toBe(0);
          }
          await provider("Any OpenAI-compatible endpoint")
            .locator(".icon-cloud")
            .waitFor();
          const backdrop = await page
            .locator("[data-workspace-preview]")
            .evaluate((preview) => getComputedStyle(preview).backgroundImage);
          expect(backdrop).toContain("radial-gradient");
          await shoot(page, "ai-picker", engine, theme, WIDE);

          server.personalAiConnection = {
            provider: "google",
            login: "endpoint",
            model: null,
            endpointHost: "generativelanguage.googleapis.com",
            editable: true,
            keySet: true,
            ready: true,
            saved: [],
            source: "stored",
            changedAt: null,
          };
          await page.goto(`${ORIGIN}/onboarding?step=about`);
          const preview = page.locator("[data-workspace-preview]");
          // Gemini gets the neutral icon in the preview too, never a letter or a logo we may not use.
          await expectSettled(() =>
            preview.locator("[data-provider-no-mark] svg").count(),
          ).toBe(2);
          await expectSettled(() =>
            preview.locator('img[data-mark="Google Gemini"]').count(),
          ).toBe(0);
          await shoot(page, "ai-connected-preview", engine, theme, WIDE);
        } finally {
          await page.close();
        }
      }, 30_000);
    }
    for (const [theme, window] of [
      ["light", WIDE],
      ["dark", { width: 1024, height: 640 }],
      ["light", PHONE],
    ] as const) {
      test(`Business and first task fit in ${theme} at ${window.width}, in ${engine}`, async () => {
        const server = new FakeServer("toAgree");
        server.terms.acceptanceNeeded = false;
        const page = await open(
          "/onboarding?step=business",
          server,
          engine,
          theme,
          window,
        );
        try {
          await heading(page, "Bring OpenBot to your organization");
          await style(page);
          const workspace = page.locator("[data-workspace-preview]");
          await expectSettled(() => workspace.isVisible()).toBe(
            window.width >= 1024,
          );
          await expectSettled(() =>
            workspace.locator("[data-business-art] canvas").count(),
          ).toBe(1);
          expect(
            await workspace.evaluate(
              (element) => getComputedStyle(element).backgroundImage,
            ),
          ).toBe("none");
          expect((await measured(page)).sideways).toBe(false);
          await shoot(page, "business", engine, theme, window);
          await page.getByRole("button", { name: "Not now" }).click();
          await page.locator("[data-setup-recap]").waitFor();
          await style(page);
          expect((await measured(page)).sideways).toBe(false);
          await expectSettled(() =>
            page.locator("[data-first-task-box]").isVisible(),
          ).toBe(true);
          await expectSettled(() =>
            page.locator("[data-business-art]").count(),
          ).toBe(0);
          await shoot(page, "first-task", engine, theme, window);
        } finally {
          await page.close();
        }
      }, 30_000);
    }
  }
});

/** OpenBot Desktop's script for its Mac window, whose title bar lies over the page. */
const MAC_TITLE_BAR = (() => {
  const source = readFileSync(
    join(APP, "..", "desktop", "src-tauri", "src", "main.rs"),
    "utf8",
  );
  const found = source.match(
    /const OVERLAY_TITLE_BAR_PAGE: &str = r#"([\s\S]*?)"#;/,
  );
  if (!found?.[1]) throw new Error("OVERLAY_TITLE_BAR_PAGE is not in main.rs");
  return found[1];
})();

describe.skipIf(!asked)("The page's Sign out", () => {
  /*
   * Small, at the top right of the terms and of every onboarding step: inside the window at every
   * width, never over the heading, and pressed, not dragged, under the Mac's overlay title bar.
   */
  for (const engine of engines)
    for (const theme of THEMES)
      for (const window of [WIDE, PHONE])
        for (const [where, start, path, name] of [
          ["the terms", "toAgree", "/terms", "Welcome to OpenBot"],
          [
            "About you",
            "toAgree",
            "/onboarding?step=about",
            "Tell us about yourself.",
          ],
        ] as const)
          test(`sits clear of ${where}'s heading, ${theme} at ${window.width}, in ${engine}`, async () => {
            const server = new FakeServer(start);
            if (path.startsWith("/onboarding"))
              server.terms.acceptanceNeeded = false;
            if (where === "About you") {
              const picture = readFileSync(
                join(APP, "public", "apple-touch-icon.png"),
              );
              server.personImage = `data:image/png;base64,${picture.toString("base64")}`;
            }
            const page = await open(path, server, engine, theme, window);
            try {
              await heading(page, name);
              const button = page.locator("[data-onboarding-sign-out]");
              await button.waitFor();
              await style(page);
              const box = await button.boundingBox();
              const title = await page
                .getByRole("heading", { level: 1, name })
                .boundingBox();
              if (!box || !title) throw new Error("no Sign out or no heading");
              await expectSettled(() => button.textContent()).toBe("Sign out");
              expect(box.x).toBeGreaterThanOrEqual(0);
              expect(box.y).toBeGreaterThanOrEqual(0);
              expect(box.x + box.width).toBeLessThanOrEqual(window.width);
              const apart =
                box.y + box.height <= title.y ||
                title.y + title.height <= box.y ||
                box.x + box.width <= title.x ||
                title.x + title.width <= box.x;
              expect(apart).toBe(true);
              if (where === "About you" && window.width === WIDE.width) {
                const avatar = page.locator(
                  '[data-workspace-preview] [data-slot="avatar-image"]',
                );
                await avatar.waitFor();
                expect(
                  await avatar.evaluate(
                    (element: HTMLImageElement) => element.naturalWidth,
                  ),
                ).toBeGreaterThan(0);
              }
              await shoot(
                page,
                where === "About you" ? "about" : "welcome",
                engine,
                theme,
                window,
              );
              // Under OpenBot Desktop's Mac title bar, a press there is the button's, not the strip's.
              await page.evaluate(MAC_TITLE_BAR);
              await page.evaluate(
                () =>
                  new Promise((done) =>
                    requestAnimationFrame(() => requestAnimationFrame(done)),
                  ),
              );
              const pressed = await button.evaluate((element) => {
                const { x, y, width, height } = element.getBoundingClientRect();
                const top = document.elementFromPoint(
                  x + width / 2,
                  y + height / 2,
                );
                return {
                  overlay: document.documentElement.dataset.desktopTitlebar,
                  mine: top !== null && element.contains(top),
                  dragged:
                    top?.closest("[data-tauri-drag-region]") !== null &&
                    top?.closest("[data-tauri-drag-region]") !== undefined,
                };
              });
              expect(pressed).toEqual({
                overlay: "overlay",
                mine: true,
                dragged: false,
              });
            } finally {
              await page.close();
            }
          }, 60_000);
});

describe.skipIf(!asked)("No terms to agree to", () => {
  for (const engine of engines)
    test(`a self-hosted OpenBot never shows the terms, in ${engine}`, async () => {
      const server = new FakeServer("none", true);
      const page = await open("/settings", server, engine, "light", WIDE);
      try {
        await page.locator("[data-app-settings]").waitFor();
        expect(at(page)).toBe("/settings");
        // Asked for by its address, it sends them home.
        await page.goto(`${ORIGIN}/terms`);
        await page.locator("[data-app-home]").waitFor();
        expect(at(page)).toBe("/");
        expect(server.accepts).toEqual([]);
      } finally {
        await page.close();
      }
    }, 60_000);

  for (const engine of engines)
    test(`a new person on a self-hosted OpenBot goes to onboarding as before, in ${engine}`, async () => {
      const server = new FakeServer("none");
      const page = await open("/", server, engine, "light", WIDE);
      try {
        await heading(page, "Welcome to OpenBot");
        expect(at(page)).toBe("/onboarding");
      } finally {
        await page.close();
      }
    }, 60_000);

  for (const engine of engines)
    test(`an OpenBot older than the terms never shows them, in ${engine}`, async () => {
      const server = new FakeServer("toAgree", true);
      // A route it doesn't have: a 404 that isn't about the person.
      server.termsAnswer = { status: 404, json: { detail: "Not found." } };
      const page = await open("/settings", server, engine, "light", WIDE);
      try {
        await page.locator("[data-app-settings]").waitFor();
        expect(at(page)).toBe("/settings");
        expect(server.termsReads).toBeGreaterThan(0);
      } finally {
        await page.close();
      }
    }, 60_000);
});

// The screen, light and dark, wide and at a phone's width, its changed version, and the Welcome
// step after it, beside onboarding's Welcome from before to compare.
test.skipIf(!asked || !shots)(
  "screenshots of the terms, beside Welcome",
  async () => {
    for (const engine of engines)
      for (const theme of THEMES)
        for (const window of [WIDE, PHONE]) {
          const before = await open(
            "/",
            new FakeServer("none"),
            engine,
            theme,
            window,
          );
          try {
            await heading(before, "Welcome to OpenBot");
            await shoot(before, "compare-welcome", engine, theme, window);
            await shootEnd(before, "compare-welcome", engine, theme, window);
          } finally {
            await before.close();
          }

          const page = await open(
            "/",
            new FakeServer("toAgree"),
            engine,
            theme,
            window,
          );
          try {
            await heading(page, "Welcome to OpenBot");
            expect(await measured(page)).toEqual(FINE);
            await shoot(page, "screen", engine, theme, window);
            await shootEnd(page, "screen", engine, theme, window);
            await getStarted(page);
            await tick(page);
            await shoot(page, "screen-ticked", engine, theme, window);
            await primary(page).click();
            await page.waitForURL((url) => url.pathname === "/onboarding");
            await shoot(page, "after-welcome", engine, theme, window);
            await shootEnd(page, "after-welcome", engine, theme, window);
          } finally {
            await page.close();
          }

          const changed = await open(
            "/",
            new FakeServer("changed", true),
            engine,
            theme,
            window,
          );
          try {
            await heading(changed, "The terms have changed");
            expect(await measured(changed)).toEqual(FINE);
            await shoot(changed, "changed", engine, theme, window);
          } finally {
            await changed.close();
          }
        }
  },
  600_000,
);
