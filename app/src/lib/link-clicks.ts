/**
 * What a click on a link or a row means, by the platform's own convention.
 *
 * On a Mac, Control-click is the secondary click: it opens the shortcut menu, the same as a
 * right-click, and never follows a link or opens anything (Apple, "Right-click on Mac"). Command-
 * click opens a link in a new tab. Elsewhere, Control-click opens a new tab. Chrome and Safari on a
 * Mac don't even send a click for Control-click, only `contextmenu`; WebKit has sent one in the
 * past, and OpenBot Desktop's Mac window (WKWebView) still does. Treating that click as "open it
 * elsewhere" (the Windows rule) sent a conversation's row to the person's browser at the Desktop
 * relay's address while its menu was open (Craig, OpenBot Desktop 1.2.16), so he couldn't delete it.
 *
 * Every link handler in the app reads a click through here, and `guardSecondaryClicks` makes the
 * Mac's Control-click a secondary click only, for the router, the browser and anything the page
 * runs alike.
 */

type Clicked = Pick<
  MouseEvent,
  "button" | "metaKey" | "ctrlKey" | "shiftKey" | "altKey" | "defaultPrevented"
>;

/** Whether this is a Mac (or an iPhone or iPad, which follow the same keys with a keyboard). */
export function isMacPlatform(): boolean {
  return (
    typeof navigator !== "undefined" &&
    /Mac|iPhone|iPad/.test(navigator.platform)
  );
}

/** A Mac's Control-click: the secondary click, which opens the shortcut menu and nothing else. */
export function isSecondaryClick(event: Clicked): boolean {
  return (
    event.button === 0 && event.ctrlKey && !event.metaKey && isMacPlatform()
  );
}

/**
 * A plain press that follows the link in this window: the primary button, no modifier, and nothing
 * before it took the click. Any modifier means something else (a new tab, a new window, a download,
 * or on a Mac the shortcut menu), which the browser, not the app, decides.
 */
export function isPlainClick(event: Clicked): boolean {
  return !event.defaultPrevented && isUnmodifiedClick(event);
}

/**
 * The primary button with no modifier, whoever took the click: for something that follows a press
 * the router has already handled (the router cancels the click it follows in place), such as the
 * phone's sidebar closing once a link in it was followed.
 */
export function isUnmodifiedClick(event: Clicked): boolean {
  return (
    event.button === 0 &&
    !event.metaKey &&
    !event.ctrlKey &&
    !event.shiftKey &&
    !event.altKey
  );
}

/**
 * On a Mac, a Control-click is a secondary click and nothing more: the click that WebKit sends with
 * it is cancelled before anything on the page sees it, so no link is followed, no row is opened and
 * nothing is handed to another window or the system browser. The shortcut menu still opens, from
 * the `contextmenu` event, which this leaves alone. Installed once, before the app draws; returns
 * a function that takes it away again.
 */
export function guardSecondaryClicks(target: Window = window): () => void {
  const onClick = (event: MouseEvent) => {
    if (!isSecondaryClick(event)) return;
    event.preventDefault();
    event.stopPropagation();
  };
  target.addEventListener("click", onClick, true);
  return () => target.removeEventListener("click", onClick, true);
}
