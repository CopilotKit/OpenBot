import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { MESSAGE_BOX_FRAME } from "@/components/channels/composer/frame";

/*
 * The message box (docs/app-guidelines.md, "The look", rule 8): at rest a card with a hairline ring
 * and the softest shadow, glowing in the focus color only while someone types in it. It is the one
 * thing in the app that glows.
 */

const classes = MESSAGE_BOX_FRAME.split(/\s+/).filter(Boolean);

describe("the message box's frame", () => {
  test("at rest it is a card with a hairline ring of the line color and the softest shadow", () => {
    expect(classes).toEqual(
      expect.arrayContaining(["rounded-xl", "bg-card", "border"]),
    );
    const atRest = classes.filter((name) => !name.startsWith("focus-within:"));
    // The ring is a line like any other, at the one strength every line has.
    expect(
      atRest.filter((name) => /^(shadow|ring|border)-/.test(name)),
    ).toEqual(["border-transparent", "shadow-xs", "ring-1", "ring-border"]);
    // No opacity of its own on the resting shadow: the glow's shadow color is multiplied by it.
    expect(atRest.some((name) => /^shadow-.*\//.test(name))).toBe(false);
  });

  test("it glows only while someone is typing in it: focus and text", () => {
    // The glow as it was drawn before the resting ring came: exactly these, nothing added.
    expect(classes.filter((name) => name.startsWith("focus-within:"))).toEqual([
      "focus-within:data-typing:border-ring/60",
      "focus-within:data-typing:ring-4",
      "focus-within:data-typing:ring-ring/15",
      "focus-within:data-typing:shadow-lg",
      "focus-within:data-typing:shadow-ring/20",
    ]);
    // Focus alone does not glow: a conversation keeps the box focused from the moment it opens.
    const focusOnly = classes.filter(
      (name) =>
        name.startsWith("focus-within:") &&
        !name.startsWith("focus-within:data-typing:"),
    );
    expect(focusOnly).toEqual([]);
  });

  test("the glow eases in, and not at all with reduced motion", () => {
    expect(classes).toEqual(
      expect.arrayContaining([
        "transition-[border-color,box-shadow]",
        "duration-150",
        "motion-reduce:transition-none",
      ]),
    );
  });

  test("both of the composer's frames use it", () => {
    const composer = readFileSync(
      new URL(
        "../src/components/channels/composer/composer.tsx",
        import.meta.url,
      ),
      "utf8",
    );
    expect(
      composer.match(/MESSAGE_BOX_FRAME/g)?.length ?? 0,
    ).toBeGreaterThanOrEqual(3);
    expect(composer).not.toContain("rounded-2xl");
    // Each frame says when there is text in it.
    expect(composer.match(/data-typing=\{/g)?.length ?? 0).toBe(2);
  });
});
