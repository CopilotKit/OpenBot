import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { productionOptimise, stylesheet } from "./page-style";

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

const SEPARATE = ["translate", "rotate", "scale"] as const;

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
// Tailwind's build of styles.css for every class the app's sources name (page-style.ts scans them
// as the app's build does), before the optimiser.
const css = await stylesheet();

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
  test("keeps both browser spellings of backdrop-filter on every backdrop", () => {
    const out = optimise(css, { minify: false }).code;
    const blurs = blocks(out).filter(({ body }) =>
      properties(body).some(
        (p) => p === "backdrop-filter" || p === "-webkit-backdrop-filter",
      ),
    );
    expect(blurs.length).toBeGreaterThan(0);
    const bare = blurs
      .filter(
        ({ body }) =>
          !properties(body).includes("-webkit-backdrop-filter") ||
          !properties(body).includes("backdrop-filter"),
      )
      .map(({ selector }) => selector);
    expect(bare).toEqual([]);
  });
});
