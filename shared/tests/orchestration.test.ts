import { describe, expect, test } from "bun:test";
import { delegatingGuidance } from "../bot-prompt";
import {
  DELEGATING_GUIDANCE,
  frameBrief,
  readBrief,
  resultForConversation,
  shapedReportOnce,
  supersededAcknowledgements,
  taskReportMessageId,
  taskStands,
} from "../orchestration";

/**
 * What a task says in the conversation that asked for it, from answers a task gave on a live run.
 */
describe("a task's answer in the conversation that asked", () => {
  test("is the answer whole: a chart's summary comes back with it", () => {
    // A chart drawn from numbers the person gave, then what it shows.
    const answer =
      "Here's your quarterly revenue chart.\n\nQ4 was the strongest quarter at $200k, up a third on Q3, and Q3 was the weakest at $90k.\n\n| Quarter | Revenue |\n| --- | --- |\n| Q1 | $120k |\n| Q4 | $200k |";
    expect(resultForConversation(answer)).toBe(answer);
  });

  test("a long answer reaches the person whole, never cut at 8,000 characters", () => {
    // Twelve suppliers compared, a paragraph each: about 20,000 characters. Cut at 8,000, the person
    // read the first few and "The rest is in the task's thread." Claude Code hands a subagent's
    // whole result back to the conversation that asked; so does a task here, as a Bot's own
    // answer in a conversation is never cut.
    const suppliers = Array.from(
      { length: 12 },
      (_, index) =>
        `Supplier ${index + 1}: ${"Seed prices vary by supplier and season. ".repeat(40).trim()}`,
    );
    const answer = suppliers.join("\n\n");
    expect(Array.from(answer).length).toBeGreaterThan(8_000);
    const said = resultForConversation(answer);
    expect(said).toBe(answer);
    expect(said).toContain("Supplier 12:");
    expect(said).not.toContain("The rest is in the task's thread.");
  });
});

