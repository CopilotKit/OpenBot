import { useEffect, useRef } from "react";

/**
 * Where something sits in a conversation's transcript: for an item of its Files and links, the
 * message it came in, where the server knows it, and the item's own mark on the page (a file's tile
 * or card, an artifact's card, a link's address), for when it doesn't; for an approval waiting on the
 * person (Review on Needs you, the Tasks list, a morning brief), its card.
 */
export type ChatPlace = {
  messageId: string | null;
  attachmentId?: string;
  artifactId?: string;
  url?: string;
  /** An approval request's id: its card in the conversation (`InlineApproval`'s `data-approval-id`). */
  approvalId?: string;
  /** A tool call: the card a Bot drew for it (`data-tool-call-id`), such as a choice waiting on the person. */
  toolCallId?: string;
  /** A canvas answer: its card in the conversation (`CanvasCard`'s `data-surface-id`). */
  surfaceId?: string;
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
  if (place.approvalId) {
    const waiting = by(`[data-approval-id="${CSS.escape(place.approvalId)}"]`);
    // The card itself, not the full-width box it folds away in, so the mark hugs its edge.
    const card =
      waiting?.querySelector<HTMLElement>("[data-slot=decision-card]") ??
      waiting;
    if (card) return card;
  }
  if (place.toolCallId) {
    const card = by(`[data-tool-call-id="${CSS.escape(place.toolCallId)}"]`);
    if (card) return card;
  }
  if (place.surfaceId) {
    const card = by(`[data-surface-id="${CSS.escape(place.surfaceId)}"]`);
    if (card) return card;
  }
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

/** How long the mark takes to fade once the person moves on (`[data-shown-in-chat="leaving"]`). */
export const SHOWN_IN_CHAT_LEAVE_MS = 300;

/** What the person does that says they have seen it and moved on: a press, a key, a scroll of theirs. */
const MOVED_ON = ["pointerdown", "keydown", "wheel", "touchstart"] as const;

/** The one element marked now, and how its mark is let go. One at a time, as a jump is. */
let marked: { element: HTMLElement; release: () => void } | null = null;

/** Take the mark off at once: another place is being marked. */
function unmark(): void {
  if (!marked) return;
  marked.release();
  marked.element.removeAttribute("data-shown-in-chat");
  marked = null;
}

/**
 * Scroll `viewport` so `element` is in the middle of it, and mark the element. Instant, never
 * smooth: the transcript holds the reader's place as rows go in above, and a smooth scroll would
 * fight it (`goToTurn` in chat-transcript.tsx).
 *
 * THE MARK STAYS UNTIL THE PERSON MOVES ON, then fades, as a linked message stays marked in Slack
 * and a linked comment in GitLab. It used to fade by itself after three seconds: on a phone the sheet
 * was still closing over the conversation for part of that, and anybody looking at the list rather
 * than the chat missed it altogether. Found on the real server (14 Dec): the transcript was taken to
 * the file, and nothing on it showed which. Marking one takes the mark off the last.
 */
export function landOn(viewport: HTMLElement, element: HTMLElement): void {
  const view = viewport.getBoundingClientRect();
  const box = element.getBoundingClientRect();
  viewport.scrollTop += box.top - view.top - (view.height - box.height) / 2;
  unmark();
  // Read once between, so the same element shown again fades in again rather than carrying on.
  void element.offsetWidth;
  element.setAttribute("data-shown-in-chat", "");
  let leaving: number | undefined;
  const movedOn = () => {
    if (marked?.element !== element || leaving !== undefined) return;
    for (const kind of MOVED_ON)
      window.removeEventListener(kind, movedOn, { capture: true });
    element.setAttribute("data-shown-in-chat", "leaving");
    leaving = window.setTimeout(() => {
      if (marked?.element === element) unmark();
    }, SHOWN_IN_CHAT_LEAVE_MS);
  };
  const release = () => {
    for (const kind of MOVED_ON)
      window.removeEventListener(kind, movedOn, { capture: true });
    if (leaving !== undefined) window.clearTimeout(leaving);
  };
  for (const kind of MOVED_ON)
    window.addEventListener(kind, movedOn, { capture: true, passive: true });
  marked = { element, release };
}
