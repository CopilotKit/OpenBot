import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Locator, Page } from "playwright-core";
import { compile } from "tailwindcss";
import { still } from "./page-still";

/*
 * A TEST'S STYLESHEET GOES ON THE PAGE WITHOUT A HANDLE TO IT.
 *
 * `page.addStyleTag` hands back a handle to the `<style>` element it adds, and Playwright then sends
 * that handle's description (`previewUpdated`) a moment later, on its own. With a file's tests side
 * by side (`describe.concurrent`), Playwright's client now and then received that update for an
 * element it held no record of, and threw "Cannot find object to \"previewUpdated\"" outside any
 * test, which fails the whole run although every test passed (11 December: runs 48866454335,
 * 48871449200 and 48875327173, in free-runs-heads-up-layout and plan-notices-layout). No test reads
 * the handle, so none is made: the element is added in the page, and nothing comes back.
 */
export async function addStyle(page: Page, css: string): Promise<void> {
  await page.evaluate((content) => {
    const style = document.createElement("style");
    style.textContent = content;
    document.head.appendChild(style);
  }, css);
}

/**
 * THE APP'S STYLESHEET FOR A BROWSER TEST THAT BUNDLES A FIXTURE, AND EVERY BOX READ FROM IT.
 *
 * A test that bundles a fixture has no Vite to build the app's stylesheet, so it compiles
 * `src/styles.css` with Tailwind itself. Each such file used to keep its own `style(page)`, which
 * compiled only the classes the page had drawn at that moment. Anything drawn after it (a panel
 * opened, a page changed, a menu shown) had no styles until the test called it again, and a test
 * that measured first read an unstyled box: a 16px radio measured 0x0, and a size check then passed
 * or failed on nothing.
 *
 * So the sheet here is the one the app ships: Tailwind's own scanner reads the app's sources, as
 * the Vite build does (https://tailwindcss.com/docs/detecting-classes-in-source-files), and every
 * class the app can draw is styled before it is drawn. The classes on the page are added too, so a
 * class a fixture builds at run time is styled as before. It goes through the production build's
 * optimiser too (`productionStylesheet`), which changes what some rules draw. One sheet, in one
 * `<style>` element, put on each document once and replaced only when it changes.
 *
 * `style(page)` is what a test calls after it draws or changes the page: it styles it, waits for
 * the styles to be laid out, and styles again if laying out drew classes the sheet didn't cover.
 * `drawnBox(locator)` and `measure(locator, read)` style the page first, then read, and throw, naming
 * the element, when its box is 0x0 or it isn't drawn: Playwright's own definition of a box that
 * isn't visible (https://playwright.dev/docs/actionability, "Visible"). A test that expects an
 * element to be collapsed or hidden says so with `{ empty: true }`.
 *
 * `page-style-guard.test.ts` holds every browser test that styles the page to this file.
 */
export type StyleOptions = {
  /** Classes to style beyond the app's and the page's, such as `dark` for the root. */
  classes?: string[];
  /** CSS to put before the app's sheet, such as a package's own stylesheet. */
  before?: string;
  /** CSS to put after it. */
  after?: string;
  /**
   * What to wait for once styled. `frame` (the default): the fonts, then two frames, so the
   * styles are laid out. `still`: the page stops moving and its reads come back (./page-still).
   * `finish`: every motion sent to its end at once, as Playwright's `animations: "disabled"` does.
   */
  settle?: "frame" | "still" | "finish";
  /** With `settle: "still"`: a read the test holds on purpose is not waited for. */
  heldReads?: boolean;
};

export type Box = { x: number; y: number; width: number; height: number };

const APP = join(import.meta.dir, "..");
const TAG = "openbot-test-styles";

/** Where a package is installed: the app's own folder, or the workspace's. */
function packageDir(name: string): string {
  const dir = [
    join(APP, "node_modules", name),
    join(APP, "..", "node_modules", name),
  ].find(existsSync);
  if (!dir) throw new Error(`no package ${name}`);
  return dir;
}

