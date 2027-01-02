/**
 * A shared conversation's people on the phone, as the web app decides them (src/shared-conversation/people-rules.ts):
 * who may take whom out, who the field may add, what New chat sends to start one, and what it says when started from
 * another conversation. The words are held to the web app's own source, so a change to either side's fails here
 * until the other says the same.
 */
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import * as webCompose from "../../app/src/components/channels/compose-state";
import type { ConversationMember } from "../src/api/generated/model";
import {
  ADD_PLACEHOLDER,
  addUnavailable,
  botAddedLine,
  botsOf,
  botsToInvite,
  DEACTIVATED,
  groupBots,
  IN_THIS_CONVERSATION,
  iStarted,
  MAX_BOTS,
  MAX_PEOPLE,
  mayRemoveBot,
  memberKeys,
  NOT_SIGNED_IN,
  PEOPLE_DESCRIPTION,
  PEOPLE_TITLE,
  peopleOf,
  personAction,
  personAddedLine,
  startedFromLine,
  startedFromOf,
  startPlan,
  type ToBot,
  toUnavailable,
  withBot,
  withPerson,
} from "../src/shared-conversation/people-rules";

const MEMBERS: ConversationMember[] = [
  {
    kind: "person",
    id: "ada",
    name: "Ada",
    email: "ada@example.com",
    creator: true,
  },
  {
    kind: "person",
    id: "grace",
    name: null,
    email: "Grace@Example.com",
    creator: false,
  },
  { kind: "bot", id: "research", name: "Research" },
  { kind: "bot", id: "writer", name: "Writer" },
];

const bot = (id: string): ToBot => ({ id, name: id, seed: id, finish: null });

test("the owner can take anyone out but not leave while others are in it; anyone else can only leave; nobody acts on a row being added", () => {
  const people = peopleOf(MEMBERS);
  const [ada, grace] = people;
  if (!ada || !grace) throw new Error("no people");
  expect(iStarted(people, "ada")).toBe(true);
  expect(iStarted(people, "grace")).toBe(false);
  const asAda = { me: "ada", joining: false };
  const asGrace = { me: "grace", joining: false };
  expect(personAction(ada, people, asAda)).toBeNull();
  expect(personAction(grace, people, asAda)).toBe("Remove");
  expect(personAction(grace, people, { ...asAda, joining: true })).toBeNull();
  expect(personAction(grace, people, asGrace)).toBe("Leave");
  expect(personAction(ada, people, asGrace)).toBeNull();
  // The owner alone in it may leave, as the server lets them (shared/people-actions.ts).
  expect(personAction(ada, [ada], asAda)).toBe("Leave");
  // A reader who isn't in the list is offered nothing.
  expect(personAction(grace, people, { me: "lin", joining: false })).toBeNull();
});

test("a Bot comes out by the starter or its owner, and the last Bot always stays", () => {
  const mine = new Set(["writer"]);
  expect(
    mayRemoveBot("research", { botsInIt: 2, iCreated: true, mine: new Set() }),
  ).toBe(true);
  expect(mayRemoveBot("writer", { botsInIt: 2, iCreated: false, mine })).toBe(
    true,
  );
  expect(mayRemoveBot("research", { botsInIt: 2, iCreated: false, mine })).toBe(
    false,
  );
  expect(mayRemoveBot("writer", { botsInIt: 1, iCreated: true, mine })).toBe(
    false,
  );
});

test("the field offers nobody already in it (by id or address, any case), nobody being added, and nobody who hasn't signed in", () => {
  const inIt = memberKeys(peopleOf(MEMBERS));
  const none = new Set<string>();
  expect(addUnavailable({ id: "ada", email: "x@y.z" }, inIt, none)).toBe(
    IN_THIS_CONVERSATION,
  );
  expect(
    addUnavailable({ id: "other-id", email: "grace@example.com" }, inIt, none),
  ).toBe(IN_THIS_CONVERSATION);
  expect(
    addUnavailable(
      { id: "lin", email: "lin@example.com" },
      inIt,
      new Set(["lin"]),
    ),
  ).toBe(IN_THIS_CONVERSATION);
  expect(addUnavailable({ id: "new", email: "  " }, inIt, none)).toBe(
    NOT_SIGNED_IN,
  );
  expect(
    addUnavailable({ id: "lin", email: "lin@example.com" }, inIt, none),
  ).toBeNull();
});

test("New chat's To: takes nobody deactivated or not signed in", () => {
  expect(toUnavailable({ email: "a@b.c", deactivated: true })).toBe(
    DEACTIVATED,
  );
  expect(toUnavailable({ email: "" })).toBe(NOT_SIGNED_IN);
  expect(toUnavailable({ email: "a@b.c" })).toBeNull();
});

