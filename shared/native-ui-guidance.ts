/**
 * How to answer with the native generative UI catalog, for every Bot a run offers it to: when to
 * draw, sent on every run beside the catalog's index, and how to make an interface worth using,
 * given with the guide a Bot reads once it decides to draw (`read_ui_guide`).
 *
 * WHY SPLIT (the speed build's prefix budget, 12 Dec 2026). All of it went on every run, about
 * 1,000 tokens, on runs that mostly draw nothing. The leaders keep a short description up front and
 * load the instructions when the model decides to use them: Agent Skills' "progressive disclosure"
 * (platform.claude.com/docs/en/agents-and-tools/agent-skills/overview), and Anthropic's tool-use
 * guide puts how to call a tool in the tool, not the system prompt. The "when" stays here, because
 * a Bot that is never told when an interface helps never reads the guide; the "how" travels with
 * the guide, which the `render_ui` description sends a Bot to before its first draw.
 *
 * This is a prompt, written for a model, not copy a person reads.
 */

import { HTML_DESIGN_GUIDE, HTML_PICTURES_RULE } from "./html-design-guide";

/**
 * When to draw, and where. Sent on every run offered the catalog.
 *
 * DRAWING IS THE DEFAULT FOR AN ANSWER WITH A SHAPE (14 Dec 2026, David). It said "choose the
 * presentation that makes the answer clearer or more useful", which made text the default as the
 * rule about components did. Now it says that rule's flip in a sentence (`COMPONENT_GUIDANCE`: the
 * shapes, text for what is only words or once the person asks for it, one piece per reply), so the
 * three texts that say when to draw (that rule, the artifacts section's quick line, and this) agree.
 * The full shape list rides once, in the rule about components; this names the shapes in a few words.
 */
export const NATIVE_UI_WHEN = `Draw an answer that has a shape (figures, items with the same fields, items to pick from, tasks to tick off, one thing such as a meeting, a plan over time, a trade-off, a status, information you need from the person) without waiting for the person to ask for particular components, and do not ask permission just to choose which components to use. Answer in text what is only words, advice about a decision included, and everything once the person asks for text. Draw an answer here in this conversation, research and analysis included: one piece per reply, the smallest that fits. Something to keep, save or share, a document or a website asked for, or something significant and self-contained the person asks you to write or make goes in an artifact when your instructions offer one, and when they say to ask where the person wants it, ask: do that rather than drawing it here. Where the generative UI guide lists a "canvas" target, draw there only when the person asks for the answer on the side or your instructions say to, as that target's description says; otherwise an answer, however many views it has, is drawn here.

When an interface is useful, draw native A2UI in this conversation with render_ui and target chat, using only the catalog's components and functions. Once you decide to draw, read how with read_ui_guide, then draw. An interactive answer should use the native controls and bindings, rather than an HTML or HtmlView substitute or a static gallery chart. Purpose-built tools still handle the real records and actions they are granted for. Render a requested interface yourself; research with your tools when needed rather than delegating its presentation to another Bot.`;

/**
 * What the model is told the side canvas is, and when to use it, as the `"canvas"` target's
 * description: the conversation screen registers it (`app/src/components/channels/canvas.tsx`), the
 * generative UI guide lists it, and the server repeats it in `render_ui`'s `target` parameter. Kept
 * here, beside the rule every run carries, so the two say the same thing.
 *
 * USED WHEN ASKED, NOT BY DEFAULT (12 Dec 2026, decision D-3, Claude's rule). It used to say "Every
 * data analysis goes here", and after D-3 moved research and analysis into the conversation this
 * still sent them to the canvas: on staging candidate 5, PX-53 ("is anything behind on the roadmap?")
 * went to a canvas nobody asked for, on GPT and on Claude, where drawing it took about four of the
 * Claude run's seven minutes; Claude.ai answered the same task in the chat in 41 seconds. Claude
 * draws its visuals in the chat and makes an artifact only for content that is "significant and
 * self-contained" (support.claude.com/en/articles/9487310); ChatGPT's canvas is trained not to open
 * for general questions (openai.com/index/introducing-canvas). Read 12 Dec 2026. So the canvas is a
 * place the person or the Bot's own instructions choose (a business intelligence Bot does), and an
 * answer otherwise stays in "chat". `shared/tests/answer-placement.test.ts` holds every text to this.
 */
