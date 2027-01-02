/**
 * The turns the server refused, put back in the conversation on the phone as the web app puts them back: the same
 * conversation and the same refused turns, read both ways, must draw the messages in the same order with the same
 * refusals under them. The phone reads messages newest first and calls the person's `person`; the web app reads them
 * oldest first as AG-UI messages, the person's `user`.
 *
 * Where the phone differs from the web app today, the case is `test.failing`: the web app is the reference, and the
 * difference is reported to be fixed on the phone.
 */
import { describe, expect, test } from "bun:test";
import type { Message } from "@ag-ui/core";
import { withRefusedTurns as webWithRefusedTurns } from "../../app/src/lib/channels/refused-turns";
import type {
  ConversationMessage,
  RefusedTurn,
} from "../src/api/generated/model";
import { withRefusedTurns as phoneWithRefusedTurns } from "../src/refused-turns";

/** A conversation, oldest first: `p` the person's messages, `b` a Bot's. */
const CONVERSATION = ["p1", "b1", "p2", "b2"];

const phoneMessages = (ids: readonly string[]): ConversationMessage[] =>
  ids
    .map(
      (id): ConversationMessage => ({
        id,
        role: id.startsWith("p") ? "person" : "bot",
        personId: null,
        botId: null,
        text: id,
        status: "completed",
        createdAt: "2026-12-01T09:00:00.000Z",
      }),
    )
    .reverse();
const webMessages = (ids: readonly string[]): Message[] =>
  ids.map((id) =>
    id.startsWith("p")
      ? { id, role: "user", content: id }
      : { id, role: "assistant", content: id },
  );

let made = 0;
const refused = (extra: Partial<RefusedTurn>): RefusedTurn => {
  made += 1;
  return {
    id: `rt${made}`,
    botId: "research",
    threadId: "t-1",
    afterMessageId: null,
    message: { id: `sent${made}`, text: `Asked ${made}` },
    initiator: "person",
    code: "MODEL_REFUSED",
    detail: `Refused ${made}.`,
    model: null,
    createdAt: `2026-12-01T10:00:0${made % 10}.000Z`,
    ...extra,
  };
};

/** What each side draws: the ids in order, oldest first, the words of each put back, and the refusals by id. */
function bothDraw(conversation: readonly string[], turns: RefusedTurn[]) {
  const phone = phoneWithRefusedTurns(phoneMessages(conversation), turns);
  const web = webWithRefusedTurns(webMessages(conversation), turns);
  return {
    phone: {
      order: [...phone.messages].reverse().map((message) => message.id),
      said: [...phone.messages]
        .reverse()
        .filter((message) => !conversation.includes(message.id))
        .map((message) => message.text),
      refusals: [...phone.refusals].sort(),
    },
    web: {
      order: web.messages.map((message) => message.id),
      said: web.messages
        .filter((message) => !conversation.includes(message.id))
        .map((message) => message.content),
      refusals: [...web.refusals].sort(),
    },
  };
}

describe("refused turns put back", () => {
  const SAME: Record<
    string,
    () => { conversation: string[]; turns: RefusedTurn[] }
  > = {
    "no refused turns": () => ({ conversation: CONVERSATION, turns: [] }),
    "after the very message it came after": () => ({
      conversation: CONVERSATION,
      turns: [refused({ afterMessageId: "b1", afterMessageIds: ["b1"] })],
    }),
    "from a server that names only one message": () => ({
      conversation: CONVERSATION,
      turns: [refused({ afterMessageId: "b2" })],
    }),
    "at the end of the turn of an older message it came after": () => ({
      conversation: CONVERSATION,
      turns: [
        refused({ afterMessageId: "lost", afterMessageIds: ["lost", "p1"] }),
      ],
    }),
    "with nothing known of where it goes": () => ({
      conversation: CONVERSATION,
      turns: [refused({})],
    }),
    "two in one place, oldest first": () => ({
      conversation: CONVERSATION,
      turns: [
        refused({
          afterMessageId: "b1",
          afterMessageIds: ["b1"],
          createdAt: "2026-12-01T10:00:02.000Z",
        }),
        refused({
          afterMessageId: "b1",
          afterMessageIds: ["b1"],
          createdAt: "2026-12-01T10:00:01.000Z",
        }),
      ],
    }),
    "nothing said: the reason goes under the message it came after": () => ({
      conversation: CONVERSATION,
      turns: [refused({ message: null, afterMessageId: "p2" })],
    }),
    "a message the conversation holds, not answered yet, isn't drawn twice":
      () => ({
        conversation: ["p1", "b1", "p2"],
        turns: [
          refused({
            message: { id: "p2", text: "p2" },
            afterMessageId: "b1",
            afterMessageIds: ["b1"],
          }),
        ],
      }),
  };
  for (const [name, make] of Object.entries(SAME))
    test(`${name}: the phone draws what the web app draws`, () => {
      const { conversation, turns } = make();
      const { phone, web } = bothDraw(conversation, turns);
      expect(phone).toEqual(web);
    });

  // Known difference: the web is the reference; see the phonecopies report
  test.failing("before the first message since, where it came after nothing held", () => {
    const { phone, web } = bothDraw(CONVERSATION, [
      refused({
        afterMessageId: "lost",
        afterMessageIds: ["lost"],
        beforeMessageIds: ["p2"],
      }),
    ]);
    expect(phone).toEqual(web);
  });

  // Known difference: the web is the reference; see the phonecopies report
  test.failing("a message sent again and answered since loses its refusal", () => {
    const { phone, web } = bothDraw(CONVERSATION, [
      refused({
        message: { id: "p2", text: "p2" },
        afterMessageId: "b1",
        afterMessageIds: ["b1"],
      }),
    ]);
    expect(phone).toEqual(web);
  });

  // Known difference: the web is the reference; see the phonecopies report
  test.failing("what a routine asked is framed as a routine's turn", () => {
    const { phone, web } = bothDraw(CONVERSATION, [
      refused({
        initiator: "routine",
        afterMessageId: "b2",
        afterMessageIds: ["b2"],
      }),
    ]);
    expect(phone).toEqual(web);
  });
});
