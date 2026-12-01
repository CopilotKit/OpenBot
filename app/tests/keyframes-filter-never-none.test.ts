import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

/*
 * NO ANIMATION IN THE APP'S STYLESHEET TAKES A FILTER TO `none`.
 *
 * Home's rise (`home-rise` in styles.css) went from `blur(4px)` to `filter: none`, with a transform
 * beside it. WebKit on Linux (WPE, the engine the WebKit browser tests run in) crashed its web
 * process now and then while it ran: a null pointer in its compositor thread as it painted the
 * layers, the same address every time. On CI it failed first-message-thinking's and
 * home-holds-still's home tests in WebKit about one run in four. With the rise's last keyframe at
 * `blur(0)` instead, which draws the same, eight runs of first-message-thinking at once crashed
 * WebKit no more, round after round, where they had crashed it two to four times a round.
 *
 * So an animation that blurs (or filters in any way) ends on the same filter at its resting value,
 * never on `none`.
 */

const css = readFileSync(
  join(import.meta.dir, "..", "src", "styles.css"),
  "utf8",
);

/** Every `@keyframes` block in the stylesheet: its name and its body. */
function keyframes(source: string): { name: string; body: string }[] {
  const found: { name: string; body: string }[] = [];
  const start = /@keyframes\s+([\w-]+)\s*\{/g;
  for (let match = start.exec(source); match; match = start.exec(source)) {
    let depth = 1;
    let at = start.lastIndex;
    while (depth > 0 && at < source.length) {
      if (source[at] === "{") depth += 1;
      if (source[at] === "}") depth -= 1;
      at += 1;
    }
    found.push({
      name: match[1] ?? "",
      body: source.slice(start.lastIndex, at - 1),
    });
    start.lastIndex = at;
  }
  return found;
}

/** The `filter` values a keyframes block sets, in order. */
function filters(body: string): string[] {
  return [...body.matchAll(/(?<![-\w])filter\s*:\s*([^;}]+)/g)].map((match) =>
    (match[1] ?? "").trim(),
  );
}

describe("the stylesheet's animations", () => {
  test("are read: home's rise is among them, and it blurs", () => {
    const rise = keyframes(css).find(({ name }) => name === "home-rise");
    expect(rise).toBeDefined();
    expect(filters(rise?.body ?? "")).toContain("blur(4px)");
  });

  test("never take a filter to none", () => {
    const toNone = keyframes(css)
      .filter(({ body }) => filters(body).includes("none"))
      .map(({ name }) => name);
    expect(toNone).toEqual([]);
  });

  test("home's rise ends its blur at blur(0)", () => {
    const rise = keyframes(css).find(({ name }) => name === "home-rise");
    expect(filters(rise?.body ?? "")).toEqual(["blur(4px)", "blur(0)"]);
  });
});
