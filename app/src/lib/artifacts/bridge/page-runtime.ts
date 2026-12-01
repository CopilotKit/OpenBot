import {
  BRIDGE_PROTOCOL,
  BRIDGE_TAG,
  capped,
  LIMITS,
  MESSAGE_VERSION,
  safeTokenValue,
  THEME_TOKENS,
} from "./wire";

/*
 * THE BRIDGE'S PAGE RUNTIME: the first script of every artifact page OpenBot serves, bundled on
 * its own into the artifacts kit's runtime.js. It imports nothing but the constants in wire.ts,
 * and runs as it loads.
 *
 * It waits for the one `connect` the host posts, takes it only from the window that framed this
 * page and only once, and from then on talks on the port that came with it: it says it is ready,
 * how tall the page is, every error the page's code throws, and every link the person follows out
 * of it (a sandboxed page can't open one itself). It applies OpenBot's theme as the host sends it,
 * and gives the page `window.openbot` to call the capabilities the host offers. What the page asks
 * for before the host has connected waits, and goes when it does.
 *
 * Nothing that arrives is ever written into the page as markup or run as code. A theme sets the
 * `dark` class and the token values that pass `safeTokenValue`, nothing else.
 */

export type ThemeMode = "light" | "dark";
export type PageTheme = { mode: ThemeMode; tokens: Record<string, string> };

/** What a page's own code can use, as `window.openbot`. */
export type OpenBotPageApi = {
  readonly protocol: typeof BRIDGE_PROTOCOL;
  /** Ask OpenBot to run `capability`'s `method`. Rejects with an Error whose `code` says why. */
  call(capability: string, method: string, args?: unknown): Promise<unknown>;
  /** Open `url` in a new tab, as a link in the page would. Web addresses only. */
  openLink(url: string): void;
  /** OpenBot's theme as last applied. */
  readonly theme: PageTheme;
  /** Hear each new theme. Returns what stops it. */
  onTheme(listener: (theme: PageTheme) => void): () => void;
};

declare global {
  interface Window {
    openbot?: OpenBotPageApi;
  }
}

type Outgoing =
  | { v: 1; type: "ready"; protocol: 1 }
  | { v: 1; type: "resize"; height: number }
  | { v: 1; type: "error"; message: string; stack?: string }
  | { v: 1; type: "openLink"; url: string }
  | {
      v: 1;
      type: "call";
      id: string;
      capability: string;
      method: string;
      args: unknown;
    };

type Pending = {
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
};

const INSTALLED = "__openbotBridgeInstalled";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function describe(reason: unknown): { message: string; stack?: string } {
  if (reason instanceof Error)
    return {
      message: capped(
        `${reason.name ? `${reason.name}: ` : ""}${reason.message}`,
        LIMITS.message,
      ),
      ...(typeof reason.stack === "string"
        ? { stack: capped(reason.stack, LIMITS.stack) }
        : {}),
    };
  let message: string;
  try {
    message = typeof reason === "string" ? reason : JSON.stringify(reason);
  } catch {
    message = String(reason);
  }
  return { message: capped(message ?? String(reason), LIMITS.message) };
}

/** A web address the person meant to leave the page for, or null for one that stays in it. */
function leavingFor(anchor: HTMLAnchorElement): string | null {
  const href = anchor.getAttribute("href");
  if (href === null || href.trim() === "") return null;
  let url: URL;
  try {
    url = new URL(href, document.baseURI);
  } catch {
    return null;
  }
  const target = (anchor.getAttribute("target") ?? "").toLowerCase();
  const here = new URL(location.href);
  // A jump within this page, opened here: the page's own business.
  const samePage =
    url.protocol === here.protocol &&
    url.host === here.host &&
    url.pathname === here.pathname &&
    url.search === here.search;
  if (samePage && url.hash !== "" && (target === "" || target === "_self"))
    return null;
  if (url.protocol === "javascript:") return null;
  return url.href;
}

