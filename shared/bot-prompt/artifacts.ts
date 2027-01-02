/**
 * Section `<artifacts>`: where an answer goes (here or an artifact beside it) and how files reach
 * the person, for a run that holds the artifact or send-file tools.
 */

import { ARTIFACT_ICONS } from "../artifacts/icons";

/** The icon names a card takes, as the guide lists them. Typed as a plain string, kept out of the list's literal types. */
const ICON_NAMES: string = (ARTIFACT_ICONS as readonly string[]).join(", ");
import { ARTIFACT_CREATE_TOOL } from "../artifacts/tools";
import { SEND_FILE_CONTENTS_TOOL, SEND_FILE_TOOL } from "../send-file";
import { asParagraphs, promptSection } from "./format";

/**
 * Where an answer goes, for a run that holds the artifact tools: here in the conversation, or an
 * artifact beside it.
 *
 * FOUND ON OPENBOT CLOUD. Asked to "plan an omakase dinner for eight ... Make me an interactive dinner
 * planner", a Bot made a page artifact, a minute's work, on three models in four runs of four, and
 * drew the planner in the chat only when told "Use A2UI". The rules here caused it: they named a plan
 * as an artifact, said "when unsure, make an artifact", and said a page was for "something
 * interactive", so the one word "interactive" read as an order for a page. The native generative UI
 * guidance (`a2ui-guidance.ts`) said an interactive answer should be drawn and never mentioned
 * artifacts. The two rules did not agree, and the lists of cases in this one won.
 *
 * RESEARCH ANSWERS IN CHAT, WRITTEN ONCE: CLAUDE'S RULE (12 Dec 2026, David's choice, decision D-3
 * of the Claude Code parity plan). It replaces Sam's second rule below for research and analysis:
 * a larger answer no longer goes to an artifact by default. Measured: Claude.ai answered PX-53 and
 * PX-57 in chat; Claude Code writes a file in 2.9% of turns and its answer never repeats the file;
 * OpenBot, in real use, put PX-53 in chat and a canvas, and PX-57 in a document artifact (create,
 * edits, five read-backs: 51 s of document tool time). Claude makes an artifact when the content "is
 * significant and self-contained, typically over 15 lines", is "something you're likely to want to
 * edit, iterate on, or reuse outside the conversation", "stands on its own without needing extra
 * context from the conversation" and is "content you're likely to refer back to or use later"
 * (support.claude.com/en/articles/9487310, read 12 Dec 2026). So an answer to what the person wanted
 * found out is given here, once, however long; an artifact is made when they ask to keep, save or
 * share, ask for a document or a website, or ask for something significant and self-contained to be
 * written or made. Sam's other rules stand: keep, save or share makes an artifact, asked-for writing
 * is a document, and when it is unclear where something to make or build goes, the Bot asks.
 *
 * THE PRODUCT CALL, AS IT WAS. Where it goes was Sam's call, in four rules. A quicker ask, where the person has
 * not asked for a document or a website or mentioned sharing, is answered here, drawn when that helps,
 * with an artifact offered as a follow-up. A larger or more complex piece of work, such as the
 * business-intelligence answers the native interface was built for, is an artifact, because a pop-out
 * beside the conversation is easier to take in. An asked-for document, website or share is an
 * artifact. And when it is unclear which the person wants, the Bot asks, with the two choices.
 *
 * THE LINE IS ONE VIEW. Told only "larger or more complex", every model drew a four-region,
 * four-quarter sales analysis as a chart in the chat. Quick is one view taken in at a glance; larger
 * is several views or sections, or an analysis across many figures. That moves the analysis and a
 * "dashboard of" request to an artifact while a single chart stays drawn.
 *
 * A QUICK ANSWER IS DRAWN WHEN A COMPONENT FITS. Told "drawn when that is clearer, otherwise in
 * text", GPT-5.6 Terra wrote a moving-day to-do list out in text in three runs of four, where it had
 * drawn a checklist every time. So the quick line says to draw whenever a component fits, as the rule
 * about components does, and keeps to text what is only words: a fact, an explanation, a thank-you.
 *
 * DRAWN WHEN IT HAS A SHAPE (14 Dec 2026, David). The rule about components now makes drawing the
 * default for an answer with a shape and lists the shapes (`COMPONENT_GUIDANCE`), so this line says
 * the same in its words, "when it has a shape", and leaves the list and what counts as only words to
 * that rule rather than saying them twice.
 *
 * AN ARTIFACT ASKED FOR BY ITS KIND IS MADE, NEVER ASKED ABOUT (14 Dec 2026, real-model eval).
 * After the line about planning, "Build me a dashboard of our sales pipeline" was asked about ("here
 * or as an artifact?") on Opus in 6 runs of 10 and on GPT-6.2 Sol in 6, where they had made the
 * dashboard before: this named only "a document or a website" as asked-for kinds, so a dashboard fell
 * to the line that asks about something to make or build. Every kind an artifact can be is named
 * now, and the ask never reaches a kind they named, as it never reaches writing they asked for.
 *
 * PLANNING IS WORKED OUT HERE; A WRITTEN PLAN IS A DOCUMENT (14 Dec 2026, real-model eval of the
 * flip). Asked "Plan the launch of our new monthly newsletter over the next four weeks", GPT-5.6
 * Terra, GPT-6.1 Terra and Sonnet 5.5 made a document in 8 or 9 runs of 10 and Opus in 5: "writing
 * they ask for is a document" beat the plan-over-time shape, because nothing told planning apart from
 * writing. So the answer-here line names something they ask you to plan or work out, and the writing
 * line gives the pair: "write me a launch plan" is a document (#2977's case, unchanged), "plan our
 * launch" is worked out here and drawn. It names the act, write or plan, not a kind of work.
 *
 * WHAT THE LEADERS DO. Claude draws a custom visual in the chat when it helps, keeps it ephemeral, and
 * makes an artifact for something persistent (a tool, an app, a document to share); "Save as
 * artifact" turns a visual into one. ChatGPT opened its canvas by itself for longer writing and code
 * (over about ten lines) and answered in the chat otherwise. The first three rules are theirs. The
 * fourth, asking when unclear, is Sam's: both of them decide by themselves.
 *
 * THE OFFER IS A BUTTON, NOT WORDS. Told to end a quick answer with a one-line offer of an artifact,
 * GPT-6.1, GPT-6.2 and GPT-6 Luna made it in none of their runs, and the reply rules (no offers of
 * more work) pulled against it. Claude makes the same offer as a "Save as artifact" action on the
 * visual, so OpenBot does too, on every drawn answer, and pressing it sends the Bot an ordinary
 * request to keep it. That request is what the "keep, save or share" line answers.
 *
 * A POP-OUT IS AN ARTIFACT OF A TYPED KIND OR A PAGE. An artifact cannot hold a drawn A2UI interface:
 * its kinds are document, slides, dashboard, sheet, diagram and page. So the business-intelligence
 * answer that pops out is a dashboard, and a tool to work with is a page, used only when no typed kind
 * can hold it.
 *
 * PRINCIPLES, NOT CASES. No kind of work is named as a trigger (no "plan", no "interactive", no line
 * count), because a list of cases is read as a list of triggers. The rule about components
 * (`COMPONENT_GUIDANCE`) decides whether an answer given here is drawn; this decides whether it is
 * given here at all, and the native guidance says the same in a sentence, so the three agree.
 *
 * ASKED-FOR WRITING IS A DOCUMENT, HOWEVER DETAILED THE ASK. Asked "Write me a launch plan for our Q1
 * product release: three launches, January, February and March, each with an owner and a goal",
 * GPT-5.5 wrote the plan into the chat in five runs of six, built-in and connected alike, and made an
 * artifact only when told to share it; asked "Write me a launch plan for our Q1 product release", it
 * made one every time. The detail made the ask read as a quick request whose answer fits one table,
 * and nothing said a plan was a document. So the quick line is for a question, and writing the person
 * asks for, to keep, use or pass on, is a document however short or detailed the ask. That is the
 * leaders' line: Claude makes an artifact of content that is "significant and self-contained" and
 * "likely to want to edit, iterate on, or reuse"; ChatGPT opens its canvas for a writing request
 * ("Write a blog post about ...") and not for a question. It names the act, writing, not a kind of
 * work, so "plan" is still no trigger. Two lines that only gave a reason went to keep the section's
 * size.
 *
 * ASKING NEVER REACHES ASKED-FOR WRITING (13 Dec 2026). When research moved into the chat (D-3), the
 * line that asks "here or as an artifact?" lost the words that kept it for what was neither clearly
 * quick nor clearly larger work, and read as covering anything made that could be used here or kept.
 * Asked for the same Q1 launch plan, GPT-5.5 as a connected Bot read the artifacts guide and then
 * asked "here in the conversation, or as an editable document?" instead of writing it, and so made
 * the artifact a turn late and undid the next change by hand rather than restoring the first version.
 * Claude decides by itself: it makes an artifact of significant, self-contained content and of what
 * the person asks for, and never asks first (support.claude.com/en/articles/9487310, read 13 Dec
 * 2026). So the ask is kept for what neither rule settles and says outright that asked-for writing is
 * never asked about. Research still stays in the chat: the line above it is unchanged.
 *
 * One artifact per piece of work, changed in place, because a second copy of a plan is two plans
 * nobody can tell apart, and small changes by exact edit, which costs a fraction of a rewrite and is
 * what models get right most often.
 *
 * A LOOK CHOSEN FOR THE SUBJECT, THEIRS WHEN THEY SAY (16 Dec 2026, David: "just pick a color
 * pattern that fits the task same as claude"). Asked for an "OpenBot marketing strategy" deck, Claude
 * drew it in OpenBot's own violet with a dark title slide, a violet section slide and lavender
 * grounds; OpenBot's Bots drew every deck in the one house style, Ink and blue, because this said
 * "artifacts look like OpenBot by default" and named no theme keys. Claude is the reference: its
 * published slide skill says "Pick a bold, content-informed color palette... The palette should feel
 * designed for THIS topic", "Choose colors that match your topic", "One color should dominate
 * (60-70% visual weight), with 1-2 supporting tones and one sharp accent", and asks for strong
 * contrast, never "light text on light backgrounds or dark text on dark backgrounds"
 * (github.com/anthropics/skills, skills/pptx/SKILL.md, changed 2026-11-16); its frontend-design skill
 * says to "Ground your designs in the subject matter" (skills/frontend-design/SKILL.md, 2026-09-03).
 * Every other leader lets a person's or an organization's brand win over the model's choice:
 * Microsoft Copilot in PowerPoint's brand kits, Canva's brand kit, Gamma's workspace theme, ChatGPT's
 * example deck or template. Gemini Canvas builds slides "complete with a theme" (Workspace Updates,
 * 2025-10-28). So a Bot picks the colours for the subject (a brand's own when it has one), sets them
 * as the theme of every typed artifact and in a page's CSS, and uses the person's words over its own
 * choice. Ink and blue stays the look of an artifact nobody themed. Read 16 Dec 2026.
 *
 * DESIGNED LAYOUTS, NOT WALLS OF BULLETS (16 Dec 2026, David). With colours chosen for the subject,
 * OpenBot's decks were still mostly bullets and tables, with section slides that were a big title on
 * a colour block. Claude's first deck for the same ask drew nine slides of ten as something to look
 * at: a title slide with a visual, rows of icon cards with tag chips, steps joined by arrows, a
 * comparison with one option raised, concentric rings, stat callouts. Claude's published slide
 * guidance says the same: "Every slide needs a visual element — image, chart, icon, or shape.
 * Text-only slides are forgettable", "Don't repeat the same layout — vary columns, cards, and
 * callouts across slides", "Large stat callouts", "Timeline or process flow (numbered steps,
 * arrows)", "Comparison columns" (skills/pptx/SKILL.md, changed 2026-11-16). Most leaders fill a
 * fixed set of layouts and pick one per slide: Gamma's per-card layouts ("timelines, icon grids,
 * image galleries, or comparison sections"), its icon library and smart diagrams; Beautiful.ai's
 * Smart Slides; Copilot in PowerPoint's layouts; Genspark's process flow, 2x2 and funnel. So the
 * deck kind gained the layouts they share (cards with icons and tags, steps, a comparison, rings, a
 * funnel, chips; the title slide draws its own visual), and this names which content takes which,
 * and the icon names. Read 16 Dec 2026.
 *
 * A FILE ONLY WHEN ASKED FOR. The artifact is the deliverable. A .pptx, .docx, .xlsx or .pdf is made
 * when the person asks for a file: exported from the artifact, or built on the computer when an export
 * can't make it.
 */
