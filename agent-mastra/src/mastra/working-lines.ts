/**
 * The lines a model marks as about its work (OpenAI's `phase: "commentary"`), as the person sees
 * them: a progress line in the turn's fold, never the Bot's words. The rule, and why, is shared with
 * every engine and app (shared/progress-update.ts `isWorkingPhase`).
 *
 * HOW A MARK ARRIVES. The AI SDK streams a Responses message item as a text part, and puts the item's
 * `phase` on the part's start (`providerMetadata.openai.phase`), before its words.
 *
 * WHERE THIS IS DONE. This Bot has no AG-UI edge of its own: OpenBot dials it through
 * `@ag-ui/mastra`, which turns every text part into the Bot's words and every reasoning part into a
 * reasoning message, with the part's provider metadata kept as its encrypted value and read back into
 * a reasoning part on the next run (reasoning-carry.ts). So the model's stream is where the mark can
 * be read, and a reasoning part is how a line reaches AG-UI's reasoning channel and comes back.
 *
 * WHAT THIS DOES WITH THEM (`withWorkingLines`). A marked line is held until what comes after it says
 * what it was, then said once, whole, as a reasoning part: before the call or the words it
 * introduces. One that is not a progress line (empty, or about its own input) is dropped, by the same
 * rule as Claude's progress updates. A step that ends the turn with a marked line and nothing else
 * (no call, no words of its own) says that line as its words, so no turn ends silent. Words with no
 * mark are unchanged.
 *
 * THE MODEL GETS ITS LINE BACK AS IT WROTE IT (`workingLinesAsWritten`). OpenAI asks for it: "If you
 * replay assistant history manually, preserve each original `phase` value. Missing or dropped `phase`
 * can cause preambles to be treated as final answers" (developers.openai.com/api/docs/guides/reasoning,
 * read 1 Jan 2027). The line rides in its reasoning part's metadata, and on every later call it is
 * turned back into the text part it was, marked commentary, in the place the model wrote it. Never
 * sent on as a reasoning part: the AI SDK would send it as a Responses reasoning item, which the API
 * refuses without the id and encrypted content only OpenAI issues. A model that reads no phase (Chat
 * Completions, Claude) is sent it as the words it was, as before the lines were marked. Done as the
 * prompt is built, before Mastra's own history rules, which take reasoning of another maker out of a
 * Claude request and would take the line with it.
 */
import type { InputProcessor } from "@mastra/core/processors";
import {
  isProgressLine,
  isWorkingPhase,
  WORKING_PHASE,
} from "../../../shared/progress-update";

type ProviderOptions = Record<string, Record<string, unknown>>;

type Options = { [key: string]: unknown };

type Model = {
  specificationVersion: string;
  provider: string;
  modelId: string;
  supportedUrls: unknown;
  doGenerate: (options: Options) => PromiseLike<unknown>;
  doStream: (options: Options) => PromiseLike<unknown>;
};

type Part = {
  type?: string;
  id?: string;
  delta?: string;
  text?: string;
  providerMetadata?: ProviderOptions;
  providerOptions?: ProviderOptions;
  [key: string]: unknown;
};

/** Where a line said as a progress line keeps the words the model wrote: this Bot's own metadata. */
const OWN = "openbot";
const LINE = "workingLine";

/** What a step says, reported without its words: how often a model marks its lines is read here. */
const shown = (line: string) =>
  console.log(
    JSON.stringify({
      type: "working-line-shown-as-progress",
      chars: line.length,
    }),
  );
const dropped = (line: string) =>
  console.warn(
    JSON.stringify({
      type: "progress-update-dropped",
      where: "engine",
      chars: line.length,
    }),
  );

/** A marked message, by its text part's id: the part that opened it, and its words so far. */
type Line = { id: string; start: Part; text: string };

