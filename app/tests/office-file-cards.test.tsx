import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { ACCEPTED_FILE_TYPES } from "@openbot/shared/attachments";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, waitFor } from "@testing-library/react";
import { FILE_TYPE_ICONS } from "@/components/channels/file-icon";
import { SentFileCard } from "@/components/channels/sent-file-card";
import { attachmentUrl } from "@/lib/channels/attachments";
import { kindLabel } from "@/lib/computers/sent-file";
import { attachmentPath } from "./conversations-api";
import { settleReactWork } from "./settle-react-work";

/**
 * A Word, Excel or PowerPoint file a Bot sends reads as what it is on its card: its own icon and the
 * kind named in the one list of files OpenBot reads, with its size and a Download for the file.
 *
 * The card asks whether the file is still there (a HEAD to its address), so `fetch` is answered here
 * with "still there", as in transcript-attachments.test.tsx.
 */
let probes: string[] = [];
let realFetch: typeof fetch;

beforeAll(() => {
  GlobalRegistrator.register({ url: "http://localhost/" });
  realFetch = globalThis.fetch;
  globalThis.fetch = ((input: RequestInfo | URL) => {
    probes.push(String(input));
    return Promise.resolve().then(() => new Response(null, { status: 200 }));
  }) as typeof fetch;
});

afterEach(() => {
  cleanup();
  probes = [];
});

afterAll(async () => {
  await settleReactWork();
  globalThis.fetch = realFetch;
  GlobalRegistrator.unregister();
});

const OFFICE = [
  {
    name: "Q3 budget.xlsx",
    mimeType:
      "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    sizeBytes: 14_336,
    label: "Excel workbook · 14 KB",
    icon: "icon-file-type-xls",
  },
  {
    name: "launch memo.docx",
    mimeType:
      "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    sizeBytes: 48_128,
    label: "Word document · 47 KB",
    icon: "icon-file-type-docx",
  },
  {
    name: "board deck.pptx",
    mimeType:
      "application/vnd.openxmlformats-officedocument.presentationml.presentation",
    sizeBytes: 3_250_586,
    label: "PowerPoint presentation · 3.1 MB",
    icon: "icon-file-type-ppt",
  },
] as const;

for (const file of OFFICE) {
  test(`a Bot's ${file.name} reads as its kind, with its icon and a download`, async () => {
    const attachmentId = `att-${file.icon}`;
    // Under the app's query client, as every conversation is: a card may read its file's text.
    const { container, getByRole, getByText } = render(
      <QueryClientProvider client={new QueryClient()}>
        <SentFileCard
          file={{
            attachmentId,
            name: file.name,
            mimeType: file.mimeType,
            sizeBytes: file.sizeBytes,
            url: attachmentUrl(attachmentId),
          }}
        />
      </QueryClientProvider>,
    );
    await waitFor(() => expect(probes).toHaveLength(1));

    expect(
      getByRole("figure", { name: `File from the Bot: ${file.name}` }),
    ).toBeTruthy();
    expect(getByText(file.label)).toBeTruthy();
    expect(container.querySelector(`svg.${file.icon}`)).not.toBeNull();
    const download = getByRole("button", { name: `Download ${file.name}` });
    expect(download.getAttribute("href")).toBe(attachmentPath(attachmentId));
    expect(download.getAttribute("download")).toBe(file.name);
    // An Office file is never drawn in the page: no picture, only the card.
    expect(container.querySelector("img")).toBeNull();
  });
}

test("every kind of file OpenBot reads has a name of its own and an icon of its own", () => {
  for (const type of ACCEPTED_FILE_TYPES) {
    expect(FILE_TYPE_ICONS[type.mimeType]).toBeDefined();
    if (type.kind === "document")
      expect(kindLabel(type.mimeType, `file.${type.extensions[0]}`)).toBe(
        type.name,
      );
  }
});

/*
 * Any file that isn't a picture can be attached or sent now, and one OpenBot doesn't read (a zip of
 * results, a binary molecule file) is a card like any other: the plain file icon, its extension as
 * its kind, its size, and a Download. Never drawn in the page.
 */
test("a file OpenBot doesn't read reads as its extension, with the plain file icon and a download", async () => {
  const attachmentId = "att-results-zip";
  const { container, getByRole, getByText } = render(
    <QueryClientProvider client={new QueryClient()}>
      <SentFileCard
        file={{
          attachmentId,
          name: "results.zip",
          mimeType: "application/zip",
          sizeBytes: 2_411_725,
          url: attachmentUrl(attachmentId),
        }}
      />
    </QueryClientProvider>,
  );
  await waitFor(() => expect(probes).toHaveLength(1));

  expect(
    getByRole("figure", { name: "File from the Bot: results.zip" }),
  ).toBeTruthy();
  expect(getByText("ZIP file · 2.3 MB")).toBeTruthy();
  expect(container.querySelector("svg.icon-file")).not.toBeNull();
  const download = getByRole("button", { name: "Download results.zip" });
  expect(download.getAttribute("href")).toBe(attachmentPath(attachmentId));
  // Saved under its own name, never opened in the page: the one thing the card offers.
  expect(download.getAttribute("download")).toBe("results.zip");
  expect(container.querySelector("img")).toBeNull();
});

/*
 * A name with no extension says nothing of what the file is, so its type does: a binary blob or a
 * zip with no extension is a file, never "Text file", which only text is called.
 */
test("a file with no extension is called a text file only when it is text", () => {
  expect(kindLabel("application/zip", "results")).toBe("File");
  expect(kindLabel("application/octet-stream", "blob")).toBe("File");
  expect(kindLabel("text/plain", "README")).toBe("Text file");
  expect(kindLabel("text/plain", "notes.log")).toBe("LOG file");
  // A type OpenBot names is called by that name, with no extension too.
  expect(kindLabel("text/markdown", "README")).toBe("Markdown");
  expect(kindLabel("text/csv; charset=utf-8", "export")).toBe("CSV");
  // A type as a browser or a header writes it, with a parameter or in capitals, is the same type.
  expect(kindLabel("text/plain;charset=utf-8", "README")).toBe("Text file");
  expect(kindLabel("TEXT/PLAIN", "README")).toBe("Text file");
  expect(kindLabel("Application/ZIP", "results")).toBe("File");
});

/*
 * Only a real extension names a file's kind, as the server reads one (`claimedTypeOf`): letters,
 * digits, `+`, `_` and `-`, up to 32. A name ending in a dot, or whose last dot is part of a version
 * or a sentence, has none, and is called by its type.
 */
test("a name with no real extension is called by its type, never by what follows its last dot", () => {
  expect(kindLabel("application/zip", "report.")).toBe("File");
  expect(kindLabel("text/plain", "notes.")).toBe("Text file");
  expect(kindLabel("application/octet-stream", "Report v1.2 final")).toBe(
    "File",
  );
  expect(kindLabel("application/octet-stream", "backup.tar.gz")).toBe(
    "GZ file",
  );
});

/*
 * A name that is only a dot and an extension (`.log`, `.env`) is read by that extension, as the
 * server claims an upload by it (`claimedTypeOf`, `claimedTypeOfName`).
 */
test("a name that is only a dot and an extension is called by that extension, as the server reads it", () => {
  expect(kindLabel("text/plain", ".log")).toBe("LOG file");
  expect(kindLabel("application/octet-stream", ".env")).toBe("ENV file");
});