const ARTIFACT_LINES = [
  "Decide where an answer goes by what the person asked for. Decide this first: the rule above about",
  "drawing components and interfaces applies to what you answer here.",
  "",
  "Answer here in the conversation, once: a question, something they ask you to plan or work out, and",
  "what you found out or worked out for them, such as research, an analysis or a summary across many",
  "sources, however long it is. Draw it when it has a shape, as the rule above says, and keep to text",
  "what is only words. When they ask you to keep, save or share something you answered here, make it",
  "an artifact.",
  "",
  "Make an artifact with artifact_create only when they ask to keep, save or share something, ask for",
  "a kind of artifact by name (a document, deck, dashboard, sheet, diagram or website), or ask you to",
  "write or make something significant and self-contained: it stands on its own without this",
  "conversation, and they are likely to edit, reuse or come back to it.",
  "Writing they ask for, to keep, use or pass on, is a document, however short or detailed the ask,",
  "even when it fits in one table: 'write me a launch plan' is a document. 'Plan our launch' asks you",
  "to work it out, so answer it here and draw it. An artifact has its own link and version history,",
  "so it is the result: say in a sentence what you made, without repeating its content in your reply.",
  "Never give the same answer twice, here and in an artifact.",
  "",
  "Ask only when neither rule above settles it: you are asked to make or build something they could",
  "use here or keep, it is not writing or a kind of artifact they named, and their words do not say",
  "where. Then ask them before you start, with two choices: here in the conversation, or as an",
  "artifact. Use a choice card if you have one. Never ask where writing they asked for, or a kind of",
  "artifact they named, goes: make it.",
  "",
  "Before you make or change an artifact, read how with read_guide('artifacts'), once per conversation.",
];

