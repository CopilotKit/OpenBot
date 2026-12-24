import { expect, test } from "bun:test";
import { codeLanguageOf, fencedCode, filePreviewOf } from "./file-preview";

test("each kind of file a Bot sends opens in the viewer the way the leaders show it", () => {
  // As the server types them: the type it found in the bytes, and the file's own name.
  const cases: [string, string, string][] = [
    ["image/png", "chart.png", "image"],
    ["image/svg+xml", "logo.svg", "image"],
    ["application/pdf", "Quarterly report.pdf", "pdf"],
    ["", "untyped.pdf", "pdf"],
    ["text/csv", "sales.csv", "table"],
    ["text/plain", "export.csv", "table"],
    ["text/tab-separated-values", "sheet.tsv", "table"],
    ["text/markdown", "notes.md", "markdown"],
    ["text/plain", "README.md", "markdown"],
    ["text/x-python", "forecast.py", "code"],
    ["text/plain", "server.log", "code"],
    ["application/json", "data.json", "code"],
    ["application/octet-stream", "config.yaml", "code"],
    // An HTML page is shown as its source, never run.
    ["text/html", "landing.html", "code"],
    [
      "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
      "Launch brief.docx",
      "none",
    ],
    [
      "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      "Budget.xlsx",
      "none",
    ],
    [
      "application/vnd.openxmlformats-officedocument.presentationml.presentation",
      "Deck.pptx",
      "none",
    ],
    ["application/zip", "bundle.zip", "none"],
    ["application/octet-stream", "binary.bin", "none"],
  ];
  for (const [type, name, preview] of cases)
    expect([type, name, filePreviewOf(type, name)]).toEqual([
      type,
      name,
      preview,
    ]);
});

test("a file's text is one code block whatever backticks it holds", () => {
  // A Markdown file about Markdown: its own fences can't close the block it is shown in.
  const text = "Use a fence:\n\n````md\n```js\nx()\n```\n````\n";
  const block = fencedCode(text, "md");
  const [open, ...rest] = block.split("\n");
  expect(open).toBe("`````md");
  expect(rest.at(-1)).toBe("`````");
  expect(rest.slice(0, -1).join("\n")).toBe(text.replace(/\n$/, ""));
  expect(fencedCode("plain", "")).toBe("```\nplain\n```");
});

test("a code block names the language by the file's extension, and nothing it can't name", () => {
  expect(codeLanguageOf("forecast.py")).toBe("py");
  expect(codeLanguageOf("config.yml")).toBe("yaml");
  expect(codeLanguageOf("server.log")).toBe("");
  expect(codeLanguageOf("Makefile")).toBe("");
  expect(codeLanguageOf("evil.js`x")).toBe("");
});
