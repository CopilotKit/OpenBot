import { afterAll, beforeAll, describe, expect } from "bun:test";
import { existsSync, mkdirSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Browser, BrowserType, Page, Route } from "playwright-core";
import { compile } from "tailwindcss";
import {
  atTestEnd,
  endWaitsAfterAll,
  waitUntil,
} from "../../tests/support/wait-until";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";
import { test } from "./renderer-crash";
import { browserBuild } from "./browser-bundle";

/**
 * Home holds still while it loads.
 *
 * FOUND ON THE LIVE APP: the greeting changed from "Start a conversation" to "Hi <name>, what would
 * you like to work on?" once the conversation list came, the hint under the box appeared once the
 * Bots list came, and Explore Bots changed height with it. Home is centred in its column, so each of
 * these moved the heading and the box a person had already started reading and aiming at.
 *
 * In a real browser, through the app's own home route and its loader, with the edition and the
 * person read before the page draws (as the gate does) and the Bots list and conversation list
 * answered after 400 ms, as a server does: later than the loader waits for them. Every animation
 * frame from the first draws is recorded: where the heading and the box are, what the greeting says,
 * and whether the hint line is there. Reduced motion is asked for, so the page's rise on a first
 * visit does not count as movement. Run for the personal and the business edition, light and dark,
 * on a first visit and on a later one.
 *
 *   OPENBOT_APP_BROWSER=1 bun test app/tests/home-holds-still.test.tsx
 *
 * Chromium by default; OPENBOT_APP_ENGINES=chromium,webkit adds WebKit, as CI runs it. With
 * OPENBOT_APP_SHOTS=<dir> the settled screen is saved as home-holds-still-<engine>-<edition>-<theme>.png.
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

const EDITIONS = [
  { name: "personal", query: "personal" },
  { name: "business", query: "business" },
] as const;
const VISITS = ["first", "later"] as const;
type Visit = (typeof VISITS)[number];
/** How long the server takes to answer the two lists: longer than Home's loader waits (route-data.ts). */
const ANSWER_AFTER_MS = 400;
/** How soon Home says its heading once both lists are answered. */
const ANSWERED_WITHIN_MS = 10_000;
/** The person the fixture signs in, and what Home says to them before their first conversation. */
const FIRST_CONVERSATION_GREETING =
  "Hi Sam Rivera, what would you like to work on?";

const APP = join(import.meta.dir, "..");
const ORIGIN = "http://openbot.test";
const ORGANIZATION = "/api/v2/organizations/default";
const BOTS = `${ORGANIZATION}/bots`;
const CONVERSATIONS = `${ORGANIZATION}/conversations`;
/** Several Bots' grants read together (readBotGrants). */
const BOT_GRANTS_READ = `${ORGANIZATION}/bot-grants/read`;
const THEMES = ["light", "dark"] as const;
type Theme = (typeof THEMES)[number];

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
    entrypoints: [join(import.meta.dir, "home-holds-still.fixture.tsx")],
    target: "browser",
    define: { "process.env.NODE_ENV": JSON.stringify("production") },
    // The chat loads a map library only when a Bot draws a map. Nothing here does.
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

/** The Bots list and conversation list, once answered. */
type Trail = {
  bots: boolean;
  conversations: boolean;
  /** The Bots the list answers with; the one Bot by default. */
  list?: (typeof bot)[];
  /** Whether the conversation list fails instead of answering with none. */
  conversationsFail?: boolean;
  /** The conversations the list answers with; none by default. */
  conversationList?: Record<string, unknown>[];
  /** Whether the Bot holds skills, for the `/` menu; it holds none by default. */
  skills?: boolean;
};

/** The skills the Bot holds when a test gives it some, as its grants list answers them. */
const SKILLS = [
  {
    slug: "standup-notes",
    title: "Standup notes",
    summary: "Turn yesterday's work into a short standup update.",
  },
  {
    slug: "research-the-web",
    title: "Research the public web",
    summary: "Search current public sources and write a cited brief.",
  },
  {
    slug: "find-a-document",
    title: "Find a document",
    summary: "Search the connected document sources for a file.",
  },
];

