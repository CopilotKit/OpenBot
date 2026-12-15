import { expect, test } from "bun:test";
import * as outcomes from "./approval-outcomes";

// Read off the module, so a sentence it is missing fails the case about it, not the whole file.
const {
  ALREADY_WAITING,
  DECLINED_BY_PERSON,
  doneByPerson,
  HANDLED_BY_PERSON,
  OUTCOME_UNKNOWN,
  outcomeForPerson,
  WITHDRAWN_APPROVALS_OFF,
  WITHDRAWN_RULE_ALLOWS,
} = outcomes;

/*
 * A step that was not carried out comes back with a sentence written to the Bot, and the app drew it
 * as it stood: a person read "Do not try this action ... again" about their own decision. These are
 * the sentences the server sends (the server re-exports these constants), each
 * with what the person reads instead.
 */

test.each([
  [DECLINED_BY_PERSON, "You declined it."],
  [ALREADY_WAITING, "It's already waiting for your answer."],
  [WITHDRAWN_APPROVALS_OFF, "Withdrawn. You turned off asking before changes."],
  [WITHDRAWN_RULE_ALLOWS, "Withdrawn. A rule you saved now allows it."],
])("the server's sentence %#: the person reads their own", (sent, read) => {
  expect(outcomeForPerson(sent)).toBe(read);
});

test("a step the person did themselves reads as theirs, and as done", () => {
  // Word for word what the server answers after "I did it myself". It was drawn as a red refusal
  // reading "Do not repeat it; continue from what they have done."
  const sent =
    "The person did this themselves. Do not repeat it; continue from what they have done.";
  expect(outcomeForPerson(sent)).toBe("You did it yourself.");
  expect(sent).toBe(HANDLED_BY_PERSON);
  expect(doneByPerson(sent)).toBe(true);
  expect(doneByPerson(DECLINED_BY_PERSON)).toBe(false);
});

test("a step whose outcome is unknown says so without telling the person what the Bot should do next", () => {
  // Word for word what the server answers when the process running an approved step stopped before
  // saving what happened. Its ending, "before asking the person again", is the Bot's next step.
  const sent =
    "This action was started but its outcome is unknown. It was not repeated. Check whether it happened before asking the person again.";
  expect(outcomeForPerson(sent)).toBe(
    "It started, but OpenBot can't tell whether it finished. It wasn't run again.",
  );
  expect(sent).toBe(OUTCOME_UNKNOWN);
});

test("any other step not done keeps why, and loses the Bot's next step", () => {
  expect(
    outcomeForPerson(
      "Not done: The rule that allowed this was removed before it ran. Ask the person again if it is still needed.",
    ),
  ).toBe("Not done: The rule that allowed this was removed before it ran.");
  // A reason in parentheses can hold its own full stops; the sentence ends after them.
  expect(
    outcomeForPerson(
      "Not done: this action could not be carried out (the computer said: disk full. try later). Check whether it happened before asking the person again.",
    ),
  ).toBe(
    "Not done: this action could not be carried out (the computer said: disk full. try later).",
  );
});

test("a boundary's or the computer's own sentence is already for a person, and is left as it is", () => {
  const boundary = "Commands that delete files are not allowed here.";
  expect(outcomeForPerson(boundary)).toBe(boundary);
  expect(outcomeForPerson("")).toBe("");
});

test("nothing a person reads tells them what the Bot should do next", () => {
  for (const sent of [
    DECLINED_BY_PERSON,
    ALREADY_WAITING,
    WITHDRAWN_APPROVALS_OFF,
    WITHDRAWN_RULE_ALLOWS,
    HANDLED_BY_PERSON,
    OUTCOME_UNKNOWN,
  ]) {
    const read = outcomeForPerson(sent);
    expect(read).not.toMatch(
      /\b(Do not|Try the action|Ask the person|wait for their answer)\b/,
    );
    expect(read).not.toMatch(/\byou asked\b/);
  }
});

/*
 * A NO TO ONE STEP IS NOT A STOP TO THE TASK (14 Dec 2026). A Bot told only "do not try again" after
 * a declined card often ended a long task there. Every refusal now tells it to carry on with the work
 * that doesn't depend on the step, without a way round it, as Claude Code's refusals do
 * (code.claude.com/docs/en/permission-modes). The person never reads that part.
 */
test("every refusal tells the Bot to carry on with the rest, and the person never reads that", () => {
  const {
    CARRY_ON_AFTER_REFUSAL,
    ASK_AFTER_REFUSALS,
    SKIPPED_FOR_PERSON,
    DECLINED_BY_PERSON_BEFORE,
    declinedByPerson,
    skippedForPerson,
    withCarryOn,
  } = outcomes;
  expect(DECLINED_BY_PERSON).toContain("carry on");
  expect(SKIPPED_FOR_PERSON).toContain("Carry on");
  expect(CARRY_ON_AFTER_REFUSAL).toContain("carry on");
  // A policy's reason is the person's to read; the paragraph after it is the Bot's.
  const boundary = "Commands that delete files are not allowed here.";
  const sent = withCarryOn(boundary);
  expect(sent).not.toBe(boundary);
  expect(withCarryOn(sent)).toBe(sent);
  expect(outcomeForPerson(sent)).toBe(boundary);
  expect(outcomeForPerson(`${sent}\n\n${ASK_AFTER_REFUSALS}`)).toBe(boundary);
  // The person's own no, now and as it was said before, reads as theirs, with or without the
  // paragraph that tells the Bot to stop and ask.
  for (const declined of [DECLINED_BY_PERSON, DECLINED_BY_PERSON_BEFORE]) {
    expect(declinedByPerson(declined)).toBe(true);
    expect(outcomeForPerson(declined)).toBe("You declined it.");
    expect(outcomeForPerson(`${declined}\n\n${ASK_AFTER_REFUSALS}`)).toBe(
      "You declined it.",
    );
  }
  // A step skipped for nobody to approve reads as waiting for them, never as their no.
  expect(skippedForPerson(SKIPPED_FOR_PERSON)).toBe(true);
  expect(declinedByPerson(SKIPPED_FOR_PERSON)).toBe(false);
  expect(outcomeForPerson(SKIPPED_FOR_PERSON)).toBe(
    "Skipped. It waits for your approval under Needs you.",
  );
});

test("every step that did not run says what happened, then the same two ways on", async () => {
  // These used to point three ways: "do not assume it succeeded", "run it again if it is still
  // needed" and "carry on without it", and a Bot told only the first did nothing with the gap.
  const { NO_ANSWER_CAME } = await import("./bot-prompt");
  const notRun = [
    NO_ANSWER_CAME,
    outcomes.NOT_RUN_WHILE_WAITING,
    WITHDRAWN_APPROVALS_OFF,
    WITHDRAWN_RULE_ALLOWS,
  ];
  for (const sentence of notRun) {
    expect(sentence?.startsWith("Not run: ")).toBe(true);
    expect(
      sentence?.endsWith(
        " Run it again if you still need it, or say in your answer that you could not get it.",
      ),
    ).toBe(true);
    // A person reads only what happened, never the Bot's next step.
    expect(outcomeForPerson(sentence ?? "")).not.toContain("Run it again");
  }
});
