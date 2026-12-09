import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import type { Message } from "@ag-ui/core";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import {
  importedMessageId,
  notInExportLine,
} from "@openbot/shared/imported-files";
import { readToolName } from "@openbot/shared/tool-name";
import { cleanup, render } from "@testing-library/react";
import { ChatTranscript } from "@/components/channels/chat-transcript";
import { settleReactWork } from "./settle-react-work";

/**
 * Conversations brought from Claude and ChatGPT, as the backend keeps them and the transcript is
 * handed them: a file whose text or bytes came is a part pointing at the attachment that holds it,
 * and a file that came with nothing is one plain line (shared/imported-files.ts), joined into the
 * message's words when it has no other file. These are the shapes the backend's import loader
 * writes for them (`buildUserMediaContentParts`, `buildReferenceMediaMessage` and the text family
 * in its event builders). Every message the import brought has an imported id.
 *
 * The end-to-end test found the person reading "[unresolved application/octet-stream:
 * claude:soil-report.txt]" and then the file's text as their own words, and a picture ChatGPT drew
 * missing with the Bot's words beside it. Here: the files are cards, no bracketed line is shown,
 * and a Bot's words and picture both are.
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
const OTTER = "/api/attachments/7a2e3f10-2222-4d4d-9999-0123456789ab";

const fromClaude: Message[] = [
  {
    id: importedMessageId("claude", "m-1"),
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
  {
    id: importedMessageId("claude", "m-2"),
    role: "assistant",
    content: "Your soil is acidic (pH 5.8).",
  },
  {
    id: importedMessageId("claude", "m-3"),
    role: "user",
    content: `\n${notInExportLine("plan.pdf", "Claude")}\nAnd this plan?`,
  },
  {
    id: importedMessageId("claude", "m-4"),
    role: "assistant",
    content: `Here is the chart.\n\n${notInExportLine("chart.png", "Claude")}\n`,
  },
];

test("a file from an imported conversation is a card, and no raw line is shown", () => {
  const view = render(<ChatTranscript messages={fromClaude} />);
  const shown = view.container.textContent ?? "";

  // Nothing bracketed reaches the person.
  expect(shown).not.toContain("[unresolved");
  expect(shown).not.toContain("[attachment");

  // The file whose text came: a document card with its name and a download.
  expect(view.getByText("soil-report.txt")).toBeDefined();
  expect(
    view.getByRole("button", { name: "Download soil-report.txt" }),
  ).toBeDefined();

  // The files that came with nothing: cards naming them and where they stayed, with nothing to
  // open, the Bot's as well as the person's.
  const notes = view.getAllByRole("note");
  const said = notes.map((note) => note.textContent);
  expect(said).toContain("garden.pngNot in the Claude export");
  expect(said).toContain("plan.pdfNot in the Claude export");
  expect(said).toContain("chart.pngNot in the Claude export");
  for (const note of notes) expect(note.querySelector("a, button")).toBeNull();

  // The words are still there, without the line.
  expect(view.getByText("What does this say about my soil?")).toBeDefined();
  expect(view.getByText("And this plan?")).toBeDefined();
  expect(shown).toContain("Here is the chart.");
});

test("the same line typed later in OpenBot is the person's own words, drawn as typed", () => {
  const typed = `${notInExportLine("garden.png", "Claude")}\nWhat was that file?`;
  const view = render(
    <ChatTranscript
      messages={[
        ...fromClaude,
        {
          id: "5d0c9a8e-3333-4e4e-aaaa-0123456789ab",
          role: "user",
          content: typed,
        },
      ]}
    />,
  );
  const shown = view.container.textContent ?? "";

  expect(shown).toContain(notInExportLine("garden.png", "Claude"));
  expect(shown).toContain("What was that file?");
  // Only the imported message's card: none was made of the typed line.
  const said = view.getAllByRole("note").map((note) => note.textContent);
  expect(
    said.filter((text) => text === "garden.pngNot in the Claude export"),
  ).toHaveLength(1);
});

test("a Bot's message carrying a picture ChatGPT drew shows its words and the picture", () => {
  const view = render(
    <ChatTranscript
      messages={[
        {
          id: importedMessageId("chatgpt", "u-1"),
          role: "user",
          content: "Draw me an otter reading a book.",
        },
        {
          id: importedMessageId("chatgpt", "a-1"),
          role: "assistant",
          content: [
            { type: "text", text: "Here is your otter, reading by a lamp." },
            {
              type: "image",
              source: { type: "url", value: OTTER, mimeType: "image/png" },
              metadata: { filename: "otter.png" },
            },
          ] as never,
        },
      ]}
    />,
  );

  expect(
    view.getByText("Here is your otter, reading by a lamp."),
  ).toBeDefined();
  const picture = view.getByRole("img", { name: "Attachment: otter.png" });
  expect(picture.getAttribute("src")).toContain(
    "7a2e3f10-2222-4d4d-9999-0123456789ab",
  );
  // On the Bot's side of the conversation, not the person's.
  expect(picture.closest('[data-align="start"]')).not.toBeNull();
});

/*
 * The step that made it, named as the import names it (the backend's imports/tool-steps.ts): read
 * as what was done, where it once read "T2uay3k.sj1i4kz", ChatGPT's id for its picture tool.
 */
test("an imported tool call reads as what was done", () => {
  for (const [name, label] of [
    ["made_a_picture", "Made a picture"],
    ["ran_code", "Ran code"],
    ["searched_the_web", "Searched the web"],
    ["read_a_file", "Read a file"],
    ["saved_a_memory", "Saved a memory"],
    ["used_a_tool", "Used a tool"],
  ] as const) {
    expect(readToolName(name).label).toBe(label);
    expect(readToolName(name, true).label).toBe(label);
  }
});
