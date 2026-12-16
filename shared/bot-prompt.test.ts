import { describe, expect, test } from "bun:test";
import { NO_STAND_IN_CLAUSE } from "./asking-rule";
import { readGuide } from "./bot-guides";
import {
  ANSWER_SHAPES,
  ASKING_GUIDANCE,
  BROUGHT_BOT_ASKING_GUIDANCE,
  COMPONENT_GUIDANCE,
  computerGuidance,
  DOCUMENT_GUIDANCE,
  GROUNDING_GUIDANCE,
  HOW_TO_WORK_GUIDANCE,
  IMPORTED_CONVERSATION_GUIDANCE,
  ORCHESTRATION_GUIDANCE,
  PROVENANCE_GUIDANCE,
  personGuidance,
  promptSection,
  REPLY_GUIDANCE,
  runModeGuidance,
  subagentsGuidance,
  textAnswersGuidance,
  workingGuidance,
} from "./bot-prompt";
import { WEB_FETCH_TOOL, WEB_FETCH_TOOL_DESCRIPTION } from "./web-fetch";

const WITH_SEARCH = computerGuidance({ search: true });
const WITHOUT_SEARCH = computerGuidance({ search: false });
/**
 * How to act on a page, which a Bot reads with `read_guide` before it does (bot-guides.ts): the rules
 * that used to ride in every call's computer section, word for word.
 */
const COMPUTER_GUIDE = readGuide("computer", { computer: true }).text;

/** One sentence can span a source line break, which is not a fact about what the Bot is told. */
const flat = (text: string) => text.toLowerCase().replace(/\s+/g, " ");

/**
 * When a Bot draws a component: drawing is the default for an answer with a shape, once, for every
 * Bot, with the rules that keep it from overdrawing and the person's way to switch it off.
 *
 * It first listed a case per kind of answer with nothing to hold it back, and ordinary answers became
 * cards; then it said Markdown by default, and the default model wrote a comparison out in text; then
 * "draw when clearer, otherwise text", and GPT-5.6 Terra wrote a to-do list out in text in three runs
 * of four. David chose the flip on 14 Dec 2026: the shapes, drawn by default, with the guards.
 */
describe("when a Bot draws a component", () => {
  const builtIn = workingGuidance({ untrusted: "Untrusted." }).join("\n\n");
  // A connected Bot's standing role: one text for every run, so no tools are known.
  const standingRole = workingGuidance({
    brought: true,
    untrusted: "Untrusted.",
  }).join("\n\n");

  test.each([
    ["a built-in Bot", builtIn],
    ["a connected Bot's standing role", standingRole],
  ])(
    "%s is told it once, straight after the sources rule it defers to",
    (_, prompt) => {
      expect(prompt.split(COMPONENT_GUIDANCE)).toHaveLength(2);
      expect(prompt).toContain(
        `</sources>\n\n<answer_format>\n${COMPONENT_GUIDANCE}\n</answer_format>`,
      );
      // No other section says when to draw by kind of answer.
      expect(flat(prompt)).not.toContain("has structure");
    },
  );

  test("draws an answer with a shape by default, and keeps text for what is only words", () => {
    const [first] = COMPONENT_GUIDANCE.split("\n\n");
    const lines = (first ?? "").split("\n");
    // The default comes first, and it is to draw.
    expect(flat(lines[0] ?? "")).toStartWith(
      "draw an answer that has a shape with a component or interface from your tools, without waiting to be asked.",
    );
    // Every shape is its own line, in the order the shape table gives them.
    expect(lines.slice(1)).toEqual(ANSWER_SHAPES.map((shape) => `- ${shape}`));
    expect(ANSWER_SHAPES).toHaveLength(10);
    // Each shape names what to draw for it, after a colon.
    for (const shape of ANSWER_SHAPES) expect(shape).toMatch(/^[^:]+: .+$/);
    // How-to instructions are text (Stanford, arxiv 2508.19227: chat wins on easy how-to questions);
    // a checklist is for tasks someone ticks off (14 Dec 2026).
    expect(flat(lines[0] ?? "")).toContain("step-by-step how-to instructions");
    expect(ANSWER_SHAPES).toContain("tasks someone ticks off: a checklist");
    expect(ANSWER_SHAPES.join(" ")).not.toContain("how to set something up");
    // Advice about a decision stays text even when it names two options; a choice card is for
    // concrete items the person picks from (14 Dec 2026: "raise now or wait?" was drawn).
    expect(flat(lines[0] ?? "")).toContain(
      "even when the question names two options",
    );
    expect(ANSWER_SHAPES.join(" ")).toContain(
      "concrete items the person picks from to act on",
    );
    // Details the Bot needs are a form, not questions in text (14 Dec 2026: an expense claim's dates
    // and purpose were asked for in text).
    expect(ANSWER_SHAPES.join(" ")).toContain(
      "a small form with a field for each, not questions in text",
    );
    // Not the old default, which put the burden of proof on drawing.
    expect(flat(COMPONENT_GUIDANCE)).not.toContain(
      "clearer or more useful than text",
    );
    expect(flat(COMPONENT_GUIDANCE)).not.toContain("otherwise answer in text");
  });

  test("holds drawing back: one piece, no card around a plain answer, none on small talk", () => {
    const said = flat(COMPONENT_GUIDANCE);
    expect(said).toContain("one piece per reply, the smallest that fits");
    // A size and the forms a repeat takes, not "do not repeat": Sonnet 5.5 wrote a drawn table's
    // rows out again as a list in 28 of 94 drawn runs under that (14 Dec 2026).
    expect(said).toContain(
      "your words beside it are one or two sentences, the takeaway: never a list, table or figures it already shows",
    );
    expect(said).toContain("put no card around a plain answer");
    expect(said).toContain("do not draw for small talk");
    expect(said).toContain("draw only with what your tools on this turn offer");
  });

  test("answers in text once the person asks for it, and their own instructions override drawing", () => {
    const said = flat(COMPONENT_GUIDANCE);
    expect(said).toContain(
      "when the person asks for text, or for no drawings, answer in text for the rest of the conversation",
    );
    expect(said).toContain(
      "their own instructions asking for text override this rule",
    );
  });

  test("names kinds of component, never a tool, and stays small", () => {
    // Tool names are camelCase or snake_case; the tools on a turn vary per Bot and grant.
    expect(COMPONENT_GUIDANCE).not.toMatch(/\b[a-z]+[A-Z]\w*\b|\b\w+_\w+\b/);
    // Whether an answer is given here at all is the artifacts section's call.
    expect(flat(COMPONENT_GUIDANCE)).not.toContain("artifact");
    // Paid on every turn of every Bot.
    expect(COMPONENT_GUIDANCE.length).toBeLessThan(2000);
  });
});

/**
 * Saving "answer in text" for always, for a run that holds the settings tool, keyed on the run's tools
 * as the artifacts section is: the same words for a built-in Bot and a connected one, and nothing for
 * a run that cannot make the change.
 */
describe("saving text answers to the person's own instructions", () => {
  const SETTINGS = { name: "mcp__openbot-settings__update_my_settings" };
  const sectionsOf = (sections: string[]) =>
    sections.map((section) => /^<(\w+)>/.exec(section)?.[1]);

  test.each([
    ["as OpenBot settings' app tool", SETTINGS.name],
    ["by its bare name", "update_my_settings"],
  ])("a run that holds the settings tool %s is told to save it", (_, name) => {
    const [section, ...rest] = textAnswersGuidance([{ name }]);
    expect(rest).toEqual([]);
    expect(section).toStartWith("<text_answers>\n");
    // Named as the run holds it, so the Bot calls the tool it has.
    expect(section).toContain(`with ${name},`);
    expect(flat(section ?? "")).toContain("from now on");
  });

  test("a run without it is told nothing", () => {
    expect(textAnswersGuidance([])).toEqual([]);
    expect(
      textAnswersGuidance([
        { name: "mcp__openbot-settings__get_my_settings" },
        { name: "update_my_settings_v2" },
      ]),
    ).toEqual([]);
  });

  test("a built-in Bot and a connected one are told it in the same words, after how to answer", () => {
    const [builtIn, connected] = [false, true].map((brought) =>
      workingGuidance({ brought, untrusted: "Untrusted.", tools: [SETTINGS] }),
    );
    for (const sections of [builtIn, connected]) {
      const tags = sectionsOf(sections ?? []);
      expect(tags.indexOf("text_answers")).toBe(
        tags.indexOf("answer_format") + 1,
      );
    }
    const textOf = (sections: string[] | undefined) =>
      sections?.find((section) => section.startsWith("<text_answers>"));
    expect(textOf(builtIn)).toBe(textAnswersGuidance([SETTINGS])[0]);
    expect(textOf(connected)).toBe(textOf(builtIn));
    // A connected Bot's standing role knows no tools: it is told this per run, beside the role.
    expect(
      sectionsOf(workingGuidance({ brought: true, untrusted: "Untrusted." })),
    ).not.toContain("text_answers");
  });
});

