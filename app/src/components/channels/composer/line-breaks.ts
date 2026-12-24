/**
 * A LINE THE BROWSER BUILT AS A BLOCK IS A LINE BREAK WHERE THAT LINE STARTS.
 *
 * The message box is a contenteditable that PromptArea reads as text and line breaks (`<br>`). When
 * the browser itself makes a new line, rather than PromptArea, it makes it as a block: text set in
 * one go with a line break in it (Playwright's `fill`, a dictation tool, a text expander, a
 * password manager, a grammar checker's replacement) arrives as `first<div>second</div>`, in
 * Chromium and in WebKit alike. PromptArea unwraps such a block with the break AFTER its contents,
 * so that reads as `firstsecond` plus a break at the end: the two lines run together, in the box,
 * in what is sent and in the transcript (found in the Learning journey, 2026-12-11, and still so in
 * prompt-area 0.7.2).
 *
 * So the box's blocks are turned into line breaks here first, the way the browser draws them: a
 * block after something on its line starts a new line, and something after a block starts another.
 * Run on every input, before PromptArea reads the box, which then has no block left to misread.
 * The caret stays where the browser left it.
 */

/** What PromptArea unwraps as a block, the same list it uses. */
const BLOCKS = new Set(["DIV", "P", "SECTION", "ARTICLE", "BLOCKQUOTE"]);

function isBlock(node: Node | null): node is HTMLElement {
  return (
    node instanceof HTMLElement &&
    BLOCKS.has(node.tagName) &&
    node.dataset.chipTrigger === undefined
  );
}

/** The nearest sibling that holds anything, skipping empty text the browser leaves about. */
function sibling(node: Node, way: "previousSibling" | "nextSibling") {
  let next = node[way];
  while (next && next.nodeType === Node.TEXT_NODE && !next.textContent)
    next = next[way];
  return next;
}

function lineBreak(document: Document) {
  return document.createElement("br");
}

/**
 * Turn each block directly in `editor` into its contents, with a `<br>` where its line starts and
 * where the next line starts after it. Answers whether anything changed.
 */
export function blocksToLineBreaks(editor: HTMLElement): boolean {
  const document = editor.ownerDocument;
  let changed = false;
  for (
    let block = [...editor.childNodes].find(isBlock);
    block;
    block = [...editor.childNodes].find(isBlock)
  ) {
    changed = true;
    const before = sibling(block, "previousSibling");
    if (before && !(before instanceof HTMLBRElement))
      editor.insertBefore(lineBreak(document), block);
    const after = sibling(block, "nextSibling");
    // A block after it starts its own line; a line break after it is already one.
    if (after && !isBlock(after) && !(after instanceof HTMLBRElement))
      editor.insertBefore(lineBreak(document), block.nextSibling);
    // A block's last `<br>` only holds an empty line open: its line ends here anyway.
    const last = block.lastChild;
    if (
      last instanceof HTMLBRElement &&
      block.childNodes.length > 1 &&
      after &&
      !isBlock(after)
    )
      last.remove();
    while (block.firstChild) editor.insertBefore(block.firstChild, block);
    block.remove();
  }
  return changed;
}

/**
 * `blocksToLineBreaks`, keeping the caret and the selection on the same characters. Moving a node
 * out of a block resets any selection inside it, so the selection is put back on the nodes it was
 * on, which are the same nodes, only moved.
 */
export function keepLinesAsTyped(editor: HTMLElement): boolean {
  if (![...editor.childNodes].some(isBlock)) return false;
  const selection = editor.ownerDocument.getSelection();
  const range =
    selection && selection.rangeCount > 0 ? selection.getRangeAt(0) : null;
  const kept =
    range && editor.contains(range.startContainer)
      ? {
          start: range.startContainer,
          startOffset: range.startOffset,
          end: range.endContainer,
          endOffset: range.endOffset,
        }
      : null;
  const changed = blocksToLineBreaks(editor);
  if (
    kept &&
    selection &&
    editor.contains(kept.start) &&
    editor.contains(kept.end) &&
    kept.start !== editor &&
    kept.end !== editor
  )
    selection.setBaseAndExtent(
      kept.start,
      kept.startOffset,
      kept.end,
      kept.endOffset,
    );
  return changed;
}
