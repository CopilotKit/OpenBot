import { mutationOptions, type QueryClient } from "@tanstack/react-query";
import {
  draftBotRoutine,
  testBotRoutine,
  updateBotRoutine,
} from "@/lib/api/generated/bot-routine-drafts/bot-routine-drafts";
import { createBotRoutineTrigger } from "@/lib/api/generated/bot-routine-events/bot-routine-events";
import {
  pauseBotRoutineOrTrigger,
  resumeBotRoutineOrTrigger,
} from "@/lib/api/generated/bot-routines-and-triggers/bot-routines-and-triggers";
import type {
  BotRoutineDraftReading,
  BotRoutineItemKind,
  BotRoutineTestRequestWrites,
  UpdateBotRoutineRequest,
} from "@/lib/api/generated/model";
import { idempotencyKey, organizationId } from "@/lib/api/request";
import { inBackground } from "@/lib/in-background";
import { routineKeys } from "@/lib/routines/queries";
import { refreshWhenBotAdminOff } from "./bot-admin-off";
import {
  type BotRoutineDetailRecord,
  type BotRoutineRecord,
  type BotRoutineTestRecord,
  botRoutineKeys,
} from "./queries";

const FALLBACK = "Couldn't change it. Try again.";

/**
 * Pause or resume one of a Bot's routines or triggers, whoever set it up. Immediate; there is no
 * save. The server answers the item as it stands now, which the list shows at once; the rest (the
 * Bot's other items, and its owner's own Routines list) is read again in the background.
 */
export function setBotRoutineOnMutationOptions(queryClient: QueryClient) {
  return mutationOptions({
    mutationFn: async (variables: {
      botId: string;
      kind: BotRoutineItemKind;
      itemId: string;
      on: boolean;
    }): Promise<BotRoutineRecord> =>
      (
        await (variables.on
          ? resumeBotRoutineOrTrigger
          : pauseBotRoutineOrTrigger)(
          organizationId(),
          variables.botId,
          variables.kind,
          variables.itemId,
          { "Idempotency-Key": idempotencyKey() },
          { fallback: FALLBACK },
        )
      ).item,
    onSuccess: (item, { botId, on }) => {
      queryClient.setQueryData<BotRoutineRecord[]>(
        botRoutineKeys.list(botId),
        (items) =>
          items?.map((each) =>
            each.id === item.id && each.kind === item.kind ? item : each,
          ),
      );
      // A draft is one never switched on: once it is, its note goes at once.
      if (item.kind === "routine")
        queryClient.setQueryData<BotRoutineDetailRecord>(
          botRoutineKeys.detail(botId, item.id),
          (routine) =>
            routine
              ? { ...routine, item, draft: on ? false : routine.draft }
              : routine,
        );
      inBackground(
        queryClient.invalidateQueries({ queryKey: botRoutineKeys.all }),
      );
      inBackground(
        queryClient.invalidateQueries({ queryKey: routineKeys.all }),
      );
    },
    onError: (error: Error) => refreshWhenBotAdminOff(error),
  });
}

/** The person's own time zone, as the browser knows it, for a description that names an hour. */
function browserTimeZone(): string | undefined {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || undefined;
  } catch {
    return undefined;
  }
}

/** Puts one routine's detail in its place, and its row in the list (new ones first). */
function keepDetail(
  queryClient: QueryClient,
  botId: string,
  answer: BotRoutineDetailRecord,
) {
  // The row carries whether it is a draft, from a server that says it only on the detail as well.
  const routine = {
    ...answer,
    item: { ...answer.item, draft: answer.item.draft ?? answer.draft },
  };
  queryClient.setQueryData(
    botRoutineKeys.detail(botId, routine.item.id),
    routine,
  );
  queryClient.setQueryData<BotRoutineRecord[]>(
    botRoutineKeys.list(botId),
    (items) => {
      if (!items) return items;
      const at = items.findIndex(
        (each) =>
          each.id === routine.item.id && each.kind === routine.item.kind,
      );
      if (at === -1) return [routine.item, ...items];
      return items.map((each, index) => (index === at ? routine.item : each));
    },
  );
}

/**
 * Draft a routine for the Bot from a description (`draftBotRoutine`). The server reads it: drafted
 * makes it paused, and it goes to the top of the list at once; needsMore, refused and notRoutine make
 * nothing, and the answer says why. One key per press, so a retry of the same press is never read
 * twice.
 */
