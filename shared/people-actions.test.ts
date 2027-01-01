import { expect, test } from "bun:test";
import { type PersonInConversation, rowOffers } from "./people-actions";

// A shared conversation as the member list gives it: its owner, somebody who can post, somebody who only reads
// (a Bot shared with them as Read), and somebody added before they signed in.
const OWNER: PersonInConversation = {
  id: "priya",
  owner: true,
  pending: false,
};
const POSTS: PersonInConversation = {
  id: "marcus",
  owner: false,
  pending: false,
  access: "read_reply",
};
const READS: PersonInConversation = {
  id: "rita",
  owner: false,
  pending: false,
  access: "read",
};
const PENDING: PersonInConversation = {
  id: "pending_new",
  owner: false,
  pending: true,
};
const OLD_SERVER: PersonInConversation = {
  id: "sam",
  owner: false,
  pending: false,
};
const ALL = [OWNER, POSTS, READS, PENDING, OLD_SERVER];

test("the owner may make an owner only of somebody in it who can post, and take anybody out", () => {
  expect(rowOffers(POSTS, ALL, "priya")).toEqual({
    leave: false,
    remove: true,
    makeOwner: true,
  });
  expect(rowOffers(OLD_SERVER, ALL, "priya").makeOwner).toBe(true);
  expect(rowOffers(READS, ALL, "priya")).toEqual({
    leave: false,
    remove: true,
    makeOwner: false,
  });
  expect(rowOffers(PENDING, ALL, "priya")).toEqual({
    leave: false,
    remove: true,
    makeOwner: false,
  });
});

test("anybody else is offered nothing on others' rows, and Leave on their own", () => {
  for (const reader of ["marcus", "rita", "pending_new", "sam"])
    for (const person of ALL)
      expect(rowOffers(person, ALL, reader)).toEqual({
        leave: person.id === reader,
        remove: false,
        makeOwner: false,
      });
});

test("the owner may leave only once nobody else is in it", () => {
  expect(rowOffers(OWNER, ALL, "priya").leave).toBe(false);
  expect(rowOffers(OWNER, [OWNER, PENDING], "priya").leave).toBe(false);
  expect(rowOffers(OWNER, [OWNER], "priya")).toEqual({
    leave: true,
    remove: false,
    makeOwner: false,
  });
});

test("a reader who isn't known, or isn't in the list, is offered nothing", () => {
  const nothing = { leave: false, remove: false, makeOwner: false };
  expect(rowOffers(POSTS, ALL, undefined)).toEqual(nothing);
  expect(rowOffers(POSTS, ALL, "stranger")).toEqual(nothing);
});