describe("a delegated task's brief", () => {
  test("is read back without the words that frame it for the model", () => {
    const brief =
      "Order the French marigold seeds and report the order number.";
    expect(readBrief(frameBrief(brief))).toBe(brief);
    expect(readBrief(brief)).toBeNull();
  });

  test("asks the work not to write out what a component already shows", () => {
    // A task drew httpbin's seven fields as a component and wrote the same seven rows as a table.
    const framed = frameBrief("Place the test order on httpbin.");
    expect(framed).toContain("Never write out what a component already shows");
  });

  test("asks the answer to speak to the person, not about the brief or where a chart sits", () => {
    // A task wrote "not the 25.8% in the brief" and "the chart above" for a chart drawn below it.
    const framed = frameBrief("Chart six months of revenue.");
    expect(framed).toContain("never mention this brief");
    expect(framed).toContain("never say where a component sits");
  });

  test("asks for a report that is the result, standing on its own, without the working", () => {
    // Live: "I checked the full message thread", "I resolved the channel and selected Alex Clarke
    // because", 229 words for three facts; and "the substantive changes are clear", never stated.
    const framed = frameBrief("Find Dana's latest email and say what changed.");
    expect(framed).toContain("Your last message is your report");
    expect(framed).toContain("the report must stand on its own");
    expect(framed).toContain(
      "the facts, figures, dates and quotes they asked for",
    );
    // A task drew a card holding both changes and reported one line: "Source: I checked Gmail".
    expect(framed).toContain("give the answer itself in words");
    expect(framed).toContain(
      "A component goes with those words, never in place of them",
    );
    expect(framed).toContain("what it shows and what stands out");
    expect(framed).toContain("Size it to the question");
    expect(framed).toContain("Leave out how you got there");
    expect(framed).toContain("stays in this thread");
    // The words that had a model write its summary and then the card's call as text beside it.
    expect(framed).not.toContain("your words first");
    expect(framed).toContain("call the component in a step of its own");
    expect(framed).toContain("never a component's data as text");
    // "`<@U0E2EALEX0> Test message`", quoted back as Slack stores it.
    expect(framed).toContain("never by an app's id or its markup for one");
  });

  test("a report of work done is shaped after the brief: a few sentences, no list, one for what to check", () => {
    // Claude Sonnet 5.5 reported a three-app job in 166 to 252 words, where GPT-5.6 Terra took 45 to
    // 84, answering its brief's "report back with ... anything you could not confirm" item by item.
    // Said after the brief, where Claude reads it last, the report came to 81 to 114 words.
    const brief =
      "Put the last day's customer emails in a new sheet and post a short summary in #sales. Report back with the sheet link and anything you could not confirm.";
    const framed = frameBrief(brief);
    const after = framed.slice(framed.indexOf(brief) + brief.length);
    expect(after).toContain(
      "your report is one paragraph of at most four sentences, with no list and no headings, whatever the task asks it to include",
    );
    expect(after).toContain(
      "then at most one sentence on what the person should check",
    );
    expect(after).toContain(
      "That sentence is where what you could not confirm goes, and nothing follows it.",
    );
    expect(after).toContain(
      "Leave out the items again, the checks you ran, what you read back and what you left out.",
    );
    // Only for work done: a question's answer is shaped by the frame before the brief, as it was.
    expect(after).toContain(
      "When the task above is to make, change or send something",
    );
    // The example keeps the claims rule (an inference is said to be one), on apps no test uses.
    expect(after).toContain(
      "a whole report is: 'I saved this week's 4 invoices to [Invoices, week 46](link) and posted the list in #finance. Two vendor names come from their email addresses, so check those.'",
    );
    for (const app of ["Gmail", "Sheets", "Slack", "Smartlead"])
      expect(after).not.toContain(app);
    // Read back, the brief is the brief alone.
    expect(readBrief(framed)).toBe(brief);
  });

  test("a thread opened before a report of work done was shaped after the brief still reads as the Bot's brief", () => {
    const before = `${frameBrief("Post the summary in #sales.").split("Post the summary in #sales.")[0]}Post the summary in #sales.`;
    expect(before.endsWith("The task:\n\nPost the summary in #sales.")).toBe(
      true,
    );
    expect(readBrief(before)).toBe("Post the summary in #sales.");
  });

  test("a thread opened while a component was drawn for a list of kinds of answer still reads as the Bot's brief", () => {
    const before =
      "This is a task from your conversation with the person, handed into a thread of its own so that conversation stays short. Do the work here with your tools, as you would there, and finish it.\nWhen the answer has structure (figures, a comparison, a list of items, a plan, a record), draw it with a component, as you always do: call the component in a step of its own, once the results it shows have come back and before you write your answer. Never write out what a component already shows: no Markdown table or list of the same rows beside it, and never a component's data as text.\nYour last message is your report. It alone is posted back in that conversation, with the components you drew; everything you say before it stays in this thread, where the person can open it. The person reads that conversation, not this thread, so the report must stand on its own: give the answer itself in words, with the facts, figures, dates and quotes they asked for, never only that you found them. A component goes with those words, never in place of them: when you drew one, say in a sentence or two what it shows and what stands out. Size it to the question: what you found, or what you did and its link, in a sentence or two when the ask was simple, then anything you could not confirm, a sentence each. Leave out how you got there: no account of what you searched, read, checked, resolved or chose, no list of steps, and no offer of more work.\nWrite it to the person: never mention this brief, and never say where a component sits, such as 'the chart above'. Name people and channels the way the person would, never by an app's id or its markup for one.\nThe task:\n\nCompare three seed-packet prices.";
    expect(readBrief(before)).toBe("Compare three seed-packet prices.");
    // The frame a task opens with now says the principle, with no list of kinds of answer.
    expect(frameBrief("Compare three seed-packet prices.")).not.toContain(
      "has structure",
    );
  });

  test("a thread opened before the report was asked to be the result alone still reads as the Bot's brief", () => {
    const before =
      "This is a task from your conversation with the person, handed into a thread of its own so that conversation stays short. Do the work here with your tools, as you would there, and finish it.\nAnswer the way you always do: when the answer has structure (figures, a comparison, a list of items, a plan, a record), draw it with a component, and say in words what it shows and what stands out. Never write out what a component already shows: no Markdown table or list of the same rows beside it.\nLead with the result and say plainly anything you could not confirm. Your answer and any components you draw are posted back in that conversation as they are, your words first; what you say while you work stays in this thread. Write it to the person: never mention this brief, and never say where a component sits, such as 'the chart above'.\nThe task:\n\nFind Dana's latest email.";
    expect(readBrief(before)).toBe("Find Dana's latest email.");
  });

  test("a thread opened before the answer was told not to name the brief still reads as the Bot's brief", () => {
    const before =
      "This is a task from your conversation with the person, handed into a thread of its own so that conversation stays short. Do the work here with your tools, as you would there, and finish it.\nAnswer the way you always do: when the answer has structure (figures, a comparison, a list of items, a plan, a record), draw it with a component, and say in words what it shows and what stands out. Never write out what a component already shows: no Markdown table or list of the same rows beside it.\nLead with the result and say plainly anything you could not confirm. Your answer and any components you draw are posted back in that conversation as they are; what you say while you work stays in this thread.\nThe task:\n\nOrder the marigold seeds.";
    expect(readBrief(before)).toBe("Order the marigold seeds.");
  });

  test("a thread opened under the frame before still reads as the Bot's brief", () => {
    const before =
      "This is a task from your conversation with the person, handed into a thread of its own so that conversation stays short. Do the work here with your tools, as you would there, and finish it.\nAnswer the way you always do: when the answer has structure (figures, a comparison, a list of items, a plan, a record), draw it with a component rather than writing it out, and say in words what it shows and what stands out.\nLead with the result and say plainly anything you could not confirm. Your answer and any components you draw are posted back in that conversation as they are; what you say while you work stays in this thread.\nThe task:\n\nChart six months of revenue.";
    expect(readBrief(before)).toBe("Chart six months of revenue.");
  });

  test("a thread opened before the answer came back whole still reads as the Bot's brief", () => {
    const earlier =
      "This is a task from your conversation with the person, handed into a thread of its own so that conversation stays short. Do the work here with your tools, as you would there, and finish it.\nAnswer the way you always do: when the answer has structure (figures, a comparison, a list of items, a plan, a record), draw it with a component rather than writing it out.\nBegin your reply with one or two sentences that give the result and say plainly anything you could not confirm. Those sentences and any components you draw are posted back in that conversation; the rest stays in this thread.\nThe task:\n\nCompare three seed-packet prices.";
    expect(readBrief(earlier)).toBe("Compare three seed-packet prices.");
  });
});

