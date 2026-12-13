import type { RunAgentInput } from "@ag-ui/core";
import { GENERATIVE_UI_DESIGN_SKILL } from "./generative-ui";

/**
 * How to answer with the native generative UI catalog (`a2ui.ts`), for every Bot a run offers it to.
 *
 * WHY. The runtime's `render_ui` guide says what the catalog holds and how to call it, not when an
 * interface helps or how to make one worth using. Without this, a Bot handed a request for an
 * interface delegated it, drew an HTML iframe, or followed the iframe's grey chart rules on native
 * charts. Builds on #1764, which gave it to the starter Personal Assistant alone.
 *
 * WHEN IS THE STANDING RULE'S, NOT A LIST. Its first line used to name cases (alternatives, a plan,
 * adjusting assumptions; a quick answer, a fact, a confirmation). It now says only the principle the
 * answer-format rule says (`COMPONENT_GUIDANCE` in `shared/bot-prompt.ts`): draw an interface when
 * it makes the answer clearer or more useful. The rest is how to make one worth using.
 *
 * THE CANVAS, WHERE THE SCREEN HAS ONE. The conversation screen offers a `"canvas"` target
 * (`components/channels/canvas.tsx`), which the generative UI guide lists with its own description.
 * One sentence points an analysis with several views there, so this and the target's description
 * never disagree; where no canvas is offered, the sentence before it stands.
 *
 * HERE, OR AN ARTIFACT. Whether an answer is given in the conversation at all is the artifact rules'
 * call (`ARTIFACT_LINES` in `shared/bot-prompt.ts`), and this defers to them in one sentence. Without
 * it, this said an interactive answer should be drawn while those said "interactive" meant a page,
 * and a Bot asked for an interactive dinner planner made a page every time.
 *
 * EVERY BOT, OVER AG-UI. It travels as an ordinary entry of the run's AG-UI `context`, beside the
 * `render_ui` guide it qualifies, so a built-in Bot and any Bot a person connects are told the same
 * thing the same way. Nothing here asks which Bot the run belongs to, and nothing may: a built-in Bot
 * gets nothing a connected one can't have.
 *
 * THE DESCRIPTION DOES NOT START WITH "OpenBot ". OpenBot's Mastra harness keeps context under that
 * prefix out of the model's instructions (`agent-mastra/src/mastra/index.ts`).
 *
 * This is a prompt, written for a model, not copy a person reads.
 */
