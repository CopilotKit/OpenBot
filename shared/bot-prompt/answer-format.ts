/**
 * Section `<answer_format>`: when to draw an answer and when to write it, and the per-run
 * `<text_answers>` section that saves "answer in text from now on" for a run that can.
 */

import { asParagraphs, promptSection } from "./format";

/**
 * When to draw an answer and when to write it: drawing is the default for an answer with a shape.
 *
 * THE FLIP (David, 14 Dec 2026; Notion "Text, drawn answer or artifact: when each, with drawing as
 * the default"). It said "when a component would make the answer clearer or more useful than text,
 * draw it; otherwise answer in text". That puts the burden of proof on drawing, and models are
 * trained to write: GPT-5.6 Terra wrote a moving-day to-do list out in text in three runs of four
 * under it (4 Dec). Claude and Gemini, the leaders that draw, say the same of their own models: it
 * "may not always choose" to. So an answer with a shape is drawn, and text is kept for an answer that
 * is only words. We differ from Claude on purpose: it draws rarely and slowly, from scratch in HTML
 * (support.claude.com/en/articles/13979539); we draw from a fixed catalog of OpenBot's own components
 * that render at once, so we can afford to draw by default.
 *
 * THE SHAPE LIST, AND WHY IT IS NOT A LIST OF TRIGGERS. An earlier "anything with structure is a
 * component" rule (1 Nov) overdrew: a list of top emails came back wrapped in an alert card, and "a
 * list of cases is read as a list of triggers". The guard is now the second paragraph, not leaving
 * the list out: one piece per reply, the smallest that fits, a sentence then the drawing, no card
 * around a plain answer, nothing for small talk. Without the list a Bot knows what a component is for
 * only once it opens that component's tool, so it rarely thinks of one. The pairs are research, not
 * taste: pictures for comparisons and trends, a table for exact values (Vessey 1991); picking beats
 * typing for a question with a few answers (NN/g, "GenUI buttons and checkboxes", Mar 2026); "the
 * smallest presentation" and no text repeating a card (OpenAI Apps SDK UI guidelines); drawn answers
 * won 84% against Claude 3.7 but not for math working or easy how-tos (Stanford, arxiv 2508.19227).
 *
 * KINDS OF COMPONENT, NEVER A TOOL'S NAME. The tools on a turn differ by Bot, by grant, and between a
 * person's own turn and a background one, where nothing that waits on a person is offered. So it
 * names what to draw ("a chart", "a choice card") and says to draw only with what this turn offers.
 *
 * A HOW-TO IS TEXT; A CHECKLIST IS FOR TASKS SOMEBODY TICKS OFF (14 Dec 2026, the lead's call after
 * the real-model eval). Told to draw "steps to follow, such as how to set something up", models split:
 * "How do I turn on two-step verification for my Google account?" stayed text on GPT-6.1 Terra,
 * Sonnet, Opus and the connected Bot, and GPT-6.2 Sol fell from 10 of 10 drawn to 2. Our own source
 * settles it: in Stanford's "Generative Interfaces for Language Models" (arxiv 2508.19227) people
 * preferred chat for easy and basic how-to questions, and a numbered list in text already reads well.
 * So step-by-step how-to instructions are named as text, and the checklist line is only for tasks the
 * person ticks off (a moving-day to-do list).
 *
 * THE WORDS BESIDE A DRAWING ARE A TAKEAWAY (14 Dec 2026, real-model eval). Told "do not repeat in
 * text what it shows", Sonnet 5.5 drew a comparison table and then wrote every row out again as a
 * bulleted list, in 28 of its 94 drawn runs. "Do not repeat" leaves the model to judge what counts;
 * a size and a ban on the forms the repeat takes (a list, a table, the figures) does not. OpenAI's
 * Apps SDK guidelines say the same: the text after a card does not restate it.
 *
 * A CHOICE CARD IS HOW TO ASK, NOT WHETHER. When to ask stays the asking section's rule; this says
 * only that a question with a few possible answers is asked on a card rather than in text.
 *
 * DETAILS YOU NEED ARE A FORM, NOT QUESTIONS IN TEXT (14 Dec 2026, real-model eval). Asked "I need
 * to file an expense claim for my trip to Berlin last week. Help me put it together.", several models
 * wrote "tell me the travel dates and the business purpose" in text under "information you need from
 * the person: a small form". The line now says what such details look like (dates, amounts, a reason),
 * a field for each, and "not questions in text", as the choice card line does for a question with a
 * few answers (NN/g: picking and filling in beat typing when the answers have a shape).
 *
 * ADVICE ABOUT A DECISION IS WORDS, EVEN WITH TWO OPTIONS IN IT (14 Dec 2026, real-model eval). Asked
 * "should I ask for a raise now or wait?", GPT-5.6 Terra answered in text in only 3 runs of 10 and
 * GPT-6 Luna in 4: "options to choose from" read as a cue to draw the two options. A choice card is
 * for concrete items the person picks from and then acts on (a flight, a language, a time); advice,
 * an opinion or an explanation stays text even when the question names options.
 *
 * TEXT WHEN ASKED. A person who asks for text gets text for the rest of the conversation, and their
 * own instructions asking for text override the default, as Claude remembers a person's visual
 * preferences. Saving it for always is said per run, to a run that holds the settings tool
 * (`textAnswersGuidance`).
 *
 * No artifacts here: whether an answer is given here at all is the artifacts section's call
 * (`ARTIFACT_LINES`), which comes next and says to decide that first. The native catalog's guidance
 * (`NATIVE_UI_WHEN`) says the same rule in a sentence, so the three agree.
 *
 * It goes straight after `PROVENANCE_GUIDANCE` in every prompt, which is what "the rules above"
 * points at: figures drawn because this said to still have to say where they came from.
 */