export const CANVAS_DESCRIPTION =
  'A canvas beside the conversation. Draw here only when the person asks to see the answer on the side or in the canvas, or your instructions say to use it. Otherwise draw in "chat": an answer to what they asked, research and analysis included, goes in "chat" however many views it has, and a document, page or anything to keep, save or share is an artifact. One surface per question, with a descriptive surfaceId. Start its root Column with a Title (size "xl") that names the answer; put no Card around the whole surface, the canvas is its frame. For a follow-up that changes the period, grouping or a filter, update the same surface with updateComponents or updateDataModel and target "canvas": never send createSurface again for an id that exists, and never draw the answer twice. If a part was rejected, send the corrected part to the same surface. Keep your reply in the chat to two or three sentences; the figures live in the canvas.';

/** How to make an interface worth using. Given with the guide, before the Bot draws. */
export const NATIVE_UI_HOW = `How to make the interface worth using:

The conversation already shows every interface you draw inside a card of its own, so the top level of a surface needs no Card or bordered Box: start it with a Column. Use a Card only as one of several panels side by side, such as cards in a Grid. Make the interface useful to work with. Start with a short takeaway, then put the primary controls and the results they change before supporting explanation. Use compact Tabs with genuinely different panels when they help. For a reusable plan, identify what the person will change, choose or check off, and build that behavior into the first answer. A follow-up button alone does not make a plan interactive. Give controls clear labels and keep editable values out of static titles.

Make interactivity real. Initialize the data model, bind inputs with @path, and derive dependent results with the supplied value functions. Use calc for arithmetic and formatNumber or formatString for display, with arguments under args. A guest-count edit should update shopping quantities locally; an edited cost should update the total locally. Bind each CheckBox value to its own boolean path. Give Tabs real child panel ids. Use Breakdown for editable parts and a live total when that component is supplied. Do not invent JavaScript, array mapping or unsupported props.

Prefer the native Chart component for numeric bar, line, pie and donut charts when supplied. For a pie, use chartType pie, category/value data, xKey and a numeric series; include a legend and tooltip. The host supplies chart colors. Its neutral surrounding surfaces do not forbid meaningful color in native charts or Svg shapes. Keep labels and values accessible, preserve the data when changing presentation, and do not hand-estimate wedge geometry. HTML iframe CSS and grayscale instructions do not apply to native A2UI components, which use the host theme.

For an answer about business figures, use the catalog's BI components when they are supplied. Lead with KpiCard for each headline figure, giving the raw value, or the count and its total, and the previous period's value so the change is computed for you. Rank categories with a horizontal bar Chart, show a trend with a line Chart, and give the exact values in a Table. Keep the filters the figures depend on in view with FilterBar, and end with SourceNote: the source, date range, units and filters the figures are for.

Keep research proportionate to the request. Check current facts and uncertain claims using primary sources and working links beside the relevant material. Answer settled knowledge directly. Label estimates, sample data, assumptions and missing information. Never invent data or scientific controls to justify a chart. Ask a focused question only when the missing fact would materially change the answer; otherwise make a reasonable assumption and show it.

Follow the supplied A2UI protocol, including version 1.0 on every operation. Revise an existing interface with its surface id and the person's current values instead of replacing it unnecessarily. Buttons must carry the relevant current values and do what their label promises. An action that only asks you to revise a plan must not promise saving, booking or publishing. Check operation results before claiming an update applied; if it was rejected, say so plainly. Keep surrounding prose brief and state what you could not confirm.`;

