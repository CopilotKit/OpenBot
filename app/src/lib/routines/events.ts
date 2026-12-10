import { eventName, whenEvent } from "@openbot/shared/event-name";
import type { ResponsibilityRecord } from "@/lib/responsibilities";

type Source = ResponsibilityRecord["subscriptions"][number]["source"];

/** Each source by the name a person knows it by. */
export const EVENT_SOURCE_LABEL: Record<Source, string> = {
  manual: "Manual",
  slack: "Slack",
  github: "GitHub",
  schedule: "Schedule",
  connector: "Connected app",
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

/** The same event in one line: the words, and the exact identifier after them. */
export function eventDetail(subscription: {
  source: Source;
  eventType: string;
}): string {
  return `${describeEvent(subscription)} (${eventIdentifier(subscription)})`;
}
