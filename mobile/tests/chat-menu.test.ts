/**
 * The more (...) menu on a main chat's and a subthread's bar draws only rows the phone really does, so none is dead:
 * New subthread (a blank subthread, made on its first send), Back to the Bot, Add people only where the server offers
 * shared conversations and this one can start one, Bot settings. Calls, the Bot's computer and search are never in it:
 * the phone has no voice calls and no computer view, and its search is the Subthreads list's.
 */
import { expect, test } from "bun:test";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { chatMenuLabel, chatMenuRows } from "../src/main-chat/chat-menu";
import { newSubthreadHref } from "../src/main-chat/new-subthread";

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

test("New subthread opens a blank subthread with the Bot, or the sheet to pick one, and writes nothing", () => {
  expect(newSubthreadHref("research", "main-research")).toEqual({
    pathname: "/new-subthread",
    params: { botId: "research", mainId: "main-research" },
  });
  expect(newSubthreadHref("research")).toEqual({
    pathname: "/new-subthread",
    params: { botId: "research" },
  });
  expect(newSubthreadHref(null)).toEqual({
    pathname: "/new-conversation",
    params: { subthread: "1" },
  });
});

/** Every source file of the phone's, outside what the API generated. */
function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (name === "generated") return [];
    if (statSync(path).isDirectory()) return sources(path);
    return /\.tsx?$/.test(name) ? [path] : [];
  });
}

test("a subthread is started only by the message that goes in it, never by a press on its own", () => {
  // The one place it is started is the send that fills it (main-chat/api.ts): a tagged send or a new subthread's first
  // message. A screen that called it on a press left an empty subthread behind when the person went back.
  const root = join(import.meta.dir, "..");
  const callers = [join(root, "src"), join(root, "app")]
    .flatMap(sources)
    .filter((file) => /\bstartSubthread\(/.test(readFileSync(file, "utf8")))
    .map((file) => relative(root, file));
  expect(callers).toEqual(["src/main-chat/api.ts"]);
});
