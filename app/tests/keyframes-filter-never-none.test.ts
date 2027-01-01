import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { stylesheet } from "./page-style";

// It reads a directory tree, which grows with the repository (scripts/test-timeouts.ts).
setDefaultTimeout(15_000);

/*
 * NO ANIMATION THE APP SHIPS TAKES A FILTER TO OR FROM `none`.
 *
 * Home's rise (`home-rise` in styles.css) went from `blur(4px)` to `filter: none`, with a transform
 * beside it. WebKit on Linux (WPE, the engine the WebKit browser tests run in) crashed its web
 * process now and then while it ran: a null pointer in its compositor thread as it painted the
 * layers, the same address every time. On CI it failed first-message-thinking's and
 * home-holds-still's home tests in WebKit about one run in four. With the rise's last keyframe at
 * `blur(0)` instead, which draws the same, eight runs of first-message-thinking at once crashed
 * WebKit no more, round after round, where they had crashed it two to four times a round.
 *
 * The same was left in the animation every menu, select, popover, dialog and tooltip opens and
 * closes with: tw-animate-css's `enter` and `exit`, imported, not written in styles.css, which this
 * read only styles.css and so never saw. They write a filter at one end only, so the other end is
 * the element's own, `none`. Under the WebKit job's load WebKit crashed as a menu opened: three
 * times in a row as Help opened in the account menu (desktop-versions), and on the audit log as Add
 * filter's menus opened (organization-unavailable-chat), where it also stalled the page long enough
 * that the menu's words never showed.
 *
 * So this reads the stylesheet as browsers get it, Tailwind's build of styles.css for every class
 * the app's source names, imports and all, and holds every animation that filters to it: the filter
 * is written at its first keyframe and its last, and neither is `none`.
 */

/** The app's stylesheet as Tailwind builds it for every class the app's source names (page-style.ts). */
const built = (): Promise<string> => stylesheet();

/** The block after `at` (the index just past its `{`), up to its matching `}`. */
function block(source: string, at: number): string {
  let depth = 1;
  let end = at;
  while (depth > 0 && end < source.length) {
    if (source[end] === "{") depth += 1;
    if (source[end] === "}") depth -= 1;
    end += 1;
  }
  return source.slice(at, end - 1);
}

/**
 * Every `@keyframes` in `source` by name. Where a name is written more than once, the last is the
 * one a browser uses, as here.
 */
function keyframes(source: string): Map<string, string> {
  const found = new Map<string, string>();
  const start = /@keyframes\s+([\w-]+)\s*\{/g;
  for (let match = start.exec(source); match; match = start.exec(source))
    found.set(match[1] ?? "", block(source, start.lastIndex));
  return found;
}

/** Each keyframe of a `@keyframes` body: where it is (0 to 1, each of its selectors) and its filter. */
function frames(body: string): { at: number[]; filter: string | undefined }[] {
  const list: { at: number[]; filter: string | undefined }[] = [];
  const selector = /([^{}]+)\{/g;
  for (let match = selector.exec(body); match; match = selector.exec(body)) {
    const inside = block(body, selector.lastIndex);
    selector.lastIndex += inside.length + 1;
    const at = (match[1] ?? "").split(",").map((one) => {
      const name = one.trim();
      if (name === "from") return 0;
      if (name === "to") return 1;
      return Number.parseFloat(name) / 100;
    });
    const filter = inside
      .match(/(?<![-\w])filter\s*:\s*([^;}]+)/)?.[1]
      ?.replace(/\s+/g, " ")
      .trim();
    list.push({ at, filter });
  }
  return list;
}

/** Where an animation's filter is left to the element's own, or taken to `none`; nothing when sound. */
function filterFault(body: string): string | null {
  const all = frames(body);
  const filtered = all.filter((frame) => frame.filter !== undefined);
  if (filtered.length === 0) return null;
  if (filtered.some((frame) => frame.filter === "none")) return "to none";
  const at = (offset: number) =>
    filtered.some((frame) => frame.at.includes(offset));
  if (!at(0)) return "first keyframe left to the element's own filter";
  if (!at(1)) return "last keyframe left to the element's own filter";
  return null;
}

const css = await built();
const animations = keyframes(css);

describe("the animations the app ships", () => {
  test("are read: home's rise and the menus' enter and exit are among them, and each blurs", () => {
    for (const name of ["home-rise", "enter", "exit"]) {
      const body = animations.get(name) ?? "";
      expect(
        frames(body).some((frame) => frame.filter?.startsWith("blur(")),
      ).toBe(true);
    }
  });

  test("never take a filter to or from none, nor leave one end to the element's own", () => {
    const faults = [...animations]
      .map(([name, body]) => [name, filterFault(body)] as const)
      .filter(([, fault]) => fault !== null);
    expect(faults).toEqual([]);
  });

  test("home's rise ends its blur at blur(0)", () => {
    expect(
      frames(animations.get("home-rise") ?? "").map((frame) => frame.filter),
    ).toEqual(["blur(4px)", "blur(0)"]);
  });

  test("a menu's enter and exit blur between blur(0) and the blur asked for", () => {
    expect(
      frames(animations.get("enter") ?? "").map((frame) => frame.filter),
    ).toEqual(["blur(var(--tw-enter-blur, 0))", "blur(0)"]);
    expect(
      frames(animations.get("exit") ?? "").map((frame) => frame.filter),
    ).toEqual(["blur(0)", "blur(var(--tw-exit-blur, 0))"]);
  });
});
