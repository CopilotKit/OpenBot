import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";

/*
 * A stylesheet draws with the scheme's tokens, never a colour of its own (docs/design-system.md,
 * "Tokens": "A token is a token wherever it is declared", and the checklist's "No new token, no
 * color value"). A colour written out in a component's stylesheet has one value: it has no dark
 * value unless someone writes a `.dark` copy, a skin or a customer's theme can't change it, and it
 * drifts from the token it copied. Found on Bot settings' Delete, filled with #ab362b, the
 * design's red written out, not `--destructive`: nothing checked a .css file, only classes
 * (color-scheme.test.ts, ui-look-guard.test.ts).
 *
 * So no hex colour and no colour function with numbers in it (`rgb()`, `hsl()`, `oklch()` and the
 * rest) in a stylesheet under app/src, outside the files that declare the tokens. A colour made
 * from a token is fine: `color-mix(in srgb, var(--foreground) 4%, transparent)` or
 * `oklch(from var(--destructive) min(l, 0.48) c h)`.
 */

const SRC = new URL("../src/", import.meta.url).pathname;

/** The files that declare the tokens: the scheme, the new design's, a tenant's, and an artifact's. */
const TOKEN_FILES = new Set([
  "theme.css",
  "redesign.css",
  "lib/generated/tenant-theme.css",
  "lib/artifacts/tokens.css",
]);

/*
 * The stylesheets that wrote colours out before this rule, with how many. The list only gets
 * shorter: move a file's colours to tokens, lower its number, and take it off at none. Nothing is
 * added to it, and no number goes up. A colour the scheme lacks is a change to the tokens first.
 */
const NOT_YET_ON_TOKENS: Readonly<Record<string, number>> = {
  // New Bot's face in dark, the design's #1d1d1f at 96%: no token has it yet (the dialog level,
  // `--popover`, is #242428 there), and a token is agreed before it is added.
  "components/bots/bot-maker.css": 1,
  "components/layout/redesign-page.css": 1,
  "components/message-box/message-box.css": 19,
  "components/onboarding/first-visit.css": 5,
  "components/redesign-phone/swipe-row.css": 4,
  "components/redesign-phone/tab-bar.css": 1,
  "components/redesign-shell/bot-rail/rail.css": 2,
  "skins/opendots/skin.css": 4,
  "skins/openduet/skin.css": 19,
  "skins/openfuse/skin.css": 6,
  "styles.css": 21,
  "typeset.css": 1,
};

const HEX = /(?<![\w-])#(?:[0-9a-f]{8}|[0-9a-f]{6}|[0-9a-f]{3,4})(?![\w-])/gi;
const COLOUR_FUNCTION =
  /(?<![\w-])(?:rgba?|hsla?|hwb|lab|lch|oklab|oklch|color)\((?!\s*from\s+var\()/gi;

/** Every colour written out in a stylesheet's declarations, comments left out. */
export function rawColours(css: string): string[] {
  const values = css
    .replace(/\/\*[\s\S]*?\*\//g, "")
    // A declaration's value: after a colon, up to its end. Selectors (`#root`) are never read.
    .match(/:[^;{}]*(?=[;}])/g);
  return (values ?? []).flatMap((value) => [
    ...(value.match(HEX) ?? []),
    ...(value.match(COLOUR_FUNCTION) ?? []),
  ]);
}

function stylesheets(dir = SRC): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return stylesheets(path);
    return name.endsWith(".css") ? [relative(SRC, path)] : [];
  });
}

const found = new Map<string, string[]>();
for (const file of stylesheets()) {
  if (TOKEN_FILES.has(file)) continue;
  const colours = rawColours(readFileSync(join(SRC, file), "utf8"));
  if (colours.length) found.set(file, colours);
}

describe("no colour written out in a stylesheet", () => {
  test("the rule reads a colour, and not a token made from one", () => {
    expect(
      rawColours(`
        #root { color: var(--foreground); }
        .a { background: #ab362b; box-shadow: 0 1px 2px #0002, inset 0 1px rgb(0 0 0 / 0.4); }
        .b { color: oklch(from var(--destructive) min(l, 0.48) c h); }
        .c { background: color-mix(in srgb, var(--muted-foreground) 64%, var(--background)); }
        /* the design's #1d1d1f */
      `),
    ).toEqual(["#ab362b", "#0002", "rgb("]);
  });

  test("no stylesheet starts writing colours out, and none writes more", () => {
    const over = [...found]
      .filter(
        ([file, colours]) => colours.length > (NOT_YET_ON_TOKENS[file] ?? 0),
      )
      .map(
        ([file, colours]) =>
          `${file}: ${colours.length} (allowed ${NOT_YET_ON_TOKENS[file] ?? 0}): ${colours.join(" ")}`,
      );
    expect(over).toEqual([]);
  });

  test("a stylesheet that writes fewer comes down on the list", () => {
    const under = Object.entries(NOT_YET_ON_TOKENS)
      .filter(([file, allowed]) => (found.get(file)?.length ?? 0) < allowed)
      .map(
        ([file, allowed]) =>
          `${file}: ${found.get(file)?.length ?? 0} (listed ${allowed})`,
      );
    expect(under).toEqual([]);
  });
});
