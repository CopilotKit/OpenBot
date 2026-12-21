/**
 * Claude's progress updates: the line a Bot says now and then on a long job, as the person sees it.
 *
 * On Claude Opus 5.5, Sonnet 5.5, Fable 5, 5.1 and 5.2 and Mythos 5.1 and 5.2, the short note the
 * model writes for the person between tool calls comes back as a `thinking` block of its own, just
 * before the `tool_use` it introduces, not as text. At the default `display` its text is empty, so a
 * Bot on those models showed no line at all on a long job. Asked for with
 * `thinking: {type: "adaptive", display: "updates"}` and the beta `thinking-display-updates-2026-08-18`,
 * reasoning blocks stay empty and each progress update carries its summary: "any `thinking` block
 * with non-empty text is a progress update, so render those and nothing else"
 * (https://platform.claude.com/docs/en/build-with-claude/thinking#progress-updates).
 *
 * WHAT THIS ENGINE DOES WITH THEM, and only on a run that asked for them (`showsProgressUpdates`):
 * each one is a status line, sent on AG-UI's reasoning channel (REASONING_START, a reasoning message
 * with the line, REASONING_END) before the TOOL_CALL_START it introduces, and the apps draw it in the
 * turn's fold, never as the Bot's words (`ProgressUpdateLines`). An empty block says nothing, and an
 * update that isn't a progress line (shared/progress-update.ts) is dropped. The model's own message
 * is not touched: the step keeps its signed thinking blocks as Claude sent them, so a step that
 * carries on in the same run passes them back unchanged.
 *
 * IT USED TO BE THE STEP'S WORDS (TEXT_MESSAGE_*, and the message's content in the snapshot). FOUND IN
 * DOGFOODING, 16 Dec 2026: an update's summary, written by a model other than the Bot's, was that model
 * declining to summarize ("The narration you've sent is ... I'll leave it at that rather than invent
 * a rewrite."), and it stood in the conversation as the Bot's answer. Claude and ChatGPT keep what
 * is said about the work in a folded area of its own, apart from the answer.
 *
 * A proxy in front of Claude that refuses the beta or the value is remembered for the life of the
 * process, as one that refuses context editing is, and asked as before.
 */
import { ChatAnthropic } from "@langchain/anthropic";
import type { BaseChatModel } from "@langchain/core/language_models/chat_models";
import { isProgressLine } from "../../shared/progress-update.ts";
import { links, providerWords, statusOf } from "./errors.ts";

/** The beta that `display: "updates"` needs; without it the API refuses the value with a 400. */
export const PROGRESS_UPDATES_BETA = "thinking-display-updates-2026-08-18";

/**
 * The Claude models that write progress updates between tool calls, as Anthropic lists them: Fable
 * 5, 5.1 and 5.2, Mythos 5.1 and 5.2, Opus 5.5 and 5.6, and Sonnet 5.5 and 5.6. Matched by id,
 * after a `provider:` or `anthropic/` prefix, in a gateway's dotted spelling (`claude-opus-5.5`) and
 * with a date or version after it, but never a later minor version (`claude-fable-5-3` is not Fable
 * 5).
 */
const WRITES_UPDATES =
  /(?:^|[^a-z0-9])claude-(?:fable-5(?:-[12])?|mythos-5-[12]|opus-5-[56]|sonnet-5-[56])(?!-\d{1,2}(?:\D|$))(?![a-z0-9.])/;

/** Whether this Claude model writes progress updates between tool calls. */
export function writesProgressUpdates(model: string): boolean {
  const id = model
    .trim()
    .toLowerCase()
    .replace(/(\d)\.(\d)/g, "$1-$2");
  return WRITES_UPDATES.test(id);
}

/**
 * Adaptive thinking with the progress updates' text. @langchain/anthropic 1.6.5 sends `thinking` as
 * it is given (`invocationParams`), and with a beta set it calls the SDK's beta Messages API, whose
 * own types take `display: "updates"`; only LangChain's narrower type for the field lacks it.
 */
const UPDATES = {
  type: "adaptive",
  display: "updates",
} as unknown as ChatAnthropic["thinking"];
const ADAPTIVE = { type: "adaptive" } as ChatAnthropic["thinking"];

/** The addresses that refused progress updates, kept for the life of the process. */
const updatesRefused = new Set<string>();

function addressOf(model: ChatAnthropic): string {
  return model.apiUrl?.trim() || "https://api.anthropic.com";
}

/**
 * A Claude model that writes progress updates, asked for their text: `display: "updates"` on its
 * adaptive thinking and the beta beside any others it sends (effort and context editing are left as
 * they are), unless its address has refused them.
 */
export function withProgressUpdates(model: ChatAnthropic): ChatAnthropic {
  if (!writesProgressUpdates(model.model)) return model;
  if (updatesRefused.has(addressOf(model))) return model;
  model.thinking = UPDATES;
  model.betas = [...(model.betas ?? []), PROGRESS_UPDATES_BETA];
  return model;
}

