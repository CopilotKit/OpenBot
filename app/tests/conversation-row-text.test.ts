import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { classes } from "./ui-look-rules";

/*
 * A conversation row's second voice (its time, the "Working" label, the preview line, and a Bots
 * search result's line naming its Bot and where the search was found) stays at the 12px it has
 * always had, on a 16px line: the scale's text-xs. text-sm (14px) made it the title's size, so the
 * row lost its hierarchy.
 */

const source = readFileSync(
  new URL(
    "../src/components/app-sidebar/channel-item-content.tsx",
    import.meta.url,
  ),
  "utf8",
);

test("the time, the Working label, the preview line and a search result's line are 12px", () => {
  const secondary = source
    .split("\n")
    .filter(
      (line) =>
        /text-(success|muted-foreground)/.test(line) &&
        /\btext-xs\b/.test(line),
    );
  expect(secondary).toHaveLength(4);
  for (const line of secondary) {
    const names = classes(line);
    expect(names).toContain("text-xs");
    expect(names).not.toContain("text-sm");
  }
});
