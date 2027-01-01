import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { compile } from "tailwindcss";

// It reads a directory tree, which grows with the repository (scripts/test-timeouts.ts).
setDefaultTimeout(30_000);

/*
 * NO RULE LOSES ITS `translate`, `rotate` OR `scale` IN THE PRODUCTION BUILD.
 *
 * The production build runs the stylesheet through Tailwind's optimiser (lightningcss), and where
 * one rule sets `transform` and also `translate`, `rotate` or `scale`, it folds them together and
 * drops the separate ones. The new design's search menu set `translate: none; transform: none` to
 * undo the dialog's centring (`-translate-x-1/2 -translate-y-1/2`): the build kept `transform: none`
 * and dropped `translate: none`, so on staging the desk sat half its width left and half its height
 * up, its search box above the top of the screen. The browser tests built the stylesheet without
 * that step and passed. The settings switch's thumb had the same rule, so its two moves added up.
 *
 * So this reads the stylesheet as the app's build makes it (Tailwind's build of styles.css for every
 * class the app's source names), and runs each rule that writes `transform` beside one of the three
 * through the same optimiser the build runs: every one of them is still there after it.
 */

const APP = join(import.meta.dir, "..");
const SEPARATE = ["translate", "rotate", "scale"] as const;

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
  const entry = pkg.exports?.[`.${id.slice(name.length)}`];
  const file =
    typeof entry === "string"
      ? entry
      : (entry?.style ?? entry?.default ?? pkg.main ?? "index.css");
  return join(dir, file);
}

/** Every class the app's source could draw, as the app's build scans it. */
async function appClasses(): Promise<string[]> {
  const between = /[\s"`]+/;
  const words = new Set<string>();
  for await (const file of new Bun.Glob("**/*.{ts,tsx}").scan(join(APP, "src")))
    for (const word of readFileSync(join(APP, "src", file), "utf8").split(
      between,
    ))
      if (word) words.add(word);
  return [...words];
}

/** The app's stylesheet as Tailwind builds it for the app's classes, before the optimiser. */
async function built(): Promise<string> {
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
  return compiler.build(await appClasses());
}

/** The optimiser the app's production build runs (@tailwindcss/vite's, from @tailwindcss/node). */
async function productionOptimise(): Promise<
  (css: string, options: { minify: boolean }) => { code: string }
> {
  const plugin = dirname(
    Bun.resolveSync("@tailwindcss/vite/package.json", APP),
  );
  const node = Bun.resolveSync("@tailwindcss/node", plugin);
  const { optimize } = await import(node);
  return optimize;
}

/** The properties a declaration block sets, in order, comments left out. */
function properties(body: string): string[] {
  return [
    ...body
      .replace(/\/\*[\s\S]*?\*\//g, "")
      .matchAll(/(?:^|;)\s*(-?[a-z][a-z-]*)\s*:/g),
  ].map((match) => match[1] ?? "");
}

/**
 * Every block in `css` with its own declarations, nested blocks left out: Tailwind's build nests an
 * `@supports` inside the rule it came from, and the optimiser reads the rule's own declarations as one.
 */
function blocks(css: string): { selector: string; body: string }[] {
  const source = css.replace(/\/\*[\s\S]*?\*\//g, "");
  const found: { selector: string; body: string }[] = [];
  const open: { selector: string; body: string }[] = [
    { selector: "", body: "" },
  ];
  for (const char of source) {
    const top = open[open.length - 1];
    if (!top) break;
    if (char === "{") {
      const cut = Math.max(top.body.lastIndexOf(";"), -1) + 1;
      const selector = top.body.slice(cut).trim();
      top.body = top.body.slice(0, cut);
      open.push({ selector, body: "" });
    } else if (char === "}") {
      const done = open.pop();
      if (done) found.push(done);
    } else top.body += char;
  }
  return found;
}

/** Every block that writes `transform` and one of the separate three. */
function mixed(css: string): { selector: string; body: string }[] {
  return blocks(css).filter(({ body }) => {
    const props = properties(body);
    return (
      props.includes("transform") &&
      props.some((prop) => (SEPARATE as readonly string[]).includes(prop))
    );
  });
}

const optimise = await productionOptimise();
const css = await built();

describe("the production build's CSS optimiser", () => {
  test("folds a `translate` written beside `transform` away, as it did to the search menu", () => {
    const out = optimise(".desk{translate:none;transform:none}", {
      minify: true,
    }).code;
    expect(out).not.toContain("translate:none");
  });

  test("is asked about the rules that mix them: the Bot rail's paired orb is one", () => {
    expect(
      mixed(css).some(({ selector }) =>
        selector.includes("[data-lifting][data-paired] .rail-orb"),
      ),
    ).toBe(true);
  });

  test("keeps every `translate`, `rotate` and `scale` the app's stylesheet writes", () => {
    const lost = mixed(css).flatMap(({ selector, body }) => {
      const out = optimise(`.probe{${body}}`, { minify: false }).code;
      const kept = properties(out.slice(out.indexOf("{") + 1));
      return properties(body)
        .filter(
          (prop) =>
            (SEPARATE as readonly string[]).includes(prop) &&
            !kept.includes(prop),
        )
        .map((prop) => `${selector} { ${prop} }`);
    });
    expect(lost).toEqual([]);
  });

  /*
   * Safari before 18 blurs only through `-webkit-backdrop-filter` (the build's oldest browser is
   * Safari 16, vite.config.ts), so every rule that blurs what is behind it keeps the prefixed twin
   * after the optimiser, or the glass and the dim behind a dialog draw flat there.
   */
  test("keeps Safari's `-webkit-backdrop-filter` beside every `backdrop-filter`", () => {
    const out = optimise(css, { minify: false }).code;
    const blurs = blocks(out).filter(({ body }) =>
      properties(body).includes("backdrop-filter"),
    );
    expect(blurs.length).toBeGreaterThan(0);
    const bare = blurs
      .filter(
        ({ body }) => !properties(body).includes("-webkit-backdrop-filter"),
      )
      .map(({ selector }) => selector);
    expect(bare).toEqual([]);
  });
});
