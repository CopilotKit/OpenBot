import { z } from "zod";

/**
 * Structured check extraction: schema, validation, privacy masking, and spreadsheet columns.
 *
 * A Bot (or optional local OCR sidecar) proposes fields from a check photo. These helpers decide
 * whether the proposal is honest enough to show a person, never invent a missing amount, and keep
 * account numbers out of logs and tool results that leave the browser.
 *
 * Tests use synthetic sample checks only — never real customer images or account numbers.
 */

/** Confidence below this is treated as illegible unless the person overrides it on the review card. */
export const LOW_CONFIDENCE = 0.7;

/** Spreadsheet columns, in export order. Stable: append new columns at the end only. */
export const CHECK_SPREADSHEET_COLUMNS = [
  "date",
  "payee",
  "amount",
  "written_amount",
  "memo",
  "check_number",
  "payer_bank",
  "routing_number",
  "account_number_masked",
  "micr_line",
  "confidence",
  "flags",
  "source_image",
  "approved_at",
] as const;

export type CheckSpreadsheetColumn = (typeof CHECK_SPREADSHEET_COLUMNS)[number];

const confidenceSchema = z.number().min(0).max(1);

/** One field the model (or sidecar) read, with how sure it is. */
export const checkFieldSchema = z.object({
  value: z.string().nullable(),
  confidence: confidenceSchema,
});

/**
 * Extracted check fields. Null means unread / illegible — never a guess.
 *
 * `accountNumber` may be present for validation and the review card; every outbound log or tool
 * result must run through {@link maskCheckForLog} first.
 */
export const checkExtractionSchema = z.object({
  payee: checkFieldSchema,
  amountNumeric: checkFieldSchema,
  amountWritten: checkFieldSchema,
  date: checkFieldSchema,
  memo: checkFieldSchema,
  checkNumber: checkFieldSchema,
  payerBank: checkFieldSchema,
  routingNumber: checkFieldSchema,
  accountNumber: checkFieldSchema,
  micrLine: checkFieldSchema,
  /** Attachment path or filename the row came from, for the spreadsheet's source column. */
  sourceImage: z.string().nullable().optional(),
  /** Optional sidecar pass (PaddleOCR / RapidOCR / Ollama). Absent when vision-only. */
  sidecarRawText: z.string().nullable().optional(),
});

export type CheckField = z.infer<typeof checkFieldSchema>;
export type CheckExtraction = z.infer<typeof checkExtractionSchema>;

export type CheckValidationFlag =
  | "low_confidence"
  | "amount_mismatch"
  | "amount_unparsed"
  | "date_invalid"
  | "routing_invalid"
  | "duplicate_check_number"
  | "illegible_required";

export type CheckValidation = {
  ok: boolean;
  flags: CheckValidationFlag[];
  /** Fields that must not be guessed: low confidence, missing required, or mismatched. */
  flaggedFields: string[];
  /** Normalized numeric amount when digits and words agree; otherwise null. */
  amount: number | null;
  /** ISO date (YYYY-MM-DD) when the date parses and is sane; otherwise null. */
  dateIso: string | null;
  /** ABA routing number when it passes the checksum; otherwise null. */
  routingNumber: string | null;
};

const REQUIRED_FIELDS = [
  "payee",
  "amountNumeric",
  "amountWritten",
  "date",
] as const;

/**
 * Validate one extracted check. Never invents values: a mismatch or low confidence becomes a flag.
 */
