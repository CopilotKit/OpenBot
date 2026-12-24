import Bowser from "bowser";

/** The kind of device a sign-in came from, for its row's mark. */
export type DeviceKind = "computer" | "phone" | "unknown";

/** What a session's row calls where it signed in, and the kind of device that is. */
export type SessionDevice = { name: string; kind: DeviceKind };

/** Names Bowser gives when it found no browser it knows: a bare "Mozilla/5.0" says nothing. */
const NO_BROWSER = new Set(["", "Mozilla"]);

/**
 * Where a session signed in, in words, from the user agent the API keeps for it (`Session.userAgent`,
 * as the browser or app named itself): "Chrome on macOS", "OpenBot Mobile on iOS", as Claude,
 * ChatGPT and Google name a session by browser and system. Read with Bowser, which the app already
 * uses for a bug report's browser. Nothing is guessed past what the agent says: a session with no
 * agent, or one nothing can be read from, is "Unknown device".
 *
 * OpenBot's own apps name themselves `OpenBot/<version> (<device>; <system>)` (the phone) and
 * `OpenBot/desktop`, which no browser list knows, so they are read here first.
 */
export function sessionDevice(userAgent: string | null): SessionDevice {
  const agent = userAgent?.trim() ?? "";
  if (!agent) return { name: "Unknown device", kind: "unknown" };
  const parsed = Bowser.parse(agent);
  const system = parsed.os.name?.trim() || undefined;
  const phone =
    parsed.platform.type === "mobile" || parsed.platform.type === "tablet";
  const kind: DeviceKind = phone
    ? "phone"
    : parsed.platform.type === "desktop"
      ? "computer"
      : "unknown";
  if (/^OpenBot\/desktop\b/i.test(agent))
    return { name: "OpenBot Desktop", kind: "computer" };
  if (/^OpenBot\//i.test(agent))
    return {
      name: system ? `OpenBot Mobile on ${system}` : "OpenBot Mobile",
      kind: "phone",
    };
  const browser = parsed.browser.name?.trim() ?? "";
  if (NO_BROWSER.has(browser))
    return system
      ? { name: `Browser on ${system}`, kind }
      : { name: "Unknown device", kind: "unknown" };
  return { name: system ? `${browser} on ${system}` : browser, kind };
}
