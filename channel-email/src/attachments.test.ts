import { expect, test } from "bun:test";
import {
  attachmentHandoff,
  classifyAttachment,
  statementCandidates,
} from "./attachments";

test("classifies pdf and image attachments", () => {
  expect(
    classifyAttachment({
      filename: "statement.PDF",
      mimeType: "application/octet-stream",
    }),
  ).toBe("pdf");
  expect(
    classifyAttachment({ filename: "check.png", mimeType: "image/png" }),
  ).toBe("image");
});

test("statementCandidates keeps pdfs for later OCR pipelines", () => {
  const pdf = attachmentHandoff({
    id: "1",
    filename: "stmt.pdf",
    mimeType: "application/pdf",
    sizeBytes: 10,
  });
  const img = attachmentHandoff({
    id: "2",
    filename: "x.png",
    mimeType: "image/png",
    sizeBytes: 4,
  });
  expect(statementCandidates([pdf, img])).toEqual([pdf]);
});
