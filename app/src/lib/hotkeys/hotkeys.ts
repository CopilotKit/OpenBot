import { desktopShell } from "@/lib/desktop/shell";

/**
 * Every app-wide keyboard shortcut, in one place.
 *
 * One place on purpose: the binding a listener matches against and the combo the settings page
 * shows a person are the same entry, so they cannot drift apart. Adding a shortcut is adding an
 * entry here and one `useHotkey` call where it acts; the settings list picks it up by itself.
 *
 * Browsers reserve their own combos. Cmd/Ctrl+N — the obvious key for "new chat" — opens a new
 * browser window before the page ever sees the keystroke, and `preventDefault` is ignored for
 * reserved shortcuts, so shortcuts shared with the browser cannot use them.
 *
 * NO SHORTCUT IS A LETTER ON ITS OWN, OR SHIFT AND A LETTER. Those are how a person types, and typing
 * anywhere in a conversation writes in its message box (`type-to-focus.ts`), as ChatGPT's does. New
 * conversation was Shift+N until December 2026, and it took the capital N of anybody who started a
 * message with one before clicking the box (Jordan, #openbot-dogfooding). A browser has no key for
 * it now: the sidebar's button, and ⌘K's New conversation.
 *
 * OpenBot Desktop is no browser, so it has the platform's own keys too: ⌘N and Ctrl+N for New
 * conversation (New Subthread in the new design), as File → New Chat has them in Claude's and
 * ChatGPT's desktop apps.
 * On a Mac the shell's menu bar names the same keys (File → New Subthread, OpenBot → Settings…,
 * `install_menus` in desktop/src-tauri). The page answers them first and the menu never fires
 * twice: WebKit offers a keystroke to the page, and only one the page leaves goes on to the menu.
 * A page from before these keys leaves it, and the menu opens the page instead.
 */

export type HotkeyCombo = {
  /** KeyboardEvent.key, lowercase. */
  key: string;
  shift?: boolean;
  /** Cmd on macOS, Ctrl elsewhere. */
  mod?: boolean;
  alt?: boolean;
};

export type Hotkey = {
  id: string;
  /** What the shortcut does, as the settings page says it. */
  label: string;
  description: string;
  /** The keys. On a Mac too, unless `mac` gives a Mac its own. */
  combo: HotkeyCombo;
  /**
   * A Mac's own keys, where a Mac and Windows disagree: Back is ⌘[ in Safari, Finder and Slack on a
   * Mac, and Alt+← in Edge, Explorer and Slack on Windows.
   */
  mac?: HotkeyCombo;
  /**
   * The same thing on more keys, in OpenBot Desktop only, shown after `combo` there: keys a browser
   * keeps for itself (Ctrl+Shift+O opens Chrome's bookmarks), which Claude's and ChatGPT's desktop
   * apps use.
   */
  desktopCombos?: readonly HotkeyCombo[];
  desktopOnly?: boolean;
  /**
   * Only in the new design's frame, drawn where the server offers it (`useRedesign`). Settings lists
   * it only there, so today's list stays as it is everywhere else.
   */
  redesignOnly?: boolean;
  /**
   * What the new design calls it, where that differs from today's words: ⌘N starts a New Subthread
   * there, as the subthread list's own button says. Read through `hotkeyWords`.
   */
  inRedesign?: { label: string; description: string };
};

