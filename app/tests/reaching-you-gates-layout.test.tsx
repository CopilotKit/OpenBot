import { afterAll, beforeAll, describe, expect } from "bun:test";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Browser, Page, Route } from "playwright-core";
import { compile } from "tailwindcss";
import { expectSettled } from "../../tests/support/settled-read";
import { ME_PATH, meResponse } from "./accounts-api";
import {
  DEPLOYMENT_PATH,
  deploymentBody,
  MY_CAPABILITIES_PATH,
  myCapabilitiesResponse,
} from "./admin-settings-api";
import { answerBotsList } from "./bots-api";
import { browserBuild } from "./browser-bundle";
import { launchBrowserEngines, selectedEngines } from "./browser-engines";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";
import { CONVERSATIONS_PATH, conversationPage } from "./conversations-api";
import { notificationsResponse } from "./notifications-api";
import { still } from "./page-still";
import { test } from "./renderer-crash";

/**
 * A Bot's Reaching you, in a real browser, in each state a way to reach the person can be in (shared/feature-gates.ts):
 * not set up on OpenBot Cloud, not set up where a company runs OpenBot (its admin gets Set it up), and turned off by an
 * admin (an admin gets Open Permissions). Each row says why in one line, its button sits inside the row, and its link
 * lands where it says.
 *
 * Reported by Sam, the admin of his own organization on OpenBot Cloud: the row said "An admin has to turn on Slack and
 * Teams first", where no admin can.
 *
 *   OPENBOT_APP_BROWSER=1 OPENBOT_APP_ENGINES=chromium,webkit bun test app/tests/reaching-you-gates-layout.test.tsx
 *
 * With OPENBOT_APP_SHOTS=<dir> it also saves each as reaching-you-<scene>-<scheme>-<engine>.png.
 */
const asked = process.env.OPENBOT_APP_BROWSER === "1";
const shots = process.env.OPENBOT_APP_SHOTS;

const APP = join(import.meta.dir, "..");
const ORIGIN = "http://openbot.test";
const WINDOW = { width: 1280, height: 900 } as const;

type Scheme = "light" | "dark";
type Scene = {
  role: "admin" | "member";
  notSetUp: { features: string[]; setUpBy: "admin" | "openbot" };
  slackTeams: boolean;
  available: { slack: boolean; teams: boolean; sms: boolean };
  /** Each row's title, the sentence it says, and the link it offers, if any. */
  rows: [string, string, { name: string; lands: string } | null][];
};

const SCENES: Record<string, Scene> = {
  "cloud-admin": {
    role: "admin",
    notSetUp: { features: ["slack", "teams", "sms"], setUpBy: "openbot" },
    slackTeams: true,
    available: { slack: false, teams: false, sms: false },
    rows: [
      ["Link Slack", "Slack isn't available on this OpenBot yet.", null],
      [
        "Link Microsoft Teams",
        "Microsoft Teams isn't available on this OpenBot yet.",
        null,
      ],
      [
        "Connect a phone",
        "Text messages aren't available on this OpenBot yet.",
        null,
      ],
    ],
  },
  "self-hosted-admin": {
    role: "admin",
    notSetUp: { features: ["slack", "teams", "sms"], setUpBy: "admin" },
    slackTeams: true,
    available: { slack: false, teams: false, sms: false },
    rows: [
      [
        "Link Slack",
        "Slack isn't available on this OpenBot yet.",
        { name: "Set it up", lands: "Setup" },
      ],
      [
        "Link Microsoft Teams",
        "Microsoft Teams isn't available on this OpenBot yet.",
        { name: "Set it up", lands: "Setup" },
      ],
      [
        "Connect a phone",
        "Text messages aren't available on this OpenBot yet.",
        null,
      ],
    ],
  },
  "turned-off-member": {
    role: "member",
    notSetUp: { features: ["sms"], setUpBy: "admin" },
    slackTeams: false,
    available: { slack: true, teams: true, sms: false },
    rows: [
      [
        "Link Slack",
        "An admin turned off Slack for you. Ask an admin to turn it on.",
        null,
      ],
    ],
  },
  "turned-off-admin": {
    role: "admin",
    notSetUp: { features: ["sms"], setUpBy: "admin" },
    slackTeams: false,
    available: { slack: true, teams: true, sms: false },
    rows: [
      [
        "Link Slack",
        "Slack is turned off for you in Permissions.",
        { name: "Open Permissions", lands: "Permissions" },
      ],
    ],
  },
};

/** What the server answers for `scene`, as the API does. */
function answer(scene: Scene, url: string, method: string): Response {
  const path = new URL(url).pathname;
  if (path === DEPLOYMENT_PATH)
    return Response.json({ ...deploymentBody(), notSetUp: scene.notSetUp });
  if (path === ME_PATH)
    return meResponse({ user: { id: "sam", role: scene.role } });
  if (path === MY_CAPABILITIES_PATH)
    return myCapabilitiesResponse({
      capabilities: { slackTeams: scene.slackTeams },
    });
  const reach = notificationsResponse(method, `${path}${new URL(url).search}`, {
    bindings: [],
    available: { ...scene.available, push: false },
  });
  if (reach) return reach;
  if (path === CONVERSATIONS_PATH) return Response.json(conversationPage([]));
  return (
    answerBotsList(
      `${path}${new URL(url).search}`,
      { method },
      {
        visible: [{ id: "expenses", name: "Expenses" }],
      },
    ) ?? Response.json({ error: "not found" }, { status: 404 })
  );
}