/** The file a package's stylesheet import (`@import "shadcn/tailwind.css"`) names. */
export function packageStylesheet(id: string): string {
  const parts = id.split("/");
  const name =
    (id.startsWith("@") ? parts.slice(0, 2).join("/") : parts[0]) ?? id;
  const dir = packageDir(name);
  const pkg = JSON.parse(readFileSync(join(dir, "package.json"), "utf8"));
  const entry = pkg.exports?.[`.${id.slice(name.length)}`];
  const file =
    typeof entry === "string"
      ? entry
      : (entry?.style ?? entry?.default ?? pkg.main ?? "index.css");
  return join(dir, file);
}

type Compiler = Awaited<ReturnType<typeof compile>>;
type Scanner = { scan(): string[] };

let app: Promise<{ compiler: Compiler; covered: Set<string> }> | undefined;

/** The app's compiler, and every class its sources name, once per run. */
function appSheet(): Promise<{ compiler: Compiler; covered: Set<string> }> {
  app ??= (async () => {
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
        return {
          path,
          base: dirname(path),
          content: readFileSync(path, "utf8"),
        };
      },
    });
    // Tailwind's scanner comes with its Vite plugin, which the app builds with.
    const vite = dirname(
      Bun.resolveSync("@tailwindcss/vite/package.json", APP),
    );
    const { Scanner } = (await import(
      Bun.resolveSync("@tailwindcss/oxide", vite)
    )) as { Scanner: new (options: unknown) => Scanner };
    const root =
      compiler.root === "none"
        ? []
        : compiler.root === null
          ? [{ base: APP, pattern: "**/*", negated: false }]
          : [{ ...compiler.root, negated: false }];
    const scanned = new Scanner({
      sources: [...root, ...compiler.sources],
    }).scan();
    compiler.build(scanned);
    return { compiler, covered: new Set(scanned) };
  })();
  return app;
}

/** The app's stylesheet as Tailwind builds it, with these classes styled too, before the optimiser. */
export async function stylesheet(classes: string[] = []): Promise<string> {
  const { compiler, covered } = await appSheet();
  for (const name of classes) covered.add(name);
  return compiler.build(classes);
}

type Optimise = (css: string, options: { minify: boolean }) => { code: string };
let optimiser: Promise<Optimise> | undefined;

/** The optimiser the app's production build runs (@tailwindcss/vite's, from @tailwindcss/node). */
export function productionOptimise(): Promise<Optimise> {
  optimiser ??= (async () => {
    const vite = dirname(
      Bun.resolveSync("@tailwindcss/vite/package.json", APP),
    );
    const { optimize } = (await import(
      Bun.resolveSync("@tailwindcss/node", vite)
    )) as { optimize: Optimise };
    return optimize;
  })();
  return optimiser;
}

const optimised = new Map<number | bigint, string>();

/**
 * The app's stylesheet as its production build writes it: Tailwind's build, then the build's
 * optimiser (lightningcss). The optimiser changes what a page draws: where a rule sets `transform`
 * beside `translate`, `rotate` or `scale` it folds them and drops the separate ones, which put the
 * search menu half off the screen on staging while every test built without it passed
 * (css-transform-fold.test.ts). So a page is styled with this, as a person's browser is.
 */
export async function productionStylesheet(
  classes: string[] = [],
): Promise<string> {
  const built = await stylesheet(classes);
  const key = Bun.hash(built);
  const known = optimised.get(key);
  if (known !== undefined) return known;
  const code = (await productionOptimise())(built, { minify: true }).code;
  optimised.set(key, code);
  return code;
}

/** How each page was last styled, for `box` and `measure` to style it the same way. */
const styledWith = new WeakMap<Page, StyleOptions>();

/**
 * The classes on the page now. For a test that builds a stylesheet other than the app's from them
 * (an artifact kit's); the app's own is `style` or `stylesheet`, never built from this.
 */
export function drawnClasses(page: Page): Promise<string[]> {
  return page.evaluate(() => [
    ...new Set(
      [...document.querySelectorAll("[class]")].flatMap((element) => [
        ...element.classList,
      ]),
    ),
  ]);
}

/** Puts the sheet on the page, or leaves it when the page has this one already. */
async function put(page: Page, css: string): Promise<void> {
  const key = String(Bun.hash(css));
  const has = await page.evaluate(
    ([id, key]) => document.getElementById(id)?.dataset.sheet === key,
    [TAG, key] as const,
  );
  if (has) return;
  await page.evaluate(
    ([id, key, content]) => {
      const tag =
        document.getElementById(id) ??
        document.head.appendChild(document.createElement("style"));
      tag.id = id;
      tag.dataset.sheet = key;
      tag.textContent = content;
    },
    [TAG, key, css] as const,
  );
}