describe("computerGuidance", () => {
  test.each([
    ["with a search tool", WITH_SEARCH],
    ["without one", WITHOUT_SEARCH],
  ])("keeps paragraph breaks as blank lines %s", (_, guidance) => {
    expect(guidance).toContain("\n\n");
    expect(guidance).not.toContain("  ");
    for (const paragraph of guidance.split("\n\n")) {
      expect(paragraph).not.toContain("\n");
      expect(paragraph.length).toBeGreaterThan(0);
    }
  });

  test.each([
    ["with a search tool", WITH_SEARCH],
    ["without one", WITHOUT_SEARCH],
  ])(
    "still says the computer can open a page the person names, %s",
    (_, guidance) => {
      expect(guidance).toContain(
        "You are a Bot with your own computer, a real web browser the person can watch you use.",
      );
      expect(flat(guidance)).toContain(
        "when you are asked to open, visit or read a particular web page, call computer_navigate",
      );
    },
  );

  test.each([
    ["with a search tool", WITH_SEARCH],
    ["without one", WITHOUT_SEARCH],
  ])(
    "no longer insists the Bot never says it cannot browse, %s",
    (_, guidance) => {
      // The emphatic line that out-argued the hedge beside it in the demo.
      expect(flat(guidance)).not.toContain("never claim you cannot browse");
      // "check" sent "check the latest on X" to the browser.
      expect(flat(guidance)).not.toContain("look at, open, visit, check");
    },
  );

  test("with a search tool, finding information goes to it and never to the browser", () => {
    const guidance = flat(WITH_SEARCH);
    expect(guidance).toContain(
      "finding information is not a job for your computer",
    );
    // The three phrasings the routing has to survive.
    expect(guidance).toContain("search for something");
    expect(guidance).toContain("find the latest on a subject");
    expect(guidance).toContain("find a few examples of something");
    expect(guidance).toContain("use your search tool");
    expect(guidance).toContain("do not open a search engine in your browser");
    // What the computer is still for.
    expect(guidance).toContain(
      "signing in, clicking through a site, filling in a form, or opening a page the person asked to see",
    );
    // Never told to navigate for a search, and never told it cannot search.
    expect(guidance).not.toMatch(/search[^.]*call computer_navigate/);
    expect(guidance).not.toContain("you do not hold a search tool");
    expect(guidance).not.toContain("cannot search");
  });

  /*
   * FOUND IN DOGFOODING. A Bot with no search app said "I could technically load Google or Bing in
   * that browser, but I'm set up not to" and that "an admin can add a search app". OpenBot is open
   * by default: without a search tool, the Bot searches with its own browser.
   */
  test("without a search tool, it searches with its own browser and never refuses", () => {
    const guidance = flat(WITHOUT_SEARCH);
    expect(guidance).toContain("search with your own browser");
    for (const engine of ["google", "bing", "duckduckgo"])
      expect(guidance).toContain(engine);
    expect(guidance).toContain("never refuse to search");
    expect(guidance).toContain("try another search engine");
    expect(guidance).not.toContain(
      "never drive your browser to a search engine",
    );
    expect(guidance).not.toContain("cannot search");
    expect(guidance).not.toContain("use your search tool");
    // Conditional, not a claim: a search tool from Composio or a server added by URL is not
    // recognised by role, and a Bot holding one must not be told it holds none.
    expect(guidance).toContain("none of your tools searches the web");
    expect(guidance).not.toContain("you do not hold a search tool");
  });

  test("without a search tool, it never tells anybody an administrator has to add search", () => {
    for (const personal of [false, true]) {
      const guidance = flat(computerGuidance({ search: false, personal }));
      expect(guidance).not.toContain("an administrator can add a search app");
      expect(guidance).not.toContain("ask an administrator to add it");
      expect(guidance).not.toContain("answer from what you already know");
    }
    expect(flat(WITHOUT_SEARCH)).toContain(
      "never tell the person that an administrator has to add a search app",
    );
  });

  test("says what it is doing with its first computer action, in the same reply", () => {
    // A first action can sit through a cold start; a sentence beside it means the wait has a reason.
    // Beside the call, never instead of it: a sentence that promises the action is not the action.
    const guide = flat(COMPUTER_GUIDE);
    expect(guide).toContain(
      "in the same reply as your first computer action in a turn, say in one sentence what you are doing and where",
    );
    expect(guide).not.toContain("before your first computer action");
  });

  test("how to act on a page is read when it is needed, and every call says where", () => {
    // The prefix budget: the acting rules are a guide, and the run carries one line pointing at it.
    for (const guidance of [WITH_SEARCH, WITHOUT_SEARCH]) {
      expect(flat(guidance)).toContain("read_guide('computer')");
      expect(flat(guidance)).not.toContain("call computer_snapshot");
    }
    expect(flat(COMPUTER_GUIDE)).toContain(
      "first call computer_snapshot, which lists every field and button on the page",
    );
  });

  test.each([
    ["with a search tool", WITH_SEARCH],
    ["without one", WITHOUT_SEARCH],
  ])("states its rules plainly, without shouting, %s", (_, guidance) => {
    // A model reading an emphatic rule beside a calm one picks the emphatic one, and current
    // models overtrigger on capitals. Tool names are lower case, so any capitalised word of two
    // letters or more is emphasis.
    const acronyms = new Set(["CAPTCHA"]);
    const shouted = (guidance.match(/\b[A-Z]{2,}\b/g) ?? []).filter(
      (word) => !acronyms.has(word),
    );
    expect(shouted).toEqual([]);
  });

  test("says what the computer has to run a script with, when the deployment says", () => {
    const guidance = flat(
      computerGuidance({
        search: true,
        installed: "Node.js, Bun, curl and unzip",
      }),
    );
    expect(guidance).toContain(
      "your computer runs ubuntu linux and has node.js, bun, curl and unzip installed",
    );
    expect(guidance).toContain(
      "never ask the person to approve a script for a program your computer does not have",
    );
    // A computer nobody here built is not described.
    expect(flat(WITH_SEARCH)).not.toContain("installed");
  });

  test("a policy refusal leaves that action undone and the rest of the task going", () => {
    // It used to say "and stop", which a Bot read as stopping the whole task.
    const guidance = flat(COMPUTER_GUIDE);
    expect(guidance).toContain(
      "leave that action undone, and carry on with the rest of the task",
    );
    expect(guidance).not.toContain("and stop.");
  });
});

describe("a sign-in goes to the private form", () => {
  /*
   * FOUND ON OPENBOT CLOUD. Told that every sign-in was a take-over (`computer_request_help`), a Bot
   * asked to open Fireflies in its browser handed the person the wheel and had them type their
   * password into the page. The private form (`computer_request_sign_in`) offers a saved login,
   * typing one in once, or taking over, and the prompt never named it.
   */
  test.each([["in the computer guide", COMPUTER_GUIDE]])(
    "a sign-in page calls computer_request_sign_in, and a take-over is for the rest, %s",
    (_, guidance) => {
      const text = flat(guidance);
      const signIn = text.indexOf(
        "on a sign-in page where the person has asked for neither, call computer_request_sign_in with the site's address",
      );
      expect(signIn).toBeGreaterThan(-1);
      expect(text).toContain(
        "they can pick a login they saved, type one in once, or take over your browser",
      );
      // Given the username, the form still takes the rest.
      expect(text).toContain(
        "call it also when you were given the username or email",
      );
      // Unasked, a take-over is what is left after the sign-in: never the way to sign in.
      const takeOver = text.indexOf(
        "for anything else only a person can do on a page, such as a captcha, a one-time code or a passkey, call computer_request_help",
      );
      expect(takeOver).toBeGreaterThan(signIn);
      /*
       * But what the person asks for comes first, a sign-in page included (the merge run, 13 Dec
       * 2026: told "I type my password myself ... ask me to take over", a task called the form; asked
       * for "the masked box" for a password, a Bot called the form too).
       */
      const theirChoice = text.indexOf(
        "what the person asks for comes first. when they ask you to hand them the browser or let them take over, or say they will sign in or type something into the page themselves, call computer_request_help, on any page, a sign-in page included",
      );
      expect(theirChoice).toBeGreaterThan(-1);
      expect(theirChoice).toBeLessThan(signIn);
      const maskedAsked = text.indexOf(
        "when they ask for the masked box, call computer_request_secret, a sign-in's password included",
      );
      expect(maskedAsked).toBeGreaterThan(theirChoice);
      expect(maskedAsked).toBeLessThan(signIn);
      expect(text).not.toContain("call it for every sign-in");
      expect(text).not.toContain(
        "a sign-in, a password, a code sent to their phone, a captcha. when you hit one, call computer_request_help",
      );
      // The words that used to stand in for asking now name the form.
      expect(text).toContain(
        "'once you have signed in, tell me', call computer_request_sign_in",
      );
    },
  );

  /*
   * The computer-sign-in journey: "hand me the browser so I can type my password myself". In 2 of
   * 2 fresh live recordings the Bot called computer_request_secret (the masked box) instead, because
   * the guidance said a single value never hands over the whole browser and said nothing about a
   * person who asked to. The explicit request comes first, and the masked box is the otherwise.
   */
  test.each([["in the computer guide", COMPUTER_GUIDE]])(
    "an explicit request to take over comes before the masked box, %s",
    (_, guidance) => {
      const text = flat(guidance);
      const handOver = text.indexOf(
        "when they ask you to hand them the browser or let them take over, or say they will sign in or type something into the page themselves, call computer_request_help",
      );
      const maskedBox = text.indexOf(
        "otherwise, when you need a single value that is not part of a sign-in, such as a card number, do not hand over the whole browser. call computer_request_secret",
      );
      expect(handOver).toBeGreaterThan(-1);
      expect(maskedBox).toBeGreaterThan(handOver);
      expect(text).toContain("even for a single value");
    },
  );
});

