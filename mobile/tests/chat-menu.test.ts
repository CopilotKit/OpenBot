/**
 * The more (...) menu on a main chat's and a subthread's bar draws only rows the phone really does, so none is dead:
 * New subthread (createSubthread), Back to the Bot, Add people only where the server offers shared conversations and
 * this one can start one, Bot settings. Calls, the Bot's computer and search are never in it: the phone has no voice
 * calls and no computer view, and its search is the Subthreads list's.
 */
import { expect, test } from "bun:test";
import { chatMenuLabel, chatMenuRows } from "../src/main-chat/chat-menu";

const ids = (rows: { id: string }[]) => rows.map((row) => row.id);

test("a main chat's menu starts a subthread, adds people where offered, and opens the Bot's settings", () => {
  expect(
    ids(chatMenuRows({ kind: "main", botName: "Research", addPeople: true })),
  ).toEqual(["new-subthread", "add-people", "bot-settings"]);
  expect(
    ids(chatMenuRows({ kind: "main", botName: "Research", addPeople: false })),
  ).toEqual(["new-subthread", "bot-settings"]);
  expect(chatMenuLabel("main")).toBe("Chat options");
});

test("a subthread's menu leads back to its Bot by name, and has no New subthread", () => {
  const rows = chatMenuRows({
    kind: "subthread",
    botName: "Research",
    addPeople: true,
  });
  expect(ids(rows)).toEqual(["back-to-bot", "add-people", "bot-settings"]);
  expect(rows[0]?.title).toBe("Back to Research");
  expect(chatMenuLabel("subthread")).toBe("Subthread options");
});

test("every row has words and a system symbol, and none is a job the phone can't do", () => {
  for (const kind of ["main", "subthread"] as const)
    for (const addPeople of [true, false])
      for (const row of chatMenuRows({ kind, botName: "Sales", addPeople })) {
        expect(row.title.length).toBeGreaterThan(0);
        expect(row.image.length).toBeGreaterThan(0);
        expect(row.title).not.toMatch(/call|computer|search/i);
      }
});
