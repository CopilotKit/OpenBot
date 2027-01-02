/** The part of Tauri's injected IPC this page uses. Present only inside the Desktop window. */
export type ShellIpc = {
  transformCallback: (callback: (message: unknown) => void) => number;
  unregisterCallback?: (id: number) => void;
  invoke: (command: string, args?: Record<string, unknown>) => Promise<unknown>;
};

/**
 * Where this page is, for words that differ by it (shared/unsent-words.ts): OpenBot Desktop's window,
 * or a browser tab.
 */
export function pageSurface(): "desktop" | "browser" {
  return desktopShell() ? "desktop" : "browser";
}

/** The OpenBot Desktop window this page is loaded in, or null in a plain browser. */
export function desktopShell(): ShellIpc | null {
  if (typeof window === "undefined") return null;
  const internals = (window as { __TAURI_INTERNALS__?: Partial<ShellIpc> })
    .__TAURI_INTERNALS__;
  return typeof internals?.invoke === "function" &&
    typeof internals.transformCallback === "function"
    ? (internals as ShellIpc)
    : null;
}
