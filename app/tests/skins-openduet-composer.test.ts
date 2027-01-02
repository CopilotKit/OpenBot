import { expect, setDefaultTimeout, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";

// It reads a directory tree, which grows with the repository (scripts/test-timeouts.ts).
setDefaultTimeout(15_000);

/*
 * Found live: in OpenDuet's 430px column a conversation's composer ran flush to the screen's edges,
 * its focus ring on the edge, where OpenDuet floats it inset. The skin insets the column OpenBot
 * marks with the `composer-column` hook; this holds the two sides of that hook together, so a
 * change to either one fails here rather than silently putting the composer back on the edge.
 */

const read = (path: string) =>
  readFileSync(new URL(path, import.meta.url), "utf8");

test("OpenBot marks a conversation's composer column with its hook", () => {
  /*
   * The column is drawn once, for a conversation with one Bot and for a group. It holds the box
   * itself, or the box on the glass it shares with the decision dock (`MessageBoxDock`).
   */
  const columns = read("../src/components/channels/conversation-columns.tsx");
  expect(columns).toMatch(
    /export function ComposerColumn[\s\S]*?<div\s[^>]*data-slot="composer-column"[^>]*>[\s\S]*?\{children\}(?:<\/MessageBoxDock>)?\s*<\/div>/,
  );
  // The column may take a class of its own (the new design's shared conversation gives it one): the
  // hook is the column's, whatever it is given.
  for (const file of ["conversation-view.tsx", "group-chat.tsx"])
    expect(read(`../src/components/channels/${file}`)).toMatch(
      /<ComposerColumn\b[^>]*>[\s\S]*?<Composer\b[\s\S]*?<\/ComposerColumn>/,
    );
});

test("the OpenDuet skin insets that column, by the hook and only inside its frame", () => {
  const css = read("../src/skins/openduet/skin.css").replace(/\s+/g, " ");
  const rule = css.match(
    /\[data-skin="openduet"\]:not\(\[data-redesign\]\) \[data-openduet-frame\] \[data-slot="composer-column"\] \{([^}]*)\}/,
  );
  expect(rule?.[1]).toContain("padding-inline: 12px");
  expect(css).not.toMatch(/\.px-0/);
});

/*
 * Found in review: the skin found OpenBot's controls by their accessible names, so rewording a
 * label for a screen reader silently broke the skin. No selector in the skin, in its stylesheet or
 * its code, may reach OpenBot's markup by an aria-label; it uses the data-slot hooks.
 */
test("no selector in the OpenDuet skin targets an aria-label", () => {
  const folder = new URL("../src/skins/openduet/", import.meta.url);
  const offenders = readdirSync(folder)
    .filter((name) => /\.(css|ts|tsx)$/.test(name))
    .flatMap((name) =>
      [
        ...readFileSync(new URL(name, folder), "utf8").matchAll(
          /\[aria-label[~|^$*]?=/g,
        ),
      ].map(() => name),
    );
  expect(offenders).toEqual([]);
});