describe("how a Bot answers a short ask itself", () => {
  test("a chart from numbers the person gave comes with what it shows, in words", () => {
    // A direct answer once came back as the chart alone, the summary the person asked for dropped.
    expect(DELEGATING_GUIDANCE).toContain(
      "say in a sentence or two what it shows and what stands out",
    );
    expect(DELEGATING_GUIDANCE).toContain("never in place of them");
  });
});

/**
 * What every Bot that holds `delegate` is told, whatever runs it. On a live run a LangGraph Bot,
 * told only by the tool's description, charted and summed up revenue itself, filled in a web shop's
 * order itself, and wrote 👍 as a reply beside its 👍 reaction.
 */
describe("how a Bot that holds delegate is told to work", () => {
  test("the tool is named where it is called, never as what the Bot is", () => {
    // "When you hold delegate, you are the person's point of contact" is a sentence a Bot can say
    // back about itself, and the section is only given to a run that holds the tool.
    expect(DELEGATING_GUIDANCE).not.toContain("When you hold");
    expect(
      DELEGATING_GUIDANCE.startsWith("You are the person's point of contact,"),
    ).toBe(true);
    expect(DELEGATING_GUIDANCE).toContain(
      "Hand the other work the person asked for to a task with delegate",
    );
  });

  test("a brief is not told to stop short: the work's own checks stay in it", () => {
    // Told to end a brief at what to check, Claude wrote shorter briefs: of 24 replayed briefs for
    // "emails from the last day", 4 kept a rolling 24 hours (17 without the line), and the task then
    // took a 30-hour-old email as the last day's. How the task reports is shaped after the brief.
    expect(DELEGATING_GUIDANCE).not.toContain("end it there");
    expect(DELEGATING_GUIDANCE).not.toContain("how to report");
    expect(DELEGATING_GUIDANCE).toContain(
      "every figure, name, link and constraint from this conversation the work needs",
    );
  });

  test("names the work that goes to a task, so it is handed off without being asked", () => {
    expect(DELEGATING_GUIDANCE).toContain("without waiting to be asked");
    // On Claude Sonnet 5.5 a chart of four figures and a sheet with a total were done in the
    // conversation, three runs of three: "one quick read" left the size of an ask to the model.
    expect(DELEGATING_GUIDANCE).toContain(
      "(a chart, a table, a sheet, a report, a plan, a document)",
    );
    expect(DELEGATING_GUIDANCE).toContain(
      "even from figures they gave you and even when you could make it in one step",
    );
    expect(DELEGATING_GUIDANCE).toContain(
      "is a task's, however small it looks",
    );
    expect(DELEGATING_GUIDANCE).not.toContain("one quick read");
    expect(DELEGATING_GUIDANCE).toContain("an order, a purchase");
    // The line the person reads first is written first.
    expect(DELEGATING_GUIDANCE).toContain(
      "First write one short line saying what you will do",
    );
  });

  test("a brief keeps a time window counted back from now, never a calendar date", () => {
    // Live, on the Claude Agent SDK: asked for customer mail "in the last day", the brief said
    // "since 2026-11-15" in half the replays; the task searched by that date, which takes whole
    // calendar days, and filed a 30-hour-old email as one of the last day's.
    const paragraph = DELEGATING_GUIDANCE.split("\n").find((line) =>
      line.includes("with a brief that stands on its own"),
    );
    expect(paragraph).toContain(
      'Give a time window as the person did, counted back from now: "the last day" is the last 24 hours',
    );
    expect(paragraph).toContain('never "since" yesterday\'s date');
  });

  test("hands off only work the person asked for: a question about whether it can gets an answer", () => {
    // Live, 2 runs of 3: "are you able to build a sequence in Smartlead?" was answered yes, and a
    // task then read the person's campaigns.
    expect(DELEGATING_GUIDANCE).not.toContain("Hand everything else");
    expect(DELEGATING_GUIDANCE).toContain(
      "Hand the other work the person asked for to a task",
    );
    expect(DELEGATING_GUIDANCE).toContain(
      "A question about whether you can do something is a short ask",
    );
    expect(DELEGATING_GUIDANCE).toContain(
      "start no task and read none of their data",
    );
    expect(DELEGATING_GUIDANCE).toContain(
      "never start a task for work nobody asked for",
    );
  });

  test("a routine, a follow-up or a goal asked for in the conversation is set up in it, not by a task", () => {
    // Live: the routine a task made posted into the task's thread, and its follow-up was refused.
    expect(DELEGATING_GUIDANCE).toContain(
      "a routine, a follow-up or a reminder, or a goal is set up here with the tool for it",
    );
    expect(DELEGATING_GUIDANCE).toContain("never a task's");
  });

  test("a Bot answers in words, never with only a reaction", () => {
    /*
     * A Bot was told to react to a message that needed only an acknowledgement, the reaction its
     * whole answer, and it answered a "Hello" that opened a conversation with only a 👀. In a
     * conversation a Bot answers in words; it is offered no react tool and told of none.
     */
    expect(DELEGATING_GUIDANCE).toContain(
      "Each turn, answer the person in words, in exactly one of these two ways, never both",
    );
    expect(DELEGATING_GUIDANCE).toContain(
      "A greeting, a thank-you or an 'ok' is a short ask too: answer it in a few words of your own, never with only an emoji.",
    );
    expect(DELEGATING_GUIDANCE).not.toMatch(/\breact/i);
    expect(DELEGATING_GUIDANCE).not.toContain("not even the emoji");
    expect(DELEGATING_GUIDANCE).not.toContain("acknowledgement");
  });

  test("an answer to what a task reported goes to that task", () => {
    // Found on the Desktop: a task reported a repository as probably private, the person said "it's
    // private", and the Bot reacted 👍. That was the one fact the task needed.
    const paragraphs = DELEGATING_GUIDANCE.split("\n\n");
    const pointed =
      paragraphs.find((paragraph) =>
        paragraph.includes("pass it on with follow_up, naming that task"),
      ) ?? "";
    expect(pointed).toContain("or answers what it reported");
    expect(pointed).toContain('"it\'s private"');
  });

  test("a brief asks for all the person asked for, never only what seems reachable", () => {
    // Found on the Desktop: holding no GitHub tools, a Bot briefed its tasks to read a company's
    // "public repositories", so neither task asked for GitHub and both missed the private one.
    expect(DELEGATING_GUIDANCE).toContain(
      "Brief all of what they asked for, never narrowed to what you guess can be reached, such as only what is public",
    );
    expect(DELEGATING_GUIDANCE).toContain(
      "the task asks the person for an app it needs",
    );
  });

  test("a started task ends the reply, and a thread's link is only for when the person asks", () => {
    // It then looked up the thread it had just started and wrote a second line under the card.
    expect(DELEGATING_GUIDANCE).toContain(
      "your reply is finished: the task's card already shows it",
    );
    expect(DELEGATING_GUIDANCE).toContain(
      "Only when the person asks for the link",
    );
  });

  test("more for a task already started goes to that task, and a stop to it, never a new task", () => {
    expect(DELEGATING_GUIDANCE).toContain(
      "pass it on with follow_up, naming that task by the taskId its delegate answer gave",
    );
    expect(DELEGATING_GUIDANCE).toContain("never start a new task for it");
    expect(DELEGATING_GUIDANCE).toContain("call stop for it");
    // Live, told to stop work it had done itself, a Bot stopped the conversation's other task.
    expect(DELEGATING_GUIDANCE).toContain(
      "stop nothing, never a different task in its place",
    );
  });

  test("a new piece of work asked for with 'also' or 'too' is a task of its own, never a follow-up", () => {
    /*
     * Live, while a task wrote a guide for EU customers, "Also write a guide for US customers" was
     * passed into that task with follow_up, so "Stop the EU one" could only steer the task writing
     * both. Without "also" the same ask was a task of its own.
     */
    // The paragraph about a task already started, after the two ways a turn may answer.
    const pointed =
      DELEGATING_GUIDANCE.split("\n\n").find((paragraph) =>
        paragraph.includes("pass it on with follow_up"),
      ) ?? "";
    expect(pointed).toContain(
      'A new piece of work is a new task, even when they ask for it with "also" or "too" while another task runs',
    );
    expect(pointed).toContain('"Also write a guide for US customers"');
    expect(pointed).toContain("goes to its own task with delegate");
    expect(pointed).toContain(
      "never into a task that is making something else",
    );
    expect(pointed).toContain(
      "follow_up is only for changing or adding to the work a task is already doing",
    );
    // "Tell it to also check X" stays a follow-up: the rule above it is unchanged.
    expect(pointed).toContain('"tell it to also check the parking"');
    expect(pointed.indexOf("pass it on with follow_up")).toBeLessThan(
      pointed.indexOf("A new piece of work is a new task"),
    );
  });

  test("a finished task is said to be done, not waiting for review", () => {
    // Told `ready_for_review`, a Bot said a finished order "may be waiting on you".
    expect(taskStands("ready_for_review")).toStartWith("done");
    expect(taskStands("needs_input")).toBe(
      "waiting for the person in its thread",
    );
  });

  test("a task OpenBot stopped is said to be stopped, never still working", () => {
    // Read as "still working", a Bot told the person a task stopped at the step limit was going on.
    expect(taskStands("stopped")).toStartWith("stopped");
    expect(taskStands("stopped")).not.toContain("working");
  });

  test("is a section of the prompt for a run that holds delegate, and of no other", () => {
    expect(
      delegatingGuidance([{ name: "search_web" }, { name: "delegate" }]),
    ).toEqual([`<delegating>\n${DELEGATING_GUIDANCE}\n</delegating>`]);
    expect(delegatingGuidance([{ name: "search_web" }])).toEqual([]);
  });
});

