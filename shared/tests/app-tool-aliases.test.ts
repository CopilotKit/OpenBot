import { expect, setDefaultTimeout, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { parse } from "yaml";
import {
  APP_TOOL_ALIASES,
  isDeclaredTool,
  toolNamesOf,
} from "../app-tool-aliases";

// It reads a directory tree, which grows with the repository (scripts/test-timeouts.ts).
setDefaultTimeout(15_000);

/*
 * A skill OpenBot ships works whichever connector provides its app.
 *
 * "Find a document" named `google-drive/search_files` and loaded nothing for anybody whose Google
 * Drive came through Composio (`GOOGLEDRIVE_FIND_FILE`, on a server id of the deployment's choosing).
 * Every app tool a shipped skill names is held here to an entry in APP_TOOL_ALIASES, so the next one
 * a package adds can't ship working on one connector only.
 */

const EXAMPLES = join(import.meta.dir, "..", "..", "examples");

/** Every `serverId/toolName` a shipped skill declares, research roles aside. */
function shippedAppTools(): { file: string; slug: string; ref: string }[] {
  const found: { file: string; slug: string; ref: string }[] = [];
  for (const dir of readdirSync(EXAMPLES, { withFileTypes: true })) {
    if (!dir.isDirectory()) continue;
    const file = join(EXAMPLES, dir.name, "skills.yaml");
    let text: string;
    try {
      text = readFileSync(file, "utf8");
    } catch {
      continue;
    }
    const parsed = parse(text) as {
      skills?: { slug: string; tools?: string[] }[];
    };
    for (const skill of parsed.skills ?? [])
      for (const ref of skill.tools ?? [])
        if (!ref.startsWith("@"))
          found.push({
            file: `${dir.name}/skills.yaml`,
            slug: skill.slug,
            ref,
          });
  }
  return found;
}

test("the scan reads the shipped skills, find-a-document's Drive tools among them", () => {
  const refs = shippedAppTools();
  expect(
    refs.some(
      (one) =>
        one.slug === "find-a-document" &&
        one.ref === "google-drive/search_files",
    ),
  ).toBe(true);
});

test("every app tool a shipped skill names resolves on every connector we know for its app", () => {
  const missing = shippedAppTools()
    .filter((one) => !Object.hasOwn(APP_TOOL_ALIASES, one.ref))
    .map((one) => `${one.file} ${one.slug}: ${one.ref}`);
  expect(missing).toEqual([]);
});

test("a declared tool matches its own ref and Composio's name for it, on any server id", () => {
  const cases: [string, string, boolean][] = [
    ["google-drive/search_files", "google-drive/search_files", true],
    ["google-drive/search_files", "googledrive/GOOGLEDRIVE_FIND_FILE", true],
    ["google-drive/search_files", "srv_8f2c1a/GOOGLEDRIVE_FIND_FILE", true],
    ["google-drive/read_file_content", "drive/GOOGLEDRIVE_DOWNLOAD_FILE", true],
    ["notion/notion-search", "notion-composio/NOTION_SEARCH_NOTION_PAGE", true],
    // Either side may be written in either connector's words.
    ["googledrive/GOOGLEDRIVE_FIND_FILE", "google-drive/search_files", true],
    // Another tool of the same app is not this one.
    ["google-drive/search_files", "googledrive/GOOGLEDRIVE_DELETE_FILE", false],
    [
      "google-drive/search_files",
      "googledrive/GOOGLEDRIVE_DOWNLOAD_FILE",
      false,
    ],
    // The same short name on some other server is not Google Drive's.
    ["google-drive/search_files", "acme-wiki/search_files", false],
    // A ref nobody aliased matches only itself.
    ["acme-wiki/search_pages", "acme-wiki/search_pages", true],
    ["acme-wiki/search_pages", "other/search_pages", false],
  ];
  for (const [declared, held, expected] of cases)
    expect([declared, held, isDeclaredTool(declared, held)]).toEqual([
      declared,
      held,
      expected,
    ]);
});

test("every connector's name for a declared tool, from either connector's ref", () => {
  expect(toolNamesOf("google-drive/search_files")).toEqual([
    "search_files",
    "GOOGLEDRIVE_FIND_FILE",
  ]);
  expect(toolNamesOf("srv_1/GOOGLEDRIVE_FIND_FILE")).toEqual([
    "search_files",
    "GOOGLEDRIVE_FIND_FILE",
  ]);
  expect(toolNamesOf("acme-wiki/search_pages")).toEqual(["search_pages"]);
});

test("each alias carries its app's toolkit, so its name alone says which app it is", () => {
  const toolkit: Record<string, string> = {
    "google-drive": "GOOGLEDRIVE_",
    notion: "NOTION_",
  };
  for (const [ref, aliases] of Object.entries(APP_TOOL_ALIASES)) {
    const prefix = toolkit[ref.slice(0, ref.indexOf("/"))];
    expect(prefix).toBeDefined();
    for (const alias of aliases)
      expect([ref, alias.startsWith(prefix ?? "\u0000")]).toEqual([ref, true]);
  }
});
