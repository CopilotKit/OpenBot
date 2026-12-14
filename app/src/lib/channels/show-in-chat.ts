import { useEffect, useRef } from "react";

/**
 * Where an item of a conversation's Files and links sits in its transcript: the message it came in,
 * where the server knows it, and the item's own mark on the page (a file's tile or card, an
 * artifact's card, a link's address), for when it doesn't.
 */
export type ChatPlace = {
  messageId: string | null;
  attachmentId?: string;
  artifactId?: string;
  url?: string;
};

type Handler = (place: ChatPlace) => void;

const handlers = new Map<string, Handler>();
/** A place asked for while the conversation's transcript wasn't drawn: given to it once it is. */
const waiting = new Map<string, ChatPlace>();

/**
 * SHOW IN CHAT: take the conversation's transcript to where an item of its Files and links is, as
 * Slack's and iMessage's "Show in chat" do. The transcript that is drawn for `conversationId` answers
 * it (`useShowInChat`); one not drawn yet (a phone's sheet still closing over it) answers it as it
 * mounts.
 */
export function showInChat(conversationId: string, place: ChatPlace): void {
  const handler = handlers.get(conversationId);
  if (handler) {
    waiting.delete(conversationId);
    handler(place);
    return;
  }
  waiting.set(conversationId, place);
}

/** The transcript's half of {@link showInChat}: `handler` is asked for each place, newest wins. */
export function useShowInChat(
  conversationId: string | undefined,
  handler: Handler,
): void {
  const latest = useRef(handler);
  latest.current = handler;
  useEffect(() => {
    if (conversationId === undefined) return;
    const own: Handler = (place) => latest.current(place);
    handlers.set(conversationId, own);
    const asked = waiting.get(conversationId);
    if (asked) {
      waiting.delete(conversationId);
      own(asked);
    }
    return () => {
      if (handlers.get(conversationId) === own) handlers.delete(conversationId);
    };
  }, [conversationId]);
}

/**
 * The element on the page that is the place, inside the transcript's `root`: the item's own tile or
 * card first, then the link's address, then the message's row (a person's files and a Bot's files are
 * rows of their own, `<id>:attachments` and `<id>:files`). Null while it isn't drawn.
 */
export function findChatPlace(
  root: ParentNode,
  place: ChatPlace,
): HTMLElement | null {
  const by = (selector: string) => root.querySelector<HTMLElement>(selector);
  if (place.attachmentId) {
    const tile = by(`[data-attachment-id="${CSS.escape(place.attachmentId)}"]`);
    if (tile) return tile;
  }
  if (place.artifactId) {
    const card = by(`[data-artifact-id="${CSS.escape(place.artifactId)}"]`);
    if (card) return card;
  }
  if (place.messageId) {
    for (const id of [
      place.messageId,
      `${place.messageId}:attachments`,
      `${place.messageId}:files`,
    ]) {
      const row = by(`[data-message-id="${CSS.escape(id)}"]`);
      if (row) return row;
    }
  }
  if (place.url) {
    const link = by(`a[href="${CSS.escape(place.url)}"]`);
    if (link) return link;
  }
  return null;
}

/**
 * How long what Show in chat landed on stays marked (`[data-shown-in-chat]` in styles.css, whose
 * fade ends with it).
 */
export const SHOWN_IN_CHAT_MS = 3_000;

/** The one element marked now, and when its mark is taken away. One at a time, as a jump is. */
let marked: { element: HTMLElement; timer: number } | null = null;

function unmark(): void {
  if (!marked) return;
  window.clearTimeout(marked.timer);
  marked.element.removeAttribute("data-shown-in-chat");
  marked = null;
}

/**
 * Scroll `viewport` so `element` is in the middle of it, and mark the element for a moment. Instant,
 * never smooth: the transcript holds the reader's place as rows go in above, and a smooth scroll
 * would fight it (`goToTurn` in chat-transcript.tsx). Marking one takes the mark off the last.
 */
export function landOn(viewport: HTMLElement, element: HTMLElement): void {
  const view = viewport.getBoundingClientRect();
  const box = element.getBoundingClientRect();
  viewport.scrollTop += box.top - view.top - (view.height - box.height) / 2;
  unmark();
  // Read once between, so the same element shown again fades in again rather than carrying on.
  void element.offsetWidth;
  element.setAttribute("data-shown-in-chat", "");
  const timer = window.setTimeout(() => {
    if (marked?.element === element) unmark();
  }, SHOWN_IN_CHAT_MS);
  marked = { element, timer };
}
