/**
 * THE PHONE OFFERS DELETE AND LEAVE BY THE WEB APP'S ONE RULE, IN EVERY MENU, FOR EVERY KIND OF CONVERSATION.
 *
 * The rule is `conversationEndings` (shared/conversation-actions.ts): a Bot's main chat offers neither; every other
 * conversation offers Delete to whoever owns it and Leave to anybody else in it; the owner of a shared one has Leave
 * beside Delete. The web app's menus are held to it by app/tests/conversation-delete-offered.test.tsx. This is the
 * phone's half of that guard: the same kinds, through the phone's own menus, the held row in Subthreads and the bar's
 * more (...) menu, which All subthread options draws too (app/subthread-options.tsx).
 *
 * FOUND ON 2 JAN 2027: the web app's menus were put on one rule, and the phone's still decided on their own: its row
 * offered Delete only for `canRename` and never Leave, and its bar gave the owner of a shared conversation Delete
 * without Leave, where the web app's group options offer both.
 */
import { expect, setDefaultTimeout, test } from "bun:test";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import {
  type ConversationEndings,
  conversationEndings,
} from "../../shared/conversation-actions";
import { barMenuKind, chatMenuRows } from "../src/main-chat/chat-menu";
import { endingFieldsOf, rowMenu } from "../src/subthreads/menu";

// It reads the phone's source tree: 5x its slowest test, at least 15 s (scripts/test-timeouts.ts).
setDefaultTimeout(15_000);

const NONE = { delete: false, leave: false };
const DELETE = { delete: true, leave: false };
const LEAVE = { delete: false, leave: true };
const BOTH = { delete: true, leave: true };

type Kind = {
  /** The web guard's name for it, word for word, so the two lists stay one. */
  name: string;
  conversation: {
    botIds: string[];
    main?: boolean;
    originConversationId?: string;
    shared?: boolean;
  };
  /** What the lists say of who owns it; undefined from a server that doesn't say. */
  owner: boolean | undefined;
  /** What the rule gives it, said here by hand, as the web guard says it. */
  ends: ConversationEndings;
};

const KINDS: Kind[] = [
  {
    name: "a Bot's main chat",
    conversation: { botIds: ["ledger"], main: true },
    owner: true,
    ends: NONE,
  },
  {
    name: "a subthread",
    conversation: { botIds: ["ledger"], originConversationId: "main-ledger" },
    owner: true,
    ends: DELETE,
  },
  {
    name: "an older conversation, from before main chats",
    conversation: { botIds: ["ledger"] },
    owner: true,
    ends: DELETE,
  },
  {
    name: "a chat imported from ChatGPT",
    conversation: { botIds: ["ledger"] },
    owner: true,
    ends: DELETE,
  },
  {
    name: "a conversation from a server that doesn't say who owns it",
    conversation: { botIds: ["ledger"] },
    owner: undefined,
    ends: DELETE,
  },
  {
    name: "a group of Bots the person started",
    conversation: {
      botIds: ["ledger", "scout"],
      originConversationId: "main-ledger",
    },
    owner: true,
    ends: DELETE,
  },
  {
    name: "a group of Bots somebody else owns",
    conversation: { botIds: ["ledger", "scout"] },
    owner: false,
    ends: LEAVE,
  },
  {
    name: "a shared conversation the person owns",
    conversation: { botIds: ["ledger"], shared: true },
    owner: true,
    ends: BOTH,
  },
  {
    name: "a shared conversation somebody else owns",
    conversation: { botIds: ["ledger"], shared: true },
    owner: false,
    ends: LEAVE,
  },
];

/** The conversation as the phone's lists hold it. */
const listed = (kind: Kind) => ({
  ...kind.conversation,
  ...(kind.owner === undefined
    ? {}
    : { owner: kind.owner, canRename: kind.owner }),
});

/** What a menu offers of the two, by its rows' ids. */
const endsOf = (ids: readonly string[]): ConversationEndings => ({
  delete: ids.includes("remove"),
  leave: ids.includes("leave"),
});

for (const kind of KINDS)
  test(`the rule gives ${kind.name} ${JSON.stringify(kind.ends)}`, () => {
    const summary = listed(kind);
    expect(
      conversationEndings({
        main: summary.main,
        shared: summary.shared,
        owner: kind.owner,
      }),
    ).toEqual(kind.ends);
  });

for (const kind of KINDS)
  test(`a phone's held row in Subthreads offers ${kind.name} what the rule gives`, () => {
    const ids = rowMenu({
      ...endingFieldsOf(listed(kind)),
      pinned: false,
      archived: false,
      sortable: false,
      index: 0,
      pins: 0,
      archive: true,
    }).map((item) => item.id);
    expect(endsOf(ids)).toEqual(kind.ends);
  });

for (const kind of KINDS)
  test(`a phone's conversation options and All subthread options offer ${kind.name} what the rule gives`, () => {
    const summary = listed(kind);
    const shared = summary.shared === true;
    const group = shared || summary.botIds.length > 1;
    const barKind = barMenuKind(summary);
    // As app/subthread-options.tsx and the bar's menu make them: the conversation's own rows, except on a main chat
    // (src/subthreads/use-subthread-menu.ts builds this input).
    const ids = chatMenuRows({
      kind: barKind,
      botName: "Ledger",
      addPeople: !group,
      group,
      shared,
      ...(barKind === "main"
        ? {}
        : {
            subthread: {
              ...endingFieldsOf(summary),
              pinned: false,
              archived: false,
              botChange: true,
              botCount: summary.botIds.length,
              task: false,
              botDrives: false,
              routine: false,
              archive: true,
              group,
            },
          }),
    }).map((row) => row.id);
    expect(endsOf(ids)).toEqual(kind.ends);
  });

test("the phone's kinds are the web guard's, so a kind added to one is held in both apps", () => {
  const web = readFileSync(
    join(
      import.meta.dir,
      "..",
      "..",
      "app",
      "tests",
      "conversation-delete-offered.test.tsx",
    ),
    "utf8",
  );
  const table = web.slice(
    web.indexOf("const KINDS: Kind[] = ["),
    web.indexOf("\n];", web.indexOf("const KINDS: Kind[] = [")),
  );
  const names = [...table.matchAll(/^ {4}name: "([^"]+)",$/gm)].map(
    (match) => match[1],
  );
  expect(names.length).toBeGreaterThan(0);
  expect(KINDS.map((kind) => kind.name)).toEqual(names);
});

test("no screen of the phone draws a Delete or Leave row of its own: each comes from src/subthreads/menu.ts", () => {
  const root = join(import.meta.dir, "..");
  const own: string[] = [];
  const walk = (dir: string) => {
    for (const entry of readdirSync(dir)) {
      const path = join(dir, entry);
      if (statSync(path).isDirectory()) {
        if (entry !== "generated" && entry !== "shared-copy") walk(path);
      } else if (/\.tsx?$/.test(entry)) {
        const text = readFileSync(path, "utf8");
        // The rows' words: Leave group, and Delete named by what it deletes.
        if (/"Leave group"|DELETE_BY_KIND\[[^\]]+\]\.menu/.test(text))
          own.push(relative(root, path));
      }
    }
  };
  walk(join(root, "src"));
  walk(join(root, "app"));
  expect(own).toEqual([join("src", "subthreads", "menu.ts")]);
});
