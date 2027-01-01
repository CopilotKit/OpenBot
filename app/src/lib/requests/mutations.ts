import { mutationOptions, type QueryClient } from "@tanstack/react-query";
import { dismissQuestion } from "@/lib/api/generated/approvals/approvals";
import type {
  AnswerBotRequestBody,
  BotRequestAnswer,
} from "@/lib/api/generated/model";
import {
  answerRequest,
  bringBackRequest,
  deferRequest,
} from "@/lib/api/generated/requests/requests";
import { idempotencyKey, organizationId } from "@/lib/api/request";
import { approvalsKey } from "@/lib/approvals";
import { botLifecycleKeys } from "@/lib/bot-lifecycle/queries";
import { uploadAttachment } from "@/lib/channels/upload";
import { ClientError } from "@/lib/client";
import { inBackground } from "@/lib/in-background";
import { organizationSignal } from "@/lib/organizations/current";
import { keptByThePage } from "@/lib/page-memory";
import {
  forgetAnsweredHere,
  noteAnsweredHere,
  requestNames,
} from "@/lib/requests/answered-here";
import { type BotRequest, ME, requestKeys } from "@/lib/requests/queries";
import { stopTaskMutationOptions } from "@/lib/tasks/mutations";

/**
 * Writes to a request: answer it, put it off until Later, bring it back. Each names the version the
 * person saw, and each goes once however often it is pressed: one Idempotency-Key per request and
 * version in that organization. Leaving aborts the visit, including the step between a file
 * reaching the server and the answer going out. A second press, or a retry after a dropped
 * connection, is the same write.
 */

const keys = new Map<string, string>();
keptByThePage(() => keys.clear());
const keyFor = (write: string, request: BotRequest) => {
  const name = `${organizationId()}:${write}:${request.id}@${request.version}`;
  let key = keys.get(name);
  if (!key) {
    key = idempotencyKey();
    keys.set(name, key);
  }
  return { name, key };
};

/** The request, as the server now has it, in every list of open requests that holds it. */
function settle(queryClient: QueryClient, request: BotRequest) {
  queryClient.setQueriesData<BotRequest[]>(
    { queryKey: ["requests", "open"] },
    (list) =>
      list?.flatMap((one) =>
        one.id !== request.id
          ? [one]
          : request.state === "open"
            ? [request]
            : [],
      ),
  );
  queryClient.setQueryData(requestKeys.one(request.id), request);
  // And in a card drawn from what raised it (`which-job.ts`), so the chat says the answer at once.
  queryClient.setQueriesData<BotRequest | null>(
    { queryKey: ["requests", "source"] },
    (held) => (held?.id === request.id ? request : held),
  );
}

function readAgain(queryClient: QueryClient) {
  inBackground(
    queryClient.invalidateQueries({ queryKey: ["requests", "open"] }),
    queryClient.invalidateQueries({ queryKey: ["requests", "closed"] }),
    queryClient.invalidateQueries({ queryKey: approvalsKey }),
    queryClient.invalidateQueries({ queryKey: botLifecycleKeys.attention }),
  );
}

/**
 * Why the server would not take an answer: the request changed since the person saw it (a new
 * version to review), or it no longer waits (answered elsewhere, out of time, or withdrawn). Each
 * carries the request as it stands and the answer that was not sent, so the person can copy it or
 * let it go. Nothing was applied.
 */
export type RequestConflict = {
  code: "REQUEST_CHANGED" | "REQUEST_CLOSED";
  request: BotRequest | undefined;
  unsent: BotRequestAnswer | undefined;
};

export function conflictOf(error: unknown): RequestConflict | null {
  if (!(error instanceof ClientError) || error.status !== 409) return null;
  const code =
    error.code === "REQUEST_CHANGED" ? "REQUEST_CHANGED" : "REQUEST_CLOSED";
  const body = error.body ?? {};
  return {
    code,
    request: body.request as BotRequest | undefined,
    unsent: body.unsent as BotRequestAnswer | undefined,
  };
}

/** Whether the answer never reached a verdict: the connection dropped, so the server may have it. */
export const lostOnTheWay = (error: unknown) => !(error instanceof ClientError);

/** One of: a decision on an approval, the person's words on a question, a choice on a paused run. */
export type RequestAnswer = Omit<AnswerBotRequestBody, "version">;

/** Send one answer, under the request's and version's one key. */
function sendAnswer(
  request: BotRequest,
  answer: RequestAnswer,
  visit: AbortSignal,
) {
  visit.throwIfAborted();
  const { key } = keyFor("answer", request);
  // Noted before it goes, so a hint that it closed, arriving before the answer's own reply, is known
  // for this tab's own answer (`answered-here.ts`).
  noteAnsweredHere(...requestNames(request));
  return answerRequest(
    organizationId(),
    ME,
    request.id,
    { version: request.version, ...answer },
    { "Idempotency-Key": key },
    { signal: visit, fallback: "Your answer couldn't be sent. Try again." },
  );
}

function answered(
  queryClient: QueryClient,
  request: BotRequest,
  now: BotRequest,
) {
  keys.delete(keyFor("answer", request).name);
  settle(queryClient, now);
  readAgain(queryClient);
}

function notAnswered(
  queryClient: QueryClient,
  request: BotRequest,
  error: unknown,
) {
  // A verdict from the server ends this write; a dropped connection keeps its key for the retry.
  if (lostOnTheWay(error)) return;
  keys.delete(keyFor("answer", request).name);
  // Refused: whatever closed or changed it, it wasn't this tab's answer.
  forgetAnsweredHere(...requestNames(request));
  const conflict = conflictOf(error);
  if (conflict?.request) settle(queryClient, conflict.request);
  if (conflict) readAgain(queryClient);
}