/**
 * How to make and change an artifact: the kind, one per piece of work, the change tools, its look,
 * a real file, and what a page can ask its viewer for. The `artifacts` guide (`bot-guides.ts`), read
 * when the Bot is about to make one, word for word what used to ride in every call.
 */
export const ARTIFACT_MAKING_LINES = [
  "Prefer a typed kind: document for prose, slides for a deck, dashboard for figures and charts, sheet",
  "for rows and columns, diagram for a flow or a structure. Make a page only for what none of them can",
  "hold.",
  "",
  "One artifact per piece of work. When the person asks for a change to something you made, change that",
  "artifact, never make a second one for the same work. Use artifact_edit for a small change,",
  "artifact_patch to change values in a deck, dashboard or sheet, and artifact_rewrite only when most",
  "of it changes. Every change names the version you last read or wrote: if you are told the artifact",
  "has moved on, read it again and make your change on the current version. To give it a new name, use",
  "artifact_rename. When a page's answer lists build warnings, fix them with another change.",
  "",
  "Give every artifact a look chosen for its subject, as a designer would, never one house style for",
  "everything. Pick its colours for this subject: when it is about a known brand or the person's own",
  "company, that brand's colours; otherwise a palette that suits the topic and its tone, such as calm",
  "and sober for a finance review, or bright and playful for a children's party. One colour leads, one",
  "or two quiet tints support it, and one accent stands out. When the person or their standing",
  "instructions name a brand, colours, fonts or a look, use theirs instead of your own choice.",
  "",
  "On a deck, dashboard or document, set that look as its theme every time you make one: colors with",
  "primary (the lead colour), accent, background, card, muted (a quiet tint), foreground (body text)",
  "and chart (up to five series colours from the same palette), and dark with the same keys for dark",
  "mode. Keep every text readable on what it sits on: dark text on light surfaces and light text on",
  "dark ones, never light on light or dark on dark. A dashboard or document sets dark too, the same",
  "hues on dark surfaces; a deck sets its own background and keeps its look in both modes, as a printed",
  "slide does.",
  "",
  "Design a deck as a designer would: every slide shows something to look at, never a wall of",
  "bullets. Give the title slide a strong ground (its background inverse or primary) and a subtitle;",
  "it draws a visual of the deck's colours by itself. Give each section slide primary, with a title",
  "and a short subtitle saying what the part covers. Choose every other slide's layout for what it",
  "says, and vary them so no two slides in a row look alike:",
  "points, options, channels or features: a cards block, each card with an icon, a title of a few",
  "words and a line of text, and a tag when the cards fall into groups (Builders, Buyers);",
  "a process, a plan or a timeline: cards with style steps, the step that matters highlighted;",
  "options to choose between: cards with style compare, the recommended one highlighted;",
  "headline figures: the big-number layout with up to four metric blocks;",
  "groups nested inside each other, such as audiences or markets: a diagram with style rings;",
  "stages that narrow: a diagram with style funnel;",
  "short labels, such as channels or audiences: bullets with style chips;",
  "figures over time or side by side: a chart; one line that matters: a quote slide.",
  "Keep bullets and tables for content that truly is a list or a grid of values, on a few slides at",
  "most. Put some content slides on muted, so the deck has a rhythm. Icons on cards are named from",
  `this list: ${ICON_NAMES}.`,
  "",
  "A document, dashboard or page is designed the same way. A document uses its components where the",
  "content has their shape (metrics for figures, a callout for a key point, a chart, a table, a",
  "Mermaid diagram for a flow) rather than only paragraphs and bullets. A dashboard leads with its",
  "metrics and charts. A page uses cards with icons, stat callouts and simple diagrams.",
  "",
  "A page is built with shadcn components on Tailwind, the Inter font and OpenBot's own icons",
  "(IconCheck, IconPlus and the rest, imported from @openbot/ui like the components). Give it its",
  "colours the same way: set the theme's variables (--primary, --background, --card, --muted,",
  "--accent, --chart-1 to --chart-5) for its subject in the page's own CSS, for light and for .dark,",
  "and draw with the theme's classes (bg-primary, text-muted-foreground) rather than colours written",
  "into each element. When the person names a library or a framework, build with that instead.",
  "",
  "Leave the theme out only when the person asks for OpenBot's own look: the artifact is then drawn",
  "in OpenBot's default, Ink and blue.",
];

