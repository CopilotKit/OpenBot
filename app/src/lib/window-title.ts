/**
 * THE WINDOW'S TITLE, the one rule every page that names itself in the browser's tab uses: its
 * parts, most specific first, joined with " · " and ending with "OpenBot" ("Organization · Settings
 * · OpenBot").
 *
 * Each part is a name a page declares, never words read back off the screen: a page may draw its
 * title twice (the wide one and a phone's, one hidden), and the screen's text runs the two together
 * ("OrganizationOrganization", staging, Jan 2027). Empty parts are left out, and a part already
 * given is not given again, so no page can put the same name in the tab twice.
 */
export function windowTitle(...parts: (string | null | undefined)[]): string {
  const kept: string[] = [];
  for (const part of [...parts, "OpenBot"]) {
    const name = part?.replace(/\s+/g, " ").trim();
    if (!name) continue;
    if (kept.some((given) => given.toLowerCase() === name.toLowerCase()))
      continue;
    kept.push(name);
  }
  return kept.join(" · ");
}
