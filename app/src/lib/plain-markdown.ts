import remarkGfm from "remark-gfm";
import remarkParse from "remark-parse";
import { unified } from "unified";
import { keptByThePage } from "./page-memory";

/**
 * What a Bot wrote in markdown, as the plain words a one-line place shows: a row, a title, a
 * preview, the "Asked you" line, a screen reader's name for a card. Never a raw `**` or a leading
 * "- ".
 *
 * WHY. A Bot writes a question the way it writes a reply, with a short list and some bold:
 * "Which venue should I **book** for the offsite?", a blank line, then "- Lisbon: …" lines. Where
 * the question shows in full it is drawn as the chat draws its reply (`GalleryMarkdown`). Where it
 * has one line, it showed the marks as typed: "Which venue should I **book** for the offsite? -
 * Lisbon: … - Porto: …".
 *
 * THE CHAT'S OWN PARSER, NOT A PATTERN. The same remark parser and GFM that read a reply in the
 * conversation read the text here (Streamdown's default remark plugins are GFM and a code-meta tag
 * that adds no words), so what is a list, bold, a link or code is decided once, the same way, and a
 * `*` or `-` that is only a character stays one. Its words are then read off the tree: a link is
 * its text, a picture its description, code its code, and raw HTML is dropped, as the chat's
 * sanitising drops it.
 *
 * WITHOUT THE RENDERER. One-line places are drawn on every page (a task's title in the menu, a row
 * in a list), so this takes the parser alone and never Streamdown, whose renderer, HTML parser and
 * highlighter would load with every page's entry point (app/tests/page-bundle-budget.test.ts).
 *
 * ONE LINE. Each paragraph, heading and list item is a piece; pieces are joined by a space where
 * the Bot ended one with a stop, a question mark or a colon, by "; " between items of one list, and
 * by ". " otherwise. So the question above reads "Which venue should I book for the offsite?
 * Lisbon: river view, 40 seats; Porto: old town, 30 seats; Madrid: near the airport, 50 seats".
 */
export function plainMarkdown(markdown: string | null | undefined): string {
  if (!markdown) return "";
  const cached = cache.get(markdown);
  if (cached !== undefined) return cached;
  if (cache.size >= CACHE_SIZE) cache.clear();
  const plain = joined(pieces(parser.runSync(parser.parse(markdown)) as Node));
  cache.set(markdown, plain);
  return plain;
}

/**
 * What a Bot wrote, split where a card heads it: its first paragraph (or heading), which the card's
 * heading draws, and the rest (a list, more paragraphs), which its body draws under it, each still
 * in markdown for `GalleryMarkdown`. Words that open with anything else (a list, code, a table) are
 * all lead, with no rest: the heading draws them whole.
 *
 * WHY. A Bot's question is one text, and the server gives it to the card as its subject, whole. As
 * the heading, a list under the question was drawn in the heading's weight; a card heads what it
 * asks with its first line, as the design draws it, and says the rest in its body.
 */
export function leadOf(markdown: string): { lead: string; rest: string } {
  const tree = parser.parse(markdown) as Node;
  const first = tree.children?.[0];
  const end = first?.position?.end?.offset;
  if (
    !first ||
    (first.type !== "paragraph" && first.type !== "heading") ||
    end === undefined
  )
    return { lead: markdown, rest: "" };
  return {
    lead: markdown.slice(0, end).trim(),
    rest: markdown.slice(end).trim(),
  };
}

type Node = {
  type: string;
  value?: string;
  alt?: string | null;
  children?: Node[];
  position?: { end?: { offset?: number } };
};

/** A piece of the text, and whether it is an item of a list (joined to the next item by "; "). */
type Piece = { words: string; item: boolean };

const parser = unified().use(remarkParse).use(remarkGfm);

/*
 * The same words are read on every render of every row that shows them; each text is parsed once.
 * Cleared whole when it grows large, which only a very long session reaches, and when the page is
 * forgotten (a sign-out): it holds Bots' words, so the next person on the tab starts with none.
 */
const cache = new Map<string, string>();
const CACHE_SIZE = 1000;
keptByThePage(() => cache.clear());

/** The blocks whose words make one piece each. */
const PIECES = new Set(["paragraph", "heading", "code", "tableRow"]);

function pieces(node: Node, item = false, out: Piece[] = []): Piece[] {
  if (PIECES.has(node.type)) {
    const words = inline(node).replace(/\s+/g, " ").trim();
    if (words) out.push({ words, item });
    return out;
  }
  // A list item's paragraphs and its own list are pieces of that item.
  const inItem = item || node.type === "listItem";
  for (const child of node.children ?? []) pieces(child, inItem, out);
  return out;
}

/** A block's words: text and code as written, a link as its text, a picture as its description. */
function inline(node: Node): string {
  switch (node.type) {
    case "text":
    case "inlineCode":
    case "code":
      return node.value ?? "";
    case "break":
      return " ";
    case "image":
      return node.alt ?? "";
    case "html":
      return "";
    case "tableCell":
      return `${(node.children ?? []).map(inline).join("")} `;
    default:
      return (node.children ?? []).map(inline).join("");
  }
}

const ENDED = /[.?!:;,…]$/;

function joined(all: Piece[]): string {
  let text = "";
  all.forEach((piece, index) => {
    if (index === 0) {
      text = piece.words;
      return;
    }
    const before = all[index - 1];
    const gap = ENDED.test(before.words)
      ? " "
      : before.item && piece.item
        ? "; "
        : ". ";
    text += gap + piece.words;
  });
  return text;
}
