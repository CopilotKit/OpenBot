# Check extraction → spreadsheet

Turn photos of printed or handwritten checks into spreadsheet rows, with validation and a human
review card before anything is written. Mirrors the honesty bar of the Expense Review coworker:
illegible figures are named, never invented.

Tracked upstream as [#2405](https://github.com/CopilotKit/OpenBot/issues/2405). This is stack slice 1
of a longer path (statement PDF ingestion, then optional QuickBooks posting); those are separate
issues and PRs.

## What ships

| Piece | Where |
| --- | --- |
| Field schema, ABA / amount / date validation, CSV columns, account masking | `shared/check-extraction.ts` |
| Optional local OCR sidecar client (off by default) | `shared/check-ocr-sidecar.ts` |
| Skill `/extract-check-to-sheet` | `examples/fintech/skills.yaml` |
| Catalog coworker **Check Ledger** (copy into `agents/` to load) | `examples/fintech/catalog/check-ledger.yaml` |
| Browser tools + review card | `validate_check_extraction`, `review_check_extraction` |

No new public REST API and no database migration. Attachments, Computer, and (optionally) Google
Sheets are the existing delivery paths.

## Operator setup

1. Copy `examples/fintech/catalog/check-ledger.yaml` into the deployment's `agents/` package (or
   grant the `extract-check-to-sheet` skill to a Bot you already run).
2. Ensure that Bot may use **Computer** (for CSV/xlsx via `computer_send_file`). Optionally connect
   **Google Sheets** and grant append so rows can go to a spreadsheet in Drive.
3. In a conversation, attach one or more check photos and run `/extract-check-to-sheet` (or ask in
   plain language). Approve or edit the review card, then the Bot writes the file.

## Spreadsheet columns

Stable order (append new columns at the end only):

`date`, `payee`, `amount`, `written_amount`, `memo`, `check_number`, `payer_bank`,
`routing_number`, `account_number_masked`, `micr_line`, `confidence`, `flags`, `source_image`,
`approved_at`.

Account numbers in the sheet and validation results are masked. Raw extracted fields may be present in model inputs, tool arguments, and conversation storage depending on deployment; use a trusted local model and storage for sensitive checks.

## Validation

Before the review card, `validate_check_extraction` checks:

- Written (legal) amount vs numeric amount — mismatch is flagged; neither side is preferred
- Date sanity (parseable, not far future / ancient)
- ABA routing checksum when a routing number is present
- Duplicate check numbers within the same batch
- Low-confidence and missing required fields (payee, both amounts, date)

The person must resolve all flags before approving the batch. Edited or low-confidence nonempty fields require explicit confirmation against the check image. If a flag cannot be resolved, decline the batch; the Bot must not invent the fix.

## Optional local OCR sidecar

Vision on the attached image is the default. For a second pass that stays on your machine
(PaddleOCR, RapidOCR, DeepSeek-OCR via Ollama, or any compatible service), run a small HTTP
sidecar and set:

| Variable | Meaning |
| --- | --- |
| `OPENBOT_CHECK_OCR_SIDECAR_URL` | Base URL, e.g. `http://127.0.0.1:8091` |
| `OPENBOT_CHECK_OCR_SIDECAR_TIMEOUT_MS` | Timeout (default 15000) |
| `OPENBOT_CHECK_OCR_PREFER_LOCAL` | `1` to prefer sidecar text for printed MICR / digits |

`POST {url}/extract` with JSON `{ "imageBase64", "mimeType" }` and answer
`{ "rawText": string, "engine"?: string }`. The sidecar is not installed in CI or the default
image; leave the env unset for vision-only.

Fully local mode: use a local vision model for the Bot **and** a local sidecar; do not grant
cloud Sheets if images must never leave the machine — use CSV/`computer_send_file` only.

## Privacy

- Keep check images and full account numbers local by default (browser review + Computer workspace).
- Tool results and CSV mask account numbers and the full MICR line. Raw sidecar OCR text stays out of both. The routing number and check number have separate columns.
- Tests use **synthetic** sample checks only — never real customer images or account numbers.

## Google Sheets

When Composio Google Sheets is connected and granted, the skill may append the same columns. Naming
the Sheets tool on the skill grants nothing by itself (`docs/architecture.md`). CSV download always
works with Computer alone.

## Tests

```bash
bun test shared/check-extraction.test.ts shared/check-ocr-sidecar.test.ts
bun test app/src/lib/checks/proposal.test.ts app/tests/check-extract-slug.test.ts
```
