import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { classes } from "./ui-look-rules";

// It reads a directory tree, which grows with the repository (scripts/test-timeouts.ts).
setDefaultTimeout(15_000);

/*
 * Guard: no screen hand-draws a destructive or warning tint (docs/design-system.md, "Status
 * fills").
 *
 * In dark, a status tint is twice light's: 10% of a red over the dark blue-gray surfaces paints a
 * violet gray. The primitives draw it so (Alert, Button, Badge, the menus, the toast), and a screen
 * that needs a tint where none of them fits takes it from app/src/components/ui/status-tint.ts, or
 * on OpenBot Mobile from mobile/src/components/status-tint.ts. About fifty screens once wrote
 * `bg-destructive/10` by hand and stayed gray in dark after the primitives were fixed.
 *
 * Read: every .ts and .tsx of the web app outside components/ui, skins (whose looks are their own)
 * and the generated client; every .ts and .tsx of OpenBot Mobile but its status-tint.ts; and
 * OpenBot Desktop's stylesheet, where every destructive or warning background has its dark strength
 * in the dark block.
 *
 * ALLOWED counts what was left on purpose. It only gets shorter: a new tint fails, and so does a
 * cleanup that leaves its entry behind.
 */

const REPO = join(import.meta.dir, "../..");

/** A class that tints with a status color: under half strength, whatever its variants. */
const TINT = /^bg-(?:destructive|danger|warning)\/(\d+)$/;

/** The utility a class draws, its variants taken off. Brackets keep their colons. */
function utility(token: string): string {
  let depth = 0;
  let start = 0;
  for (let i = 0; i < token.length; i++) {
    const c = token[i];
    if (c === "[" || c === "(") depth++;
    else if (c === "]" || c === ")") depth--;
    else if (c === ":" && depth === 0) start = i + 1;
  }
  return token.slice(start).replace(/^!|!$/g, "");
}

/** Every hand-drawn status tint in a source file's strings. */
function tints(source: string): string[] {
  return classes(source).filter((token) => {
    const found = TINT.exec(utility(token));
    return found !== null && Number(found[1]) < 50;
  });
}

const ALLOWED: Record<string, number> = {
  // The organization tour's feature tiles: each a brand color at 15% behind its icon (Google's
  // sky, Microsoft's blue, the audit trail's violet), the warning one among them. A mark, not a
  // status, and drawn with the rest of the row.
  "app/src/components/onboarding/organization-flow.tsx": 1,
};

/** Every .ts and .tsx under a directory, relative to the repository, less what `skip` names. */
function sources(dir: string, skip: string[]): string[] {
  return readdirSync(join(REPO, dir)).flatMap((name) => {
    const path = join(dir, name);
    if (skip.some((each) => path === each || path.startsWith(`${each}/`)))
      return [];
    if (statSync(join(REPO, path)).isDirectory()) return sources(path, skip);
    return /\.tsx?$/.test(name) && !/\.(test|d)\.tsx?$/.test(name)
      ? [path]
      : [];
  });
}

const FILES = [
  ...sources("app/src", [
    "app/src/components/ui",
    "app/src/skins",
    "app/src/lib/api/generated",
  ]),
  ...sources("mobile/src", [
    "mobile/src/components/status-tint.ts",
    "mobile/src/api/generated",
  ]),
  ...sources("mobile/app", []),
];

describe("the rule", () => {
  test("finds a status tint written by hand, and nothing else", () => {
    const finds = [
      "bg-destructive/10",
      "bg-warning/5",
      "hover:bg-destructive/12",
      "dark:bg-warning/20",
      "bg-danger/10",
      "group-hover/row:bg-warning/15",
      "[&>svg]:bg-destructive/10",
    ];
    const ignores = [
      "bg-destructive",
      "hover:bg-destructive/80",
      "bg-warning/70",
      "text-destructive",
      "border-warning/30",
      "bg-success/10",
      "bg-muted/40",
    ];
    for (const each of finds)
      expect({ each, found: tints(`const a = "${each}";`) }).toEqual({
        each,
        found: [each],
      });
    for (const each of ignores)
      expect({ each, found: tints(`const a = "${each}";`) }).toEqual({
        each,
        found: [],
      });
  });

  test("a class in a comment is not counted", () => {
    expect(tints(`// bg-destructive/10\nconst a = "p-4";`)).toEqual([]);
  });
});

