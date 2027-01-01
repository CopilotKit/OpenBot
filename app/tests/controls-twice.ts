import type { Locator } from "playwright-core";

/** The roles a person acts through, as Playwright's accessibility snapshot names them. */
const CONTROL =
  /^\s*- (button|link|switch|combobox|checkbox|radio|textbox|tab|menuitem)(?: "((?:[^"\\]|\\.)*)")?/;
const ROLES = [
  "button",
  "link",
  "switch",
  "combobox",
  "checkbox",
  "radio",
  "textbox",
  "tab",
  "menuitem",
] as const;

/**
 * What a screen offers twice: two controls with the same role and name, outside any row or in the
 * same row. A panel page that mounts today's section under the design's rows draws its controls
 * again; a skin's bar with its own button beside the same button from the page's head (two "Open
 * computer"s) offers one thing twice. A control in a row of a list acts on that row (each task's Open
 * and Stop), so it is told apart by the row's own words, as a person tells it. Names are compared
 * as a person reads them, so "Open Computer" and "Open computer" are the same control.
 *
 * `within` may match several parts of the screen (a skin's bars and the page's head): what they
 * offer is counted together.
 */
export async function controlsTwice(within: Locator): Promise<string[]> {
  const seen = new Map<string, number>();
  for (const role of ROLES)
    for (const control of await within.getByRole(role).all()) {
      const said = (await control.ariaSnapshot()).split("\n")[0] ?? "";
      const match = said.match(CONTROL);
      if (!match) continue;
      const row = await control.evaluate((one) => {
        const holder = one.parentElement?.closest(
          '[data-task-state], [data-slot="item"], .bot-settings-row, li, tr',
        );
        return holder
          ? (holder.textContent ?? "").replace(one.textContent ?? "", "").trim()
          : "";
      });
      const key = `${match[1]} "${(match[2] ?? "").toLowerCase()}"${row ? ` in "${row}"` : ""}`;
      seen.set(key, (seen.get(key) ?? 0) + 1);
    }
  return [...seen].filter(([, count]) => count > 1).map(([key]) => key);
}
