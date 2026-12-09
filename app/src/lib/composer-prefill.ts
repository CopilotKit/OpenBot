/**
 * Words put in a conversation's message box for the person to read, change and send themselves.
 *
 * An MCP Apps widget may ask for a message to be sent (`ui/message`). OpenBot never sends one on a
 * widget's behalf: it puts the words in the box and the person decides, as VS Code does with an
 * MCP App's message and as Claude does when it asks first. Keyed by the conversation's thread, so
 * a widget drawn in one conversation fills that conversation's box and no other.
 */

type Listener = (text: string) => void;

const listeners = new Map<string, Set<Listener>>();

/** Take words put in the box for `threadId` while the box is on screen. Returns the stop. */
export function onComposerPrefill(
  threadId: string,
  listener: Listener,
): () => void {
  let set = listeners.get(threadId);
  if (!set) {
    set = new Set();
    listeners.set(threadId, set);
  }
  set.add(listener);
  return () => {
    const current = listeners.get(threadId);
    current?.delete(listener);
    if (current?.size === 0) listeners.delete(threadId);
  };
}

/** Put `text` in the box for `threadId`. False when no box for it is on screen to take it. */
export function prefillComposer(threadId: string, text: string): boolean {
  const set = listeners.get(threadId);
  if (!set || set.size === 0 || !text.trim()) return false;
  for (const listener of set) listener(text);
  return true;
}
