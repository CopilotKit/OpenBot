import {
  type CheckExtraction,
  type CheckValidationFlag,
  checkField,
  LOW_CONFIDENCE,
  validateCheckBatch,
} from "@openbot/shared/check-extraction";
import { useEffect, useRef, useState } from "react";
import { Badge, GalleryFrame } from "@/components/gallery/frame";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { attachmentAddress } from "@/lib/channels/attachments";
import {
  approvedChecksCsv,
  checkReviewAnswer,
  checksReadyForApproval,
  type ProposedCheck,
  wasApproved,
  wasDeclined,
} from "@/lib/checks/proposal";

/**
 * Review card for check extraction: image beside editable fields; nothing is written to a
 * spreadsheet until Approve. Account numbers stay on this card; the tool answer the Bot receives
 * is the approved CSV with masked account columns.
 */

export type CheckReviewCardProps = {
  args: { checks?: ProposedCheck[]; caption?: string };
  respond?: (result: unknown) => Promise<void>;
  result?: string;
};

type EditableCheck = {
  /** Stable React key for this row; not written to the spreadsheet. */
  rowId: string;
  imageUrl: string | null;
  sourceImage: string | null;
  payee: string;
  amountNumeric: string;
  amountWritten: string;
  date: string;
  memo: string;
  checkNumber: string;
  payerBank: string;
  routingNumber: string;
  accountNumber: string;
  micrLine: string;
  confidences: Record<string, number>;
};

const FIELD_LABELS: {
  key: keyof EditableCheck;
  label: string;
  editable: boolean;
}[] = [
  { key: "payee", label: "Payee", editable: true },
  { key: "amountNumeric", label: "Amount", editable: true },
  { key: "amountWritten", label: "Written amount", editable: true },
  { key: "date", label: "Date", editable: true },
  { key: "memo", label: "Memo", editable: true },
  { key: "checkNumber", label: "Check number", editable: true },
  { key: "payerBank", label: "Payer / bank", editable: true },
  { key: "routingNumber", label: "Routing number", editable: true },
  { key: "accountNumber", label: "Account number", editable: true },
  { key: "micrLine", label: "MICR line", editable: true },
];

