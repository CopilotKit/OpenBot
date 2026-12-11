import { expect, test } from "bun:test";
import { orderedChats } from "../src/chat-list-order";

test("mixed pages and refreshed chats show by pin and most recent activity", () => {
  const rows = [
    {
      id: "older-message",
      pinned: false,
      createdAt: "2026-12-01T10:00:00Z",
      lastMessageAt: "2026-12-04T10:00:00Z",
    },
    {
      id: "new-message",
      pinned: false,
      createdAt: "2026-11-01T09:00:00Z",
      lastMessageAt: "2026-12-08T15:00:00-08:00",
    },
    {
      id: "pinned",
      pinned: true,
      createdAt: "2026-11-29T12:00:00Z",
      lastMessageAt: null,
    },
    {
      id: "brand-new",
      pinned: false,
      createdAt: "2026-12-08T22:00:00Z",
      lastMessageAt: null,
    },
  ];
  expect(orderedChats(rows).map(({ id }) => id)).toEqual([
    "pinned",
    "new-message",
    "brand-new",
    "older-message",
  ]);
  expect(
    orderedChats(rows.map((row) => ({ ...row, pinned: false }))).map(
      ({ id }) => id,
    ),
  ).toEqual(["new-message", "brand-new", "older-message", "pinned"]);
});
