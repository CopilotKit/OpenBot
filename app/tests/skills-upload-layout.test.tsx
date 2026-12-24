import { afterAll, beforeAll, describe, expect } from "bun:test";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Browser, BrowserType, Page } from "playwright-core";
import { compile } from "tailwindcss";
import { personBody } from "./accounts-api";
import { deploymentBody } from "./admin-settings-api";
import { browserBuild } from "./browser-bundle";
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

/**
 * Upload skill, in a real browser in the app's real frame (skills-upload.fixture.tsx): the Skills
 * page before an upload, the notice an upload leaves (a skill added, one unchanged, one refused, and
 * a note about files left out), the notice a refused file leaves, an uploaded skill's page with its
 * files, and beside them a skill written here, the page it should read like. A zip is picked in the
 * page's own file picker and sent to the API, which the test serves; each screen holds its layout
 * in light and dark, wide and at a phone's width.
 *
 *   OPENBOT_APP_BROWSER=1 bun test app/tests/skills-upload-layout.test.tsx
 *
 * Chromium by default. OPENBOT_APP_ENGINES=chromium,webkit adds WebKit. With OPENBOT_APP_SHOTS=<dir>
 * each screen is saved as <screen>-<engine>-<theme>-<width>.png.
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
const UPLOADS = `${ORGANIZATION}/skill-uploads`;

// Tall enough to see a whole screen at once: the frame scrolls inside itself, not the page.
const WIDE = { width: 1440, height: 1500 };
const PHONE = { width: 390, height: 1900 };
const THEMES = ["light", "dark"] as const;
type Theme = (typeof THEMES)[number];
type Window = { width: number; height: number };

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
  instructions:
    "Read every ticket closed this week in the support inbox.\nGroup them by product area.\nPost the summary to #support at 4pm on Friday.",
  ownerUserId: DANA.id,
  usableOnYourBots: true,
};

/** A skill uploaded as Claude's Download gives it: a zip of its folder, scripts and references with it. */
const UPLOADED: TodaySkill = {
  slug: "pdf-forms",
  title: "PDF forms",
  summary: "Fills in a PDF form from a spreadsheet row and checks every field.",
  instructions:
    "Read the form's fields with scripts/read_fields.py.\nMatch each field to a column in the row.\nFill the form with scripts/fill_form.py and check the result.",
  ownerUserId: DANA.id,
  usableOnYourBots: true,
  importedFrom: "skill-upload",
  files: [
    { path: "SKILL.md", bytes: 3_412 },
    { path: "scripts/read_fields.py", bytes: 1_904 },
    { path: "scripts/fill_form.py", bytes: 6_271 },
    { path: "reference/form-field-types.md", bytes: 18_340 },
    { path: "assets/sample-w9.pdf", bytes: 1_210_000 },
  ],
};

/** What the server answers the upload of a zip holding three skills. */
const UPLOAD_ANSWER = {
  skills: [
    {
      name: "pdf-forms",
      slug: "pdf-forms",
      title: "PDF forms",
      outcome: "added",
    },
    {
      name: "weekly-report",
      slug: "weekly-report",
      title: "Weekly report",
      outcome: "unchanged",
    },
    {
      name: "Invoice Chaser",
      slug: null,
      title: "Invoice Chaser",
      outcome: "refused",
      reason:
        "Its name has capital letters and a space. A skill's name uses lower-case letters, numbers and hyphens.",
    },
  ],
  notes: [
    {
      code: "files-left-out",
      message: "2 files were left out: .DS_Store and __MACOSX/.",
      count: 2,
    },
  ],
};

const REFUSED_ANSWER = {
  type: "about:blank",
  title: "Invalid skill upload",
  status: 400,
  code: "VALIDATION_ERROR",
  detail:
    "That file holds no skill. A skill is a folder with a SKILL.md file in it.",
};

const ME = personLearning("me");

/** A Bot as the API lists it. */
const bot = (id: string, name: string, title: string) => ({
  id,
  name,
  title,
  roleDescription: `${title}.`,
  avatarSeed: id.replace(/^bot-/, ""),
  visibility: "private",
  hidden: false,
  pinned: false,
  systemOwned: false,
  packageBotId: null,
  endpoint: null,
  hasAuth: false,
  hasCallbackToken: false,
  isolated: false,
  canManage: true,
  mine: true,
  assignedToMe: false,
  builtIn: false,
  runsOnOpenBotModel: true,
  defaultModel: null,
  keyFromOpenBot: false,
  isolationActive: false,
  isolationOffReason: null,
});
const BOTS = [
  bot("bot-scout", "Scout", "Research lead"),
  bot("bot-ledger", "Ledger", "Finance"),
];

