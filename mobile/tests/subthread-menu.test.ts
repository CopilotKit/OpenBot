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
import { readFileSync } from "node:fs";
import { join } from "node:path";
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
  main: false,
  shared: false,
  owner: true,
  pinned: false,
  archived: false,
  sortable: false,
  index: 0,
  pins: 0,
  archive: true,
  ...change,
});

const bar = (change: Partial<SubthreadMenuInput> = {}): SubthreadMenuInput => ({
  main: false,
  shared: false,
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

test("a row somebody else owns offers neither Rename nor Delete, and Leave group in Delete's place", () => {
  const items = rowMenu(row({ owner: false }));
  expect(ids(items)).toEqual(["open", "pin", "options", "archive", "leave"]);
  expect(items.at(-1)).toMatchObject({
    title: "Leave group",
    destructive: true,
  });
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
    "participants",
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
    "participants",
    "section-1",
    "section-2",
  ]);
  expect(actions[2]?.displayInline).toBe(true);
  expect(actions[3]?.subactions?.map((action) => action.id)).toEqual([
    "archive",
    "remove",
  ]);
  expect(actions[3]?.subactions?.[1]?.attributes?.destructive).toBe(true);
});

test("a group's menu has People in this group, its details, in Add people's place", () => {
  const rows = chatMenuRows({
    kind: "subthread",
    botName: "Research",
    addPeople: true,
    group: true,
    subthread: bar({ botCount: 2 }),
  });
  expect(ids(rows).slice(0, 3)).toEqual([
    "back-to-bot",
    "participants",
    "people-in-group",
  ]);
  expect(ids(rows)).not.toContain("add-people");
  expect(rows[2]?.title).toBe("People in this group");
});

test("a row's All subthread options opens the subthread with its whole menu, the bar's own, and strands no details", () => {
  // FOUND IN THE SWEEP (31 Dec 2026): it opened a group's details screen, not the subthread's menu as the design does.
  const read = (...path: string[]) =>
    readFileSync(join(import.meta.dir, "..", ...path), "utf8");
  const list = read("src", "subthreads", "list.tsx");
  const options = list.slice(list.indexOf("options: (row: ListRow)"));
  expect(options.slice(0, 300)).toContain('pathname: "/subthread-options"');
  expect(options.slice(0, 300)).toContain("onOpen(row.id)");
  // The sheet draws the bar's rows and presses them as the bar does: one source for both.
  const sheet = read("app", "subthread-options.tsx");
  expect(sheet).toContain("chatMenuRows(");
  expect(sheet).toContain("runChatRow(");
  expect(read("src", "main-chat", "use-main-chat.tsx")).toContain(
    "runChatRow(",
  );
  // A group's details stay reachable: People in this group opens them (a shared conversation's, its people), from the
  // bar and the sheet alike (chat-menu.test.ts holds `peopleRowScreen` to each).
  expect(read("src", "main-chat", "run-chat-row.ts")).toMatch(
    /"people-in-group"\)[\s\S]{0,300}pathname: peopleRowScreen\(shared\)/,
  );
  expect(read("app", "_layout.tsx")).toContain('name="subthread-options"');
});