export const HOTKEYS = [
  {
    id: "new-chat",
    label: "New conversation",
    description: "Start a new conversation from anywhere in OpenBot.",
    inRedesign: {
      label: "New Subthread",
      description: "Start a new subthread from anywhere in OpenBot.",
    },
    combo: { key: "n", mod: true },
    desktopCombos: [{ key: "o", mod: true, shift: true }],
    desktopOnly: true,
  },
  {
    id: "command-menu",
    label: "Command palette",
    description:
      "Open a page, a Bot or a conversation by typing its name. Works while you're typing a message.",
    combo: { key: "k", mod: true },
  },
  {
    id: "settings",
    label: "Open Settings",
    description: "Open OpenBot’s General settings.",
    combo: { key: ",", mod: true },
    desktopOnly: true,
  },
  /*
   * Back and Forward, in OpenBot Desktop: a browser already has them, on these same keys, and its
   * own buttons. A mouse's back and forward buttons do the same (`AppHotkeys`).
   */
  {
    id: "back",
    label: "Go back",
    description:
      "Go back to the page you were on. Your mouse’s back button does it too.",
    combo: { key: "arrowleft", alt: true },
    mac: { key: "[", mod: true },
    desktopOnly: true,
  },
  {
    id: "forward",
    label: "Go forward",
    description:
      "Go forward again after going back. Your mouse’s forward button does it too.",
    combo: { key: "arrowright", alt: true },
    mac: { key: "]", mod: true },
    desktopOnly: true,
  },
  /* Listed here, bound by the sidebar itself (components/ui/sidebar.tsx reads its key from here). */
  {
    id: "toggle-sidebar",
    label: "Show or hide the sidebar",
    description: "Make more room for the page, then bring the sidebar back.",
    combo: { key: "b", mod: true },
  },
  /* The new design's frame binds it (components/redesign-shell/rails-toggle.tsx). */
  {
    id: "focus-mode",
    label: "Focus mode",
    description:
      "Hide your Bots and subthreads so the conversation has the whole window, then bring them back.",
    combo: { key: "b", mod: true, shift: true },
    redesignOnly: true,
  },
  {
    id: "keyboard-shortcuts",
    label: "Keyboard shortcuts",
    description: "Open this list from anywhere in OpenBot.",
    combo: { key: "/", mod: true },
  },
] as const satisfies readonly Hotkey[];

export type HotkeyId = (typeof HOTKEYS)[number]["id"];

/**
 * What a shortcut is called, in the design the person has: the new design's words where it has its
 * own (`inRedesign`), today's everywhere else. Every place that names a shortcut reads it here, so
 * the list in Settings and ⌘K's row say the same.
 */
export function hotkeyWords(
  hotkey: Hotkey,
  redesign: boolean,
): { label: string; description: string } {
  return redesign && hotkey.inRedesign ? hotkey.inRedesign : hotkey;
}

/** The id of Settings' list of these, which Keyboard shortcuts (⌘/) opens. */
export const KEYBOARD_SHORTCUTS_SECTION = "keyboard-shortcuts";

export function getHotkey(id: HotkeyId): Hotkey {
  const hotkey = HOTKEYS.find((candidate) => candidate.id === id);
  if (!hotkey) {
    throw new Error(`Unknown hotkey "${id}".`);
  }
  return hotkey;
}

/**
 * The keys that do it here, the one to show first: on this platform, and in OpenBot Desktop or a
 * browser. Empty where the shortcut is not offered at all. The main keys come first (⌘N before
 * ⌘⇧O), as a desktop app's menu shows them.
 */
export function hotkeyCombos(hotkey: Hotkey): HotkeyCombo[] {
  const desktop = desktopShell() !== null;
  if (hotkey.desktopOnly && !desktop) return [];
  const main = isMac() && hotkey.mac ? hotkey.mac : hotkey.combo;
  return desktop && hotkey.desktopCombos
    ? [main, ...hotkey.desktopCombos]
    : [main];
}

/**
 * The keys as `aria-keyshortcuts` names them (WAI-ARIA 1.2): "Meta+N" on a Mac, "Control+N"
 * elsewhere, "Meta+Shift+O", one per combo that does it here, space between.
 */
export function hotkeyAriaShortcuts(hotkey: Hotkey): string | undefined {
  const mac = isMac();
  const shortcuts = hotkeyCombos(hotkey).map((combo) =>
    [
      combo.mod ? (mac ? "Meta" : "Control") : null,
      combo.alt ? "Alt" : null,
      combo.shift ? "Shift" : null,
      ARIA_KEYS[combo.key] ?? combo.key.toUpperCase(),
    ]
      .filter(Boolean)
      .join("+"),
  );
  return shortcuts.length > 0 ? shortcuts.join(" ") : undefined;
}

/** The first keys that do it here, as a tooltip writes them: "⌘N" on a Mac, "Ctrl+N" elsewhere. */
export function hotkeyHint(hotkey: Hotkey): string | undefined {
  const combo = hotkeyCombos(hotkey)[0];
  return combo ? formatHotkey(combo).join(isMac() ? "" : "+") : undefined;
}

/** Keys `aria-keyshortcuts` spells by name, as `KeyboardEvent.key` does. */
const ARIA_KEYS: Record<string, string> = {
  arrowleft: "ArrowLeft",
  arrowright: "ArrowRight",
};