export function install(): void {
  const scope = window as Window & { [INSTALLED]?: true };
  if (scope[INSTALLED]) return;
  scope[INSTALLED] = true;

  let port: MessagePort | null = null;
  const queue: Outgoing[] = [];
  const pending = new Map<string, Pending>();
  let nextId = 0;
  let lastHeight = -1;
  let theme: PageTheme = {
    mode: document.documentElement.classList.contains("dark")
      ? "dark"
      : "light",
    tokens: {},
  };
  const listeners = new Set<(theme: PageTheme) => void>();
  const allowed = new Set<string>(THEME_TOKENS);

  function send(message: Outgoing) {
    if (!port) {
      // Before the host connects: keep the newest, as a host joining late wants what is current.
      if (message.type === "resize") {
        const earlier = queue.findIndex((queued) => queued.type === "resize");
        if (earlier !== -1) queue.splice(earlier, 1);
      }
      if (queue.length >= LIMITS.queued) queue.shift();
      queue.push(message);
      return;
    }
    try {
      port.postMessage(message);
    } catch (error) {
      // Arguments the browser can't copy: the call fails here, where the page can see why.
      if (message.type === "call") {
        const waiting = pending.get(message.id);
        pending.delete(message.id);
        waiting?.reject(
          Object.assign(new Error(describe(error).message), {
            code: "invalid",
          }),
        );
      }
    }
  }

  /*
   * WHERE THE THEME'S TOKENS GO: a stylesheet of their own, right after this script, not the root
   * element's inline style. The compiler writes the kit's CSS, then this script, then the page's
   * own head, so the theme lands after the kit's token values (and wins over them) and before the
   * page's own CSS (and loses to it). A page with a palette of its own (`--muted`, `--border`,
   * `--accent` are everyday names) keeps it: an inline style on <html> outranks every rule the page
   * writes, and turned its grey text the colour of OpenBot's muted background.
   */
  const here = document.currentScript;
  let themeRule: CSSStyleRule | null = null;
  function themeStyle(): CSSStyleDeclaration | null {
    if (themeRule) return themeRule.style;
    const element = document.createElement("style");
    element.setAttribute("data-openbot-theme", "");
    if (here?.parentNode)
      here.parentNode.insertBefore(element, here.nextSibling);
    else (document.head ?? document.documentElement).prepend(element);
    const sheet = element.sheet;
    if (!sheet) return null;
    themeRule = sheet.cssRules[sheet.insertRule(":root {}", 0)] as CSSStyleRule;
    return themeRule.style;
  }

  function applyTheme(next: PageTheme) {
    const root = document.documentElement;
    root.classList.toggle("dark", next.mode === "dark");
    root.style.setProperty("color-scheme", next.mode);
    const style = themeStyle();
    for (const [token, value] of Object.entries(next.tokens))
      style?.setProperty(`--${token}`, value);
    theme = next;
    for (const listener of listeners) {
      try {
        listener({ mode: next.mode, tokens: { ...next.tokens } });
      } catch (error) {
        report(error);
      }
    }
  }

  /** A theme from the host, kept only as far as it is safe. */
  function readTheme(data: Record<string, unknown>): PageTheme | null {
    if (data.mode !== "light" && data.mode !== "dark") return null;
    if (!isRecord(data.tokens)) return null;
    const tokens: Record<string, string> = {};
    for (const [token, value] of Object.entries(data.tokens))
      if (
        allowed.has(token) &&
        typeof value === "string" &&
        safeTokenValue(value)
      )
        tokens[token] = value;
    return { mode: data.mode, tokens };
  }

  function receive(event: MessageEvent) {
    const data: unknown = event.data;
    if (!isRecord(data) || data.v !== MESSAGE_VERSION) return;
    if (data.type === "theme") {
      const next = readTheme(data);
      if (next) applyTheme(next);
      return;
    }
    if (data.type === "result" && typeof data.id === "string") {
      const waiting = pending.get(data.id);
      if (!waiting) return;
      pending.delete(data.id);
      if (data.ok === true) waiting.resolve(data.value);
      else {
        const failure = isRecord(data.error) ? data.error : {};
        const code = typeof failure.code === "string" ? failure.code : "failed";
        const message =
          typeof failure.message === "string"
            ? failure.message
            : "The call failed.";
        waiting.reject(Object.assign(new Error(message), { code }));
      }
    }
  }

  function onConnect(event: MessageEvent) {
    if (port) return;
    // Only the window that framed this page, and never this page posting to itself.
    if (window.parent === window || event.source !== window.parent) return;
    if (event.ports.length !== 1) return;
    const data: unknown = event.data;
    if (
      !isRecord(data) ||
      data.openbot !== BRIDGE_TAG ||
      data.type !== "connect" ||
      data.protocol !== BRIDGE_PROTOCOL ||
      data.v !== MESSAGE_VERSION
    )
      return;
    window.removeEventListener("message", onConnect);
    port = event.ports[0] ?? null;
    if (!port) return;
    port.onmessage = receive;
    port.postMessage({
      v: MESSAGE_VERSION,
      type: "ready",
      protocol: BRIDGE_PROTOCOL,
    } satisfies Outgoing);
    for (const message of queue.splice(0)) send(message);
    measure();
  }
  window.addEventListener("message", onConnect);

  function report(reason: unknown) {
    send({ v: MESSAGE_VERSION, type: "error", ...describe(reason) });
  }

  window.addEventListener("error", (event: ErrorEvent) => {
    if (event.error !== undefined && event.error !== null) report(event.error);
    else
      send({
        v: MESSAGE_VERSION,
        type: "error",
        message: capped(event.message || "Script error.", LIMITS.message),
      });
  });
  window.addEventListener(
    "unhandledrejection",
    (event: PromiseRejectionEvent) => {
      report(event.reason);
    },
  );

  // The page's height, whenever it changes: the host sizes the frame to it.
  let scheduled = false;
  function measure() {
    scheduled = false;
    const height = Math.min(
      LIMITS.height,
      Math.max(
        0,
        Math.ceil(document.documentElement.getBoundingClientRect().height),
      ),
    );
    if (height === lastHeight) return;
    lastHeight = height;
    send({ v: MESSAGE_VERSION, type: "resize", height });
  }
  function schedule() {
    if (scheduled) return;
    scheduled = true;
    requestAnimationFrame(measure);
  }
  if (typeof ResizeObserver === "function") {
    const observer = new ResizeObserver(schedule);
    observer.observe(document.documentElement);
    const watchBody = () => {
      if (document.body) observer.observe(document.body);
    };
    if (document.body) watchBody();
    else document.addEventListener("DOMContentLoaded", watchBody);
  }
  window.addEventListener("load", schedule);

  function openLink(url: string) {
    if (typeof url !== "string" || url.length > LIMITS.url) return;
    let resolved: string;
    try {
      resolved = new URL(url, document.baseURI).href;
    } catch {
      return;
    }
    send({ v: MESSAGE_VERSION, type: "openLink", url: resolved });
  }

  // A link out of the page goes to the host, which opens it: the sandbox opens none itself.
  function onLink(event: MouseEvent) {
    if (event.defaultPrevented) return;
    if (event.type === "auxclick" && event.button !== 1) return;
    const path = event.composedPath();
    const anchor = path.find(
      (node): node is HTMLAnchorElement =>
        node instanceof HTMLAnchorElement && node.hasAttribute("href"),
    );
    if (!anchor) return;
    const url = leavingFor(anchor);
    if (url === null) return;
    event.preventDefault();
    openLink(url);
  }
  window.addEventListener("click", onLink);
  window.addEventListener("auxclick", onLink);

  // `window.open` can't open anything in the sandbox: it asks the host instead.
  window.open = (url?: string | URL) => {
    if (url !== undefined) openLink(String(url));
    return null;
  };

  const api: OpenBotPageApi = Object.freeze({
    protocol: BRIDGE_PROTOCOL,
    call(capability: string, method: string, args?: unknown) {
      if (
        typeof capability !== "string" ||
        typeof method !== "string" ||
        capability.length === 0 ||
        method.length === 0 ||
        capability.length > LIMITS.name ||
        method.length > LIMITS.name
      )
        return Promise.reject(
          Object.assign(new Error("Name a capability and a method."), {
            code: "invalid",
          }),
        );
      if (pending.size >= LIMITS.pendingCalls)
        return Promise.reject(
          Object.assign(new Error("Too many calls at once."), {
            code: "failed",
          }),
        );
      nextId += 1;
      const id = `c${nextId}`;
      return new Promise<unknown>((resolve, reject) => {
        pending.set(id, { resolve, reject });
        send({
          v: MESSAGE_VERSION,
          type: "call",
          id,
          capability,
          method,
          args: args === undefined ? null : args,
        });
      });
    },
    openLink,
    get theme() {
      return { mode: theme.mode, tokens: { ...theme.tokens } };
    },
    onTheme(listener: (theme: PageTheme) => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  });
  Object.defineProperty(window, "openbot", {
    value: api,
    configurable: false,
    enumerable: true,
    writable: false,
  });
}

if (typeof window !== "undefined" && typeof document !== "undefined") install();
