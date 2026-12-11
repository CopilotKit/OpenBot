import type { Page } from "playwright-core";

/**
 * Every row title or description, or a part of one, whose words are cut: clamped to fewer lines than
 * it holds, or ended with "…". On a settings screen a row says all of itself (`WHOLE_ROWS`), so this
 * is empty there at every width.
 *
 * FOUND AT 390PX (Proactivity 2): Which Bot is your Chief of Staff, Proactivity from all your Bots
 * and the titles of what it closed stopped mid-sentence.
 */
export const cutRowWords = (page: Page): Promise<string[]> =>
  page.evaluate(() =>
    [
      ...document.querySelectorAll<HTMLElement>(
        '[data-slot="item-title"], [data-slot="item-title"] *, [data-slot="item-description"], [data-slot="item-description"] *',
      ),
    ]
      .filter(
        (element) =>
          element.getClientRects().length > 0 &&
          (element.scrollHeight > element.clientHeight + 1 ||
            element.scrollWidth > element.clientWidth + 1),
      )
      .map((element) => (element.textContent ?? "").slice(0, 60)),
  );