async function settle(page: Page, options: StyleOptions): Promise<void> {
  if (options.settle === "still") {
    await still(page, { heldReads: options.heldReads ?? false });
    return;
  }
  await page.evaluate(() => document.fonts.ready);
  if (options.settle === "finish")
    await page.evaluate(() => {
      // One that ends is finished; an endless one (a spinner, a scroll-driven fade) goes back to
      // its start.
      for (const motion of document.getAnimations()) {
        if (Number.isFinite(Number(motion.effect?.getComputedTiming().endTime)))
          motion.finish();
        else motion.cancel();
      }
    });
  await page.evaluate(
    () =>
      new Promise<void>((done) =>
        requestAnimationFrame(() => requestAnimationFrame(() => done())),
      ),
  );
}

/**
 * Styles the page with the app's stylesheet and waits for it to be laid out. Call it after the
 * page is drawn or changed, as a person would see it.
 */
export async function style(
  page: Page,
  options: StyleOptions = {},
): Promise<void> {
  styledWith.set(page, options);
  const { covered } = await appSheet();
  let drawn = await drawnClasses(page);
  // A page that draws something new once it is styled (a row that measures itself) is styled
  // again, until it draws no class the sheet hasn't seen. Three rounds is more than any screen takes.
  for (let round = 0; round < 3; round += 1) {
    const sheet = await productionStylesheet([
      ...drawn,
      ...(options.classes ?? []),
    ]);
    await put(
      page,
      [options.before, sheet, options.after].filter(Boolean).join("\n"),
    );
    await settle(page, options);
    drawn = await drawnClasses(page);
    const unseen = drawn.filter((name) => !covered.has(name));
    if (unseen.length === 0) return;
  }
  throw new Error(
    `the page kept drawing classes its stylesheet didn't cover: ${drawn
      .filter((name) => !covered.has(name))
      .slice(0, 10)
      .join(" ")}`,
  );
}

/** `style` with these options, for a file that styles every page the same way. */
export function styler(options: StyleOptions): (page: Page) => Promise<void> {
  return (page) => style(page, options);
}

/**
 * Styles the page as it was last styled. A page that carries the sheet from its first frame (served
 * in its HTML, from `stylesheet()`) and was never styled here is only let lay out: a second copy
 * after a test's own rules would undo them.
 */
async function restyle(page: Page): Promise<void> {
  const options = styledWith.get(page);
  if (options) return style(page, options);
  await settle(page, {});
}

/**
 * Where an element is drawn, once the page is styled. It throws, naming the element, when the
 * element has no box or an empty one, unless the test says it may with `{ empty: true }`, where an
 * element's box is null when it isn't drawn.
 */
export async function drawnBox(target: Locator): Promise<Box>;
export async function drawnBox(
  target: Locator,
  options: { empty: true },
): Promise<Box | null>;
export async function drawnBox(
  target: Locator,
  { empty = false }: { empty?: boolean } = {},
): Promise<Box | null> {
  await restyle(target.page());
  const read = await target.boundingBox();
  if (!empty && (read === null || read.width === 0 || read.height === 0))
    throw new Error(
      `${String(target)} has ${read ? `an empty box (${read.width}x${read.height})` : "no box"}: it isn't drawn, or it is drawn without its styles`,
    );
  return read;
}

/**
 * What `read` finds in an element, once the page is styled and the element has a box. It throws,
 * naming the element, when the box is 0x0, unless the test says it may be with `{ empty: true }`.
 */
export async function measure<R>(
  target: Locator,
  read: (element: HTMLElement | SVGElement) => R,
  { empty = false }: { empty?: boolean } = {},
): Promise<R> {
  await restyle(target.page());
  if (!empty) {
    const size = await target.evaluate((element) => {
      const drawn = element.getBoundingClientRect();
      return { width: drawn.width, height: drawn.height };
    });
    if (size.width === 0 || size.height === 0)
      throw new Error(
        `${String(target)} has an empty box (${size.width}x${size.height}): it isn't drawn, or it is drawn without its styles`,
      );
  }
  return target.evaluate(read);
}