const DEFAULT_LINES = [
  "Draw an answer that has a shape with a component or interface from your tools, without waiting to",
  "be asked. Answer in text only what is only words: a one-line fact, an explanation or a why, advice",
  "or an opinion (even when the question names two options, such as 'now or wait?'), step-by-step",
  "how-to instructions, small talk, thanks, code, math worked through, an apology or an error.",
  "Shapes, and what to draw:",
];

/**
 * The shapes and what to draw for each, one per line so the model reads them as pairs. Exported for
 * the tests that hold every Bot to the whole list.
 */
export const ANSWER_SHAPES: readonly string[] = [
  "numbers over time, or to compare: a chart, with the headline number on top",
  "one or a few key figures: stat tiles",
  "several items with the same fields: a table or a list of cards",
  "concrete items the person picks from to act on, or a question you ask that has a few possible answers: a choice card, not a question in text",
  "tasks someone ticks off: a checklist",
  "one thing, such as a meeting, person, place, email, order or ticket: its card",
  "a plan or events over time: a timeline or day tabs",
  "a trade-off between options: a side-by-side comparison",
  "progress or the state of something: a status card",
  "details you need from the person, such as dates, amounts or a reason: a small form with a field for each, not questions in text",
];

const RULES_LINES = [
  "Draw one piece per reply, the smallest that fits. Say what it is in a sentence, then draw it. Your",
  "words beside it are one or two sentences, the takeaway: never a list, table or figures it already",
  "shows. Put no card around a plain answer: an alert only for an alert,",
  "and two or three short items stay text. Do not draw for small talk, or when the person is only",
  "talking about what you drew. Draw only with what your tools on this turn offer. Figures you draw",
  "still follow the rules above about where figures come from.",
  "",
  "Draw a component once, when you have the result it shows. Do not draw a draft and then a second one",
  "that replaces it: everything you draw stays in front of the person.",
  "",
  "When the person asks for text, or for no drawings, answer in text for the rest of the conversation.",
  "Their own instructions asking for text override this rule.",
];

export const COMPONENT_GUIDANCE = [
  [
    asParagraphs(DEFAULT_LINES),
    ...ANSWER_SHAPES.map((shape) => `- ${shape}`),
  ].join("\n"),
  asParagraphs(RULES_LINES),
].join("\n\n");

/** The settings tool a person's own instructions are changed with, as OpenBot settings names it. */
const UPDATE_MY_SETTINGS_TOOL = "update_my_settings";

/**
 * The name the run holds the settings tool by: bare, or as an app's tool (`mcp__<app>__<tool>`), the
 * shape every Bot is offered OpenBot settings' tools in.
 */
function settingsToolHeld(
  tools: readonly { name: string }[],
): string | undefined {
  return tools.find(
    (tool) =>
      tool.name === UPDATE_MY_SETTINGS_TOOL ||
      tool.name.endsWith(`__${UPDATE_MY_SETTINGS_TOOL}`),
  )?.name;
}

/**
 * Saving "answer in text" for always, for a run that holds the settings tool: the person's own
 * instructions reach every one of their Bots, built in or connected, so one saved line holds in a new
 * conversation and with another Bot. No new storage, and the change shows on the settings tool's own
 * approval card, before and after.
 *
 * EVERY BOT THAT HOLDS IT, WHATEVER RUNS IT, keyed on the run's tools as `artifactsGuidance` is: a
 * built-in Bot is told it in its working rules, a connected AG-UI Bot in the per-run part of its
 * standing message, in the same words; a run without the tool (a subagent, a check-in) is told
 * nothing, so it is never told to call a tool it does not hold.
 */
export function textAnswersGuidance(
  tools: readonly { name: string }[],
): string[] {
  const tool = settingsToolHeld(tools);
  if (!tool) return [];
  return promptSection(
    "text_answers",
    asParagraphs([
      "When the person asks for text, or for no drawings, and says it is for always (from now on, every",
      `time), also add it to their own instructions with ${tool}, keeping what they already say there.`,
    ]),
  );
}