describe("screens take their status tint from the shared one", () => {
  const actual: Record<string, number> = {};
  for (const file of FILES) {
    const found = tints(readFileSync(join(REPO, file), "utf8"));
    if (found.length) actual[file] = found.length;
  }

  test("no file draws a status tint of its own", () => {
    const over = Object.entries(actual)
      .filter(([file, count]) => count > (ALLOWED[file] ?? 0))
      .map(
        ([file, count]) =>
          `${file}: ${count} (allowed ${ALLOWED[file] ?? 0}): ${tints(readFileSync(join(REPO, file), "utf8")).join(" ")}`,
      );
    expect(over).toEqual([]);
  });

  test("a cleaned file comes off the list", () => {
    const stale = Object.entries(ALLOWED)
      .filter(([file, count]) => count > (actual[file] ?? 0))
      .map(
        ([file, count]) => `${file}: listed ${count}, now ${actual[file] ?? 0}`,
      );
    expect(stale).toEqual([]);
  });

  test("it reads the screens it means to", () => {
    // A path that moved would leave the guard reading nothing.
    expect(FILES).toContain("app/src/routes/_authed/_app/bot.tsx");
    expect(FILES).toContain("mobile/src/chief-of-staff.tsx");
    expect(FILES).not.toContain("app/src/components/ui/alert.tsx");
  });
});

/*
 * OpenBot Desktop draws in its own stylesheet, light and dark through `prefers-color-scheme`. A
 * rule that tints its background with `--destructive` or `--warning` has the same rule again in the
 * dark block, at its dark strength.
 */

type Block = { prelude: string; body: string };

/** The blocks at one level of a stylesheet, comments taken out. */
function blocks(css: string): Block[] {
  const text = css.replace(/\/\*[\s\S]*?\*\//g, "");
  const found: Block[] = [];
  let depth = 0;
  let start = 0;
  let open = 0;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === "{") {
      if (depth === 0) open = i;
      depth++;
    } else if (c === "}") {
      depth--;
      if (depth === 0) {
        found.push({
          prelude: text.slice(start, open).trim(),
          body: text.slice(open + 1, i),
        });
        start = i + 1;
      }
    } else if (c === ";" && depth === 0) start = i + 1;
  }
  return found;
}

/** A background tinted with a status color, under half strength. */
const CSS_TINT =
  /background(?:-color)?\s*:\s*color-mix\([^;]*var\(--(?:destructive|warning)\)\s*(\d+)%/;

const tinted = (body: string) => {
  const found = CSS_TINT.exec(body);
  return found !== null && Number(found[1]) < 50;
};

// A badge's tint stays light's in dark: its color is its words (docs/design-system.md).
const DESKTOP_BADGES = [".step-status.bad"];

test("OpenBot Desktop gives every status tint its dark strength", () => {
  const css = readFileSync(join(REPO, "desktop/src/styles.css"), "utf8");
  const all = blocks(css);
  const dark = all
    .filter((block) => /prefers-color-scheme:\s*dark/.test(block.prelude))
    .flatMap((block) => blocks(block.body));
  const light = all.filter(
    (block) => !block.prelude.startsWith("@") && tinted(block.body),
  );
  expect(light.length).toBeGreaterThan(0);
  const missing = light
    .map((block) => block.prelude)
    .filter((selector) => !DESKTOP_BADGES.includes(selector))
    .filter(
      (selector) =>
        !dark.some((block) => block.prelude === selector && tinted(block.body)),
    );
  expect(missing).toEqual([]);
});