/*
 * A STOP IS ONE MESSAGE (the design's R12 and R88): a job's receipt gives way to its outcome, on every
 * screen and on a reload, read from the ids as the server writes them (24 hex characters after the
 * shape).
 */
describe("a Stop's receipt and its outcome", () => {
  const received = (task: string, key: string) =>
    taskReportMessageId("failed", task, shapedReportOnce("stop-received", key));
  const outcome = (task: string, key: string) =>
    taskReportMessageId("failed", task, shapedReportOnce("stop", key));
  const A = "task-a";
  const B = "task-b";

  test("the receipt is drawn until the outcome is said, then only the outcome", () => {
    const waiting = ["m-1", received(A, "0f3a9c1d2e4b5a6978c1d2e3")];
    expect(supersededAcknowledgements(waiting)).toEqual(new Set());
    const said = [...waiting, outcome(A, "9c8b7a6f5e4d3c2b1a0f9e8d")];
    expect(supersededAcknowledgements(said)).toEqual(
      new Set([received(A, "0f3a9c1d2e4b5a6978c1d2e3")]),
    );
  });

  test("two jobs stopped together, their messages interleaved: each receipt gives way to its own job's outcome only", () => {
    const ids = [
      received(A, "aaaaaaaaaaaaaaaaaaaaaaaa"),
      received(B, "bbbbbbbbbbbbbbbbbbbbbbbb"),
      taskReportMessageId("result", B, "run-2"),
      outcome(A, "cccccccccccccccccccccccc"),
    ];
    expect(supersededAcknowledgements(ids)).toEqual(
      new Set([received(A, "aaaaaaaaaaaaaaaaaaaaaaaa")]),
    );
  });

  test("a job stopped again: its second receipt waits for its second outcome", () => {
    const ids = [
      received(A, "111111111111111111111111"),
      outcome(A, "222222222222222222222222"),
      "person-asked-again",
      received(A, "333333333333333333333333"),
    ];
    expect(supersededAcknowledgements(ids)).toEqual(
      new Set([received(A, "111111111111111111111111")]),
    );
  });

  test("only its job's Stop outcome answers a receipt: the job's failure or result does not", () => {
    const receipt = received(A, "555555555555555555555555");
    expect(
      supersededAcknowledgements([
        receipt,
        taskReportMessageId("failed", A, "run-9"),
        taskReportMessageId("result", A, "run-10"),
      ]),
    ).toEqual(new Set());
  });

  test("a history with no receipt (a take over, a failure, other messages) hides nothing", () => {
    expect(
      supersededAcknowledgements([
        "m-1",
        outcome(A, "444444444444444444444444"),
        taskReportMessageId("failed", B, "run-1"),
      ]),
    ).toEqual(new Set());
  });
});

