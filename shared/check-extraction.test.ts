import { describe, expect, test } from "bun:test";
import {
  CHECK_SPREADSHEET_COLUMNS,
  type CheckExtraction,
  checkField,
  checksToCsv,
  checkToSpreadsheetRow,
  isValidAbaRoutingNumber,
  maskAccountNumber,
  maskCheckForLog,
  parseCheckDate,
  parseNumericAmount,
  parseWrittenAmount,
  reconcileAmounts,
  validateCheckBatch,
  validateCheckExtraction,
} from "./check-extraction";

/** Synthetic sample only — never a real customer check. */
function sampleCheck(
  overrides: Partial<CheckExtraction> = {},
): CheckExtraction {
  return {
    payee: checkField("Acme Supplies LLC", 0.95),
    amountNumeric: checkField("123.45", 0.96),
    amountWritten: checkField("One hundred twenty-three and 45/100", 0.94),
    date: checkField("03/15/2024", 0.93),
    memo: checkField("Invoice 4412", 0.9),
    checkNumber: checkField("1001", 0.97),
    payerBank: checkField("Example National Bank", 0.88),
    // Valid ABA checksum: 021000021 (Chase test routing commonly used in docs)
    routingNumber: checkField("021000021", 0.92),
    accountNumber: checkField("123456789012", 0.91),
    micrLine: checkField("⑆021000021⑆ 123456789012⑈ 1001", 0.85),
    sourceImage: "synthetic-check-1001.png",
    ...overrides,
  };
}

describe("ABA routing checksum", () => {
  test("accepts a known-valid routing number", () => {
    expect(isValidAbaRoutingNumber("021000021")).toBe(true);
  });

  test("rejects a wrong checksum", () => {
    expect(isValidAbaRoutingNumber("021000022")).toBe(false);
  });

  test("rejects non-9-digit values", () => {
    expect(isValidAbaRoutingNumber("12345")).toBe(false);
    expect(isValidAbaRoutingNumber("abcdefgh")).toBe(false);
  });
});

describe("amount reconciliation", () => {
  test("numeric and written amounts agree", () => {
    expect(
      reconcileAmounts("123.45", "One hundred twenty-three and 45/100"),
    ).toBe(123.45);
  });

  test("mismatched amounts return null — never pick a side", () => {
    expect(
      reconcileAmounts("200.00", "One hundred twenty-three and 45/100"),
    ).toBeNull();
  });

  test("requires both amounts to parse before returning a value", () => {
    expect(reconcileAmounts("123.45", "illegible")).toBeNull();
    expect(reconcileAmounts("??", "Fifty")).toBeNull();
    expect(reconcileAmounts(null, "Fifty")).toBeNull();
    expect(reconcileAmounts("50.00", null)).toBeNull();
    expect(reconcileAmounts("5,0", "Fifty")).toBeNull();
    expect(reconcileAmounts("50", "Fifty and 00/100 extra")).toBeNull();
  });

  test("parses numeric with currency and commas", () => {
    expect(parseNumericAmount("$1,234.50")).toBe(1234.5);
  });

  test("distinguishes whole dollars from explicitly written cents", () => {
    expect(reconcileAmounts("105", "One hundred and five dollars")).toBe(105);
    expect(reconcileAmounts("100.05", "One hundred and five")).toBeNull();
    expect(reconcileAmounts("100.05", "One hundred and five cents")).toBe(
      100.05,
    );
  });

  test("parses written thousands", () => {
    expect(parseWrittenAmount("One thousand two hundred and 00/100")).toBe(
      1200,
    );
  });

  test("refuses unknown written words rather than guessing", () => {
    expect(parseWrittenAmount("a bunch of dollars")).toBeNull();
  });
});

describe("date sanity", () => {
  const now = new Date("2024-06-01T12:00:00Z");

  test("parses US and ISO dates", () => {
    expect(parseCheckDate("03/15/2024", now)).toBe("2024-03-15");
    expect(parseCheckDate("2024-03-15", now)).toBe("2024-03-15");
  });

  test("rejects a date far in the future", () => {
    expect(parseCheckDate("01/01/2099", now)).toBeNull();
  });

  test("rejects an impossible calendar day", () => {
    expect(parseCheckDate("02/31/2024", now)).toBeNull();
  });
});

