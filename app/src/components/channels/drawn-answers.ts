import type { ActivityMessage, ToolCall } from "@ag-ui/core";
import { NOT_SHOWN } from "@openbot/shared/component-markers";
import type { TranscriptItem } from "./tool-activity";

/**
 * THE ANSWERS A BOT DREW IN THE CONVERSATION, AND WHAT "MAKE THIS AN ARTIFACT" SAYS FOR EACH.
 *
 * A drawn answer lives in the conversation only, as Claude's custom visuals do ("ephemeral by
 * default": support.claude.com/en/articles/13979539). Claude offers "Save as artifact" on each
 * visual; OpenBot offers "Make this an artifact" under each drawn answer. Pressing it sends the Bot
 * an ordinary message from the person, which every Bot answers the same way, over plain AG-UI, with
 * the `artifact_create` it already holds. Nothing here talks to the server.
 *
 * Drawn means one of:
 * - an interface from the native catalog (`render_ui`), which arrives as a `generative-ui-surface`
 *   activity (`a2ui-surface` from older runtimes);
 * - an HTML interface (`generateSandboxedUi`), an `open-generative-ui` activity;
 * - a component call that put something on screen: a gallery chart or card, or a component published
 *   in the Playground. Each of those answers its call by saying it is on screen for the person when
 *   it drew, and with something else when it didn't (refused, wrong arguments, or a decision, whose
 *   answer is the person's choice). So that sentence is what says it drew, whichever drew it.
 *
 * Never a text answer and never an artifact's own card: an artifact is already kept.
 */

/** The activities that are an interface a Bot drew. */
const DRAWN_ACTIVITIES: ReadonlySet<string> = new Set([
  "generative-ui-surface",
  "a2ui-surface",
  "open-generative-ui",
]);

/**
 * How every component that drew answers its call (`gallery-tools.tsx`, `sandboxed-tools.tsx`): its
 * first sentence says it is on screen for the person ("It is now on screen for the person.", "The
 * report is on screen for the person, filled with…"). A refusal, wrong arguments and a call made too
 * early each open with what went wrong instead, and say nothing is on screen later, if at all.
 */
const SAYS_ON_SCREEN =
  /^(?!Nothing\b)[^.]*\b(?:is|are) (?:now )?on screen for the person\b/;

/** A tool result's words: frontend tools' strings sometimes arrive JSON-quoted. */
function resultWords(result: string): string {
  if (!result.startsWith('"')) return result;
  try {
    const parsed: unknown = JSON.parse(result);
    return typeof parsed === "string" ? parsed : result;
  } catch {
    return result;
  }
}

/** Whether a component call put something on screen. */
export function drewOnScreen(result: string | undefined): boolean {
  if (result === undefined) return false;
  const words = resultWords(result).trim();
  return !words.startsWith(NOT_SHOWN) && SAYS_ON_SCREEN.test(words);
}

/** The longest title the message names; a longer one is cut at a word. */
const TITLE_MAX = 60;

function tidy(title: unknown): string | undefined {
  if (typeof title !== "string") return undefined;
  const words = title.replace(/\s+/g, " ").trim();
  if (words === "") return undefined;
  if (words.length <= TITLE_MAX) return words;
  const cut = words.slice(0, TITLE_MAX);
  const space = cut.lastIndexOf(" ");
  return `${(space > TITLE_MAX / 2 ? cut.slice(0, space) : cut).trimEnd()}…`;
}