/** The parts of one step's stream, with each marked line said where it belongs. */
function workingLinesOf(): TransformStream<Part, Part> {
  /** The marked text part streaming now. */
  let open: Line | undefined;
  /** The last marked line, ended, waiting to learn whether the step goes on past it. */
  let held: Line | undefined;
  /** Reasoning the model streamed after the held line, kept behind it in order. */
  let after: Part[] = [];
  /** Whether the step made a call or said words of its own. */
  let answered = false;

  /** The held line as a progress line (or dropped), then what came after it. */
  const sayHeld = (controller: TransformStreamDefaultController<Part>) => {
    if (held) {
      const { id, text } = held;
      held = undefined;
      if (!isProgressLine(text)) dropped(text);
      else {
        shown(text);
        const span = `${id}:working`;
        const carried = { [OWN]: { [LINE]: text } };
        controller.enqueue({
          type: "reasoning-start",
          id: span,
          providerMetadata: carried,
        });
        controller.enqueue({
          type: "reasoning-delta",
          id: span,
          delta: text.trim(),
        });
        controller.enqueue({
          type: "reasoning-end",
          id: span,
          providerMetadata: carried,
        });
      }
    }
    for (const part of after) controller.enqueue(part);
    after = [];
  };

  /** The step ended on the held line alone: what came after it, then the line as its words. */
  const sayHeldAsWords = (
    controller: TransformStreamDefaultController<Part>,
  ) => {
    const line = held;
    held = undefined;
    for (const part of after) controller.enqueue(part);
    after = [];
    if (!line) return;
    const { phase: _mark, ...openai } =
      line.start.providerMetadata?.openai ?? {};
    const providerMetadata = { ...line.start.providerMetadata, openai };
    controller.enqueue({ ...line.start, providerMetadata });
    controller.enqueue({ type: "text-delta", id: line.id, delta: line.text });
    controller.enqueue({ type: "text-end", id: line.id, providerMetadata });
  };

  const end = (controller: TransformStreamDefaultController<Part>) => {
    if (answered) sayHeld(controller);
    else sayHeldAsWords(controller);
  };

  return new TransformStream<Part, Part>({
    transform(part, controller) {
      const type = part.type ?? "";
      if (type === "text-start") {
        // Whatever follows a held line, a new line included, shows the step went on past it.
        sayHeld(controller);
        if (isWorkingPhase(part.providerMetadata?.openai?.phase))
          open = { id: String(part.id), start: part, text: "" };
        else controller.enqueue(part);
        return;
      }
      if (open && part.id === open.id) {
        if (type === "text-delta") open.text += part.delta ?? "";
        if (type === "text-end") {
          held = open.text ? open : undefined;
          open = undefined;
        }
        return;
      }
      if (held && type.startsWith("reasoning")) {
        after.push(part);
        return;
      }
      if (type === "finish") {
        end(controller);
        controller.enqueue(part);
        return;
      }
      if (
        (type === "text-delta" && part.delta) ||
        type.startsWith("tool-input") ||
        type === "tool-call"
      ) {
        answered = true;
        sayHeld(controller);
      }
      controller.enqueue(part);
    },
    flush: end,
  });
}

/** A model whose stream says each line it marks as about its work as a progress line. */
export function withWorkingLines<M>(model: M): M {
  const inner = model as unknown as Model;
  return {
    specificationVersion: inner.specificationVersion,
    provider: inner.provider,
    modelId: inner.modelId,
    supportedUrls: inner.supportedUrls,
    doGenerate: (options: Options) => inner.doGenerate(options),
    doStream: async (options: Options) => {
      const result = (await inner.doStream(options)) as {
        stream?: ReadableStream<Part>;
      };
      if (!result?.stream) return result;
      return { ...result, stream: result.stream.pipeThrough(workingLinesOf()) };
    },
  } as unknown as M;
}

/** The line a reasoning part carries for the model, or undefined where it is reasoning of its own. */
function lineOf(part: Part): string | undefined {
  const line = part?.providerOptions?.[OWN]?.[LINE];
  return part?.type === "reasoning" && typeof line === "string"
    ? line
    : undefined;
}

/**
 * The prompt with every working line back as the text part the model wrote: marked commentary for
 * a model that reads the mark (`marked`), plain words for one that doesn't. Undefined where the
 * prompt carries none.
 */
export function linesAsWritten<P>(prompt: P, marked: boolean): P | undefined {
  if (!Array.isArray(prompt)) return undefined;
  let found = false;
  const next = prompt.map((message: { role?: string; content?: unknown }) => {
    if (message?.role !== "assistant" || !Array.isArray(message.content))
      return message;
    const content = message.content as Part[];
    if (!content.some((part) => lineOf(part) !== undefined)) return message;
    found = true;
    return {
      ...message,
      content: content.map((part) => {
        const line = lineOf(part);
        if (line === undefined) return part;
        return {
          type: "text",
          text: line,
          ...(marked
            ? { providerOptions: { openai: { phase: WORKING_PHASE } } }
            : {}),
        };
      }),
    };
  });
  return found ? (next as P) : undefined;
}

/**
 * Every call's prompt with the working lines back as the model wrote them (`linesAsWritten`), marked
 * where the call goes to OpenAI's Responses API, the one wire that reads the mark.
 */
export const workingLinesAsWritten: InputProcessor = {
  id: "openbot-working-lines-as-written",
  processLLMRequest({ prompt, model, apiProviderId }) {
    const wire = apiProviderId ?? (model as { provider?: string }).provider;
    const next = linesAsWritten(prompt, wire === "openai.responses");
    return next ? { prompt: next } : undefined;
  },
};
