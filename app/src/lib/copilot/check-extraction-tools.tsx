import { useFrontendTool, useHumanInTheLoop } from "@copilotkit/react-core/v2";
import { CheckReviewCard } from "@/components/checks/check-review-card";
import {
  CHECK_EXTRACT_SLUG,
  describeValidation,
  reviewChecksSchema,
  validateChecksSchema,
} from "@/lib/checks/proposal";
import { type OfferRule, useOfferedTo } from "@/lib/copilot/bot-offer";

/**
 * Check photo → structured fields → human review → spreadsheet.
 *
 * Offered only while the Bot holds `extract-check-to-sheet`. Validation runs in the browser so
 * account numbers never need a server round-trip for checksum math; the review card suspends the
 * run until the person approves or declines. Spreadsheet write stays a separate step
 * (`computer_send_file` / Sheets) so approvals and grants still apply.
 */

const extracting: OfferRule = (bot) => bot.skills.has(CHECK_EXTRACT_SLUG);

const OFFERED: Readonly<Record<string, OfferRule>> = {
  validate_check_extraction: extracting,
  review_check_extraction: extracting,
};

export function CheckExtractionTools() {
  useOfferedTo(OFFERED);

  useFrontendTool({
    name: "validate_check_extraction",
    description:
      "Validate structured check fields before asking the person to approve: amount digits vs written amount, date sanity, ABA routing checksum, duplicate check numbers in the batch, and low-confidence fields. Returns a masked report — never invent a missing amount; call review_check_extraction next.",
    parameters: validateChecksSchema,
    handler: async ({ checks }) => describeValidation(checks),
  });

  useHumanInTheLoop({
    name: "review_check_extraction",
    description:
      "Put extracted check fields in front of the person to review. Shows each check image beside editable fields. Nothing is written to a spreadsheet unless they approve a batch without unresolved validation flags. Call once after validate_check_extraction (or when flags need a human). For several checks, pass them all in one call — each becomes one row.",
    parameters: reviewChecksSchema,
    render: CheckReviewRender,
  });

  return null;
}

function CheckReviewRender(props: {
  args: Partial<{ checks: unknown; caption?: string }>;
  respond?: (result: unknown) => Promise<void>;
  result?: string;
}) {
  const parsed = reviewChecksSchema.safeParse({
    checks: props.args.checks ?? [],
    caption: props.args.caption,
  });
  return (
    <CheckReviewCard
      args={
        parsed.success
          ? parsed.data
          : { checks: [], caption: props.args.caption }
      }
      respond={props.respond}
      result={props.result}
    />
  );
}