/*
 * A TAKE OVER'S NOTE HOLDS ONLY WHILE THE PERSON HOLDS THE JOB. Found on staging (1.5): a job taken
 * over in its subthread and handed back finished, and its "You took over… Hand it back and I'll
 * carry on" note still showed above the result.
 */
describe("a take over's note, once its job says more", () => {
  const tookOver = (task: string, key: string) =>
    taskReportMessageId("failed", task, shapedReportOnce("held", key));
  const A = "task-a";
  const B = "task-b";
  const note = tookOver(A, "6d2f0a9b8c7e6d5f4a3b2c1d");

  test("is drawn while the job is held, and gives way to what the job says next", () => {
    expect(supersededAcknowledgements(["m-1", note])).toEqual(new Set());
    for (const next of [
      taskReportMessageId("result", A, "run-2"),
      taskReportMessageId("needs", A, "run-2"),
      taskReportMessageId("failed", A, "run-2"),
      taskReportMessageId(
        "failed",
        A,
        shapedReportOnce("stop-received", "7e3a1b2c3d4e5f60718293a4"),
      ),
      tookOver(A, "8f4b2c3d4e5f607182930a1b"),
    ])
      expect(supersededAcknowledgements([note, "m-2", next])).toEqual(
        new Set([note]),
      );
  });

  test("another job's lines, and the person's own words to the job, leave it as it is", () => {
    expect(
      supersededAcknowledgements([
        note,
        taskReportMessageId("result", B, "run-3"),
        taskReportMessageId("steer", A, "run-4"),
      ]),
    ).toEqual(new Set());
  });
});