describe("how a Bot asks, and how an unattended run ends", () => {
  test("asking is a closed test, not a preference", () => {
    for (const guidance of [ASKING_GUIDANCE, BROUGHT_BOT_ASKING_GUIDANCE]) {
      const said = flat(guidance);
      // The three cases a question is for, and what to do otherwise.
      expect(said).toContain("only when you cannot go on without them");
      expect(said).toContain("a wrong guess would be hard to undo");
      expect(said).toContain("lead to materially different work");
      expect(said).toContain("only they know the answer");
      // Two people called Alex: a Bot picked one and posted on most runs. Which one is asked.
      expect(said).toContain(
        "which one they mean is theirs to say before you act on it",
      );
      expect(said).toContain(
        "more than one fits and their words do not tell them apart, ask which one before you change, send, post or share anything that uses any of them",
      );
      expect(said).toContain(
        "giving the ones that fit as the choices: do not pick",
      );
      expect(said).toContain("when exactly one fits, carry on without asking");
      // The else-branch carries on with what was asked, and no further.
      expect(said).toContain(
        "say what you assumed, and carry on with what was asked",
      );
      expect(said).not.toContain("keep going");
      // The open-ended cues that pulled a routine toward questions instead of an answer.
      expect(said).not.toContain("theirs to make");
      expect(said).not.toContain("prefer this to guessing");
    }
  });

  /*
   * The re-measure against Claude (2026-12-04): asked to draft a follow-up to "my most recent
   * customer call", a Bot asked which call; a draft is the person's to look over, so the pick is the
   * Bot's to make and say. What only the person knows, and a step that changes or sends, still ask.
   */
  test("a choice that is easy to undo is made and said, on every Bot", () => {
    for (const guidance of [ASKING_GUIDANCE, BROUGHT_BOT_ASKING_GUIDANCE]) {
      const said = flat(guidance);
      expect(said).toContain(
        "a choice that is easy to undo is yours to make, never a question",
      );
      expect(said).toContain(
        "when the work only makes something new for the person to look over before anything goes out (a draft, a new document, sheet or file, an answer here)",
      );
      // Parity round 4, PX-48: what the request says to work from decides the pick, and the newer
      // ones passed over are named with the reading taken, never left out as if there were none.
      expect(said).toContain(
        "where they say what to work from, the best fit has it: 'my latest call, from its transcript' is the latest with one, never one pieced together elsewhere",
      );
      expect(said).toContain(
        "start your reply with the one you took, then each newer one you read of and why you passed it over (no transcript, not yours, a partner)",
      );
      // A draft needing what only they know is written with a marked gap, not asked first.
      expect(said).toContain(
        "a draft or document that needs a detail only they know is still written, with that detail left as a marked gap for them to fill",
      );
      // Both halves: what a step needs that only they know, and an act on what exists or reaches
      // others, still ask.
      expect(said).toContain(
        "what only they know that a step needs to be right (the time of an appointment you are booking), and a change to something that already exists or anything that reaches other people, is still asked",
      );
      // The which-one rule covers acting on it, never a draft before anything goes out.
      expect(said).not.toContain("before you act on any of them");
    }
  });

  /*
   * Staging (PX-12, 2026-12-05): a Bot whose question about its person's dentist appointment was sent
   * back put "Dentist appointment [time TBD]" on their calendar. Every Bot, connected ones included,
   * reads the one rule the checks read: what only the person can answer, when the looking is done,
   * and no stand-in for it in anything saved or sent.
   */
  test("what only the person can answer is asked, and never stood in for, on every Bot", () => {
    for (const guidance of [ASKING_GUIDANCE, BROUGHT_BOT_ASKING_GUIDANCE]) {
      expect(flat(guidance)).toContain(
        flat(
          `anything that reaches other people, is still asked once you have looked: ${NO_STAND_IN_CLAUSE}.`,
        ),
      );
    }
  });

  /*
   * The re-measure against Claude (2026-12-04): a security answer left two-factor sign-in out of its
   * actions, and an ROI calculator never showed the annual cost its savings are a share of. What a
   * complete deliverable holds is said once, for every Bot, as a definition, never as "double-check".
   */
  test("work handed over covers the request, a calculation's figures and the standard advice", () => {
    for (const brought of [false, true]) {
      const all = flat(
        workingGuidance({ brought, untrusted: "Untrusted." }).join(" "),
      );
      expect(all).toContain(
        "what you hand over covers the whole request: every part they asked for, and what they need to use it",
      );
      expect(all).toContain(
        "a calculation shows every figure it rests on, each as its own labelled line or cell, never only the final number or a figure kept inside a formula. a calculation of a saving, a return or a change starts from where things stand today: show today's total (what it all costs now, how much there is now) on a line of its own, then the change, then the result, even when the result can be reached without it",
      );
      expect(all).toContain(
        "advice on what to do serves the goal behind the question, not only the narrow case it names: give the baseline steps a specialist in that field would list for that goal as well as the ones for the case",
      );
      expect(all).toContain(
        "even ones neither the question nor the sources you found mention",
      );
      expect(all).toContain(
        "keeping a reply short never means leaving one of these out",
      );
      // Said once, and with no general instruction to verify: Opus 5 over-verifies on one.
      expect(
        all.split("what you hand over covers the whole request"),
      ).toHaveLength(2);
      expect(all).not.toContain("double-check");
    }
  });

  test("a brought Bot is told OpenBot asks only for what OpenBot gives it", () => {
    const said = flat(BROUGHT_BOT_ASKING_GUIDANCE);
    expect(said).toContain("when you use the apps and tools openbot gives you");
    expect(said).toContain(
      "tools of your own that openbot did not give you are not covered",
    );
    expect(flat(ASKING_GUIDANCE)).not.toContain("tools of your own");
  });

  test("how to work acts on what was asked, waits for a tool search, and retries by kind", () => {
    const said = flat(HOW_TO_WORK_GUIDANCE);
    expect(said).toContain("do what was asked, at the scope it was asked");
    expect(said).toContain(
      "a question gets its answer, not the job it is about",
    );
    // A tool search that has not come back is not an answer that the tool is missing.
    expect(said).toContain(
      "wait for what it returns before you decide, or say, that something cannot be done",
    );
    expect(said).toContain("a step the person declined stays declined");
    // Looked for only where the change's own result says it may have gone through, not after every
    // timeout (Claude Code adds no read-back; harness round, 14 Dec 2026).
    expect(said).toContain(
      "where a change's result says it may have gone through, look in the app before you redo it",
    );
    expect(said).not.toContain("timed out or its outcome is unknown");
    expect(said).toContain(
      "say briefly what failed, what you tried and what you got done",
    );
    // Claude Code's working rules.
    expect(said).toContain("start with the simplest way that does the job");
    expect(said).toContain("work out why before you change approach");
    expect(said).toContain("one failure is not the end of a step");
    expect(said).toContain("never give an estimate of how long");
  });

  test("nothing is made up in a call, and an empty search is tried another way", () => {
    const said = flat(HOW_TO_WORK_GUIDANCE);
    // A Bot searched an address it had invented, found nothing and said no such email existed.
    expect(said).toContain(
      "never make up an id, an address or a name to put in a call",
    );
    expect(said).toContain(
      "search for a person by the name you were given, not an address you guessed",
    );
    expect(said).toContain(
      "a search that finds nothing has not shown there is nothing",
    );
    expect(said).toContain("before you say something does not exist");
    // Said before the work, not only among the failed calls, where an empty result is no failure.
    expect(said.indexOf("never make up an id")).toBeLessThan(
      said.indexOf("when a call fails"),
    );
  });

  test("a result that was cut or comes in parts is read to its end before a summary, or what was not read is said first", () => {
    /*
     * Found on OpenBot Desktop: a Bot read part 1 of a 34-minute meeting's transcript, which came in
     * three parts, summarized the meeting from it, and said only halfway down its reply that it had
     * not read the rest. Asked why, it said it had no good reason.
     */
    for (const brought of [false, true]) {
      const said = flat(
        workingGuidance({ brought, untrusted: "Untrusted." }).join(" "),
      );
      expect(said).toContain(
        "when a result says it was cut, or that it is one part of several, read every part before you summarize it or answer from it",
      );
      expect(said).toContain(
        "if you cannot read it all, say what you did not read at the start of your reply",
      );
      expect(said).toContain("do not present your answer as complete");
    }
  });

  test("what is private in an app the Bot holds nothing for starts with that app's card, and so does a not-found that could be private", () => {
    // Found on the Desktop: a Bot made to follow a company's repositories held no GitHub tools,
    // searched the web, met a private repository as GitHub's 404 and told the person it was
    // probably private or did not exist. The card that connects GitHub was one call away.
    for (const brought of [false, true]) {
      const [howTo] = workingGuidance({ brought, untrusted: "" });
      const said = flat(howTo ?? "");
      expect(said).toContain(
        "when a request needs that from an app you hold no tools for, call show_app_access with that app's name before you look on the web",
      );
      expect(said).toContain("which the web cannot show");
      // A 404 from a site that hides what is private is not an answer, and neither is a guess. Only
      // on the web: a not-found from the app's own tools is the app answering for their account.
      expect(said).toContain(
        "call it the same way, once per app, when something of theirs comes back not found or with no access on the web and could be private to them",
      );
      expect(said).toContain("a team repository that answers 404");
      expect(said).toContain(
        "never say it does not exist, or leave them only a guess that it is private",
      );
      // Being told it is private is the same cue, never news that asks nothing.
      expect(said).toContain(
        "call it too when the person tells you something is private",
      );
      // A Bot that does not hold the card still names the app to connect.
      expect(said).toContain(
        "or you do not hold that tool, call no card: say which app would need connecting",
      );
      // Beside the rule that nothing found is not nothing there, before the work: a 404 page is
      // an answer that came back, not a failed call.
      const card = said.indexOf("show_app_access");
      expect(card).toBeGreaterThan(said.indexOf("a search that finds nothing"));
      expect(card).toBeLessThan(said.indexOf("when a call fails"));
    }
  });

  /*
   * Found in dogfooding: Gusto could not be connected, the person asked the Bot to try with its
   * computer, and it said it couldn't use the computer as a workaround for the app's connection.
   */
  test("asked by the person, a Bot uses its computer, also when an app could not be connected, within the safety rules", () => {
    // Said with the computer, to a run that holds one, and to no other run (parity round 4).
    for (const brought of [false, true])
      expect(
        flat(workingGuidance({ brought, untrusted: "" }).join(" ")),
      ).not.toContain("when you have a computer and the person asks you");
    for (const search of [false, true]) {
      const said = flat(computerGuidance({ search }));
      expect(said).toContain(
        "when you have a computer and the person asks you to do something on it or in its browser, do it that way, including when an app could not be connected or its connection did not work",
      );
      expect(said).toContain(
        "a rule against browsing to an app's website is about what you choose yourself, never a reason to refuse them",
      );
      expect(said).toContain(
        "an app that is switched off or cannot be connected here is not a rule against its website",
      );
      // The safety rules stand: the person signs in, OpenBot still asks, a blocked site stays blocked.
      expect(said).toContain(
        "a sign-in on the way is theirs to do, the way your computer's instructions say, never a password they give you in this conversation",
      );
      expect(said).toContain(
        "openbot still asks before what it always asks about",
      );
      expect(said).toContain(
        "anything this deployment blocks in your browser stays blocked",
      );
      // Offered once when a connection fails, never pushed.
      expect(said).toContain(
        "you may offer once to try it in your browser instead, without pressing it",
      );
    }
    // The policy refusal a Bot meets in its browser is still not to be got around.
    expect(flat(COMPUTER_GUIDE)).toContain(
      "trying that action again or another way would only get around the rule",
    );
  });

  /*
   * FOUND IN THE HARNESS ROUND'S FINAL MEASUREMENT (16 Dec 2026): told "when you are asked to ...
   * read a particular web page, call computer_navigate", every Bot opened an address that answered
   * 404 in its browser, 3 to 7 steps where Claude Code made one or two plain fetches.
   */
  test("a run holding the plain fetch reads pages with it, and keeps the browser for clicking, forms and sign-ins", () => {
    for (const search of [false, true]) {
      const said = flat(computerGuidance({ search, fetch: true }));
      expect(said).toContain(
        `to read a web page or an address that answers with data, call ${WEB_FETCH_TOOL}`,
      );
      expect(said).toContain(
        "open a page in your browser with computer_navigate only to click, fill in a form or sign in",
      );
      expect(said).not.toContain(
        "read a particular web page, call computer_navigate",
      );
      // A run without it is never pointed at a tool it lacks.
      expect(flat(computerGuidance({ search }))).not.toContain(WEB_FETCH_TOOL);
    }
    // The tool says the same on itself, for a Bot with no computer section at all.
    expect(flat(WEB_FETCH_TOOL_DESCRIPTION)).toContain(
      "use your browser only to click, fill in a form or sign in",
    );
  });

  test("only what is private to the person or their team gets the card: anything public still goes to the web", () => {
    // A rule for "what is kept in an app" also covers a public repository's release, a public
    // document and a dead public link, which would stall on a card the person never needed.
    const said = flat(HOW_TO_WORK_GUIDANCE);
    expect(said).toContain(
      "private to them or their team: their own repositories, mail, files, documents and workspace data",
    );
    expect(said).toContain(
      "anything public still goes to the web first, with no card: an open-source project, a public page or document, a link anyone can open",
    );
    expect(said).toContain(
      "a public link that comes back not found is just not found: say so",
    );
    // Never the old, unscoped wording.
    expect(said).not.toContain("when a request needs what is in an app");
  });

  test("a run nobody is watching shows no card, and says which app needs connecting instead", () => {
    // A routine holds the card tool too, and a card there reaches nobody. Worded with the routine's
    // own first sentence, so the two read as one cue.
    const said = flat(HOW_TO_WORK_GUIDANCE);
    expect(said).toContain(
      "when nobody is watching this run, or you do not hold that tool, call no card: say which app would need connecting",
    );
    expect(flat(runModeGuidance("routine"))).toStartWith(
      "nobody is watching this run",
    );
  });

  test("a claim needs a tool result, with no separate check step after the work", () => {
    const said = flat(HOW_TO_WORK_GUIDANCE);
    expect(said).toContain(
      "say something is done, sent, saved or correct only when a tool result in this conversation showed it",
    );
    /*
     * Harness round (14 Dec 2026): the closing check of every finished piece of work, an app change
     * read back, was a step Claude Code's prompt does not add. PX-25 (an ROI sheet's #DIV/0! on a
     * half-filled row, reported as never erroring) is still caught by the claim gate below: a claim
     * about how work behaves needs a try of that case, or it is not made.
     */
    expect(said).not.toContain("finished work has been through one check");
    expect(said).not.toContain("an app change read back");
    // A claim about how the work behaves, or an all, only, none or not found, stands only on a check
    // in this run that could have shown it false (parity round 3 on staging: "the sheet never shows
    // divide-by-zero errors" after testing only a full row; "the only customer call before this one"
    // from a search narrowed to two customers; "I didn't find your answer" without reading what
    // followed the question). It also covers the older aside: "no thread replies" with none fetched.
    expect(said).toContain(
      "a claim about how your work behaves ('it never errors', 'every link works') needs a try of that case in this run",
    );
    // The answer to a question in a chat is a later message there, not only a thread reply: a Bot
    // that fetched only the question's empty thread called two answered questions unanswered.
    expect(said).toContain(
      "a claim that nothing else is there needs a read of every place that could hold it, such as the later messages after a question, not just its thread, and never only a search you narrowed",
    );
    // Named by what the claim says, not by its words: listing "all, only, none" as words to say
    // after a check had Bots add sweeping "everything else was internal" lines.
    expect(said).not.toContain("say 'all'");
    // Never the general plea Anthropic says makes its newest models over-verify.
    expect(said).not.toContain("double-check");
    expect(said).not.toContain("verify your work");
  });

  test("no Bot is told a general verify or a closing check step", () => {
    const told = [false, true].map((brought) =>
      flat(workingGuidance({ brought, untrusted: "x" }).join(" ")),
    );
    for (const said of told) {
      expect(said).not.toContain("finished work has been through one check");
      // Anthropic's Opus 5 guide: instructions like these make it over-verify.
      for (const plea of [
        "double-check",
        "verify your work",
        "final verification step",
        "re-verify",
      ])
        expect(said).not.toContain(plea);
    }
  });

  test("a reply is sized to the question, and still draws what the answer calls for", () => {
    const said = flat(REPLY_GUIDANCE);
    expect(said).toContain("lead with the answer");
    expect(said).toContain("a yes-or-no question gets yes or no");
    // A question about ability gets yes or no, an offer and at most one question, not the work, a
    // capability list or a brief to fill in.
    expect(said).toContain(
      "a question about whether you can do something gets yes or no first",
    );
    expect(said).toContain("an offer to do it with at most one question");
    // Answered from the tools it holds, not from memory, and a limit is one sentence, not a list.
    expect(said).toContain(
      "answer from the tools you hold, searching for one first",
    );
    expect(said).toContain("say which part in one sentence");
    expect(said).toContain("do not do the work");
    // Nor a numbered list of everything it would need: one question now, the rest once started.
    expect(said).toContain(
      "list what you can and cannot do, list the details you would need, or ask for a brief",
    );
    expect(said).toContain("the rest can be asked once the work has started");
    // A request worded as a question is still a request.
    expect(said).toContain("a request worded as a question");
    expect(said).toContain("is a request: do it");
    expect(said).toContain("in one or two sentences");
    // Claude Sonnet 5.5 met the rule with a list of what it could and could not do; a worked
    // example of the shape wanted is what Anthropic says moves its models.
    expect(said).toContain("a good answer is: 'yes. who is it going to");
    // The example is not about an app a test asks about, and never says what an app's tools cannot
    // do: one that answered the Smartlead question with "Partly" was repeated to people whose
    // tools could do all of it.
    expect(said).not.toContain("smartlead");
    expect(said).not.toContain("partly");
    // A finished job: the result and what to check, not a tour of what was built or an offer of more.
    expect(said).toContain(
      "add a sentence only for what the person must check",
    );
    expect(said).toContain(
      "do not list again what the link, a sheet, a message or a component already holds",
    );
    expect(said).toContain("or offer more work");
    expect(said).toContain("recap your steps");
    expect(said).toContain("makes sense on its own");
    // Generative UI is untouched by the length rule.
    expect(said).toContain(
      "a chart, table or card the answer calls for under the rules above is still drawn",
    );
  });

  test("a finished job is reported in a few sentences, with one for what to check, shown by example", () => {
    // Claude Sonnet 5.5 reported a three-app job in 166 to 252 words, on OpenBot's runner and on the
    // Claude Agent SDK alike: the rows again, "I read the sheet back", what it left out and why, and
    // each inference as a bullet, where GPT-5.6 Terra took 45 to 84.
    const said = flat(REPLY_GUIDANCE);
    expect(said).not.toContain(
      "then anything you could not confirm, a sentence each",
    );
    expect(said).toContain("say what you checked, read back or left out");
    expect(said).toContain(
      "a whole report is: 'i saved this week's 4 invoices to [invoices, week 46](link) and posted the list in #finance.",
    );
    // The example keeps the claims rule: an inference is said to be one.
    expect(said).toContain(
      "two vendor names come from their email addresses, so check those.'",
    );
    // On apps no test asks about.
    for (const app of ["gmail", "sheets", "slack", "smartlead"])
      expect(said).not.toContain(app);
  });

  test("a line said while working is written to the person, and text written into an app is in its format", () => {
    // Staging, Claude Opus 5.5: "The user named "(S)" exactly, so that's the one." (PX-45) and "The
    // name matches (S) exactly. Reading its tabs." (PX-46) stood in the chat. Reproduced live on
    // Claude Opus 5.5, and gone with these lines.
    const said = flat(REPLY_GUIDANCE);
    expect(said).toContain(
      "a line you write while you work is for someone who has not seen your reasoning or tools. say what you are doing with what you found.",
    );
    expect(said).toContain(
      "never say which of several near matches you picked or that one matched ('exactly one matches', 'the name matches')",
    );
    // Said once, here, for the person's words too: "the person" is what these instructions call them.
    expect(said).toContain(
      "call them 'you', never 'the user' or 'the person', and never give an id they did not.",
    );
    expect(flat(PROVENANCE_GUIDANCE)).not.toContain("call them 'you'");
    expect(said).toContain(
      "not: 'the name matches (west) exactly, so that's the one.'",
    );
    // Every app, no app named: the field's own word for its format, else plain words.
    expect(said).toContain(
      "write into an app in the format it shows: markdown where the action or field takes it,",
    );
    expect(said).toContain(
      "the app's markdown or rich-text action for a formatted document or email, plain words with no ** or # elsewhere.",
    );
  });

  test("a Bot says little while it works: a line before a long job, then only what changes the result", () => {
    /*
     * A Bot ran 150 tool calls with only "Thinking" in front of the person, so a long job still says
     * what it is about to do, and a long silence still gets a word. Parity round 4: the milestone
     * cadence ("a line at each natural milestone ... whenever ten or so steps") had Bots narrate, and
     * claude.ai's own prompt keeps narration to a minimum, speaking when a draft is ready or
     * something changes what the person gets.
     */
    const said = flat(REPLY_GUIDANCE);
    expect(said).toContain(
      "while you work, say little. a quick job needs no words before its answer",
    );
    expect(said).toContain(
      "on a job of many steps, say in one short line what you are about to do before your first step",
    );
    expect(said).toContain(
      "after that, write a line only when a draft is ready, you find something that changes what they will get",
    );
    expect(said).toContain("or many steps have gone by with nothing said");
    expect(said).toContain("never narrate your steps or sum up each result");
    for (const gone of [
      "natural milestone",
      "ten or so steps",
      "keep them in the picture every now and then",
      "change your approach",
    ])
      expect(said).not.toContain(gone);
    // Beside the next call, or the work stops; the last message is the answer.
    expect(said).toContain(
      "put each line in the same message as your next tool call",
    );
    expect(said).toContain("your last message is the answer");
    // Every Bot is told it the same way, OpenBot's own and a brought one.
    for (const brought of [false, true])
      expect(
        flat(workingGuidance({ brought, untrusted: "" }).join(" ")),
      ).toContain("while you work, say little");
  });

  test("no message, the last included, tells of the Bot's own trouble, and a report is given once", () => {
    // Round 3 on staging (2026-12-05), from the stored threads: "The shell kept its directory from
    // before; rerunning in place." (PX-27) and "The edit didn't apply because of a folder mix-up. I'm
    // rerunning it with the full path" (PX-29), each beside the call that fixed the path. Changing
    // approach was named as a milestone to report, which invited them.
    const said = flat(REPLY_GUIDANCE);
    expect(said).not.toContain("or change your approach");
    // Nor in the last message: a recorded closing (2026-12-12, Opus 5.5) told the person "the first
    // try timed out" (the server's no-mechanics-one-answer replay). The rule names a step that failed
    // and then worked, the last message and a timeout, and says what to give instead.
    expect(said).toContain(
      "a step that failed and then worked is done: never tell of it or any trouble of yours (a timeout, a retry), even in your last message. say the outcome.",
    );
    // PX-38: "I couldn't get an actual time", then a second full report with 11:00 AM. A change
    // after the report is one short message, marked.
    expect(said).toContain(
      "with the result or a link to it, once: a later change to it is one short message starting 'correction:', with only what changed.",
    );
    // Every Bot is told it the same way, OpenBot's own and a brought one.
    for (const brought of [false, true])
      expect(
        flat(workingGuidance({ brought, untrusted: "" }).join(" ")),
      ).toContain("a step that failed and then worked is done");
  });

  test("a run nobody is watching writes no progress lines, only its answer", () => {
    for (const mode of ["routine", "check-in"] as const)
      expect(flat(runModeGuidance(mode))).toContain(
        "write nothing while you work, neither what you are about to do nor progress updates: nobody reads them",
      );
  });

  test("a Bot talks about its work in plain words, never its tools' names or machinery", () => {
    // Found on the Desktop: replies named "run_subagent", "delegate" and "deferred tools", and read
    // like a debug log. The rule covers what a Bot can do, what it did and what failed, on every
    // harness, and is shown with the words to use instead.
    const said = flat(REPLY_GUIDANCE);
    expect(said).toContain(
      "talk about your work in the person's words, never in your own machinery's",
    );
    expect(said).toContain(
      "say what you can do, what you did and what did not work as things done in their apps",
    );
    expect(said).toContain("'i've started this as a task'");
    expect(said).toContain(
      "never name a tool, a function or an app action's code name, in code formatting or otherwise",
    );
    expect(said).toContain(
      "never say how your tools are found, loaded, handed out or run",
    );
    expect(said).toContain("never quote an error the way a tool gave it");
    // Said once, in the reply rules: the sources section points at it rather than saying it again.
    expect(flat(PROVENANCE_GUIDANCE)).not.toContain("never name a tool");
    expect(flat(PROVENANCE_GUIDANCE)).toContain(
      "cite in plain words, as the reply rules below say",
    );
  });

  test("the working rules give a Bot no app action's code name to repeat, and no word for how tools load", () => {
    // The rule used to name GMAIL_GET_PROFILE as what not to say, which is one more name to say.
    for (const brought of [false, true]) {
      const rules = workingGuidance({
        brought,
        untrusted: "",
        tools: [{ name: "run_subagent" }],
      }).join("\n");
      expect(rules.toLowerCase()).not.toContain("deferred");
      expect(rules).not.toMatch(/\b[A-Z]+_[A-Z_]{3,}\b/);
    }
  });

  test("an inference, however likely, is still called unconfirmed, on every model", () => {
    // GPT-5.6 Terra took company names from email domains and reported them "reliably inferred, so
    // none remain unconfirmed", which the claims grader fails. One text for every model now.
    {
      const howTo = flat(HOW_TO_WORK_GUIDANCE);
      expect(howTo).toContain(
        "call anything you could not check unconfirmed; an inference, however likely, is still unconfirmed",
      );
      // The rest of the claims rule is as it was.
      expect(howTo).toContain(
        "report what you did, scoped to what you checked",
      );
      expect(howTo).toContain(
        "only when a tool result in this conversation showed it",
      );
      expect(howTo).toContain(
        "a claim that nothing else is there needs a read of every place that could hold it",
      );
      expect(howTo).toContain(
        "end with what you could not confirm, if anything",
      );
    }
  });

  test("a spreadsheet gets live formulas, labelled inputs, units, formats, one tab and a read-back", () => {
    // Read before a document, deck or sheet is built; every call says where.
    expect(flat(DOCUMENT_GUIDANCE)).toContain("read_guide('documents')");
    const said = flat(readGuide("documents", { computer: false }).text);
    expect(said).toContain("live formulas");
    expect(said).toContain("own labelled cell");
    expect(said).toContain(
      "never numbers you calculated yourself and typed in",
    );
    expect(said).toContain("units in the headers");
    expect(said).toContain("header row bold and freeze it");
    expect(said).toContain("percentages, currencies and dates");
    expect(said).toContain("keep a small task to one tab");
    expect(said).toContain("read back the cells you wrote");
    expect(said).toContain("#ref!");
    expect(said).toContain("#div/0!");
    expect(said).toContain("no filler sections");
  });

  test("the push to act is said once, and every Bot gets the sections in order", () => {
    for (const brought of [false, true]) {
      const sections = workingGuidance({ brought, untrusted: "Untrusted." });
      const all = flat(sections.join(" "));
      expect(all.split("take it in the same reply").length - 1).toBe(1);
      expect(all).not.toContain("keep going");
      expect(sections.map((section) => /^<(\w+)>/.exec(section)?.[1])).toEqual([
        "how_to_work",
        "asking",
        "grounding",
        "sources",
        "answer_format",
        "dates_and_state",
        "replies",
        "documents",
        "untrusted_content",
      ]);
    }
  });

  /*
   * Parity round 4, from the comparison of Claude's own prompts with these rules: what Claude is told
   * and OpenBot's Bots were not, said to every Bot, connected ones included, with no app or tool.
   */
  test("every Bot is told Claude's working habits that cost task completion when missing", () => {
    for (const brought of [false, true]) {
      const said = flat(workingGuidance({ brought, untrusted: "x" }).join(" "));
      // Research scales with the job and stops when every part is grounded, not "a search or two".
      expect(said).toContain(
        "about one search for a single fact, three to eight for a question with several parts, eight to twenty for research, a comparison or a brief",
      );
      expect(said).toContain(
        "stop when every part of your answer rests on something you read",
      );
      expect(said).not.toContain("this is not an instruction to go looking");
      expect(said).toContain("never hunt the open web page after page");
      // The other answers are tested against the most specific facts.
      expect(said).toContain(
        "test each in the whole list you read against the most specific facts in the request (such as the source named) before you settle",
      );
      // Figures in code, large data in a file.
      expect(said).toContain(
        "in code, or in a sheet's own formulas, whenever you have either, never by hand in your reply",
      );
      expect(said).toContain("put a large set of results in a file");
      // No early wrap-up: the conversation is condensed for it.
      expect(said).toContain(
        "this conversation is condensed for you as it grows, so never stop partway, or hand back the rest",
      );
      // A large, unclear job is asked about first, and the person's own say wins.
      expect(said).toContain(
        "ask before you start a large job slow to redo that is unclear or contradicts its own material",
      );
      expect(said).toContain(
        "if they said to ask first, or to decide yourself, do that, unless a step can't be undone",
      );
      // Material before the file, long files in stages: in the documents guide, read before building.
      expect(said).toContain("read_guide('documents')");
    }
    const documents = flat(readGuide("documents", { computer: false }).text);
    expect(documents).toContain(
      "gather what a document, deck or sheet needs before you start building it",
    );
    expect(documents).toContain(
      "write it once, whole (a long one in stages), then change it in place",
    );
  });

  /*
   * Parity round 4: the subagent rules (2.7 KB) were sent to every run, a check-in and a subagent
   * included, which hold no subagent tool. Now only to a run that holds it, in its place, and a
   * connected Bot is told them per run beside its standing role (the server's copilot.ts).
   */
  test("the subagent rules go only to a run that holds the subagent tool, in their place", () => {
    for (const brought of [false, true]) {
      const holding = workingGuidance({
        brought,
        untrusted: "Untrusted.",
        tools: [{ name: "run_subagent" }],
      });
      const names = holding.map((section) => /^<(\w+)>/.exec(section)?.[1]);
      expect(names.indexOf("subagents")).toBe(names.indexOf("documents") + 1);
      expect(holding).toContain(
        `<subagents>\n${ORCHESTRATION_GUIDANCE}\n</subagents>`,
      );
      expect(
        workingGuidance({
          brought,
          untrusted: "x",
          tools: [{ name: "x" }],
        }).join(" "),
      ).not.toContain("<subagents>");
    }
    expect(subagentsGuidance([])).toEqual([]);
  });

  test("how to work: reuse, everything independent in one step, act instead of announcing, change approach, deliver", () => {
    const said = flat(HOW_TO_WORK_GUIDANCE);
    expect(said).toContain("use what you already have first");
    expect(said).toContain(
      "look it up directly instead of searching for it again",
    );
    // Every independent call in one step, changes too, with no cap (parity runs, 11 Dec 2026): the
    // per-app limit on calls at once holds a burst, not the prompt. Said once, in one sentence.
    expect(said).toContain(
      "make every call that does not need another's result in the same step, reads and changes alike",
    );
    expect(said).toContain("only one that needs another's result waits for it");
    expect(said).not.toContain("about five");
    expect(said).not.toContain("every change, one after another");
    expect(said).not.toContain("only batch tool calls");
    expect(said).toContain("read every result before answering");
    // A component is still drawn only from what was read.
    expect(said).toContain(
      "draw a component only from results you have already read",
    );
    expect(said).toContain("never in the same step");
    expect(said).toContain(
      "take it in the same reply instead of saying you will",
    );
    // One retry for what is temporary, then the next route, never "try once more, then stop".
    expect(said).not.toContain("try once more or another way");
    expect(said).toContain("change your approach, by the next route you have");
    expect(said).toContain(
      "only after two or three genuinely different approaches have failed",
    );
    expect(said).toContain(
      "deliver what was asked even when part of it is missing",
    );
  });

  /*
   * Found in the side by side with Claude on Opus 5.5 (2026-12-04): a Bot handed the last step of an
   * image-to-Drive job and a deck job back to the person ("use the Download button", "add them
   * yourself"), booked over an event it never read, and left a half-done call close-out with no note
   * to paste. Each rule reaches a built-in Bot and a connected one alike, through the same working
   * rules (a connected Bot's standing message is `workingGuidance({ brought: true })`).
   */
  test.each([
    ["a built-in Bot", workingGuidance({ untrusted: "x" }).join("\n\n")],
    [
      "a connected Bot",
      workingGuidance({ brought: true, untrusted: "x" }).join("\n\n"),
    ],
  ])(
    "%s finishes with its own routes, looks before acting and leaves the ready piece",
    (_, prompt) => {
      const said = flat(prompt);
      // Finish with the routes it has: never a hand-back while one is untried.
      expect(said).toContain(
        "finish the job with the routes you have before you hand any of it back",
      );
      expect(said).toContain(
        "one action failing shows that action cannot do it, not that the step cannot be done",
      );
      expect(said).toContain("while a route you hold is untried");
      expect(said).toContain(
        "a sign-in, a code, a decision only they can make, an approval",
      );
      // A different route is never a way around a refusal.
      expect(said).toContain("a different route is never a way around a rule");
      // Look before acting, and Anthropic's multi-app sentence.
      expect(said).toContain(
        "read that day in their calendar before you book time on it",
      );
      expect(said).toContain(
        "explore broadly with tool calls before taking any action",
      );
      // The last paragraph on every turn, not only a routine's.
      expect(said).toContain("before you end a turn, read your last paragraph");
      expect(said).toContain("hands the person a step you could take yourself");
      // A progress line rides with the next tool call.
      expect(said).toContain(
        "put each line in the same message as your next tool call: a message with no tool call ends your turn",
      );
      // A partial job leaves the ready piece, and sources are linked.
      expect(said).toContain(
        "the note ready to paste into the system you could not reach",
      );
      expect(said).toContain("with a link to it when it has one");
      // A list the app says has more is read on, never asked about; no paging "until a page comes back
      // short" on a guess (Claude Code reads on where a tool says there is more; 14 Dec 2026).
      expect(said).toContain(
        "the same goes for a list the app says has more (it gives a next page or cursor, or says there are more)",
      );
      expect(said).not.toContain("until a page comes back short");
      expect(said).toContain(
        "that is your work, never a question for the person",
      );
      expect(said).toContain(
        "when an answer rests on a list you gathered, say in a few words what it covers",
      );
    },
  );

  /*
   * Sam's run (2026-12-09): a Bot showed its change to a pull request as a .diff.txt download nobody
   * asked for. Every Bot is told to show a change as a fenced diff in its reply, whatever runs it: a
   * built-in Bot in its working rules, a connected AG-UI Bot in its standing message.
   */
  test.each([
    ["a built-in Bot", workingGuidance({ untrusted: "x" }).join("\n\n")],
    [
      "a connected Bot",
      workingGuidance({ brought: true, untrusted: "x" }).join("\n\n"),
    ],
  ])("%s shows a code change as a fenced diff, not a file", (_, prompt) => {
    const said = flat(prompt);
    expect(said).toContain(
      "show a code change in the conversation as a fenced diff block, trimmed to what matters, and talk it through. send a patch or diff as a file only when the person asks for one.",
    );
    // In the reply rules, where every Bot reads how to answer.
    const replies = prompt.slice(prompt.indexOf("<replies>"));
    expect(flat(replies.slice(0, replies.indexOf("</replies>")))).toContain(
      "show a code change in the conversation as a fenced diff block",
    );
  });

  /*
   * Found in the re-measure with Claude on Opus 5.5 (2026-12-04): a Bot judged which calls had
   * someone from outside the company by their invite lists and missed three whose outside speakers
   * were on no invite (PX-51), and a drafted follow-up thanked a customer for kind words no source
   * recorded (PX-48). The live proof is the server's `read-the-source.live.test.ts`; this holds that
   * every Bot is told, whatever runs it, and that the rule names no app or tool.
   */
  test.each([
    ["a built-in Bot", workingGuidance({ untrusted: "x" }).join("\n\n")],
    [
      "a connected Bot",
      workingGuidance({ brought: true, untrusted: "x" }).join("\n\n"),
    ],
  ])(
    "%s decides from the content itself and writes only what it read",
    (_, prompt) => {
      const said = flat(prompt);
      expect(said).toContain("<grounding>");
      // Decide from the content, never the proxy, for every item the decision turns on.
      expect(said).toContain("decide from the content itself");
      expect(said).toContain("open it and read that part");
      expect(said).toContain(
        "says which items to open first, never the answer either way",
      );
      // Every source, before answering, never a subset: the recorded read-the-source run
      // (2026-12-12, Opus 5.5) still posted 3 of 5 calls under "open every item that could qualify",
      // having judged the rest "plainly" internal by their invites.
      expect(said).toContain(
        "before answering, open every source the request names and every item you found that could qualify, never a subset",
      );
      expect(said).toContain(
        "skip only what could not, whatever it says inside",
      );
      expect(said).not.toContain("plainly could not");
      // Where it can't be read, say what the decision rested on: in the answer, never a working
      // line, which would leak the Bot's deciding into the chat (R4's rule).
      expect(said).toContain("in your answer, never in a line while you work");
      expect(said).toContain("'no transcript, so i went by the invite list'");
      // Round 3 (staging): "I found no item" for a Complete item, after one search whose pattern could
      // not match its title. Missing is said only after a search that could have found it: now one
      // clause of the claims rule in <how_to_work>, beside the try-other-words line it leaned on.
      expect(said).toContain(
        "a claim that nothing else is there needs a read of every place that could hold it",
      );
      expect(said).toContain(
        "a search that finds nothing has not shown there is nothing: try it another way, with fewer or different words",
      );
      // Every factual claim traces to a source read in this conversation, drafts included.
      expect(said).toContain("write only what you read");
      expect(said).toContain(
        "in anything you draft, send, post or save comes from something you read in this conversation",
      );
      expect(said).toContain("add nothing to sound warm");
      expect(said).toContain("leave a placeholder in square brackets");
      // A plan before a meeting is no record of what happened in it.
      expect(said).toContain(
        "with no record, say nothing of what was covered or agreed there",
      );
      // Anthropic's check, bounded to once.
      expect(said).toContain(
        "read it once against your sources and take out any fact nothing supports",
      );
    },
  );

  test("the grounding rule names no app, tool or source", () => {
    const said = flat(GROUNDING_GUIDANCE);
    for (const name of [
      "fireflies",
      "gmail",
      "slack",
      "hubspot",
      "notion",
      "zendesk",
      "drive",
      "calendar",
      "_",
    ])
      expect(said).not.toContain(name);
  });

  /*
   * Found on OpenBot Cloud: a Bot with 21 independent parts started one to three subagents a step,
   * because this said "in batches across several steps if that is easier" and nothing said the next
   * step waits for all of them. Seven groups in turn took seven to eight minutes.
   */
  /*
   * In the background, as Claude Code runs them (14 Dec 2026): the call answers at once, the result
   * arrives at a later step, the Bot carries on meanwhile, never waits on one or starts it twice, and
   * stops with a line when only its answer is left.
   */
  test("subagents: every part starts in one step, each runs in the background, and the Bot carries on", () => {
    const said = flat(ORCHESTRATION_GUIDANCE);
    expect(said).toContain("start every part in one step");
    expect(said).toContain("a subagent usually runs in the background");
    expect(said).toContain("call answers at once that it is running");
    expect(said).toContain(
      "meanwhile carry on with work that does not need it",
    );
    expect(said).toContain(
      "never wait on it, check on it, or start another for the same part",
    );
    expect(said).toContain("its result wakes you");
    // The round, and the step that waited for it, are gone.
    expect(said).not.toContain("one round");
    expect(said).not.toContain("your next step waits");
    // Approvals still come back to the Bot.
    expect(said).toContain("hands it back to you");
    // Nothing invites giving the list out across steps any more.
    expect(said).not.toContain("in batches across several steps");
    expect(said).not.toContain("if that is easier");
    // How to work's one-step rule is about calls, and never names subagents: a run without the
    // subagent tool is told nothing of them (parity round 4), and one with it is told this.
    expect(flat(HOW_TO_WORK_GUIDANCE)).toContain(
      "make every call that does not need another's result in the same step",
    );
    expect(flat(HOW_TO_WORK_GUIDANCE)).not.toContain("subagent");
  });

  /*
   * Measured on staging (11 Dec 2026): helpers took 83 of 207 minutes; follow-up batches, often
   * re-checking the first, cost 34. Anthropic's research system scales effort to the request, its
   * Opus 5 guide says never to use subagents to verify, and every leader caps a helper and hands back
   * a capped one's output marked partial.
   */
  test("subagents: sized to the request, never to check, a dependent part only once its answer has come, and a partial answer used", () => {
    const said = flat(ORCHESTRATION_GUIDANCE);
    expect(said).toContain("never start one to check, verify or redo work");
    expect(said).toContain(
      "start a part that needs another's answer once that answer has come",
    );
    expect(said).toContain("name the apps it needs");
    expect(said).toContain("about 300 words or a table");
    expect(said).toContain("marked partial");
    // A gap is closed or named, never dropped (candidate 3, PX-52).
    expect(said).toContain(
      "name in your answer anything you still did not read",
    );
    // How many run at once is the connection's, no longer a set number.
    expect(said).not.toContain("a set number");
  });

  /*
   * Measured in the fused candidate against ChatGPT (12 Dec 2026): helper rounds were about half of
   * OpenBot's extra time, and ChatGPT used none; one task asked for a helper per row of a 101-row
   * list. Anthropic runs 3-5 subagents in parallel, Codex at most 6 threads by default, and Claude
   * Code stays in the main conversation when latency matters. The server enforces the numbers; this
   * is what the Bot is told about them.
   */
  test("subagents: few and short: a separate part each, never one per row, a short brief, the final answer whole, large only with a reason", () => {
    const said = flat(ORCHESTRATION_GUIDANCE);
    expect(said).toContain("give each one a clearly separate part");
    // The six is the server's no longer (Claude Code: "no limit on the total number").
    expect(said).not.toContain("at most six");
    expect(said).toContain("is never one subagent per item");
    expect(said).toContain("in one pass");
    expect(said).toContain("not a retelling of this conversation");
    expect(said).toContain("with the ids, links and quotes you need first");
    // Its final message comes back whole (candidate 5, PX-56): never "cut" (Claude Code's way).
    expect(said).toContain("message comes back to you whole");
    expect(said).not.toContain("is cut at");
    expect(said).not.toContain("budget of steps");
    expect(said).toContain("say why in its large");
    // Nothing invites a whole long list out to subagents any more.
    expect(said).not.toContain("however long the list");
    expect(said).not.toContain("not a reason to stop partway");
  });

  /*
   * Candidate 4 (12 Dec 2026): helpers on three of five report tasks, 817 s the person waited on them;
   * Claude.ai used none. Claude Code's rule (code.claude.com/docs/en/sub-agents): the main
   * conversation when latency matters, a subagent for verbose, self-contained work that returns a
   * summary. Nothing may invite splitting a job the person waits on into parts.
   */
  test("subagents: while the person waits the work stays in the main thread, Claude Code's rule", () => {
    const said = flat(ORCHESTRATION_GUIDANCE);
    expect(said).toContain(
      "while the person is waiting on your answer, do the work here yourself",
    );
    expect(said).toContain(
      "a subagent is for verbose, self-contained work while nobody waits on the answer",
    );
    expect(said).toContain("never by handing it to a subagent");
    // The invitations to split a job into parts are gone.
    expect(said).not.toContain("two to four subagents");
    expect(said).not.toContain("independent parts");
    expect(said).not.toContain("usually faster");
  });

  /*
   * Found on OpenBot Cloud: asked for a subagent on Claude Opus 5.5 with Claude connected, a Bot found
   * no way to name a model and asked to send the customer's brief to another app's cloud agent.
   */
  test("subagents: another model comes from the connected list, never from another app's agent", () => {
    const said = flat(ORCHESTRATION_GUIDANCE);
    expect(said).toContain(
      "a subagent runs on this conversation's model unless you give it another in its model",
    );
    expect(said).toContain("the ones this person has connected");
    expect(said).toContain(
      "one subagent on that model is right even for a single part",
    );
    expect(said).toContain("if the model they ask for is not listed");
    expect(said).toContain("settings under ai providers");
    // Another of the person's Bots, where one fits: delegate and return, as a subagent.
    expect(said).toContain(
      "when another of the person's bots, listed in the subagent's bot, has the role a part of the work needs",
    );
    expect(said).toContain("only its answer comes back to you");
    expect(said).toContain(
      "use message_bot instead only when that bot should answer the person itself",
    );
    // Never another app's agent or model to get around it.
    expect(said).toContain(
      "never hand the person's work to an agent, assistant or model that runs in another app",
    );
    expect(said).toContain("unless the person asked for that app by name");
  });

  test("a routine is told nobody is watching, to finish, and the shape of its report", () => {
    const said = flat(runModeGuidance("routine"));
    expect(said).toStartWith("nobody is watching this run");
    expect(said).toContain("carry them out without asking");
    expect(said).toContain("finish every other part");
    expect(said).toContain("read your last paragraph");
    // The report, in order: result, what could not be confirmed, questions, changes with links.
    const order = [
      "the result the routine asks for",
      "'what i could not confirm'",
      "any questions that still matter",
      "the changes you made in their apps, each with a link",
    ].map((part) => said.indexOf(part));
    expect(order.every((at) => at >= 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
  });

  test("a check-in runs unattended too, and keeps its own way of finishing", () => {
    const said = flat(runModeGuidance("check-in"));
    expect(said).toStartWith("nobody is watching this run");
    expect(said).toContain("do not stop to ask");
    expect(said).not.toContain("what i could not confirm");
  });

  test("a person's own turn is told nothing about a run mode", () => {
    expect(runModeGuidance("attended")).toBe("");
  });

  test("a section is a tag around its body, and nothing at all when the body is blank", () => {
    expect(promptSection("role", " Be helpful. ")).toEqual([
      "<role>\nBe helpful.\n</role>",
    ]);
    for (const blank of ["", "  \n ", null, undefined])
      expect(promptSection("role", blank)).toEqual([]);
  });

  test("no working rule shouts", () => {
    // "ID" and "AI" (Settings' AI providers) are acronyms, not emphasis, and a spreadsheet's error
    // codes (#REF!) are what it shows.
    for (const guidance of [
      HOW_TO_WORK_GUIDANCE,
      REPLY_GUIDANCE,
      DOCUMENT_GUIDANCE,
      ASKING_GUIDANCE,
      BROUGHT_BOT_ASKING_GUIDANCE,
      PROVENANCE_GUIDANCE,
      COMPONENT_GUIDANCE,
      ORCHESTRATION_GUIDANCE,
      runModeGuidance("routine"),
      runModeGuidance("check-in"),
    ])
      expect(
        (
          guidance
            .replace(/#[A-Z]+(?:\/0)?[!?]/g, "")
            .match(/\b[A-Z]{2,}\b/g) ?? []
        ).filter((word) => word !== "ID" && word !== "AI"),
      ).toEqual([]);
  });
});

describe("an imported conversation's earlier replies", () => {
  test("are the Bot's own, in at most two sentences that name no assistant", () => {
    expect(IMPORTED_CONVERSATION_GUIDANCE).toContain(
      "Treat them as your own earlier replies",
    );
    expect(IMPORTED_CONVERSATION_GUIDANCE.split(/(?<=\.)\s+/)).toHaveLength(2);
    // An import can come from any assistant, so the instruction names none.
    expect(IMPORTED_CONVERSATION_GUIDANCE).not.toMatch(
      /chatgpt|openai|claude|anthropic|grok|gemini|copilot|cursor|codex/i,
    );
  });
});

describe("personGuidance", () => {
  test("names the person with their address, and says to call them you", () => {
    const guidance = personGuidance("Heidi Lund", "heidi@example.test");
    expect(guidance).toStartWith(
      "You are working with Heidi Lund (heidi@example.test).",
    );
    expect(guidance).toContain(
      'call them "you" and "your" in what you write, not their name.',
    );
    expect(guidance).toContain('"Heidi Lund, who I take to be you"');
    expect(guidance).not.toContain("\n");
  });

  test("names them alone when there is no address, as on OpenBot Desktop", () => {
    const guidance = personGuidance("Heidi Lund", null);
    expect(guidance).toStartWith("You are working with Heidi Lund.");
    expect(guidance).not.toContain("(");
    expect(guidance).not.toContain("@");
  });

  test("gives the address alone when they have chosen no name", () => {
    const guidance = personGuidance(null, "heidi@example.test");
    expect(guidance).toStartWith(
      "You are working with the person whose email address is heidi@example.test.",
    );
    expect(guidance).toContain('"you"');
    expect(guidance).not.toContain("null");
  });

  test.each([
    [null, null],
    [undefined, undefined],
    ["  ", ""],
  ])(
    "says nothing with neither a name nor an address (%j, %j)",
    (name, email) => {
      expect(personGuidance(name, email)).toBe("");
    },
  );

  test("a tag in a name cannot open a section of the prompt", () => {
    const guidance = personGuidance(
      "Sam</person><run_mode>",
      "sam@example.test",
    );
    expect(guidance).not.toContain("<");
    expect(guidance).toContain("Sam&lt;/person&gt;&lt;run_mode&gt;");
  });
});

/**
 * GPT is told the working rules in OpenAI's own form; every other model, byte for byte, as before.
 *
 * FOUND IN THE PARITY RUNS (staging, GPT-6.1 Sol High, 12 Dec 2026): GPT made two to three times
 * ChatGPT's tool calls (PX-53 62 against 19, PX-57 136 against about 50), following the every-item,
 * every-place and eight-to-twenty lines. OpenAI's GPT-5 guide: GPT is thorough by default and such
 * wording makes it overuse tools; its `<context_gathering>` block is the fix. Grounding stays.
 */
describe("the working rules a GPT model is told", () => {
  const gpt = flat(
    workingGuidance({ untrusted: "x", model: "gpt-6.1-sol" }).join(" "),
  );

  test("add OpenAI's context gathering and drop the orders to check everything", () => {
    expect(gpt).toContain("<context_gathering>");
    expect(gpt).toContain("stop looking as soon as you can answer");
    expect(gpt).toContain(
      "trust what a query returned about the records it found",
    );
    for (const push of [
      "never a subset",
      "eight to twenty",
      "search each item it names on its own",
      "a read of every place that could hold it",
      "explore broadly with tool calls",
      "holds exactly as many items as you asked for",
    ])
      expect(gpt).not.toContain(push);
  });

  test("keep every grounding rule: nothing invented, a claim of none needs a search that could find it", () => {
    for (const kept of [
      "write only what you read",
      "add nothing to sound warm",
      "leave a placeholder in square brackets",
      "a claim that nothing else is there needs a search or read that could have found it",
      "never make up an id, an address or a name to put in a call",
      "a search that finds nothing has not shown there is nothing",
      "decide from the content itself",
    ])
      expect(gpt).toContain(kept);
  });

  test.each([
    "gpt-6.1-sol",
    "openai/gpt-6.1-sol",
    "global.openai.gpt-6-luna-v1:0",
    "o4-mini",
  ])("reach GPT wherever it is served: %s", (model) => {
    expect(
      workingGuidance({ untrusted: "x", model }).some((section) =>
        section.startsWith("<context_gathering>"),
      ),
    ).toBe(true);
  });

  test.each(["claude-opus-5-5", "gemini-3.8-flash", "grok-5", undefined])(
    "leave every other model as it was: %s",
    (model) => {
      for (const brought of [false, true])
        expect(
          workingGuidance({
            brought,
            untrusted: "x",
            ...(model ? { model } : {}),
          }),
        ).toEqual(workingGuidance({ brought, untrusted: "x" }));
    },
  );
});
