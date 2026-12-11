import { afterEach, describe, expect, test } from "bun:test";
import type { Message } from "@ag-ui/core";
import {
  forgetTranscripts,
  KEPT_TRANSCRIPT_MAX_CHARACTERS,
  KEPT_TRANSCRIPTS,
  KEPT_TRANSCRIPTS_MAX_CHARACTERS,
  keepTranscript,
  keptTranscript,
  transcriptEra,
} from "@/lib/copilot/kept-transcripts";
import { setCurrentOrganization } from "@/lib/organizations/current";

/**
 * The conversations kept in memory so going back to one shows it at once, while its history is read
 * again behind it. Without this, every click between conversations drew an empty transcript, then
 * the whole history sliding in again.
 */

function turn(id: string, content = `message ${id}`): Message {
  return { id, role: "user", content };
}

afterEach(() => {
  forgetTranscripts();
  setCurrentOrganization(undefined);
});

describe("keptTranscript", () => {
  test("gives back what was kept for the thread", () => {
    keepTranscript("thread-a", [turn("1"), turn("2")]);

    expect(
      keptTranscript("thread-a")?.messages.map((message) => message.id),
    ).toEqual(["1", "2"]);
  });

  test("gives back how many of its messages could not be read", () => {
    keepTranscript("thread-a", [turn("1")], { unreadable: 2 });
    keepTranscript("thread-b", [turn("1")]);

    expect(keptTranscript("thread-a")?.unreadable).toBe(2);
    expect(keptTranscript("thread-b")?.unreadable).toBe(0);
  });

  test("has nothing for a thread never kept", () => {
    expect(keptTranscript("thread-unknown")).toBeNull();
  });

  test("keeps its own copy, so a later change to the agent's list does not reach it", () => {
    const live = [turn("1")];
    keepTranscript("thread-a", live);
    live.push(turn("2"));

    expect(keptTranscript("thread-a")?.messages.length).toBe(1);
  });

  test("an empty transcript is not kept, and forgets the one kept before", () => {
    keepTranscript("thread-a", [turn("1")]);
    keepTranscript("thread-a", []);

    expect(keptTranscript("thread-a")).toBeNull();
  });

  test(`keeps the ${KEPT_TRANSCRIPTS} conversations opened most recently`, () => {
    for (let index = 0; index <= KEPT_TRANSCRIPTS; index += 1)
      keepTranscript(`thread-${index}`, [turn(`${index}`)]);

    // The first one kept is the one let go.
    expect(keptTranscript("thread-0")).toBeNull();
    expect(keptTranscript(`thread-${KEPT_TRANSCRIPTS}`)).not.toBeNull();
  });

  test("a conversation shown again counts as recent", () => {
    for (let index = 0; index < KEPT_TRANSCRIPTS; index += 1)
      keepTranscript(`thread-${index}`, [turn(`${index}`)]);
    // Opened again, so the oldest is now thread-1.
    keptTranscript("thread-0");
    keepTranscript("thread-new", [turn("new")]);

    expect(keptTranscript("thread-0")).not.toBeNull();
    expect(keptTranscript("thread-1")).toBeNull();
  });

  test("a conversation too large to keep is not kept, and forgets the one kept before", () => {
    keepTranscript("thread-a", [turn("1")]);
    keepTranscript("thread-a", [
      turn("1", "x".repeat(KEPT_TRANSCRIPT_MAX_CHARACTERS)),
    ]);

    expect(keptTranscript("thread-a")).toBeNull();
  });

  test("all the conversations kept together stay under one budget, the one opened longest ago let go first", () => {
    // Each just under the size one conversation may be, so only the budget across all of them binds.
    const large = "x".repeat(KEPT_TRANSCRIPT_MAX_CHARACTERS - 100);
    const fit = Math.floor(
      KEPT_TRANSCRIPTS_MAX_CHARACTERS / KEPT_TRANSCRIPT_MAX_CHARACTERS,
    );
    for (let index = 0; index <= fit; index += 1)
      keepTranscript(`thread-${index}`, [turn(`${index}`, large)]);

    expect(keptTranscript("thread-0")).toBeNull();
    for (let index = 1; index <= fit; index += 1)
      expect(keptTranscript(`thread-${index}`)).not.toBeNull();
  });

  test("forgetTranscripts lets every conversation go", () => {
    keepTranscript("thread-a", [turn("1")]);
    forgetTranscripts();

    expect(keptTranscript("thread-a")).toBeNull();
  });

  test("a conversation opened before a sign-out is not kept as it closes after it", () => {
    const openedIn = transcriptEra();
    forgetTranscripts();
    keepTranscript("thread-a", [turn("1")], { openedIn });

    expect(keptTranscript("thread-a")).toBeNull();
  });

  test("a conversation opened after a sign-out is kept", () => {
    forgetTranscripts();
    const openedIn = transcriptEra();
    keepTranscript("thread-a", [turn("1")], { openedIn });

    expect(keptTranscript("thread-a")).not.toBeNull();
  });

  test("a conversation opened before another organization is not kept as it closes after the change", () => {
    setCurrentOrganization("org-1");
    const openedIn = transcriptEra();
    setCurrentOrganization("org-2");
    keepTranscript("thread-a", [turn("1")], { openedIn });

    expect(keptTranscript("thread-a")).toBeNull();
  });

  test("working in another organization lets every conversation go", () => {
    setCurrentOrganization("org-1");
    keepTranscript("thread-a", [turn("1")]);
    setCurrentOrganization("org-2");

    expect(keptTranscript("thread-a")).toBeNull();
  });
});
