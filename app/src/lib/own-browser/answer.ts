import { REFUSAL_MARKER } from "@/lib/plugins/tool-result";

/**
 * The tools a Bot used the person's own signed-in browser with, through OpenBot Recorder, in
 * OpenBot's own namespace (shared/tests/own-tool-namespace.test.ts).
 *
 * @deprecated David, 8 Dec 2026: OpenBot is doing nothing more with the browser Recorder extension,
 * and no Bot is offered these tools any more. Kept only so a conversation that already holds one of
 * these calls still draws it. Never build on it.
 */
export const OWN_BROWSER_TOOLS = [
  "openbot_own_browser_open",
  "openbot_own_browser_read",
  "openbot_own_browser_click",
  "openbot_own_browser_type",
] as const;
export type OwnBrowserTool = (typeof OWN_BROWSER_TOOLS)[number];

/** A page the person's browser answered with: what the card shows of it. */
export type OwnBrowserPage = {
  tabId: number;
  url: string;
  title: string;
  truncated: boolean;
};

/**
 * What one of these calls answered, read from its stored result: the page, a refusal with its
 * reason, or nothing known yet.
 *
 * THE ANSWER IS WRITTEN FOR THE BOT. The server answers with the page as JSON (`pageAnswer`: tabId,
 * url, title, text, elements), or a refusal starting with "Refused." and a sentence it reads. The
 * card shows the page's title and address, never its text, which is the person's own and already
 * on their screen.
 */
export function readOwnBrowserAnswer(
  result: unknown,
):
  | { kind: "page"; page: OwnBrowserPage }
  | { kind: "refused"; reason: string }
  | { kind: "other"; text: string }
  | null {
  if (result === undefined || result === null) return null;
  const text = typeof result === "string" ? result : JSON.stringify(result);
  if (text.startsWith(REFUSAL_MARKER))
    return {
      kind: "refused",
      reason: text.slice(REFUSAL_MARKER.length).trim(),
    };
  let parsed: unknown = result;
  if (typeof result === "string") {
    try {
      parsed = JSON.parse(result);
    } catch {
      return { kind: "other", text };
    }
  }
  if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
    const page = parsed as Record<string, unknown>;
    if (typeof page.url === "string" && typeof page.tabId === "number")
      return {
        kind: "page",
        page: {
          tabId: page.tabId,
          url: page.url,
          title: typeof page.title === "string" ? page.title.trim() : "",
          truncated: page.truncated === true,
        },
      };
  }
  return { kind: "other", text };
}

/** A page's address as a person reads it: its host and path, without the scheme or a lone slash. */
export function readableAddress(url: string): { host: string; path: string } {
  try {
    const parsed = new URL(url);
    const path = `${parsed.pathname}${parsed.search}`;
    return { host: parsed.host, path: path === "/" ? "" : path };
  } catch {
    return { host: url, path: "" };
  }
}