export function validateCheckExtraction(
  extraction: CheckExtraction,
  options: {
    /** Other check numbers already seen in this batch (same payer/bank when known). */
    seenCheckNumbers?: ReadonlySet<string>;
    /** Reference "today" for date sanity (defaults to now). */
    now?: Date;
    lowConfidence?: number;
  } = {},
): CheckValidation {
  const low = options.lowConfidence ?? LOW_CONFIDENCE;
  const flags = new Set<CheckValidationFlag>();
  const flaggedFields = new Set<string>();

  for (const name of REQUIRED_FIELDS) {
    const field = extraction[name];
    if (field.value == null || field.value.trim() === "") {
      flags.add("illegible_required");
      flaggedFields.add(name);
    } else if (field.confidence < low) {
      flags.add("low_confidence");
      flaggedFields.add(name);
    }
  }

  for (const [name, field] of Object.entries(extraction)) {
    if (
      field &&
      typeof field === "object" &&
      "confidence" in field &&
      typeof field.confidence === "number" &&
      field.value != null &&
      field.value.trim() !== "" &&
      field.confidence < low
    ) {
      flags.add("low_confidence");
      flaggedFields.add(name);
    }
  }

  const amount = reconcileAmounts(
    extraction.amountNumeric.value,
    extraction.amountWritten.value,
  );
  if (
    extraction.amountNumeric.value?.trim() &&
    extraction.amountWritten.value?.trim()
  ) {
    if (amount === null) {
      flags.add("amount_mismatch");
      flaggedFields.add("amountNumeric");
      flaggedFields.add("amountWritten");
    }
  } else if (
    extraction.amountNumeric.value?.trim() ||
    extraction.amountWritten.value?.trim()
  ) {
    // One side present: still try to parse; do not invent the other.
    if (amount === null) flags.add("amount_unparsed");
  }

  const dateIso = parseCheckDate(extraction.date.value, options.now);
  if (extraction.date.value?.trim() && dateIso === null) {
    flags.add("date_invalid");
    flaggedFields.add("date");
  }

  const routing = normalizeRouting(extraction.routingNumber.value);
  if (extraction.routingNumber.value?.trim()) {
    if (!routing || !isValidAbaRoutingNumber(routing)) {
      flags.add("routing_invalid");
      flaggedFields.add("routingNumber");
    }
  }

  const checkNo = extraction.checkNumber.value?.trim();
  if (checkNo && options.seenCheckNumbers?.has(checkNo)) {
    flags.add("duplicate_check_number");
    flaggedFields.add("checkNumber");
  }

  const blocking = [...flags].some(
    (f) =>
      f === "amount_mismatch" ||
      f === "illegible_required" ||
      f === "date_invalid" ||
      f === "routing_invalid",
  );

  return {
    ok: !blocking && flags.size === 0,
    flags: [...flags],
    flaggedFields: [...flaggedFields],
    amount,
    dateIso,
    routingNumber: routing && isValidAbaRoutingNumber(routing) ? routing : null,
  };
}

/**
 * Validate a batch: each check is validated, and check numbers are tracked for duplicates.
 */
export function validateCheckBatch(
  extractions: readonly CheckExtraction[],
  options: { now?: Date; lowConfidence?: number } = {},
): CheckValidation[] {
  const seen = new Set<string>();
  const results: CheckValidation[] = [];
  for (const extraction of extractions) {
    const result = validateCheckExtraction(extraction, {
      ...options,
      seenCheckNumbers: seen,
    });
    results.push(result);
    const checkNo = extraction.checkNumber.value?.trim();
    if (checkNo) seen.add(checkNo);
  }
  return results;
}

/**
 * ABA routing number checksum (9 digits).
 * 3*(d1+d4+d7) + 7*(d2+d5+d8) + (d3+d6+d9) ≡ 0 (mod 10).
 */
export function isValidAbaRoutingNumber(routing: string): boolean {
  const digits = routing.replace(/\D/g, "");
  if (!/^\d{9}$/.test(digits)) return false;
  const d = [...digits].map((c) => Number(c));
  const at = (i: number) => d[i] ?? 0;
  const sum =
    3 * (at(0) + at(3) + at(6)) +
    7 * (at(1) + at(4) + at(7)) +
    (at(2) + at(5) + at(8));
  return sum % 10 === 0;
}

function normalizeRouting(value: string | null | undefined): string | null {
  if (value == null) return null;
  const digits = value.replace(/\D/g, "");
  return digits.length === 0 ? null : digits;
}

/**
 * Parse a check date into YYYY-MM-DD. Rejects dates more than one day in the future or more than
 * 10 years in the past (relative to `now`).
 */
export function parseCheckDate(
  value: string | null | undefined,
  now: Date = new Date(),
): string | null {
  if (value == null || !value.trim()) return null;
  const trimmed = value.trim();
  const iso = trimmed.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  const us = trimmed.match(/^(\d{1,2})[/\-.](\d{1,2})[/\-.](\d{2,4})$/);
  let year: number;
  let month: number;
  let day: number;
  if (iso) {
    year = Number(iso[1]);
    month = Number(iso[2]);
    day = Number(iso[3]);
  } else if (us) {
    month = Number(us[1]);
    day = Number(us[2]);
    year = Number(us[3]);
    if (year < 100) year += year >= 70 ? 1900 : 2000;
  } else {
    return null;
  }
  if (month < 1 || month > 12 || day < 1 || day > 31) return null;
  const date = new Date(Date.UTC(year, month - 1, day));
  if (
    date.getUTCFullYear() !== year ||
    date.getUTCMonth() !== month - 1 ||
    date.getUTCDate() !== day
  ) {
    return null;
  }
  const startOfToday = Date.UTC(
    now.getUTCFullYear(),
    now.getUTCMonth(),
    now.getUTCDate(),
  );
  const oneDay = 24 * 60 * 60 * 1000;
  const tenYears = 3650 * oneDay;
  const t = date.getTime();
  if (t > startOfToday + oneDay) return null;
  if (t < startOfToday - tenYears) return null;
  return `${year.toString().padStart(4, "0")}-${month.toString().padStart(2, "0")}-${day.toString().padStart(2, "0")}`;
}

