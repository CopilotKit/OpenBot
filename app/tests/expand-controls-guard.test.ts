import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";

// It reads a directory tree, which grows with the repository (scripts/test-timeouts.ts).
setDefaultTimeout(15_000);

/**
 * Every full-screen or expand control in the app is pressed by a browser test that proves it opens,
 * and every one a Bot's reply can carry still works in a conversation drawn read-only.
 *
 * Reported on 2026-12-10: "view table fullscreen does not work [button does nothing]". Three
 * things each made such a button do nothing, and no test pressed it where it failed:
 *
 * - a conversation drawn read-only held every press in its rows, Full screen and Copy included;
 * - Escape stopped inside a table's full-screen view never reached it, so it never closed by key;
 * - a page artifact's frame named no `allow`, so the browser refused the page's own Full screen.
 *
 * So a new control of this kind fails here until it has a browser test that presses it. The browser
 * tests run in CI's real-browser jobs; this list only says which test answers for which control.
 */
const SRC = join(import.meta.dir, "..", "src");
const TESTS = import.meta.dir;

/** What a control that opens something full screen, or larger in a view of its own, is written with. */
const CONTROL =
  /viewFullscreen|requestFullscreen|IconArrowsMaximize|IconMaximize\b|"Open full screen"|allowfullscreen|"fullscreen/i;

/**
 * Each file that draws one, the browser test that presses it, and the words that test finds the
 * control by.
 */
const PRESSED: Record<string, { test: string; finds: string }> = {
  "lib/markdown-table.tsx": {
    test: "table-export-browser.test.tsx",
    finds: '"View fullscreen"',
  },
  "components/channels/chat-transcript.tsx": {
    test: "generated-image-browser.test.tsx",
    finds: "Open",
  },
  "components/artifacts/kinds/slides.tsx": {
    test: "artifact-kinds-browser.test.tsx",
    finds: "Present",
  },
  "components/artifacts/viewer/artifact-viewer.tsx": {
    test: "artifacts-screens.test.tsx",
    finds: "Open full screen",
  },
  // A page artifact's own Full screen, allowed by how its frame is drawn.
  "components/artifacts/viewer/page-frame-policy.ts": {
    test: "artifact-page-fullscreen-browser.test.ts",
    finds: '"Full screen"',
  },
  // A page's own Present, put full screen by the page runtime when the page itself doesn't.
  "lib/artifacts/bridge/page-presenting.ts": {
    test: "artifact-page-present-browser.test.ts",
    finds: '"Exit presentation"',
  },
  // The computer panel's Expand computer, and a computer request card's View the computer.
  "components/computer/redesign-computer.tsx": {
    test: "computer-redesign-layout.test.tsx",
    finds: '"Expand computer"',
  },
  // The icons themselves, and the route that opens an artifact full screen, draw no control.
  "components/icons/index.tsx": { test: "", finds: "" },
  "components/artifacts/artifact-full-page.tsx": { test: "", finds: "" },
};

function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return sources(path);
    return /\.tsx?$/.test(name) && !/\.test\.tsx?$/.test(name) ? [path] : [];
  });
}

const read = (path: string) => readFileSync(path, "utf8");

describe("full-screen and expand controls", () => {
  const drawing = sources(SRC)
    .filter((path) => CONTROL.test(read(path)))
    .map((path) => relative(SRC, path))
    .filter((path) => !path.startsWith("routes/"));

  test("each file that draws one names the browser test that presses it", () => {
    const unlisted = drawing.filter((path) => !(path in PRESSED));
    expect(unlisted).toEqual([]);
    const unpressed = Object.entries(PRESSED)
      .filter(
        ([, { test: name, finds }]) =>
          name &&
          !(
            existsSync(join(TESTS, name)) &&
            read(join(TESTS, name)).includes(finds)
          ),
      )
      .map(([path]) => path);
    expect(unpressed).toEqual([]);
    // A file that no longer draws one comes off the list.
    expect(
      Object.keys(PRESSED).filter((path) => !drawing.includes(path)),
    ).toEqual([]);
  });

  test("a reply's table controls and a picture's Open are marked view-only, so a read-only conversation lets them through", () => {
    expect(read(join(SRC, "lib/markdown-table.tsx"))).toContain(
      "{...VIEW_ONLY}",
    );
    expect(
      read(join(SRC, "components/channels/attachment-view.tsx")),
    ).toContain("{...VIEW_ONLY}");
    const transcript = read(
      join(SRC, "components/channels/chat-transcript.tsx"),
    );
    const hold = transcript.slice(transcript.indexOf("function holdPress("));
    expect(hold.slice(0, hold.indexOf("\n}\n"))).toContain("isViewOnly(");
  });

  test("a page artifact is framed so its own Full screen is allowed", () => {
    const frame = read(join(SRC, "components/artifacts/viewer/page-frame.tsx"));
    expect(frame).toContain("allow={PAGE_FRAME_ALLOW}");
    expect(frame).toContain("sandbox={PAGE_FRAME_SANDBOX}");
  });
});