/** Answer a request, at the version the person saw. The answer is the server's to carry to the Bot. */
export const answerRequestMutationOptions = (queryClient: QueryClient) => {
  const visit = organizationSignal();
  return mutationOptions({
    mutationFn: ({
      request,
      answer,
    }: {
      request: BotRequest;
      answer: RequestAnswer;
    }) => sendAnswer(request, answer, visit),
    onSuccess: (now, { request }) => {
      if (!visit.aborted) answered(queryClient, request, now);
    },
    onError: (error, { request }) => {
      if (!visit.aborted) notAnswered(queryClient, request, error);
    },
  });
};

/**
 * GIVE A FILE TO A QUESTION THAT ASKED FOR ONE (`question.wants: "file"`): the file goes up to the
 * request's conversation through the composer's own upload (`uploadAttachment`: in parts where the
 * server takes them, each request tried again while its failure may pass), then the request is
 * answered with the upload's id, at the version the person saw. The server checks the file is the
 * person's own unsent upload there, and hands it to the Bot with the answer: the Bot's tool call
 * never carries it.
 */
export const giveFileMutationOptions = (queryClient: QueryClient) => {
  const visit = organizationSignal();
  return mutationOptions({
    mutationFn: async ({
      request,
      file,
      note,
    }: {
      request: BotRequest;
      file: File;
      /** Words the person adds, or none. */
      note?: string | undefined;
    }) => {
      visit.throwIfAborted();
      if (!request.conversationId)
        throw new Error("This request has no conversation to take a file.");
      const uploaded = await uploadAttachment({
        channelId: request.conversationId,
        file,
        fallback: `'${file.name}' couldn't be uploaded. Try again.`,
      });
      const words = note?.trim();
      return sendAnswer(
        request,
        {
          file: { attachmentId: uploaded.id },
          ...(words ? { response: words } : {}),
        },
        visit,
      );
    },
    onSuccess: (now, { request }) => {
      if (!visit.aborted) answered(queryClient, request, now);
    },
    onError: (error, { request }) => {
      if (!visit.aborted) notAnswered(queryClient, request, error);
    },
  });
};

/**
 * Put a question down unanswered (dismissQuestion, by the question behind the request): it closes
 * withdrawn, with reason `dismissed`, and nothing is sent to any work. The Cancel of "Which task?".
 */
export const dismissQuestionRequestMutationOptions = (
  queryClient: QueryClient,
) => {
  const visit = organizationSignal();
  return mutationOptions({
    mutationFn: ({
      request,
    }: {
      request: BotRequest;
      /** The person's words the question kept, for the caller to put back where they were. */
      words: string;
    }) => {
      visit.throwIfAborted();
      return dismissQuestion(
        organizationId(),
        ME,
        request.source.id,
        { "Idempotency-Key": keyFor("dismiss", request).key },
        { signal: visit, fallback: "Couldn't cancel that. Try again." },
      );
    },
    onSettled: (_answer, error, { request }) => {
      if (visit.aborted) return;
      if (!lostOnTheWay(error)) keys.delete(keyFor("dismiss", request).name);
      readAgain(queryClient);
      inBackground(
        queryClient.invalidateQueries({ queryKey: requestKeys.all }),
      );
    },
  });
};

/** Put a request off until Later, at the version the person saw. Nothing is decided. */
export const deferRequestMutationOptions = (queryClient: QueryClient) => {
  const visit = organizationSignal();
  return mutationOptions({
    mutationFn: ({ request }: { request: BotRequest }) => {
      visit.throwIfAborted();
      return deferRequest(
        organizationId(),
        ME,
        request.id,
        { version: request.version },
        { "Idempotency-Key": keyFor("later", request).key },
        { signal: visit, fallback: "Couldn't save it for later. Try again." },
      );
    },
    onSettled: (_answer, _error, { request }) => {
      if (visit.aborted) return;
      keys.delete(keyFor("later", request).name);
    },
    onSuccess: (deferred) => {
      if (visit.aborted) return;
      settle(queryClient, deferred);
      readAgain(queryClient);
    },
  });
};

/** Bring a request back from Later, so it waits with the rest again. Nothing is decided. */
export const bringBackRequestMutationOptions = (queryClient: QueryClient) => {
  const visit = organizationSignal();
  return mutationOptions({
    mutationFn: ({ request }: { request: BotRequest }) => {
      visit.throwIfAborted();
      return bringBackRequest(
        organizationId(),
        ME,
        request.id,
        { "Idempotency-Key": keyFor("back", request).key },
        { signal: visit, fallback: "Couldn't bring it back. Try again." },
      );
    },
    onSettled: (_answer, _error, { request }) => {
      if (visit.aborted) return;
      keys.delete(keyFor("back", request).name);
    },
    onSuccess: (back) => {
      if (visit.aborted) return;
      settle(queryClient, back);
      readAgain(queryClient);
    },
  });
};

/**
 * STOP THE WORK A REQUEST BELONGS TO: its job, through the job's own stop (`stopTask`), whatever the
 * job is doing. Found on staging (1 Jan 2027): the dock's Stop beside a question stopped this
 * conversation's turn instead, and while the work waited on the person there was no turn to stop,
 * so the press did nothing. The server ends the job, closes what it waited on as stopped (the
 * question, the approval, a paused run) and says so in the chat; the dock reads the requests again,
 * and what the work waited on leaves it.
 */
export function stopRequestWorkMutationOptions(queryClient: QueryClient) {
  const stop = stopTaskMutationOptions(queryClient);
  return mutationOptions({
    ...stop,
    onSuccess: (...answer: Parameters<NonNullable<typeof stop.onSuccess>>) => {
      void stop.onSuccess?.(...answer);
      readAgain(queryClient);
    },
  });
}
