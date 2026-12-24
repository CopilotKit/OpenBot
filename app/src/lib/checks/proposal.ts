import {
  type CheckExtraction,
  type CheckValidation,
  checkExtractionSchema,
  checksToCsv,
  checkToSpreadsheetRow,
  maskCheckForLog,
  validateCheckBatch,
} from "@openbot/shared/check-extraction";
import { z } from "zod";

/**
 * Check extraction review: the skill whose grant offers the tools, the model-facing schemas, and
 * the sentences the review card answers with.
 *
 * Same coupling as skill-creator / bot-creator: the app gates tools on {@link CHECK_EXTRACT_SLUG},
 * and the fintech package ships a skill under that slug. Rename one without the other and the
 * feature silently does nothing.
 */

export const CHECK_EXTRACT_SLUG = "extract-check-to-sheet";

const APPROVED_MARKER = "Approved.";
const DECLINED_MARKER = "Declined.";

export const checkReviewAnswer = {
  approved: (input: { count: number; csv: string; flagsRemaining: number }) => {
    if (input.count < 1 || input.flagsRemaining !== 0) {
      throw new Error("Resolve all check validation flags before approval.");
    }
    return `${APPROVED_MARKER} ${input.count} check(s) confirmed. Write the spreadsheet next (CSV/xlsx via computer_send_file, or Google Sheets append when granted). Do not change amounts the person left alone.\n\nCSV:\n${input.csv}`;
  },
  declined: () =>
    `${DECLINED_MARKER} The person did not approve these checks. Ask what to change; do not write a spreadsheet.`,
  empty: () =>
    "Not shown: no checks were proposed. Extract fields from the attached image(s) and call review_check_extraction again.",
};

export function wasApproved(result: string): boolean {
  return result.startsWith(APPROVED_MARKER);
}

export function wasDeclined(result: string): boolean {
  return result.startsWith(DECLINED_MARKER);
}

/** One check as the model proposes it for the review card. */
export const proposedCheckSchema = checkExtractionSchema.extend({
  /**
   * Stored attachment path (`attachment://…`) or a browser-reachable image URL so the card can
   * show the photo beside the fields. Prefer the attachment path from the conversation.
   */
  imageUrl: z.string().nullable().optional(),
});

export type ProposedCheck = z.infer<typeof proposedCheckSchema>;

export const reviewChecksSchema = z.object({
  checks: z
    .array(proposedCheckSchema)
    .min(1)
    .describe(
      "One object per check photo. Batch several checks into one call — each becomes one spreadsheet row after approval.",
    ),
  caption: z
    .string()
    .optional()
    .describe(
      "One short line under the card title, e.g. why review is needed (amount mismatch, low confidence).",
    ),
});

export type ReviewChecks = z.infer<typeof reviewChecksSchema>;

export const validateChecksSchema = z.object({
  checks: z.array(checkExtractionSchema).min(1),
});

/**
 * Run validation and return a model-safe (account-masked) report. Used by `validate_check_extraction`.
 */
export function describeValidation(checks: CheckExtraction[]): string {
  const results = validateCheckBatch(checks);
  const lines: string[] = [];
  checks.forEach((check, i) => {
    const validation = results[i];
    if (!validation) return;
    const safe = maskCheckForLog(check);
    lines.push(
      `Check ${i + 1} (${safe.sourceImage ?? safe.checkNumber.value ?? "unnumbered"}): ${
        validation.ok ? "ok" : "needs review"
      }. flags=[${validation.flags.join(", ")}] fields=[${validation.flaggedFields.join(", ")}] amount=${
        validation.amount ?? "null"
      } date=${validation.dateIso ?? "null"} routing=${validation.routingNumber ?? "null"}`,
    );
    lines.push(`  masked fields: ${JSON.stringify(safe)}`);
  });
  lines.push(validationAdvice(results));
  return lines.join("\n");
}

function validationAdvice(results: CheckValidation[]): string {
  if (checksReadyForApproval(results)) {
    return "All checks validated. Call review_check_extraction so the person confirms before any spreadsheet write.";
  }
  return "One or more checks have flags. Call review_check_extraction with the fields as read (do not invent missing amounts). The person must resolve all flags or decline on the card.";
}

/** A nonempty batch must pass every validation before it can be approved. */
export function checksReadyForApproval(results: readonly CheckValidation[]): boolean {
  return results.length > 0 && results.every((result) => result.ok);
}

/** Build CSV for approved (possibly edited) checks; never export unresolved flags. */
export function approvedChecksCsv(
  checks: CheckExtraction[],
  approvedAt = new Date().toISOString(),
): { csv: string; flagsRemaining: number } {
  const results = validateCheckBatch(checks);
  if (!checksReadyForApproval(results)) {
    throw new Error("Resolve all check validation flags before approval.");
  }
  const rows = checks.flatMap((check, i) => {
    const validation = results[i];
    return validation
      ? [checkToSpreadsheetRow(check, validation, { approvedAt })]
      : [];
  });
  return { csv: checksToCsv(rows), flagsRemaining: 0 };
}