/**
 * Reconcile numeric and written amounts. Returns the agreed dollars, or null when they disagree
 * or cannot be parsed. Never picks one side over the other.
 */
export function reconcileAmounts(
  numeric: string | null | undefined,
  written: string | null | undefined,
): number | null {
  const fromDigits = parseNumericAmount(numeric);
  const fromWords = parseWrittenAmount(written);
  if (fromDigits == null && fromWords == null) return null;
  if (fromDigits != null && fromWords != null) {
    return nearlyEqualMoney(fromDigits, fromWords) ? fromDigits : null;
  }
  // Only one side readable: return it, but callers still flag if the other side was expected.
  return fromDigits ?? fromWords;
}

export function parseNumericAmount(
  value: string | null | undefined,
): number | null {
  if (value == null || !value.trim()) return null;
  const cleaned = value
    .replace(/\$/g, "")
    .replace(/,/g, "")
    .replace(/\s/g, "")
    .trim();
  if (!/^-?\d+(\.\d{1,2})?$/.test(cleaned)) return null;
  const n = Number(cleaned);
  return Number.isFinite(n) ? roundMoney(n) : null;
}

const ONES: Record<string, number> = {
  zero: 0,
  one: 1,
  two: 2,
  three: 3,
  four: 4,
  five: 5,
  six: 6,
  seven: 7,
  eight: 8,
  nine: 9,
  ten: 10,
  eleven: 11,
  twelve: 12,
  thirteen: 13,
  fourteen: 14,
  fifteen: 15,
  sixteen: 16,
  seventeen: 17,
  eighteen: 18,
  nineteen: 19,
};

const TENS: Record<string, number> = {
  twenty: 20,
  thirty: 30,
  forty: 40,
  fifty: 50,
  sixty: 60,
  seventy: 70,
  eighty: 80,
  ninety: 90,
};

/**
 * Parse a US-check legal amount ("One hundred twenty-three and 45/100") into dollars.
 * Incomplete or ambiguous phrases return null rather than a guess.
 */
export function parseWrittenAmount(
  value: string | null | undefined,
): number | null {
  if (value == null || !value.trim()) return null;
  let text = value
    .toLowerCase()
    .replace(/\$/g, "")
    .replace(/,/g, " ")
    .replace(/-/g, " ")
    .replace(/\bdollars?\b/g, " ")
    .replace(/\bonly\b/g, " ")
    .replace(/\s+/g, " ")
    .trim();

  let cents = 0;
  const frac = text.match(/\band\s+(\d{1,2})\s*\/\s*100\b/);
  if (frac) {
    cents = Number(frac[1]);
    text = text.slice(0, frac.index).trim();
  } else {
    const centsWords = text.match(/\band\s+(.+)$/);
    if (centsWords) {
      const c = parseUnderThousand((centsWords[1] ?? "").trim());
      if (c == null || c >= 100) return null;
      cents = c;
      text = text.slice(0, centsWords.index).trim();
    }
  }

  const dollars = parseUnderMillion(text);
  if (dollars == null) return null;
  return roundMoney(dollars + cents / 100);
}

function parseUnderMillion(text: string): number | null {
  if (!text) return 0;
  const million = text.split(/\bmillion\b/);
  if (million.length > 2) return null;
  if (million.length === 2) {
    const left = parseUnderThousand((million[0] ?? "").trim());
    const right = parseUnderThousand((million[1] ?? "").trim());
    if (left == null || right == null) return null;
    return left * 1_000_000 + right;
  }
  const thousand = text.split(/\bthousand\b/);
  if (thousand.length > 2) return null;
  if (thousand.length === 2) {
    const left = parseUnderThousand((thousand[0] ?? "").trim());
    const right = parseUnderThousand((thousand[1] ?? "").trim());
    if (left == null || right == null) return null;
    return left * 1000 + right;
  }
  return parseUnderThousand(text);
}

function parseUnderThousand(text: string): number | null {
  if (!text) return 0;
  const words = text
    .replace(/\band\b/g, " ")
    .split(/\s+/)
    .filter(Boolean);
  if (words.length === 0) return 0;
  let total = 0;
  let current = 0;
  for (const word of words) {
    if (Object.hasOwn(ONES, word)) {
      current += ONES[word] ?? 0;
    } else if (Object.hasOwn(TENS, word)) {
      current += TENS[word] ?? 0;
    } else if (word === "hundred") {
      if (current === 0) return null;
      current *= 100;
    } else {
      return null;
    }
  }
  total += current;
  return total;
}

function roundMoney(n: number): number {
  return Math.round(n * 100) / 100;
}

function nearlyEqualMoney(a: number, b: number): boolean {
  return Math.abs(a - b) < 0.005;
}