export function CheckReviewCard({
  args,
  respond,
  result,
}: CheckReviewCardProps) {
  const [sending, setSending] = useState<"approve" | "decline" | null>(null);
  const [edits, setEdits] = useState<EditableCheck[] | null>(null);

  const proposed = args.checks ?? [];
  const working =
    edits ?? proposed.map((check, index) => toEditable(check, index));

  if (result !== undefined) {
    const tone = wasApproved(result)
      ? "positive"
      : wasDeclined(result)
        ? "neutral"
        : "caution";
    return (
      <GalleryFrame
        action={<Badge tone={tone}>Done</Badge>}
        title={titleFor(proposed.length)}
      >
        <p className="text-sm">{summaryOfResult(result)}</p>
      </GalleryFrame>
    );
  }

  if (!respond) {
    return (
      <GalleryFrame title={titleFor(proposed.length)}>
        <p className="text-sm text-muted-foreground">Reading the check…</p>
      </GalleryFrame>
    );
  }

  if (proposed.length === 0) {
    return <EmptyProposal respond={respond} />;
  }

  const validations = validateCheckBatch(working.map(fromEditable));

  const canApprove = checksReadyForApproval(validations);

  const approve = async () => {
    if (!canApprove || sending) return;
    const checks = working.map(fromEditable);
    const { csv, flagsRemaining } = approvedChecksCsv(checks);
    setSending("approve");
    await answer(
      respond,
      checkReviewAnswer.approved({
        count: checks.length,
        csv,
        flagsRemaining,
      }),
    );
  };

  const decline = async () => {
    setSending("decline");
    await answer(respond, checkReviewAnswer.declined());
  };

  const setField = (index: number, key: keyof EditableCheck, value: string) => {
    setEdits((prev) => {
      const base = prev ?? working;
      return base.map((row, i) =>
        i === index
          ? {
              ...row,
              [key]: value,
              confidences: {
                ...row.confidences,
                [key]: 0,
              },
            }
          : row,
      );
    });
  };

  const verifyField = (index: number, key: keyof EditableCheck) => {
    setEdits((prev) =>
      (prev ?? working).map((row, i) =>
        i === index
          ? { ...row, confidences: { ...row.confidences, [key]: 1 } }
          : row,
      ),
    );
  };

  return (
    <GalleryFrame
      action={<Badge tone="caution">Waiting on you</Badge>}
      caption={
        args.caption?.trim() ||
        "Nothing is written to a spreadsheet until you approve."
      }
      title={titleFor(proposed.length)}
    >
      <ul className="flex flex-col gap-6">
        {working.map((check, index) => {
          const validation = validations[index] ?? {
            ok: false,
            flags: [],
            flaggedFields: [],
            amount: null,
            dateIso: null,
            routingNumber: null,
          };
          return (
            <li
              className="grid gap-4 sm:grid-cols-[minmax(0,11rem)_1fr]"
              key={check.rowId}
            >
              <CheckImage alt={`Check ${index + 1}`} src={check.imageUrl} />
              <div className="min-w-0">
                <div className="mb-2 flex flex-wrap items-center gap-2">
                  <p className="text-sm font-medium">
                    Check {index + 1}
                    {check.checkNumber ? ` · #${check.checkNumber}` : ""}
                  </p>
                  {validation.flags.length > 0 ? (
                    <FlagList flags={validation.flags} />
                  ) : (
                    <Badge tone="positive">Looks consistent</Badge>
                  )}
                </div>
                <div className="grid gap-2">
                  {FIELD_LABELS.map(({ key, label }) => {
                    const confidence = check.confidences[key] ?? 1;
                    const flagged = validation.flaggedFields.includes(key);
                    const needsConfirmation =
                      confidence < LOW_CONFIDENCE &&
                      String(check[key] ?? "").trim() !== "";
                    return (
                      <div className="grid gap-1" key={key}>
                        <Label
                          className={
                            flagged
                              ? "text-warning text-xs"
                              : "text-muted-foreground text-xs"
                          }
                          htmlFor={`check-${index}-${key}`}
                        >
                          {label}
                          {flagged ? " · needs a look" : ""}
                        </Label>
                        <Input
                          id={`check-${index}-${key}`}
                          value={String(check[key] ?? "")}
                          onChange={(event) =>
                            setField(index, key, event.target.value)
                          }
                          disabled={Boolean(sending)}
                          autoComplete="off"
                          spellCheck={key === "payee" || key === "memo"}
                        />
                        {needsConfirmation && (
                          <Button
                            disabled={Boolean(sending)}
                            onClick={() => verifyField(index, key)}
                            size="sm"
                            variant="outline"
                          >
                            Confirm {label.toLowerCase()} from check
                          </Button>
                        )}
                      </div>
                    );
                  })}
                </div>
              </div>
            </li>
          );
        })}
      </ul>

      {!canApprove && (
        <p className="mt-4 text-sm text-warning" role="status">
          Resolve all flagged fields before approving, or decline if they cannot
          be verified.
        </p>
      )}
      <div className="mt-4 flex justify-end gap-2">
        <Button
          disabled={Boolean(sending)}
          onClick={() => void decline()}
          size="sm"
          variant="outline"
        >
          {sending === "decline" ? "…" : "Don't write"}
        </Button>
        <Button
          disabled={Boolean(sending) || !canApprove}
          onClick={() => void approve()}
          size="sm"
        >
          {sending === "approve" ? "Approving…" : "Approve and continue"}
        </Button>
      </div>
    </GalleryFrame>
  );
}

function FlagList({ flags }: { flags: CheckValidationFlag[] }) {
  return (
    <span className="flex flex-wrap gap-1">
      {flags.map((flag) => (
        <Badge key={flag} tone="caution">
          {flag.replaceAll("_", " ")}
        </Badge>
      ))}
    </span>
  );
}

