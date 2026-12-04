import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { QueryClient } from "@tanstack/react-query";
import type { ChannelSummary } from "@/lib/channels/queries";
import { suggestedPeopleQueryOptions } from "@/lib/channels/suggested-people";
import {
  answerGroupRead,
  type GroupFixture,
  problem,
} from "./conversations-api";
import {
  MEMBERS_PATH,
  membersResponse,
  organizationMember,
} from "./organizations-api";

/**
 * The people a new conversation's card offers: the others in the person's latest shared
 * conversations, newest first, then members of the organization until there are two. Never the
 * person themselves, nobody deactivated, nobody who has not signed in.
 */

const ME = {
  userId: "me",
  email: "me@example.test",
  name: "Me",
  creator: true,
};
const MARCUS = {
  userId: "usr_marcus",
  email: "marcus@example.test",
  name: "Marcus",
  creator: false,
};
const SAM = {
  userId: "usr_sam",
  email: "sam@example.test",
  name: "Sam",
  creator: false,
};

let groups: Record<string, GroupFixture> = {};
let broken = new Set<string>();
const EVERYONE = () => [
  organizationMember("Me", "me@example.test", "member", { id: "me" }),
  organizationMember("Ana", "ana@example.test", "member"),
  organizationMember("Ben", "ben@example.test", "member"),
  organizationMember("Cy", "cy@example.test", "member"),
  organizationMember("Marcus", "marcus@example.test", "member", {
    id: "usr_marcus",
  }),
  organizationMember("Sam", "sam@example.test", "member", { id: "usr_sam" }),
];
let organization = EVERYONE();
let originalFetch: typeof fetch;

beforeAll(() => {
  originalFetch = globalThis.fetch;
  globalThis.fetch = (async (
    input: Parameters<typeof fetch>[0],
    init?: RequestInit,
  ) => {
    const url = new URL(String(input), "http://openbot.invalid");
    if (url.pathname === MEMBERS_PATH) {
      // The server's search matches a name or an address, as the organization's own does.
      const search = url.searchParams.get("search")?.toLowerCase();
      return membersResponse(
        String(input),
        search
          ? organization.filter(
              (one) =>
                one.email.toLowerCase().includes(search) ||
                (one.name ?? "").toLowerCase().includes(search),
            )
          : organization,
      );
    }
    for (const [id, group] of Object.entries(groups)) {
      if (broken.has(id) && url.pathname.includes(id))
        return problem(500, "Broken.");
      const read = answerGroupRead(input, init, id, group);
      if (read) return read;
    }
    return problem(404, "Not here.");
  }) as typeof fetch;
});
afterEach(() => {
  groups = {};
  broken = new Set();
  organization = EVERYONE();
});
afterAll(() => {
  globalThis.fetch = originalFetch;
});

const conversation = (id: string, at: string, shared = true) =>
  ({
    id,
    agentIds: ["ada"],
    shared,
    lastMessageAt: at,
    createdAt: at,
  }) as unknown as ChannelSummary;
const group = (people: GroupFixture["people"]): GroupFixture => ({
  bots: [{ id: "ada", name: "Ada" }],
  people,
  messages: [],
});
const suggested = (roster: ChannelSummary[]) =>
  new QueryClient().fetchQuery(
    suggestedPeopleQueryOptions({ roster, meId: "me", enabled: true }),
  );
const emails = (people: { email: string }[]) => people.map((p) => p.email);

test("the others in the latest shared conversations come first, newest first", async () => {
  groups = { older: group([ME, SAM]), newer: group([ME, MARCUS]) };
  const people = await suggested([
    conversation("older", "2026-12-01T10:00:00.000Z"),
    conversation("newer", "2026-12-03T10:00:00.000Z"),
  ]);
  expect(emails(people)).toEqual(["marcus@example.test", "sam@example.test"]);
});

test("with no shared conversation, the organization's members fill the rows", async () => {
  const people = await suggested([
    conversation("plain", "2026-12-03T10:00:00.000Z", false),
  ]);
  expect(emails(people)).toEqual(["ana@example.test", "ben@example.test"]);
});

test("a deactivated member, or one who has not signed in, is never offered", async () => {
  organization = [
    organizationMember("Ana", "ana@example.test", "member", {
      deactivated: true,
    }),
    organizationMember("Pending", "", "member"),
    organizationMember("Ben", "ben@example.test", "member"),
    organizationMember("Cy", "cy@example.test", "member"),
  ];
  expect(emails(await suggested([]))).toEqual([
    "ben@example.test",
    "cy@example.test",
  ]);
});

test("a conversation whose people can't be read is passed over", async () => {
  groups = { gone: group([ME, MARCUS]) };
  broken = new Set(["gone"]);
  const people = await suggested([
    conversation("gone", "2026-12-03T10:00:00.000Z"),
  ]);
  expect(emails(people)).toEqual(["ana@example.test", "ben@example.test"]);
});

test("somebody in a conversation and in the organization is offered once", async () => {
  groups = { one: group([ME, MARCUS]) };
  organization = [
    organizationMember("Marcus", "marcus@example.test", "member", {
      id: "usr_marcus",
    }),
    organizationMember("Ana", "ana@example.test", "member"),
  ];
  const people = await suggested([
    conversation("one", "2026-12-03T10:00:00.000Z"),
  ]);
  expect(emails(people)).toEqual(["marcus@example.test", "ana@example.test"]);
});

test("somebody deactivated since a shared conversation, or gone from the organization, is passed over", async () => {
  groups = { one: group([ME, MARCUS, SAM]) };
  organization = EVERYONE()
    .filter((one) => one.email !== "sam@example.test")
    .map((one) =>
      one.email === "marcus@example.test" ? { ...one, deactivated: true } : one,
    );
  const people = await suggested([
    conversation("one", "2026-12-03T10:00:00.000Z"),
  ]);
  expect(emails(people)).toEqual(["ana@example.test", "ben@example.test"]);
});
