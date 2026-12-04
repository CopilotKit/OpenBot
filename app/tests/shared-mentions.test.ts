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

test("a plain message is never taken as the answer to a Bot's question in a shared conversation", () => {
  expect(answersQuestion(true, { asker: "ada" }, draft({ text: "yes" }))).toBe(
    false,
  );
  expect(answersQuestion(false, { asker: "ada" }, draft({ text: "yes" }))).toBe(
    true,
  );
  expect(answersQuestion(false, undefined, draft({ text: "yes" }))).toBe(false);
});
