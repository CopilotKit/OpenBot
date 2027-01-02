import type { RunAgentInput } from "@ag-ui/core";
import {
  HTML_GUIDE_POINTER,
  NATIVE_UI_GUIDANCE_DESCRIPTION as SHARED_NATIVE_UI_GUIDANCE_DESCRIPTION,
  NATIVE_UI_WHEN,
} from "@openbot/shared/native-ui-guidance";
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
 * (`components/channels/canvas.tsx`), which the generative UI guide lists with its own description
 * (`CANVAS_DESCRIPTION`, beside this guidance in `@openbot/shared/native-ui-guidance`). One sentence
 * says the canvas is used only when the person asks for it or the Bot's instructions say to, so this
 * and the target's description never disagree; an answer otherwise is drawn in the chat.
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
 * WHEN HERE, HOW WITH THE GUIDE. Only when to draw travels on every run; how to make an interface
 * worth using is given with the guide a Bot reads before it draws (`@openbot/shared/native-ui-guidance`).
 *
 * This is a prompt, written for a model, not copy a person reads.
 */
export const NATIVE_UI_GUIDANCE = NATIVE_UI_WHEN;

/**
 * The guidance's context entry's description, from the shared definitions the server writes the same
 * entry from, whoever starts the run (`generativeUiGuidance`).
 */
export const NATIVE_UI_GUIDANCE_DESCRIPTION =
  SHARED_NATIVE_UI_GUIDANCE_DESCRIPTION;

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
 * and the HTML design guide in it replaced by a line saying it is for HTML only and read on request
 * (`HTML_GUIDE_POINTER`), as the native guide is (`read_ui_guide`). Unchanged otherwise, and unchanged when it already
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
          ? { ...entry, value: HTML_GUIDE_POINTER }
          : entry,
      ),
      {
        description: NATIVE_UI_GUIDANCE_DESCRIPTION,
        value: NATIVE_UI_GUIDANCE,
      },
    ],
  };
}