export function draftBotRoutineMutationOptions(queryClient: QueryClient) {
  return mutationOptions({
    mutationFn: (variables: {
      botId: string;
      description: string;
    }): Promise<BotRoutineDraftReading> => {
      const timezone = browserTimeZone();
      return draftBotRoutine(
        organizationId(),
        variables.botId,
        {
          description: variables.description,
          ...(timezone ? { timezone } : {}),
        },
        { "Idempotency-Key": idempotencyKey() },
        { fallback: "Couldn't draft it. Try again." },
      );
    },
    onSuccess: (reading, { botId }) => {
      if (reading.outcome !== "drafted" || !reading.routine) return;
      keepDetail(queryClient, botId, reading.routine);
      inBackground(
        queryClient.invalidateQueries({ queryKey: botRoutineKeys.list(botId) }),
      );
      inBackground(
        queryClient.invalidateQueries({ queryKey: routineKeys.all }),
      );
    },
    onError: (error: Error) => refreshWhenBotAdminOff(error),
  });
}

/**
 * Make a routine of the Bot that an app event starts (`createBotRoutineTrigger`), from the event
 * picked: paused, listening on the person's own account of the app, posting a new conversation for
 * each event titled from it. It goes to the top of the list at once. One key per press, so a retry
 * of the same press never makes two.
 */
export function createBotRoutineTriggerMutationOptions(
  queryClient: QueryClient,
) {
  return mutationOptions({
    mutationFn: async (variables: {
      botId: string;
      appId: string;
      eventType: string;
    }): Promise<BotRoutineDetailRecord> =>
      (
        await createBotRoutineTrigger(
          organizationId(),
          variables.botId,
          { appId: variables.appId, eventType: variables.eventType },
          { "Idempotency-Key": idempotencyKey() },
          { fallback: "Couldn't make the trigger. Try again." },
        )
      ).routine,
    onSuccess: (routine, { botId }) => {
      keepDetail(queryClient, botId, routine);
      inBackground(
        queryClient.invalidateQueries({ queryKey: botRoutineKeys.list(botId) }),
      );
      inBackground(
        queryClient.invalidateQueries({ queryKey: routineKeys.all }),
      );
    },
    onError: (error: Error) => refreshWhenBotAdminOff(error),
  });
}

/** Change one routine (`updateBotRoutine`): here, where its runs post. */
export function updateBotRoutineMutationOptions(queryClient: QueryClient) {
  return mutationOptions({
    mutationFn: async (variables: {
      botId: string;
      routineId: string;
      change: UpdateBotRoutineRequest;
    }): Promise<BotRoutineDetailRecord> =>
      (
        await updateBotRoutine(
          organizationId(),
          variables.botId,
          variables.routineId,
          variables.change,
          { "Idempotency-Key": idempotencyKey() },
          { fallback: FALLBACK },
        )
      ).routine,
    onSuccess: (routine, { botId }) => {
      keepDetail(queryClient, botId, routine);
      inBackground(
        queryClient.invalidateQueries({ queryKey: routineKeys.all }),
      );
    },
    onError: (error: Error) => refreshWhenBotAdminOff(error),
  });
}

/**
 * Test one routine now, as the person pressing (`testBotRoutine`), with its writes to apps real or
 * simulated. The answer is the test as it starts; its own read follows it to the end.
 */
export function testBotRoutineMutationOptions(queryClient: QueryClient) {
  return mutationOptions({
    mutationFn: async (variables: {
      botId: string;
      routineId: string;
      writes: BotRoutineTestRequestWrites;
    }): Promise<BotRoutineTestRecord> =>
      (
        await testBotRoutine(
          organizationId(),
          variables.botId,
          variables.routineId,
          { writes: variables.writes },
          { "Idempotency-Key": idempotencyKey() },
          { fallback: "Couldn't start the test. Try again." },
        )
      ).test,
    onSuccess: (test, { botId, routineId }) => {
      queryClient.setQueryData(
        botRoutineKeys.test(botId, routineId, test.id),
        test,
      );
      queryClient.setQueryData<BotRoutineDetailRecord>(
        botRoutineKeys.detail(botId, routineId),
        (routine) => (routine ? { ...routine, lastTest: test } : routine),
      );
    },
    onError: (error: Error) => refreshWhenBotAdminOff(error),
  });
}
