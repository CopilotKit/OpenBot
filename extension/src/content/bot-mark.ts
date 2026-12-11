/**
 * The mark on every page a Bot uses in the person's own browser: "<Bot> is using this tab", with Stop. It hangs from the
 * middle of the top edge of the tab's top frame, drawn in OpenBot's colours (notice.ts), light or dark as the browser is.
 *
 * Injected by the service worker (background/bot-browser) into each page of a tab it opened for a Bot, after the page
 * loads and before every task, as `bot-mark.js`. It runs in the Recorder's ISOLATED world: the page's scripts can't see
 * its globals, can't reach inside its closed shadow root, and can't press Stop (only a trusted click counts). Like the
 * recording mark (indicator.ts), the page can't hide it: what shows it is set `!important` from inside its shadow root,
 * and it is put back if the page removes it.
 *
 * Stop sends `bot.mark.stop`: the service worker ends that conversation's use of the browser and takes the mark away.
 */
import { declarations, NOTICE_TOKENS, RADIUS } from "./notice";

export const BOT_MARK_TAG = "openbot-bot-mark";

export const BOT_MARK_WORDS = {
  using: (botName: string) => `${botName} is using this tab`,
  stop: "Stop",
  stopping: "Stopping…",
} as const;

const STYLE = `
:host {
  all: initial !important;
  display: block !important;
  position: fixed !important;
  top: 0 !important;
  left: 0 !important;
  width: 0 !important;
  height: 0 !important;
  overflow: visible !important;
  visibility: visible !important;
  opacity: 1 !important;
  transform: none !important;
  filter: none !important;
  clip-path: none !important;
  mask: none !important;
  pointer-events: auto !important;
  z-index: 2147483647 !important;
  --radius: ${RADIUS};
  ${declarations(NOTICE_TOKENS.light)}
}
@media (prefers-color-scheme: dark) {
  :host { ${declarations(NOTICE_TOKENS.dark)} }
}
.mark {
  position: fixed;
  top: 0;
  left: 50vw;
  transform: translateX(-50%);
  box-sizing: border-box;
  display: flex;
  align-items: center;
  gap: 8px;
  max-width: calc(100vw - 32px);
  height: 30px;
  padding: 0 3px 0 12px;
  border: 1px solid var(--border);
  border-top: none;
  border-radius: 0 0 calc(var(--radius) * 1.2) calc(var(--radius) * 1.2);
  background: var(--card);
  color: var(--card-foreground);
  box-shadow: 0 4px 12px oklch(0 0 0 / 12%), 0 1px 3px oklch(0 0 0 / 8%);
  font-family: "Figtree Variable", Figtree, ui-sans-serif, system-ui, -apple-system, "Segoe UI", Roboto, sans-serif;
  font-size: 13px;
  line-height: 1;
  white-space: nowrap;
}
.dot { flex: none; width: 8px; height: 8px; border-radius: 50%; background: var(--primary); }
@media (prefers-reduced-motion: no-preference) {
  .dot { animation: pulse 2s ease-in-out infinite; }
}
@keyframes pulse { 50% { opacity: 0.4; } }
.label { flex: 0 1 auto; min-width: 0; overflow: hidden; text-overflow: ellipsis; font-weight: 500; }
button {
  box-sizing: border-box;
  flex: none;
  height: 22px;
  padding: 0 10px;
  border: 1px solid var(--border);
  border-radius: calc(var(--radius) * 0.8);
  background: transparent;
  color: var(--foreground);
  font: inherit;
  font-size: 12px;
  font-weight: 500;
  cursor: pointer;
  outline: none;
}
button:hover { background: var(--secondary); }
button:disabled { opacity: 0.5; cursor: default; }
button:focus-visible { border-color: var(--ring); box-shadow: 0 0 0 3px color-mix(in oklch, var(--ring) 50%, transparent); }
`;

type MarkHandle = { show(botName: string): void; remove(): void };

/** Draws the mark; `stop` is called on the person's trusted click on Stop. Exported for the mark's own page test. */
export function showBotMark(options: {
  botName: string;
  stop(): void;
  isTrusted?: (event: Event) => boolean;
}): MarkHandle & { host: HTMLElement; root: ShadowRoot } {
  const trusted = options.isTrusted ?? ((event: Event) => event.isTrusted);
  const host = document.createElement(BOT_MARK_TAG);
  host.setAttribute("data-copilotkit-ignore", "");
  const root = host.attachShadow({
    mode: import.meta.env.RECORDER_VARIANT === "e2e" ? "open" : "closed",
  });
  const style = document.createElement("style");
  style.textContent = STYLE;
  const mark = document.createElement("div");
  mark.className = "mark";
  mark.setAttribute("role", "status");
  const dot = document.createElement("span");
  dot.className = "dot";
  dot.setAttribute("aria-hidden", "true");
  const label = document.createElement("span");
  label.className = "label";
  const button = document.createElement("button");
  button.type = "button";
  button.textContent = BOT_MARK_WORDS.stop;
  mark.append(dot, label, button);
  root.append(style, mark);

  let removed = false;
  const show = (botName: string) => {
    label.textContent = BOT_MARK_WORDS.using(botName);
    button.setAttribute("aria-label", `Stop ${botName}`);
  };
  show(options.botName);
  button.addEventListener("click", (event) => {
    if (!trusted(event) || button.disabled) return;
    button.disabled = true;
    button.textContent = BOT_MARK_WORDS.stopping;
    options.stop();
  });

  // The page can't take it away: put back, and kept the root element's last child, whenever the page moves it.
  let moves = 0;
  const keep = () => {
    if (removed) return;
    for (const attribute of ["hidden", "inert"])
      if (host.hasAttribute(attribute)) host.removeAttribute(attribute);
    const top = document.documentElement;
    if (!top) return;
    if (host.parentNode === top && top.lastElementChild === host) return;
    if (host.isConnected && moves >= 10) return;
    moves += 1;
    top.append(host);
  };
  const reset = setInterval(() => {
    moves = 0;
    keep();
  }, 2_000);
  const watch = new MutationObserver(keep);
  watch.observe(document, { childList: true });
  if (document.documentElement)
    watch.observe(document.documentElement, { childList: true });
  watch.observe(host, {
    attributes: true,
    attributeFilter: ["hidden", "inert"],
  });
  document.documentElement.append(host);

  return {
    host,
    root,
    show,
    remove: () => {
      removed = true;
      clearInterval(reset);
      watch.disconnect();
      host.remove();
    },
  };
}

type Scope = {
  __openbotBotMark?: MarkHandle;
  /** Set by the service worker just before it injects this file: the Bot's name to show. */
  __openbotBotMarkName?: string;
};

/** Run as bot-mark.js: shows the mark once per document, or updates the name on the one already there. */
function start() {
  const scope = globalThis as unknown as Scope;
  const name = scope.__openbotBotMarkName ?? "A Bot";
  if (scope.__openbotBotMark) {
    scope.__openbotBotMark.show(name);
    return;
  }
  const mark = showBotMark({
    botName: name,
    stop: () => {
      try {
        void chrome.runtime.sendMessage({ type: "bot.mark.stop" });
      } catch {
        // The Recorder was updated or reloaded: its new service worker takes the mark away.
      }
    },
  });
  scope.__openbotBotMark = {
    show: mark.show,
    remove: () => {
      mark.remove();
      scope.__openbotBotMark = undefined;
    },
  };
}

if (typeof chrome !== "undefined" && chrome.runtime?.id) start();