/** Whether a run on this model asked for progress updates, so its thinking text is the person's. */
export function showsProgressUpdates(model: BaseChatModel): boolean {
  if (!(model instanceof ChatAnthropic)) return false;
  const thinking = model.thinking as { display?: unknown } | undefined;
  return thinking?.display === "updates";
}

/**
 * A proxy in front of Claude that does not take the beta or the `display` value: a 4xx naming
 * either. Anthropic itself refuses `display: "updates"` sent without the beta "with the same 400
 * `invalid_request_error` as an unknown `display` value".
 */
export function refusesProgressUpdates(error: unknown): boolean {
  return links(error).some((link) => {
    const status = statusOf(link);
    const words = `${providerWords(link)} ${String(link.message ?? "")}`;
    return (
      status !== undefined &&
      status < 500 &&
      /thinking-display-updates|thinking\.display|\bdisplay\b/i.test(words)
    );
  });
}

/**
 * Ask this model, and every later one at its address, as before: adaptive thinking, no beta. The
 * run then answers with no progress lines rather than not at all.
 */
export function stopProgressUpdates(model: BaseChatModel): void {
  if (!(model instanceof ChatAnthropic)) return;
  updatesRefused.add(addressOf(model));
  // Whatever else the thinking says (thinking-binding.ts) stays; only `display` goes.
  const { display: _display, ...rest } = (model.thinking ?? {}) as {
    display?: unknown;
  };
  model.thinking = { ...rest, ...ADAPTIVE } as ChatAnthropic["thinking"];
  model.betas = (model.betas ?? []).filter(
    (beta) => beta !== PROGRESS_UPDATES_BETA,
  );
}

type Part = Record<string, unknown>;
type Piece = { block: string; update: boolean; text: string };

/** The words a message's content carries, block by block: its text, and its progress updates. */
function pieces(content: unknown): Piece[] {
  if (typeof content === "string")
    return content ? [{ block: "text", update: false, text: content }] : [];
  if (!Array.isArray(content)) return [];
  const found: Piece[] = [];
  for (const [position, part] of (content as Part[]).entries()) {
    if (!part || typeof part !== "object") continue;
    const block = `${part.index ?? position}`;
    if (part.type === "text" && typeof part.text === "string" && part.text)
      found.push({ block, update: false, text: part.text });
    else if (
      part.type === "thinking" &&
      typeof part.thinking === "string" &&
      part.thinking
    )
      found.push({ block, update: true, text: part.thinking });
  }
  return found;
}

/**
 * The words of a step that asked for progress updates, as they stream: each chunk's text and
 * progress-update text, in order. A progress update is a line of its own, so one is set apart from
 * whatever was said before it, and whatever is said after it, by a blank line.
 */
export class ProgressWords {
  private last: Piece | undefined;

  /** What this chunk adds to the step's words. */
  add(content: unknown): string {
    let said = "";
    for (const piece of pieces(content)) {
      const apart =
        this.last !== undefined &&
        this.last.block !== piece.block &&
        (this.last.update || piece.update);
      said += apart ? `\n\n${piece.text}` : piece.text;
      this.last = piece;
    }
    return said;
  }
}

/**
 * A step's progress updates as they stream, each held until its block ends (a chunk of another block,
 * a call starting, the step's end: `end`), then said as one status line if it is a progress line
 * (shared/progress-update.ts), or dropped. A line is short, and Anthropic says to expect a pause of
 * several seconds before one opens anyway (Thinking, "Streaming thinking"), so holding it to its end
 * costs the person nothing they would see.
 */
export class ProgressUpdateLines {
  private open: { block: string; text: string } | undefined;
  private readonly say: (line: string) => void;
  private readonly dropped: (text: string) => void;

  constructor(say: (line: string) => void, dropped: (text: string) => void) {
    this.say = say;
    this.dropped = dropped;
  }

  /** What this chunk carries: a progress update's text is held; any other block ends the one held. */
  add(content: unknown): void {
    if (!Array.isArray(content)) {
      if (typeof content === "string" && content) this.end();
      return;
    }
    for (const [position, part] of (content as Part[]).entries()) {
      if (!part || typeof part !== "object") continue;
      const block = `${part.index ?? position}`;
      if (this.open && this.open.block !== block) this.end();
      if (
        part.type === "thinking" &&
        typeof part.thinking === "string" &&
        part.thinking
      ) {
        this.open ??= { block, text: "" };
        this.open.text += part.thinking;
      }
    }
  }

  /** The update held, said or dropped. */
  end(): void {
    const held = this.open;
    this.open = undefined;
    if (!held?.text.trim()) return;
    if (isProgressLine(held.text)) this.say(held.text.trim());
    else this.dropped(held.text);
  }
}

/** A whole step's words, exactly as `ProgressWords` streamed them. */
export function progressWords(content: unknown): string {
  return new ProgressWords().add(content);
}
