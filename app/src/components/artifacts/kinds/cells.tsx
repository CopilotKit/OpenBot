import { formatValue } from "@openbot/shared/artifacts/format";
import type { CellValue, Column } from "@openbot/shared/artifacts/kinds";
import { isWebAddress } from "@/components/gallery/frame";

/** Number-like columns line up on the right, as a spreadsheet does. */
export function isNumeric(column: Pick<Column, "type">): boolean {
  return (
    column.type === "number" ||
    column.type === "currency" ||
    column.type === "percent"
  );
}

export function alignOf(column: Column): "left" | "right" | "center" {
  if (column.align) return column.align;
  if (isNumeric(column)) return "right";
  if (column.type === "boolean") return "center";
  return "left";
}

export const ALIGN_CLASS = {
  left: "text-left",
  right: "text-right tabular-nums",
  center: "text-center",
} as const;

/** One cell as a person reads it: formatted for its column, a link when it is one. */
export function CellText({
  value,
  column,
}: {
  value: CellValue | undefined;
  column: Column;
}) {
  if (value === null || value === undefined || value === "") {
    return (
      <>
        <span aria-hidden="true" className="text-muted-foreground">
          –
        </span>
        <span className="sr-only">Empty</span>
      </>
    );
  }
  if (column.type === "link" && isWebAddress(value)) {
    return (
      <a
        className="break-all text-primary underline-offset-2 hover:underline"
        href={value}
        rel="noreferrer noopener"
        target="_blank"
      >
        {value.replace(/^https?:\/\//, "")}
      </a>
    );
  }
  return (
    <>
      {formatValue(value, {
        format: column.type,
        currency: column.currency,
        decimals: column.decimals,
      })}
    </>
  );
}
