/**
 * The more (...) menu on a main chat's and a subthread's bar draws only rows the phone really does, so none is dead:
 * New subthread (a blank subthread, made on its first send), Back to the Bot, Add people only where the server offers
 * shared conversations and this one can start one, Files and links only where it lists a conversation's files, Tasks,
 * Routines and Goals, Bot settings, Global settings and OpenBot home, each to a phone screen or the web app's page.
 * Calls, the Bot's computer and search are never in it: the phone has no voice calls and no computer view, and its
 * search is the Subthreads list's.
 *
 * FOUND IN THE SWEEP (31 Dec 2026): a main chat's menu had only New subthread, Add people and Bot settings; Tasks,
 * Routines, Goals, Files and links, Global settings and OpenBot home were left out, with no way to reach them from a chat.
 */
import { expect, setDefaultTimeout, test } from "bun:test";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { chatExtraPlace } from "../src/main-chat/chat-extras";
import { chatMenuLabel, chatMenuRows } from "../src/main-chat/chat-menu";
import { newSubthreadHref } from "../src/main-chat/new-subthread";

// It reads a directory tree: 5x its slowest test, at least 15 s, not bun's default 5 s (scripts/test-timeouts.ts).
setDefaultTimeout(15_000);

const ids = (rows: { id: string }[]) => rows.map((row) => row.id);

test("a main chat's menu is the design's: start, people and files; Tasks, Routines, Goals; settings and home", () => {
  expect(
    ids(
      chatMenuRows({
        kind: "main",
        botName: "Research",
        addPeople: true,
        files: true,
      }),
    ),
  ).toEqual([
    "new-subthread",
    "add-people",
    "files",
    "tasks",
    "routines",
    "goals",
    "bot-settings",
    "global-settings",
    "home",
  ]);
  // Add people and Files and links only where the server offers them.
  expect(
    ids(chatMenuRows({ kind: "main", botName: "Research", addPeople: false })),
  ).toEqual([
    "new-subthread",
    "tasks",
    "routines",
    "goals",
    "bot-settings",
    "global-settings",
    "home",
  ]);
  expect(chatMenuLabel("main")).toBe("Chat options");
});

test("a subthread's menu leads back to its Bot by name, and has no New subthread", () => {
  const rows = chatMenuRows({
    kind: "subthread",
    botName: "Research",
    addPeople: true,
  });
  expect(ids(rows)).toEqual([
    "back-to-bot",
    "participants",
    "add-people",
    "bot-settings",
    "global-settings",
  ]);
  expect(rows[0]?.title).toBe("Back to Research");
  expect(chatMenuLabel("subthread")).toBe("Subthread options");
});

test("every row has words and a system symbol, and none is a job the phone can't do", () => {
  for (const kind of ["main", "subthread"] as const)
    for (const addPeople of [true, false])
      for (const files of [true, false])
        for (const row of chatMenuRows({
          kind,
          botName: "Sales",
          addPeople,
          files,
        })) {
          expect(row.title.length).toBeGreaterThan(0);
          expect(row.image.length).toBeGreaterThan(0);
          expect(row.title).not.toMatch(/call|computer|search/i);
        }
});

test("Tasks, Routines, Global settings and home open phone screens; Goals and Files and links the web app's page", () => {
  // A self-hosted OpenBot that names no appUrl: the web app is served beside the phone's server.
  const at = {
    botId: "bot research",
    conversationId: "c_1",
    appUrl: undefined,
    serverUrl: "https://openbot.example.com/",
    organizationId: undefined,
  };
  expect(chatExtraPlace("tasks", at)).toEqual({ app: "/notifications" });
  expect(chatExtraPlace("routines", at)).toEqual({ app: "/routines" });
  expect(chatExtraPlace("global-settings", at)).toEqual({ app: "/account" });
  expect(chatExtraPlace("home", at)).toEqual({ app: "/home" });
  expect(chatExtraPlace("goals", at)).toEqual({
    web: "https://openbot.example.com/bots/bot%20research/routines",
  });
  expect(chatExtraPlace("files", at)).toEqual({
    web: "https://openbot.example.com/channel/c_1?files=true",
  });
  // OpenBot Cloud: the phone talks to api.open.bot, but a browser opens my.open.bot, in the person's organization.
  // FOUND (31 Dec 2026): these rows built the page on the phone's server address, which nobody opens in a browser.
  const cloud = {
    ...at,
    appUrl: "https://my.open.bot/",
    serverUrl: "https://api.open.bot",
    organizationId: "org_work",
  };
  expect(chatExtraPlace("goals", cloud)).toEqual({
    web: "https://my.open.bot/bots/bot%20research/routines?organization=org_work",
  });
  expect(chatExtraPlace("files", cloud)).toEqual({
    web: "https://my.open.bot/channel/c_1?files=true&organization=org_work",
  });
  // Each phone screen it names is one the app has, so no row is dead.
  const app = join(import.meta.dir, "..", "app");
  for (const [row, file] of [
    ["tasks", "(tabs)/(notifications)/notifications.tsx"],
    ["routines", "routines.tsx"],
    ["global-settings", "(tabs)/(account)/account.tsx"],
    ["home", "home.tsx"],
  ] as const) {
    expect("app" in chatExtraPlace(row, at)).toBe(true);
    expect(statSync(join(app, file)).isFile()).toBe(true);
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
