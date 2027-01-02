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
import { backBotOf } from "../src/main-chat/back-bot";
import { chatExtraPlace } from "../src/main-chat/chat-extras";
import {
  barMenuKind,
  chatMenuLabel,
  chatMenuRows,
  peopleRowScreen,
} from "../src/main-chat/chat-menu";
import { newSubthreadHref } from "../src/main-chat/new-subthread";
import { PARTICIPANTS_WORDS } from "../src/shared-copy/participants";
import { PEOPLE_IN_GROUP } from "../src/shared-copy/people-actions";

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

/*
 * SEEN IN REAL USE: a member of a shared subthread whose Bots were all the owner's (the owner's private Bot, then the
 * owner's own General Assistant) was offered Back to the owner's Bot, into a main chat only the owner can open. Back
 * only ever leads somewhere this person can open (../src/shared-copy/way-back.ts, the web app's rule too): the Bot it
 * was started with for its owner, the first of its Bots a member can use, and where none is theirs no row names a Bot
 * (the bar's own back goes where they came from).
 */
test("a shared subthread's Back names only a Bot this person can use: owner, member with one, member with none", () => {
  const PRIVATE = { id: "agent_private", name: "Atlas" };
  const OWNERS_GENERAL = {
    id: "agent_general_owner",
    name: "General Assistant",
  };
  const KNOWLEDGE = { id: "agent_knowledge", name: "Knowledge" };
  const MEMBERS_GENERAL = {
    id: "agent_general_member",
    name: "General Assistant",
  };
  const menuFor = (botIds: string[], mine: { id: string; name: string }[]) => {
    const back = backBotOf({ botIds }, mine);
    const rows = chatMenuRows({
      kind: "subthread",
      botName: back?.name ?? null,
      addPeople: false,
      shared: true,
      group: true,
    });
    return {
      back: back?.id ?? null,
      rows: rows
        .filter((row) => row.id === "back-to-bot" || row.id === "bot-settings")
        .map((row) => row.title),
    };
  };
  // Its owner: the Bot they started it with.
  expect(
    menuFor([PRIVATE.id, OWNERS_GENERAL.id], [PRIVATE, OWNERS_GENERAL]),
  ).toEqual({
    back: PRIVATE.id,
    rows: ["Back to Atlas", "Bot settings"],
  });
  // A member who can use one of its Bots: that one, never the owner's private Bot.
  expect(
    menuFor([PRIVATE.id, KNOWLEDGE.id], [MEMBERS_GENERAL, KNOWLEDGE]),
  ).toEqual({
    back: KNOWLEDGE.id,
    rows: ["Back to Knowledge", "Bot settings"],
  });
  // A member who can use none of them: no row names a Bot.
  expect(
    menuFor([PRIVATE.id, OWNERS_GENERAL.id], [MEMBERS_GENERAL, KNOWLEDGE]),
  ).toEqual({ back: null, rows: [] });
  // While their Bots are read, nothing is named on a guess.
  expect(backBotOf({ botIds: [PRIVATE.id] }, undefined)).toBeUndefined();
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

/*
 * EVERY KIND OF CONVERSATION HAS ITS OPTIONS. What main's conversation options did (Pin, Rename, Delete, and in a
 * group or a shared conversation its people and Leave) is on the bar of every conversation that isn't a Bot's main
 * chat, whatever kind it is.
 *
 * FOUND (1.5 restore, Jan 2027): the bar's menu was drawn only for a main chat or a subthread. A shared conversation
 * started from New chat, an older chat and an older group had no Leave group, Pin, Rename or Archive on the phone, and
 * "All subthread options" on such a row opened a sheet without them.
 */
const KINDS = {
  subthread: { botIds: ["b1"], originConversationId: "main-1" },
  "older chat": { botIds: ["b1"] },
  "older group": { botIds: ["b1", "b2"] },
  "shared, from New chat": { botIds: ["b1"], shared: true },
  "shared subthread": {
    botIds: ["b1", "b2"],
    originConversationId: "main-1",
    shared: true,
  },
} as const;

/** A subthread's own rows' input, as the lists the phone holds say it. */
const own = (owner: boolean, group: boolean, shared: boolean) => ({
  main: false,
  shared,
  owner,
  pinned: false,
  archived: false,
  botChange: true,
  botCount: group ? 2 : 1,
  task: false,
  botDrives: false,
  routine: false,
  archive: true,
  group,
});

test("every conversation that isn't a main chat has options with Pin, Rename, Archive, and Leave group or Delete", () => {
  expect(barMenuKind({ botIds: ["b1"], main: true })).toBe("main");
  for (const [name, conversation] of Object.entries(KINDS)) {
    const kind = barMenuKind(conversation);
    expect({ name, kind }).not.toEqual({ name, kind: "main" });
    expect(chatMenuLabel(kind)).toBe("Subthread options");
    const shared = "shared" in conversation && conversation.shared === true;
    const group = conversation.botIds.length > 1 || shared;
    for (const owner of [true, false]) {
      const rows = ids(
        chatMenuRows({
          kind,
          botName: "Research",
          addPeople: true,
          group,
          shared,
          subthread: own(owner, group, shared),
        }),
      );
      // The owner of a shared one has Leave group beside Delete (the one rule, conversationEndings).
      expect({ name, owner, leave: rows.includes("leave") }).toEqual({
        name,
        owner,
        leave: !owner || shared,
      });
      expect({ name, owner, pin: rows.includes("pin") }).toEqual({
        name,
        owner,
        pin: true,
      });
      expect({ name, owner, archive: rows.includes("archive") }).toEqual({
        name,
        owner,
        archive: true,
      });
      // The one who owns it renames and deletes it; anyone else leaves it (the server's own rule).
      expect({ name, owner, end: rows.at(-1) }).toEqual({
        name,
        owner,
        end: owner ? "remove" : "leave",
      });
      expect({ name, owner, rename: rows.includes("rename") }).toEqual({
        name,
        owner,
        rename: owner,
      });
      // A group or a shared conversation: its people, never Add people, Move to… or a routine.
      expect({ name, people: rows.includes("people-in-group") }).toEqual({
        name,
        people: group,
      });
      if (group) {
        expect(rows).not.toContain("add-people");
        expect(rows).not.toContain("move");
        expect(rows).not.toContain("schedule");
      } else expect(rows).toContain("add-people");
    }
  }
});

test("only a subthread leads back to its Bot and lists its Participants, and never a shared one's", () => {
  const rows = (
    conversation: (typeof KINDS)[keyof typeof KINDS],
    shared: boolean,
  ) =>
    ids(
      chatMenuRows({
        kind: barMenuKind(conversation),
        botName: "Research",
        addPeople: false,
        shared,
      }),
    );
  expect(rows(KINDS.subthread, false).slice(0, 2)).toEqual([
    "back-to-bot",
    "participants",
  ]);
  expect(rows(KINDS["shared subthread"], true)).toContain("back-to-bot");
  expect(rows(KINDS["shared subthread"], true)).not.toContain("participants");
  for (const name of [
    "older chat",
    "older group",
    "shared, from New chat",
  ] as const) {
    expect(rows(KINDS[name], name.startsWith("shared"))).not.toContain(
      "back-to-bot",
    );
    expect(rows(KINDS[name], name.startsWith("shared"))).not.toContain(
      "participants",
    );
  }
});

/*
 * A ROW NAMES THE SCREEN IT OPENS. SEEN IN REAL USE (2 Jan 2027): People in this group opened a panel titled "People
 * in this conversation". Each row of the bar's menu that opens a titled sheet says the sheet's title, from one wording
 * the row and the sheet both read, the design's words (PEOPLE_IN_GROUP is the web app's too).
 */
test("each row of the bar's menu that opens a titled sheet names it as the sheet's title", () => {
  const rows = chatMenuRows({
    kind: "subthread",
    botName: "Research",
    addPeople: false,
    group: true,
  });
  const read = (...path: string[]) =>
    readFileSync(join(import.meta.dir, "..", ...path), "utf8");
  // Row, the words it says, and where each screen it opens takes its title from.
  const opens = [
    {
      id: "people-in-group",
      words: PEOPLE_IN_GROUP,
      constant: "PEOPLE_IN_GROUP",
      screens: [
        // A shared conversation's people (peopleRowScreen(true)), the new design's sheet.
        ["src", "shared-conversation", "people-sheet.tsx"],
        // A plain group's details (peopleRowScreen(false)), titled so in the new design.
        ["app", "conversation-info.tsx"],
      ],
    },
    {
      id: "participants",
      words: PARTICIPANTS_WORDS.title,
      constant: "PARTICIPANTS_WORDS.title",
      screens: [["app", "participants.tsx"]],
    },
  ];
  for (const open of opens) {
    expect(rows.find((row) => row.id === open.id)?.title).toBe(open.words);
    for (const screen of open.screens)
      expect({ screen, title: read(...screen) }).toMatchObject({
        title: expect.stringMatching(
          new RegExp(
            `(SheetTitle title=\\{|title: )${open.constant.replace(".", "\\.")}\\b`,
          ),
        ),
      });
  }
  expect(peopleRowScreen(true)).toBe("/conversation-people");
  expect(peopleRowScreen(false)).toBe("/conversation-info");
});

test("People in this group opens a shared conversation's people, and a plain group's details", () => {
  expect(peopleRowScreen(true)).toBe("/conversation-people");
  expect(peopleRowScreen(false)).toBe("/conversation-info");
  const app = join(import.meta.dir, "..", "app");
  expect(statSync(join(app, "conversation-people.tsx")).isFile()).toBe(true);
  expect(statSync(join(app, "conversation-info.tsx")).isFile()).toBe(true);
});

test("every screen a conversation opens on draws its bar's options in the new design", () => {
  // The one-Bot and group screen, and a shared conversation's: each mounts the options for what the main chat's bar
  // doesn't cover, so no kind is left without them.
  const root = join(import.meta.dir, "..");
  for (const file of [
    "app/conversation.tsx",
    "src/shared-conversation/shared-conversation.tsx",
  ]) {
    const source = readFileSync(join(root, file), "utf8");
    expect({ file, mounts: /<ConversationMenu\b/.test(source) }).toEqual({
      file,
      mounts: true,
    });
    expect({
      file,
      asked: /drawsConversationMenu\(/.test(source),
    }).toEqual({ file, asked: true });
  }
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
