import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { buttonVariants } from "../src/components/ui/button";
import { cn } from "../src/lib/utils";

// cn() decides which of two clashing classes wins. It must know every text size, corner and shadow
// the theme names, or it reads a size as a colour and drops it (a quick reply lost its 13px).

const src = join(import.meta.dir, "..", "src");

/** Every `--<kind>-<name>` the stylesheets give Tailwind's theme, sub-properties left out. */
function themeNames(kind: "text" | "radius" | "shadow"): string[] {
  const names = new Set<string>();
  for (const file of ["theme.css", "redesign.css"]) {
    const css = readFileSync(join(src, file), "utf8");
    for (const block of css.match(/@theme[^{]*\{[^}]*\}/g) ?? []) {
      for (const [, name] of block.matchAll(
        new RegExp(`--${kind}-([a-z0-9\\\\.-]+?):`, "g"),
      )) {
        const plain = name.replaceAll("\\", "");
        if (!plain.includes("--") && !plain.endsWith("-scale"))
          names.add(plain);
      }
    }
  }
  return [...names];
}

describe("cn() knows the theme's names", () => {
  test("a quick reply keeps its 13px and its colour", () => {
    const classes = cn(buttonVariants({ variant: "choice" })).split(" ");
    expect(classes).toContain("text-13");
    expect(classes).toContain("text-bot-choice-ink");
  });

  test("a size and a colour side by side both stay; a later size wins", () => {
    expect(cn("text-12.5 text-bot-signal")).toBe("text-12.5 text-bot-signal");
    expect(cn("text-action text-bot-choice-ink")).toBe(
      "text-action text-bot-choice-ink",
    );
    expect(cn("text-13 text-sm")).toBe("text-sm");
    expect(cn("text-sm text-heading")).toBe("text-heading");
  });

  test("every text size, corner and shadow the theme names", () => {
    const lost = [
      ...themeNames("text").flatMap((name) => {
        const both = cn(`text-${name} text-muted-foreground`);
        const later = cn(`text-${name} text-sm`);
        return both === `text-${name} text-muted-foreground` &&
          later === "text-sm"
          ? []
          : [`text-${name}`];
      }),
      ...themeNames("radius").flatMap((name) =>
        cn(`rounded-md rounded-${name}`) === `rounded-${name}`
          ? []
          : [`rounded-${name}`],
      ),
      ...themeNames("shadow").flatMap((name) => {
        const both = cn(`shadow-${name} shadow-black`);
        const later = cn(`shadow-xs shadow-${name}`);
        return both === `shadow-${name} shadow-black` &&
          later === `shadow-${name}`
          ? []
          : [`shadow-${name}`];
      }),
    ];
    expect(lost).toEqual([]);
  });
});
