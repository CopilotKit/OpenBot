/**
 * Reading a web page without a browser: `openbot_web_fetch`, which every Bot holds.
 *
 * FOUND IN THE HARNESS ROUND'S FINAL MEASUREMENT (16 Dec 2026). Asked to get a release from an address
 * that answers 404, Opus opened 3 pages in its browser, Sonnet 5 and GPT Sol 7 browser steps, where
 * Claude Code made one or two plain fetches. Those runs were 2.0x (Claude) to 5.1x (GPT) slower than
 * Claude Code's. A Bot had no plain way to read a page: its research app's fetch, where one is
 * connected at all, waits behind the tool search, and its instructions sent every page to the browser.
 *
 * WHAT THE LEADERS DO (read 16 Dec 2026). Each keeps reading apart from driving a browser.
 * - Claude Code: WebFetch reads a page and converts it to Markdown, the first 100,000 characters per
 *   call, and a page cut short says so and names the call that reads on (the same URL with an
 *   `offset`); a redirect to another host is handed back instead of followed; pages are kept for 15
 *   minutes (code.claude.com/docs/en/tools-reference, "WebFetch tool behavior").
 * - Claude's API: the `web_fetch` tool returns a page's text, cut at `max_content_tokens`, with an error
 *   code instead of a page when it fails (`url_not_accessible`, `url_not_allowed`, ...), and sends pages
 *   that need JavaScript, clicks or forms to the browser tool
 *   (platform.claude.com/docs/en/agents-and-tools/tool-use/web-fetch-tool).
 * - ChatGPT agent: a text browser for reading and a visual browser for sites built for people to click
 *   through (openai.com/index/introducing-chatgpt-agent).
 * - Gemini: URL context reads the pages named in a request; computer use is for clicking and typing
 *   (ai.google.dev/gemini-api/docs/url-context, ai.google.dev/gemini-api/docs/computer-use).
 * - Cursor: Web Fetch is a tool of its own beside the Browser tool, which opens, clicks and fills in
 *   (cursor.com/docs/agent/tools/browser).
 *
 * NAMED IN OPENBOT'S OWN NAMESPACE, as every tool OpenBot adds is (`own-tool-namespace.test.ts`), so it
 * never clashes with a connected Bot's own `web_fetch`.
 */
export const WEB_FETCH_TOOL = "openbot_web_fetch";

/**
 * How much of a page's text one call answers with, in characters. Claude Code's `web-fetch` helper
 * reads pages of up to about 48,000 characters whole (code.claude.com/docs/en/tools-reference), and
 * this keeps one page under the 50,000 characters past which any tool's answer is set aside with a
 * preview, so a page arrives whole or in windows the Bot pages through with `offset`.
 */
export const WEB_FETCH_WINDOW = 48_000;

/**
 * How each of the tool's own notes to the Bot opens ("this page's text is 85,246 characters long ...
 * call again with offset: 48000"), outside the page's text. Written for the model: a screen that
 * draws the page leaves every paragraph that opens with it out (`withoutWebFetchNotes`).
 */
export const WEB_FETCH_NOTE_OPENING = `[${WEB_FETCH_TOOL} note:`;

/** An answer without the tool's notes to the Bot: only what the page said, and its address and title. */
export function withoutWebFetchNotes(answer: string): string {
  return answer
    .split(/\n{2,}/)
    .filter(
      (paragraph) => !paragraph.trimStart().startsWith(WEB_FETCH_NOTE_OPENING),
    )
    .join("\n\n");
}

/**
 * Whether a run holds the fetch, and so is told to read pages with it and keep the browser for what
 * needs one (`ComputerHolding.fetch` in bot-prompt/computer.ts). A run without it is never pointed at
 * a tool it lacks.
 */
export function holdsWebFetch(tools: readonly { name: string }[]): boolean {
  return tools.some((tool) => tool.name === WEB_FETCH_TOOL);
}

/**
 * What the Bot is told on the tool: what it is for, and what the browser is for instead.
 */
export const WEB_FETCH_TOOL_DESCRIPTION = [
  "Reads a web page or any address that answers with text (an API's JSON, a text, Markdown or XML file) and returns its readable text, with the page's address and title.",
  "Use it to read, look up or check something at a URL: it is fast and needs no browser. HTML comes back as Markdown.",
  `A page longer than ${WEB_FETCH_WINDOW.toLocaleString("en-US")} characters comes back in parts, and the answer says the offset to call again with for the rest.`,
  "Use your browser only to click, fill in a form or sign in, for a page this tool says needs a browser, or when the person asks to see a page in your browser.",
  "It reads public addresses only: no sign-ins, cookies or private networks. If it fails, its answer says what to try next.",
].join(" ");
