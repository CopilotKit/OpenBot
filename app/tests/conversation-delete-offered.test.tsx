import { expect, setDefaultTimeout, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { rowOptions } from "@/components/redesign-shell/subthread-list/row";
import { listRow } from "@/components/redesign-shell/subthread-list/rows";
import type { ChannelSummary } from "@/lib/channels/queries";

// It reads a directory tree: 5x its slowest test, at least 15 s, not bun's default 5 s (scripts/test-timeouts.ts).
setDefaultTimeout(15_000);

/**
 * A MAIN CHAT IS NEVER OFFERED DELETE, IN ANY MENU.
 *
 * The design leaves a person's main chat with a Bot out of Delete, and the server refuses deleting
 * it by every path (deleteConversation, 409). Found on 31 Dec 2026: the server took the delete, so
 * a Bot's own tool could remove it, and every conversation menu offered Delete on it. Each menu had
 * its own Delete, so a rule added to one would have left the others offering it.
 *
 * So every menu asks one rule, `mayDeleteConversation`, and this test holds a menu added later to
 * it: a file that draws the Delete question without asking the rule fails here.
 */

function conversation(more: Partial<ChannelSummary> = {}): ChannelSummary {
  return {
    id: "c1",
    name: "Expenses",
    agentIds: ["expenses"],
    threadId: "thread-c1",
    active: true,
    lastMessageAt: null,
    summary: "Quarterly forecast",
    lastMessage: null,
    lastMessageAgentId: null,
    createdAt: "2026-10-01T00:00:00.000Z",
    pinned: false,
    lastReadAt: null,
    canRename: true,
    ...more,
  };
}

const nothing = () => {};
const keysOf = (channel: ChannelSummary) =>
  rowOptions({
    row: listRow(channel),
    group: "rest",
    index: 0,
    pins: 0,
    canMove: false,
    archive: true,
    actions: {
      address: (row) => ({
        to: "/channel/$channelId",
        params: { channelId: row.id },
      }),
      open: nothing,
      followed: nothing,
      togglePin: nothing,
      rename: nothing,
      options: nothing,
      archive: nothing,
      leave: nothing,
      remove: nothing,
      shift: nothing,
    },
  }).map((option) => option.key);

test("the subthread list's menu and a phone's held row offer Delete on any conversation but a main chat", () => {
  expect(keysOf(conversation())).toContain("remove");
  expect(keysOf(conversation({ main: true }))).not.toContain("remove");
});

test("every menu that asks the Delete question asks whether it may first", () => {
  const src = join(import.meta.dir, "..", "src");
  const unguarded: string[] = [];
  for (const file of new Bun.Glob("**/*.tsx").scanSync(src)) {
    if (file.endsWith("delete-conversation-dialog.tsx")) continue;
    const text = readFileSync(join(src, file), "utf8");
    if (
      text.includes("<DeleteConversationDialog") &&
      !text.includes("mayDeleteConversation(")
    )
      unguarded.push(relative(src, join(src, file)));
  }
  expect(unguarded).toEqual([]);
});
