import { expect, setDefaultTimeout, test } from "bun:test";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";

// It reads a directory tree: 5x its slowest test, at least 15 s, not bun's default 5 s (scripts/test-timeouts.ts).
setDefaultTimeout(15_000);

/*
 * EVERY CONNECTOR MARK GOES THROUGH `PluginLogo`, AND ON A BOT'S SCREENS THROUGH ITS ONE TILE
 * (`ConnectorTile`).
 *
 * Found on staging: a Bot's Plugins page drew "E" and "F" where the service's mark belonged, and on
 * Admin > Connectors the letter rows didn't line up with the rows that had a mark. Each screen had
 * handed PluginLogo only the server's logo, in a box of its own size. Then Browse drew the broker's
 * logo as its own `<img>`, and four screens passed PluginLogo no name or key, so none of them found
 * the mark the app ships for the service.
 *
 * The compiler holds most of it now: PluginLogo takes the name and the key as required props, and
 * the pieces a screen once picked its own mark from (the Notion and Drive marks, the initial) are
 * no longer exported. This holds the rest:
 *
 * - no screen anywhere draws a logo as a raw `<img>` (only PluginLogo does, and it is the one place
 *   that knows the order: the server's logo, the shipped mark, the caller's fallback, the initial,
 *   and a white tile under a loaded logo in dark mode);
 * - a Bot's screens, New Bot and a connector's own page draw a mark only in `ConnectorTile`, so
 *   every mark sits centred in one box and every name starts in the same place.
 */

const SRC = join(import.meta.dir, "../src");

function files(path: string): string[] {
  const full = join(SRC, path);
  if (statSync(full).isFile()) return [full];
  return readdirSync(full).flatMap((name) => files(join(path, name)));
}

/** The places that draw a connector for a Bot, New Bot, and a connector's own page. */
const HELD = [
  "components/agents/new-bot-sheet.tsx",
  "components/bot-settings",
  "components/bots",
  "components/connections/connector-access.tsx",
];

test("a Bot's screens draw a connector's mark only through ConnectorTile", () => {
  const straight = HELD.flatMap(files)
    .filter((file) => file.endsWith(".tsx"))
    .filter((file) => /<PluginLogo\b/.test(readFileSync(file, "utf8")))
    .map((file) => relative(SRC, file));
  expect(straight).toEqual([]);
});

/** PluginLogo's own file: the one `<img>` a logo is drawn with. */
const LOGO_HOME = "components/plugins/plugin-logo.tsx";

/**
 * Each `<img ... />` element in a file, attributes and all: up to its `/>`, never past another tag's
 * `<` (an attribute's arrow function has a `>` of its own).
 */
function images(source: string): string[] {
  return [...source.matchAll(/<img\b[^<]*?\/>/g)].map((match) => match[0]);
}

/** The code of a file without its comments, so a comment that says "logo" is not code that draws one. */
function code(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "");
}

/**
 * A raw `<img>` that draws a logo: one whose element names a logo or a bundled brand mark, or any
 * `<img>` in a file whose code handles a `logo` (Browse's mark drew `src={shown}`, picked from its
 * `logo` prop a line above).
 */
function rawLogos(source: string): string[] {
  const drawn = images(source);
  if (/\blogo\b/.test(code(source))) return drawn;
  return drawn.filter((element) => /logo|brands\/|brand_?mark/i.test(element));
}

test("no screen draws a connector's logo as a raw <img>", () => {
  const raw = files(".")
    .filter((file) => file.endsWith(".tsx"))
    .filter((file) => relative(SRC, file) !== LOGO_HOME)
    .flatMap((file) =>
      rawLogos(readFileSync(file, "utf8")).map(
        (element) => `${relative(SRC, file)}: ${element.slice(0, 80)}`,
      ),
    );
  expect(raw).toEqual([]);
});

// The rule itself, on the mark that slipped through: Browse's own `<img>` of the broker's logo.
test("the raw-logo rule finds a logo drawn as an <img>", () => {
  const browse = `export function DirectoryMark({ logo, name }: { logo: string | null; name: string }) {
    const shown = logo && failedUrl !== logo ? logo : null;
    // A picture of the vendor.
    return <ItemMedia><img alt="" src={shown} onError={() => setFailedUrl(shown)} /></ItemMedia>;
  }`;
  expect(rawLogos(browse)).toHaveLength(1);
  expect(rawLogos(`<img alt="" src={app.logo ?? undefined} />`)).toHaveLength(
    1,
  );
  // A picture that isn't a logo, in a file whose comment says the word, is left alone.
  expect(
    rawLogos(`// Its logo does, on hover.
    <img alt={name} src={address} />`),
  ).toEqual([]);
});
