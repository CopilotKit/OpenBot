import { afterAll } from "bun:test";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Browser, Page } from "playwright-core";
import { compile } from "tailwindcss";
import { browserBuild } from "./browser-bundle";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";
import { still } from "./page-still";
import { addStyle } from "./page-style";

/**
 * What the plan notices' browser test files share (plan-notices-layout.test.tsx and
 * plan-notices-trial-layout.test.tsx): the plan's scenes and states, and a page of the app drawn
 * by a real Chromium with the app's stylesheet. Two files so the browser jobs run them side by
 * side: in one file, one test at a time, they took 2.7 minutes and the file ran on alone for over a
 * minute after the rest of its shard (main run 48912540515). Each file awaits `withPlanBrowser` for
 * its own browser.
 */
export const shots = process.env.OPENBOT_APP_SHOTS;

const APP = join(import.meta.dir, "..");
const ORIGIN = "http://openbot.test";
/** The content column at OpenBot Desktop's default window, and at its narrowest. */
export const DEFAULT_WIDTH = 650;
export const NARROWEST_WIDTH = 370;
/** A wide browser window, and a phone. */
export const WINDOWS = [1440, 390] as const;
export const THEMES = ["light", "dark"] as const;
export const ADD_CARD =
  "/api/auth/hosted/checkout?organizationId=Jq3xT9mLw2Vb8RnC5sYd0fKe";

/** Every reason the server gives for no payment page opening. */
const NO_PAGE = [
  "contact-sales",
  "unavailable",
  "refused",
  "admins-only",
] as const;

export type State = {
  name: string;
  plan: string;
  admin: boolean;
  employee?: boolean;
  pays?: boolean;
  /** The people the plan names: the admins to ask, or the members who wait (the fixture's `people`). */
  people?: boolean;
  /** A card that can be saved before one is needed (the fixture's `billing`). */
  billing?: "none" | "saved" | "address" | "ending" | "declined";
  /** Why no payment page opened, as the server marks the address the person comes back to. */
  cameBack?: (typeof NO_PAGE)[number];
};
/** The plan naming people: a member told who to ask, and an admin told who waits. */
export const PEOPLE_STATES: State[] = [
  { name: "none-member-named", plan: "none", admin: false, people: true },
  {
    name: "past-due-member-named",
    plan: "past_due",
    admin: false,
    people: true,
  },
  { name: "free-admin-waiting", plan: "free", admin: true, people: true },
  { name: "none-admin-waiting", plan: "none", admin: true, people: true },
];
/** An organization that can save a card early: none yet, one saved, and one with no address. */
export const BILLING_STATES: State[] = [
  { name: "free-no-card", plan: "free", admin: true, billing: "none" },
  { name: "free-card-saved", plan: "free", admin: true, billing: "saved" },
  {
    name: "active-address-needed",
    plan: "active",
    admin: true,
    billing: "address",
  },
];
/** On the plan with a card saved, and the same plan canceled and still running. */
export const RUNNING: State = {
  name: "active-card-saved",
  plan: "active",
  admin: true,
  billing: "saved",
};
export const ENDING: State = {
  name: "active-ending",
  plan: "active",
  admin: true,
  billing: "ending",
};
/** Sent back from the payment page, with the bar over the page and on the settings without it. */
export const SENT_BACK: [Scene, State][] = NO_PAGE.flatMap((cameBack) => [
  [
    "shell",
    {
      name: `none-${cameBack}`,
      plan: "none",
      admin: true,
      billing: "none",
      cameBack,
    },
  ],
  [
    "settings",
    {
      name: `free-${cameBack}`,
      plan: "free",
      admin: true,
      billing: "none",
      cameBack,
    },
  ],
]);
/** The free runs used up where a card can be saved early: sales tax is added to that price. */
export const TAXED: State = {
  name: "none-admin-taxed",
  plan: "none",
  admin: true,
  billing: "none",
};
/** The bank refused the card that was saved, as the plan was to start on it. */
export const CARD_DECLINED: State = {
  name: "none-admin-card-declined",
  plan: "none",
  admin: true,
  billing: "declined",
};
export const STATES: State[] = [
  { name: "free", plan: "free", admin: true },
  { name: "none-admin", plan: "none", admin: true },
  { name: "none-member", plan: "none", admin: false },
  { name: "past-due-admin", plan: "past_due", admin: true },
  { name: "active", plan: "active", admin: true },
  { name: "not-required", plan: "not_required", admin: true },
  CARD_DECLINED,
];
/** A CopilotKit employee past the free allowance: still free, never a card, never blocked. */
export const EMPLOYEE: State = {
  name: "employee",
  plan: "free",
  admin: true,
  employee: true,
};
export const EMPLOYEE_LINE =
  "Free because you're a CopilotKit employee. Thanks, Uncle Atai!";
export const SENTRY_ALT =
  "Sentry, a white golden retriever, sitting on a rock above a mountain meadow";
export const SCENES = ["shell", "settings", "chat"] as const;
export type Scene =
  | (typeof SCENES)[number]
  | "dialog"
  | "signin"
  | "cancel"
  | "invoices";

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

export type PlanBrowser = {
  /** A scene in a state, styled with the classes it wears, once `ready` is on the page. */
  open(
    scene: Scene,
    state: State,
    options?: {
      width?: number;
      theme?: (typeof THEMES)[number];
      ready?: string;
    },
  ): Promise<Page>;
  /** The app's stylesheet for every class on the page now, and the page's transitions waited out. */
  restyle(page: Page, key: string): Promise<void>;
};

