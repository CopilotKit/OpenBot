import type { BrowserApiState } from "@openbot/shared/openbot-browser";
import { queryOptions } from "@tanstack/react-query";
import { getPersonBrowser } from "@/lib/api/generated/browsers/browsers";
import { organizationId } from "@/lib/api/request";

export const browserKeys = {
  all: ["browser"] as const,
  state: ["browser", "state"] as const,
};

/** How often the Browser page asks again, the same once a second the computer's control state is read. */
export const BROWSER_POLL_MS = 1000;

/**
 * How often the sidebar asks while the person's browser is closed and nothing records. Opening it from the sidebar
 * asks again at once, so this only catches a browser opened somewhere else (another of the person's OpenBot windows,
 * or the Browser page), or a recording started in a browser OpenBot does not hear from otherwise.
 */
export const BROWSER_CLOSED_POLL_MS = 30_000;

/**
 * How often the sidebar asks while a Record pressed in a Recorder's own toolbar button could put the red dot on the
 * Browser button, and nothing records yet: while the OpenBot browser is open, and with a host-side computer while a
 * Recorder in the person's own everyday browser is connected (`real`). A recording started that way shows within this.
 */
export const BROWSER_READY_POLL_MS = 10_000;

/** Whether a Recorder is recording, starting or stopping: the red dot is on, and moves. */
function recording(state: BrowserApiState): boolean {
  return state.activity !== undefined && state.activity.phase !== "idle";
}

/**
 * How often the sidebar asks, from what it last heard. Every second only while a Recorder records (`activity`), so the
 * menu's elapsed time follows it and Stop takes the dot away at once. Every ten seconds while a recording could start
 * from a Recorder's own toolbar button: the OpenBot browser open, or a Recorder in the person's everyday browser
 * connected (`real`). Rarely otherwise; never where OpenBot cannot run a browser, where there is no button to update.
 * Asking never starts a computer: the server answers a browser whose computer is not running as closed.
 *
 * It used to ask every second for as long as the OpenBot browser was open or a Recorder connected, which on OpenBot
 * Desktop, whose window is never hidden, was every second all day, for a dot that was off.
 */
export function sidebarInterval(
  state: BrowserApiState | undefined,
): number | false {
  if (!state?.available) return false;
  if (recording(state)) return BROWSER_POLL_MS;
  return state.open || state.real?.connected
    ? BROWSER_READY_POLL_MS
    : BROWSER_CLOSED_POLL_MS;
}

/**
 * The signed-in person's own browser: whether OpenBot can run one for them at all (`available`), where it shows
 * (`shows`), whether it is open, its tabs, the Recorder's own report of what it is recording, and what any of the
 * person's Recorders is recording (`activity`).
 *
 * The sidebar reads it to decide whether the Browser button shows, what a click on it does, and whether a recording is
 * running anywhere the person records (`sidebarInterval`); the Browser page passes `poll` and reads it every second while it is open, because the
 * recording's action count and the tabs change in the browser, not here. One key for both, so the button and the page
 * never disagree about whether there is a browser.
 */
export function browserStateQueryOptions(options?: { poll?: boolean }) {
  return queryOptions({
    queryKey: browserKeys.state,
    queryFn: ({ signal }): Promise<BrowserApiState> =>
      getPersonBrowser(organizationId(), "me", {
        signal,
        fallback: "Couldn't load your browser.",
      }),
    refetchInterval: options?.poll
      ? BROWSER_POLL_MS
      : (query) => sidebarInterval(query.state.data),
  });
}