function CheckImage({ src, alt }: { src: string | null; alt: string }) {
  if (!src) {
    return (
      <div className="flex aspect-[2/1] items-center justify-center rounded-md border border-border bg-muted/40 text-muted-foreground text-xs">
        No image
      </div>
    );
  }
  const address = attachmentAddress(src);
  return (
    <img
      alt={alt}
      className="aspect-[2/1] w-full rounded-md border border-border object-contain bg-muted/40"
      src={address}
    />
  );
}

function EmptyProposal({
  respond,
}: {
  respond: (result: unknown) => Promise<void>;
}) {
  const answered = useRef(false);
  useEffect(() => {
    if (answered.current) return;
    answered.current = true;
    void answer(respond, checkReviewAnswer.empty());
  }, [respond]);
  return (
    <GalleryFrame
      action={<Badge tone="negative">Not shown</Badge>}
      title="Checks"
    >
      <p className="text-sm">
        The Bot proposed no checks to review. Nothing was written.
      </p>
    </GalleryFrame>
  );
}

function titleFor(count: number): string {
  if (count <= 0) return "Review checks";
  if (count === 1) return "Review check";
  return `Review ${count} checks`;
}

function summaryOfResult(result: string): string {
  if (wasApproved(result)) {
    const match = /^Approved\.\s+([^.]+)\./.exec(result);
    return match?.[1]
      ? `${match[1]}. Spreadsheet write is next.`
      : "Approved. Spreadsheet write is next.";
  }
  if (wasDeclined(result)) return "You declined. Nothing was written.";
  return result;
}

function toEditable(check: ProposedCheck, index: number): EditableCheck {
  const source = check.sourceImage?.trim() || check.imageUrl?.trim() || "";
  const number = check.checkNumber.value?.trim() || "";
  return {
    rowId: `check-${number || "n"}-${source || "img"}-${index}`,
    imageUrl: check.imageUrl ?? null,
    sourceImage: check.sourceImage ?? null,
    payee: check.payee.value ?? "",
    amountNumeric: check.amountNumeric.value ?? "",
    amountWritten: check.amountWritten.value ?? "",
    date: check.date.value ?? "",
    memo: check.memo.value ?? "",
    checkNumber: check.checkNumber.value ?? "",
    payerBank: check.payerBank.value ?? "",
    routingNumber: check.routingNumber.value ?? "",
    accountNumber: check.accountNumber.value ?? "",
    micrLine: check.micrLine.value ?? "",
    confidences: {
      payee: check.payee.confidence,
      amountNumeric: check.amountNumeric.confidence,
      amountWritten: check.amountWritten.confidence,
      date: check.date.confidence,
      memo: check.memo.confidence,
      checkNumber: check.checkNumber.confidence,
      payerBank: check.payerBank.confidence,
      routingNumber: check.routingNumber.confidence,
      accountNumber: check.accountNumber.confidence,
      micrLine: check.micrLine.confidence,
    },
  };
}

function fromEditable(row: EditableCheck): CheckExtraction {
  const conf = (key: string, fallback = 1) => row.confidences[key] ?? fallback;
  return {
    payee: checkField(emptyToNull(row.payee), conf("payee")),
    amountNumeric: checkField(
      emptyToNull(row.amountNumeric),
      conf("amountNumeric"),
    ),
    amountWritten: checkField(
      emptyToNull(row.amountWritten),
      conf("amountWritten"),
    ),
    date: checkField(emptyToNull(row.date), conf("date")),
    memo: checkField(emptyToNull(row.memo), conf("memo")),
    checkNumber: checkField(emptyToNull(row.checkNumber), conf("checkNumber")),
    payerBank: checkField(emptyToNull(row.payerBank), conf("payerBank")),
    routingNumber: checkField(
      emptyToNull(row.routingNumber),
      conf("routingNumber"),
    ),
    accountNumber: checkField(
      emptyToNull(row.accountNumber),
      conf("accountNumber"),
    ),
    micrLine: checkField(emptyToNull(row.micrLine), conf("micrLine")),
    sourceImage: row.sourceImage,
  };
}

function emptyToNull(value: string): string | null {
  const trimmed = value.trim();
  return trimmed === "" ? null : trimmed;
}

function answer(
  respond: (result: unknown) => Promise<void>,
  sentence: string,
): Promise<void> {
  return respond(sentence).catch(() => {});
}
