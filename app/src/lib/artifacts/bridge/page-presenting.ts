/*
 * PRESENT FILLS THE SCREEN, IN EVERY PAGE. Part of the page runtime (page-runtime.ts), so it runs
 * before any of the page's own code.
 *
 * Reported on OpenBot Cloud on 2026-12-10: a Bot's deck, a page artifact, had a Present button that
 * only switched the page to a presenting layout with CSS. It never asked the browser for full
 * screen, so the slide stayed inside the viewer's frame, under the browser's tabs and address bar.
 * The frame allows full screen (page-frame-policy.ts); the page just never asked.
 *
 * Google Slides, PowerPoint for the web and reveal.js all take the whole screen when a deck is
 * presented, and Escape ends it. So a press on a page's own control that names presenting or full
 * screen ("Present", "Slideshow", "Full screen") puts the page full screen when the page's own code
 * didn't, and a press on one that names leaving it ("Exit presentation", "Exit full screen"), or a
 * second press on the same control, ends it. A page that asks for full screen itself is left alone.
 *
 * When the person leaves full screen the browser's way (Escape, the browser's own control), the
 * browser keeps that Escape from the page, so a deck would stay in its presenting layout in the
 * frame. The page hears an Escape then, as it would have from the person.
 *
 * Where full screen is refused (an iPhone has none for a page, a browser that disallows it), nothing
 * changes: the page's own presenting layout is what the person gets, as before.
 */

type FullscreenDocument = Document & {
  webkitFullscreenElement?: Element | null;
  webkitFullscreenEnabled?: boolean;
  webkitExitFullscreen?: () => Promise<void> | void;
};

type FullscreenElement = Element & {
  webkitRequestFullscreen?: () => Promise<void> | void;
  webkitRequestFullScreen?: () => Promise<void> | void;
};

/** A control's words that name showing the page as a presentation, or full screen. */
const SHOWING =
  /\b(present|presentation|presenting|slide ?show|full ?screen)\b/i;
/** Words that name leaving it, with one of those: "Exit presentation", "Close full screen". */
const LEAVING = /\b(exit|leave|close|end|stop|quit)\b/i;
/** What a person presses. */
const CONTROL =
  'button, [role="button"], a, input[type="button"], input[type="submit"]';

/** A control's accessible name, as near as a page's own markup gives it. */
export function controlName(control: Element): string {
  const label = control.getAttribute("aria-label")?.trim();
  if (label) return label;
  const by = control.getAttribute("aria-labelledby");
  if (by) {
    const named = by
      .split(/\s+/)
      .map((id) => document.getElementById(id)?.textContent ?? "")
      .join(" ")
      .trim();
    if (named) return named.replace(/\s+/g, " ");
  }
  const text =
    control instanceof HTMLInputElement ? control.value : control.textContent;
  return (text || control.getAttribute("title") || "")
    .replace(/\s+/g, " ")
    .trim();
}

/** What a press on a control named `name` asks of full screen, if anything. */
export function presentingAsk(name: string): "show" | "leave" | null {
  if (!SHOWING.test(name)) return null;
  return LEAVING.test(name) ? "leave" : "show";
}

function fullscreenElement(): Element | null {
  const doc = document as FullscreenDocument;
  return doc.fullscreenElement ?? doc.webkitFullscreenElement ?? null;
}

export function installPresenting(): void {
  const doc = document as FullscreenDocument;
  const proto = Element.prototype as FullscreenElement;
  const enabled = doc.fullscreenEnabled ?? doc.webkitFullscreenEnabled ?? false;
  // The browser's own calls, kept before the page's wrapped versions replace them.
  const request =
    proto.requestFullscreen ??
    proto.webkitRequestFullscreen ??
    proto.webkitRequestFullScreen;
  const exit = doc.exitFullscreen ?? doc.webkitExitFullscreen;
  if (!enabled || typeof request !== "function" || typeof exit !== "function")
    return;

  /** The page's own code asked for full screen, or to leave it, since the last press. */
  let pageAsked = false;
  let pageLeft = false;
  /** Full screen this runtime asked for, and the control whose press asked. */
  let ours: Element | null = null;
  /** This runtime is taking the page out of full screen, so the page needs no Escape. */
  let leaving = false;
  /** When the person last pressed Escape themselves. */
  let lastEscape = 0;

  for (const key of [
    "requestFullscreen",
    "webkitRequestFullscreen",
    "webkitRequestFullScreen",
  ] as const) {
    const own = proto[key];
    if (typeof own !== "function") continue;
    proto[key] = function (this: Element, ...args: unknown[]) {
      pageAsked = true;
      return (own as (...rest: unknown[]) => unknown).apply(this, args);
    } as never;
  }
  for (const key of ["exitFullscreen", "webkitExitFullscreen"] as const) {
    const own = doc[key];
    if (typeof own !== "function") continue;
    Object.defineProperty(document, key, {
      configurable: true,
      writable: true,
      value: (...args: unknown[]) => {
        pageLeft = true;
        return (own as (...rest: unknown[]) => unknown).apply(document, args);
      },
    });
  }

  const show = () => {
    try {
      const asked = request.call(document.documentElement) as unknown;
      // Refused (no full screen for a page here): the page's own layout stands.
      if (asked instanceof Promise) asked.catch(() => {});
    } catch {
      // As above.
    }
  };
  const leave = () => {
    leaving = true;
    try {
      const asked = exit.call(document) as unknown;
      if (asked instanceof Promise) asked.catch(() => {});
    } catch {
      leaving = false;
    }
  };

  window.addEventListener(
    "keydown",
    (event) => {
      if (event.isTrusted && event.key === "Escape") lastEscape = Date.now();
    },
    true,
  );

  // Heard first, in the capture phase, so the name is the one the person pressed: a deck's Present
  // often renames itself "Exit presentation" as it starts.
  window.addEventListener(
    "click",
    (event) => {
      if (!event.isTrusted) return;
      const target = event.target;
      const control =
        target instanceof Element ? target.closest(CONTROL) : null;
      if (!control) return;
      const ask = presentingAsk(controlName(control));
      if (!ask) return;
      pageAsked = false;
      pageLeft = false;
      // After the page's own handlers have run, still inside the person's press (a browser gives
      // full screen only to a page the person has just used).
      setTimeout(() => {
        if (pageAsked || pageLeft) {
          ours = null;
          return;
        }
        const full = fullscreenElement();
        if (ask === "leave" || (full && ours === control)) {
          if (full && ours) leave();
          return;
        }
        if (full) return;
        ours = control;
        show();
      }, 0);
    },
    true,
  );

  const changed = () => {
    if (fullscreenElement() || !ours) return;
    ours = null;
    const byUs = leaving;
    leaving = false;
    // The person left full screen the browser's way, which keeps their Escape from the page: the
    // page hears it, so a deck leaves its presenting layout too.
    if (byUs || pageLeft || Date.now() - lastEscape < 500) return;
    const target = document.activeElement ?? document.body;
    for (const type of ["keydown", "keyup"]) {
      const press = new KeyboardEvent(type, {
        key: "Escape",
        code: "Escape",
        bubbles: true,
        cancelable: true,
      });
      // What older pages read instead of `key`.
      Object.defineProperty(press, "keyCode", { value: 27 });
      Object.defineProperty(press, "which", { value: 27 });
      target?.dispatchEvent(press);
    }
  };
  document.addEventListener("fullscreenchange", changed);
  document.addEventListener("webkitfullscreenchange", changed);
}
