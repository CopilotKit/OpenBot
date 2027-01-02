/**
 * Everyone a conversation's lines name, on the phone and in the web app, held to each other: who left, as every page
 * read says them, and the name each person and Bot is said by. The phone reads the wire's shapes
 * (src/conversation-names.ts); the web app reads its own group's (app/src/lib/groups.ts), which it builds from the same
 * answers. Each case is the same answer read both ways.
 *
 * Where the phone differs from the web app today, the case is `test.failing`: the web app is the reference.
 */
import { describe, expect, test } from "bun:test";
import * as web from "../../app/src/lib/groups";
import type {
  ConversationMember,
  FormerConversationMember,
} from "../src/api/generated/model";
import * as phone from "../src/conversation-names";

/** The web app's reading of who a page says left (groups.ts reads every page so). */
function webFormer(
  members: readonly FormerConversationMember[] | undefined,
): web.FormerMembers | undefined {
  if (!members) return undefined;
  return {
    people: members
      .filter((member) => member.kind === "person")
      .map((member) => ({
        userId: member.id,
        name: member.name,
        email: member.email ?? "",
      })),
    bots: members
      .filter((member) => member.kind === "bot")
      .map((member) => ({
        id: member.id,
        name: member.name ?? "",
        ...(member.avatarSeed ? { avatarSeed: member.avatarSeed } : {}),
        ...(member.finish ? { finish: member.finish } : {}),
      })),
  };
}

/** The web app's group as far as names go, from the members list and who left. */
function webGroup(
  members: readonly ConversationMember[],
  former: readonly FormerConversationMember[] | undefined,
) {
  return {
    people: members
      .filter((member) => member.kind === "person")
      .map((member) => ({
        userId: member.id,
        email: member.email ?? "",
        name: member.name,
        creator: member.creator ?? false,
      })),
    bots: members
      .filter((member) => member.kind === "bot")
      .map((member) => ({ id: member.id, name: member.name ?? "" })),
    former: webFormer(former),
  };
}

const person = (
  id: string,
  name: string | null,
  email = `${id}@example.com`,
): ConversationMember => ({ kind: "person", id, name, email });
const bot = (id: string, name: string | null): ConversationMember => ({
  kind: "bot",
  id,
  name,
});
const left = (member: ConversationMember): FormerConversationMember =>
  member as FormerConversationMember;

/** Who the web app holds as having left, as ids and names, in no order. */
const said = (former: web.FormerMembers | undefined) =>
  former
    ? {
        people: former.people
          .map((one) => `${one.userId}:${one.name}:${one.email}`)
          .sort(),
        bots: former.bots.map((one) => `${one.id}:${one.name}`).sort(),
      }
    : undefined;

describe("who left, from every page read", () => {
  const pages: Record<string, (FormerConversationMember[] | undefined)[]> = {
    "nobody left": [undefined, []],
    "one page names who left": [[left(person("grace", "Grace"))]],
    "later pages win": [
      [left(person("grace", "Grace")), left(bot("writer", "Writer"))],
      [left(person("grace", "Grace Hopper"))],
      undefined,
      [left(bot("old", "Old Bot"))],
    ],
  };
  for (const [name, reads] of Object.entries(pages))
    test(`${name}: the phone holds who the web app holds`, () => {
      const page = phone.withFormer(
        { formerMembers: [] as FormerConversationMember[] },
        phone.formerIn(...reads.map((formerMembers) => ({ formerMembers }))),
      );
      const held = page.formerMembers?.length
        ? webFormer(page.formerMembers)
        : undefined;
      expect(said(held)).toEqual(said(web.withFormer(...reads.map(webFormer))));
    });
});

describe("the name each one is said by", () => {
  const cases: Record<
    string,
    {
      members: ConversationMember[];
      former?: FormerConversationMember[];
    }
  > = {
    "everyone in it": {
      members: [
        person("ada", "Ada"),
        person("grace", null),
        bot("research", "Research"),
        bot("writer", "Writer"),
      ],
    },
    "somebody who left, and somebody who came back": {
      members: [person("ada", "Ada"), person("lin", "Lin Chen")],
      former: [
        left(person("grace", "Grace")),
        left(person("lin", "Lin")),
        left(bot("old", "Old Bot")),
      ],
    },
  };

  for (const [name, { members, former }] of Object.entries(cases))
    test(`${name}: the same names on both`, () => {
      const ids = members
        .filter((member) => member.kind === "bot")
        .map((member) => member.id);
      const group = webGroup(members, former);
      expect([...phone.namedPeople(members, former)]).toEqual([
        ...web.namedPeople(group),
      ]);
      expect([
        ...phone.botNames(
          phone.namedBots(ids, members, former, undefined, "Unnamed Bot"),
        ),
      ]).toEqual([...web.namedBots(group)]);
    });

  // Known difference: the web is the reference; see the phonecopies report
  test.failing("a name with spaces around it is said as the web app says it", () => {
    const members = [person("ada", "  Ada  ")];
    expect([...phone.namedPeople(members, undefined)]).toEqual([
      ...web.namedPeople(webGroup(members, undefined)),
    ]);
  });

  // Known difference: the web is the reference; see the phonecopies report
  test.failing("somebody with neither a name nor an address is listed as the web app lists them", () => {
    const members = [person("new", null, "")];
    const former = [left(person("new", "Was named"))];
    expect([...phone.namedPeople(members, former)]).toEqual([
      ...web.namedPeople(webGroup(members, former)),
    ]);
  });
});
