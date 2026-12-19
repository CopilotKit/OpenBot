import { DEFAULT_THEME } from "@/components/artifacts/kinds/designs";
import { resolveThemeVariables } from "@/components/artifacts/kinds/theme-colors";
import {
  capabilities as appCapabilities,
  CapabilityError,
  type CapabilityRegistry,
  methodOf,
} from "./capabilities";
import {
  type CallMessage,
  connect,
  type HostMessage,
  LIMITS,
  MESSAGE_VERSION,
  pageMessage,
  safeTokenValue,
  THEME_TOKENS,
  type Theme,
  type ThemeToken,
} from "./protocol";

/*
 * THE BRIDGE'S HOST: OpenBot's side of one artifact frame.
 *
 * On the frame's first load it makes a MessageChannel and posts `connect` to the frame's window
 * with the page's end of it, then listens on its own end only. It never adds a window `message`
 * listener, so nothing another frame or window posts reaches it, whatever it claims or carries.
 * Every message on the port is checked against protocol.ts and dropped when it fails.
 *
 * A second load of the frame is the page navigating itself away from what OpenBot served: the
 * channel is closed for good and the viewer told, as an error. A viewer that changes the frame's
 * address itself (another version) makes a new frame and a new host.
 */

/** An error to show under the artifact: one its code threw, or the page leaving itself. */
export type BridgeError = {
  kind: "page" | "navigated";
  message: string;
  stack?: string;
};

export type BridgeHostOptions = {
  iframe: HTMLIFrameElement;
  artifactId: string;
  version: number | null;
  /** The capabilities the page may call. The app's own registry unless a viewer passes another. */
  registry?: CapabilityRegistry;
  onError: (error: BridgeError) => void;
  onResize: (height: number) => void;
  /** Open a link the page followed. Web addresses in a new tab by default. */
  onOpenLink?: (url: string) => void;
  onReady?: () => void;
  /** The theme to pass in. OpenBot's own, read from the document, in the default design, by default. */
  getTheme?: () => Theme;
};

export type BridgeHost = {
  /** Close the channel, end every call still running, and stop following the theme. */
  destroy(): void;
  /** Send the theme again now. */
  pushTheme(): void;
  /** Tell the page something a capability heard (protocol.ts, `event`), whoever listens there. */
  emit(capability: string, event: string, data: unknown): void;
  /** How many messages from the page were dropped as not the protocol's. */
  dropped(): number;
};

/** A link out of an artifact, opened in a new tab with no way back into OpenBot. */
export function openLinkInNewTab(url: string): void {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return;
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return;
  window.open(parsed.href, "_blank", "noopener,noreferrer");
}

/**
 * Whether the person is acting on the page now: a click or a key in the last moment, in OpenBot's
 * page or in a frame of it (a browser passes the frame's activation up to every page above it, HTML
 * "activation notification"). True where the browser can't say (no `navigator.userActivation`, before
 * Safari 16.4), so links still open there.
 */
export function personIsActing(
  activation: { isActive: boolean } | undefined = (
    navigator as Navigator & { userActivation?: { isActive: boolean } }
  ).userActivation,
): boolean {
  return activation === undefined || activation.isActive;
}

/** OpenBot's theme as the document draws it now: its mode and every token's value. */
export function documentTheme(
  root: HTMLElement = document.documentElement,
): Theme {
  const style = getComputedStyle(root);
  const tokens: Partial<Record<ThemeToken, string>> = {};
  for (const token of THEME_TOKENS) {
    const value = style.getPropertyValue(`--${token}`).trim();
    if (safeTokenValue(value)) tokens[token] = value;
  }
  return {
    mode: root.classList.contains("dark") ? "dark" : "light",
    tokens,
  };
}

/**
 * The theme a page artifact is given: OpenBot's as the document draws it, with the default artifact
 * design ("Ink and blue", shared/artifacts/default-design.ts) over it, as a deck, a dashboard or a
 * document nobody themed is drawn. A page has no theme of its own to set; one that wants other
 * colours sets them in its own CSS, which comes after these.
 */
export function pageTheme(root: HTMLElement = document.documentElement): Theme {
  const theme = documentTheme(root);
  const overlay = resolveThemeVariables(DEFAULT_THEME, theme.mode);
  for (const token of THEME_TOKENS) {
    const value = overlay[`--${token}`];
    if (value && safeTokenValue(value)) theme.tokens[token] = value;
  }
  return theme;
}

/** How long `args` is as JSON, or Infinity when it can't be written as JSON at all. */
function jsonLength(value: unknown): number {
  try {
    return JSON.stringify(value)?.length ?? 0;
  } catch {
    return Number.POSITIVE_INFINITY;
  }
}

function describe(error: unknown): string {
  return error instanceof Error && error.message
    ? error.message.slice(0, LIMITS.message)
    : "The call failed.";
}

