/**
 * A subthread's menus, row and bar, as the design orders them, offering only what the server would do
 * (src/subthreads/menu.ts, shared/conversation-actions.ts):
 *
 * - Rename and Delete to the person who started it; Leave group in Delete's place for anybody else, on the bar.
 * - Move to… only where the server changes a conversation's Bot, for a one-Bot conversation that isn't a task's, and
 *   never while a Bot drives it.
 * - Schedule a routine, or Edit routine where one reports there.
 * - Delete and Leave last, in the alert colour, after a line.
 *
 * FOUND IN THE SWEEP (31 Dec 2026): the phone's menus had no Rename, Delete, Leave group, Move to… or Schedule a
 * routine, left out "on purpose" in a comment, so nobody could do those on a phone.
 */
import { expect, test } from "bun:test";
import * as shared from "../../shared/conversation-actions";
import { chatMenuRows } from "../src/main-chat/chat-menu";
import * as copied from "../src/shared-copy/conversation-actions";
import {
  menuActions,
  type RowMenuInput,
  rowMenu,
  type SubthreadMenuInput,
  subthreadMenu,
} from "../src/subthreads/menu";

const ids = (rows: { id: string }[]) => rows.map((row) => row.id);

const row = (change: Partial<RowMenuInput> = {}): RowMenuInput => ({
  pinned: false,
  archived: false,
  owner: true,
  sortable: false,
  index: 0,
  pins: 0,
  archive: true,
  ...change,
});

const bar = (change: Partial<SubthreadMenuInput> = {}): SubthreadMenuInput => ({
  owner: true,
  pinned: false,
  archived: false,
  botChange: true,
  botCount: 1,
  task: false,
  botDrives: false,
  routine: false,
  archive: true,
  ...change,
});

test("a row's menu gives its starter Rename and Delete, in the design's order, Delete last", () => {
  const items = rowMenu(row());
  expect(ids(items)).toEqual([
    "open",
    "pin",
    "rename",
    "options",
    "archive",
    "remove",
  ]);
  expect(items.at(-1)).toMatchObject({ title: "Delete", destructive: true });
});

test("a row somebody else started offers neither Rename nor Delete", () => {
  expect(ids(rowMenu(row({ owner: false })))).toEqual([
    "open",
    "pin",
    "options",
    "archive",
  ]);
});

test("a pin sorts among the pins from the row's menu, and archive shows only where the server keeps the order", () => {
  expect(
    ids(rowMenu(row({ pinned: true, sortable: true, index: 1, pins: 3 }))),
  ).toEqual([
    "open",
    "pin",
    "rename",
    "up",
    "down",
    "options",
    "archive",
    "remove",
  ]);
  expect(ids(rowMenu(row({ archive: false })))).toEqual([
    "open",
    "pin",
    "rename",
    "options",
    "remove",
  ]);
});

test("the bar's menu gives the starter Rename, Pin, Move to…, Schedule a routine, then Archive and Delete subthread", () => {
  const items = subthreadMenu(bar());
  expect(ids(items)).toEqual([
    "rename",
    "pin",
    "move",
    "schedule",
    "archive",
    "remove",
  ]);
  expect(items.find((item) => item.id === "remove")).toMatchObject({
    title: "Delete subthread",
    destructive: true,
  });
  expect(items.find((item) => item.id === "move")?.title).toBe("Move to…");
  expect(items.find((item) => item.id === "schedule")?.title).toBe(
    "Schedule a routine",
  );
});

test("somebody who didn't start it leaves the group instead: no Rename, no Move to…, no Delete", () => {
  const items = subthreadMenu(bar({ owner: false }));
  expect(ids(items)).toEqual(["pin", "schedule", "archive", "leave"]);
  expect(items.at(-1)).toMatchObject({
    title: "Leave group",
    destructive: true,
  });
});

test("Move to… only where the server moves it: one Bot, not a task's, the server offers it, the person drives", () => {
  const moves = (change: Partial<SubthreadMenuInput>) =>
    ids(subthreadMenu(bar(change))).includes("move");
  expect(moves({})).toBe(true);
  expect(moves({ botChange: false })).toBe(false);
  expect(moves({ botCount: 2 })).toBe(false);
  expect(moves({ task: true })).toBe(false);
  expect(moves({ botDrives: true })).toBe(false);
  // Not known from the lists held: offered, and the server answers anybody else in its own words.
  expect(moves({ owner: undefined, task: undefined })).toBe(true);
});

test("a routine already reporting there is edited, not scheduled again", () => {
  expect(
    subthreadMenu(bar({ routine: true })).find((item) => item.id === "schedule")
      ?.title,
  ).toBe("Edit routine");
});

test("what no list says is never guessed: Pin and Archive wait for it", () => {
  expect(
    ids(subthreadMenu(bar({ pinned: undefined, archived: undefined }))),
  ).toEqual(["rename", "move", "schedule", "remove"]);
});

test("the bar's menu on a subthread puts the settings after the subthread's own rows, before Archive and Delete", () => {
  const rows = chatMenuRows({
    kind: "subthread",
    botName: "Research",
    addPeople: true,
    files: true,
    subthread: bar(),
  });
  expect(ids(rows)).toEqual([
    "back-to-bot",
    "add-people",
    "files",
    "rename",
    "pin",
    "move",
    "schedule",
    "bot-settings",
    "global-settings",
    "archive",
    "remove",
  ]);
});

test("each group after the first is drawn as its own section, with a line before it", () => {
  const actions = menuActions(
    chatMenuRows({
      kind: "subthread",
      botName: "Research",
      addPeople: false,
      subthread: bar(),
    }),
  );
  expect(actions.map((action) => action.id)).toEqual([
    "back-to-bot",
    "section-1",
    "section-2",
  ]);
  expect(actions[1]?.displayInline).toBe(true);
  expect(actions[2]?.subactions?.map((action) => action.id)).toEqual([
    "archive",
    "remove",
  ]);
  expect(actions[2]?.subactions?.[1]?.attributes?.destructive).toBe(true);
});

test("the phone asks what the web app asks, and offers Move to… by the web app's rule", () => {
  for (const title of ["Q3 plan", "", "x".repeat(80)])
    expect(copied.deleteConversationQuestion(title)).toBe(
      shared.deleteConversationQuestion(title),
    );
  expect(copied.deleteConversationQuestion("Q3 plan")).toBe(
    "Delete “Q3 plan”?",
  );
  for (const offered of [true, false])
    for (const botCount of [1, 2])
      for (const startedByYou of [true, false, undefined])
        for (const task of [true, false, undefined])
          expect(
            copied.mayMoveConversation({
              offered,
              botCount,
              startedByYou,
              task,
            }),
          ).toBe(
            shared.mayMoveConversation({
              offered,
              botCount,
              startedByYou,
              task,
            }),
          );
});