/** What the API answers for one read, or undefined for an address these screens never ask. */
function answer(path: string, uploaded: boolean): unknown {
  if (path === `${ORGANIZATION}/deployment`) return deploymentBody();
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
  if (path === `${ORGANIZATION}/bots`) return { bots: BOTS, nextCursor: null };
  if (path === SKILLS_PATH)
    return {
      skills: (uploaded ? [UPLOADED, WRITTEN] : [WRITTEN]).map(skillBody),
      nextCursor: null,
    };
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
    entrypoints: [join(import.meta.dir, "skills-upload.fixture.tsx")],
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
      await type.launch(engine === "chromium" ? { channel: "chromium" } : {}),
    );
  }
}, 120_000);

afterAll(async () => {
  for (const browser of browsers.values()) await browser.close();
}, BROWSER_TEARDOWN_MS);

/** What an upload was sent as: the type the bytes went as, and the bytes. */
type Sent = { type: string | undefined; body: string };

type Screen = {
  name: string;
  path: string;
  /** What the upload answers, for a screen that uploads. */
  upload?: { status: number; body: unknown; file: string; bytes: string };
  ready: (page: Page) => Promise<unknown>;
};

const SCREENS: Screen[] = [
  {
    name: "skills",
    path: "/skills",
    ready: (page) => page.getByText("Weekly report").first().waitFor(),
  },
  {
    name: "skills-uploaded",
    path: "/skills",
    upload: {
      status: 200,
      body: UPLOAD_ANSWER,
      file: "skills.zip",
      bytes: "PK\u0003\u0004 a zip of three skill folders",
    },
    // The notice, and the list read again with the new skill in it.
    ready: async (page) => {
      await page.getByText("Some skills in skills.zip weren't added").waitFor();
      await page
        .locator("[data-slot=item-title]", { hasText: "PDF forms" })
        .waitFor();
    },
  },
  {
    name: "skills-upload-refused",
    path: "/skills",
    upload: {
      status: 400,
      body: REFUSED_ANSWER,
      file: "notes.md",
      bytes: "# Notes\nNothing here is a skill.",
    },
    ready: (page) => page.getByText("Couldn't upload notes.md").waitFor(),
  },
  {
    name: "skill-uploaded-page",
    path: "/skills/pdf-forms",
    ready: (page) =>
      page.getByText("scripts/fill_form.py", { exact: true }).waitFor(),
  },
  {
    name: "skill-written-page",
    path: "/skills/weekly-report",
    ready: (page) => page.getByText("Instructions").first().waitFor(),
  },
];

const css = new Map<string, string>();