export function createBridgeHost(options: BridgeHostOptions): BridgeHost {
  const {
    iframe,
    artifactId,
    version,
    registry = appCapabilities,
    onError,
    onResize,
    onOpenLink = openLinkInNewTab,
    onReady,
    getTheme = () => pageTheme(),
  } = options;

  let port: MessagePort | null = null;
  let loads = 0;
  let destroyed = false;
  let dropped = 0;
  const running = new Map<string, AbortController>();

  function post(message: HostMessage) {
    if (!port || destroyed) return;
    port.postMessage(message);
  }

  function pushTheme() {
    if (!port || destroyed) return;
    const theme = getTheme();
    const tokens: Partial<Record<ThemeToken, string>> = {};
    for (const token of THEME_TOKENS) {
      const value = theme.tokens[token];
      if (typeof value === "string" && safeTokenValue(value))
        tokens[token] = value;
    }
    post({ v: MESSAGE_VERSION, type: "theme", mode: theme.mode, tokens });
  }

  function fail(id: string, code: string, message: string) {
    post({
      v: MESSAGE_VERSION,
      type: "result",
      id,
      ok: false,
      error: { code, message },
    });
  }

  async function call(message: CallMessage) {
    const { id } = message;
    if (running.has(id)) return fail(id, "invalid", "That call is running.");
    if (running.size >= LIMITS.pendingCalls)
      return fail(id, "failed", "Too many calls at once.");
    const method = methodOf(registry.get(message.capability), message.method);
    if (!method)
      return fail(id, "unavailable", "OpenBot doesn't offer that here.");
    if (jsonLength(message.args) > LIMITS.args)
      return fail(id, "invalid", "The arguments are too big.");
    const args = method.args.safeParse(message.args);
    if (!args.success)
      return fail(id, "invalid", "The arguments aren't what it takes.");
    const controller = new AbortController();
    running.set(id, controller);
    try {
      const value = await method.run(args.data, {
        artifactId,
        version,
        signal: controller.signal,
        chunk: (piece) => {
          if (controller.signal.aborted) return;
          try {
            post({ v: MESSAGE_VERSION, type: "chunk", id, chunk: piece });
          } catch {
            // A piece the browser can't copy is dropped; the call's result still goes.
          }
        },
      });
      if (controller.signal.aborted) return;
      try {
        post({ v: MESSAGE_VERSION, type: "result", id, ok: true, value });
      } catch {
        fail(id, "failed", "The answer couldn't be sent to the page.");
      }
    } catch (error) {
      if (!controller.signal.aborted)
        fail(
          id,
          error instanceof CapabilityError ? error.code : "failed",
          describe(error),
        );
    } finally {
      running.delete(id);
    }
  }

  function receive(event: MessageEvent) {
    if (destroyed) return;
    const parsed = pageMessage.safeParse(event.data);
    if (!parsed.success) {
      dropped += 1;
      return;
    }
    const message = parsed.data;
    switch (message.type) {
      case "ready":
        onReady?.();
        return;
      case "resize":
        onResize(Math.round(message.height));
        return;
      case "error":
        onError({
          kind: "page",
          message: message.message,
          ...(message.stack !== undefined ? { stack: message.stack } : {}),
        });
        return;
      case "openLink":
        // Only for a person's click or key in the page. A page's script alone opens nothing:
        // on OpenBot Desktop a link goes straight to the person's browser, with no blocker of
        // pop-ups in between, so a page that asked as it loaded sent them there unasked.
        if (!personIsActing()) {
          dropped += 1;
          return;
        }
        onOpenLink(message.url);
        return;
      case "call":
        void call(message);
        return;
      case "cancel":
        // The page stopped waiting: the call ends, and no result is sent for it.
        running.get(message.id)?.abort();
        return;
    }
  }

  function onLoad() {
    if (destroyed) return;
    loads += 1;
    if (loads > 1) {
      destroy();
      onError({
        kind: "navigated",
        message: "The artifact's page left itself, so OpenBot stopped it.",
      });
      return;
    }
    const target = iframe.contentWindow;
    if (!target) return;
    const channel = new MessageChannel();
    port = channel.port1;
    port.onmessage = receive;
    port.onmessageerror = () => {
      dropped += 1;
    };
    // The frame's origin is opaque, so "*": what makes this safe is that only this frame's window
    // is posted to, and everything after goes over the port it alone was given.
    target.postMessage(connect(), "*", [channel.port2]);
    pushTheme();
  }
  iframe.addEventListener("load", onLoad);

  const observer = new MutationObserver(() => pushTheme());
  observer.observe(document.documentElement, {
    attributes: true,
    attributeFilter: ["class", "style", "data-skin"],
  });

  function destroy() {
    if (destroyed) return;
    destroyed = true;
    iframe.removeEventListener("load", onLoad);
    observer.disconnect();
    for (const controller of running.values()) controller.abort();
    running.clear();
    if (port) {
      port.onmessage = null;
      port.close();
    }
    port = null;
  }

  function emit(capability: string, event: string, data: unknown) {
    try {
      post({ v: MESSAGE_VERSION, type: "event", capability, event, data });
    } catch {
      // An event the browser can't copy is a hint missed; the page reads again on its own.
    }
  }

  return { destroy, pushTheme, emit, dropped: () => dropped };
}
