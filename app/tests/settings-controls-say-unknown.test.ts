import { expect, setDefaultTimeout, test } from "bun:test";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";

setDefaultTimeout(15_000);

/*
 * A SETTINGS CONTROL HELD BACK UNTIL ITS VALUE IS READ SAYS WHY WHILE IT ISN'T. Every switch or menu
 * on a settings screen that can't be pressed until a read answers (`disabled={… !read.data …}`) puts
 * the shared line under it (`<ValueUnknownLine read={read} …/>`, lib/value-unknown.tsx), which speaks
 * whenever the value isn't known: the read failed, waits offline, or is being asked again.
 *
 * WHY A GUARD. The new design's Proactivity row drew a disabled Off switch with nothing beside it
 * while offline: its line waited for `error`, which a paused or retrying read never has. The same
 * shape was on eleven other controls. A new control copying the shape fails here, not on staging.
 */

const APP = join(import.meta.dir, "..");
const SRC = join(APP, "src");

/** The settings screens: wherever a person or an admin changes a saved setting. */
const PLACES = [
  "components/settings",
  "components/settings-frame",
  "components/admin",
  "components/bot-settings",
  "components/bot-profile",
  "components/bot-proactivity",
  "components/checks-across-bots",
  "components/chief-of-staff",
  "components/onboarding",
  "components/imports",
  "components/approvals",
  "skins",
  "routes/_authed/settings",
  "routes/_authed/admin",
];

/** Held back by a read that isn't a setting's value: a button that acts, never a value shown. */
const NOT_A_SETTING: Record<string, readonly string[]> = {
  // Reset's button waits for the plan of what it would clear.
  "components/bot-profile/manage.tsx": ["plan"],
  "components/bot-settings/setup-pages.tsx": ["plan"],
  // Delete account's button waits for what would block it.
  "components/settings/delete-account.tsx": ["deletion"],
};

function sources(dir: string): string[] {
  let found: string[] = [];
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) found = found.concat(sources(path));
    else if (/\.tsx$/.test(name)) found.push(path);
  }
  return found;
}

/** `read` in each `disabled={…}` that waits for `!read.data`. */
function heldBy(source: string): string[] {
  const reads = new Set<string>();
  for (const held of source.matchAll(/disabled=\{([^}]*)\}/g))
    for (const read of held[1].matchAll(/!(\w+)\.data\b(?!\.|\?)/g))
      reads.add(read[1]);
  return [...reads];
}

test("every settings control held back until its value is read says why while it isn't", () => {
  const silent: string[] = [];
  let checked = 0;
  for (const place of PLACES)
    for (const file of sources(join(SRC, place))) {
      const name = relative(SRC, file);
      const source = readFileSync(file, "utf8");
      for (const read of heldBy(source)) {
        if (NOT_A_SETTING[name]?.includes(read)) continue;
        checked += 1;
        const said = new RegExp(
          `<ValueUnknownLine[^>]*read=\\{${read}\\}`,
          "s",
        );
        if (!said.test(source)) silent.push(`${name}: ${read}`);
      }
    }
  expect(silent).toEqual([]);
  // The controls this was written for are still found: the scan still reads what it should.
  expect(checked).toBeGreaterThanOrEqual(6);
});

test("the exceptions still name a read held back in that file", () => {
  for (const [name, reads] of Object.entries(NOT_A_SETTING)) {
    const held = heldBy(readFileSync(join(SRC, name), "utf8"));
    for (const read of reads) expect(held).toContain(read);
  }
});
