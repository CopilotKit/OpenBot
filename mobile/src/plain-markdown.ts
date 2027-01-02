import remarkGfm from "remark-gfm";
import remarkParse from "remark-parse";
import { unified } from "unified";

/**
 * What a Bot wrote in markdown, as the plain words a one-line place shows: a dock row, a card's
 * heading, the reply band's title, a screen reader's name for a card. Never a raw `**` or a leading
 * "- ".
 *
 * WHY. A Bot writes a question the way it writes a reply, with a short list and some bold:
 * "Which venue should I **book** for the offsite?", a blank line, then "- Lisbon: …" lines. The
 * server gives those words whole as the request's subject, and the phone showed the subject as typed.
 *
 * THE SAME PARSE AS THE WEB APP. The web app's `app/src/lib/plain-markdown.ts` reads the words with
 * the remark parser and GFM its chat draws replies with; this is the same code on the same packages
 * and versions, so the two apps say a question in the same one line, and the phone's own drawing
 * (md4c, CommonMark with GFM) agrees on what is a list, bold, a link or code. `tests/plain-markdown
 * .test.ts` holds it to the web app's expected lines.
 *
 * ONE LINE. Each paragraph, heading and list item is a piece; pieces are joined by a space where
 * the Bot ended one with a stop, a question mark or a colon, by "; " between items of one list, and
 * by ". " otherwise.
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
 * heading says, and the rest (a list, more paragraphs), which its body draws under it as markdown.
 * Words that open with anything else (a list, code, a table) are all lead, with no rest.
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

/* Each text is parsed once; cleared whole when it grows large, which only a very long session reaches. */
const cache = new Map<string, string>();
const CACHE_SIZE = 1000;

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