/**
 * What a run offered the native catalog is told of the HTML design guide, in its place: the guide
 * is for sandboxed HTML only, and is read on request (`read_guide('html')`).
 *
 * WITH THE ONE LIMIT A BOT CAN'T DRAW AROUND (20 Dec 2026). A Bot that drew HTML without reading the
 * guide put photos from the web in it, which the frame refuses, and every picture was an empty grey
 * box. So the guide's rule about pictures from other websites is said here too, word for word
 * (`HTML_PICTURES_RULE`), with where a photo from the web does show: render_ui's Image, which holds it
 * behind Show image (`app/src/lib/copilot/a2ui-media.tsx`).
 *
 * INSIDE THE PREFIX BUDGET (20 Dec 2026). Every run carries this line, so its size is paid on every
 * call. Saying the rule with its workarounds and "where the person can show it" took it from 44 to 96
 * tokens (o200k_base) and put a person's first call 36 over its committed ceiling. The leaders keep
 * what is always sent to the few words the model can't work out, and load the how when it is needed
 * (Anthropic, "Effective context engineering for AI agents": "the smallest possible set of high-signal
 * tokens"; Agent Skills' progressive disclosure, a name and description up front and the body on
 * request; read 20 Dec 2026). So this says the limit and the one alternative in 48 tokens, and the
 * workarounds stay in the guide.
 */
export const HTML_GUIDE_POINTER = `Sandboxed HTML (generateSandboxedUi or HtmlView) has its own design rules: read_guide('html') before drawing it. ${HTML_PICTURES_RULE} render_ui's Image shows a web photo.`;

/** The native catalog's tool, which {@link NATIVE_UI_WHEN} is the guidance for. */
export const NATIVE_UI_TOOL = "render_ui";

/** CopilotKit's sandboxed HTML tool, which the HTML design guide is for. */
export const SANDBOXED_UI_TOOL = "generateSandboxedUi";

/** The description of the AG-UI context entry that carries {@link NATIVE_UI_WHEN}. */
export const NATIVE_UI_GUIDANCE_DESCRIPTION =
  "Native generative UI guidance: when to answer with render_ui.";

/**
 * The description of the AG-UI context entry that carries the HTML design guide: CopilotKit's own
 * words, as its React provider sends the guide (`openGenerativeUI.designSkill`), so an entry the
 * browser sends and one the server writes are the same entry.
 */
export const HTML_DESIGN_GUIDANCE_DESCRIPTION =
  "Design guidelines for the generateSandboxedUi tool. Follow these when building UI.";

/** The descriptions of every entry {@link generativeUiGuidance} writes. */
export const GENERATIVE_UI_GUIDANCE_DESCRIPTIONS: ReadonlySet<string> = new Set(
  [HTML_DESIGN_GUIDANCE_DESCRIPTION, NATIVE_UI_GUIDANCE_DESCRIPTION],
);

/**
 * The generative UI guidance for a run that holds these tools, as AG-UI context entries, in the
 * order the browser has always sent them: the HTML design guide where the run holds the sandboxed
 * HTML tool (the pointer to it where the native catalog is held too, as the browser sends it), then
 * when to draw with the native catalog where the run holds `render_ui`.
 *
 * KEYED TO THE TOOLS, NOT TO WHO STARTED THE RUN (2 Jan 2027). The browser used to be the only
 * sender: a run the server started (a turn carried on, a queued turn, a routine) or a chat begun
 * from the phone was sent none, so the Bot was offered `render_ui` with nothing saying when to draw,
 * and the engine's system text, which renders every context entry, changed between a person's run
 * and the server's next one (staging 1.5 build 347: the cache read 31,389 tokens of 156,232). The
 * server writes these from here on every request (`@openbot/toolkit/tool-list-kept`), so every Bot,
 * built-in or connected over AG-UI, is told the same words whoever starts the run.
 */
export function generativeUiGuidance(
  tools: Iterable<string>,
): { description: string; value: string }[] {
  const held = new Set(tools);
  const native = held.has(NATIVE_UI_TOOL);
  return [
    ...(held.has(SANDBOXED_UI_TOOL)
      ? [
          {
            description: HTML_DESIGN_GUIDANCE_DESCRIPTION,
            value: native ? HTML_GUIDE_POINTER : HTML_DESIGN_GUIDE,
          },
        ]
      : []),
    ...(native
      ? [
          {
            description: NATIVE_UI_GUIDANCE_DESCRIPTION,
            value: NATIVE_UI_WHEN,
          },
        ]
      : []),
  ];
}
