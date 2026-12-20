import { afterAll, beforeAll, describe, expect } from "bun:test";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Browser, Page } from "playwright-core";
import { compile } from "tailwindcss";
import { personBody } from "./accounts-api";
import { deploymentBody } from "./admin-settings-api";
import { launchBrowserEngines, selectedEngines } from "./browser-engines";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";
import {
  personalSkillBody,
  personLearning,
  personLearningBody,
  reviewBody,
  spaceBody,
} from "./learning-api";
import { marksPlugin } from "./marks-plugin";
import { still } from "./page-still";
import { test } from "./renderer-crash";
import { SKILLS_PATH, skillBody, type TodaySkill } from "./skills-api";
import { browserBuild } from "./browser-bundle";

/**
 * Admin's overview and sidebar, and Skills, in a real browser in the app's real frames
 * (learning-offered.fixture.tsx), for an organization with Learning and one without (`learning` on
 * the deployment). Without it, nothing of Learning is drawn and nothing stands where it was: no
 * Automatic learning in the sidebar or the overview, no Learning section, no learned skill, no
 * sharing choice, no heading over nothing. With it, both screens are as they were.
 *
 *   OPENBOT_APP_BROWSER=1 OPENBOT_APP_ENGINES=chromium,webkit bun test app/tests/learning-offered-layout.test.tsx
 *
 * With OPENBOT_APP_SHOTS=<dir> each screen is saved as <screen>-learning-<on|off>-<engine>-<theme>.png.
 */
const asked = process.env.OPENBOT_APP_BROWSER === "1";
const shots = process.env.OPENBOT_APP_SHOTS;

const APP = join(import.meta.dir, "..");
const ORIGIN = "http://openbot.test";
const ORGANIZATION = "/api/v2/organizations/default";
const WINDOW = { width: 1440, height: 1400 };
const THEMES = ["light", "dark"] as const;
type Theme = (typeof THEMES)[number];

const DANA = {
  id: "dana",
  name: "Dana Whitfield",
  email: "dana.whitfield@northwind.example",
};

const WRITTEN: TodaySkill = {
  slug: "weekly-report",
  title: "Weekly report",
  summary:
    "Sums up the week's support tickets every Friday at 4pm and posts it to #support.",
  instructions: "Read every ticket closed this week in the support inbox.",
  ownerUserId: DANA.id,
  usableOnYourBots: true,
};

const ORGANIZATIONS: TodaySkill = {
  slug: "onboarding",
  title: "Onboarding",
  summary: "Walks a new starter through their first week.",
  instructions: "Send the welcome pack.",
  ownerUserId: null,
  usableOnYourBots: true,
};

const ME = personLearning("me");

/** What the API answers for one read, or undefined for an address these screens never ask. */
function answer(path: string, learning: boolean): unknown {
  if (path === `${ORGANIZATION}/deployment`)
    return { ...deploymentBody(), learning };
  if (path === `${ORGANIZATION}/people/me`)
    return {
      person: personBody({ ...DANA, role: "admin" as never }),
      openbotVersion: "v1.4.0",
    };
  if (path === "/api/v2/people/me/organizations")
    return {
      organizations: [
        {
          id: "default",
          slug: "northwind",
          name: "Northwind Freight",
          role: "admin",
          active: true,
          personal: false,
          joinedAt: "2026-11-01T09:00:00.000Z",
        },
      ],
      canCreate: true,
      nextCursor: null,
    };
  if (path === `${ORGANIZATION}/bots`) return { bots: [], nextCursor: null };
  if (path === SKILLS_PATH)
    return {
      skills: [WRITTEN, ORGANIZATIONS].map(skillBody),
      nextCursor: null,
    };
  if (path === `${ORGANIZATION}/people/me/browser`) return { available: true };
  if (path === ME.settings)
    return personLearningBody({
      mode: "closed",
      sharingAllowed: true,
      skills: [
        personalSkillBody({
          name: "invoice-follow-up",
          description:
            "Chases an unpaid invoice with a polite reminder after 14 days.",
          open: false,
          approvedBy: "person",
          sharing: "none",
        }),
      ],
    });
  if (path === ME.review)
    return reviewBody({
      canReview: true,
      spaces: [spaceBody({ proposals: [] })],
    });
  return undefined;
}

