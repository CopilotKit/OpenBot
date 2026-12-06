import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { STRIP_FACES } from "../src/components/app-sidebar/section-strip";
import { isNavigationLink, NAVIGATION } from "../src/lib/navigation";
import { CONVERSATIONS, type SectionId } from "../src/lib/sections";

/*
 * The strip's open sections (components/app-sidebar/section-strip.tsx). Reported from dogfooding:
 * Artifacts stayed an outline when it was open while every other open section was filled, and the
 * open Routines' clock was cut flat along its top and left.
 *
 * The clock was cut by its own mask. A filled face cuts its marks (the clock's hands) out of the
 * fill with a mask, and the mask sat on the group that moves the face into place. A mask on a moved
 * group is laid out in that group's units, so it started exactly where the face does and shaved its
 * edge, and it moved the marks a second time.
 */

const PRIMARY = NAVIGATION.filter(isNavigationLink)
  .filter((item) => item.section === "primary")
  .map((item) => item.id);

describe("the strip's faces", () => {
  test("every section on the strip has a filled face for when it is open", () => {
    const sections: SectionId[] = [CONVERSATIONS, ...PRIMARY];
    const missing = sections.filter(
      (id) => STRIP_FACES[id]?.openIcon === undefined,
    );
    expect(missing).toEqual([]);
  });

  test("no open face lays its mask out on a moved group", () => {
    const moved = Object.entries(STRIP_FACES).flatMap(([id, faces]) => {
      const OpenIcon = faces?.openIcon;
      if (!OpenIcon) return [];
      const svg = renderToStaticMarkup(<OpenIcon />);
      const masked = [...svg.matchAll(/<[a-z]+\b[^>]*\bmask="url\([^>]*>/g)];
      return masked
        .filter(([element]) => /\btransform="/.test(element))
        .map(() => id);
    });
    expect(moved).toEqual([]);
  });
});