async function fulfil(route: Route, response: Response) {
  await route.fulfill({
    status: response.status,
    contentType: response.headers.get("content-type") ?? "application/json",
    body: await response.text(),
  });
}

async function bundle(): Promise<string> {
  const built = await browserBuild({
    entrypoints: [
      join(import.meta.dir, "reaching-you-gates-layout.fixture.tsx"),
    ],
    target: "browser",
    define: { "process.env.NODE_ENV": JSON.stringify("production") },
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

const browsers: [string, Browser][] = [];
let script: string;

beforeAll(async () => {
  if (!asked) return;
  script = await bundle();
  await launchBrowserEngines(
    await import("playwright-core"),
    process.env.OPENBOT_APP_ENGINES,
    browsers,
  );
}, 120_000);

afterAll(async () => {
  for (const [, browser] of browsers) await browser.close();
}, BROWSER_TEARDOWN_MS);

/** Reaching you in a window, for `scene`, drawn in `scheme`. */
async function open(
  browser: Browser,
  scene: Scene,
  scheme: Scheme,
): Promise<Page> {
  const page = await browser.newPage({ viewport: WINDOW, colorScheme: scheme });
  page.on("pageerror", (error) => console.error(error));
  const inter = join(packageDir("@fontsource-variable/inter"), "files");
  await page.routeWebSocket(/.*/, () => {});
  await page.route(`${ORIGIN}/**`, (route) => {
    const url = route.request().url();
    const path = new URL(url).pathname;
    if (path === "/view.js")
      return route.fulfill({ contentType: "text/javascript", body: script });
    const font = join(inter, path.split("/").pop() ?? "");
    if (path.startsWith("/files/") && existsSync(font))
      return route.fulfill({ path: font });
    if (path.startsWith("/api/"))
      return fulfil(route, answer(scene, url, route.request().method()));
    return route.fulfill({
      contentType: "text/html",
      body: `<!doctype html><html lang="en" class="${scheme}"><head><meta charset="utf-8"></head><body><div id="root"></div><script type="module" src="/view.js"></script></body></html>`,
    });
  });
  await page.goto(`${ORIGIN}/bots/expenses/reach`);
  await page.getByText("Connect a phone", { exact: true }).waitFor();
  const classes = await page.evaluate(() =>
    [...document.querySelectorAll("[class]")].flatMap((element) => [
      ...element.classList,
    ]),
  );
  await page.addStyleTag({ content: await stylesheet([...new Set(classes)]) });
  await page.evaluate(() => document.fonts.ready);
  await still(page);
  return page;
}

describe.skipIf(!asked)("Reaching you says why each way is off", () => {
  for (const engine of selectedEngines(process.env.OPENBOT_APP_ENGINES))
    for (const [name, scene] of Object.entries(SCENES))
      for (const scheme of ["light", "dark"] as const)
        test(`${name}, ${scheme}, in ${engine}`, async () => {
          const browser = browsers.find(([each]) => each === engine)?.[1];
          if (!browser) throw new Error(`no ${engine}`);
          const page = await open(browser, scene, scheme);
          try {
            if (shots) {
              mkdirSync(shots, { recursive: true });
              await page.screenshot({
                path: join(
                  shots,
                  `reaching-you-${name}-${scheme}-${engine}.png`,
                ),
                fullPage: true,
              });
            }
            // In every scene here no way is on for the person: nothing above the rows names one.
            await expectSettled(() =>
              page.getByText("Bots reach you in OpenBot for now.").isVisible(),
            ).toBe(true);
            await expectSettled(() =>
              page.getByText(/In a Slack or Teams channel/).count(),
            ).toBe(0);
            for (const [title, says, link] of scene.rows) {
              const row = page
                .locator("[data-slot='item']")
                .filter({ hasText: title });
              await expectSettled(() => row.getByText(says).isVisible()).toBe(
                true,
              );
              const rowBox = await row.boundingBox();
              // Base UI gives a Button drawn as a link role="button": found as the anchor it is.
              const links = row.locator("a");
              if (!link) {
                await expectSettled(() => links.count()).toBe(0);
                continue;
              }
              const button = row.locator("a", { hasText: link.name });
              const box = await button.boundingBox();
              expect(rowBox).not.toBeNull();
              expect(box).not.toBeNull();
              if (!rowBox || !box) continue;
              // Inside its row, never past its edge.
              expect(box.x).toBeGreaterThanOrEqual(rowBox.x);
              expect(box.x + box.width).toBeLessThanOrEqual(
                rowBox.x + rowBox.width + 0.5,
              );
            }
            const first = scene.rows.find(([, , link]) => link);
            if (first?.[2]) {
              await page
                .locator("[data-slot='item']")
                .filter({ hasText: first[0] })
                .locator("a", { hasText: first[2].name })
                .click();
              await page
                .getByRole("heading", { name: first[2].lands })
                .waitFor();
            }
          } finally {
            await page.close();
          }
        }, 60_000);
});
