/**
 * How a figure is written on paper: 1,234 / 1.2K / $1,234 / 12% / 3 Mar 2026.
 *
 * The kinds' own rules (`shared/artifacts/format.ts`), the same ones the app draws with, so a figure
 * reads the same in the viewer and in its export. The page prints in one locale, so a deck reads the
 * same wherever it is exported.
 */
import {
  type FormatOptions as SharedFormatOptions,
  formatChange as sharedFormatChange,
  formatCompact as sharedFormatCompact,
  formatValue as sharedFormatValue,
} from "@openbot/shared/artifacts/format";
import type { CellValue } from "@openbot/shared/artifacts/kinds";

const LOCALE = "en-US";

export type FormatOptions = Omit<SharedFormatOptions, "locale">;

export function formatValue(
  value: CellValue | undefined,
  options: FormatOptions = {},
): string {
  return sharedFormatValue(value, { ...options, locale: LOCALE });
}

export function formatCompact(
  value: number,
  options: FormatOptions = {},
): string {
  return sharedFormatCompact(value, { ...options, locale: LOCALE });
}

export function formatChange(change: number): string {
  return sharedFormatChange(change, LOCALE);
}
