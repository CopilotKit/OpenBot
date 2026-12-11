import { desktopShell, type ShellIpc } from "./shell";

/*
 * WHETHER ANYBODY IS LOOKING AT THIS WINDOW, for the reads that ask the server the same question every second.
 *
 * - `shown`: on screen, and in OpenBot Desktop the window in front.
 * - `unfocused`: OpenBot Desktop is on screen but another app is in front. A browser tab behind another window is
 *   still `shown`: a person reads a page beside the one they type in, and a tab says nothing about which is which.
 * - `hidden`: a tab in the background, or OpenBot Desktop minimised or closed to the menu bar. The web view says so
 *   itself (`document.visibilityState`), in a browser and in the Desktop window alike.
 *
 * The Desktop window says whether it is in front through Tauri's window events, `tauri://focus` and `tauri://blur`
 * (what `onFocusChanged` in @tauri-apps/api listens to), when the shell lets this page listen. The shell grants the
 * app's own page no `core:event` today (desktop/src-tauri/src/main.rs, `allow_app_page`), so the page also reads the
 * DOM's own `focus` and `blur`, which the web view raises when its window gains and loses the front. A `blur` that
 * only moved focus into a frame on this page (an artifact, a sign-in) is not the window going behind:
 * `document.hasFocus()` still answers yes then.
 *
 * A person pressing a key or a pointer anywhere on the page is `activity`: whatever was slowed because nothing moved
 * picks up again.
 */

export type WindowAttention = "shown" | "unfocused" | "hidden";

type Watcher = {
  attention?: (attention: WindowAttention) => void;
  activity?: () => void;
};

const watchers = new Set<Watcher>();
let focused = true;
let current: WindowAttention = "shown";
let stop: (() => void) | undefined;

function read(): WindowAttention {
  if (typeof document === "undefined") return "shown";
  if (document.visibilityState === "hidden") return "hidden";
  return desktopShell() !== null && !focused ? "unfocused" : "shown";
}

/** Tell the watchers when the attention moved, and on every `visibilitychange` (`always`): the page was shown again. */
function update(always = false) {
  const next = read();
  if (next === current && !always) return;
  current = next;
  for (const watcher of [...watchers]) watcher.attention?.(next);
}

const shownAgain = () => update(true);

function active() {
  for (const watcher of [...watchers]) watcher.activity?.();
}

/** The Desktop window's own focus events, when the shell lets this page hear them. Answers how to stop listening. */
function listenToShell(shell: ShellIpc): () => void {
  const label =
    (
      window as {
        __TAURI_INTERNALS__?: {
          metadata?: { currentWindow?: { label?: string } };
        };
      }
    ).__TAURI_INTERNALS__?.metadata?.currentWindow?.label ?? "main";
  let stopped = false;
  const listening: Array<{ event: string; id: number; callback: number }> = [];
  for (const [event, isFocused] of [
    ["tauri://focus", true],
    ["tauri://blur", false],
  ] as const) {
    const callback = shell.transformCallback(() => {
      focused = isFocused;
      update();
    });
    shell
      .invoke("plugin:event|listen", {
        event,
        target: { kind: "Window", label },
        handler: callback,
      })
      .then(
        (id) => {
          if (typeof id !== "number") return;
          if (stopped)
            void shell
              .invoke("plugin:event|unlisten", { event, eventId: id })
              .catch(() => undefined);
          else listening.push({ event, id, callback });
        },
        // Not granted to this page: the DOM's focus and blur say the same.
        () => shell.unregisterCallback?.(callback),
      );
  }
  return () => {
    stopped = true;
    for (const { event, id, callback } of listening.splice(0)) {
      void shell
        .invoke("plugin:event|unlisten", { event, eventId: id })
        .catch(() => undefined);
      shell.unregisterCallback?.(callback);
    }
  };
}

function start(): () => void {
  const onFocus = () => {
    focused = true;
    update();
  };
  const onBlur = () => {
    // Focus that moved into a frame on this page leaves the window in front.
    focused = document.hasFocus();
    update();
  };
  focused = typeof document === "undefined" || document.hasFocus();
  current = read();
  document.addEventListener("visibilitychange", shownAgain);
  window.addEventListener("focus", onFocus);
  window.addEventListener("blur", onBlur);
  document.addEventListener("pointerdown", active, {
    capture: true,
    passive: true,
  });
  document.addEventListener("keydown", active, {
    capture: true,
    passive: true,
  });
  const shell = desktopShell();
  const stopShell = shell ? listenToShell(shell) : undefined;
  return () => {
    document.removeEventListener("visibilitychange", shownAgain);
    window.removeEventListener("focus", onFocus);
    window.removeEventListener("blur", onBlur);
    document.removeEventListener("pointerdown", active, { capture: true });
    document.removeEventListener("keydown", active, { capture: true });
    stopShell?.();
  };
}

/** Whether anybody is looking at this window now. */
export function windowAttention(): WindowAttention {
  return stop ? current : read();
}

/**
 * Be told when the window comes to the front, goes behind or out of sight (`attention`), and when the person presses
 * anything on the page (`activity`). Answers how to stop being told.
 */
export function watchWindowAttention(watcher: Watcher): () => void {
  if (typeof document === "undefined") return () => undefined;
  watchers.add(watcher);
  stop ??= start();
  return () => {
    watchers.delete(watcher);
    if (watchers.size || !stop) return;
    stop();
    stop = undefined;
  };
}
