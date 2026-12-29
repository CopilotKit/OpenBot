/**
 * What a Bot's line in a shared conversation draws for the tools its turn used, as a conversation of one draws each
 * call (../live-run.ts, ../gallery/drawn.ts): a gallery component (a chart, a table, a card, a question) as its card, an
 * answer that names an app the Bot couldn't use or an item it raised as that card, and any other step as its line.
 *
 * Read from the run being followed while it streams (./run-reply.ts), and from the steps the line saved once it is read
 * back. Both are the same calls, keyed by the tool call's id, so a card drawn live is the object the saved line hands
 * over (`drawnCall`), and it isn't drawn again when the line replaces the run. A step a server older than its id saved,
 * or one cut for length, is drawn as its line, as before.
 *
 * Nothing in it is OpenBot's own beyond the tool's name and arguments: a connected AG-UI Bot's calls draw as a built-in
 * Bot's do.
 */
import type {
  ConversationMessage,
  DrawnComponent,
} from "../api/generated/model";
import {
  type Answer,
  answerOf,
  answersOf,
  drawable,
  drawnCall,
  isDecision,
  isDrawn,
  stepCall,
  type ToolCall,
} from "../gallery/drawn";
import { stepCard } from "../live-run";
import type { RunReply } from "./run-reply";

/** A step drawn as its line: what the Bot is doing, then what it did. */
export type LineStep = { id: string; name: string; done: boolean };
/** A step whose answer is drawn as a card of its own (../step-card.tsx). */
export type LineCard = { id: string; text: string };

export type LineDraws = {
  /** The steps drawn as lines, in order. */
  steps: LineStep[];
  /** The gallery components, in the order the Bot drew them. */
  components: DrawnComponent[];
  /** The answers drawn as an app's or an item's card, in order. */
  cards: LineCard[];
  /** The components whose arguments are still arriving. */
  arriving: ReadonlySet<string>;
  /** What the person answered the questions among them, by tool call. */
  answers: ReadonlyMap<string, Answer>;
};

/**
 * Whether a running line is drawn from the run it follows: once the replay holds at least the steps the line saved,
 * as the words take over once they have caught up (`shownText`).
 */
export function followsLive(
  line: Pick<ConversationMessage, "status" | "steps">,
  reply: RunReply | undefined,
): reply is RunReply {
  return (
    line.status === "running" &&
    reply !== undefined &&
    reply.steps.length >= Math.max(line.steps?.length ?? 0, 1)
  );
}

/** A followed run's step as the call it is. */
const liveCall = (step: RunReply["steps"][number]): ToolCall => ({
  id: step.id,
  name: step.name,
  args: step.arguments,
  done: step.done,
  answered: step.result !== undefined,
  ...(step.result === undefined ? {} : { result: step.result }),
});

const NO_CARDS: LineCard[] = [];
const cardsKept = new WeakMap<object, LineCard[]>();

/**
 * The answers among the steps a line saved that are drawn as an app's or an item's card, read once for each list: a
 * group's reply too, which saves its steps and lists no tool lines (app/conversation.tsx).
 */
export function savedCards(
  line: Pick<ConversationMessage, "id" | "steps">,
): LineCard[] {
  const steps = line.steps;
  if (!steps?.length) return NO_CARDS;
  const kept = cardsKept.get(steps);
  if (kept) return kept;
  const cards: LineCard[] = [];
  for (const step of steps) {
    const call = stepCall(step);
    const card = call && !isDrawn(call.name) ? stepCard(call) : undefined;
    if (call && card !== undefined) cards.push({ id: call.id, text: card });
  }
  const out = cards.length ? cards : NO_CARDS;
  cardsKept.set(steps, out);
  return out;
}

/** What the line draws, from the run it follows while it streams, else from what it saved. */
export function lineDraws(
  line: ConversationMessage,
  reply: RunReply | undefined,
): LineDraws {
  const steps: LineStep[] = [];
  const cards: LineCard[] = [];
  const arriving = new Set<string>();
  if (followsLive(line, reply)) {
    const components: DrawnComponent[] = [];
    const answers = new Map<string, Answer>();
    for (const step of reply.steps) {
      const call = liveCall(step);
      if (isDrawn(call.name)) {
        // A component is drawn once what has arrived of its arguments reads; until then nothing is, as in a chat of one.
        const component = drawnCall(call);
        if (component) components.push(component);
        if (!call.done) arriving.add(call.id);
        const answer = isDecision(call.name)
          ? answerOf(call.result)
          : undefined;
        if (answer) answers.set(call.id, answer);
        continue;
      }
      const card = stepCard(call);
      if (card !== undefined) cards.push({ id: call.id, text: card });
      else steps.push({ id: call.id, name: call.name, done: call.done });
    }
    // Anything the line saved that the replay doesn't hold yet stays drawn.
    const live = new Set(components.map((one) => one.toolCallId));
    for (const component of drawable(line))
      if (!live.has(component.toolCallId)) components.push(component);
    const saved = answersOf(line).answers;
    for (const [id, answer] of saved)
      if (!answers.has(id)) answers.set(id, answer);
    return { steps, components, cards, arriving, answers };
  }
  const components = drawable(line);
  const saved = savedCards(line);
  const drawnIds = new Set([
    ...components.map((one) => one.toolCallId),
    ...saved.map((card) => card.id),
  ]);
  (line.steps ?? []).forEach((step, at) => {
    const call = stepCall(step);
    if (call && drawnIds.has(call.id)) return;
    steps.push({ id: `${line.id}:step:${at}`, name: step.name, done: true });
  });
  return {
    steps,
    components,
    cards: saved,
    arriving,
    answers: answersOf(line).answers,
  };
}
