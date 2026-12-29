import { describe, expect, test } from "bun:test";
import {
  APP_NOTE_KEY,
  appNote,
  appNoteText,
  isAppNote,
  isAppNoteText,
  isPersonMessage,
} from "../app-note";
import cases from "../app-note-cases.json";

/*
 * Which user-role messages are OpenBot's own notes and which are the person's. The cases are shared
 * with the Python rule (shared/app_note.py), so both read every message the same way.
 */

describe("an app note", () => {
  for (const each of cases)
    test(`${each.name}: ${each.isAppNote ? "a note" : "not a note"}`, () => {
      expect(isAppNote(each.message)).toBe(each.isAppNote);
      expect(isPersonMessage(each.message)).toBe(
        each.message.role === "user" && !each.isAppNote,
      );
    });

  test("is wrapped once, however many times it is wrapped", () => {
    const once = appNoteText("Carry on.");
    expect(isAppNoteText(once)).toBe(true);
    expect(appNoteText(once)).toBe(once);
    expect(isAppNoteText("Carry on.")).toBe(false);
  });

  test("is built with every mark, and read back as a note", () => {
    const note = appNote({
      id: "openbot-send-back:progress:t9",
      kind: "progress-reminder",
      text: "Say a line on how it's going.",
    });
    expect(note.role).toBe("user");
    expect(note.metadata[APP_NOTE_KEY]).toEqual({
      version: 1,
      kind: "progress-reminder",
    });
    expect(isAppNoteText(note.content)).toBe(true);
    expect(isAppNote(note)).toBe(true);
    // Any one mark is enough: the id gone, then the metadata gone, it is still a note.
    expect(isAppNote({ ...note, id: "rewritten" })).toBe(true);
    expect(isAppNote({ role: "user", id: "x", content: note.content })).toBe(
      true,
    );
  });
});
