import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

/**
 * NOTHING NEW WAITS IN FRONT OF A MESSAGE'S RUN.
 *
 * A message's run waited for the join, then the voice chats, then the stored thread, one after
 * another, and a send from Home took 1.8 to 2 s to leave, measured in real browsers (see
 * send-leaves-at-once.test.tsx, which meets it as a person does). Each wait had been added on its
 * own, for a good reason, with nothing to say it went in front of every message.
 *
 * So the waits between the start of `deliver` and the message going onto the agent are listed here.
 * A read the run needs is started at the top of `deliver`, beside the others, and only its result
 * is awaited below; a read the run doesn't need goes after the run has left, or beside it. Adding an
 * `await` here means saying in this list why the message can't leave without it, and starting it
 * with the others.
 */

const source = readFileSync(
  join(import.meta.dir, "../src/components/channels/channel-chat.tsx"),
  "utf8",
);

/** `deliver`, from its start to where the message goes onto the agent, just before the run. */
function inFrontOfTheRun(): string {
  const start = source.indexOf("const deliver = async (");
  const end = source.indexOf("target.addMessage(turnMessage);", start);
  if (start === -1 || end === -1)
    throw new Error(
      "channel-chat.tsx has no `deliver` ending in `target.addMessage(turnMessage)`: say here where a message's run now starts",
    );
  return source.slice(start, end);
}

/** What each `await` waits on: the first words after it. */
function awaited(code: string): string[] {
  return [...code.matchAll(/await\s+\(?\s*([A-Za-z_.]+(?:\(\[?)?)/g)].map(
    (match) => match[1] ?? "",
  );
}

test("the only waits in front of a message's run are the ones it needs, and the reads among them start together", () => {
  const code = inFrontOfTheRun();
  expect(awaited(code)).toEqual([
    // The runtime's agent for this conversation, when it isn't there yet (bounded).
    "Promise.race([",
    // The join, which a send ends rather than waits out (`sendWaiting`); bounded.
    "Promise.race([",
    // The voice chats, started at the top with the join; bounded as it always was.
    "Promise.race([",
    // The stored thread for a call nothing answered, only when the join didn't just read it.
    "readThreadMessages(",
    // Whether onboarding's first task is shared, started at the top.
    "onboardingRead",
  ]);
  // The reads are started before the first wait, not after it.
  const firstWait = code.indexOf("await ");
  for (const started of ["loadVoiceArchive(", "sharesOnboardingData("]) {
    const at = code.indexOf(started);
    expect(at, `${started} is started in front of the run`).toBeGreaterThan(-1);
    expect(at, `${started} starts before the first wait`).toBeLessThan(
      firstWait,
    );
  }
  // The store is read again only when the join this send waited on didn't read it.
  expect(code).toContain("joinReads.current === joinReadsBefore");
});
