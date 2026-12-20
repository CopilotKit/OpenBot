import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

setDefaultTimeout(15_000);

/*
 * Guard: a link the app hands to somebody else is never written on this window's own address.
 *
 * OpenBot Desktop serves its window from this computer (`http://127.0.0.1:<port>`), so a link built
 * from `window.location` names the person's own computer. A colleague who opened a shared Bot's
 * Copy link (`http://127.0.0.1:63905/channel/new?agent=…`) reached nothing (Travis, OpenBot Desktop
 * connected to OpenBot Cloud), and before that a table's CSV did the same (1.2.14). Every such link
 * goes through lib/public-address.ts, which writes it on the address the server says people open
 * (`appUrl` on `deployment`), and says so where only this computer can open it.
 *
 * So:
 *   - A file that hands a link out (copies to the clipboard, shares, writes a mailto, downloads a
 *     file, or draws a Copy button) never reads the window's address itself.
 *   - No link builder (`…Link(`) falls back to the window's address for its origin.
 */

const REPO = join(import.meta.dir, "../..");

/** Reading the window's own address. */
const WINDOW_ADDRESS =
  /\b(?:window\.)?location\.(?:origin|href|host|hostname)\b|\bdocument\.baseURI\b/;

/** Handing something to the person to pass on. */
const HANDS_OUT =
  /\bcopyText\(|clipboard\.writeText\(|\bShare\.share\(|navigator\.share\(|mailto:|\.download\s*=|<Copy(?:Link)?Button\b/;

/** A link builder whose origin falls back to the window's address. */
const LINK_DEFAULTS_TO_WINDOW =
  /function\s+\w*Link\s*\([^)]*=\s*(?:window\.)?location\.(?:origin|href)/;

/** Code without its comments, so a comment that names `location.origin` isn't counted. */
function code(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
}

function handsOutWindowAddress(source: string): boolean {
  const text = code(source);
  return HANDS_OUT.test(text) && WINDOW_ADDRESS.test(text);
}

function linkDefaultsToWindow(source: string): boolean {
  return LINK_DEFAULTS_TO_WINDOW.test(code(source));
}

/** Files that may read the window's address and still hand something out, each for its reason. */
const ALLOWED = new Map([
  // Where the public address is decided: the one place a link may start from the window's.
  ["app/src/lib/public-address.ts", "decides the public address"],
  // The troubleshooting file names the address the app was opened at as a fact, not a link to open.
  ["app/src/lib/troubleshooting/logs.ts", "a diagnostic, not a link"],
  /*
   * Every Download hands over the file itself (the browser's download, the share sheet on an
   * iPhone, OpenBot Desktop's Downloads), never a link: the window's address only tells the app's
   * own files from another site's.
   */
  ["app/src/lib/downloads.ts", "hands over a file's bytes, not a link"],
]);

function sources(dir: string, skip: string[]): string[] {
  return readdirSync(join(REPO, dir)).flatMap((name) => {
    const path = join(dir, name);
    if (skip.some((each) => path === each || path.startsWith(`${each}/`)))
      return [];
    if (statSync(join(REPO, path)).isDirectory()) return sources(path, skip);
    return /\.tsx?$/.test(name) && !/\.(test|d)\.tsx?$/.test(name)
      ? [path]
      : [];
  });
}

const FILES = sources("app/src", ["app/src/lib/api/generated"]);

describe("the rule", () => {
  test("finds a copied link built on the window's address", () => {
    // The shape of the bug Travis hit, and the shapes beside it.
    for (const each of [
      "const a = window.location.origin + path; copyText(a, navigator.clipboard);",
      "navigator.clipboard.writeText(location.origin + '/x');",
      "const u = new URL(path, window.location.href); navigator.share({ url: u.href });",
      "const l = document.baseURI; return <CopyButton text={l} />;",
      "a.download = 'x.csv'; a.href = location.href;",
    ])
      expect({ each, found: handsOutWindowAddress(each) }).toEqual({
        each,
        found: true,
      });
  });

  test("leaves alone a link from the public address, and a navigation", () => {
    for (const each of [
      "const { href } = useOutsideLink(path); copyText(href, navigator.clipboard);",
      "window.location.href = landed;",
      "// copyText(window.location.origin + '/x')\nconst a = 1;",
    ])
      expect({ each, found: handsOutWindowAddress(each) }).toEqual({
        each,
        found: false,
      });
  });

  test("finds a link builder defaulting to the window's address", () => {
    expect(
      linkDefaultsToWindow(
        "export function teamBotLink(botId: string, origin = window.location.origin) {}",
      ),
    ).toBe(true);
    expect(
      linkDefaultsToWindow(
        "export function teamBotLink(botId: string, origin: string | null) {}",
      ),
    ).toBe(false);
  });
});

describe("every link handed out is on the public address", () => {
  test("no file that hands a link out reads the window's address", () => {
    const found = FILES.filter(
      (file) =>
        !ALLOWED.has(file) &&
        handsOutWindowAddress(readFileSync(join(REPO, file), "utf8")),
    );
    expect(found).toEqual([]);
  });

  test("no link builder falls back to the window's address", () => {
    const found = FILES.filter((file) =>
      linkDefaultsToWindow(readFileSync(join(REPO, file), "utf8")),
    );
    expect(found).toEqual([]);
  });

  test("it reads the files it means to", () => {
    // A path that moved would leave the guard reading nothing.
    expect(FILES).toContain("app/src/components/bot-profile/sharing.tsx");
    expect(FILES).toContain(
      "app/src/components/settings-tools/share-bot-card.tsx",
    );
    expect(FILES).toContain(
      "app/src/components/organizations/sent-invitations-section.tsx",
    );
  });
});
