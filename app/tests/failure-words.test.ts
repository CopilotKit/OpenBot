import { describe, expect, test } from "bun:test";
import { CANT_SEND_HERE, SEND_REFUSED_SAID } from "@/lib/channels/send-refused";
import * as unsent from "@/lib/channels/unsent";
import * as brokenStream from "@/lib/copilot/broken-stream";
import {
  FAILURE_WORDS,
  type FailureWay,
  type FailureWords,
} from "@/lib/copilot/failure-words";
import * as quietRun from "@/lib/copilot/quiet-run";
import * as stoppedTurn from "@/lib/copilot/stopped-turn";

/**
 * EVERY SENTENCE THE CHAT SAYS WHEN A MESSAGE OR A REPLY FAILS IS PLAIN, AND SAYS WHAT TO DO.
 *
 * FOUND IN 1.5 DOGFOODING: a failed send said "OpenBot's backend couldn't start this turn". The
 * people who read it are knowledge workers: "backend" and "turn" are OpenBot's words for its own
 * parts, not theirs, and a few of the sentences said what happened with nothing the person could do
 * about it ("What it saved is shown here."). The leaders say a failure in the person's words, with
 * one next step: ChatGPT "Something went wrong" with Regenerate, Claude "Claude is unable to respond
 * to your message. Please try again soon.", Gemini "Something went wrong. Please try again later."
 *
 * The sentences live in one map (lib/copilot/failure-words.ts). This reads every entry, and every
 * sentence the modules that say run failures export, so one added beside the map is held too.
 */

/**
 * Words for OpenBot's own parts and plumbing, which a person shouldn't have to know
 * (openbot-copy: "No internals outside Admin"). Whole words, any case.
 */
const JARGON = [
  "backend",
  "back end",
  "turn",
  "turns",
  "runtime",
  "endpoint",
  "HTTP",
  "status code",
  "payload",
  "agent",
  "agent run",
  "server",
  "request",
  "thread",
  "stream",
  "API",
  "AG-UI",
  "socket",
  "token",
  "Intelligence",
  "deployment",
  "error code",
];

const JARGON_WORD = new RegExp(
  `\\b(?:${JARGON.map((word) => word.replace(/[-]/g, "\\-")).join("|")})\\b`,
  "i",
);

/** What each way reads as: the thing the person is told they can do. */
const SAYS_THE_WAY: Record<FailureWay, RegExp> = {
  "try-again": /\btry again\b/i,
  "carry-on": /\b(?:ask|tell) (?:it|the Bot) to carry on\b|\bContinue once\b/i,
  "ask-someone": /\bask an admin\b|\bowner or an admin can\b|\bask someone\b/i,
  "new-conversation": /\bstart a new conversation\b/i,
  "check-first": /\bcheck (?:the conversation )?before sending again\b/i,
};

/** A sentence a person reads: a capital, a space, and a full stop at the end. */
const SENTENCE = /^[A-Z][\s\S]* [\s\S]*\.$/;

/**
 * Said under a turn the person (or somebody else) stopped: no failure, and nothing to do about it,
 * as AI Studio says "You stopped this response" and Claude Code "Interrupted by user".
 */
const NOT_A_FAILURE = new Set<string>([quietRun.TURN_STOPPED]);

const entries = Object.entries(FAILURE_WORDS);
/** An entry's words in a browser, and in OpenBot Desktop where they differ there. */
const saidBy = (entry: FailureWords): string[] =>
  entry.inDesktop ? [entry.words, entry.inDesktop] : [entry.words];
const inTheMap = new Set(entries.flatMap(([, entry]) => saidBy(entry)));

describe("the chat's failure notices", () => {
  test.each(entries)("%s is plain and says what to do", (_name, entry) => {
    for (const words of saidBy(entry)) {
      // No word for OpenBot's own parts.
      expect(words.match(JARGON_WORD)?.[0] ?? null).toBeNull();
      // The one thing the person can do, as the entry says it offers.
      expect(words).toMatch(SAYS_THE_WAY[entry.way]);
      // The style's own marks of text explaining itself, and the reload a Desktop window doesn't have.
      expect(words).not.toMatch(/—|\brather than\b|\breload the page\b/i);
      // Short sentences: none over 25 words.
      for (const sentence of words.split(/(?<=\.)\s+/))
        expect(sentence.split(/\s+/).length).toBeLessThanOrEqual(25);
    }
    // Nothing to quit in a browser tab: only OpenBot Desktop's words may ask for it.
    expect(entry.words).not.toMatch(/\bquit\b|\breopen OpenBot\b/i);
  });

  test("every failure sentence the chat exports comes from the map", () => {
    // Every module that exports a sentence the chat says when a send or a reply fails, the unsent
    // notices' included: a sentence added beside the map in any of them is held to it.
    const exported = [stoppedTurn, quietRun, brokenStream, unsent].flatMap(
      (module) =>
        Object.values(module).filter(
          (value): value is string =>
            typeof value === "string" && SENTENCE.test(value),
        ),
    );
    expect(exported.length).toBeGreaterThan(10);
    // Plain, whether or not they come from the map.
    expect(exported.filter((words) => JARGON_WORD.test(words))).toEqual([]);
    expect(
      exported.filter(
        (words) => !inTheMap.has(words) && !NOT_A_FAILURE.has(words),
      ),
    ).toEqual([]);
  });

  /*
   * A send the server refused for good, said by its code (lib/channels/send-refused.ts). The ones
   * that offer a new conversation say so; the rest say who to ask. A code the table doesn't know
   * says the words are still in the box, to send in a new conversation.
   */
  const refused = [
    ...Object.entries(SEND_REFUSED_SAID).map(
      ([code, said]) =>
        [
          code,
          said.message,
          said.way === "new-conversation" ? "new-conversation" : "ask-someone",
        ] as const,
    ),
    ["unknown code", CANT_SEND_HERE, "new-conversation"] as const,
  ];
  test.each(refused)(
    "a send refused with %s is plain and says what to do",
    (_code, words, way) => {
      expect(words.match(JARGON_WORD)?.[0] ?? null).toBeNull();
      expect(words).toMatch(SAYS_THE_WAY[way]);
      for (const sentence of words.split(/(?<=\.)\s+/))
        expect(sentence.split(/\s+/).length).toBeLessThanOrEqual(25);
    },
  );

  test("a notice that doesn't offer Continue never reads as one that does", () => {
    // `asksToCarryOn` draws Continue for a sentence ending "Ask it to carry on.": only the cut-off
    // notices may end that way, so the words never change which button a notice shows.
    const offersContinue = new Set<string>([
      FAILURE_WORDS.threadBusy.words,
      FAILURE_WORDS.unreadableReply.words,
      FAILURE_WORDS.cutOff.words,
      FAILURE_WORDS.interrupted.words,
      FAILURE_WORDS.connectionCutOff.words,
      FAILURE_WORDS.endedUnheard.words,
    ]);
    for (const [, { words }] of entries)
      expect({ words, continues: stoppedTurn.asksToCarryOn(words) }).toEqual({
        words,
        continues: offersContinue.has(words),
      });
  });
});
