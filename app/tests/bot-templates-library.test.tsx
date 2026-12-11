import { afterAll, beforeAll, describe, expect } from "bun:test";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { BOT_TEMPLATES, botTemplate } from "@openbot/shared/bot-templates";
import type { Browser, Page } from "playwright-core";
import { compile } from "tailwindcss";
import { matchingTemplates } from "@/lib/bot-templates/library";
import { selectedEngines } from "./browser-engines";
import { still } from "./page-still";
import { test } from "./renderer-crash";

/**
 * The template library, in a real browser, on the whole app (bot-templates-library.fixture.tsx: the
 * real route tree against a stand-in server):
 *
 * - Bots has a Templates tab: a card per template, a search that narrows them by every word, and a
 *   filter per category that narrows them to it.
 * - Each card opens its template's details: what it does, what it needs, what to ask it and the
 *   skills it brings.
 * - Use template opens New Bot filled in from the template, and Create makes a Bot with its name,
 *   its instructions and its skills, through the ordinary writes. Two templates, one after another.
 * - New Bot opened from New Bot is blank, with Browse templates, which goes to the library.
 * - The sidebar's Bots panel has Browse templates above its Bots, which goes to the library.
 * - A template's skill whose slug the organization already uses goes on under the next free slug,
 *   said on New Bot before and after Create; the other skill is never written.
 *
 * Then each screen, light and dark, on a desktop and a phone, drawn whole with nothing scrolling
 * sideways: the Bots page, the Templates tab, a template's details, New Bot filled in and blank, the
 * Bots panel beside the Conversations panel, New Bot and its created view where a skill's slug is
 * taken, and the Apps page the Templates tab is drawn after, to compare.
 *
 *   OPENBOT_APP_BROWSER=1 bun test app/tests/bot-templates-library.test.tsx
 *
 * Chromium by default; OPENBOT_APP_ENGINES=webkit for WebKit. One browser at a time, closed when
 * its tests are done. With OPENBOT_APP_SHOTS=<dir> each screen is saved there as
 * <screen>-<engine>-<theme>-<width>.png.
 */
const asked = process.env.OPENBOT_APP_BROWSER === "1";
const shots = process.env.OPENBOT_APP_SHOTS;
const engines = [...selectedEngines(process.env.OPENBOT_APP_ENGINES)];

const APP = join(import.meta.dir, "..");
const ORIGIN = "http://openbot.test";
const THEMES = ["light", "dark"] as const;
const WIDTHS = [1440, 390] as const;

const BI = botTemplate("business-intelligence");
const PLAN = botTemplate("plan-my-day");
const DEEP_RESEARCH = botTemplate("deep-research");

/**
 * An organization that already has the example package's /whats-changed (examples/fintech): the
 * organization's, granted to no team, with instructions of its own. Deep Research brings a
 * /whats-changed too, and a few Bots for the Bots panel to list.
 */
const TAKEN: Seed = {
  skills: [
    {
      slug: "whats-changed",
      title: "What changed recently",
      summary:
        "List recently changed documents and say who changed them and when.",
      instructions:
        "List what has changed recently in the sources you can reach, newest first.",
      tools: ["google-drive/list_recent_files"],
      ownerId: null,
      botIds: [],
      usableOnYourBots: false,
    },
  ],
  bots: ["Finance Ops", "Invoice Review", "Research"],
};

