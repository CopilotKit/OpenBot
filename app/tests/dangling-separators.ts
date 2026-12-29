/**
 * The lines of facts on the page that leave a "·" dangling, for a browser layout test to run in the
 * page (`page.evaluate(danglingSeparators)`). Self-contained, since it runs in the browser.
 *
 * A line of small facts joined by "·" never starts or ends a line with one, and never shows two side by
 * side: every separator in sight has a fact of its own line on its left and on its right. Any "·" drawn
 * as a separator counts, a MetaLine's or one written by hand, so a line built the old way fails too.
 * A MetaLine hides the separator that starts each of its lines outside its box; that one is skipped.
 */
export function danglingSeparators(): string[] {
  const dangling: string[] = [];
  const separators = [...document.querySelectorAll("[aria-hidden]")].filter(
    (element) => element.textContent?.trim() === "·",
  );
  for (const separator of separators) {
    const at = separator.getBoundingClientRect();
    if (at.width === 0 || at.height === 0) continue;
    const metaLine = separator.closest("[data-meta-line]");
    const line = metaLine ?? separator.parentElement;
    if (!line) continue;
    if (metaLine && at.right <= metaLine.getBoundingClientRect().left + 0.5)
      continue;
    // A fact: words (each run of text, wherever it sits) or a picture (an avatar, an icon).
    const rects: DOMRect[] = [];
    const walker = document.createTreeWalker(line, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const text = node.textContent?.trim() ?? "";
      if (text === "" || text === "·") continue;
      const range = document.createRange();
      range.selectNodeContents(node);
      rects.push(...range.getClientRects());
    }
    for (const picture of line.querySelectorAll("svg, img, canvas"))
      rects.push(picture.getBoundingClientRect());
    const facts = rects.filter(
      (rect) => rect.width > 0 && rect.top < at.bottom && rect.bottom > at.top,
    );
    const before = facts.some((rect) => rect.right <= at.left + 0.5);
    const after = facts.some((rect) => rect.left >= at.right - 0.5);
    if (!before || !after) dangling.push(line.textContent?.trim() ?? "");
  }
  return [...new Set(dangling)];
}
