import { expect, setDefaultTimeout, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";

// It reads a directory tree: 5x its slowest test, at least 15 s, not bun's default 5 s (scripts/test-timeouts.ts).
setDefaultTimeout(15_000);

/**
 * A TURN THIS BROWSER ASKS FOR IS THE BROWSER'S OWN RUN, WITH ITS TOOLS.
 *
 * The server's send (`sendConversationMessage`) runs a turn headless, as for an app with no window on
 * the run (Slack, the API, OpenBot Mobile). That turn carries none of what this browser offers a Bot:
 * its frontend tools (`askApproval`, `askChoice`, `askForm`, `generateSandboxedUi`) and its generative
 * UI envelope (`forwardedProps.copilotkit.ui`, from which the runtime offers `render_ui` and
 * `read_ui_guide`). In AG-UI the tools a client offers go on the run it sends (`RunAgentInput.tools`).
 *
 * FOUND IN THE 1.5 END-TO-END TEST (candidate 256): the redesign sent New Subthread's first message,
 * and Home's message into a main chat, by that send, so in a subthread a Bot was offered 36 tools to
 * the main chat's 42, and couldn't draw in the canvas or the chat, show an approval card, or ask with
 * choices or a form, for built-in Bots and Bots connected over AG-UI alike.
 *
 * So a screen that opens a conversation to send in it hands the message to that conversation's screen
 * (`openWithMessage`, `sendOnOpen`), which sends it as its own run. The server's send is left to the
 * turns the server runs by design: a group's and a shared conversation's, where several Bots answer
 * in turn (`lib/groups.ts`). A new caller fails here until it is one of those.
 */
const SOURCE = join(import.meta.dir, "..", "src");
// Imported, the one way to call it: a comment that names it is no caller.
const HEADLESS_SEND =
  /import\s*\{[^}]*\bsendConversationMessage\b[^}]*\}\s*from/;
const ALLOWED = new Set(["lib/groups.ts"]);

function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory())
      return entry.name === "generated" ? [] : sources(path);
    return /\.(ts|tsx)$/.test(entry.name) ? [path] : [];
  });
}

test("only a group's or a shared conversation's turns go by the server's headless send", () => {
  const callers = sources(SOURCE)
    .filter((path) => HEADLESS_SEND.test(readFileSync(path, "utf8")))
    .map((path) => relative(SOURCE, path).split("\\").join("/"));
  expect(callers.filter((path) => !ALLOWED.has(path))).toEqual([]);
  // The rule still holds something: groups do send this way.
  expect(callers).toContain("lib/groups.ts");
});