async function bundle(): Promise<string> {
  const built = await Bun.build({
    entrypoints: [join(import.meta.dir, "bot-templates-library.fixture.tsx")],
    target: "browser",
    // An optional map renderer a library loads only when asked to draw a map; not installed.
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

beforeAll(async () => {
  if (!asked) return;
  script = await bundle();
});

/** Style the page for every class it has drawn so far, sheets included, and let it settle. */
async function style(page: Page) {
  const classes = await page.evaluate(() =>
    [...document.querySelectorAll("[class]")].flatMap((element) => [
      ...element.classList,
    ]),
  );
  await page.addStyleTag({ content: await stylesheet([...new Set(classes)]) });
  await page.evaluate(() => document.fonts.ready);
  await still(page);
}

/** What the organization already has when the page opens (the fixture's `window.seed`). */
type Seed = {
  skills?: Record<string, unknown>[];
  bots?: string[];
  /** Giving a new Bot an app never answers, so New Bot's created view stays to be looked at. */
  holdGives?: boolean;
};

async function open(
  browser: Browser,
  path: string,
  theme: (typeof THEMES)[number],
  width: (typeof WIDTHS)[number],
  seed: Seed = {},
): Promise<Page> {
  const page = await browser.newPage({
    viewport: { width, height: width < 768 ? 844 : 900 },
    colorScheme: theme,
    reducedMotion: "reduce",
  });
  page.on("pageerror", (error) => console.error(error));
  await page.addInitScript((given) => {
    (window as unknown as { seed: unknown }).seed = given;
  }, seed);
  await page.route(`${ORIGIN}/**`, (route) => {
    const url = new URL(route.request().url());
    if (url.pathname === "/app.js")
      return route.fulfill({ contentType: "text/javascript", body: script });
    if (url.pathname.includes("."))
      return route.fulfill({ status: 404, body: "" });
    return route.fulfill({
      contentType: "text/html",
      body: `<!doctype html><html lang="en" class="${theme}" style="color-scheme: ${theme}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1.0"></head><body><div id="root"></div><script type="module" src="/app.js"></script></body></html>`,
    });
  });
  await page.goto(`${ORIGIN}${path}`, { waitUntil: "domcontentloaded" });
  return page;
}

async function shoot(page: Page, file: string) {
  if (!shots) return;
  mkdirSync(shots, { recursive: true });
  await page.screenshot({ path: join(shots, file) });
}

/** Whether the page scrolls sideways, and whether each of these is whole inside the window. */
function placed(page: Page, selectors: string[] = []) {
  return page.evaluate((wanted) => {
    const inside = (element: Element | null) => {
      const box = element?.getBoundingClientRect();
      return (
        !!box &&
        box.width > 0 &&
        box.left >= 0 &&
        box.right <= innerWidth &&
        box.top >= 0 &&
        box.bottom <= innerHeight
      );
    };
    // The page, or a column that scrolls (the page's, a sheet's), scrolling sideways.
    const scrollsSideways = [...document.querySelectorAll("*")].some(
      (element) =>
        ["auto", "scroll"].includes(getComputedStyle(element).overflowX) &&
        element.scrollWidth > element.clientWidth + 1,
    );
    return {
      sideways:
        scrollsSideways ||
        document.documentElement.scrollWidth > innerWidth ||
        document.body.scrollWidth > innerWidth,
      inside: wanted.map((selector) =>
        inside(document.querySelector(selector)),
      ),
    };
  }, selectors);
}

type Write = { method: string; path: string; body: Record<string, unknown> };
const writesOf = (page: Page) =>
  page.evaluate(() => (window as unknown as { writes: Write[] }).writes);

/** The skills these writes granted to this Bot, by slug. */
function granted(made: Write[], agentId: string): string[] {
  const prefix = `/api/v2/organizations/default/bots/${agentId}/grants/`;
  return made
    .filter((write) => write.method === "PUT" && write.path.startsWith(prefix))
    .map((write) =>
      decodeURIComponent(write.path.slice(prefix.length)).replace(
        /^skill:/,
        "",
      ),
    );
}

/** The ids of the cards the Templates tab shows, in order. */
const cards = (page: Page) =>
  page
    .locator('[data-testid^="template-"]')
    .evaluateAll((all) =>
      all.map((card) =>
        (card.getAttribute("data-testid") ?? "").replace(/^template-/, ""),
      ),
    );
const ids = (list: readonly { id: string }[]) => list.map((each) => each.id);

/** Until the cards shown are these. */
async function showing(page: Page, expected: string[]) {
  await page.waitForFunction(
    (want) =>
      JSON.stringify(
        [...document.querySelectorAll('[data-testid^="template-"]')].map(
          (card) =>
            (card.getAttribute("data-testid") ?? "").replace(/^template-/, ""),
        ),
      ) === JSON.stringify(want),
    expected,
  );
  expect(await cards(page)).toEqual(expected);
}

/** Use template on the details now open, then Create: the Bot made, and the writes that made it. */
async function createFromTemplate(page: Page, id: string) {
  const template = botTemplate(id);
  if (!template) throw new Error(`no template ${id}`);
  await page.getByRole("button", { name: "Use template" }).click();
  const name = page.getByRole("textbox", { name: "Name" });
  await name.waitFor();
  await style(page);
  // New Bot, filled in from the template, and saying which.
  expect(await name.inputValue()).toBe(template.name);
  expect(
    await page.getByRole("textbox", { name: /^Instructions/ }).inputValue(),
  ).toBe(template.instructions);
  await page
    .getByTestId("new-bot-template")
    .getByText(`From the ${template.name} template`)
    .waitFor();
  const before = (await writesOf(page)).length;
  await page.getByRole("button", { name: "Create Bot" }).click();
  await page.waitForURL(/\/bots\/agent_\d+$/, { timeout: 15_000 });
  const agentId = new URL(page.url()).pathname.split("/").pop() ?? "";
  // Every skill saved and granted before the app hands over to the Bot.
  const made = (await writesOf(page)).slice(before);
  return { agentId, made, template };
}

for (const engine of engines)
  describe.skipIf(!asked)(`the template library, in ${engine}`, () => {
    let browser: Browser;

    beforeAll(async () => {
      const playwright = await import("playwright-core");
      browser =
        engine === "chromium"
          ? // The CI job installs full Chromium without the headless shell.
            await playwright.chromium.launch({ channel: "chromium" })
          : await playwright.webkit.launch();
    });

    afterAll(async () => {
      await browser?.close();
    }, 30_000);

    test("the Templates tab searches and filters its cards, every card opens its details, and Use template makes a Bot with the template's name, instructions and skills, twice; New Bot opens blank with Browse templates", async () => {
      if (!BI || !PLAN) throw new Error("no templates");
      const page = await open(browser, "/bots", "light", 1440);
      try {
        // Bots has two tabs; Templates is the library.
        const tab = page.getByRole("tab", { name: "Templates" });
        await tab.waitFor();
        await page.getByRole("tab", { name: "Your Bots" }).waitFor();
        await tab.click();
        await page.waitForURL(`${ORIGIN}/bots/templates`);
        await showing(page, ids(BOT_TEMPLATES));
        await style(page);

        // The search narrows the cards by every word, and says so when nothing matches.
        const search = page.getByRole("searchbox", {
          name: "Search templates",
        });
        for (const words of ["focus", "meeting", "sales quarter"]) {
          await search.fill(words);
          const expected = ids(matchingTemplates(BOT_TEMPLATES, words, null));
          expect(expected.length).toBeGreaterThan(0);
          expect(expected.length).toBeLessThan(BOT_TEMPLATES.length);
          await showing(page, expected);
        }
        await search.fill("zebra crossing");
        await page.getByText("No matches").waitFor();
        await page
          .getByText("No template matches “zebra crossing”.", { exact: false })
          .waitFor();
        expect(await cards(page)).toEqual([]);
        await search.fill("");
        await showing(page, ids(BOT_TEMPLATES));

        // A category narrows them to its own, and pressed again shows them all.
        const research = page.getByRole("button", { name: "Research" });
        await research.click();
        // Wait for the press to land: read straight after the click, it can still be false (the
        // merge queue saw it twice).
        await page
          .locator('button[aria-pressed="true"]', { hasText: "Research" })
          .waitFor();
        await showing(
          page,
          ids(matchingTemplates(BOT_TEMPLATES, "", "Research")),
        );
        await page.waitForURL(/[?&]category=Research(&|$)/);
        await research.click();
        await page
          .locator('button[aria-pressed="false"]', { hasText: "Research" })
          .waitFor();
        await showing(page, ids(BOT_TEMPLATES));

        // Every card opens its details, and Back returns to the library.
        for (const template of BOT_TEMPLATES) {
          await page.getByTestId(`template-${template.id}`).click();
          await page.waitForURL(`${ORIGIN}/bots/templates/${template.id}`);
          const heading = page.getByRole("heading", {
            level: 1,
            name: template.name,
          });
          await heading.waitFor();
          for (const text of [
            template.summary,
            template.description,
            template.needs,
            template.category,
            ...template.examples,
            ...template.skills.flatMap((skill) => [
              skill.title,
              `/${skill.slug}`,
            ]),
          ])
            await page.getByText(text, { exact: true }).first().waitFor();
          await page.getByRole("button", { name: "Templates" }).click();
          await showing(page, ids(BOT_TEMPLATES));
        }

        // Business Intelligence: Use template, then Create.
        await page.getByTestId("template-business-intelligence").click();
        const first = await createFromTemplate(page, BI.id);
        expect(first.made).toContainEqual({
          method: "POST",
          path: "/api/v2/organizations/default/bots",
          body: expect.objectContaining({
            name: BI.name,
            roleDescription: BI.instructions,
          }),
        });
        for (const skill of BI.skills) {
          expect(first.made).toContainEqual({
            method: "PUT",
            path: `/api/v2/organizations/default/skills/${skill.slug}`,
            body: expect.objectContaining({
              title: skill.title,
              instructions: skill.instructions,
            }),
          });
        }
        expect(granted(first.made, first.agentId)).toEqual(
          BI.skills.map((skill) => skill.slug),
        );

        // Back to the library, and a second template: Plan My Day, with its two skills.
        await page.goBack();
        await page.getByRole("button", { name: "Templates" }).click();
        await showing(page, ids(BOT_TEMPLATES));
        await page.getByTestId("template-plan-my-day").click();
        const second = await createFromTemplate(page, PLAN.id);
        expect(second.agentId).not.toBe(first.agentId);
        expect(second.made).toContainEqual({
          method: "POST",
          path: "/api/v2/organizations/default/bots",
          body: expect.objectContaining({
            name: PLAN.name,
            roleDescription: PLAN.instructions,
          }),
        });
        expect(granted(second.made, second.agentId).sort()).toEqual(
          PLAN.skills.map((skill) => skill.slug).sort(),
        );

        // New Bot from the sidebar's + is blank, and Browse templates goes to the library.
        await page.goto(`${ORIGIN}/bots`, { waitUntil: "domcontentloaded" });
        await page.locator('[aria-label="New Bot"]').click();
        const name = page.getByRole("textbox", { name: "Name" });
        await name.waitFor();
        await style(page);
        expect(await name.inputValue()).toBe("");
        expect(
          await page
            .getByRole("textbox", { name: /^Instructions/ })
            .inputValue(),
        ).toBe("");
        expect(await page.getByTestId("new-bot-template").count()).toBe(0);
        expect(await page.getByText("Start from a template").count()).toBe(0);
        await page.getByRole("button", { name: "Browse templates" }).click();
        await page.waitForURL(`${ORIGIN}/bots/templates`);
        await showing(page, ids(BOT_TEMPLATES));
        await page.waitForFunction(
          () => document.querySelector("[data-slot=sheet-content]") === null,
        );
      } finally {
        await page.close();
      }
    }, 180_000);

    /*
     * A template's card is the row's card (`Item`'s `card`), as Browse apps draws an app: the
     * template's mark on the 44px tile, its name 16px semibold over its line at 12px, the cards 8px
     * apart. It is still one link to the template's details, the keyboard reaches it with the solid
     * focus ring, and Enter opens it, where the category stands beside the name.
     */
    test("each template is a card of its own, 8px from the next, one link to its details that the keyboard reaches with the solid ring and opens", async () => {
      const [first, second] = BOT_TEMPLATES;
      if (!first || !second) throw new Error("no templates");
      const page = await open(browser, "/bots/templates", "light", 1440);
      try {
        await showing(page, ids(BOT_TEMPLATES));
        await style(page);
        const card = page.getByTestId(`template-${first.id}`);
        const look = await card.evaluate((element) => {
          const style = (selector: string) =>
            getComputedStyle(element.querySelector(selector) as Element);
          return {
            variant: element.getAttribute("data-variant"),
            link: [element.tagName, element.getAttribute("href")],
            tile: Math.round(
              element
                .querySelector("[data-slot=item-media]")
                ?.getBoundingClientRect().width ?? 0,
            ),
            name: [
              style("[data-slot=item-title]").fontSize,
              style("[data-slot=item-title]").fontWeight,
            ],
            line: style("[data-slot=item-description]").fontSize,
            // The card stood up: the tile and the category on its top line, the name under them.
            top: element.querySelector("[data-slot=item-header]")?.textContent,
            under:
              (element
                .querySelector("[data-slot=item-title]")
                ?.getBoundingClientRect().top ?? 0) >
              (element
                .querySelector("[data-slot=item-media]")
                ?.getBoundingClientRect().bottom ?? 0),
          };
        });
        expect(look).toEqual({
          variant: "card",
          link: ["A", `/bots/templates/${first.id}`],
          tile: 44,
          name: ["16px", "600"],
          line: "12px",
          top: first.category,
          under: true,
        });
        const gap = await page.evaluate(
          ([one, two]) => {
            const box = (id: string) =>
              document
                .querySelector(`[data-testid="template-${id}"]`)
                ?.getBoundingClientRect();
            const left = box(one);
            const right = box(two);
            return left && right ? Math.round(right.left - left.right) : null;
          },
          [first.id, second.id],
        );
        expect(gap).toBe(8);
        // The categories are the kit's chips: pressable badges, 32px pills.
        const chips = await page
          .getByRole("group", { name: "Categories" })
          .getByRole("button")
          .evaluateAll((all) =>
            all.map((chip) => [
              chip.getAttribute("data-slot"),
              Math.round(chip.getBoundingClientRect().height),
            ]),
          );
        expect(chips.length).toBeGreaterThan(0);
        expect(new Set(chips.map((chip) => chip.join(" ")))).toEqual(
          new Set(["badge 32"]),
        );

        // Reached with the keyboard: the solid `ring`, then Enter opens the details.
        await page.keyboard.press("Tab");
        await card.focus();
        await page.waitForTimeout(200);
        const ring = await card.evaluate((element) => {
          const probe = document.createElement("i");
          probe.style.color = "var(--ring)";
          document.body.append(probe);
          const token = getComputedStyle(probe).color;
          probe.remove();
          return {
            visible: element.matches(":focus-visible"),
            solid: getComputedStyle(element).boxShadow.includes(token),
          };
        });
        expect(ring).toEqual({ visible: true, solid: true });
        await page.keyboard.press("Enter");
        await page.waitForURL(`${ORIGIN}/bots/templates/${first.id}`);
        const heading = page.getByRole("heading", {
          level: 1,
          name: first.name,
        });
        await heading.waitFor();
        // The template's category stands beside its name, outside the heading: the page is named
        // by the template's name alone.
        expect(await heading.textContent()).toBe(first.name);
        expect(
          await page
            .locator("[data-slot=page-header]")
            .getByText(first.category, { exact: true })
            .count(),
        ).toBe(1);
      } finally {
        await page.close();
      }
    }, 60_000);

    /*
     * A template's page is a page to read, as the design draws it: a hairline between its parts and
     * above each skill it brings, 16px either side. On a phone its head stands up: the mark, the
     * category over the name, the summary, then Use template under them, all on the left edge.
     */
    test("a template's page parts what it says with hairlines, and on a phone stands its head up with Use template under it", async () => {
      if (!BI) throw new Error("no template");
      const wide = await open(
        browser,
        `/bots/templates/${BI.id}`,
        "light",
        1440,
      );
      try {
        await wide.getByRole("heading", { level: 1, name: BI.name }).waitFor();
        await style(wide);
        const parts = await wide.evaluate(() => {
          const sections = [
            ...document.querySelectorAll(
              "section:has([data-slot=page-section-title])",
            ),
          ];
          const around = (line: Element | null | undefined) => {
            const above = line?.previousElementSibling;
            const below = line?.nextElementSibling;
            if (line?.getAttribute("data-slot") !== "separator") return null;
            const box = line.getBoundingClientRect();
            return [
              above
                ? Math.round(box.top - above.getBoundingClientRect().bottom)
                : null,
              below
                ? Math.round(below.getBoundingClientRect().top - box.bottom)
                : null,
            ];
          };
          const skills = [...(sections.at(-1)?.querySelectorAll("li") ?? [])];
          return {
            sections: sections.length,
            between: sections
              .slice(1)
              .map((section) => around(section.previousElementSibling)),
            // Above a skill: the line's top 16px under the section's sentence, or under the skill
            // before it, which the line's own margin gives.
            aboveSkills: skills.map((skill) => {
              const line = skill.firstElementChild;
              if (line?.getAttribute("data-slot") !== "separator") return null;
              const name = line.nextElementSibling;
              return name
                ? Math.round(
                    name.getBoundingClientRect().top -
                      line.getBoundingClientRect().bottom,
                  )
                : null;
            }),
            skillName: skills.map((skill) => {
              const name = getComputedStyle(
                skill.querySelector("p") as Element,
              );
              return [name.fontSize, name.fontWeight];
            }),
          };
        });
        expect(parts).toEqual({
          sections: 4,
          between: [
            [16, 16],
            [16, 16],
            [16, 16],
          ],
          aboveSkills: BI.skills.map(() => 16),
          skillName: BI.skills.map(() => ["16px", "600"]),
        });
      } finally {
        await wide.close();
      }

      const phone = await open(
        browser,
        `/bots/templates/${BI.id}`,
        "light",
        390,
      );
      try {
        await phone.getByRole("heading", { level: 1, name: BI.name }).waitFor();
        await style(phone);
        const head = await phone
          .locator("[data-slot=page-header]")
          .evaluate((header, category) => {
            const at = (element: Element | null | undefined) =>
              element?.getBoundingClientRect() ?? new DOMRect();
            const tile = at(header.querySelector("[data-slot=item-media]"));
            const kind = at(
              [...header.querySelectorAll("span")].find(
                (span) => span.textContent === category,
              ),
            );
            const name = at(header.querySelector("[data-slot=page-title]"));
            const summary = at(header.querySelector("p"));
            const use = at(header.querySelector("a"));
            return {
              tileToCategory: Math.round(kind.top - tile.bottom),
              categoryOverName: kind.bottom <= name.top + 1,
              summaryUnderName: summary.top >= name.bottom - 1,
              useUnderSummary: Math.round(use.top - summary.bottom),
              lefts: [kind, name, summary, use].map((box) =>
                Math.round(box.left - tile.left),
              ),
            };
          }, BI.category);
        expect(head).toEqual({
          tileToCategory: 16,
          categoryOverName: true,
          summaryUnderName: true,
          useUnderSummary: 16,
          lefts: [0, 0, 0, 0],
        });
      } finally {
        await phone.close();
      }
    }, 60_000);

    /*
     * From the sidebar to the library is Bots, then Browse templates. And a template's skill whose
     * slug the organization already uses reaches the Bot under the next free slug, said before and
     * after Create: on staging, Deep Research came with /check-sources alone where the example
     * package's /whats-changed was there, while New Bot said both.
     */
    test("Browse templates in the Bots panel opens the library, and Deep Research where /whats-changed is taken makes a Bot with /whats-changed-2 and /check-sources", async () => {
      if (!DEEP_RESEARCH) throw new Error("no template");
      const page = await open(browser, "/bots", "light", 1440, TAKEN);
      try {
        // The panel's own row, above its Bots.
        const browse = page
          .locator("[data-slot=bots-templates]")
          .filter({ hasText: "Browse templates" });
        await page.locator("[data-slot=bot-row]").first().waitFor();
        await browse.waitFor();
        await browse.click();
        await page.waitForURL(`${ORIGIN}/bots/templates`);
        await showing(page, ids(BOT_TEMPLATES));

        await page.getByTestId("template-deep-research").click();
        await page.getByRole("button", { name: "Use template" }).click();
        // Waited for, not read: the note names the free slug once the skills are read.
        await page
          .getByTestId("new-bot-template")
          .filter({
            hasText:
              "It comes with the skills /whats-changed-2, /check-sources. /whats-changed is taken, so this Bot's is /whats-changed-2.",
          })
          .waitFor();

        await style(page);
        const before = (await writesOf(page)).length;
        await page.getByRole("button", { name: "Create Bot" }).click();
        await page
          .getByTestId("new-bot-created-skills")
          .filter({
            hasText:
              "It has /whats-changed-2 and /check-sources. /whats-changed is taken, so this Bot's is /whats-changed-2.",
          })
          .waitFor();
        await page.waitForURL(/\/bots\/agent_\d+$/, { timeout: 15_000 });
        const agentId = new URL(page.url()).pathname.split("/").pop() ?? "";
        const made = (await writesOf(page)).slice(before);
        expect(granted(made, agentId)).toEqual([
          "whats-changed-2",
          "check-sources",
        ]);
        // The organization's /whats-changed is never written: the template's is saved beside it.
        expect(
          made
            .filter((write) => write.path.includes("/skills/"))
            .map((write) => `${write.method} ${write.path.split("/").pop()}`),
        ).toEqual(["PUT whats-changed-2", "PUT check-sources"]);
      } finally {
        await page.close();
      }
    }, 120_000);

    for (const theme of THEMES)
      for (const width of WIDTHS) {
        const at = `${engine}-${theme}-${width}`;
        test(`the Bots page, the Templates tab, a template's details, New Bot filled in and blank, the Bots panel beside Conversations, New Bot where a skill's slug is taken, and Apps, read whole, in ${theme} at ${width}px`, async () => {
          if (!BI) throw new Error("no template");
          /** On a phone the sidebar is a sheet: opened, and on the section asked for. */
          const sidebarOn = async (page: Page, section: "Bots" | null) => {
            if (width >= 768) return;
            await page.getByRole("button", { name: "Show sidebar" }).click();
            const sheet = page.getByRole("dialog", { name: "Sidebar" });
            await sheet.waitFor();
            if (!section) return;
            // Pressing the section that is already showing would hide its panel, so only another.
            const heading = sheet
              .getByRole("heading", {
                level: 2,
                name: /^(Conversations|Bots)$/,
              })
              .first();
            await heading.waitFor();
            if ((await heading.textContent()) !== section)
              await sheet
                .getByRole("button", { name: new RegExp(`^${section}`) })
                .click();
            await sheet
              .getByRole("heading", { level: 2, name: section })
              .waitFor();
          };
          const collision = (page: Page) =>
            page
              .getByTestId("new-bot-template")
              .getByText("/whats-changed is taken", { exact: false })
              .waitFor();
          const screens: {
            file: string;
            path: string;
            seed?: Seed;
            ready: (page: Page) => Promise<unknown>;
          }[] = [
            {
              file: "bots-panel",
              path: "/bots",
              seed: TAKEN,
              ready: async (page) => {
                // On a phone the panel is in the sidebar's sheet, so it is opened before it is read.
                await sidebarOn(page, "Bots");
                await page.locator("[data-slot=bot-row]").first().waitFor();
                await page.locator("[data-slot=bots-templates]").waitFor();
              },
            },
            {
              file: "conversations-panel",
              path: "/",
              seed: TAKEN,
              ready: async (page) => {
                await sidebarOn(page, null);
                await page
                  .getByRole("heading", { level: 2, name: "Conversations" })
                  .waitFor();
              },
            },
            {
              file: "new-bot-collision",
              path: `/bots/templates/deep-research?new=true`,
              seed: TAKEN,
              ready: collision,
            },
            {
              file: "new-bot-created-collision",
              path: `/bots/templates/deep-research?new=true`,
              seed: { ...TAKEN, holdGives: true },
              ready: async (page) => {
                await collision(page);
                // Styled first, so the sheet's own overlay lets the press through.
                await style(page);
                await page.getByRole("button", { name: "Create Bot" }).click();
                await page.getByTestId("new-bot-created-skills").waitFor();
              },
            },
            {
              file: "bots",
              path: "/bots",
              ready: (page) =>
                page.getByRole("tab", { name: "Templates" }).waitFor(),
            },
            {
              file: "templates",
              path: "/bots/templates",
              ready: (page) => showing(page, ids(BOT_TEMPLATES)),
            },
            {
              file: "template-details",
              path: `/bots/templates/${BI.id}`,
              ready: (page) =>
                page.getByRole("button", { name: "Use template" }).waitFor(),
            },
            {
              file: "new-bot-filled",
              path: `/bots/templates/${BI.id}?new=true`,
              ready: (page) => page.getByTestId("new-bot-template").waitFor(),
            },
            {
              file: "new-bot-blank",
              path: "/bots?new=true",
              ready: (page) =>
                page
                  .getByRole("button", { name: "Browse templates" })
                  .waitFor(),
            },
            {
              file: "apps",
              path: "/connections",
              ready: (page) =>
                page.getByText("Notion", { exact: true }).first().waitFor(),
            },
            {
              file: "apps-browse",
              path: "/connections/browse/composio",
              ready: (page) =>
                page.getByText("Linear", { exact: true }).first().waitFor(),
            },
          ];
          for (const screen of screens) {
            const page = await open(
              browser,
              screen.path,
              theme,
              width,
              screen.seed,
            );
            try {
              await screen.ready(page).catch(async (error: unknown) => {
                // Name what the stand-in server didn't answer: that is nearly always why.
                const missed = await page.evaluate(
                  () =>
                    (window as unknown as { unanswered: string[] }).unanswered,
                );
                await shoot(page, `${screen.file}-${at}-never-drew.png`);
                throw new Error(
                  `${screen.file} never drew; unanswered: ${missed.join(", ") || "none"}`,
                  { cause: error },
                );
              });
              await style(page);
              expect({
                screen: screen.file,
                ...(await placed(page)),
              }).toEqual({ screen: screen.file, sideways: false, inside: [] });
              if (
                screen.file.startsWith("new-bot") &&
                !screen.file.includes("created")
              ) {
                // Create Bot is in the sheet's footer, in view however long the form runs.
                await page
                  .getByRole("button", { name: "Create Bot" })
                  .waitFor({ state: "visible" });
              }
              await shoot(page, `${screen.file}-${at}.png`);
            } finally {
              await page.close();
            }
          }
        }, 300_000);
      }
  });
