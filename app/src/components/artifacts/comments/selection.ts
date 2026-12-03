import type { CommentAnchor } from "@/lib/artifacts/comments/queries";
import type { CommentSelection } from "./comments-panel";

/**
 * Words a person picks in an artifact the viewer draws itself (a document, a deck, a dashboard), as
 * a comment's anchor: a W3C Web Annotation text quote, the exact words with a little of what comes
 * before and after them, so the thread finds them again after an edit. A page artifact runs in its
 * sandbox, where the viewer can't read a selection, so its threads are on the whole page.
 */

/** How much of the text around the words the quote keeps. */
const AROUND = 32;

/** The words picked inside `root` right now, or null when nothing in it is picked. */
export function textSelectionIn(
  root: HTMLElement | null,
): CommentSelection | null {
  const picked = window.getSelection();
  if (!root || !picked || picked.isCollapsed || picked.rangeCount === 0)
    return null;
  const range = picked.getRangeAt(0);
  if (!root.contains(range.commonAncestorContainer)) return null;
  const exact = picked.toString().replace(/\s+/g, " ").trim();
  if (exact === "") return null;
  const before = document.createRange();
  before.selectNodeContents(root);
  before.setEnd(range.startContainer, range.startOffset);
  const after = document.createRange();
  after.selectNodeContents(root);
  after.setStart(range.endContainer, range.endOffset);
  return {
    kind: "text",
    exact: exact.slice(0, 1000),
    prefix: before.toString().replace(/\s+/g, " ").slice(-AROUND),
    suffix: after.toString().replace(/\s+/g, " ").slice(0, AROUND),
  };
}

/**
 * Take the person to a thread's words in `root`: picked, and scrolled into view. Where they appear
 * more than once, the one with the quote's text before it wins. Nothing happens when they are gone
 * (edited away since).
 */
export function showAnchor(
  root: HTMLElement | null,
  anchor: CommentAnchor,
): boolean {
  if (!root || anchor.kind !== "text" || !anchor.exact) return false;
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const nodes: { node: Text; start: number }[] = [];
  let text = "";
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    nodes.push({ node: node as Text, start: text.length });
    text += node.textContent ?? "";
  }
  const exact = anchor.exact;
  const withPrefix = anchor.prefix ? text.indexOf(anchor.prefix + exact) : -1;
  const at =
    withPrefix >= 0
      ? withPrefix + (anchor.prefix?.length ?? 0)
      : text.indexOf(exact);
  if (at < 0) return false;
  const place = (offset: number) => {
    const holder =
      [...nodes].reverse().find((entry) => entry.start <= offset) ?? nodes[0];
    return holder ? { node: holder.node, offset: offset - holder.start } : null;
  };
  const start = place(at);
  const end = place(at + exact.length);
  if (!start || !end) return false;
  const range = document.createRange();
  range.setStart(start.node, Math.min(start.offset, start.node.length));
  range.setEnd(end.node, Math.min(end.offset, end.node.length));
  const picked = window.getSelection();
  picked?.removeAllRanges();
  picked?.addRange(range);
  start.node.parentElement?.scrollIntoView({ block: "center" });
  return true;
}

/**
 * `showAnchor`, once the artifact is drawn again: the viewer switches back to its preview first, so
 * this tries on the next frames until the words are there, for at most a second.
 */
export function showAnchorWhenDrawn(
  root: () => HTMLElement | null,
  anchor: CommentAnchor,
) {
  let tries = 0;
  const attempt = () => {
    tries += 1;
    if (showAnchor(root(), anchor) || tries > 60) return;
    requestAnimationFrame(attempt);
  };
  requestAnimationFrame(attempt);
}