export function isHotkeyAvailable(hotkey: Hotkey): boolean {
  return hotkeyCombos(hotkey).length > 0;
}

function isMac(): boolean {
  return (
    typeof navigator !== "undefined" &&
    /Mac|iPhone|iPad/.test(navigator.platform)
  );
}

/** The key a punctuation key is named by in a combo, by its place on the keyboard (`code`). */
const PUNCTUATION_KEYS: Record<string, string> = {
  BracketLeft: "[",
  BracketRight: "]",
  Comma: ",",
  Slash: "/",
};

/**
 * The key a `keydown` or `keyup` says was pressed, or null when no key made it.
 *
 * NOT EVERY KEYDOWN IS A KEYSTROKE. When a person picks a saved value from the browser's own
 * suggestions (an address, a name, a password), Chrome and Edge send the page a `keydown` and a `keyup`
 * that are plain `Event`s, with no `key` and no `code`; Safari on iOS sends one like it from its
 * keyboard's suggestions. Read as a keystroke, `event.key.toLowerCase()` threw "Cannot read properties
 * of undefined" in every shortcut listener on the window (found on OpenBot Cloud, December 2026).
 * TanStack Hotkeys reads a missing key as no key at all (`normalizeKeyName`), as this does. Every
 * listener on the window or the document that reads `key` reads it through here.
 */
export function pressedKey(event: Event): string | null {
  const key = (event as Partial<KeyboardEvent>).key;
  return typeof key === "string" && key !== "" ? key : null;
}

/**
 * The key a keystroke names, spelled the way a combo spells it.
 *
 * `key` first, because it follows the layout: on Dvorak the letter N is not where QWERTY puts it, and
 * the key a person presses when told "N" is the one that writes an N. A layout that writes another
 * script has no such key. Shift and the N key write "Т" on Russian and "Ν" (Greek capital nu, not a
 * Latin N) on Greek, so a shortcut read from `key` alone never fired there. When `key` is a single
 * character outside ASCII, the physical key in `code` is the only N there is. The same goes for the
 * keys Back and Forward use: German writes "ü" and "+" where US writes "[" and "]", and Safari takes
 * ⌘ and that key as Back there.
 *
 * Empty for a keydown no key made (`pressedKey`), which no combo is.
 */
export function keyOf(event: KeyboardEvent): string {
  const pressed = pressedKey(event);
  if (pressed === null) return "";
  const written = pressed.toLowerCase();
  if (written.length !== 1 || written.charCodeAt(0) < 0x80) return written;
  const physical = /^(?:Key|Digit)([A-Z0-9])$/.exec(event.code ?? "");
  return (
    physical?.[1]?.toLowerCase() ?? PUNCTUATION_KEYS[event.code] ?? written
  );
}

/**
 * Whether this keystroke is this combo — exactly, not at-least.
 *
 * Every modifier is compared, including the ones the combo does not ask for: ⌘N must not fire on
 * ⌘⇧N, or the combo would shadow whatever that means to the browser. `mod` is
 * Cmd on a Mac and Ctrl elsewhere, and the one it is not still has to be up.
 */
export function matchesHotkey(
  event: KeyboardEvent,
  combo: HotkeyCombo,
): boolean {
  const mac = isMac();
  const mod = mac ? event.metaKey : event.ctrlKey;
  const otherMod = mac ? event.ctrlKey : event.metaKey;
  return (
    keyOf(event) === combo.key &&
    event.shiftKey === Boolean(combo.shift) &&
    mod === Boolean(combo.mod) &&
    !otherMod &&
    event.altKey === Boolean(combo.alt)
  );
}

/**
 * The combo as a person's keyboard writes it, one part per key: symbols on a Mac (["⇧", "N"]),
 * names everywhere else (["Shift", "N"]). One entry per physical key so each can be drawn as
 * its own keycap.
 */
export function formatHotkey(combo: HotkeyCombo): string[] {
  const parts: string[] = [];
  const mac = isMac();
  if (combo.mod) parts.push(mac ? "⌘" : "Ctrl");
  if (combo.alt) parts.push(mac ? "⌥" : "Alt");
  if (combo.shift) parts.push(mac ? "⇧" : "Shift");
  parts.push(ARROWS[combo.key] ?? combo.key.toUpperCase());
  return parts;
}

/** The arrow keys as a keycap draws them. */
const ARROWS: Record<string, string> = {
  arrowleft: "←",
  arrowright: "→",
};
