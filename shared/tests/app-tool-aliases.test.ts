import { expect, setDefaultTimeout, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { parse } from "yaml";
import {
  APP_TOOL_ALIASES,
  APP_TOOLS,
  BROKER_ID_PREFIXES,
  type Broker,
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

test("every app tool a shipped skill names resolves on every broker OpenBot connects through", () => {
  const missing = shippedAppTools()
    .filter((one) => {
      const names = APP_TOOLS[one.ref];
      if (!names) return true;
      return (Object.keys(BROKER_ID_PREFIXES) as Broker[]).some(
        (broker) => names[broker].length === 0,
      );
    })
    .map((one) => `${one.file} ${one.slug}: ${one.ref}`);
  expect(missing).toEqual([]);
});

test("a declared tool matches its own ref and each broker's name for it", () => {
  const cases: [string, string, boolean][] = [
    ["google-drive/search_files", "google-drive/search_files", true],
    // Composio's name carries its toolkit, so any server id it was added under.
    [
      "google-drive/search_files",
      "composio-googledrive/GOOGLEDRIVE_FIND_FILE",
      true,
    ],
    ["google-drive/search_files", "srv_8f2c1a/GOOGLEDRIVE_FIND_FILE", true],
    [
      "google-drive/read_file_content",
      "composio-googledrive/GOOGLEDRIVE_DOWNLOAD_FILE",
      true,
    ],
    ["notion/notion-search", "composio-notion/NOTION_SEARCH_NOTION_PAGE", true],
    // Arcade's server id is its toolkit, and its tool name is the rest of the qualified name.
    ["google-drive/search_files", "arcade-GoogleDrive/SearchFiles", true],
    ["google-drive/list_recent_files", "arcade-GoogleDrive/SearchFiles", true],
    ["google-drive/read_file_content", "arcade-GoogleDrive/GetFile", true],
    ["google-drive/get_file_metadata", "arcade-GoogleDrive/GetFile", true],
    ["notion/notion-search", "arcade-Notion/SearchObjects", true],
    ["notion/notion-fetch", "arcade-Notion/GetPageContent", true],
    // Either side may be written in any connector's words.
    [
      "composio-googledrive/GOOGLEDRIVE_FIND_FILE",
      "google-drive/search_files",
      true,
    ],
    [
      "arcade-GoogleDrive/SearchFiles",
      "composio-googledrive/GOOGLEDRIVE_FIND_FILE",
      true,
    ],
    // Another tool of the same app is not this one.
    [
      "google-drive/search_files",
      "composio-googledrive/GOOGLEDRIVE_DELETE_FILE",
      false,
    ],
    [
      "google-drive/search_files",
      "composio-googledrive/GOOGLEDRIVE_DOWNLOAD_FILE",
      false,
    ],
    ["google-drive/search_files", "arcade-GoogleDrive/ShareFile", false],
    ["google-drive/search_files", "arcade-GoogleDrive/GetFile", false],
    // An Arcade name on another toolkit, or off Arcade, is not Drive's.
    ["google-drive/search_files", "arcade-Dropbox/SearchFiles", false],
    ["google-drive/search_files", "other/SearchFiles", false],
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

test("every connector's tool name for a declared tool, from any connector's ref", () => {
  const drive = ["search_files", "GOOGLEDRIVE_FIND_FILE", "SearchFiles"];
  expect(toolNamesOf("google-drive/search_files")).toEqual(drive);
  expect(toolNamesOf("srv_1/GOOGLEDRIVE_FIND_FILE")).toEqual(drive);
  expect(toolNamesOf("acme-wiki/search_pages")).toEqual(["search_pages"]);
});

test("each broker name carries its app: Composio's toolkit prefix, Arcade's toolkit", () => {
  const apps: Record<string, { composio: string; arcade: string }> = {
    "google-drive": { composio: "GOOGLEDRIVE_", arcade: "GoogleDrive." },
    notion: { composio: "NOTION_", arcade: "Notion." },
  };
  for (const [ref, names] of Object.entries(APP_TOOLS)) {
    const app = apps[ref.slice(0, ref.indexOf("/"))];
    expect([ref, app !== undefined]).toEqual([ref, true]);
    for (const name of names.composio)
      expect([ref, name.startsWith(app?.composio ?? "\u0000")]).toEqual([
        ref,
        true,
      ]);
    for (const name of names.arcade)
      expect([ref, name.startsWith(app?.arcade ?? "\u0000")]).toEqual([
        ref,
        true,
      ]);
  }
});

test("the list Composio's names first lived in still reads the same", () => {
  expect(APP_TOOL_ALIASES["google-drive/search_files"]).toEqual([
    "GOOGLEDRIVE_FIND_FILE",
  ]);
});