export const NATIVE_UI_GUIDANCE = `Choose the presentation that makes the answer clearer or more useful, without waiting for the person to ask for particular components, and do not ask permission just to choose which components to use. Draw a quick answer, one view taken in at a glance, here in this conversation whenever an interface helps. An answer with several views, or an analysis across many figures, goes in an artifact when your instructions offer one, and when they say to ask where the person wants it, ask: do that rather than drawing it here. Where the generative UI guide lists a "canvas" target, an analysis or dashboard with several views is drawn there instead, with render_ui and target canvas, as that target's description says; a document, page or anything to keep or share is still an artifact.

When an interface is useful, draw native A2UI in this conversation with render_ui and target chat. Use only the components and functions of the catalog, as the generative UI guide describes them. When read_ui_guide is offered, read the guide with it once you decide to draw, then draw. An interactive answer should use the native controls and bindings, rather than an HTML or HtmlView substitute or a static gallery chart. Purpose-built tools still handle the real records and actions they are granted for. Render a requested interface yourself; research with your tools when needed rather than delegating its presentation to another Bot.

The conversation already shows every interface you draw inside a card of its own, so the top level of a surface needs no Card or bordered Box: start it with a Column. Use a Card only as one of several panels side by side, such as cards in a Grid. Make the interface useful to work with. Start with a short takeaway, then put the primary controls and the results they change before supporting explanation. Use compact Tabs with genuinely different panels when they help. For a reusable plan, identify what the person will change, choose or check off, and build that behavior into the first answer. A follow-up button alone does not make a plan interactive. Give controls clear labels and keep editable values out of static titles.

Make interactivity real. Initialize the data model, bind inputs with @path, and derive dependent results with the supplied value functions. Use calc for arithmetic and formatNumber or formatString for display, with arguments under args. A guest-count edit should update shopping quantities locally; an edited cost should update the total locally. Bind each CheckBox value to its own boolean path. Give Tabs real child panel ids. Use Breakdown for editable parts and a live total when that component is supplied. Do not invent JavaScript, array mapping or unsupported props.

Prefer the native Chart component for numeric bar, line, pie and donut charts when supplied. For a pie, use chartType pie, category/value data, xKey and a numeric series; include a legend and tooltip. The host supplies chart colors. Its neutral surrounding surfaces do not forbid meaningful color in native charts or Svg shapes. Keep labels and values accessible, preserve the data when changing presentation, and do not hand-estimate wedge geometry. HTML iframe CSS and grayscale instructions do not apply to native A2UI components, which use the host theme.

For an answer about business figures, use the catalog's BI components when they are supplied. Lead with KpiCard for each headline figure, giving the raw value, or the count and its total, and the previous period's value so the change is computed for you. Rank categories with a horizontal bar Chart, show a trend with a line Chart, and give the exact values in a Table. Keep the filters the figures depend on in view with FilterBar, and end with SourceNote: the source, date range, units and filters the figures are for.

Keep research proportionate to the request. Check current facts and uncertain claims using primary sources and working links beside the relevant material. Answer settled knowledge directly. Label estimates, sample data, assumptions and missing information. Never invent data or scientific controls to justify a chart. Ask a focused question only when the missing fact would materially change the answer; otherwise make a reasonable assumption and show it.

Follow the supplied A2UI protocol, including version 1.0 on every operation. Revise an existing interface with its surface id and the person's current values instead of replacing it unnecessarily. Buttons must carry the relevant current values and do what their label promises. An action that only asks you to revise a plan must not promise saving, booking or publishing. Check operation results before claiming an update applied; if it was rejected, say so plainly. Keep surrounding prose brief and state what you could not confirm.`;

/** The guidance's context entry's description. */
export const NATIVE_UI_GUIDANCE_DESCRIPTION =
  "Native generative UI guidance: when to answer with render_ui, and how to make the interface useful.";

/** Put before the HTML design guide on a run that also offers the native catalog. */
export const HTML_ONLY_PREFIX =
  "These design guidelines apply only to sandboxed HTML (generateSandboxedUi or HtmlView), not to native A2UI components drawn with render_ui.";

function record(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

/**
 * Whether this run advertises the native catalog: the generative UI envelope the browser sends as
 * `forwardedProps.copilotkit.ui`, naming at least one catalog. The runtime offers `render_ui` from
 * exactly that, so the guidance goes where the tool goes.
 */
export function offersNativeCatalog(forwardedProps: unknown): boolean {
  const kit = record(record(forwardedProps)?.copilotkit);
  const catalogs = record(record(kit?.ui)?.["1.0"])?.supportedCatalogIds;
  return Array.isArray(catalogs) && catalogs.length > 0;
}

/**
 * The run with the native generative UI guidance in its context, when it advertises the catalog,
 * and the HTML design guide scoped to HTML. Unchanged otherwise, and unchanged when it already
 * carries the guidance (a copied agent runs the middleware twice). Never changes the input it is given.
 *
 * Takes the run alone, not its Bot: whether the guidance is sent must never depend on which Bot it is.
 */
export function withNativeUiGuidance<
  T extends Pick<RunAgentInput, "context" | "forwardedProps">,
>(input: T): T {
  if (!offersNativeCatalog(input.forwardedProps)) return input;
  if (input.context.some((entry) => entry.value === NATIVE_UI_GUIDANCE))
    return input;
  return {
    ...input,
    context: [
      ...input.context.map((entry) =>
        entry.value === GENERATIVE_UI_DESIGN_SKILL
          ? { ...entry, value: `${HTML_ONLY_PREFIX}\n\n${entry.value}` }
          : entry,
      ),
      {
        description: NATIVE_UI_GUIDANCE_DESCRIPTION,
        value: NATIVE_UI_GUIDANCE,
      },
    ],
  };
}