/** Mask an account number for display and logs: keep last 4 when long enough. */
export function maskAccountNumber(
  value: string | null | undefined,
): string | null {
  if (value == null || !value.trim()) return null;
  const digits = value.replace(/\s+/g, "");
  if (digits.length <= 4) return "••••";
  return `••••${digits.slice(-4)}`;
}

/**
 * Copy safe for logs, chat tool results, and audit text: account number masked, raw MICR account
 * portion masked when the MICR line is present.
 */
export function maskCheckForLog(extraction: CheckExtraction): CheckExtraction {
  const account = maskAccountNumber(extraction.accountNumber.value);
  return {
    ...extraction,
    accountNumber: {
      value: account,
      confidence: extraction.accountNumber.confidence,
    },
    micrLine: {
      value: maskMicrAccount(extraction.micrLine.value),
      confidence: extraction.micrLine.confidence,
    },
    sidecarRawText: extraction.sidecarRawText
      ? maskAccountInText(
          extraction.sidecarRawText,
          extraction.accountNumber.value,
        )
      : extraction.sidecarRawText,
  };
}

function maskMicrAccount(micr: string | null | undefined): string | null {
  if (micr == null || !micr.trim()) return null;
  // US MICR often: ⑆routing⑆ account⑈ check — mask long digit runs that are not the 9-digit routing.
  return micr.replace(/\d{5,}/g, (run) =>
    run.length === 9 && isValidAbaRoutingNumber(run)
      ? run
      : (maskAccountNumber(run) ?? "••••"),
  );
}

function maskAccountInText(
  text: string,
  account: string | null | undefined,
): string {
  let out = text;
  if (account?.trim()) {
    const digits = account.replace(/\s+/g, "");
    if (digits.length >= 4) {
      out = out.split(digits).join(maskAccountNumber(digits) ?? "••••");
    }
  }
  return out.replace(/\b\d{8,17}\b/g, (run) =>
    run.length === 9 && isValidAbaRoutingNumber(run)
      ? run
      : (maskAccountNumber(run) ?? "••••"),
  );
}

/** One spreadsheet row from an approved extraction + its validation. */
export function checkToSpreadsheetRow(
  extraction: CheckExtraction,
  validation: CheckValidation,
  options: { approvedAt?: string } = {},
): Record<CheckSpreadsheetColumn, string> {
  const masked = maskCheckForLog(extraction);
  const amount =
    validation.amount != null
      ? validation.amount.toFixed(2)
      : (parseNumericAmount(extraction.amountNumeric.value)?.toFixed(2) ?? "");
  const confidences = [
    extraction.payee,
    extraction.amountNumeric,
    extraction.amountWritten,
    extraction.date,
    extraction.memo,
    extraction.checkNumber,
    extraction.payerBank,
    extraction.routingNumber,
    extraction.accountNumber,
    extraction.micrLine,
  ].map((f) => f.confidence);
  const minConf = Math.min(...confidences);
  return {
    date: validation.dateIso ?? extraction.date.value?.trim() ?? "",
    payee: extraction.payee.value?.trim() ?? "",
    amount,
    written_amount: extraction.amountWritten.value?.trim() ?? "",
    memo: extraction.memo.value?.trim() ?? "",
    check_number: extraction.checkNumber.value?.trim() ?? "",
    payer_bank: extraction.payerBank.value?.trim() ?? "",
    routing_number: validation.routingNumber ?? "",
    account_number_masked: masked.accountNumber.value ?? "",
    micr_line: masked.micrLine.value ?? "",
    confidence: minConf.toFixed(2),
    flags: validation.flags.join("|"),
    source_image: extraction.sourceImage?.trim() ?? "",
    approved_at: options.approvedAt ?? new Date().toISOString(),
  };
}

/** RFC 4180 CSV for one or more approved rows. */
export function checksToCsv(
  rows: readonly Record<CheckSpreadsheetColumn, string>[],
): string {
  const escapeCsvCell = (cell: string) => {
    const safe =
      /^[=+\-@\t\r]/.test(cell) || cell.includes("\n") ? `'${cell}` : cell;
    if (/[",\n\r]/.test(safe)) return `"${safe.replace(/"/g, '""')}"`;
    return safe;
  };
  const header = CHECK_SPREADSHEET_COLUMNS.join(",");
  const body = rows
    .map((row) =>
      CHECK_SPREADSHEET_COLUMNS.map((col) =>
        escapeCsvCell(row[col] ?? ""),
      ).join(","),
    )
    .join("\n");
  return `${header}\n${body}\n`;
}

/** Empty field helper for synthetic fixtures and partial proposals. */
export function checkField(
  value: string | null,
  confidence: number,
): CheckField {
  return { value, confidence };
}
