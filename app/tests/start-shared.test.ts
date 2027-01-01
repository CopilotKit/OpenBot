import { expect, test } from "bun:test";
import { startSharedWith } from "@/lib/channels/start";

test("a shared conversation is made with its people, and its first message names only the Bots named", async () => {
  const calls: unknown[] = [];
  await startSharedWith({
    agentIds: ["ada"],
    people: ["ben@example.test"],
    text: "@Ada hello",
    named: ["ada"],
    create: async (input) => {
      calls.push(["create", input]);
      return { id: "c1" };
    },
    send: async (channelId, input) => {
      calls.push(["send", channelId, input]);
    },
    arrived: async () => false,
    discard: async (channelId) => {
      calls.push(["discard", channelId]);
    },
    open: async (channelId) => {
      calls.push(["open", channelId]);
    },
  });
  expect(calls).toEqual([
    ["create", { agentIds: ["ada"], people: ["ben@example.test"] }],
    ["send", "c1", { text: "@Ada hello", agentIds: ["ada"] }],
    ["open", "c1"],
  ]);
});

test("a failed first message that is not in the conversation discards it, and nothing is opened", async () => {
  const calls: string[] = [];
  await expect(
    startSharedWith({
      agentIds: ["ada"],
      people: [],
      text: "hello",
      named: [],
      create: async () => ({ id: "c1" }),
      send: async () => {
        throw new Error("down");
      },
      // The read after it: the message, by its id, is not there.
      arrived: async () => false,
      discard: async (id) => {
        calls.push(`discard ${id}`);
      },
      open: async (id) => {
        calls.push(`open ${id}`);
      },
    }),
  ).rejects.toThrow("down");
  expect(calls).toEqual(["discard c1"]);
});