async function open(
  screen: Screen,
  engine: string,
  theme: Theme,
  window: Window,
): Promise<{ page: Page; sent: Sent[] }> {
  const browser = browsers.get(engine);
  if (!browser) throw new Error(`no ${engine}`);
  const page = await browser.newPage({
    viewport: window,
    colorScheme: theme,
    reducedMotion: "reduce",
  });
  page.on("pageerror", (error) => console.error(error));
  const inter = join(packageDir("@fontsource-variable/inter"), "files");
  const sent: Sent[] = [];
  // The uploaded skill is in the list once it is uploaded, and on its own page from the start.
  let uploaded = !screen.upload;
  await page.route(`${ORIGIN}/**`, async (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    if (path === "/screens.js")
      return route.fulfill({ contentType: "text/javascript", body: script });
    const font = join(inter, path.split("/").pop() ?? "");
    if (path.startsWith("/files/") && existsSync(font))
      return route.fulfill({ path: font });
    if (path === UPLOADS && request.method() === "POST" && screen.upload) {
      sent.push({
        type: request.headers()["content-type"],
        body: request.postDataBuffer()?.toString("latin1") ?? "",
      });
      if (screen.upload.status === 200) uploaded = true;
      return route.fulfill({
        status: screen.upload.status,
        contentType:
          screen.upload.status === 200
            ? "application/json"
            : "application/problem+json",
        body: JSON.stringify(screen.upload.body),
      });
    }
    if (path.startsWith("/api/")) {
      // The Bots hidden from the roster, and the pinned ones: none.
      const asked = new URL(request.url()).searchParams;
      const hidden =
        asked.get("hidden") === "true" || asked.get("group") === "pinned";
      const body =
        hidden && path === `${ORGANIZATION}/bots`
          ? { bots: [], nextCursor: null }
          : answer(path, uploaded);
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
  if (screen.upload) {
    await page.getByRole("button", { name: "Add skill", exact: true }).click();
    const [chooser] = await Promise.all([
      page.waitForEvent("filechooser"),
      page.getByRole("menuitem", { name: "Upload skill" }).click(),
    ]);
    await chooser.setFiles({
      name: screen.upload.file,
      mimeType: "",
      buffer: Buffer.from(screen.upload.bytes, "latin1"),
    });
  }
  await screen.ready(page);
  const key = `${screen.name}-${window.width}`;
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
  return { page, sent };
}

/** What a person would see wrong: sideways scroll, a control cut off, or words under a button. */
async function measured(page: Page) {
  return page.evaluate(() => {
    const inside = (rect: DOMRect) =>
      rect.left >= -0.5 && rect.right <= innerWidth + 0.5;
    const shown = (element: Element) => {
      const rect = element.getBoundingClientRect();
      return (
        rect.width > 1 &&
        rect.height > 1 &&
        rect.bottom > 0 &&
        rect.top < innerHeight
      );
    };
    const cut = [...document.querySelectorAll("button, a, input")]
      .filter(shown)
      .filter((control) => !control.matches("[data-sidebar=rail]"))
      .filter((control) => !control.matches("input[aria-hidden=true]"))
      // The side panel, closed: no wide at all, so nothing in it is drawn.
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
    const overlapping: string[] = [];
    for (const row of document.querySelectorAll("[data-slot=item]")) {
      if (!shown(row)) continue;
      const title = row.querySelector("[data-slot=item-title]");
      const actions = row.querySelector("[data-slot=item-actions]");
      if (!title || !actions) continue;
      const words = title.getBoundingClientRect();
      const buttons = actions.getBoundingClientRect();
      if (buttons.width === 0) continue;
      const apart =
        words.right <= buttons.left + 0.5 ||
        buttons.right <= words.left + 0.5 ||
        words.bottom <= buttons.top + 0.5 ||
        buttons.bottom <= words.top + 0.5;
      if (!apart) overlapping.push(title.textContent?.trim() ?? "");
    }
    // The notice's lines stay inside it.
    const spilling: string[] = [];
    for (const notice of document.querySelectorAll(
      "[data-slot=skill-upload]",
    )) {
      const box = notice.getBoundingClientRect();
      for (const child of notice.querySelectorAll("*")) {
        const rect = child.getBoundingClientRect();
        if (rect.width === 0) continue;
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
      overlapping,
      spilling: [...new Set(spilling)],
    };
  });
}

describe.skipIf(!asked)(
  "uploading a skill, and an uploaded skill's page",
  () => {
    for (const screen of SCREENS)
      for (const engine of engines)
        for (const theme of THEMES)
          for (const size of [WIDE, PHONE])
            test(`${screen.name} in ${engine}, ${theme}, ${size.width}px`, async () => {
              const { page, sent } = await open(screen, engine, theme, size);
              try {
                if (shots) {
                  mkdirSync(shots, { recursive: true });
                  await page.screenshot({
                    path: join(
                      shots,
                      `${screen.name}-${engine}-${theme}-${size.width}.png`,
                    ),
                  });
                }
                expect(await measured(page)).toEqual({
                  sideways: false,
                  cut: [],
                  overlapping: [],
                  spilling: [],
                });
                if (screen.upload) {
                  /*
                   * The file's bytes as they were, once, typed by its name and not by the browser.
                   * WebKit doesn't hand an intercepted request's Blob body to Playwright, so there the
                   * bytes go unread; Chromium reads them.
                   */
                  expect(sent.map((one) => one.type)).toEqual([
                    screen.upload.file.endsWith(".md")
                      ? "text/markdown"
                      : "application/zip",
                  ]);
                  if (engine === "chromium")
                    expect(sent[0]?.body).toBe(screen.upload.bytes);
                }
              } finally {
                await page.close();
              }
            }, 60_000);
  },
);
