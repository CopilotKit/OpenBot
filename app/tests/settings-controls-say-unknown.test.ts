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

/*
 * A SETTINGS SECTION WHOSE READ HASN'T ANSWERED SAYS WHICH WAY. A section that draws nothing until
 * its read answers (`if (read.isPending) return null`, `read.isPending ? null :`, `if (!read.data)
 * return null`) and says something only on `read.error` says nothing at all while the read waits
 * offline or is asked again after a failure: "nothing here" and "couldn't load" look the same. So
 * every such section draws the shared piece for that read in its place (`<NotReadYet read={read}
 * …/>`, lib/value-unknown.tsx): loading after a short delay, or its own "Couldn't load…" line.
 *
 * WHY A GUARD. Found on the new design's settings screens, section after section, after the same
 * fix for the controls: the shape was copied into each new section. A new one fails here.
 */

/** A read drawn as nothing while it has no answer, in the shapes the sections used. */
function silentWhilePending(source: string): string[] {
  const names = [
    ...source.matchAll(/const (\w+) = use(?:Infinite)?Query\(/g),
  ].map((found) => found[1]);
  return names.filter((read) => {
    const shapes = [
      // if (read.isPending) return null;  if (other || read.isPending) return null;
      new RegExp(
        `if \\((?:[^(){};]*\\|\\|\\s*)?${read}\\.isPending\\)\\s*return null`,
      ),
      // if (read.isPending || read.error) return null: silent while it waits, and once it failed.
      new RegExp(
        `if \\(${read}\\.isPending\\s*\\|\\|\\s*${read}\\.(?:error|isError)\\)\\s*return null`,
      ),
      // {read.isPending ? null : …}  {read.isPending || other.isPending ? null : …}
      new RegExp(
        `\\b${read}\\.isPending(?:\\s*\\|\\|[^?;{}()]*)?\\s*\\?\\s*null\\s*:`,
      ),
      // if (!read.data) return null;  if (other || !read.data || …) return null;
      new RegExp(
        `if \\((?:[^(){};]*\\|\\|\\s*)?!${read}\\.data(?:\\s*\\|\\|[^{};]*)?\\)\\s*return null`,
      ),
    ];
    // Says something only once it failed: its failure is drawn somewhere in the file.
    const saysFailure = new RegExp(`\\b${read}\\.(?:error|isError)\\b`);
    return (
      shapes.some((shape) => shape.test(source)) && saysFailure.test(source)
    );
  });
}

/** Drawn as nothing while pending, with a reason: not a section that shows a read. */
const NOT_A_SECTION: Record<string, readonly string[]> = {
  // A skin's frame (its sidebar, menu and computer pane), not a settings section.
  "skins/opendots/computer-pane.tsx": ["agents"],
  "skins/opendots/variant-computer.tsx": ["agents"],
  "skins/opendots/sidebar.tsx": ["agents", "channels"],
  "skins/openfuse/menu-sheet.tsx": ["channels"],
  "skins/openduet/menu-sheet.tsx": ["channels"],
  // A button's read (what pressing it would do), held back with its button.
  "components/settings/delete-account.tsx": ["deletion"],
  "components/bot-profile/manage.tsx": ["plan"],
  "components/bot-settings/setup-pages.tsx": ["plan"],
  // Answered on this computer at once, never waiting for the network; a refusal is an older
  // desktop app, which draws nothing by design.
  "components/settings/coding-agents.tsx": ["sync"],
};

/** Whether `source` draws the shared piece for `read`. */
function saysNotRead(source: string, read: string): boolean {
  return new RegExp(`<NotReadYet[^>]*read=\\{${read}\\}`, "s").test(source);
}

test("every settings section drawn as nothing until its read answers says whether it is loading or couldn't load", () => {
  const silent: string[] = [];
  let checked = 0;
  for (const place of PLACES)
    for (const file of sources(join(SRC, place))) {
      const name = relative(SRC, file);
      const source = readFileSync(file, "utf8");
      if (/\bNotReadYet\b/.test(source)) checked += 1;
      for (const read of silentWhilePending(source)) {
        if (NOT_A_SECTION[name]?.includes(read)) continue;
        if (!saysNotRead(source, read)) silent.push(`${name}: ${read}`);
      }
    }
  expect(silent).toEqual([]);
  // The sections this was written for draw it: the scan still reads what it should.
  expect(checked).toBeGreaterThanOrEqual(20);
});

test("the sections' exceptions still name a read drawn as nothing in that file", () => {
  for (const [name, reads] of Object.entries(NOT_A_SECTION)) {
    const found = silentWhilePending(readFileSync(join(SRC, name), "utf8"));
    for (const read of reads) expect(found).toContain(read);
  }
});

/*
 * A SECTION THAT WAITS FOR THE EDITION SAYS SO. Admin's sections draw one thing in the team edition
 * and another in the personal one, so they wait for the read that says which (`useEdition`). One
 * that drew nothing meanwhile (`if (edition === undefined) return null`) vanished offline without a
 * word, as the Controls sections did. Each such section draws that read (`useEditionRead`).
 */
test("every section that waits for the edition says whether it is loading or couldn't load", () => {
  const silent: string[] = [];
  for (const place of [...PLACES, "components/edition"])
    for (const file of sources(join(SRC, place))) {
      const source = readFileSync(file, "utf8");
      const waits =
        /if \(edition === undefined\) return null/.test(source) ||
        /if \(edition !== "team"[^)]*\) return null/.test(source);
      if (!waits) continue;
      // Nothing at all while it waits, or no line for the edition read where it is drawn in one only.
      if (
        /if \(edition === undefined\) return null/.test(source) ||
        !/read=\{editionRead\}/.test(source)
      )
        silent.push(relative(SRC, file));
    }
  expect(silent).toEqual([]);
});

