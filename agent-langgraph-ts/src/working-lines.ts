/**
 * The lines a model marks as about its work (OpenAI's `phase: "commentary"`), as the person sees them:
 * a progress line in the turn's fold, never the Bot's answer. The rule, and why, is shared with every
 * engine and app (shared/progress-update.ts `isWorkingPhase`).
 *
 * HOW A MARK ARRIVES. @langchain/openai 1.8 streams a Responses message item's `phase` as a text part
 * with no words of its own (`{type: "text", text: "", phase}`), at `response.output_item.added`,
 * before that message's words; its words then arrive with no mark. So a mark says what every word
 * after it is, until the next message begins (the next mark). A model that marks one message marks
 * them all; a message with no mark is words, as every model's were before.
 *
 * WHAT THIS DOES WITH THEM. A marked line is held until its message ends (the next message, a call
 * starting, the step's end), then said once, whole, as Claude's progress updates are
 * (progress-updates.ts): on AG-UI's reasoning channel, before the call it introduces. One that is not
 * a progress line (empty, or about its own input) is dropped, by the same rule. A step that ends the
 * turn with a marked line and nothing else (no call, no words of its own) says that line as its words,
 * so no turn ends silent. Each line said goes back to the model with the step, as it wrote it
 * (reasoning.ts `withWorkingLines`).
 */
import {
  isProgressLine,
  isWorkingPhase,
} from "../../shared/progress-update.ts";

type Part = Record<string, unknown>;

/** The mark a chunk's content starts a new message with, or undefined where it starts none. */
function markOf(content: unknown): string | undefined {
  if (!Array.isArray(content)) return undefined;
  for (const part of content as Part[])
    if (part && typeof part === "object" && typeof part.phase === "string")
      return part.phase;
  return undefined;
}

export class WorkingLines {
  private phase: string | undefined;
  private held = "";
  /** Every line said as a progress line, in order: what the step carries back to the model. */
  readonly said: string[] = [];
  private readonly say: (line: string) => void;
  private readonly dropped: (text: string) => void;

  constructor(say: (line: string) => void, dropped: (text: string) => void) {
    this.say = say;
    this.dropped = dropped;
  }

  /** The words of this chunk that are the step's own; a marked line's words are held. */
  words(chunk: { content: unknown; text: string }): string {
    const mark = markOf(chunk.content);
    if (mark !== undefined) {
      this.end();
      this.phase = mark;
    }
    const delta = chunk.text;
    if (!delta || !isWorkingPhase(this.phase)) return delta;
    this.held += delta;
    return "";
  }

  /** The line held, said as a progress line (or dropped), and gone from here. */
  end(): void {
    const text = this.held;
    this.held = "";
    if (!text.trim()) return;
    if (!isProgressLine(text)) {
      this.dropped(text);
      return;
    }
    this.said.push(text);
    this.say(text.trim());
  }

  /**
   * The step's end. Where it made a call or said words of its own, the line held is a progress line;
   * where it did neither, the line held is what it ends the turn with, said as its words.
   */
  finish(answered: boolean): string {
    if (answered) {
      this.end();
      return "";
    }
    const text = this.held;
    this.held = "";
    return text;
  }
}