/** What one frame of the page showed. */
type Frame = {
  heading: number;
  box: number;
  boxHeight: number;
  greeting: string;
  hint: { visibility: string; text: string } | null;
  /** The box's and the hint's opacity with their ancestors', as a person sees them. */
  boxOpacity: number;
  hintOpacity: number;
};

const bot = {
  assignedToMe: false,
  keyFromOpenBot: false,
  avatarSeed: "seed",
  builtIn: true,
  canManage: true,
  endpoint: null,
  hasAuth: false,
  hasCallbackToken: false,
  isolated: false,
  isolationActive: false,
  isolationOffReason: null,
  hidden: false,
  pinned: false,
  mine: true,
  name: "Terra Bot",
  roleDescription: "Answers on OpenBot's model.",
  systemOwned: false,
  title: "Analyst",
  visibility: "public",
  id: "terra-bot",
  runsOnOpenBotModel: true,
  // The person's own General Assistant: the Bot a message nobody was named for goes to.
  packageBotId: "general-assistant",
};

/**
 * One OpenBot's server, as far as home asks it: the Bots list and the conversation list come after
 * a pause, and everything else home reads is the API's plain not found.
 */
async function answer(route: Route, trail: Trail) {
  const path = new URL(route.request().url()).pathname;
  if (route.request().method() === "GET" && path === BOTS) {
    await new Promise((done) => setTimeout(done, ANSWER_AFTER_MS));
    await route.fulfill({
      json: { bots: trail.list ?? [bot], nextCursor: null },
    });
    trail.bots = true;
    return;
  }
  if (route.request().method() === "GET" && path === CONVERSATIONS) {
    await new Promise((done) => setTimeout(done, ANSWER_AFTER_MS));
    await route.fulfill(
      trail.conversationsFail
        ? {
            status: 500,
            json: { status: 500, detail: "Something went wrong." },
            headers: { "content-type": "application/problem+json" },
          }
        : {
            json: {
              conversations: trail.conversationList ?? [],
              nextCursor: null,
            },
          },
    );
    trail.conversations = true;
    return;
  }
  // Every Bot's skills, read together (readBotGrants): the Bot's, for the one Bot home lists.
  if (
    trail.skills &&
    route.request().method() === "POST" &&
    path === BOT_GRANTS_READ
  ) {
    await route.fulfill({
      json: {
        bots: [
          {
            botId: bot.id,
            grants: SKILLS.map((skill) => ({
              id: `skill:${skill.slug}`,
              kind: "skill",
              ref: skill.slug,
              action: null,
              skill,
            })),
            nextCursor: null,
          },
        ],
      },
    });
    return;
  }
  await route.fulfill({
    status: 404,
    json: { status: 404, detail: "Not found." },
    headers: { "content-type": "application/problem+json" },
  });
}

/**
 * The page's own recorder, installed before anything of the page runs: on every animation frame
 * from the first one in which the heading and the box exist, what they and the hint line look like.
 * Opacity is the product of an element's own and its ancestors', since the page fades them in
 * through the element that carries `data-intro`; a hidden hint counts as not seen at all.
 *
 * Each element's opacity is read once a frame, and every element that frame measures shares that
 * one reading. WebKit works out an accelerated animation's value afresh on every `getComputedStyle`
 * read of it (StyleExtractor.cpp, `computeRenderStyleForProperty`), and two reads of the box in one
 * frame came back apart: 0.063268, then 0.068456 (#2387). The hint is inside the box, so it was
 * measured against the later reading and read brighter than the box measured against the earlier
 * one, in about one WebKit run in six; never in Chromium, whose animations keep one time per frame,
 * as Web Animations asks. A person sees one frame, so a frame's measures come from one reading.
 */
