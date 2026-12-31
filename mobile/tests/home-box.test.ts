/**
 * What Home's message box offers beside its Bot and Send (src/home/home-box.ts): + only where the server sends a
 * message's files with it, @ only where it serves main chats (a tag starts a subthread from one), @ in the + menu on a
 * box too narrow for it (the design's 346-point rule), and never the picked Bot as a tag.
 */
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  homeBoxOffers,
  homeBoxWidth,
  homeTags,
  tagFitsInBar,
} from "../src/home/home-box";

const source = (...path: string[]) =>
  readFileSync(join(import.meta.dir, "..", ...path), "utf8");

test("the box offers only what Home's send carries on this server", () => {
  expect(homeBoxOffers({ mainConversations: true, attaching: true })).toEqual({
    attach: true,
    tag: true,
  });
  // An older server: no main chats, so no subthread for a tag to start; files where it sends them with the message.
  expect(homeBoxOffers({ mainConversations: false, attaching: true })).toEqual({
    attach: true,
    tag: false,
  });
  expect(homeBoxOffers({ mainConversations: false, attaching: false })).toEqual(
    { attach: false, tag: false },
  );

  // Home asks the same question the chat does about attaching.
  expect(source("app", "home.tsx")).toContain(
    "attaching: attachingOffered(deployment.data)",
  );
});

test("@ keeps its place in the bar on today's phones, and moves into the + menu on the narrowest", () => {
  // iPhone 17 Pro (402), 16e (390), Pro Max (440): the box is wider than 346.
  for (const width of [390, 393, 402, 430, 440]) {
    expect(tagFitsInBar(width)).toBe(true);
  }
  // iPhone SE and 13 mini (375): a 343-point box.
  expect(homeBoxWidth(375)).toBe(343);
  expect(tagFitsInBar(375)).toBe(false);
  expect(tagFitsInBar(320)).toBe(false);
  // An iPad: 580 at most.
  expect(homeBoxWidth(1024)).toBe(580);
});

test("the picked Bot is never one of its own tags", () => {
  expect(homeTags(["sales", "growth", "finance"], "growth")).toEqual([
    "sales",
    "finance",
  ]);
  expect(homeTags(["sales"], null)).toEqual(["sales"]);
});

test("the chat's tagged send takes the files held in the main chat to the subthread it starts", () => {
  expect(source("app", "conversation.tsx")).toMatch(
    /sendTagged\(\{[\s\S]*?files: chatFiles\.held\(\),[\s\S]*?\}\);\s*chatFiles\.sent\(\);/,
  );
});
