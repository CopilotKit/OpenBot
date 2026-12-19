import { mutationOptions, type QueryClient } from "@tanstack/react-query";
import {
  createEventWakeUp,
  deleteEventWakeUp,
  testEventWakeUp,
} from "@/lib/api/generated/event-wake-ups/event-wake-ups";
import type {
  EventWakeUpSource,
  EventWakeUpTest,
} from "@/lib/api/generated/model";
import { idempotencyKey, organizationId } from "@/lib/api/request";
import { botProactivityKeys } from "@/lib/bot-proactivity/queries";
import { inBackground } from "@/lib/in-background";
import {
  createProactiveSetting,
  type ProactiveSetting,
  proactiveKeys,
  updateProactiveSetting,
} from "@/lib/proactive";

/** A change to a Bot's checks, read again everywhere they are listed, without waiting. */
const settle = (queryClient: QueryClient) => () =>
  inBackground(
    queryClient.invalidateQueries({ queryKey: proactiveKeys.settings }),
    queryClient.invalidateQueries({ queryKey: proactiveKeys.suggestions }),
  );

/** What the Proactive switch sends: the Bot, on or off, and its checks as the tab read them. */
export type SetProactiveInput = {
  botId: string;
  on: boolean;
  checks: readonly ProactiveSetting[];
};

/**
 * The Proactive switch. On: every check of the Bot is turned on, or, for a Bot with none, one is
 * made that watches everything it can read. Off: every check is turned off. Each check keeps what
 * it watches and how often, and the Bot keeps what it has learned, for when it is turned back on.
 */
export const setProactiveMutationOptions = (queryClient: QueryClient) =>
  mutationOptions({
    mutationFn: async ({ botId, on, checks }: SetProactiveInput) => {
      if (on && checks.length === 0) {
        await createProactiveSetting({ botId });
        return;
      }
      for (const check of checks)
        if (check.enabled !== on)
          await updateProactiveSetting(check.id, { enabled: on });
    },
    onSuccess: settle(queryClient),
  });

/** What Add focus sends: what to watch and what to look for there, in the person's words. */
export type AddFocusInput = {
  botId: string;
  subject: string;
  focus: string;
  /** How often the Bot's other checks look, for a Bot on its own schedule. */
  intervalMinutes?: number;
};

/**
 * Add a focus: a new check of the Bot on one thing, and what to look for there. One on a thing the
 * Bot already watches is refused, and the server says so. It looks as often as the Bot's other
 * checks; a Bot that reports to the Chief of Staff looks on its schedule whatever this says.
 */
export const addFocusMutationOptions = (queryClient: QueryClient) =>
  mutationOptions({
    mutationFn: ({ botId, subject, focus, intervalMinutes }: AddFocusInput) =>
      createProactiveSetting(
        {
          botId,
          subject: subject.trim(),
          focus: focus.trim(),
          ...(intervalMinutes ? { intervalMinutes } : {}),
        },
        { refuseExisting: true },
      ),
    onSuccess: settle(queryClient),
  });

/** What Schedule sends: how often, for every check of the Bot. */
export type SetScheduleInput = {
  checks: readonly ProactiveSetting[];
  minutes: number;
};

/** How often a Bot looks on its own schedule: every one of its checks, together. */
export const setScheduleMutationOptions = (queryClient: QueryClient) =>
  mutationOptions({
    mutationFn: async ({ checks, minutes }: SetScheduleInput) => {
      for (const check of checks)
        if (check.intervalMinutes !== minutes)
          await updateProactiveSetting(check.id, { intervalMinutes: minutes });
    },
    onSuccess: settle(queryClient),
  });

/**
 * A draft event wake-up, as Add event holds it: where the event comes from, which event, and the
 * person's words an event must match. The same draft is tested and then saved.
 */
export type EventDraft = {
  checkInId: string;
  source: EventWakeUpSource;
  /** For source app, the connected app's id. */
  app?: string;
  eventType?: string;
  condition?: string;
  /** Linear, Sentry or PagerDuty only: the signing secret the sender made. */
  secret?: string;
};

const request = ({ source, app, eventType, condition }: EventDraft) => ({
  source,
  ...(app ? { app } : {}),
  ...(eventType?.trim() ? { eventType: eventType.trim() } : {}),
  ...(condition?.trim() ? { condition: condition.trim() } : {}),
});

/**
 * Test: the draft tried against the last few real events of its kind, saying which would have woken
 * the Bot and why, as Lindy's dry run and Grok Bot's Test run do. Saves nothing; each event with a
 * condition costs one small model call and no look.
 */
export const testEventMutationOptions = () =>
  mutationOptions({
    mutationFn: (draft: EventDraft): Promise<EventWakeUpTest> =>
      testEventWakeUp(organizationId(), draft.checkInId, request(draft), {
        "Idempotency-Key": idempotencyKey(),
      }),
  });

/**
 * Add event: the draft saved on the check, so the event wakes it from now on. For a sender that
 * posts to an address OpenBot gives, the answer has the address, and for GitHub and a generic
 * webhook the signing secret, once.
 */
export const addEventMutationOptions = (queryClient: QueryClient) =>
  mutationOptions({
    mutationFn: (draft: EventDraft) =>
      createEventWakeUp(
        organizationId(),
        draft.checkInId,
        {
          ...request(draft),
          ...(draft.secret?.trim() ? { secret: draft.secret.trim() } : {}),
        },
        { "Idempotency-Key": idempotencyKey() },
      ),
    onSuccess: () =>
      inBackground(
        queryClient.invalidateQueries({
          queryKey: botProactivityKeys.wakeUpsAll,
        }),
      ),
  });

/** Stop an event waking the check. What it already woke stays in the Bot's recent looks. */
export const removeEventMutationOptions = (queryClient: QueryClient) =>
  mutationOptions({
    mutationFn: ({ checkInId, id }: { checkInId: string; id: string }) =>
      deleteEventWakeUp(organizationId(), checkInId, id, {
        "Idempotency-Key": idempotencyKey(),
      }),
    onSuccess: () =>
      inBackground(
        queryClient.invalidateQueries({
          queryKey: botProactivityKeys.wakeUpsAll,
        }),
      ),
  });