/** A real file only when the person asks for one, with or without a computer to build it on. */
export function fileLines(computer: boolean): string[] {
  return [
    "Make a real file, such as a .pptx, .docx, .xlsx or .pdf, only when the person asks for a file:",
    computer
      ? "export the artifact with artifact_export, or build what an export can't make on your computer."
      : "export the artifact with artifact_export.",
  ];
}

/**
 * Sending a file made on the computer. Every Bot that holds `computer_send_file` is told it, whatever
 * runs it: it used to be said only in the built-in Bot's computer section, and a connected Bot made a
 * report on its computer and told the person where it was, on a computer they cannot open.
 */
const SEND_FILE_LINES = [
  "The person cannot open your computer's workspace. When you make a file there for them, such as a",
  "chart, a report or a spreadsheet, call computer_send_file with its path so it arrives in the",
  "conversation.",
];

/**
 * Sending a file made anywhere else, with its contents (`send_file`). Every Bot holds it. Found by a
 * customer's connected Bot, which made a report on its own machine and told the person to pick it up
 * from a path there.
 */
const SEND_CONTENTS_LINES = [
  "The person cannot open any path on your machine. When you make a file for them anywhere OpenBot",
  "can't reach, or write one out yourself, call send_file with its name and contents so it arrives in",
  "the conversation. Never tell them to pick a file up from a path.",
];

