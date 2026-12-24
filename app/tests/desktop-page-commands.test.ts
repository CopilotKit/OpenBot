import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

// It reads a directory tree, which grows with the repository (scripts/test-timeouts.ts).
setDefaultTimeout(15_000);

/**
 * EVERY CALL THE APP'S PAGE MAKES TO OPENBOT DESKTOP IS ONE THE REAL DESKTOP ANSWERS IT.
 *
 * In OpenBot Desktop the app's page asks the shell through Tauri: `invokeDesktop("status")` is the
 * command `plugin:openbot-desktop|status`. Tauri answers it only when the shell registers the
 * command (`generate_handler!` in desktop/src-tauri/src/desktop_page.rs) and grants the page its
 * permission (`openbot-desktop:allow-status`, in `PERMISSIONS`, which `allow_app_page` in main.rs
 * grants the page's own origin and nothing else). A call the app makes that the shell lacks is
 * refused on a person's Mac or PC at the moment they use it, and nothing before then says so.
 *
 * Nothing in CI held the app's calls to the real shell. The Workbench's fake shell
 * (desktop/src/fakeNative/pageRegistry.test.ts) checks them against its own list, which it holds
 * to `generate_handler!`, but the Workbench's tests are a dev tool's and run in no CI. #2720 added a
 * call in app/src and that test went red where nobody ran it. This reads the real shell's source
 * instead, and runs in the suite, on every change to the app or the shell and in every merge group.
 *
 * The page's calls to Tauri's own plugins go through the same gate: each is granted to the page in
 * `allow_app_page`, or is one the app makes knowing it may be refused and has a way round
 * (`BEST_EFFORT`, each with where its way round is).
 */

const ROOT = join(import.meta.dir, "..", "..");
const APP_SRC = join(ROOT, "app", "src");
const GENERATED = join(APP_SRC, "lib", "api", "generated");
const PAGE_RS = join(ROOT, "desktop", "src-tauri", "src", "desktop_page.rs");
const MAIN_RS = join(ROOT, "desktop", "src-tauri", "src", "main.rs");
const SHIM_JS = join(ROOT, "desktop", "src-tauri", "src", "outside-links.js");
const PAGE_PLUGIN = "plugin:openbot-desktop";

/**
 * Calls to Tauri's own plugins that the shell does not grant the page, on purpose, each with its way
 * round when refused. `allow_app_page` grants the page window dragging, Settings' commands and
 * notifications, "and nothing more": `core:event` would let the page hear every event the shell
 * sends its window.
 */
const BEST_EFFORT: Record<string, string> = {
  // Whether the Desktop window is in front: the DOM's own focus and blur say the same.
  "plugin:event|listen": "app/src/lib/desktop/window-attention.ts",
  "plugin:event|unlisten": "app/src/lib/desktop/window-attention.ts",
};

function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return path === GENERATED ? [] : sources(path);
    return /\.tsx?$/.test(entry.name) && !/\.test\./.test(entry.name)
      ? [path]
      : [];
  });
}

/** A call's name, with any type arguments between it and its first argument. */
const GENERIC = String.raw`\s*(?:<[^>]*(?:<[^>]*>[^>]*)*>)?\s*\(\s*"([a-z_]+)"`;

/** Every `plugin:<name>|<command>` the app's own code asks the shell for, with a file that asks. */
function appCalls(): Map<string, string> {
  const calls = new Map<string, string>();
  const add = (call: string, file: string) => {
    if (!calls.has(call)) calls.set(call, file.slice(ROOT.length + 1));
  };
  for (const file of sources(APP_SRC)) {
    const text = readFileSync(file, "utf8");
    for (const match of text.matchAll(
      new RegExp(String.raw`\binvokeDesktop${GENERIC}`, "gs"),
    ))
      add(`${PAGE_PLUGIN}|${match[1]}`, file);
    // The AI connection's own helper names the page's commands the same way.
    if (file.endsWith(join("lib", "ai-connection", "desktop.ts")))
      for (const match of text.matchAll(
        new RegExp(String.raw`\bdesktop${GENERIC}`, "gs"),
      ))
        add(`${PAGE_PLUGIN}|${match[1]}`, file);
    // `${PLUGIN}|command`, where the file names the plugin in a constant.
    const plugin = /const PLUGIN = "(plugin:[a-z-]+)"/.exec(text)?.[1];
    if (plugin)
      for (const match of text.matchAll(/\$\{PLUGIN\}\|([a-z_]+)/g))
        add(`${plugin}|${match[1]}`, file);
    for (const match of text.matchAll(/"(plugin:[a-z-]+\|[a-z_]+)"/g))
      add(match[1] as string, file);
  }
  // The window's own shim runs in the page too, and asks as the page: a `mailto:` link, another
  // address on this computer. Tauri's link scripts asked for `plugin:shell|open` and
  // `plugin:opener|open_url` from this page with nothing granted, and the link did nothing.
  const shim = readFileSync(SHIM_JS, "utf8");
  for (const match of shim.matchAll(/"(plugin:[a-z-]+\|[a-z_]+)"/g))
    add(match[1] as string, SHIM_JS);
  return calls;
}

