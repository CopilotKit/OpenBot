import { expect, test } from "bun:test";
import { FILE_REFERENCE_LINK } from "../src/markdown-file-links";

const fileReference = new RegExp(FILE_REFERENCE_LINK);

test("recognizes document and repository file links in the transcript", () => {
  for (const href of [
    "https://docs.google.com/document/d/abc/edit",
    "https://docs.google.com/spreadsheets/d/abc/edit",
    "https://docs.google.com/presentation/d/abc/edit",
    "https://drive.google.com/open?id=abc",
    "https://www.notion.so/Project-notes",
    "https://github.com/CopilotKit/OpenBot/blob/main/mobile/src/chat-model.ts#L35",
  ]) {
    expect(fileReference.test(href)).toBe(true);
  }
});

test("leaves regular links and lookalike file hosts in the ordinary link style", () => {
  for (const href of [
    "https://github.com/CopilotKit/OpenBot/pull/22",
    "https://github.com/CopilotKit/OpenBot/blob/main/",
    "https://docs.google.com.example.com/document/d/abc/edit",
    "https://docs.google.com@example.com/document/d/abc/edit",
    "https://another.example@docs.google.com/document/d/abc/edit",
    "https://example.com/https://docs.google.com/document/d/abc/edit",
    "file:///tmp/Project-notes",
    "/api/attachments/preview",
  ]) {
    expect(fileReference.test(href)).toBe(false);
  }
});
