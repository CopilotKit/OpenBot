import { afterAll, beforeAll, describe, expect } from "bun:test";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Browser, BrowserType, Page } from "playwright-core";
import { compile } from "tailwindcss";
import { expectSettled } from "../../tests/support/settled-read";
import { personBody } from "./accounts-api";
import { deploymentBody } from "./admin-settings-api";
import { approvalInboxResponse } from "./approvals-api";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";
import { marksPlugin } from "./marks-plugin";
import { still } from "./page-still";
import { test } from "./renderer-crash";
import { screenLinkLooks } from "./screen-link-style";
import {
  MINE_CALLS,
  mineWaitingRequests,
} from "./settings-tool-cards-mine.calls";
import { browserBuild } from "./browser-bundle";

/**
 * The person's-own cards hold their layout in a conversation and read as the screens they list or
 * change, in light and dark, wide and at a phone's width, in Chromium and WebKit.
 *
 * Two pages. A conversation in the app's real frame (settings-tool-cards-mine.fixture.tsx): what the
 * person has connected and which organizations they are in, an API key revoked, an app disconnected,
 * an invitation accepted, a phone removed, each waiting for approval and once answered, and two
 * refusals. And each list card beside its screen (settings-tool-cards-mine-screens.fixture.tsx):
 * API keys, saved logins and connected browsers; Invitations; Your devices.
 *
 *   OPENBOT_APP_BROWSER=1 bun test app/tests/settings-tool-cards-mine-layout.test.tsx
 *
 * Chromium by default. OPENBOT_APP_ENGINES=chromium,webkit adds WebKit. With OPENBOT_APP_SHOTS=<dir>
 * each page is saved as <page>-<engine>-<theme>-<width>.png.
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
const WIDE = { width: 1440, height: 900 };
const PHONE = { width: 390, height: 844 };
const THEMES = ["light", "dark"] as const;
type Theme = (typeof THEMES)[number];
type Window = { width: number; height: number };

const DANA = {
  id: "dana",
  name: "Dana Whitfield",
  email: "dana.whitfield@northwind.example",
};

/** What the API answers for one read the frame makes, or undefined. */
function answer(path: string): unknown {
  if (path === `${ORGANIZATION}/deployment`) return deploymentBody();
  if (path === `${ORGANIZATION}/people/me`)
    return {
      person: personBody({ ...DANA, role: "owner" as never }),
      openbotVersion: "v1.4.0",
    };
  if (path === "/api/v2/people/me/organizations")
    return {
      organizations: [
        {
          id: "default",
          slug: "northwind",
          name: "Northwind Freight",
          role: "owner",
          active: true,
          personal: false,
          joinedAt: "2026-11-01T09:00:00.000Z",
        },
      ],
      canCreate: true,
      nextCursor: null,
    };
  return undefined;
}

async function bundle(fixture: string): Promise<string> {
  const built = await browserBuild({
    entrypoints: [join(import.meta.dir, fixture)],
    target: "browser",
    define: { "process.env.NODE_ENV": JSON.stringify("production") },
    // AI providers' tiles draw each provider's mark.
    plugins: [marksPlugin],
  });
  if (!built.success) throw new AggregateError(built.logs, "bundle failed");
  const script = built.outputs.find((output) => output.kind === "entry-point");
  if (!script) throw new Error("bundle has no entry point");
  return script.text();
}

function packageDir(name: string): string {
  const dir = [
    join(APP, "node_modules", name),
    join(APP, "..", "node_modules", name),
  ].find(existsSync);
  if (!dir) throw new Error(`no package ${name}`);
  return dir;
}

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
const scripts = new Map<"conversation" | "screens", string>();

beforeAll(async () => {
  if (!asked) return;
  scripts.set(
    "conversation",
    await bundle("settings-tool-cards-mine.fixture.tsx"),
  );
  scripts.set(
    "screens",
    await bundle("settings-tool-cards-mine-screens.fixture.tsx"),
  );
  const playwright = await import("playwright-core");
  for (const engine of engines) {
    const type: BrowserType = playwright[engine];
    browsers.set(
      engine,
      await type.launch(engine === "chromium" ? { channel: "chromium" } : {}),
    );
  }
}, 120_000);

afterAll(async () => {
  for (const browser of browsers.values()) await browser.close();
}, BROWSER_TEARDOWN_MS);

type Scene = {
  name: string;
  script: "conversation" | "screens";
  path: string;
  ready: (page: Page) => Promise<unknown>;
};