const pageRs = readFileSync(PAGE_RS, "utf8");
const mainRs = readFileSync(MAIN_RS, "utf8");

/** The commands the shell registers for the page: `generate_handler![…]` in desktop_page.rs. */
function registered(): Set<string> {
  const start = pageRs.indexOf("generate_handler![");
  expect(start).toBeGreaterThanOrEqual(0);
  const body = pageRs.slice(
    start + "generate_handler![".length,
    pageRs.indexOf("]", start),
  );
  return new Set(body.split(/[\s,]+/).filter(Boolean));
}

/** The permissions the shell grants the page's own origin: `allow_app_page` and what it chains. */
function granted(): Set<string> {
  const quoted = (text: string) =>
    [...text.matchAll(/"([a-z-]+:[a-z-]+)"/g)].map(
      (match) => match[1] as string,
    );
  const list = (source: string, name: string) => {
    const start = source.indexOf(`const ${name}:`);
    expect(start).toBeGreaterThanOrEqual(0);
    return quoted(source.slice(start, source.indexOf("];", start)));
  };
  const start = mainRs.indexOf("fn allow_app_page");
  expect(start).toBeGreaterThanOrEqual(0);
  const body = mainRs.slice(start, mainRs.indexOf("\n}\n", start));
  // The chained lists, by name: the page's own commands, its notifications and its links.
  expect(body).toContain("desktop_page::PERMISSIONS");
  expect(body).toContain("APP_PAGE_NOTIFICATIONS");
  expect(body).toContain("APP_PAGE_LINKS");
  return new Set([
    ...[...body.matchAll(/\.permission\("([^"]+)"\)/g)].map(
      (match) => match[1] as string,
    ),
    ...list(pageRs, "PERMISSIONS"),
    ...list(mainRs, "APP_PAGE_NOTIFICATIONS"),
    ...list(mainRs, "APP_PAGE_LINKS"),
  ]);
}

/** The permission a call needs: Tauri's own plugins are `core:<plugin>:allow-<command>`. */
function permissionFor(call: string): string {
  const [plugin, command] = call.replace(/^plugin:/, "").split("|") as [
    string,
    string,
  ];
  const core = ["event", "window", "webview", "app", "path", "menu", "tray"];
  return `${core.includes(plugin) ? `core:${plugin}` : plugin}:allow-${command.replaceAll("_", "-")}`;
}

describe("the app's page asking OpenBot Desktop", () => {
  const calls = appCalls();

  test("finds the page's calls, the way the app makes them", () => {
    // Settings' commands, the update banner, speech, sign-in and the AI connection, at the least.
    expect(
      [...calls.keys()].filter((call) => call.startsWith(`${PAGE_PLUGIN}|`))
        .length,
    ).toBeGreaterThanOrEqual(20);
    for (const call of [
      `${PAGE_PLUGIN}|status`,
      `${PAGE_PLUGIN}|speech_start`,
      "plugin:event|listen",
    ])
      expect([...calls.keys()]).toContain(call);
  });

  test("every Settings command the page calls is one the shell registers and grants it", () => {
    const commands = registered();
    const permissions = granted();
    const missing = [...calls]
      .filter(([call]) => call.startsWith(`${PAGE_PLUGIN}|`))
      .flatMap(([call, file]) => {
        const command = call.slice(PAGE_PLUGIN.length + 1);
        const problems = [
          ...(commands.has(command) ? [] : ["not registered"]),
          ...(permissions.has(permissionFor(call)) ? [] : ["not granted"]),
        ];
        return problems.length
          ? [`${call} (${file}): ${problems.join(", ")}`]
          : [];
      });
    expect(missing).toEqual([]);
  });

  test("every call to Tauri's own plugins is granted to the page, or made knowing it may be refused", () => {
    const permissions = granted();
    const refused = [...calls]
      .filter(([call]) => !call.startsWith(`${PAGE_PLUGIN}|`))
      .filter(([call]) => !permissions.has(permissionFor(call)))
      .filter(([call, file]) => BEST_EFFORT[call] !== file)
      .map(([call, file]) => `${call} (${file})`);
    expect(refused).toEqual([]);
  });

  test("a call made knowing it may be refused is still made, and still refused", () => {
    // So this list never outlives what it excuses: each is still asked for where it says, and the
    // shell still does not grant it. Granted one day, it comes off the list.
    const permissions = granted();
    for (const [call, file] of Object.entries(BEST_EFFORT)) {
      expect({ call, file: calls.get(call) }).toEqual({ call, file });
      expect({ call, granted: permissions.has(permissionFor(call)) }).toEqual({
        call,
        granted: false,
      });
    }
  });
});