/**
 * A Chromium of the calling file's own, with `fixture` (a file beside this one) bundled to draw
 * the scenes: launched when `asked`, at the file's top level (awaited there), and closed after its
 * tests. Not in `beforeAll`: a test's timeout stops every process a hook started
 * (scripts/test-timeouts.ts says why).
 */
export async function withPlanBrowser(
  asked: boolean,
  fixture: string,
): Promise<PlanBrowser> {
  let browser: Browser | undefined;
  let script = "";
  const assets = new Map<string, Buffer>();
  const styled = new Map<string, string>();

  if (asked) {
    const built = await browserBuild({
      entrypoints: [join(import.meta.dir, fixture)],
      target: "browser",
      define: { "process.env.NODE_ENV": JSON.stringify("production") },
    });
    if (!built.success) throw new AggregateError(built.logs, "bundle failed");
    const entry = built.outputs.find((output) => output.kind === "entry-point");
    if (!entry) throw new Error("bundle has no entry point");
    // The pictures it imports, served beside it under the names the bundle gave them.
    for (const output of built.outputs)
      if (output.kind === "asset")
        assets.set(
          output.path.split("/").pop() ?? "",
          Buffer.from(await output.arrayBuffer()),
        );
    script = await entry.text();
    const { chromium, webkit } = await import("playwright-core");
    // OPENBOT_PLAN_ENGINE=webkit draws the same scenes in Safari's engine, for a look side by side.
    browser =
      process.env.OPENBOT_PLAN_ENGINE === "webkit"
        ? await webkit.launch()
        : await chromium.launch({ channel: "chromium" });
  }

  afterAll(async () => {
    await browser?.close();
  }, BROWSER_TEARDOWN_MS);

  async function restyle(page: Page, key: string) {
    let css = styled.get(key);
    if (!css) {
      const classes = await page.evaluate(() =>
        [...document.querySelectorAll("[class]")].flatMap((element) => [
          ...element.classList,
        ]),
      );
      css = await stylesheet([...new Set(classes)]);
      styled.set(key, css);
    }
    await addStyle(page, css);
    await page.evaluate(() => document.fonts.ready);
    // Styled after it was drawn, so a button's colour transition runs from the browser's own link
    // blue: wait it out, or the picture catches it half way.
    await still(page);
  }

  async function open(
    scene: Scene,
    state: State,
    {
      width = DEFAULT_WIDTH,
      theme = "light",
      ready,
    }: {
      width?: number;
      theme?: (typeof THEMES)[number];
      ready?: string;
    } = {},
  ): Promise<Page> {
    if (!browser) throw new Error("the plan's browser was not launched");
    const page = await browser.newPage({
      viewport: { width, height: width < 600 ? 844 : 900 },
      deviceScaleFactor: 2,
      colorScheme: theme,
      reducedMotion: "reduce",
    });
    page.on("pageerror", (error) => console.error(error));
    const inter = join(packageDir("@fontsource-variable/inter"), "files");
    await page.route(`${ORIGIN}/**`, (route) => {
      const path = new URL(route.request().url()).pathname;
      if (path === "/")
        return route.fulfill({
          contentType: "text/html",
          body: `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1.0"></head><body><div id="root"></div><script type="module" src="/plan.js"></script></body></html>`,
        });
      if (path === "/plan.js")
        return route.fulfill({ contentType: "text/javascript", body: script });
      const asset = assets.get(path.split("/").pop() ?? "");
      if (asset)
        return route.fulfill({
          contentType: path.endsWith(".webp") ? "image/webp" : "image/png",
          body: asset,
        });
      const font = join(inter, path.split("/").pop() ?? "");
      if (path.startsWith("/files/") && existsSync(font))
        return route.fulfill({ path: font });
      return route.fulfill({ status: 404 });
    });
    await page.goto(
      `${ORIGIN}/?scene=${scene}&plan=${state.plan}&admin=${state.admin ? 1 : 0}&employee=${state.employee ? 1 : 0}&pays=${state.pays ? 1 : 0}&people=${state.people ? 1 : 0}&billing=${state.billing ?? ""}&planCheckout=${state.cameBack ?? ""}&width=${width}&theme=${theme}`,
    );
    await page.waitForFunction(
      () => (document.getElementById("root")?.textContent?.length ?? 0) > 0,
    );
    if (ready) await page.locator(ready).first().waitFor();
    await restyle(page, `${scene}:${state.name}:${ready ?? ""}`);
    return page;
  }

  return { open, restyle };
}

export async function shot(page: Page, name: string) {
  if (!shots) return;
  mkdirSync(shots, { recursive: true });
  await page.screenshot({ path: join(shots, `plan-${name}.png`) });
}

/** Waits for Sentry's photo to have loaded and been drawn. */
export async function sentryDrawn(page: Page) {
  await page.waitForFunction((alt) => {
    const img = document.querySelector(
      `img[alt="${alt}"]`,
    ) as HTMLImageElement | null;
    return img?.complete === true && img.naturalWidth > 0;
  }, SENTRY_ALT);
}

/** Whether anything on the page runs off its right edge. */
export function sideways(page: Page): Promise<boolean> {
  return page.evaluate(
    () =>
      document.documentElement.scrollWidth > innerWidth ||
      [...document.querySelectorAll("[role=dialog], [role=progressbar]")].some(
        (element) => element.getBoundingClientRect().right > innerWidth,
      ),
  );
}
