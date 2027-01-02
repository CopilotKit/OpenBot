/**
 * A line of a conversation that draws nothing takes no room on the phone, whatever kind of line it is.
 *
 * SEEN IN REAL USE on the web app's main chat: after a reload, a finished job's call drew nothing
 * and still kept a gap of its own, a blank of two gaps between the lines around it. The phone's lists
 * space their lines the same way (a gap between every two cells), and a line can draw nothing there
 * too: a Bot's call with no words whose job is done, an event this app doesn't draw, a membership line
 * with no run. So every conversation list draws its lines in `TranscriptCell`, which gives the gap back
 * for a line with no height (src/transcript-rows.ts).
 *
 * Checked two ways: the rule, laid out as a column lays out its cells, over the main chat as it opens
 * again (a done and a partial job's calls drawing nothing among drawn lines); and every conversation
 * list on the phone (an inverted FlatList) draws its cells with that rule, so a new list can't miss it.
 */
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { emptyRowMargin, TRANSCRIPT_GAP } from "../src/transcript-rows";

setDefaultTimeout(15_000);

const MOBILE = join(import.meta.dir, "..");

/** The top of each cell, laid out as a flex column with a gap lays out its children. */
function tops(heights: readonly number[], margins: readonly number[]) {
  const at: number[] = [];
  let y = 0;
  heights.forEach((height, index) => {
    if (index > 0) y += TRANSCRIPT_GAP;
    y += margins[index] ?? 0;
    at.push(y);
    y += height;
  });
  return at;
}

describe("a line that draws nothing", () => {
  // The main chat opened again: asks, acknowledgements, the done and partial jobs' calls (nothing
  // drawn), their reports, and a held job's row.
  const heights = [40, 52, 0, 88, 40, 52, 29, 64, 40, 52, 0, 76, 40, 52, 29];

  test("gives back its gap, so the drawn lines sit as they would without it", () => {
    const margins = heights.map((height) => emptyRowMargin(height));
    const withEmpty = tops(heights, margins);
    const drawnTops = withEmpty.filter((_, index) => heights[index] !== 0);
    const without = tops(
      heights.filter((height) => height !== 0),
      [],
    );
    expect(drawnTops).toEqual(without);
  });

  test("a line not measured yet, or drawn, keeps its place", () => {
    expect(emptyRowMargin(undefined)).toBe(0);
    expect(emptyRowMargin(1)).toBe(0);
    expect(emptyRowMargin(0)).toBe(-TRANSCRIPT_GAP);
  });
});

/** Every source file of the phone app. */
function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    if (name === "node_modules" || name.startsWith(".")) return [];
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return sources(path);
    return name.endsWith(".tsx") ? [path] : [];
  });
}

/** Each `<FlatList ... />` element's props, as written. */
function flatLists(text: string): string[] {
  return [...text.matchAll(/<FlatList\s/g)].map((match) => {
    const end = text.indexOf("/>", match.index);
    return text.slice(match.index, end === -1 ? undefined : end);
  });
}

test("every conversation list on the phone draws its lines in the cell that gives an empty line's gap back", () => {
  const lists = [join(MOBILE, "app"), join(MOBILE, "src")]
    .flatMap(sources)
    .flatMap((path) =>
      flatLists(readFileSync(path, "utf8"))
        // A conversation is drawn bottom up: an inverted list.
        .filter((props) => /\binverted\b/.test(props))
        .map((props) => ({ file: relative(MOBILE, path), props })),
    );
  expect(lists.map((list) => list.file).sort()).toEqual([
    "app/conversation.tsx",
    "src/shared-conversation/shared-conversation.tsx",
  ]);
  for (const { file, props } of lists) {
    expect({
      file,
      cell: /CellRendererComponent=\{TranscriptCell\}/.test(props),
      // The gap is the rule's, never a class the cell can't give back.
      gapClass: /contentContainerClassName="[^"]*\bgap-/.test(props),
    }).toEqual({ file, cell: true, gapClass: false });
  }
});