test("the Bots offered to bring in are the person's shown ones not in it yet, matching what is typed", () => {
  const mine = [
    { id: "research", name: "Research" },
    { id: "planner", name: "Planner" },
    { id: "secret", name: "Plan B", hidden: true },
  ];
  expect(
    botsToInvite(mine, botsOf(MEMBERS), "plan").map((one) => one.id),
  ).toEqual(["planner"]);
  expect(botsToInvite(mine, botsOf(MEMBERS), "").map((one) => one.id)).toEqual([
    "planner",
  ]);
});

test("with people it starts shared, sending exactly the Bots, the addresses and where it started from", () => {
  expect(
    startPlan({
      bots: [bot("research"), bot("writer")],
      people: [{ email: "grace@example.com", name: null }],
      offered: true,
      startedFrom: "group-1",
    }),
  ).toEqual({
    kind: "shared",
    body: {
      botIds: ["research", "writer"],
      shared: true,
      people: ["grace@example.com"],
      startedFrom: "group-1",
    },
  });
  // One Bot and a person is shared too, and without a source it names none.
  expect(
    startPlan({
      bots: [bot("research")],
      people: [{ email: "grace@example.com", name: "Grace" }],
      offered: true,
    }),
  ).toEqual({
    kind: "shared",
    body: { botIds: ["research"], shared: true, people: ["grace@example.com"] },
  });
});

test("people and no Bot can't start: there is nothing said yet to name one", () => {
  expect(
    startPlan({
      bots: [],
      people: [{ email: "grace@example.com", name: null }],
      offered: true,
    }).kind,
  ).toBe("needsBot");
});

test("without people it is today's sheet: one Bot opens its chat where offered, two or more a group", () => {
  expect(startPlan({ bots: [bot("a")], people: [], offered: true })).toEqual({
    kind: "one",
    botId: "a",
  });
  expect(
    startPlan({ bots: [bot("a"), bot("b")], people: [], offered: true }),
  ).toEqual({ kind: "group", botIds: ["a", "b"] });
  expect(startPlan({ bots: [], people: [], offered: true }).kind).toBe(
    "nobody",
  );
});

test("someone not offered shared conversations never sends people or shared, whatever To: holds", () => {
  const people = [{ email: "grace@example.com", name: null }];
  expect(startPlan({ bots: [bot("a")], people, offered: false }).kind).toBe(
    "needsAnotherBot",
  );
  expect(
    startPlan({ bots: [bot("a"), bot("b")], people, offered: false }),
  ).toEqual({ kind: "group", botIds: ["a", "b"] });
  expect(startPlan({ bots: [], people, offered: false }).kind).toBe("nobody");
});

test("To: keeps the API's limits: 20 Bots, the earliest dropped; 50 people, no more taken; nobody twice", () => {
  expect(MAX_BOTS).toBe(webCompose.MAX_RECIPIENTS);
  expect(MAX_PEOPLE).toBe(webCompose.MAX_PEOPLE);
  let bots: ToBot[] = [];
  for (let index = 0; index < 22; index++)
    bots = withBot(bots, bot(`b${index}`));
  expect(bots).toHaveLength(20);
  expect(bots[0]?.id).toBe("b2");
  expect(withBot(bots, bot("b5"))).toHaveLength(20);

  let people = [{ email: "a@x.com", name: null }];
  people = withPerson(people, { email: "A@X.com", name: "A" });
  expect(people).toHaveLength(1);
  for (let index = 0; index < 60; index++)
    people = withPerson(people, { email: `p${index}@x.com`, name: null });
  expect(people).toHaveLength(50);
  const plan = startPlan({ bots: [bot("a")], people, offered: true });
  expect(plan.kind === "shared" && plan.body.people?.length).toBe(50);
});

test("started from a group: its people but the person, its Bots the person can use, and a line saying who was left out", () => {
  const from = startedFromOf(
    { name: "Launch", botIds: ["research", "writer", "theirs"], shared: true },
    MEMBERS,
    [
      { id: "research", name: "Research", avatarSeed: "r" },
      { id: "writer", name: "Writer" },
    ],
    "ada",
  );
  expect(from.group).toBe(true);
  expect(from.bots.map((one) => one.id)).toEqual(["research", "writer"]);
  expect(from.people).toEqual([{ email: "Grace@Example.com", name: null }]);
  expect(from.leftOut).toBe(1);
  expect(startedFromLine(from)).toBe(
    "A new shared conversation with the people and Bots from Launch. That group stays as it is, and nothing said there is copied. One of its Bots isn't yours to share, so it's left out.",
  );
});

test("started from a one-Bot chat: that Bot, nobody else, and it says that conversation", () => {
  const from = startedFromOf(
    { name: "Trip plans", botIds: ["research"] },
    undefined,
    [{ id: "research", name: "Research" }],
    "ada",
  );
  expect(from.group).toBe(false);
  expect(from.people).toEqual([]);
  expect(startedFromLine(from)).toBe(
    "A new shared conversation with the people and Bots from Trip plans. That conversation stays as it is, and nothing said there is copied.",
  );
});

/** A web app source file's text, with its JSX line breaks read as the single spaces they render as. */
const webSaid = (...parts: string[]) =>
  readFileSync(join(import.meta.dir, "../../app/src", ...parts), "utf8")
    .replace(/\{" "\}/g, " ")
    .replace(/\s+/g, " ");

