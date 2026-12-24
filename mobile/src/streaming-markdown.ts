/**
 * A reply as far as it has been written, made readable while the rest arrives.
 *
 * Markdown that stops in the middle of something reads as its symbols: a bold phrase still being written shows its
 * two stars, and a link whose address is on its way shows the whole of `[words](https://…`. The web app's
 * renderer closes what is half written as it streams. This does the same before the text is drawn here: a code
 * block is closed where it stops, a link reads as its words until its address is whole, and bold, emphasis,
 * strike-through and inline code are closed at the end of what has come. Only what the last paragraph leaves
 * open is touched, and a reply that is whole comes back as it is.
 *
 * It imports nothing, so it can be tested without a phone.
 */
export function writtenSoFar(text: string): string {
  // A code block still being written is closed where it stops: nothing inside it is markdown.
  const fences = text.match(/^[ \t]*(```|~~~)/gm)?.length ?? 0;
  if (fences % 2 === 1) return `${text}\n\`\`\``;

  // Only the last paragraph can be half written.
  const cut = text.lastIndexOf("\n\n");
  const head = cut < 0 ? "" : text.slice(0, cut + 2);
  let tail = cut < 0 ? text : text.slice(cut + 2);

  // A link or picture whose address is arriving reads as its words, and one whose words are arriving as those.
  tail = tail
    .replace(/!?\[([^\]\n]*)\]\([^)\n]*$/, "$1")
    .replace(/!?\[([^\]\n]*)$/, "$1");

  // Inline code left open is closed, and what is inside it is not read as markdown.
  const ticks = tail.match(/`/g)?.length ?? 0;
  if (ticks % 2 === 1)
    return head + (tail.endsWith("`") ? tail.slice(0, -1) : `${tail}\``);

  const count = (marker: RegExp) => tail.match(marker)?.length ?? 0;
  const close = (marker: string, open: boolean) => {
    if (!open) return;
    // A marker with nothing after it yet opens nothing: it is left out until its words come.
    tail = tail.endsWith(marker)
      ? tail.slice(0, -marker.length)
      : `${tail}${marker}`;
  };
  // A lone star at the end is often the first half of a closing pair, so emphasis is settled before bold.
  const lone = tail
    .replace(/\*\*/g, "")
    // A star that starts a line is a list's bullet.
    .replace(/^[ \t]*\*[ \t]/gm, "");
  close("*", (lone.match(/\*/g)?.length ?? 0) % 2 === 1);
  close("**", count(/\*\*/g) % 2 === 1);
  close("~~", count(/~~/g) % 2 === 1);
  return head + tail;
}
