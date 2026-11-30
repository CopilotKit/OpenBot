import {
  createContext,
  useCallback,
  useContext,
  useSyncExternalStore,
} from "react";
import { CONVERSATION_ICON_PALETTES } from "@/lib/orb-palette";

/**
 * The icon a person gave a conversation in their sidebar: the Bot's orb in one of the icon colors,
 * by its index in `CONVERSATION_ICON_PALETTES`, or an emoji in place of the orb. No icon (`null`) is the Bot's own
 * orb. Only this browser keeps it, for each person signed in here: it is not saved to the account,
 * and nobody else sees it.
 */
export type ConversationIcon = { palette: number } | { emoji: string };

type ConversationIcons = Record<string, ConversationIcon>;

const KEY_PREFIX = "openbot:conversation-icons:";

/** Where this browser keeps a person's icons. */
export function conversationIconsKey(userId: string): string {
  return KEY_PREFIX + userId;
}

const MAX_EMOJI_LENGTH = 16;

/**
 * Text that is an emoji: it holds a pictograph (😀, ❤️, 👩‍💻), a regional indicator, which is what
 * a flag (🇫🇷) is made of, or the keycap mark (1️⃣). Letters, digits and other text are not an icon.
 */
const EMOJI = /\p{Extended_Pictographic}|\p{Regional_Indicator}|⃣/u;

/** Whether `text` can be a conversation's icon: one emoji, as the picker gives it. */
export function isIconEmoji(text: string): boolean {
  return (
    text.length > 0 && [...text].length <= MAX_EMOJI_LENGTH && EMOJI.test(text)
  );
}

function readIcon(value: unknown): ConversationIcon | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return null;
  }
  const keys = Object.keys(value);
  if (keys.length !== 1) return null;
  if ("palette" in value) {
    const { palette } = value;
    return typeof palette === "number" &&
      Number.isInteger(palette) &&
      palette >= 0 &&
      palette < CONVERSATION_ICON_PALETTES.length
      ? { palette }
      : null;
  }
  if ("emoji" in value) {
    const { emoji } = value;
    return typeof emoji === "string" && isIconEmoji(emoji) ? { emoji } : null;
  }
  return null;
}

/**
 * The icons a stored value names. An entry that can't be read is left out, so its conversation
 * shows the Bot's orb; a value that can't be read at all is no icons.
 */
export function readConversationIcons(
  stored: string | null,
): ConversationIcons {
  if (stored === null) return {};
  let parsed: unknown;
  try {
    parsed = JSON.parse(stored);
  } catch {
    return {};
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    return {};
  }
  // No prototype, so a conversation id such as "__proto__" or "constructor" is only a key.
  const icons: ConversationIcons = Object.create(null);
  for (const [conversationId, value] of Object.entries(parsed)) {
    const icon = readIcon(value);
    if (icon) icons[conversationId] = icon;
  }
  return icons;
}

const NO_ICONS: ConversationIcons = Object.freeze({});

const listeners = new Set<() => void>();
/** Each person's icons as chosen in this page, for when storage refuses to keep them. */
const chosen = new Map<string, ConversationIcons>();
/** The last map read for each person, by the stored text it came from, so readers see one object. */
const read = new Map<
  string,
  { stored: string | null; icons: ConversationIcons }
>();

function stored(userId: string): ConversationIcons {
  const inPage = chosen.get(userId);
  if (inPage) return inPage;
  let text: string | null;
  try {
    text = window.localStorage.getItem(conversationIconsKey(userId));
  } catch {
    // Storage refused (a private window, blocked site data): the Bot's orb, every time.
    return NO_ICONS;
  }
  const last = read.get(userId);
  if (last && last.stored === text) return last.icons;
  const icons = readConversationIcons(text);
  read.set(userId, { stored: text, icons });
  return icons;
}

function notify() {
  for (const listener of listeners) listener();
}

/** Another tab changed somebody's icons, or cleared storage. */
function onStorage(event: StorageEvent) {
  if (event.key === null || event.key.startsWith(KEY_PREFIX)) notify();
}

function subscribe(listener: () => void) {
  if (listeners.size === 0) window.addEventListener("storage", onStorage);
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0) window.removeEventListener("storage", onStorage);
  };
}

/**
 * Whether the conversation list on screen draws the icon a person picks: OpenBot's own sidebar does,
 * and so does a skin whose list draws each conversation's avatar (`Skin.conversationIcons`). Where
 * it doesn't, the Icon control is not offered, since the choice would show nowhere. Set once, from
 * the active skin, beside how Bots are drawn (`_authed.tsx`). Without a provider, as in a component
 * test, OpenBot's own sidebar: shown.
 */
const ConversationIconsShownContext = createContext(true);

export const ConversationIconsShownProvider =
  ConversationIconsShownContext.Provider;

export function useConversationIconsShown(): boolean {
  return useContext(ConversationIconsShownContext);
}

/**
 * Every icon a person gave their conversations, by conversation id, for the sidebar list. The same
 * object until one of them changes. No icons while nobody is signed in.
 */
export function useConversationIcons(
  userId: string | undefined,
): ConversationIcons {
  return useSyncExternalStore(
    subscribe,
    () => (userId ? stored(userId) : NO_ICONS),
    () => NO_ICONS,
  );
}

/**
 * One conversation's icon, `null` for the Bot's orb, and a way to change it that every reader sees
 * at once. While nobody is signed in there is no icon, and changing it does nothing.
 */
export function useConversationIcon(
  userId: string | undefined,
  conversationId: string,
): [ConversationIcon | null, (next: ConversationIcon | null) => void] {
  const icon = useConversationIcons(userId)[conversationId] ?? null;
  const change = useCallback(
    (next: ConversationIcon | null) => {
      if (!userId) return;
      const icons: ConversationIcons = Object.assign(
        Object.create(null),
        stored(userId),
      );
      if (next) icons[conversationId] = next;
      else delete icons[conversationId];
      try {
        window.localStorage.setItem(
          conversationIconsKey(userId),
          JSON.stringify(icons),
        );
        chosen.delete(userId);
      } catch {
        // Not remembered past this page, but changed for as long as it stays open.
        chosen.set(userId, icons);
      }
      notify();
    },
    [userId, conversationId],
  );
  return [icon, change];
}
