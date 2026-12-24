import { eventName, whenEvent } from "@openbot/shared/event-name";
import type { ResponsibilityRecord } from "@/lib/responsibilities";

type Source = ResponsibilityRecord["subscriptions"][number]["source"];

/** Each source by the name a person knows it by. */
export const EVENT_SOURCE_LABEL: Record<Source, string> = {
  manual: "Manual",
  slack: "Slack",
  github: "GitHub",
  schedule: "Schedule",
  connector: "Connector",
  webhook: "Webhook",
  linear: "Linear",
  sentry: "Sentry",
  pagerduty: "PagerDuty",
  email: "Email",
};

/**
 * One event a goal listens for, in words: "When a GitHub check finishes".
 *
 * By the one naming rule for an event every surface uses (`shared/event-name.ts`). An event it
 * doesn't know reads "When a GitHub event arrives", never its identifier and never a guess at what
 * it means. `*` is every event from the source. The identifier itself is for the goal's details
 * (`eventDetail`), and the stored and model-facing vocabulary is unchanged.
 */
export function describeEvent(subscription: {
  source: Source;
  eventType: string;
}): string {
  return whenEvent(
    eventName(subscription.source, subscription.eventType.trim()),
  );
}

/** The exact identifier an event arrives with, after its source's name: "GitHub issues.opened". */
export function eventIdentifier(subscription: {
  source: Source;
  eventType: string;
}): string {
  return `${EVENT_SOURCE_LABEL[subscription.source] ?? subscription.source} ${subscription.eventType}`;
}

/**
 * Whether this subscription starts its goal on this OpenBot: its source is one the server matches to
 * subscriptions (`goalEventSources`), or a trigger of that source's kind on the goal delivers its
 * events. `manual` needs neither: Run now names the goal.
 *
 * FOUND 9 DECEMBER 2026: New routine offered "Connected app" and "Slack", and a goal saved that way
 * listed "When a Connected app event arrives" as if it would wake, while nothing ever sent one. Its
 * row now leaves such a subscription out of what starts it, and its page says so.
 *
 * FOUND 10 DECEMBER 2026: the server now listens for a connected app's own event, named by the
 * app's trigger (`GMAIL_NEW_GMAIL_MESSAGE`), while `connector` stays out of `goalEventSources`
 * because New routine doesn't offer it. Every connected-app event was then marked as never starting
 * its goal, the valid ones too. A `connector` subscription is decided by its name alone: a trigger
 * name starts the goal, anything else ("gmail.new_message", a sentence) never does.
 */
export function subscriptionStarts(
  subscription: { source: Source; eventType: string },
  matched: readonly string[],
  triggerKinds: readonly string[] = [],
): boolean {
  if (subscription.source === "connector")
    return CONNECTOR_EVENT_TYPE.test(subscription.eventType);
  return (
    subscription.source === "manual" ||
    matched.includes(subscription.source) ||
    triggerKinds.includes(subscription.source)
  );
}

/**
 * The name of a connected app's event the server listens for: the app's trigger name, as the Bot's
 * goal tools take it (`GMAIL_NEW_GMAIL_MESSAGE`). The server holds a `connector` subscription to the
 * same rule; any other name can never wake its goal.
 */
export const CONNECTOR_EVENT_TYPE = /^[A-Z0-9_]{1,128}$/;

/** "a GitHub", "an Email": the article the label takes. */
function withArticle(label: string): string {
  return /^[AEIOU]/i.test(label) ? `an ${label}` : `a ${label}`;
}

/**
 * Why this subscription never starts its goal, for the goal's Events: what to do instead, in the
 * place the person can do it.
 */
export function neverStartsWords(subscription: { source: Source }): string {
  const label = EVENT_SOURCE_LABEL[subscription.source] ?? subscription.source;
  // A connected app's event that starts nothing is one named wrong: the fix is the app's own name.
  if (subscription.source === "connector")
    return "None of your connectors sends an event by this name, so this never starts the goal. In the goal's conversation, ask the Bot to choose the event from the connector's own list.";
  if (subscription.source === "schedule")
    return `OpenBot isn't sent ${label} events, so this never starts the goal. Add a webhook trigger below if the connector can send one, or run the goal from a routine on a schedule.`;
  return `${label} events start a goal through a trigger, so this never starts it. Add ${withArticle(label)} trigger below.`;
}

/** The same event in one line: the words, and the exact identifier after them. */
export function eventDetail(subscription: {
  source: Source;
  eventType: string;
}): string {
  return `${describeEvent(subscription)} (${eventIdentifier(subscription)})`;
}
