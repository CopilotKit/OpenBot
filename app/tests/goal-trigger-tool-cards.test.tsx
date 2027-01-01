import { afterAll, beforeAll, describe, expect } from "bun:test";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { APPROVAL_CHOICES } from "@openbot/shared/approval-choices";
import type { Browser, BrowserType, Page } from "playwright-core";
import { compile } from "tailwindcss";
import { browserBuild } from "./browser-bundle";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";
import { still } from "./page-still";
import { test } from "./renderer-crash";
import { screenLinkLooks } from "./screen-link-style";

/**
 * The cards the Routines app's tools draw for what starts a person's goals, in a real browser: a
 * trigger changed (`update_trigger`), a trigger's sample started (`run_trigger_sample`), the GitHub
 * repositories whose events reach the person's goals (`list_github_event_sources`), and one
 * disconnected (`disconnect_github_events`). Answered, running and refused, from the result as the
 * server writes it, and the change, the sample and the disconnect waiting on the person as their
 * approval cards.
 *
 * Each reads in its screen's words and opens that screen. In the app's stylesheet, light and dark, at
 * a laptop's width and a phone's: nothing scrolls sideways and every card and value is whole inside
 * the window.
 *
 *   OPENBOT_APP_BROWSER=1 bun test app/tests/goal-trigger-tool-cards.test.tsx
 *
 * Chromium by default, as CI has it. OPENBOT_APP_ENGINES=chromium,webkit adds WebKit. With
 * OPENBOT_APP_SHOTS=<dir> each is saved as goal-trigger-tool-cards-<engine>-<theme>-<width>.png.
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

async function bundle(): Promise<string> {
  const built = await browserBuild({
    entrypoints: [join(import.meta.dir, "goal-trigger-tool-cards.fixture.tsx")],
    target: "browser",
    define: { "process.env.NODE_ENV": JSON.stringify("production") },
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
  const dir = packageDir(name ?? id);
  const pkg = JSON.parse(readFileSync(join(dir, "package.json"), "utf8"));
  const subpath = `.${id.slice((name ?? id).length)}`;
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

async function open(
  engine: string,
  theme: "light" | "dark",
  window: { width: number; height: number },
): Promise<Page> {
  const browser = browsers.get(engine);
  if (!browser) throw new Error(`no ${engine}`);
  const page = await browser.newPage({
    viewport: window,
    colorScheme: theme,
    reducedMotion: "reduce",
  });
  page.on("pageerror", (error) => console.error(error));
  const inter = join(packageDir("@fontsource-variable/inter"), "files");
  await page.route(`${ORIGIN}/**`, (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === "/cards.js")
      return route.fulfill({ contentType: "text/javascript", body: script });
    const font = join(inter, path.split("/").pop() ?? "");
    if (path.startsWith("/files/") && existsSync(font))
      return route.fulfill({ path: font });
    if (path.startsWith("/api/")) return route.fulfill({ status: 404 });
    return route.fulfill({
      contentType: "text/html",
      body: `<!doctype html><html lang="en" class="${theme}" style="color-scheme: ${theme}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1.0"></head><body><div id="root"></div><script type="module" src="/cards.js"></script></body></html>`,
    });
  });
  await page.goto(`${ORIGIN}/`);
  await page
    .locator('[data-part="trigger-changed"] [data-settings-card]')
    .waitFor({ timeout: 15_000 });
  for (const part of [
    "approval-update-trigger",
    "approval-trigger-sample",
    "approval-disconnect-github",
  ])
    await page
      .locator(`[data-part="${part}"] [data-slot="decision-card"]`)
      .waitFor({ timeout: 15_000 });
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

type Drawn = {
  state: string;
  title: string;
  badge: string;
  text: string;
  lead: string;
  settings: Record<string, string>;
  changes: { label: string; was: string; now: string }[];
  repositories: string[];
  goals: { text: string; href: string }[];
  links: { text: string; href: string }[];
  inside: boolean;
  valuesInside: boolean;
};

function read(page: Page): Promise<Record<string, Drawn>> {
  return page.evaluate(() => {
    const words = (node: Element | null | undefined) =>
      (node?.textContent ?? "").replace(/\s+/g, " ").trim();
    const out: Record<string, Drawn> = {};
    for (const part of document.querySelectorAll("[data-part]")) {
      const card =
        part.querySelector("[data-settings-card]") ??
        part.querySelector("[data-slot=decision-card]");
      if (!card) continue;
      const box = card.getBoundingClientRect();
      out[part.getAttribute("data-part") ?? ""] = {
        state: card.getAttribute("data-state") ?? "",
        title: words(card.querySelector("figcaption p")),
        // The state beside the title: the card's mark, a span too, sits before it.
        badge: words(
          card.querySelector("figcaption p")?.nextElementSibling ??
            card.querySelector("figcaption span"),
        ),
        text: words(card),
        lead: words(card.querySelector("[data-trigger-lead]")),
        settings: Object.fromEntries(
          [...card.querySelectorAll("[data-setting]")]
            .filter((row) => row.querySelector('[data-value="after"]') === null)
            .map((row) => [
              row.getAttribute("data-setting") ?? "",
              words(row.querySelector("[data-value]")),
            ]),
        ),
        changes: [...card.querySelectorAll("[data-setting]")]
          .filter((row) => row.querySelector('[data-value="after"]') !== null)
          .map((row) => ({
            label: row.getAttribute("data-setting") ?? "",
            was: words(row.querySelector('[data-value="before"]')),
            now: words(row.querySelector('[data-value="after"]')),
          })),
        repositories: [...card.querySelectorAll("li[data-repository]")].map(
          (row) => [...row.children].map(words).filter(Boolean).join(" "),
        ),
        goals: [...card.querySelectorAll("li[data-goal] a")].map((link) => ({
          text: words(link),
          href: link.getAttribute("href") ?? "",
        })),
        links: [...card.querySelectorAll("a")]
          .filter((link) => !link.closest("li[data-goal]"))
          .map((link) => ({
            text: words(link),
            href: link.getAttribute("href") ?? "",
          })),
        inside: box.left >= 0 && box.right <= innerWidth + 0.5,
        valuesInside: [...card.querySelectorAll("[data-value], li")].every(
          (value) => {
            const inner = value.getBoundingClientRect();
            return inner.right <= box.right + 0.5 && inner.left >= box.left;
          },
        ),
      };
    }
    return out;
  }) as Promise<Record<string, Drawn>>;
}

describe.skipIf(!asked)("the goal trigger cards", () => {
  for (const engine of engines)
    for (const theme of ["light", "dark"] as const)
      for (const window of [
        { width: 1440, height: 900 },
        { width: 390, height: 844 },
      ])
        test(`say what changed and what was disconnected, in ${engine}, ${theme}, ${window.width}px`, async () => {
          const page = await open(engine, theme, window);
          try {
            if (shots) {
              mkdirSync(shots, { recursive: true });
              await page.screenshot({
                path: join(
                  shots,
                  `goal-trigger-tool-cards-${engine}-${theme}-${window.width}.png`,
                ),
                fullPage: true,
              });
            }
            expect(
              await page.evaluate(
                () => document.documentElement.scrollWidth > innerWidth,
              ),
            ).toBe(false);
            const cards = await read(page);
            expect(Object.keys(cards)).toHaveLength(12);
            for (const card of Object.values(cards)) {
              expect(card.inside).toBe(true);
              expect(card.valuesInside).toBe(true);
              // Never the tool's own name, an id or raw JSON.
              expect(card.text).not.toMatch(
                /update_trigger|trigger_sample|github_event|source-|trigger-github|run-sample|[{}]/,
              );
            }

            // A sample started: which goal, the event it started with, and the goal to open.
            const sampled = cards["sample-started"];
            expect(sampled).toMatchObject({
              state: "done",
              title: "Triage new issues",
              badge: "Started",
              links: [
                { text: "Open goal", href: "/routines/goals/goal-triage" },
              ],
            });
            expect(sampled?.settings).toMatchObject({
              Trigger: "GitHub trigger",
              Event: "issues.opened",
            });
            expect(sampled?.text).toContain(
              "Its reply appears in the goal's conversation.",
            );
            expect(cards["sample-refused"]).toMatchObject({
              state: "refused",
              badge: "Not started",
            });
            expect(cards["sample-refused"]?.text).toContain(
              "a paused trigger never starts its goal",
            );

            // Waiting on the person: that it is real work, the event and what the goal does.
            const askSample = cards["approval-trigger-sample"];
            expect(askSample?.title).toBe(
              "Start the goal “Triage new issues” with a sample event",
            );
            expect(askSample?.settings).toMatchObject({
              "Sample event": "issues.opened",
              "What it does": "Label each new issue and reply with next steps.",
            });
            expect(askSample?.text).toContain("now, for real");

            // A trigger changed: which one, on which goal, before and after, and the goal to open.
            const changed = cards["trigger-changed"];
            expect(changed).toMatchObject({
              state: "done",
              title: "GitHub trigger",
              badge: "Changed",
              links: [
                { text: "Open goal", href: "/routines/goals/goal-triage" },
              ],
            });
            expect(changed?.changes).toEqual([
              {
                label: "Events",
                was: "issues.opened",
                now: "issues.opened, pull_request.opened",
              },
              {
                label: "Only when",
                was: "Not set",
                now: "sender.login = octocat",
              },
              {
                label: "Repository",
                was: "Any repository",
                now: "acme/storefront",
              },
            ]);
            expect(cards["trigger-running"]).toMatchObject({
              state: "running",
            });
            expect(cards["trigger-refused"]).toMatchObject({
              state: "refused",
              badge: "Not changed",
            });
            expect(cards["trigger-refused"]?.text).toContain(
              "This goal could not be found.",
            );

            // The repositories, as Repositories on GitHub's page lists them, and the goals they reach.
            const listed = cards.repositories;
            expect(listed).toMatchObject({
              state: "done",
              title: "Your GitHub repositories",
              links: [{ text: "Open GitHub", href: "/connections/github" }],
            });
            expect(listed?.repositories).toEqual([
              "acme/storefront Added Dec 4, 2026",
              "acme/docs Added Nov 20, 2026",
            ]);
            expect(listed?.goals).toEqual([
              {
                text: "Triage new issues",
                href: "/routines/goals/goal-triage",
              },
              {
                text: "Keep the release notes current",
                href: "/routines/goals/goal-release",
              },
            ]);
            expect(cards["repositories-none"]?.text).toContain(
              "No repository sends events to your goals yet.",
            );

            // Disconnected: which repository, the goals that stop hearing it, and the next step.
            const disconnected = cards.disconnected;
            expect(disconnected).toMatchObject({
              state: "done",
              title: "acme/storefront",
              badge: "Disconnected",
              links: [{ text: "Open GitHub", href: "/connections/github" }],
            });
            expect(disconnected?.settings).toMatchObject({
              Name: "acme/storefront",
              Added: "Dec 4, 2026",
            });
            expect(disconnected?.goals).toHaveLength(2);
            expect(disconnected?.text).toContain(
              "Delete the webhook in the repository's settings on GitHub too.",
            );
            expect(cards["disconnect-refused"]).toMatchObject({
              state: "refused",
              badge: "Not disconnected",
            });
            expect(cards["disconnect-refused"]?.text).toContain(
              "Nobody asked for it here",
            );

            // Waiting on the person: the trigger change, before and after, and why it asks.
            const askChange = cards["approval-update-trigger"];
            expect(askChange?.title).toBe(
              "Change a trigger on the goal “Triage new issues”",
            );
            expect(askChange?.lead).toBe("GitHub trigger");
            expect(askChange?.changes.map((row) => row.label)).toEqual([
              "Events",
              "Only when",
              "Repository",
            ]);
            expect(askChange?.text).toContain(
              "changes to what starts your goals ask you every time.",
            );

            // The disconnect asks every time, with no standing answer offered.
            const askDisconnect = cards["approval-disconnect-github"];
            expect(askDisconnect?.title).toBe(
              "Stop “acme/storefront” sending events to your goals",
            );
            expect(askDisconnect?.settings).toMatchObject({
              Name: "acme/storefront",
            });
            expect(askDisconnect?.goals).toHaveLength(2);
            expect(askDisconnect?.text).toContain(
              "You can't undo this, so OpenBot asks you every time.",
            );
            expect(askDisconnect?.text).toContain("Allow once");
            expect(askDisconnect?.text).not.toContain(
              APPROVAL_CHOICES.allow_always.label,
            );

            // Every card opens its screen with the same link as the settings cards.
            const links = await screenLinkLooks(page);
            for (const link of links)
              expect(link).toMatchObject({
                underlined: false,
                chevron: true,
                primary: true,
                weight: "500",
              });
            expect(new Set(links.map((link) => link.size)).size).toBe(1);
          } finally {
            await page.close();
          }
        }, 90_000);
});
