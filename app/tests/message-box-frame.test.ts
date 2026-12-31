import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { MESSAGE_BOX_FRAME } from "@/components/channels/composer/frame";

/*
 * The message box (docs/app-guidelines.md, "The look"): a lit hairline and light elevation at rest.
 * Its focus ring appears once the editor contains text.
 */

const classes = MESSAGE_BOX_FRAME.split(/\s+/).filter(Boolean);

describe("the message box's frame", () => {
  test("at rest it has a lit hairline and light elevation", () => {
    expect(classes).toEqual(
      expect.arrayContaining([
        "rounded-xl",
        "border",
        "border-border",
        "border-t-border-lit",
        "bg-card",
      ]),
    );
    const atRest = classes.filter((name) => !name.startsWith("focus-within:"));
    expect(atRest.filter((name) => /^(shadow|ring)-/.test(name))).toEqual([
      "shadow-xs",
    ]);
  });

  test("it glows only while someone is typing in it: focus and text", () => {
    expect(classes).toEqual(
      expect.arrayContaining([
        "focus-within:data-typing:border-ring/60",
        "focus-within:data-typing:ring-2",
        "focus-within:data-typing:ring-ring/25",
      ]),
    );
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
    // Each frame says when there is text in it: both of today's, and the new design's glass box.
    expect(composer.match(/data-typing=\{/g)?.length ?? 0).toBe(3);
  });
});
