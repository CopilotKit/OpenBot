import { expect, test } from "bun:test";
import { answersQuestion, sendInputOf } from "@/components/channels/group-chat";

const draft = (
  over: Partial<{ text: string; agentId: string | null; agentIds: string[] }>,
) => ({
  text: "go",
  agentId: null,
  agentIds: [],
  ...over,
});

test("two Bots named in one message are both sent, in the order written", () => {
  expect(
    sendInputOf(
      true,
      "m1",
      draft({
        text: "@Grace @Ada compare notes",
        agentId: "ada",
        agentIds: ["grace", "ada"],
      }),
    ),
  ).toEqual({
    id: "m1",
    text: "@Grace @Ada compare notes",
    agentId: null,
    agentIds: ["grace", "ada"],
  });
});

test("a message with no chip names nobody, even when it contains a Bot's name", () => {
  expect(
    sendInputOf(true, "m2", draft({ text: "@Ada what do you think" })),
  ).toEqual({
    id: "m2",
    text: "@Ada what do you think",
    agentId: null,
  });
});

test("a group conversation that is not shared still keeps one named Bot", () => {
  expect(
    sendInputOf(
      false,
      "m3",
      draft({ agentId: "ada", agentIds: ["grace", "ada"] }),
    ),
  ).toEqual({
    id: "m3",
    text: "go",
    agentId: "ada",
  });
});

/*
 * In a shared conversation only the person who asked a Bot gets its question, in the drawer above
 * their box, as in a conversation with one Bot: what they send next answers it, unless it names a
 * Bot or a person with @, which makes it a message to them.
 */
test("in a shared conversation the asker's next plain message answers; naming anyone with @ does not", () => {
  expect(answersQuestion(true, { asker: "ada" }, draft({ text: "yes" }))).toBe(
    true,
  );
  expect(
    answersQuestion(
      true,
      { asker: "ada" },
      draft({ agentId: "ada", agentIds: ["ada"] }),
    ),
  ).toBe(false);
  expect(
    answersQuestion(
      true,
      { asker: "ada" },
      {
        ...draft({}),
        personIds: ["marcus"],
      },
    ),
  ).toBe(false);
  expect(answersQuestion(false, { asker: "ada" }, draft({ text: "yes" }))).toBe(
    true,
  );
  expect(answersQuestion(false, undefined, draft({ text: "yes" }))).toBe(false);
});

test("people named with @ in a shared conversation are sent as mentions, never as Bots", () => {
  expect(
    sendInputOf(true, "m4", {
      ...draft({ text: "@Marcus can you check", agentIds: [] }),
      personIds: ["marcus"],
    }),
  ).toEqual({
    id: "m4",
    text: "@Marcus can you check",
    agentId: null,
    personIds: ["marcus"],
  });
});
