/**
 * A step whose answer is drawn as a card of its own, rather than as its line: an app the Bot couldn't use (its
 * access card, ./components/app-access-card.tsx) or an item it raised (`suggest_next_step`, its card in
 * ./check-ins.tsx). A conversation of one draws it from a tool line or a live run's step (../live-run.ts `stepCard`), a
 * shared conversation from a step its line saved or a run it follows: the same card, from the same answer.
 */
import { appPromptOf } from "./app-access";
import { NextStepCard } from "./check-ins";
import { AppAccessCard } from "./components/app-access-card";
import { suggestedItemOf } from "./proactivity";

/** The card a step's answer asks for, or null where it asks for none. */
export function StepCard({
  text,
  stepId,
  here,
}: {
  /** The step's answer. */
  text: string;
  /** The step the card was drawn for. */
  stepId: string;
  /** The conversation it is in. */
  here?: string;
}) {
  const card = appPromptOf(text);
  if (card) return <AppAccessCard card={card} stepId={stepId} />;
  const raised = suggestedItemOf(text);
  if (raised) return <NextStepCard itemId={raised} here={here} />;
  return null;
}
