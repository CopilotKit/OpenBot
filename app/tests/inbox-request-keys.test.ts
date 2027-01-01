import { expect, test } from "bun:test";
import type { TaskListEntry } from "@/lib/api/generated/model";
import { entryKey, requestKey } from "@/lib/inbox/queries";

/**
 * A CONNECTED BOT'S OWN INTERRUPT IS ONE THING IN INBOX: its request and its For review entry.
 *
 * The server lists a Bot's own AG-UI interrupt as a request (source `interrupt`) and, in the Tasks
 * list behind For review, as a card by the same wait. Keyed apart, Inbox found no request behind the
 * entry, so Later and Bring back had nothing to act on. Every request that waits in a conversation
 * keys to the entry the Tasks list gives it.
 */
test("a Bot's own interrupt and its For review entry are one key, as a card's are", () => {
  const wait = "thread-1:run-1:int-weekly";
  const entry = { kind: "card", sourceId: wait } as TaskListEntry;
  expect(requestKey({ source: { kind: "interrupt", id: wait } })).toBe(
    entryKey(entry),
  );
  expect(requestKey({ source: { kind: "card", id: "thread-1:call-1" } })).toBe(
    entryKey({ kind: "card", sourceId: "thread-1:call-1" } as TaskListEntry),
  );
});