function recordFrames() {
  const frames: Frame[] = [];
  (window as unknown as { __homeFrames: Frame[] }).__homeFrames = frames;
  const tick = () => {
    const read = new Map<Element, number>();
    const opacityOf = (element: Element) => {
      const known = read.get(element);
      if (known !== undefined) return known;
      const opacity = Number(getComputedStyle(element).opacity);
      read.set(element, opacity);
      return opacity;
    };
    const effective = (element: Element) => {
      let opacity = 1;
      for (let at: Element | null = element; at; at = at.parentElement)
        opacity *= opacityOf(at);
      return opacity;
    };
    const heading = document.querySelector('[data-intro="heading"]');
    const box = document.querySelector('[data-intro="box"]');
    if (heading && box) {
      const hint = [...document.querySelectorAll("p")].find((line) =>
        line.textContent?.endsWith("Type @ to choose."),
      );
      const hidden = !hint || getComputedStyle(hint).visibility === "hidden";
      frames.push({
        heading: heading.getBoundingClientRect().top,
        box: box.getBoundingClientRect().top,
        boxHeight: box.getBoundingClientRect().height,
        greeting: document.querySelector("h1")?.textContent ?? "",
        hint: hint
          ? {
              visibility: getComputedStyle(hint).visibility,
              text: hint.textContent ?? "",
            }
          : null,
        boxOpacity: effective(box),
        hintOpacity: hint && !hidden ? effective(hint) : 0,
      });
    }
    requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
}

/** The page's recorded frames so far. */
function framesOf(page: Page): Promise<Frame[]> {
  return page.evaluate(
    () => (window as unknown as { __homeFrames: Frame[] }).__homeFrames,
  );
}

/** Until the heading and the box have not moved for a dozen frames, at most three hundred. */
async function still(page: Page) {
  await page.evaluate(async () => {
    const tops = () =>
      ["heading", "box"].map(
        (name) =>
          document
            .querySelector(`[data-intro="${name}"]`)
            ?.getBoundingClientRect().top ?? Number.NaN,
      );
    let last = tops();
    let same = 0;
    for (let frame = 0; frame < 300 && same < 12; frame += 1) {
      await new Promise((done) => requestAnimationFrame(done));
      const now = tops();
      same = now.every((top, index) => Math.abs(top - (last[index] ?? 0)) < 0.5)
        ? same + 1
        : 0;
      last = now;
    }
  });
}

/**
 * The CSS classes a bundle can draw: every word between its quotes and spaces, so the sheet is there
 * from the first frame. The box's classes hold brackets, parentheses and `=`
 * (`has-data-[icon=inline-end]:pr-1.5`, `text-(length:--text-sm)`), so those cannot split a word.
 * A class can also hold single quotes (`[&_svg:not([class*='size-'])]:size-4`), so the words are
 * read once more with only double quotes and backticks as edges; Tailwind ignores what isn't a class.
 */
function wordsOf(code: string): string[] {
  return [
    ...new Set([
      ...(code.match(/[^\s"'`\\]+/g) ?? []),
      ...(code.match(/[^\s"`\\]+/g) ?? []),
    ]),
  ];
}

async function open(
  engine: string,
  theme: Theme,
  edition: string,
  visit: Visit,
  trail: Trail,
  look: {
    width?: number;
    height?: number;
    reducedMotion?: "reduce" | "no-preference";
    deviceScaleFactor?: number;
  } = {},
): Promise<Page> {
  const browser = browsers.get(engine);
  if (!browser) throw new Error(`no ${engine}`);
  const page = await browser.newPage({
    viewport: { width: look.width ?? 1280, height: look.height ?? 800 },
    deviceScaleFactor: look.deviceScaleFactor ?? 1,
    colorScheme: theme,
    reducedMotion: look.reducedMotion ?? "reduce",
  });
  // Closed when the test ends, however it ends: a wait that never ends never reaches its `finally`.
  atTestEnd(() => page.close());
  page.on("pageerror", (error) => console.error(error));
  await page.addInitScript(recordFrames);
  // A later visit is a Home that has already played its intro in this tab (lib/home-field.ts).
  if (visit === "later")
    await page.addInitScript(() =>
      window.sessionStorage.setItem("openbot.home-intro-played", "1"),
    );
  const inter = join(packageDir("@fontsource-variable/inter"), "files");
  const css = await stylesheet(wordsOf(script));
  await page.route(`${ORIGIN}/**`, (route) => {
    const where = new URL(route.request().url()).pathname;
    if (where === "/screens.js")
      return route.fulfill({ contentType: "text/javascript", body: script });
    const font = join(inter, where.split("/").pop() ?? "");
    if (where.startsWith("/files/") && existsSync(font))
      return route.fulfill({ path: font });
    if (where.startsWith("/api/")) return answer(route, trail);
    return route.fulfill({
      contentType: "text/html",
      body: `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1.0"><style>${css}</style></head><body><div id="root"></div><script type="module" src="/screens.js"></script></body></html>`,
    });
  });
  await page.goto(`${ORIGIN}/?edition=${edition}`);
  return page;
}

/** Until both lists have been answered; a test that ends first says which never was. */
async function answered(trail: Trail) {
  await waitUntil(
    () => trail.bots && trail.conversations,
    () =>
      `Home to have ${[
        trail.bots ? null : "the Bots list",
        trail.conversations ? null : "the conversation list",
      ]
        .filter(Boolean)
        .join(" and ")} answered`,
    { every: 25 },
  );
}

/** Open home and let it load: both lists answered, a heading said, and then nothing moving. */
async function loaded(
  engine: string,
  theme: Theme,
  edition: string,
  visit: Visit,
  trail: Trail = { bots: false, conversations: false },
  look: Parameters<typeof open>[5] = {},
): Promise<{ page: Page; frames: Frame[] }> {
  const page = await open(engine, theme, edition, visit, trail, look);
  await page.locator('[data-intro="box"]').waitFor();
  await answered(trail);
  // clock: the check itself: it shows within ANSWERED_WITHIN_MS.
  await page.locator("h1:not(:empty)").waitFor({ timeout: ANSWERED_WITHIN_MS });
  await still(page);
  return { page, frames: await framesOf(page) };
}

/**
 * What the heading said on every frame it said anything, which must be one greeting from the first
 * of them to the last: the heading may wait for the conversation list, but never changes its words.
 */
function greetingsOf(frames: Frame[]): string[] {
  return [...new Set(frames.map((frame) => frame.greeting).filter(Boolean))];
}

describe.concurrent.skipIf(!asked)("Home while it loads", () => {
  endWaitsAfterAll();
  for (const engine of engines)
    for (const edition of EDITIONS)
      for (const theme of THEMES)
        for (const visit of VISITS) {
          const where = `in ${engine}, ${edition.name} edition, ${theme}, ${visit} visit`;
          test(`the heading and box don't move once drawn, ${where}`, async () => {
            const { page, frames } = await loaded(
              engine,
              theme,
              edition.query,
              visit,
            );
            try {
              if (shots) {
                mkdirSync(shots, { recursive: true });
                await page.screenshot({
                  path: join(
                    shots,
                    `home-holds-still-${engine}-${edition.name}-${theme}-${visit}.png`,
                  ),
                });
              }
              const first = frames[0];
              if (!first) throw new Error("no frame was recorded");
              for (const frame of frames) {
                expect(Math.abs(frame.heading - first.heading)).toBeLessThan(
                  0.5,
                );
                expect(Math.abs(frame.box - first.box)).toBeLessThan(0.5);
              }
            } finally {
              await page.close();
            }
          }, 60_000);

          test(`the hint takes its line from the first paint, ${where}`, async () => {
            const { page, frames } = await loaded(
              engine,
              theme,
              edition.query,
              visit,
            );
            try {
              const first = frames[0];
              const last = frames.at(-1);
              if (!first || !last) throw new Error("no frame was recorded");
              expect(first.hint?.visibility).toBe("hidden");
              expect(last.hint?.visibility).toBe("visible");
              // Names the default Bot once there is one.
              expect(last.hint?.text).toMatch(/^.+ answers\./);
              expect(Math.abs(last.boxHeight - first.boxHeight)).toBeLessThan(
                0.5,
              );
            } finally {
              await page.close();
            }
          }, 60_000);

          // The person has no conversations yet, and the list says so later than the loader waits.
          // Alone, not beside the file's other tests: it races the list's answer against the
          // loader's wait, and a busy renderer beside it moved that race (CI run 48854875211).
          test.serial(
            `the first conversation's greeting is the first one drawn and stays, ${where}`,
            async () => {
              const { page, frames } = await loaded(
                engine,
                theme,
                edition.query,
                visit,
              );
              try {
                expect(frames.at(-1)?.greeting).toBe(
                  FIRST_CONVERSATION_GREETING,
                );
                expect(greetingsOf(frames)).toEqual([
                  FIRST_CONVERSATION_GREETING,
                ]);
              } finally {
                await page.close();
              }
            },
            60_000,
          );
        }

  for (const engine of engines) {
    test(`a conversation list that fails leaves the plain greeting, drawn once, in ${engine}`, async () => {
      const { page, frames } = await loaded(
        engine,
        "light",
        "business",
        "later",
        { bots: false, conversations: false, conversationsFail: true },
      );
      try {
        expect(greetingsOf(frames)).toEqual(["Start a conversation"]);
      } finally {
        await page.close();
      }
    }, 60_000);

    /*
     * REGRESSION (Proactivity 2): a new person's list already holds their Chief of Staff's
     * conversation, made by OpenBot before they wrote anything, and Home said "Start a conversation".
     * Only a conversation they wrote in ends the greeting; one they did write in still does.
     */
    test(`a conversation OpenBot opened keeps the first conversation's greeting, in ${engine}`, async () => {
      const chiefOfStaff = {
        id: "chief-of-staff",
        name: "Chief of Staff",
        summary: null,
        opening: null,
        lastMessageAt: null,
        lastTurnInitiator: null,
        members: [],
        canRename: true,
      };
      const { page, frames } = await loaded(
        engine,
        "light",
        "business",
        "later",
        {
          bots: false,
          conversations: false,
          conversationList: [chiefOfStaff],
        },
      );
      try {
        expect(greetingsOf(frames)).toEqual([FIRST_CONVERSATION_GREETING]);
      } finally {
        await page.close();
      }
      const written = await loaded(engine, "light", "business", "later", {
        bots: false,
        conversations: false,
        conversationList: [
          chiefOfStaff,
          {
            ...chiefOfStaff,
            id: "theirs",
            name: "Plan the launch",
            opening: "Plan the launch",
            lastMessageAt: "2026-12-10T10:00:00.000Z",
          },
        ],
      });
      try {
        expect(greetingsOf(written.frames)).toEqual(["Start a conversation"]);
      } finally {
        await written.page.close();
      }
    }, 60_000);

    // On a phone the first conversation's greeting takes two lines where the plain one takes one,
    // so the line kept for it while the list is on its way must already be the taller of the two.
    // Alone, as the greeting test above: it times the list's answer against the loader's wait.
    for (const visit of VISITS)
      test.serial(
        `a late greeting moves nothing on a phone, ${visit} visit, in ${engine}`,
        async () => {
          const { page, frames } = await loaded(
            engine,
            "light",
            "business",
            visit,
            { bots: false, conversations: false },
            { width: 390, height: 800 },
          );
          try {
            if (shots) {
              mkdirSync(shots, { recursive: true });
              await page.screenshot({
                path: join(shots, `home-phone-greeting-${engine}-${visit}.png`),
              });
            }
            const first = frames[0];
            if (!first) throw new Error("no frame was recorded");
            expect(greetingsOf(frames)).toEqual([FIRST_CONVERSATION_GREETING]);
            for (const frame of frames) {
              expect(Math.abs(frame.heading - first.heading)).toBeLessThan(0.5);
              expect(Math.abs(frame.box - first.box)).toBeLessThan(0.5);
            }
          } finally {
            await page.close();
          }
        },
        60_000,
      );
  }

  for (const engine of engines) {
    // Nothing on Home scrolls but Home itself, so Explore Bots hanging under the box must be
    // reachable by scrolling it in a window too short for them, as on a phone.
    for (const [width, height] of [
      [1280, 700],
      [390, 700],
    ] as const)
      test(`the last Explore Bot can be scrolled to at ${width}x${height}, in ${engine}`, async () => {
        const shared = Array.from({ length: 6 }, (_, index) => ({
          ...bot,
          builtIn: false,
          mine: false,
          visibility: "public",
          id: `shared-${index}`,
          name: `Shared Bot ${index}`,
        }));
        const trail: Trail = {
          bots: false,
          conversations: false,
          list: [bot, ...shared],
        };
        const page = await open(engine, "light", "business", "later", trail, {
          width,
          height,
        });
        try {
          await page.locator('[data-intro="explore"] li').first().waitFor();
          await still(page);
          const frames = await framesOf(page);
          const first = frames[0];
          if (!first) throw new Error("no frame was recorded");
          await page.mouse.move(width / 2, height / 2);
          await page.mouse.wheel(0, 2000);
          // Until the scroll has come to rest: the last card stays where it is for three frames.
          await page.evaluate(async () => {
            const frame = () =>
              new Promise<void>((done) => requestAnimationFrame(() => done()));
            let last = Number.NaN;
            let same = 0;
            for (let frames = 0; same < 3; frames++) {
              if (frames > 600)
                throw new Error("the scroll never came to rest");
              await frame();
              const bottom = [
                ...document.querySelectorAll('[data-intro="explore"] li'),
              ]
                .at(-1)
                ?.getBoundingClientRect().bottom;
              same = bottom === last ? same + 1 : 0;
              last = bottom ?? Number.NaN;
            }
          });
          const reach = await page.evaluate(() => {
            const last = [
              ...document.querySelectorAll('[data-intro="explore"] li'),
            ].at(-1);
            if (!last) return null;
            const box = last.getBoundingClientRect();
            const hit = document.elementFromPoint(
              box.left + box.width / 2,
              box.top + box.height / 2,
            );
            return {
              bottom: box.bottom,
              inner: window.innerHeight,
              reached: hit ? last.contains(hit) : false,
            };
          });
          if (!reach) throw new Error("no Explore Bot was drawn");
          if (shots) {
            mkdirSync(shots, { recursive: true });
            await page.screenshot({
              path: join(
                shots,
                `home-scrolled-${engine}-${width}x${height}.png`,
              ),
            });
          }
          expect(reach.bottom).toBeLessThanOrEqual(reach.inner);
          expect(reach.reached).toBe(true);
        } finally {
          await page.close();
        }
      }, 60_000);

    // From the very first frame the page draws, as the rise starts when Home mounts, and until the
    // rise is over and nothing moves.
    test(`the hint is never more visible than the box on a first visit, in ${engine}`, async () => {
      const { page, frames } = await loaded(
        engine,
        "light",
        "business",
        "first",
        { bots: false, conversations: false },
        { reducedMotion: "no-preference" },
      );
      try {
        expect(frames.length).toBeGreaterThan(0);
        // The rise was seen: the box starts out faded.
        expect(frames[0]?.boxOpacity ?? 1).toBeLessThan(1);
        for (const frame of frames)
          expect(frame.hintOpacity).toBeLessThanOrEqual(
            frame.boxOpacity + 0.001,
          );
      } finally {
        await page.close();
      }
    }, 60_000);
  }
});

/**
 * Home's `/` menu opens on the message box.
 *
 * FOUND ON THE APP: on the first Home of a visit, typing `/` opened the skills menu at the bottom
 * right of the page, partly off the screen, where a conversation's composer opens it on the box.
 * The menu is `position: fixed` at the caret's place in the window (prompt-area). The box's rise
 * on a first visit animates `transform` and `filter`, and while an animation of either applies to
 * an element, the browser measures fixed elements inside it from that element instead of from the
 * window: the menu landed as far from the caret as the box is from the window's corner. Held at
 * its last frame for as long as the page was open, the rise never stopped applying.
 *
 * Typed once the rise is over, on a first visit with motion allowed (with less motion, or on a later
 * visit, there is no rise), in a normal window and in OpenBot Desktop's smallest (1340x560), light
 * and then dark in the same page. The menu must be wholly inside the window, drawn on top, start at
 * the box's left edge and touch the box. One page per window and engine: a first-visit Home draws
 * its WebGL field and rise, and CI's Linux WebKit crashes its renderer more often the more of those
 * run at once (renderer-crash.ts). With OPENBOT_APP_SHOTS=<dir> each is saved as
 * home-slash-menu-<engine>-<w>x<h>-<theme>.png.
 */
describe.concurrent.skipIf(!asked)("Home's / menu", () => {
  endWaitsAfterAll();
  const WINDOWS = [
    { width: 1280, height: 800 },
    { width: 1340, height: 560 },
  ] as const;
  for (const engine of engines)
    for (const { width, height } of WINDOWS) {
      const where = `${width}x${height}, in ${engine}, light and dark`;
      test(`opens on the message box, inside the window, at ${where}`, async () => {
        const { page } = await loaded(
          engine,
          "light",
          "personal",
          "first",
          { bots: false, conversations: false, skills: true },
          { width, height, reducedMotion: "no-preference" },
        );
        try {
          // Until the rise has played out.
          await page.evaluate(() =>
            Promise.all(
              document
                .getAnimations()
                .filter(
                  (animation) =>
                    (animation as CSSAnimation).animationName === "home-rise",
                )
                .map((animation) => animation.finished),
            ),
          );
          const editor = page.locator(
            '[data-slot="composer"] [contenteditable="true"]',
          );
          for (const theme of THEMES) {
            await page.emulateMedia({ colorScheme: theme });
            await page.waitForFunction(
              (dark) =>
                document.documentElement.classList.contains("dark") === dark,
              theme === "dark",
            );
            await editor.click();
            await page.keyboard.type("/");
            const menu = page.getByRole("listbox", {
              name: "/ suggestions",
            });
            await menu.getByText("Standup notes").waitFor();
            // Until the menu's own fade and zoom in are over, so it is measured and seen whole.
            await menu.evaluate((element) =>
              Promise.all(
                element
                  .getAnimations({ subtree: true })
                  .map((animation) => animation.finished),
              ),
            );
            if (shots) {
              mkdirSync(shots, { recursive: true });
              await page.screenshot({
                path: join(
                  shots,
                  `home-slash-menu-${engine}-${width}x${height}-${theme}.png`,
                ),
              });
            }
            const at = await page.evaluate(() => {
              const rect = (selector: string) => {
                const element = document.querySelector(selector);
                if (!element) throw new Error(`no ${selector}`);
                const { left, top, right, bottom } =
                  element.getBoundingClientRect();
                return { left, top, right, bottom };
              };
              const listbox = document.querySelector('[role="listbox"]');
              const option = listbox
                ?.querySelector('[role="option"]')
                ?.getBoundingClientRect();
              const hit = option
                ? document.elementFromPoint(
                    option.left + option.width / 2,
                    option.top + option.height / 2,
                  )
                : null;
              return {
                menu: rect('[role="listbox"]'),
                box: rect('[data-slot="composer"]'),
                window: { width: innerWidth, height: innerHeight },
                // Drawn over everything under it: its first option is what is at its own centre.
                onTop: Boolean(hit && listbox?.contains(hit)),
                opacity: listbox
                  ? Number(getComputedStyle(listbox).opacity)
                  : 0,
              };
            });
            const { menu: drawn, box } = at;
            expect(at.onTop).toBe(true);
            expect(at.opacity).toBe(1);
            // Wholly inside the window.
            expect(drawn.left).toBeGreaterThanOrEqual(0);
            expect(drawn.top).toBeGreaterThanOrEqual(0);
            expect(drawn.right).toBeLessThanOrEqual(at.window.width);
            expect(drawn.bottom).toBeLessThanOrEqual(at.window.height);
            // At the box's left edge, where the `/` is: inside the box's padding and the caret.
            expect(drawn.left).toBeGreaterThanOrEqual(box.left);
            expect(drawn.left).toBeLessThanOrEqual(box.left + 32);
            // Touching the box: no gap between the two, above it or below it.
            expect(
              Math.max(box.top - drawn.bottom, drawn.top - box.bottom, 0),
            ).toBeLessThanOrEqual(8);
            // Closed and the `/` taken back out, for the other theme.
            await page.keyboard.press("Escape");
            await menu.waitFor({ state: "detached" });
            await page.keyboard.press("Backspace");
          }
        } finally {
          await page.close();
        }
      }, 60_000);
    }
});

/**
 * How far two screenshots of the same strip differ, as the mean of each pixel's color change on a
 * 0-255 scale. Decoded by the page itself, which has the image decoder the test runner lacks.
 */
function meanDifference(page: Page, a: Buffer, b: Buffer): Promise<number> {
  return page.evaluate(
    async ([one, two]) => {
      const pixels = async (src: string) => {
        const image = new Image();
        image.src = src;
        await image.decode();
        const canvas = document.createElement("canvas");
        canvas.width = image.width;
        canvas.height = image.height;
        const context = canvas.getContext("2d");
        if (!context) throw new Error("no 2d context");
        context.drawImage(image, 0, 0);
        return context.getImageData(0, 0, canvas.width, canvas.height).data;
      };
      const [p, q] = await Promise.all([pixels(one), pixels(two)]);
      let sum = 0;
      for (let at = 0; at < p.length; at += 4)
        for (let channel = 0; channel < 3; channel += 1)
          sum += Math.abs((p[at + channel] ?? 0) - (q[at + channel] ?? 0));
      return sum / ((p.length / 4) * 3);
    },
    [
      `data:image/png;base64,${a.toString("base64")}`,
      `data:image/png;base64,${b.toString("base64")}`,
    ] as const,
  );
}

/**
 * The glow and dot rings behind Home's box reach the top of the window at every zoom.
 *
 * Home's field once stopped 80px below the top with a hard edge (#2498 let it run to the top). A
 * zoom fix then sized and faded the field to fit the room around the box, which in OpenBot
 * Desktop's smallest window (1340x560 points) shrank it at 100% and drew nothing at all at 200%.
 * A window zoomed in is a viewport of fewer CSS pixels, each drawn with more device pixels, as
 * page zoom does. The strip along the window's top, between the sidebar toggle and the business
 * link, is shot with the field and without it: the field must show there.
 */
describe.concurrent.skipIf(!asked)("Home's field at zoom", () => {
  endWaitsAfterAll();
  const WINDOW = { width: 1340, height: 560 };
  for (const engine of engines)
    for (const theme of THEMES)
      for (const zoom of [1.5, 2]) {
        test(`reaches the window's top at ${zoom * 100}%, in ${engine}, ${theme}`, async () => {
          const width = Math.round(WINDOW.width / zoom);
          const { page } = await loaded(
            engine,
            theme,
            "personal",
            "later",
            undefined,
            {
              width,
              height: Math.round(WINDOW.height / zoom),
              deviceScaleFactor: zoom,
            },
          );
          try {
            await page
              .locator('[data-slot="home-field"] canvas:not([hidden])')
              .waitFor();
            // The field draws on the next frame after the page settles.
            await page.evaluate(
              () =>
                new Promise((done) =>
                  requestAnimationFrame(() => requestAnimationFrame(done)),
                ),
            );
            const clip = {
              x: width * 0.3,
              y: 0,
              width: width * 0.4,
              height: 12,
            };
            const withField = await page.screenshot({ clip });
            await page.evaluate(() => {
              const field = document.querySelector<HTMLElement>(
                '[data-slot="home-field"]',
              );
              if (field) field.style.visibility = "hidden";
            });
            const without = await page.screenshot({ clip });
            expect(
              await meanDifference(page, withField, without),
            ).toBeGreaterThan(1);
          } finally {
            await page.close();
          }
        }, 60_000);
      }
});