test("the new design's sheets and questions say the design's words; the old design keeps its own", () => {
  // The design's Rename and Move sheets, and its Delete and Leave questions (prototype.html formBox and botUI).
  expect(copied.RENAME_SUBTHREAD).toEqual({
    title: "Rename subthread",
    label: "Name",
    save: "Save",
  });
  expect(copied.MOVE_SUBTHREAD.title).toBe("Move subthread");
  expect(copied.MOVE_SUBTHREAD.description).toBe(
    "The Bot you choose gets this subthread and responds from here.",
  );
  expect(copied.MOVE_SUBTHREAD.placeholder).toBe("Search Bots");
  // Delete names what it deletes (SEEN IN REAL USE: a group was asked "Delete subthread?").
  expect(copied.DELETE_BY_KIND.confirm).toBe("Delete");
  expect(copied.DELETE_BY_KIND.subthread.title).toBe("Delete subthread?");
  expect(copied.DELETE_BY_KIND.group.title).toBe("Delete group?");
  // The menu's row names the same thing as the question it opens, in both apps (SEEN ON THE PHONE: a group's owner
  // was offered "Delete subthread", which asked "Delete group?").
  expect(copied.DELETE_BY_KIND.subthread.menu).toBe("Delete subthread");
  expect(copied.DELETE_BY_KIND.group.menu).toBe("Delete group");
  expect(copied.deleteByKindOutcome("group", "", "personal")).toBe(
    "This group and all its messages will be deleted. Its Bots stay. You can't undo this.",
  );
  expect(copied.LEAVE_SUBTHREAD).toEqual({
    title: "Leave this group?",
    confirm: "Leave",
  });
  expect(copied.leaveSubthreadOutcome("Q3 plan")).toBe(
    "You’ll lose access to Q3 plan. Everyone else keeps the conversation.",
  );
  // What Delete says it does stays what the server does: in a team, only you leave a shared one.
  expect(copied.deleteByKindOutcome("subthread", "Q3 plan", "team")).toBe(
    "“Q3 plan” and all its messages will be deleted. If other people are in it, only you leave, and they keep it. The Bot stays. You can't undo this.",
  );
  expect(copied.deleteByKindOutcome("subthread", "", "personal")).toBe(
    "This subthread and all its messages will be deleted. The Bot stays. You can't undo this.",
  );
  // The old design's words are today's, in both apps.
  expect(copied.RENAME_CONVERSATION.title).toBe("Rename conversation");
  expect(copied.MOVE_CONVERSATION_TITLE).toBe("Move conversation");
  expect(copied.deleteConversationQuestion("Q3 plan")).toBe(
    "Delete “Q3 plan”?",
  );
});

test("the phone's subthread sheets and questions read the new design's words, never the old design's", () => {
  const read = (...path: string[]) =>
    readFileSync(join(import.meta.dir, "..", ...path), "utf8");
  const uses = [
    read("app", "rename-subthread.tsx"),
    read("app", "move-subthread.tsx"),
    read("src", "subthreads", "actions.ts"),
  ].join("\n");
  for (const word of [
    "RENAME_SUBTHREAD.title",
    "RENAME_SUBTHREAD.label",
    "MOVE_SUBTHREAD.title",
    "MOVE_SUBTHREAD.description",
    "DELETE_BY_KIND[kind].title",
    "deleteByKindOutcome(kind,",
    "LEAVE_SUBTHREAD.title",
    "leaveSubthreadOutcome(",
  ])
    expect(uses).toContain(word);
  for (const word of [
    "RENAME_CONVERSATION.title",
    "MOVE_CONVERSATION_TITLE",
    "moveConversationDescription(",
    "deleteConversationQuestion(",
    "leaveConfirmation(",
  ])
    expect(uses).not.toContain(word);
});

test("the phone's Delete names a group or a subthread by the web app's rule, from both places it is asked", () => {
  // Other people in it, or several Bots, make it a group, as the web app's group screen opens it.
  for (const others of [true, false, undefined])
    for (const botCount of [1, 2, 3]) {
      const kind = copied.deleteKindOf({ botCount, shared: others });
      expect(kind).toBe(
        others === true || botCount > 1 ? "group" : "subthread",
      );
      expect(kind).toBe(shared.deleteKindOf({ botCount, shared: others }));
    }
  expect(copied.DELETE_BY_KIND).toEqual(shared.DELETE_BY_KIND);
  const read = (...path: string[]) =>
    readFileSync(join(import.meta.dir, "..", ...path), "utf8");
  // The row's menu and the open subthread's bar both say which it is.
  for (const caller of [
    read("src", "subthreads", "list.tsx"),
    read("src", "subthreads", "use-subthread-menu.ts"),
  ])
    expect(caller).toMatch(
      /confirmDelete\(\{[\s\S]{0,200}kind: deleteKindOf\(/,
    );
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