test("the words are the web app's", () => {
  const people = webSaid("components", "channels", "group-people.tsx");
  for (const said of [
    PEOPLE_TITLE,
    PEOPLE_DESCRIPTION,
    ADD_PLACEHOLDER,
    IN_THIS_CONVERSATION,
    NOT_SIGNED_IN,
    "Started this conversation",
    "Adding…",
  ])
    expect(people).toContain(said);
  expect(people).toContain("was added. Everyone here can ask it now.");
  expect(botAddedLine("Research")).toBe(
    "Research was added. Everyone here can ask it now.",
  );
  expect(personAddedLine({ name: null, email: "grace@example.com" })).toBe(
    "grace@example.com was added.",
  );
  // New chat's note and started-from line are one file in shared/, which the web app draws and the phone copies
  // (mobile/tests/ai-providers-copy.test.ts holds the copy to it), so neither keeps words of its own.
  const start = webSaid("routes", "_authed", "_app", "channel", "new.tsx");
  expect(start).toContain(
    'import { SHARED_NOTE, startedFromLine, } from "@openbot/shared/new-conversation-words";',
  );
  expect(start).toContain("{SHARED_NOTE}");
  expect(start).toContain("{startedFromLine({");
  expect(start).not.toContain("nothing said there is copied");
  expect(webSaid("lib", "organizations", "words.ts")).toContain(
    `DEACTIVATED = "${DEACTIVATED}"`,
  );
});

/** A file of the phone's, as written. The screens need a phone, so where they are wired, their source is read. */
const phone = (...parts: string[]) =>
  readFileSync(join(import.meta.dir, "..", ...parts), "utf8");

test("every write to a shared conversation tells the offer when the server refuses it as not offered", () => {
  const writes = phone("src", "shared-conversation", "people.ts");
  const catches = writes.match(/catch \(error\) \{/g) ?? [];
  expect(catches.length).toBeGreaterThanOrEqual(5);
  expect(writes.match(/noteSharedRefusal\(error\);/g)).toHaveLength(
    catches.length,
  );
});

test("people, the People sheet and Start a shared conversation show only where shared conversations are offered", () => {
  const layout = phone("app", "_layout.tsx");
  const sheet = layout.indexOf('name="conversation-people"');
  expect(sheet).toBeGreaterThan(-1);
  expect(layout.slice(sheet, sheet + 300)).toContain("...SHEET");

  const newChat = phone("app", "new-conversation.tsx");
  expect(newChat).toContain("const offered = useSharedOffered(");
  expect(newChat).toContain("const choosing = offered && grouping;");
  expect(newChat).toContain("enabled: choosing && morePeople(people)");
  expect(newChat).toContain('const fromId = offered && from ? from : "";');
  expect(newChat).toContain("{choosing ? (");

  const info = phone("app", "conversation-info.tsx");
  expect(info).toContain("{offered && conversation.data ? (");
  expect(info).toContain("params: { from: channelId }");

  const peopleSheet = phone("app", "conversation-people.tsx");
  expect(peopleSheet).toContain("enabled: signedIn && offered");
  expect(peopleSheet).toContain("{offered ? (");
});

/*
 * A PLAIN GROUP TAKES ANOTHER BOT ON THE PHONE TOO. The group's details (conversation-info.tsx) listed its Bots with
 * no way to add one, while the server and the web app's People in this group take one: the same rule as the server's
 * (shared-members `addBot`, `removeBot`), offered or the person's own subthread, and two always stay.
 */
test("a plain group's details add a Bot where the server takes one, and take one out while two stay", () => {
  const base = { offered: true, subthread: false, owner: true, botsInIt: 2 };
  expect(groupBots(base).add).toBe(true);
  expect(groupBots({ ...base, offered: false }).add).toBe(false);
  expect(groupBots({ ...base, offered: false, subthread: true }).add).toBe(
    true,
  );
  // Two Bots: none taken out, a group is two or more.
  expect(groupBots(base).remove({ mine: true })).toBe(false);
  const three = { ...base, botsInIt: 3 };
  expect(groupBots(three).remove({ mine: false })).toBe(true);
  // Not its owner: only their own Bot.
  expect(groupBots({ ...three, owner: false }).remove({ mine: false })).toBe(
    false,
  );
  expect(groupBots({ ...three, owner: false }).remove({ mine: true })).toBe(
    true,
  );
  // Not offered: the server refuses a removal there, the person's subthread too.
  expect(
    groupBots({ ...three, offered: false, subthread: true }).remove({
      mine: true,
    }),
  ).toBe(false);

  const info = phone("app", "conversation-info.tsx");
  expect(info).toContain("const rule = groupBots({");
  expect(info).toContain("title={ADD_A_BOT}");
  expect(info).toContain("addBot(channelId, botId)");
  expect(info).toContain("removeBot(channelId, bot.id)");
});
