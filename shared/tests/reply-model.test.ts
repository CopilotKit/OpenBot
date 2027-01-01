import { describe, expect, test } from "bun:test";
import { answerMessageId } from "../handoff-markers";
import {
  type ReplyRunModel,
  replyAnchors,
  replyModelLine,
  replyRunModel,
  type ThreadMessage,
} from "../reply-model";

/*
 * WHICH RUN WROTE A REPLY: the one rule the web app and OpenBot Mobile read a reply's model by
 * (listConversationReplyModels). Pinned on the shapes a thread really has: a turn with steps after
 * the words, a Bot woken again in the same turn by another Bot's answer, that answer carried home,
 * and a reply the thread keeps under another id than the app drew.
 */

const carried = answerMessageId("scout", "run-spoken");
const said = (id: string, person = false): ThreadMessage => ({
  id,
  person,
  carried: id === carried,
});
const thread: ThreadMessage[] = [
  said("u1", true),
  said("call-1"),
  said("result-1"),
  said("r1"),
  said("result-after"),
  said("u2", true),
  said("r2"),
  said(carried),
  said("r2b"),
];
const replies = new Set(["r1", "r2", carried, "r2b"]);
const run = (
  runId: string,
  askedMessageId: string | null,
  lastMessageId: string | null,
  name: string,
): ReplyRunModel => ({
  runId,
  askedMessageId,
  lastMessageId,
  model: `provider/${runId}`,
  name,
});
// Newest first, as the server lists them.
const runs = [
  run("woken", "u2", "r2b", "GPT-5.5"),
  run("spoken", null, carried, "Claude Haiku 4.5"),
  run("second", "u2", "r2", "Claude Sonnet 4.5"),
  run("first", "u1", "result-after", "Claude Opus 4.5"),
];

describe("which run wrote a reply", () => {
  test("a reply is its turn's messages up to the next reply, steps after its words included", () => {
    expect(replyAnchors(thread, replies, "r1")).toEqual({
      messageIds: ["call-1", "result-1", "r1", "result-after"],
      askedMessageId: "u1",
    });
    expect(
      replyRunModel(replyAnchors(thread, replies, "r1"), runs)?.runId,
    ).toBe("first");
  });

  test("a Bot woken again in the same turn, and the answer carried home between, each name their own run", () => {
    const of = (reply: string) =>
      replyRunModel(replyAnchors(thread, replies, reply), runs)?.runId;
    expect(of("r2")).toBe("second");
    expect(of(carried)).toBe("spoken");
    expect(of("r2b")).toBe("woken");
    // The later reply in the turn is found by its own words only, never by the message it follows.
    expect(replyAnchors(thread, replies, "r2b").askedMessageId).toBeNull();
    expect(replyAnchors(thread, replies, carried)).toEqual({
      messageIds: [carried],
      askedMessageId: null,
    });
  });

  test("a reply the thread keeps under another id is found by the person's message it answered", () => {
    const stored = [run("first", "u1", "r1-as-stored", "Claude Opus 4.5")];
    expect(
      replyRunModel(replyAnchors(thread, replies, "r1"), stored)?.name,
    ).toBe("Claude Opus 4.5");
  });

  test("no run known to have written it names none", () => {
    expect(
      replyRunModel(replyAnchors(thread, replies, "r1"), []),
    ).toBeUndefined();
    expect(
      replyRunModel(replyAnchors(thread, replies, "gone"), runs),
    ).toBeUndefined();
  });

  test("the words the menu says", () => {
    expect(replyModelLine("Claude Sonnet 4.5")).toBe(
      "Model: Claude Sonnet 4.5",
    );
  });
});