describe("validateCheckExtraction", () => {
  const now = new Date("2024-06-01T12:00:00Z");

  test("a clear synthetic check passes", () => {
    const result = validateCheckExtraction(sampleCheck(), { now });
    expect(result.ok).toBe(true);
    expect(result.amount).toBe(123.45);
    expect(result.dateIso).toBe("2024-03-15");
    expect(result.routingNumber).toBe("021000021");
    expect(result.flags).toEqual([]);
  });

  test("amount mismatch is flagged and never ok", () => {
    const result = validateCheckExtraction(
      sampleCheck({
        amountNumeric: checkField("999.00", 0.95),
      }),
      { now },
    );
    expect(result.ok).toBe(false);
    expect(result.flags).toContain("amount_mismatch");
    expect(result.amount).toBeNull();
  });

  test("unreadable amounts block approval and leave the export amount blank", () => {
    for (const check of [
      sampleCheck({ amountWritten: checkField("unreadable", 1) }),
      sampleCheck({ amountNumeric: checkField("???", 1) }),
    ]) {
      const result = validateCheckExtraction(check, { now });
      expect(result.ok).toBe(false);
      expect(result.flags).toContain("amount_unparsed");
      expect(result.amount).toBeNull();
      expect(checkToSpreadsheetRow(check, result).amount).toBe("");
    }
  });

  test("low confidence required fields are flagged", () => {
    const result = validateCheckExtraction(
      sampleCheck({
        payee: checkField("???", 0.2),
      }),
      { now },
    );
    expect(result.ok).toBe(false);
    expect(result.flags).toContain("low_confidence");
    expect(result.flaggedFields).toContain("payee");
  });

  test("illegible required field is flagged, not invented", () => {
    const result = validateCheckExtraction(
      sampleCheck({
        payee: checkField(null, 0.1),
      }),
      { now },
    );
    expect(result.ok).toBe(false);
    expect(result.flags).toContain("illegible_required");
  });

  test("invalid routing is flagged", () => {
    const result = validateCheckExtraction(
      sampleCheck({
        routingNumber: checkField("021000022", 0.9),
      }),
      { now },
    );
    expect(result.ok).toBe(false);
    expect(result.flags).toContain("routing_invalid");
  });

  test("duplicate check numbers in a batch are flagged", () => {
    const [first, second] = validateCheckBatch(
      [
        sampleCheck({ checkNumber: checkField("1001", 0.95) }),
        sampleCheck({ checkNumber: checkField("1001", 0.95) }),
      ],
      { now },
    );
    expect(first?.ok).toBe(true);
    expect(second?.flags).toContain("duplicate_check_number");
  });
});

describe("privacy masking", () => {
  test("masks account numbers in log copies", () => {
    const masked = maskCheckForLog(sampleCheck());
    expect(masked.accountNumber.value).toBe("••••9012");
    expect(masked.accountNumber.value).not.toContain("123456789012");
    expect(masked.micrLine.value).not.toContain("123456789012");
  });

  test("does not expose grouped or checksum-shaped accounts in OCR text", () => {
    const check = sampleCheck({
      accountNumber: checkField("123456780", 1),
      micrLine: checkField("⑆021000021⑆ 123456780⑈ 1001", 1),
      sidecarRawText: "Account 123 456 780",
    });
    const masked = maskCheckForLog(check);
    expect(JSON.stringify(masked)).not.toContain("123 456 780");
    expect(JSON.stringify(masked)).not.toContain("123456780");
    const row = checkToSpreadsheetRow(check, validateCheckExtraction(check));
    expect(row.micr_line).not.toContain("123456780");
  });

  test("short accounts become bullets", () => {
    expect(maskAccountNumber("12")).toBe("••••");
  });
});

describe("spreadsheet export", () => {
  test("columns stay stable and ordered", () => {
    expect(CHECK_SPREADSHEET_COLUMNS[0]).toBe("date");
    expect(CHECK_SPREADSHEET_COLUMNS).toContain("source_image");
    expect(CHECK_SPREADSHEET_COLUMNS).toContain("account_number_masked");
  });

  test("CSV includes header and masked account, never raw account", () => {
    const now = new Date("2024-06-01T12:00:00Z");
    const extraction = sampleCheck();
    const validation = validateCheckExtraction(extraction, { now });
    const row = checkToSpreadsheetRow(extraction, validation, {
      approvedAt: "2024-06-01T12:00:00.000Z",
    });
    const csv = checksToCsv([row]);
    expect(csv.startsWith("date,payee,amount,")).toBe(true);
    expect(csv).toContain("123.45");
    expect(csv).toContain("••••9012");
    expect(csv).not.toContain("123456789012");
    expect(csv).toContain("synthetic-check-1001.png");
  });
});
