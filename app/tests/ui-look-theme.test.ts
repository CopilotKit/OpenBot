import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import * as icons from "../src/components/icons";

/*
 * The two theme values the web app's look changes (docs/app-guidelines.md, "The look"): corners
 * from a 12px radius, and every icon at the icon set's 1.5 line. The scheme's generated block is held to
 * tokens/src/scheme.ts by tokens/tests/generated.test.ts, not here.
 */

const THEME = new URL("../src/theme.css", import.meta.url);
const theme = readFileSync(THEME, "utf8");
const withoutComments = theme.replace(/\/\*[\s\S]*?\*\//g, "");

describe("the look's theme values", () => {
  // The design's radius base (Figma, Primitives > radius > base): 12px, so sm to 4xl are 7.2 to 31.2.
  test(":root's --radius is 0.75rem", () => {
    const root = withoutComments.match(/(?:^|[};])\s*:root\s*\{([^}]*)\}/);
    expect(root?.[1]).toMatch(/--radius:\s*0\.75rem;/);
  });

  /*
   * Hugeicons' glyphs carry their line on each element, at 1.5 on a 24-unit grid. Every icon draws
   * that line unless it is given its own `stroke`, and no rule in the theme draws it otherwise.
   */
  test("every icon draws the set's 1.5 line, and its own when given one", () => {
    const drawn = Object.entries(icons).filter(([name]) =>
      /^Icon[A-Z]/.test(name),
    ) as [string, icons.Icon][];
    expect(drawn.length).toBeGreaterThan(200);
    const lines = (icon: icons.Icon, stroke?: number) => [
      ...new Set(
        [
          ...renderToStaticMarkup(createElement(icon, { stroke })).matchAll(
            /stroke-width="([^"]+)"/g,
          ),
        ].map((match) => match[1]),
      ),
    ];
    for (const [name, icon] of drawn) {
      expect({ name, lines: lines(icon) }).toEqual({ name, lines: ["1.5"] });
      expect({ name, lines: lines(icon, 2) }).toEqual({ name, lines: ["2"] });
    }
  });

  test("no rule in the theme sets an icon's line", () => {
    expect(withoutComments).not.toContain("stroke-width");
  });

  /*
   * A hairline is the text color, at 10% in light and 12% in dark (Sam, 2026-12-01): about 1.25:1
   * against a card in light and 1.38:1 in dark. At 20% and 16% (1.6:1) cards and rows read heavy and
   * boxed beside ChatGPT, Claude and Grok, whose lines are 4% to 10%. One value for lines between
   * things, a field's edge and the sidebar's lines, so no line in the app is fainter than another.
   * An edge that must reach 3:1 (a checkbox's) is `muted-foreground`, never a line.
   */
  test.each([
    [":root", "10%"],
    [".dark", "12%"],
  ])("%s draws every line in the text color at %s", (selector, strength) => {
    const block =
      new RegExp(
        `(?:^|[};])\\s*${selector.replace(".", "\\.")}\\s*\\{([^}]*)\\}`,
      ).exec(withoutComments)?.[1] ?? "";
    const value = (name: string) =>
      new RegExp(`--${name}:\\s*([^;]+);`).exec(block)?.[1].trim();
    const foreground = value("foreground")?.replace(/\)$/, "");
    expect(foreground).toBeDefined();
    for (const name of ["border", "input", "sidebar-border"])
      expect({ name, value: value(name) }).toEqual({
        name,
        value: `${foreground} / ${strength})`,
      });
  });

  /*
   * A line is too faint for a mark someone has to find: the thumb that shows a list scrolls, and the
   * grab handle on OpenFuse's sheets. Both are drawn in secondary text.
   */
  test("the scrollbar's thumb and OpenFuse's sheet handle are muted-foreground, never a line", () => {
    expect(withoutComments).toMatch(
      /::-webkit-scrollbar-thumb\s*\{[^}]*background:\s*var\(--muted-foreground\);/,
    );
    expect(withoutComments).toMatch(
      /scrollbar-color:\s*var\(--muted-foreground\) transparent;/,
    );
    const openfuse = readFileSync(
      new URL("../src/skins/openfuse/skin.css", import.meta.url),
      "utf8",
    ).replace(/\/\*[\s\S]*?\*\//g, "");
    expect(openfuse).toMatch(/--openfuse-handle:\s*var\(--muted-foreground\);/);
  });
});
