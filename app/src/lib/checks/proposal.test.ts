import { describe, expect, test } from "bun:test";
import {
  type CheckExtraction,
  checkField,
} from "@openbot/shared/check-extraction";
import {
  approvedChecksCsv,
  checkReviewAnswer,
  describeValidation,
  wasApproved,
  wasDeclined,
} from "./proposal";

function sample(): CheckExtraction {
  return {
    payee: checkField("Acme Supplies LLC", 0.95),
    amountNumeric: checkField("50.00", 0.96),
    amountWritten: checkField("Fifty and 00/100", 0.94),
    date: checkField("2024-03-15", 0.93),
    memo: checkField(null, 0.5),
    checkNumber: checkField("42", 0.97),
    payerBank: checkField("Example Bank", 0.8),
    routingNumber: checkField("021000021", 0.92),
    accountNumber: checkField("999888777666", 0.91),
    micrLine: checkField(null, 0.4),
    sourceImage: "synthetic-check-42.png",
  };
}

describe("check review answers", () => {
  test("approved CSV masks the account and is readable as approved", () => {
    const { csv, flagsRemaining } = approvedChecksCsv(
      [sample()],
      "2024-06-01T00:00:00.000Z",
    );
    expect(flagsRemaining).toBe(0);
    expect(csv).toContain("50.00");
    expect(csv).toContain("••••7666");
    expect(csv).not.toContain("999888777666");
    const answer = checkReviewAnswer.approved({
      count: 1,
      csv,
      flagsRemaining,
    });
    expect(wasApproved(answer)).toBe(true);
    expect(wasDeclined(answer)).toBe(false);
  });

  test("validation report never includes the raw account number", () => {
    const report = describeValidation([sample()]);
    expect(report).toContain("ok");
    expect(report).toContain("••••7666");
    expect(report).not.toContain("999888777666");
  });

  test("declined marker", () => {
    expect(wasDeclined(checkReviewAnswer.declined())).toBe(true);
  });
});
