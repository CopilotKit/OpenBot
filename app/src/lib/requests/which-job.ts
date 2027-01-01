import type {
  WhichJobAction,
  WhichJobResult,
} from "@openbot/shared/orchestration";
import { queryOptions } from "@tanstack/react-query";
import { useSyncExternalStore } from "react";
import {
  getRequest,
  listRequests,
} from "@/lib/api/generated/requests/requests";
import { organizationId } from "@/lib/api/request";
import { hinted, hintedInterval } from "@/lib/live/hinted";
import { keptByThePage } from "@/lib/page-memory";
import { type BotRequest, ME } from "@/lib/requests/queries";
import { queryClient } from "@/query-client";

/*
 * "WHICH TASK?": A BOT ASKS WHICH OF THE CONVERSATION'S TASKS THE PERSON MEANT (`ask_which_job`).
 *
 * The person wrote something that fits more than one task ("Include draft PRs too" with a signup and
 * a billing review open), or named a task other than the one they were replying to. Nothing changes
 * for any task until they choose. The server keeps their words and raises a question request (source
 * kind `question`, id `questionId`) whose one part offers each task's label; the answer is the label,
 * exactly as offered, and it applies the words to that task (or stops it). Cancel puts the question
 * down (dismissQuestion) and the words go back in the message box.
 *
 * The chat's card is drawn from the tool's result and the request's record; the dock answers the
 * request. The card says here what the dock can't read from the record alone (the person's kept words,
 * pass on or stop), by the question's id, while it is drawn, as a drawn card offers its answers
 * (`live-cards.ts`).
 */

const asked = new Map<string, WhichJobResult>();
const listeners = new Set<() => void>();
const changed = () => {
  for (const listener of listeners) listener();
};

/** Say a "Which task?" question is drawn on screen; the returned function says it no longer is. */
export function offerWhichJob(result: WhichJobResult): () => void {
  asked.set(result.questionId, result);
  changed();
  return () => {
    if (asked.get(result.questionId) !== result) return;
    asked.delete(result.questionId);
    changed();
  };
}

/** The questions put down with Cancel in this tab, whose words this tab put back in the box. */
const cancelled = new Set<string>();

/** This tab pressed Cancel on the question, and put its words back in the box. */
export function noteCancelledHere(questionId: string): void {
  cancelled.add(questionId);
  changed();
}

/** Whether this tab put the question's words back in the box (after a reload, no longer). */
export function cancelledHere(questionId: string): boolean {
  return cancelled.has(questionId);
}
keptByThePage(() => cancelled.clear());

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** The "Which task?" question drawn on screen for this request, or undefined for any other request. */
export function useWhichJob(
  request: Pick<BotRequest, "kind" | "source"> | null | undefined,
): WhichJobResult | undefined {
  const id =
    request?.kind === "question" && request.source.kind === "question"
      ? request.source.id
      : null;
  return useSyncExternalStore(
    subscribe,
    () => (id ? asked.get(id) : undefined),
    () => undefined,
  );
}

/** What a choice is labelled: the task itself to pass the words on to, "Stop <task>" to stop one. */
export function choiceLabel(action: WhichJobAction, label: string): string {
  return action === "stop" ? `Stop ${label}` : label;
}

const requestBySourceKey = (conversationId: string, questionId: string) =>
  ["requests", "source", conversationId, "question", questionId] as const;

/** Pages of each list read at most, looking for the question: the newest come first. */
const PAGES = 5;

/**
 * The request a "Which task?" question stands for, as it stands now: open, or closed with its receipt.
 * Found in the conversation's open requests, else its closed ones (newest closed first), then read by
 * its id. A closed request never changes, so it is not read again. Null when the server lists none
 * (an older server, or one that raised no request for it).
 */
export const whichJobRequestQueryOptions = (
  conversationId: string,
  questionId: string,
) =>
  queryOptions({
    queryKey: requestBySourceKey(conversationId, questionId),
    queryFn: async ({ signal }): Promise<BotRequest | null> => {
      const options = { signal, fallback: "Couldn't load what waits on you." };
      const known = queryClient.getQueryData<BotRequest | null>(
        requestBySourceKey(conversationId, questionId),
      );
      if (known && known.state !== "open") return known;
      if (known) return getRequest(organizationId(), ME, known.id, options);
      for (const state of ["open", "closed"] as const) {
        let cursor: string | undefined;
        let pages = 0;
        do {
          const page = await listRequests(
            organizationId(),
            ME,
            {
              conversationId,
              state,
              limit: 100,
              ...(cursor ? { cursor } : {}),
            },
            options,
          );
          const found = page.requests.find(
            (request) =>
              request.source.kind === "question" &&
              request.source.id === questionId,
          );
          if (found) return found;
          cursor = page.nextCursor ?? undefined;
          pages += 1;
        } while (cursor && pages < PAGES);
      }
      return null;
    },
    ...hinted(["requests", "approvals"]),
    refetchInterval: (query) =>
      query.state.data && query.state.data.state !== "open"
        ? false
        : hintedInterval(["requests", "approvals"]),
  });

/** Where a "Which task?" question stands, read from its request. */
export type WhichJobStanding =
  | { state: "reading" }
  | { state: "open"; request: BotRequest }
  | { state: "answered"; label: string | null }
  | { state: "moved_on" }
  | { state: "dismissed" }
  | { state: "expired" }
  | { state: "withdrawn"; reason: string | null }
  /** The server lists no request for it: drawn as asked, with nothing to press. */
  | { state: "unknown" };

export function whichJobStanding(
  request: BotRequest | null | undefined,
): WhichJobStanding {
  if (request === undefined) return { state: "reading" };
  if (request === null) return { state: "unknown" };
  if (request.state === "open") return { state: "open", request };
  if (request.state === "answered") {
    const response = request.receipt?.answer?.response;
    return {
      state: "answered",
      label: typeof response === "string" ? response : null,
    };
  }
  if (request.state === "expired") return { state: "expired" };
  const reason = request.receipt?.reason ?? null;
  if (reason === "moved_on") return { state: "moved_on" };
  if (reason === "dismissed") return { state: "dismissed" };
  return { state: "withdrawn", reason };
}

/**
 * Why a request stopped waiting, in words, where the app says it: the task it was for changed
 * (`changed`: an approval the person's correction replaced), else that it was withdrawn.
 */
export function withdrawnSaid(reason: string | null | undefined): string {
  return reason === "changed" ? "Withdrawn: the task changed" : "Withdrawn";
}
