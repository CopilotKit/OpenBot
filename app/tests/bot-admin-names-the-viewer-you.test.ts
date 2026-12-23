/**
 * Every Bot admin wording that names a person says "you" when that person is the one looking.
 *
 * Regression, 17 Dec 2026: a routine's test said "Nothing went to Morgan Reyes's conversation with
 * this Bot" to Morgan, and the access check said "Access for Marcus Bell" to Marcus. The leaders'
 * activity and sharing lists say "You" ("You edited", "Morgan Reyes (you)"), so ours does too. Each
 * wording below is the one a screen or chat card draws; a new one that names a person joins the list.
 */
import { expect, test } from "bun:test";
import {
  accessCheckWords,
  byLine,
  memberRowWords,
  objectWords,
  possessiveWords,
  rowWords,
  sharingChangedWords,
  subjectWords,
} from "@/lib/bot-admin/viewer-words";
import { actorWords, traceMeta, traceStarter } from "@/lib/bot-audit/words";
import { previewWords } from "@/lib/bot-routines/test-words";
import { postsInWords, setUpByWords } from "@/lib/bot-routines/words";

const MORGAN = { id: "user-morgan", name: "Morgan Reyes" };
const MAYA = "user-maya";

/** Every wording, as it reads to `viewer` when the person named is Morgan. */
function wordings(viewer: string): Record<string, string | null> {
  const access = accessCheckWords(MORGAN, viewer);
  const routine = {
    createdBy: MORGAN,
    postsIn: { conversationId: null, title: null, newEachRun: false },
  };
  const trace = {
    person: MORGAN,
    routine: null,
    botName: "Field Notes",
    startedAt: "2026-12-17T09:00:00Z",
    startedBy: "person",
    shared: false,
  };
  return {
    subject: subjectWords(MORGAN, viewer),
    object: objectWords(MORGAN, viewer),
    possessive: possessiveWords(MORGAN, viewer),
    "access check heading": access.region,
    "access check not shared": access.notShared,
    "access check result": access.result,
    "routine posts in": postsInWords(routine, viewer),
    "routine set up by": `Set up by ${setUpByWords(routine, viewer)}`,
    "audit log actor": actorWords(
      { actor: { type: "person", id: MORGAN.id, name: MORGAN.name } },
      viewer,
    ),
    "trace title": traceStarter(trace, viewer),
    "trace line": traceMeta(trace, new Date("2026-12-17T10:00:00Z"), viewer),
    "file edited by": byLine("edited", MORGAN, "Dec 17", viewer),
    "sharing changed": sharingChangedWords(
      { type: "user", id: MORGAN.id, name: MORGAN.name },
      viewer,
    ),
  };
}

/** Lists keep the name and add "(you)", as Sharing's rows always have. */
function rows(viewer: string): Record<string, string> {
  return {
    "person row": rowWords(MORGAN, viewer),
    "access check row": accessCheckWords(MORGAN, viewer).person,
    "sharing member row": memberRowWords(
      { principal: { type: "user", id: MORGAN.id }, name: MORGAN.name },
      viewer,
    ),
  };
}

test("a wording that names a person says you to that person, and never their name", () => {
  for (const [where, said] of Object.entries(wordings(MORGAN.id))) {
    expect({ where, said: said ?? "" }).toMatchObject({
      said: expect.stringMatching(/\byour?\b/i),
    });
    expect({ where, names: said?.includes("Morgan") }).toEqual({
      where,
      names: false,
    });
  }
  for (const [where, said] of Object.entries(rows(MORGAN.id)))
    expect({ where, said }).toEqual({ where, said: "Morgan Reyes (you)" });
});

test("to anybody else the same wordings name the person", () => {
  for (const [where, said] of Object.entries({
    ...wordings(MAYA),
    ...rows(MAYA),
  })) {
    if (where === "access check not shared") continue; // "them": the heading above names them
    expect({ where, names: said?.includes("Morgan") }).toEqual({
      where,
      names: true,
    });
    expect({ where, you: /\(you\)/.test(said ?? "") }).toEqual({
      where,
      you: false,
    });
  }
});

test("a test's preview line says where it would have posted as the server words it", () => {
  // The server says "your conversation with this Bot" to the tester (routine-builder.ts); the line
  // carries it whole, so the tester never reads their own name.
  expect(
    previewWords({ wouldHavePostedIn: "your conversation with this Bot" }),
  ).toBe(
    "Posted a preview to you only. Nothing went to your conversation with this Bot.",
  );
});

test("a team is never you", () => {
  expect(
    memberRowWords(
      { principal: { type: "team", id: MORGAN.id }, name: "Sales" },
      MORGAN.id,
    ),
  ).toBe("Sales");
});