function parsedArgs(call: ToolCall): Record<string, unknown> {
  try {
    const parsed: unknown = JSON.parse(call.function.arguments || "{}");
    return parsed && typeof parsed === "object"
      ? (parsed as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}

type SurfaceComponent = Record<string, unknown> & { component?: unknown };

/**
 * The components an A2UI surface shows now, in the order the Bot first wrote them: those a
 * `createSurface` carried inline and those `updateComponents` sent, each as its latest version, so a
 * follow-up that renamed the heading is read by its new name.
 */
function surfaceComponents(content: unknown): SurfaceComponent[] {
  const operations = (content as { operations?: unknown } | null)?.operations;
  if (!Array.isArray(operations)) return [];
  const byId = new Map<unknown, SurfaceComponent>();
  const unnamed: SurfaceComponent[] = [];
  for (const operation of operations) {
    const part = operation as {
      createSurface?: { components?: unknown };
      updateComponents?: { components?: unknown };
    } | null;
    const components =
      part?.updateComponents?.components ?? part?.createSurface?.components;
    if (!Array.isArray(components)) continue;
    for (const component of components as SurfaceComponent[]) {
      if (!component || typeof component !== "object") continue;
      if (typeof component.id !== "string") unnamed.push(component);
      // A Map keeps the place a key was first set; setting it again only changes its value.
      else byId.set(component.id, component);
    }
  }
  return [...byId.values(), ...unnamed];
}

/** The canvas's target id, as the run names it to the model (canvas.tsx). */
export const CANVAS_TARGET = "canvas";

/**
 * Whether an activity is a canvas surface that has nothing to show yet: its `createSurface` arrived
 * with no components and no root has followed. It has no row in the conversation until its root
 * arrives (`toVisibleChatItems`); a card for it would open an empty canvas.
 */
export function isEmptyCanvasSurface(message: {
  role?: unknown;
  activityType?: unknown;
  content?: unknown;
}): boolean {
  if (message.role !== "activity") return false;
  if (message.activityType !== "generative-ui-surface") return false;
  const content = message.content as { target?: unknown } | null | undefined;
  return content?.target === CANVAS_TARGET && !surfaceHasRoot(content);
}

/**
 * Whether an A2UI surface has anything to show: a component with id "root", inline in its
 * `createSurface` or sent by `updateComponents`. The runtime accepts a `createSurface` with no
 * components, and until its root arrives the surface draws nothing: the canvas neither opens for it
 * nor gets a card in the conversation.
 */
export function surfaceHasRoot(content: unknown): boolean {
  return surfaceComponents(content).some(
    (component) => component.id === "root",
  );
}

const HEADING_SIZES = new Set(["lg", "xl", "2xl", "3xl", "4xl"]);

/**
 * An A2UI surface's heading: a Card's title, or its first heading line of text (a Title, a heading
 * variant, a strong or large line, or a Markdown heading). Exported for the canvas, whose card in the
 * conversation and whose header are named by it.
 */
export function surfaceTitle(content: unknown): string | undefined {
  const components = surfaceComponents(content);
  for (const component of components)
    if (component.component === "Card") {
      const title = tidy(component.title);
      if (title) return title;
    }
  for (const component of components) {
    if (component.component === "Title") {
      const title = tidy(component.text);
      if (title) return title;
    }
    if (component.component !== "Text") continue;
    const markdownHeading =
      typeof component.text === "string" && /^\s*#{1,3}\s/.test(component.text);
    const heading =
      markdownHeading ||
      component.strong === true ||
      (typeof component.size === "string" &&
        HEADING_SIZES.has(component.size)) ||
      (typeof component.variant === "string" &&
        /^h[1-3]$/.test(component.variant));
    if (!heading) continue;
    const title = tidy(
      markdownHeading
        ? String(component.text)
            .trim()
            .split("\n")[0]
            ?.replace(/^#{1,3}\s+/, "")
            .replace(/\*\*/g, "")
        : component.text,
    );
    if (title) return title;
  }
  return undefined;
}

/** An HTML interface's heading: its first `<h1>` to `<h3>`, as words. */
function htmlTitle(content: unknown): string | undefined {
  const html = (content as { html?: unknown } | null)?.html;
  const source = Array.isArray(html) ? html.join("") : "";
  const match = /<h[1-3][^>]*>([\s\S]*?)<\/h[1-3]>/i.exec(source);
  return tidy(match?.[1]?.replace(/<[^>]*>/g, ""));
}

/**
 * A drawn answer, by its row, with the title it shows when one can be read, and the id it was drawn
 * under (`surfaceId`), the id a Bot names as artifact_create's `drawing`:
 * - an interface from the native catalog: the surface id the Bot chose;
 * - an HTML interface and a component call: the id of the call that drew it (`drawingIdOf`).
 * Each is kept with the conversation, so the row finds its artifact again after a reload.
 */
export type DrawnAnswer = { id: string; title?: string; surfaceId?: string };

/**
 * The end the runtime puts on the id of the activity it draws an HTML interface as: the call's own id,
 * then this (`@copilotkit/shared` open-generative-ui middleware: `${toolCallId}-activity`).
 */
const HTML_ACTIVITY_SUFFIX = "-activity";

/**
 * The id an HTML interface was drawn under: the id of the `generateSandboxedUi` call that wrote it,
 * which the Bot holds in its own history and names as artifact_create's `drawing`. Read from its
 * activity's id, which the runtime makes from that call's and the conversation keeps.
 */
export function drawingIdOf(activityId: string): string | undefined {
  if (!activityId.endsWith(HTML_ACTIVITY_SUFFIX)) return undefined;
  const call = activityId.slice(0, -HTML_ACTIVITY_SUFFIX.length);
  return call === "" ? undefined : call;
}

function drawnActivity(message: ActivityMessage): DrawnAnswer | undefined {
  if (!DRAWN_ACTIVITIES.has(message.activityType)) return undefined;
  const content = message.content as Record<string, unknown> | undefined;
  // Not while it is still being drawn, nor once it failed to draw.
  if (content?.generating === true) return undefined;
  if (content?.status === "error" || content?.status === "failed")
    return undefined;
  const title =
    message.activityType === "open-generative-ui"
      ? htmlTitle(content)
      : surfaceTitle(content);
  const surfaceId =
    message.activityType === "open-generative-ui"
      ? drawingIdOf(message.id)
      : typeof content?.surfaceId === "string" && content.surfaceId !== ""
        ? content.surfaceId
        : undefined;
  return {
    id: message.id,
    ...(title ? { title } : {}),
    ...(surfaceId ? { surfaceId } : {}),
  };
}

/** The id each drawn answer was drawn under, by its row, for those that have one. */
export function drawnSurfaceIds(
  items: readonly TranscriptItem[],
): Map<string, string> {
  return new Map(
    drawnAnswers(items).flatMap((answer) =>
      answer.surfaceId ? [[answer.id, answer.surfaceId] as const] : [],
    ),
  );
}

function drawnCall(
  id: string,
  call: ToolCall,
  result: string | undefined,
): DrawnAnswer | undefined {
  if (!drewOnScreen(result)) return undefined;
  const args = parsedArgs(call);
  const title = tidy(args.title) ?? tidy(args.heading);
  // Drawn under the call's own id, which the Bot names as artifact_create's `drawing`.
  return {
    id,
    ...(title ? { title } : {}),
    ...(call.id ? { surfaceId: call.id } : {}),
  };
}

/** The drawn answers among a transcript's rows, top to bottom. */
export function drawnAnswers(items: readonly TranscriptItem[]): DrawnAnswer[] {
  return items.flatMap((item) => {
    if (item.kind === "activity") return drawnActivity(item.message) ?? [];
    if (item.kind === "tool")
      return drawnCall(item.id, item.toolCall, item.result) ?? [];
    // A lone call is drawn alone; a folded run of steps is not one drawn answer.
    if (item.kind === "tools" && item.steps.length === 1) {
      const [step] = item.steps;
      return step ? (drawnCall(item.id, step.toolCall, step.result) ?? []) : [];
    }
    return [];
  });
}

const ORDINALS = [
  "first",
  "second",
  "third",
  "fourth",
  "fifth",
  "sixth",
  "seventh",
  "eighth",
  "ninth",
  "tenth",
];

/**
 * What the person asks, for each drawn answer, by its row: short, in their voice, and naming which
 * one when there are several. By its title where it has one no other drawn answer shares, else by
 * where it is: the only one, the last one, or the second.
 */
export function makeArtifactAsks(
  items: readonly TranscriptItem[],
): Map<string, string> {
  const drawn = drawnAnswers(items);
  const titles = new Map<string, number>();
  for (const answer of drawn)
    if (answer.title)
      titles.set(answer.title, (titles.get(answer.title) ?? 0) + 1);
  return new Map(
    drawn.map((answer, index) => {
      const named =
        answer.title !== undefined && titles.get(answer.title) === 1
          ? answer.title
          : undefined;
      const ask = named
        ? `Make “${named}” an artifact.`
        : drawn.length === 1
          ? "Make what you drew an artifact."
          : index === drawn.length - 1
            ? "Make the last thing you drew an artifact."
            : `Make the ${ORDINALS[index] ?? `number ${index + 1}`} thing you drew an artifact.`;
      return [answer.id, ask];
    }),
  );
}