const SCENES: Scene[] = [
  {
    name: "mine-connections",
    script: "conversation",
    path: "/conversation/connections",
    ready: async (page) => {
      await page
        .getByRole("region", { name: "Waiting for your approval" })
        .waitFor();
      await page.getByText("Open API keys").waitFor();
    },
  },
  {
    name: "mine-membership",
    script: "conversation",
    path: "/conversation/membership",
    ready: async (page) => {
      await page
        .getByRole("region", { name: "Waiting for your approval" })
        .waitFor();
      await page.getByText("Join Harbor Legal", { exact: true }).waitFor();
    },
  },
  {
    name: "mine-devices",
    script: "conversation",
    path: "/conversation/devices",
    ready: async (page) => {
      await page
        .getByRole("region", { name: "Waiting for your approval" })
        .waitFor();
      await page.getByText("Open Notifications").waitFor();
    },
  },
  {
    name: "mine-browser",
    script: "conversation",
    path: "/conversation/browser",
    ready: async (page) => {
      await page
        .getByRole("region", { name: "Waiting for your approval" })
        .waitFor();
      await page.getByText("Sign out of github.com").waitFor();
    },
  },
  {
    name: "mine-key",
    script: "conversation",
    path: "/conversation/key",
    ready: async (page) => {
      await page
        .getByRole("region", { name: "Waiting for your approval" })
        .waitFor();
      await page.locator('[data-key-check="passed"]').waitFor();
    },
  },
  {
    name: "mine-windows",
    script: "conversation",
    path: "/conversation/windows",
    ready: async (page) => {
      await page
        .getByRole("region", { name: "Waiting for your approval" })
        .waitFor();
      await page.getByText("Open Windows computer").waitFor();
    },
  },
  {
    name: "mine-beside-screens",
    script: "screens",
    path: "/",
    ready: async (page) => {
      await page.getByText("Chrome on Dana's MacBook").last().waitFor();
      await page.getByText("Sara Lindqvist", { exact: false }).last().waitFor();
      await page
        .getByText("admin.quarterly-reconciliation.northwind-freight.example")
        .last()
        .waitFor();
    },
  },
];

/** Each scene's waiting approvals, by title: what the change does, as a person would say it. */
const APPROVAL_TITLES: Record<string, string[]> = {
  connections: ["Revoke an API key"],
  membership: ["Join an organization"],
  devices: ["Change your settings"],
  browser: ["Sign Scout out of a site"],
  key: ["Check that a connector's key still works"],
  windows: ["Create your Windows computer"],
};

async function open(
  scene: Scene,
  engine: string,
  theme: Theme,
  window: Window,
): Promise<Page> {
  const browser = browsers.get(engine);
  if (!browser) throw new Error(`no ${engine}`);
  const page = await browser.newPage({
    viewport: window,
    colorScheme: theme,
    reducedMotion: "reduce",
  });
  page.on("pageerror", (error) => console.error(error));
  const script = scripts.get(scene.script) ?? "";
  const inter = join(packageDir("@fontsource-variable/inter"), "files");
  await page.route(`${ORIGIN}/**`, async (route) => {
    const url = new URL(route.request().url());
    const path = url.pathname;
    if (path === "/screens.js")
      return route.fulfill({ contentType: "text/javascript", body: script });
    const font = join(inter, path.split("/").pop() ?? "");
    if (path.startsWith("/files/") && existsSync(font))
      return route.fulfill({ path: font });
    if (path.startsWith("/api/")) {
      const approvals = approvalInboxResponse(path, {
        requests: mineWaitingRequests(),
      });
      if (approvals)
        return route.fulfill({
          contentType: "application/json",
          body: await approvals.text(),
        });
      const body = answer(path);
      return body === undefined
        ? route.fulfill({ status: 404, json: { detail: "Not found." } })
        : route.fulfill({ json: body });
    }
    return route.fulfill({
      contentType: "text/html",
      body: `<!doctype html><html lang="en" class="${theme}" style="color-scheme: ${theme}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1.0"></head><body><div id="root"></div><script type="module" src="/screens.js"></script></body></html>`,
    });
  });
  await page.goto(`${ORIGIN}${scene.path}`);
  await scene.ready(page);
  const classes = await page.evaluate(() =>
    [...document.querySelectorAll("[class]")].flatMap((element) => [
      ...element.classList,
    ]),
  );
  await page.addStyleTag({ content: await stylesheet([...new Set(classes)]) });
  await page.evaluate(() => document.fonts.ready);
  // The screens page draws what it was given and holds every read it repeats on purpose
  // (settings-tool-cards-mine-screens.fixture.tsx): still means only that nothing moves.
  await still(page, { heldReads: scene.script === "screens" });
  return page;
}

/** What a person would see wrong: sideways scroll, a control cut off, words spilling out of a card. */
async function measured(page: Page) {
  return page.evaluate(() => {
    const inside = (rect: DOMRect) =>
      rect.left >= -0.5 && rect.right <= innerWidth + 0.5;
    const shown = (element: Element) => {
      const rect = element.getBoundingClientRect();
      return rect.width > 0 && rect.height > 0;
    };
    const cut = [...document.querySelectorAll("button, a, input")]
      .filter(shown)
      .filter((control) => !control.matches("[data-sidebar=rail]"))
      .filter((control) => !inside(control.getBoundingClientRect()))
      .map((control) => control.textContent?.trim() || control.tagName);
    const spilling: string[] = [];
    for (const card of document.querySelectorAll(
      "[data-settings-card], [data-slot=decision-card]",
    )) {
      const box = card.getBoundingClientRect();
      for (const child of card.querySelectorAll("*")) {
        const rect = child.getBoundingClientRect();
        if (rect.width === 0) continue;
        if (child.matches("input[aria-hidden=true], input[type=checkbox]"))
          continue;
        if (rect.right > box.right + 0.5 || rect.left < box.left - 0.5)
          spilling.push(
            child.textContent?.trim().slice(0, 40) ?? child.tagName,
          );
      }
    }
    return {
      sideways:
        document.documentElement.scrollWidth > innerWidth ||
        document.body.scrollWidth > innerWidth,
      cut,
      spilling: [...new Set(spilling)],
    };
  });
}

