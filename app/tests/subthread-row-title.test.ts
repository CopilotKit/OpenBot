import { expect, test } from "bun:test";
import { listRow } from "@/components/redesign-shell/subthread-list/rows";
import type { ChannelSummary } from "@/lib/channels/queries";

/**
 * ONE TITLE RULE FOR EVERY ROW OF THE NEW DESIGN'S LISTS (Home's, a Bot's, For review's), the phone's
 * the same (held by OpenBot Mobile's own test of its rows): its name, else the person's own first words
 * while it is being named, else "New subthread". Never a message somebody else said.
 *
 * FOUND ON STAGING (1.5, build 269): For review titled one row with the Bot's question ("I've asked
 * you which day to che..."), its siblings with their task ("Check tonight's doors time"). Handed-out
 * work has no first words of the person's, and the sweep names a conversation only after its turn
 * ends, so a row the Bot waited in fell through to its last message. The server now names it by its
 * task (`summary`); the row never reads the last message, so no other unnamed row can show one.
 */

const question =
  "I've asked you which day to check the doors time for. Tonight, or Saturday?";

function conversation(more: Partial<ChannelSummary> = {}): ChannelSummary {
  return {
    id: "c1",
    name: "Courier",
    agentIds: ["courier"],
    threadId: "thread-c1",
    active: true,
    lastMessageAt: "2026-12-31T10:00:00.000Z",
    summary: null,
    lastMessage: question,
    lastMessageAgentId: "courier",
    createdAt: "2026-12-31T09:00:00.000Z",
    pinned: false,
    lastReadAt: null,
    canRename: false,
    task: true,
    state: "input",
    driver: "bot",
    ...more,
  };
}

test("a row the Bot waits in is called by its name, never the Bot's question", () => {
  // As the server sends handed-out work: named by its task.
  const named = listRow(
    conversation({ summary: "Check tonight's doors time" }),
  );
  expect(named.attention).toBe("input");
  expect(named.title).toBe("Check tonight's doors time");
  // A server from before, or any row nobody has named: the neutral default, not the message.
  expect(listRow(conversation()).title).toBe("New subthread");
  // The person's own first words stand in while it is being named.
  expect(
    listRow(
      conversation({ task: false, opening: "Find a venue", driver: "person" }),
    ).title,
  ).toBe("Find a venue");
});
