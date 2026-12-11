import { readFileSync } from "node:fs";
import { join } from "node:path";
import { TAURI_OPENER_INIT_SCRIPT } from "./tauriOpenerScript";

/**
 * The scripts OpenBot Desktop's window runs in OpenBot's page, read from the shell's own source, so
 * a test runs the window's rules and not a likeness of them:
 *
 * - the outside-links shim, as `outside_links::page_for` hands it to the page (`connected` when the
 *   page is the relay's, an OpenBot that runs elsewhere);
 * - Tauri's opener plugin's own link script (tauriOpenerScript.ts), for as long as main.rs
 *   lets the plugin put it in every page. Since `opener_without_link_script` it doesn't: that script
 *   sent a Mac's Control-click on a conversation's row to the system browser.
 *
 * In the order the window runs them: a plugin's script at the start of the document, the shim once
 * the page has loaded.
 */
const SHELL = join(import.meta.dir, "../src-tauri/src");

/** Whether main.rs still lets the opener plugin put its link script in every page. */
export function openerLinkScriptInPages(): boolean {
  const main = readFileSync(join(SHELL, "main.rs"), "utf8");
  const without = main.indexOf("fn opener_without_link_script<");
  const disabled =
    without >= 0 &&
    main
      .slice(without, main.indexOf("\n}\n", without))
      .includes(".open_js_links_on_click(false)");
  return !(disabled && main.includes(".plugin(opener_without_link_script())"));
}

export function desktopPageScripts({
  connected,
}: {
  connected: boolean;
}): string[] {
  const shim = readFileSync(join(SHELL, "outside-links.js"), "utf8");
  // No frame policy: these tests frame nothing, and the policy is outside_links.rs's own test.
  const page = `window.__openbotConnected = ${connected};\nwindow.__openbotFrameSources = "";\n${shim}`;
  return openerLinkScriptInPages() ? [TAURI_OPENER_INIT_SCRIPT, page] : [page];
}