/** Each pair's list rows by title, the screen's words, and whether they sit side by side. */
function pairs(page: Page) {
  return page.evaluate(() => {
    const words = (node: Element | null | undefined) =>
      (node?.textContent ?? "").replace(/\s+/g, " ").trim();
    const out: Record<
      string,
      { titles: string[]; screen: string; side: boolean }
    > = {};
    for (const pair of document.querySelectorAll("[data-pair]")) {
      const card = pair.querySelector('[data-side="card"]');
      const screen = pair.querySelector('[data-side="screen"]');
      const cardBox = card?.getBoundingClientRect();
      const screenBox = screen?.getBoundingClientRect();
      out[pair.getAttribute("data-pair") ?? ""] = {
        titles: [
          ...(card?.querySelectorAll("[data-own] [data-slot=item-title]") ??
            []),
        ].map(words),
        screen: words(screen),
        side:
          cardBox !== undefined &&
          screenBox !== undefined &&
          Math.abs(cardBox.top - screenBox.top) < 4 &&
          cardBox.right <= screenBox.left,
      };
    }
    return out;
  });
}

describe.skipIf(!asked)(
  "the person's-own cards, and the screens they read as",
  () => {
    for (const scene of SCENES)
      for (const engine of engines)
        for (const theme of THEMES)
          for (const size of [WIDE, PHONE])
            test(`${scene.name} in ${engine}, ${theme}, ${size.width}px`, async () => {
              // A conversation is looked at whole.
              const page = await open(scene, engine, theme, {
                ...size,
                height: 3600,
              });
              try {
                if (shots) {
                  mkdirSync(shots, { recursive: true });
                  await page.screenshot({
                    path: join(
                      shots,
                      `${scene.name}-${engine}-${theme}-${size.width}.png`,
                    ),
                    fullPage: true,
                  });
                }
                expect(await measured(page)).toEqual({
                  sideways: false,
                  cut: [],
                  spilling: [],
                });
                if (scene.script === "screens") {
                  const drawn = await pairs(page);
                  expect(Object.keys(drawn)).toEqual([
                    "connections",
                    "membership",
                    "devices",
                    "browser",
                  ]);
                  for (const pair of Object.values(drawn))
                    expect(pair.side).toBe(size.width >= 1024);
                  // Every API key, login, browser and invitation the card lists, its screen lists too.
                  for (const title of [
                    "Nightly report",
                    "carrier-portal.northwind-freight.example",
                    "Chrome on Dana's MacBook",
                  ]) {
                    expect(drawn.connections?.titles).toContain(title);
                    expect(drawn.connections?.screen).toContain(title);
                  }
                  for (const title of ["Harbor Legal"]) {
                    expect(drawn.membership?.titles).toContain(title);
                    expect(drawn.membership?.screen).toContain(title);
                  }
                  expect(drawn.devices?.screen).toContain("Your devices");
                  // Every site the card lists, the Bot's Computer page lists too, by the same host.
                  for (const title of [
                    "github.com",
                    "carrier-portal.northwind-freight.example",
                    "admin.quarterly-reconciliation.northwind-freight.example",
                  ]) {
                    expect(drawn.browser?.titles).toContain(title);
                    expect(drawn.browser?.screen).toContain(title);
                  }
                  return;
                }
                const key = scene.path.split("/").pop() ?? "";
                const calls = MINE_CALLS.filter((call) => call.scene === key);
                // Each call that ran or was refused is its own card.
                await expectSettled(() =>
                  page.locator("[data-settings-card]").count(),
                ).toBe(calls.filter((call) => call.state !== "waiting").length);
                const waiting = page.getByRole("region", {
                  name: "Waiting for your approval",
                });
                await expectSettled(() =>
                  waiting
                    .locator(
                      "[data-slot=decision-card] figcaption > div > p:first-child",
                    )
                    .allTextContents(),
                ).toEqual(APPROVAL_TITLES[key] ?? []);
                // Each card opens its screen with the link every settings card uses.
                const links = await screenLinkLooks(
                  page,
                  "[data-settings-card]",
                );
                expect(links.length).toBeGreaterThan(0);
                for (const link of links)
                  expect(link).toMatchObject({
                    underlined: false,
                    chevron: true,
                    primary: true,
                    weight: "500",
                  });
              } finally {
                await page.close();
              }
            }, 90_000);
  },
);