async function bundle(): Promise<string> {
  const built = await browserBuild({
    entrypoints: [join(import.meta.dir, "learning-offered.fixture.tsx")],
    target: "browser",
    define: { "process.env.NODE_ENV": JSON.stringify("production") },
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

const opened: [string, Browser][] = [];
let script: string;

beforeAll(async () => {
  if (!asked) return;
  script = await bundle();
  const playwright = await import("playwright-core");
  await launchBrowserEngines(
    playwright as never,
    process.env.OPENBOT_APP_ENGINES,
    opened,
  );
}, 120_000);

afterAll(async () => {
  for (const [, browser] of opened) await browser.close();
}, BROWSER_TEARDOWN_MS);

type Screen = {
  name: string;
  path: string;
  ready: (page: Page) => Promise<unknown>;
};

const SCREENS: Screen[] = [
  {
    name: "admin",
    path: "/admin",
    ready: (page) =>
      page
        .getByRole("link", { name: /^People/ })
        .first()
        .waitFor(),
  },
  {
    name: "skills",
    path: "/skills",
    ready: (page) => page.getByText("Weekly report").first().waitFor(),
  },
];

const css = new Map<string, string>();

async function open(
  screen: Screen,
  engine: string,
  theme: Theme,
  learning: boolean,
): Promise<{ page: Page; asked: string[] }> {
  const browser = opened.find(([name]) => name === engine)?.[1];
  if (!browser) throw new Error(`no ${engine}`);
  const page = await browser.newPage({
    viewport: WINDOW,
    colorScheme: theme,
    reducedMotion: "reduce",
  });
  page.on("pageerror", (error) => console.error(error));
  const inter = join(packageDir("@fontsource-variable/inter"), "files");
  const askedFor: string[] = [];
  await page.route(`${ORIGIN}/**`, async (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    if (path === "/screens.js")
      return route.fulfill({ contentType: "text/javascript", body: script });
    const font = join(inter, path.split("/").pop() ?? "");
    if (path.startsWith("/files/") && existsSync(font))
      return route.fulfill({ path: font });
    if (path.startsWith("/api/")) {
      askedFor.push(path);
      const body = answer(path, learning);
      return body === undefined
        ? route.fulfill({ status: 404, json: { detail: "Not found." } })
        : route.fulfill({ json: body });
    }
    return route.fulfill({
      contentType: "text/html",
      body: `<!doctype html><html lang="en" class="${theme}" style="color-scheme: ${theme}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1.0"></head><body><div id="root"></div><script type="module" src="/screens.js"></script></body></html>`,
    });
  });
  await page.goto(`${ORIGIN}${screen.path}`);
  await screen.ready(page);
  // The answer about Learning is in, and the screen drawn from it.
  await page.waitForFunction(() =>
    performance
      .getEntriesByType("resource")
      .some((entry) => entry.name.endsWith("/deployment")),
  );
  const key = `${screen.name}-${learning}`;
  let sheet = css.get(key);
  if (!sheet) {
    const classes = await page.evaluate(() =>
      [...document.querySelectorAll("[class]")].flatMap((element) => [
        ...element.classList,
      ]),
    );
    sheet = await stylesheet([...new Set(classes)]);
    css.set(key, sheet);
  }
  await page.addStyleTag({ content: sheet });
  await page.evaluate(() => document.fonts.ready);
  await still(page);
  return { page, asked: askedFor };
}

/** What the screen shows of Learning, and what a person would see wrong. */
async function measured(page: Page) {
  return page.evaluate(() => {
    const hrefs = [...document.querySelectorAll("a[href]")].map((link) =>
      link.getAttribute("href"),
    );
    const headings = [...document.querySelectorAll("main h2, section h2")];
    // A section heading with nothing under it: a gap where something was.
    const empty = headings
      .filter(
        (heading) =>
          !heading
            .closest("section")
            ?.querySelector("a, button, [data-slot=item], p, li"),
      )
      .map((heading) => heading.textContent?.trim());
    const inside = (rect: DOMRect) =>
      rect.left >= -0.5 && rect.right <= innerWidth + 0.5;
    const cut = [...document.querySelectorAll("button, a, input")]
      .filter((control) => {
        const rect = control.getBoundingClientRect();
        return rect.width > 1 && rect.height > 1;
      })
      .filter((control) => !control.matches("[data-sidebar=rail]"))
      .filter((control) => !control.matches("input[aria-hidden=true]"))
      // The page's own file picker, which the Upload skill button opens.
      .filter((control) => !control.matches("input[type=file]"))
      // The side panel, closed: no width at all, so nothing in it is drawn.
      .filter((control) => {
        const pane = control.closest("[data-slot=detail-pane]");
        return (
          !pane || (pane.parentElement?.getBoundingClientRect().width ?? 0) > 0
        );
      })
      .filter((control) => !inside(control.getBoundingClientRect()))
      .map(
        (control) =>
          control.textContent?.trim() ||
          control.getAttribute("aria-label") ||
          control.outerHTML.slice(0, 160),
      );
    return {
      learningLinks: hrefs.filter(
        (href) => href === "/admin/learning" || href === "/browser",
      ).length,
      // The page's own choices, not the frame's.
      pressedChoices: document.querySelectorAll(
        "[data-slot=sidebar-inset] button[aria-pressed]",
      ).length,
      headings: headings.map((heading) => heading.textContent?.trim()),
      empty,
      cut,
      sideways:
        document.documentElement.scrollWidth > innerWidth ||
        document.body.scrollWidth > innerWidth,
    };
  });
}

describe.skipIf(!asked)(
  "Learning, where the organization has it and where it doesn't",
  () => {
    for (const screen of SCREENS)
      for (const engine of selectedEngines(process.env.OPENBOT_APP_ENGINES))
        for (const theme of THEMES)
          for (const learning of [true, false])
            test(`${screen.name}, learning ${learning ? "on" : "off"}, in ${engine}, ${theme}`, async () => {
              const { page, asked: askedFor } = await open(
                screen,
                engine,
                theme,
                learning,
              );
              try {
                if (shots) {
                  mkdirSync(shots, { recursive: true });
                  await page.screenshot({
                    path: join(
                      shots,
                      `${screen.name}-learning-${learning ? "on" : "off"}-${engine}-${theme}.png`,
                    ),
                  });
                }
                const seen = await measured(page);
                expect(seen.empty).toEqual([]);
                expect(seen.cut).toEqual([]);
                expect(seen.sideways).toBe(false);
                if (screen.name === "admin") {
                  // Once in the sidebar and once in the overview, or nowhere.
                  expect(seen.learningLinks).toBe(learning ? 2 : 0);
                } else {
                  expect(seen.learningLinks).toBe(learning ? 1 : 0);
                  expect(seen.pressedChoices).toBe(learning ? 3 : 0);
                  if (!learning)
                    expect(
                      askedFor.filter((path) => path.includes("learning")),
                    ).toEqual([]);
                }
              } finally {
                await page.close();
              }
            }, 60_000);
  },
);
