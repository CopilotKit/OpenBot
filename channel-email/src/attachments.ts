/**
 * Attachment handoff for later pipelines (bank-statement → check OCR → QBO).
 *
 * This package does not run OCR. It normalises inbound attachments so a
 * downstream consumer can take `AttachmentHandoff` and start that work.
 */

export type AttachmentHandoff = {
  /** Stable id for this attachment within the inbound message. */
  id: string;
  filename: string;
  mimeType: string;
  sizeBytes: number;
  /** Raw bytes when available in-process; omit when only a fetch URL exists. */
  bytes?: Uint8Array;
  /** Provider-specific fetch handle (Gmail attachmentId, IMAP part, …). */
  providerRef?: string;
  /** Hint for statement / check pipelines: pdf, image, other. */
  kind: "pdf" | "image" | "other";
};

export function classifyAttachment(input: {
  filename: string;
  mimeType: string;
}): AttachmentHandoff["kind"] {
  const mime = input.mimeType.toLowerCase();
  const name = input.filename.toLowerCase();
  if (mime === "application/pdf" || name.endsWith(".pdf")) return "pdf";
  if (mime.startsWith("image/")) return "image";
  return "other";
}

export function attachmentHandoff(input: {
  id: string;
  filename: string;
  mimeType: string;
  sizeBytes: number;
  bytes?: Uint8Array;
  providerRef?: string;
}): AttachmentHandoff {
  return {
    id: input.id,
    filename: input.filename,
    mimeType: input.mimeType,
    sizeBytes: input.sizeBytes,
    bytes: input.bytes,
    providerRef: input.providerRef,
    kind: classifyAttachment(input),
  };
}

/** PDFs suitable to hand to a statement-ingestion pipeline later. */
export function statementCandidates(
  attachments: AttachmentHandoff[],
): AttachmentHandoff[] {
  return attachments.filter((a) => a.kind === "pdf");
}
