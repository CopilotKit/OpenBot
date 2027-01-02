import { describe, expect, test } from "bun:test";
import {
  canGoBack,
  cleared,
  goBack,
  pushLocation,
  replaceLocation,
  stacksFor,
  type TabStacks,
  tapTab,
  topOf,
} from "../src/lib/native-shell/tab-stacks";

/*
 * Where each of the phone app's tabs is (lib/native-shell/tab-stacks.ts): one stack per tab, as a
 * native tab bar app keeps them.
 */

/** Runs steps from a cold start at `start`, each a push, a tap, a replace or Back. */
function walk(
  start: string,
  steps: (["push" | "tap" | "replace", string] | ["back"])[],
): { state: TabStacks; scrolled: boolean } {
  let state = stacksFor(start);
  let scrolled = false;
  for (const [kind, location] of steps) {
    const next =
      kind === "back"
        ? goBack(state)
        : kind === "tap"
          ? tapTab(state, location)
          : kind === "push"
            ? pushLocation(state, location)
            : replaceLocation(state, location);
    expect(next.show).toBe(topOf(next.state));
    scrolled = next.scrollToTop === true;
    state = next.state;
  }
  return { state, scrolled };
}

describe("the phone app's tab stacks", () => {
  test("going deeper pushes onto the current tab's stack, and the page belongs to that tab", () => {
    const { state } = walk("/bots", [["push", "/channel/c-hiring"]]);
    expect(state.current).toBe("bots");
    expect(state.stacks.bots).toEqual(["/bots", "/channel/c-hiring"]);
    // The Chats tab is where it was: at its root.
    expect(state.stacks.conversations).toEqual(["/conversations"]);
    expect(canGoBack(state)).toBe(true);
  });

  test("a conversation sent from Home is in Home's stack", () => {
    const { state } = walk("/", [
      ["push", "/start/s-1"],
      ["replace", "/channel/c-new"],
    ]);
    expect(state.current).toBe("home");
    expect(state.stacks.home).toEqual(["/", "/channel/c-new"]);
  });

  test("switching away and back shows the tab exactly where it was left", () => {
    const { state } = walk("/conversations", [
      ["push", "/channel/c-forecast"],
      ["tap", "/bots"],
      ["push", "/bots/research-bot"],
      ["tap", "/conversations"],
    ]);
    expect(state.current).toBe("conversations");
    expect(topOf(state)).toBe("/channel/c-forecast");
    // And Bots kept its own place.
    expect(state.stacks.bots).toEqual(["/bots", "/bots/research-bot"]);
  });

  test("tapping the current tab pops it to its root; at its root, scrolls to the top", () => {
    const popped = walk("/conversations", [
      ["push", "/channel/c-forecast"],
      ["push", "/settings"],
      ["tap", "/conversations"],
    ]);
    expect(popped.state.stacks.conversations).toEqual(["/conversations"]);
    expect(topOf(popped.state)).toBe("/conversations");
    expect(popped.scrolled).toBe(false);
    const atRoot = walk("/conversations", [["tap", "/conversations"]]);
    expect(atRoot.scrolled).toBe(true);
    expect(topOf(atRoot.state)).toBe("/conversations");
  });

  test("Back pops only the current tab, never into another tab's pages", () => {
    const { state } = walk("/conversations", [
      ["push", "/channel/c-forecast"],
      ["tap", "/bots"],
      ["push", "/bots/research-bot"],
      ["back"],
    ]);
    expect(state.current).toBe("bots");
    expect(topOf(state)).toBe("/bots");
    const again = goBack(state);
    // At Bots' root: nothing, and still Bots, not the conversation left open in Chats.
    expect(again.state).toEqual(state);
    expect(again.show).toBe("/bots");
    expect(canGoBack(again.state)).toBe(false);
  });

  test("at a root Back does nothing and canGoBack is false", () => {
    for (const root of ["/conversations", "/", "/bots"]) {
      const state = stacksFor(root);
      expect(canGoBack(state)).toBe(false);
      expect(goBack(state).state).toEqual(state);
    }
  });

  test("a deep link builds its stack from the address, so Back has somewhere to go", () => {
    expect(stacksFor("/channel/c-forecast").stacks.conversations).toEqual([
      "/conversations",
      "/channel/c-forecast",
    ]);
    expect(stacksFor("/channel/c-forecast").current).toBe("conversations");
    expect(stacksFor("/bots/research-bot").stacks.bots).toEqual([
      "/bots",
      "/bots/research-bot",
    ]);
    // A page no tab owns belongs to Home when nothing says otherwise.
    const settings = stacksFor("/settings/notifications");
    expect(settings.current).toBe("home");
    expect(settings.stacks.home).toEqual(["/", "/settings/notifications"]);
    expect(canGoBack(settings)).toBe(true);
    // A root's search is kept: New Bot's sheet.
    expect(stacksFor("/bots?new=true").stacks.bots).toEqual(["/bots?new=true"]);
  });

  test("a page opened from the Account menu goes onto the tab it was opened from", () => {
    const { state } = walk("/bots", [
      ["push", "/settings"],
      ["push", "/settings/notifications"],
    ]);
    expect(state.current).toBe("bots");
    expect(state.stacks.bots).toEqual([
      "/bots",
      "/settings",
      "/settings/notifications",
    ]);
    const back = goBack(goBack(state).state);
    expect(topOf(back.state)).toBe("/bots");
  });

  test("a search change replaces the top, and the same location again pushes nothing", () => {
    const { state } = walk("/bots", [
      ["replace", "/bots?new=true"],
      ["replace", "/bots"],
      ["push", "/bots/research-bot"],
      ["push", "/bots/research-bot"],
    ]);
    expect(state.stacks.bots).toEqual(["/bots", "/bots/research-bot"]);
  });

  test("going to the page just under this one is Back to it, by a push or in this page's place", () => {
    const form = "/report-a-bug?from=%2Fchannel%2Fc-forecast&at=c-forecast-2";
    const reply = "/channel/c-forecast#message-c-forecast-2";
    const opened = walk("/conversations", [
      ["push", "/channel/c-forecast"],
      ["push", form],
    ]).state;
    // Cancel, a link to the conversation at the reply: the form is popped, not kept under it.
    const cancelled = pushLocation(opened, reply);
    expect(cancelled.back).toBe(true);
    expect(cancelled.show).toBe(reply);
    expect(cancelled.state.stacks.conversations).toEqual([
      "/conversations",
      reply,
    ]);
    // Send, which puts the conversation in the form's place: the conversation once, not twice.
    const sent = replaceLocation(opened, reply);
    expect(sent.back).toBe(true);
    expect(sent.state.stacks.conversations).toEqual(["/conversations", reply]);
    // One Back from there leaves the conversation.
    expect(goBack(sent.state).show).toBe("/conversations");
  });

  test("Back to the page beneath never leaves the same location twice in a row", () => {
    // The Details sheet open, a Bot's page from it, and the conversation's own row on that page.
    const { state } = walk("/conversations", [
      ["push", "/channel/c-forecast"],
      ["push", "/channel/c-forecast?settings=true"],
      ["push", "/bots/general-assistant"],
      ["push", "/channel/c-forecast"],
    ]);
    expect(state.stacks.conversations).toEqual([
      "/conversations",
      "/channel/c-forecast",
    ]);
  });

  test("a sheet closed by its X is Back to the page under it, so one Back then leaves the page", () => {
    const sheet = walk("/conversations", [
      ["push", "/channel/c-forecast"],
      ["push", "/channel/c-forecast?files=true"],
    ]).state;
    // The X is a navigation to the conversation as it was: popped, not put above the sheet.
    const closed = pushLocation(sheet, "/channel/c-forecast");
    expect(closed.back).toBe(true);
    expect(closed.show).toBe("/channel/c-forecast");
    expect(closed.state.stacks.conversations).toEqual([
      "/conversations",
      "/channel/c-forecast",
    ]);
    expect(goBack(closed.state).show).toBe("/conversations");
    // The same when the page puts the conversation in the sheet's place.
    expect(
      replaceLocation(sheet, "/channel/c-forecast").state.stacks.conversations,
    ).toEqual(["/conversations", "/channel/c-forecast"]);
    // A sheet over a conversation opened at a reply: closed, the conversation once, as the X left it.
    const atReply = walk("/conversations", [
      ["push", "/channel/c-forecast#message-c-forecast-2"],
      ["push", "/channel/c-forecast?settings=true"],
    ]).state;
    expect(
      pushLocation(atReply, "/channel/c-forecast").state.stacks.conversations,
    ).toEqual(["/conversations", "/channel/c-forecast"]);
  });

  test("any other page is not Back: a search change, a third page, the page two under", () => {
    const sheet = walk("/conversations", [
      ["push", "/channel/c-forecast"],
      ["push", "/channel/c-forecast?settings=true"],
    ]).state;
    // One sheet to another, and a place in the page under a sheet: the top's own page, a step.
    const other = pushLocation(sheet, "/channel/c-forecast?files=true");
    expect(other.back).toBeUndefined();
    expect(other.state.stacks.conversations).toHaveLength(4);
    const place = walk("/conversations", [
      ["push", "/channel/c-forecast"],
      ["push", "/channel/c-forecast#message-c-forecast-2"],
    ]).state;
    const moved = pushLocation(
      place,
      "/channel/c-forecast#message-c-forecast-5",
    );
    expect(moved.back).toBeUndefined();
    expect(moved.state.stacks.conversations).toHaveLength(4);
    const deep = walk("/bots", [
      ["push", "/bots/research-bot"],
      ["push", "/bots/research-bot/routines"],
      ["push", "/bots/research-bot/routines/new"],
    ]).state;
    const elsewhere = pushLocation(deep, "/bots/research-bot/memory");
    expect(elsewhere.back).toBeUndefined();
    expect(elsewhere.state.stacks.bots).toHaveLength(5);
    const twoUnder = pushLocation(deep, "/bots/research-bot");
    expect(twoUnder.back).toBeUndefined();
    expect(twoUnder.state.stacks.bots).toHaveLength(5);
    const replaced = replaceLocation(deep, "/bots/research-bot/routines/r-1");
    expect(replaced.back).toBeUndefined();
    expect(replaced.state.stacks.bots).toEqual([
      "/bots",
      "/bots/research-bot",
      "/bots/research-bot/routines",
      "/bots/research-bot/routines/r-1",
    ]);
  });

  test("signing out clears every stack", () => {
    const { state } = walk("/conversations", [
      ["push", "/channel/c-forecast"],
      ["tap", "/bots"],
      ["push", "/bots/research-bot"],
    ]);
    expect(state.stacks.bots.length).toBe(2);
    const empty = cleared();
    expect(empty.current).toBe("home");
    expect(empty.stacks).toEqual({
      conversations: ["/conversations"],
      home: ["/"],
      bots: ["/bots"],
    });
    expect(canGoBack(empty)).toBe(false);
  });
});
