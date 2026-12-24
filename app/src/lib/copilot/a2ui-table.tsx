import {
  type GenerativeUIComponentProps,
  standardUI,
} from "@copilotkit/react-core/v2/generative-ui";
import type { ReactElement } from "react";
import type { StreamdownProps } from "streamdown";
import {
  BotMarkdown,
  markdownComponents,
  markdownPlugins,
  replyRemarkPlugins,
} from "@/lib/markdown";

function standard<Name extends "Table" | "TableCell">(name: Name) {
  const definition = standardUI.components.get(name);
  if (!definition) throw new Error(`The standard catalog has no ${name}`);
  return definition.component;
}

const StandardTable = standard("Table");
const StandardTableCell = standard("TableCell");
type TableProps = GenerativeUIComponentProps<typeof standardUI, "Table">;
type TableCellProps = GenerativeUIComponentProps<
  typeof standardUI,
  "TableCell"
>;

/**
 * The block constructs of markdown, by the names micromark gives them, GFM's and maths' included.
 * Turned off, the markdown in a cell is read as one run of inline text.
 */
const BLOCK_CONSTRUCTS = [
  "blockQuote",
  "codeFenced",
  "codeIndented",
  "definition",
  "gfmFootnoteDefinition",
  "headingAtx",
  "htmlFlow",
  "list",
  "mathFlow",
  "setextUnderline",
  "table",
  "thematicBreak",
];

/**
 * A remark plugin: the markdown is read for inline marks only (links, emphasis, code, a bare
 * address), never for blocks, as GFM reads a table cell: "cells containing arbitrary text, in which
 * inlines are parsed" and "Block-level elements cannot be inserted in a table". A cell that reads
 * "1. Rust" stays those words, not a numbered list. micromark's own `disable.null` does it.
 */
export function remarkInlineOnly(this: { data(): unknown }) {
  const data = this.data() as { micromarkExtensions?: unknown[] };
  data.micromarkExtensions = [
    ...(data.micromarkExtensions ?? []),
    { disable: { null: BLOCK_CONSTRUCTS } },
  ];
}

const CELL_REMARK_PLUGINS: NonNullable<StreamdownProps["remarkPlugins"]> = [
  ...replyRemarkPlugins,
  remarkInlineOnly,
];

/**
 * Whether a cell's text could hold inline markdown: a link, emphasis, code, an escape, raw HTML or
 * an address GFM links by itself. Anything else is drawn as the catalog draws it, as plain text.
 */
export function mayHoldMarkdown(text: string): boolean {
  return /[*_`~[\]<\\]|https?:\/\/|www\.|mailto:/i.test(text);
}

/**
 * A cell's text, drawn by the renderer a Bot's reply uses, read for inline marks only. A link is the
 * reply's link: a new tab with no opener and no referrer, and never a `javascript:` or `data:` one.
 */
function CellMarkdown({ text }: { text: string }) {
  return (
    <BotMarkdown
      components={markdownComponents}
      mode="static"
      plugins={markdownPlugins}
      remarkPlugins={CELL_REMARK_PLUGINS}
    >
      {text}
    </BotMarkdown>
  );
}

/**
 * A number cell as a person reads it: its thousands grouped in the viewer's locale, every decimal
 * kept. CopilotKit's Table writes a number with `String()`, so 29625000 read as eight digits in a
 * row (staging, 2026-12-07). Grouping starts at five digits (CLDR's `min2`), so a year or a count
 * such as 2026 stays as it is written.
 */
const GROUPED = new Intl.NumberFormat(undefined, {
  useGrouping: "min2",
  maximumFractionDigits: 20,
});

export function cellNumber(value: number): string {
  return GROUPED.format(value);
}

/** Ids for the cells drawn here, apart from any id a Bot gives a component. */
const CELL_ID = "openbot-table-cell";

/**
 * The catalog's `Table`, with the markdown in a text cell drawn rather than shown as its source.
 *
 * WHY. A Bot asked for the top ten Hacker News stories drew a Table whose cells were
 * `[Story title](<https://…>) · [discuss](<https://news.ycombinator.com/item?id=…>)`, and CopilotKit's
 * Table drew every cell as plain text: brackets, parentheses and both addresses, and nothing to
 * click. A model writes a table's cells the way it writes a markdown table, where a cell is inline
 * markdown (GFM), and the same catalog's Text, Caption and Blockquote already take inline markdown.
 * The catalog tells the model only that a cell is "a string", so it is given what it wrote.
 *
 * HOW. The SDK's Table draws a `{ "componentId" }` cell as the element of that id in
 * `cellComponents`. A text cell that could hold markdown becomes such a cell, with the cell's
 * markdown drawn under an id of its own; the rest of the table, plain cells, numbers and the Bot's
 * own components, is drawn by the SDK exactly as before.
 */
export function A2UITable(props: TableProps) {
  const drawn: ReactElement[] = [];
  const cells: readonly (readonly unknown[])[] | undefined = props.rows;
  const rows = cells?.map((row, rowIndex) =>
    row.map((cell, columnIndex) => {
      if (typeof cell === "number" && Number.isFinite(cell))
        return cellNumber(cell);
      if (typeof cell !== "string" || !mayHoldMarkdown(cell)) return cell;
      const componentId = `${CELL_ID}:${rowIndex}:${columnIndex}`;
      drawn.push(<CellMarkdown key={componentId} text={cell} />);
      return { componentId };
    }),
  );
  if (drawn.length === 0)
    return <StandardTable {...props} rows={rows as TableProps["rows"]} />;
  // The SDK finds a cell's element by its key, so the Bot's own elements go in as they are.
  const own = Array.isArray(props.cellComponents) ? props.cellComponents : [];
  return (
    <StandardTable {...props} cellComponents={[...own, ...drawn]} rows={rows} />
  );
}

/** The catalog's `TableCell`, its `text` drawn as `Table` draws a text cell. */
export function A2UITableCell(props: TableCellProps) {
  const { text } = props;
  if (typeof text !== "string" || !mayHoldMarkdown(text))
    return <StandardTableCell {...props} />;
  return (
    <StandardTableCell {...props} text={undefined}>
      <CellMarkdown text={text} />
      {props.children}
    </StandardTableCell>
  );
}
