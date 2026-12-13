/** Section `<answer_format>`: when to answer with a component rather than in text. */

import { asParagraphs } from "./format";

/**
 * When to answer with a component rather than in text: a principle, not a list of cases.
 *
 * Every Bot is offered the gallery, sandboxed UI in the browser, and the display half of the
 * gallery on a background turn. This first said to answer with a component whenever an answer had
 * structure, with a case for each kind of answer, and ordinary answers became cards: a Bot asked for
 * its top emails wrapped the list in a notice. It then said Markdown by default, a component only
 * when asked for or "materially" better, and asked to compare three options on four counts, the
 * default model wrote the comparison out in text in two runs of three. Now it is the judgement Claude's own visuals and ChatGPT's canvas leave to the model: draw one when
 * it makes the answer clearer or more useful, and answer in text otherwise. What each component is
 * for, and is not for (a notice is for an alert, a checklist for work somebody ticks off), is said
 * on the component's own tool, where it is read when that component is chosen.
 *
 * NO CASES. It names no kind of answer and no tool. A list of cases is read as a list of triggers,
 * which overdraws, and the tools on a turn differ: by Bot, by grant, and between a person's own
 * turn and a background one, where nothing that waits on a person is offered.
 *
 * It goes straight after `PROVENANCE_GUIDANCE` in every prompt, which is what "the rules above"
 * points at: figures drawn because this said to still have to say where they came from.
 */
const COMPONENT_GUIDANCE_LINES = [
  "When a component or an interface from your tools would make the answer clearer or more useful",
  "than text, draw it, without waiting to be asked; otherwise answer in text. Figures you draw still",
  "follow the rules above about where figures come from.",
  "",
  "Draw a component once, when you have the result it shows, and do not repeat in text what it",
  "already shows. Do not draw a draft and then a second one that replaces it: everything you draw",
  "stays in front of the person.",
];

export const COMPONENT_GUIDANCE = asParagraphs(COMPONENT_GUIDANCE_LINES);
