/**
 * OpenBot's note on a run it stopped, on the phone: drawn as OpenBot's notice by its id, with Continue only where it is
 * the conversation's last word and the Bot is free, and Continue sends the web app's own reply.
 *
 * FOUND IN DOGFOODING (2026-12-14): a long audit stopped at the cost limit, and the only way on was to type a reply, as
 * the note said. The web app and OpenBot Desktop now offer Continue on the note, as the leaders offer it at a limit
 * (Claude's "Claude reached its tool-use limit for this turn." with Continue, Cursor's 25-call stop with its resume,
 * ChatGPT's Continue generating); the phone showed the note as more of the Bot's words, with no way on but typing.
 *
 * The note comes two ways, each through the phone's own reading of it: read back from the server's messages (the shape
 * listConversationMessages answers, through shownMessages), and live from the run's AG-UI events (live-run's reduce
 * and asMessages), as the conversation's list holds them, newest first.
 */
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import * as web from "../../app/src/lib/channels/run-guard-notice";
import type { ConversationMessage } from "../src/api/generated/model";
import { asMessages, type LiveRuns, reduce } from "../src/live-run";
import type { LiveEvent } from "../src/live-thread";
import {
  CONTINUE_STOPPED,
  continueOn,
  type DrawnRow,
  isRunGuardNotice,
  RUN_GUARD_ID_PREFIX,
} from "../src/run-guard-notice";
import { shownMessages } from "../src/shown-messages";

const NOTE =
  "The Bot reached its limit for one run. What it got done is above. To finish the rest, reply here and it carries on where it stopped.";
const ANSWER =
  "I audited 40 of the 90 pull requests: 12 change behaviour with no test. The other 50 are not done yet.";

const said = (
  id: string,
  role: ConversationMessage["role"],
  text: string,
): ConversationMessage => ({
  id,
  role,
  personId: role === "person" ? "p1" : null,
  botId: role === "person" ? null : "b1",
  text,
  status: "completed",
  createdAt: "2026-12-14T23:15:00.000Z",
});

/** The conversation's rows, newest first, with the day over the newest message after it, as the list holds them. */
const rows = (messages: readonly ConversationMessage[]): DrawnRow[] =>
  messages.flatMap((message, at) => [
    { kind: "message" as const, message },
    ...(at === 0 ? [{ kind: "day" as const }] : []),
  ]);

const free = { busy: false, canSend: true };
const noteId = `${RUN_GUARD_ID_PREFIX}budget:run-1`;

test("the note read back is OpenBot's, and as the last word it offers Continue, once the Bot is free", () => {
  const read = shownMessages([
    said(noteId, "bot", NOTE),
    said("answer", "bot", ANSWER),
    said("ask", "person", "Audit last month's pull requests."),
  ]);
  // Kept as a message, by its id: the phone draws it as OpenBot's notice, not the Bot's words.
  expect(read.map((message) => message.id)).toEqual([noteId, "answer", "ask"]);
  expect(isRunGuardNotice(noteId)).toBe(true);
  expect(isRunGuardNotice("answer")).toBe(false);

  expect(continueOn(rows(read), free)).toBe(noteId);
  // The Bot at work (a reply under way, a message on its way, Continue pressed), or no message can be sent here
  // (the Bot was deleted, the chat ended): nothing to offer.
  expect(continueOn(rows(read), { busy: true, canSend: true })).toBeNull();
  expect(continueOn(rows(read), { busy: false, canSend: false })).toBeNull();
});

test("an older stop, already carried on or answered, offers no Continue", () => {
  const read = shownMessages([
    said("done", "bot", "All 90 are audited."),
    said("reply", "person", CONTINUE_STOPPED),
    said(noteId, "bot", NOTE),
    said("answer", "bot", ANSWER),
  ]);
  expect(continueOn(rows(read), free)).toBeNull();
  // The person's message on its way is newer than the note too.
  const mine = said("mine", "person", CONTINUE_STOPPED);
  expect(continueOn(rows([mine, ...read.slice(2)]), free)).toBeNull();
  // So is a decision waiting on the person, drawn in front of everything read.
  expect(
    continueOn([{ kind: "approval" }, ...rows(read.slice(2))], free),
  ).toBeNull();
});

test("an older server's note, marked with no reason, draws and offers the same; the words alone never do", () => {
  const older = `${RUN_GUARD_ID_PREFIX}6f0c2a5e-1b9d-4c43-9a51-2d7f0e8b4c11`;
  expect(continueOn(rows([said(older, "bot", NOTE)]), free)).toBe(older);
  // A Bot that writes the note's words is still the Bot: the id says who wrote it.
  expect(continueOn(rows([said("bot-said", "bot", NOTE)]), free)).toBeNull();
});

test("the note as the run writes it live keeps its id, and offers Continue once the run is over", () => {
  const events: LiveEvent[] = [
    { type: "RUN_STARTED", runId: "run-1" },
    {
      type: "TEXT_MESSAGE_START",
      runId: "run-1",
      messageId: "answer",
      role: "assistant",
    },
    { type: "TEXT_MESSAGE_CONTENT", messageId: "answer", delta: ANSWER },
    { type: "TEXT_MESSAGE_END", messageId: "answer" },
    {
      type: "TEXT_MESSAGE_START",
      runId: "run-1",
      messageId: noteId,
      role: "assistant",
    },
    { type: "TEXT_MESSAGE_CONTENT", messageId: noteId, delta: NOTE },
    { type: "TEXT_MESSAGE_END", messageId: noteId },
  ];
  const writing = events.reduce(reduce, [] as LiveRuns);
  const live = asMessages(writing, []);
  expect(live.map((message) => [message.id, message.text])).toEqual([
    [noteId, NOTE],
    ["answer", ANSWER],
  ]);
  // Still running: the Bot is busy, so the screen offers nothing yet.
  expect(writing.some((run) => !run.ended)).toBe(true);
  const ended = reduce(writing, { type: "RUN_FINISHED", runId: "run-1" });
  expect(ended.some((run) => !run.ended)).toBe(false);
  expect(continueOn(rows(asMessages(ended, [])), free)).toBe(noteId);
});

test("the phone marks the note and sends Continue's reply as the web app does", () => {
  expect(RUN_GUARD_ID_PREFIX).toBe(web.RUN_GUARD_ID_PREFIX);
  expect(isRunGuardNotice(noteId)).toBe(web.isRunGuardNotice(noteId));
  // The web app's Continue sends `CARRY_ON` (channel-chat.tsx), the words a stopped turn's Continue sends: the phone sends the same.
  const source = readFileSync(
    join(import.meta.dir, "../../app/src/components/channels/channel-chat.tsx"),
    "utf8",
  );
  expect(source.match(/const CARRY_ON = "([^"]+)";/)?.[1]).toBe(
    CONTINUE_STOPPED,
  );
});
