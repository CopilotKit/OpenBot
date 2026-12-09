import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import type { Message } from "@ag-ui/core";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { notInExportLine } from "@openbot/shared/imported-files";
import { cleanup, render } from "@testing-library/react";
import { ChatTranscript } from "@/components/channels/chat-transcript";
import { settleReactWork } from "./settle-react-work";

/**
 * A conversation brought from Claude, as the backend keeps it and the transcript is handed it: a
 * file whose text came is a document part pointing at the attachment that holds that text, and a
 * file that came with nothing is one plain line (shared/imported-files.ts), joined into the turn's
 * words when the turn has no other file. These are the shapes the backend's import loader writes
 * for them (`buildUserMediaContentParts` and the text family in its event builders).
 *
 * The end-to-end test found the person reading "[unresolved application/octet-stream:
 * claude:soil-report.txt]" and then the file's text as their own words. Here: the files are cards,
 * and no bracketed line is shown.
 */

let realFetch: typeof fetch;

beforeAll(() => {
  GlobalRegistrator.register({ url: "http://localhost/" });
  realFetch = globalThis.fetch;
  // A document card asks whether its file is still there: it is.
  globalThis.fetch = ((_input: RequestInfo | URL, _init?: RequestInit) =>
    Promise.resolve(new Response(null, { status: 200 }))) as typeof fetch;
});

afterEach(() => {
  cleanup();
});

afterAll(async () => {
  await settleReactWork();
  globalThis.fetch = realFetch;
  GlobalRegistrator.unregister();
});

const SOIL = "/api/attachments/6f1c2d0e-1111-4c4c-8888-0123456789ab";

const imported: Message[] = [
  {
    id: "m-1",
    role: "user",
    content: [
      { type: "text", text: "What does this say about my soil?" },
      {
        type: "document",
        source: { type: "url", value: SOIL, mimeType: "text/plain" },
        metadata: { filename: "soil-report.txt" },
      },
      {
        type: "text",
        text: `\n${notInExportLine("garden.png", "Claude")}\n`,
      },
    ] as never,
  },
  { id: "m-2", role: "assistant", content: "Your soil is acidic (pH 5.8)." },
  {
    id: "m-3",
    role: "user",
    content: `\n${notInExportLine("plan.pdf", "Claude")}\nAnd this plan?`,
  },
  {
    id: "m-4",
    role: "assistant",
    content: `Here is the chart.\n\n${notInExportLine("chart.png", "ChatGPT")}\n`,
  },
];

test("a file from an imported conversation is a card, and no raw line is shown", () => {
  const view = render(<ChatTranscript messages={imported} />);
  const shown = view.container.textContent ?? "";

  // Nothing bracketed reaches the person.
  expect(shown).not.toContain("[unresolved");
  expect(shown).not.toContain("[attachment");

  // The file whose text came: a document card with its name and a download.
  expect(view.getByText("soil-report.txt")).toBeDefined();
  expect(
    view.getByRole("button", { name: "Download soil-report.txt" }),
  ).toBeDefined();

  // The files that came with nothing: cards naming them and where they stayed, with nothing to open.
  const notes = view.getAllByRole("note");
  const said = notes.map((note) => note.textContent);
  expect(said).toContain("garden.pngNot in the Claude export");
  expect(said).toContain("plan.pdfNot in the Claude export");
  for (const note of notes) expect(note.querySelector("a, button")).toBeNull();

  // The person's own words are still theirs, without the line.
  expect(view.getByText("What does this say about my soil?")).toBeDefined();
  expect(view.getByText("And this plan?")).toBeDefined();

  // A Bot's reply says it in words.
  expect(shown).toContain("chart.png wasn't included in the ChatGPT export.");
});