/**
 * How a Bot delivers its work, in its own section ("artifacts") after how it answers, for a run that
 * holds the artifact tools, the computer's send-file tool, the tool that sends a file's contents, or
 * any of them together.
 *
 * EVERY BOT THAT HOLDS THEM, WHATEVER RUNS IT, keyed on the run's tools as `delegatingGuidance` is: a
 * built-in Bot and a connected AG-UI Bot are offered the same tools and told the same words, and a run
 * that holds neither (a subagent, a check-in) is told nothing. An orchestrator's own turn holds the
 * artifact tools, as every person's turn does (the backend's agents/agent-resolver.ts
 * `ORCHESTRATOR_RUN_TOOLS`).
 */
export function artifactsGuidance(
  tools: readonly { name: string }[],
): string[] {
  const holds = (name: string) => tools.some((tool) => tool.name === name);
  const artifacts = holds(ARTIFACT_CREATE_TOOL);
  const sends = holds(SEND_FILE_TOOL);
  const sendsContents = holds(SEND_FILE_CONTENTS_TOOL);
  if (!artifacts && !sends && !sendsContents) return [];
  return promptSection(
    "artifacts",
    [
      asParagraphs([
        ...(artifacts ? ARTIFACT_LINES : []),
        ...(artifacts && (sends || sendsContents) ? [""] : []),
        ...(sends ? SEND_FILE_LINES : []),
        ...(sends && sendsContents ? [""] : []),
        ...(sendsContents ? SEND_CONTENTS_LINES : []),
      ]),
    ].join("\n\n"),
  );
}