/*
 * A SUMMARY NEVER DRAWS A STAND-IN AS ITS VALUE. A row that says a value read from the server with a
 * stand-in until it answers (`read.data?.value ?? DEFAULT`) says the stand-in as if it were the
 * value, while the read is on its way, offline or failing: a Bot's Proactivity said its connectors'
 * keys and "Nothing it raised is waiting on you" before they were read, as a bare Off switch says Off.
 * A read drawn that way must be looked at before it is drawn: whether it has answered (`read.data ===
 * undefined`, `read.isPending`), or its state drawn (`NotReadYet`, `ValueUnknownLine`).
 */
function standInsBeforeAnswered(source: string): string[] {
  const names = [
    ...source.matchAll(/const (\w+) = use(?:Infinite)?Query\(/g),
  ].map((found) => found[1]);
  return names.filter((read) => {
    // A stand-in value, not "nothing yet": [], null, undefined, {} and false draw nothing.
    const standIn = new RegExp(
      `\\b${read}\\.data(?:\\?\\.[\\w.?]+(?:\\([^)]*\\))?)*\\s*\\?\\?(?!\\s*(?:\\[\\]|null\\b|undefined\\b|\\{\\}|false\\b))`,
    );
    if (!standIn.test(source)) return false;
    const looked = new RegExp(
      `\\b${read}\\.(?:isPending|isSuccess|isLoading|isError|error|status|fetchStatus|failureCount|isFetched)\\b|\\b${read}\\.data\\s*[!=]==?\\s*undefined|!${read}\\.data\\b|\\(${read}\\)|read=\\{${read}\\}|\\b${read}\\.data\\s*\\?(?![.?])`,
    );
    return !looked.test(source);
  });
}

test("no settings summary draws a stand-in for a value its read hasn't answered", () => {
  const found: string[] = [];
  for (const place of PLACES)
    for (const file of sources(join(SRC, place)))
      for (const read of standInsBeforeAnswered(readFileSync(file, "utf8")))
        found.push(`${relative(SRC, file)}: ${read}`);
  expect(found).toEqual([]);
});

test("the stand-in scan finds the shape it was written for", () => {
  const before = [
    "const chief = useQuery(chiefOfStaffQueryOptions());",
    "const every = chief.data?.chiefOfStaff?.intervalMinutes ?? DEFAULT.intervalMinutes;",
  ].join("\n");
  expect(standInsBeforeAnswered(before)).toEqual(["chief"]);
  expect(
    standInsBeforeAnswered(
      `${before}\nif (chief.data === undefined) return <NotReadYet read={chief} />;`,
    ),
  ).toEqual([]);
  // "Nothing yet" is not a stand-in value.
  expect(
    standInsBeforeAnswered(
      "const list = useQuery(listOptions());\nconst rows = list.data ?? [];",
    ),
  ).toEqual([]);
});
