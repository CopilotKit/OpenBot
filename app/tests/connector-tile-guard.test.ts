import { expect, test } from "bun:test";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";

/*
 * EVERY CONNECTOR MARK ON A BOT'S SCREENS GOES THROUGH THE ONE TILE (`ConnectorTile`).
 *
 * Found on staging: a Bot's Plugins page drew "E" and "F" where the service's mark belonged, and on
 * Admin > Connectors the letter rows didn't line up with the rows that had a mark. Each screen had
 * handed PluginLogo only the server's logo, in a box of its own size. `ConnectorTile` finds the mark
 * bundled for the service where the server has none, and centres every mark in one box, so a screen
 * that draws PluginLogo straight again brings the letter and the ragged names back. This holds the
 * Bot screens and a connector's own page to the tile.
 */

const SRC = join(import.meta.dir, "../src");

/** The places that draw a connector for a Bot, and a connector's own page. */
const HELD = [
  "components/bot-settings",
  "components/bots",
  "components/connections/connector-access.tsx",
];

function files(path: string): string[] {
  const full = join(SRC, path);
  if (statSync(full).isFile()) return [full];
  return readdirSync(full).flatMap((name) => files(join(path, name)));
}

test("a Bot's screens draw a connector's mark only through ConnectorTile", () => {
  const straight = HELD.flatMap(files)
    .filter((file) => file.endsWith(".tsx"))
    .filter((file) =>
      /<PluginLogo\b|<AppInitial\b/.test(readFileSync(file, "utf8")),
    )
    .map((file) => relative(SRC, file));
  expect(straight).toEqual([]);
});
