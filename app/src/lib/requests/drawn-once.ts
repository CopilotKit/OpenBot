import { readTaskReport } from "@openbot/shared/orchestration";
import { createContext, useContext, useMemo, useRef } from "react";
import { liveCardKey } from "@/lib/requests/live-cards";
import type { BotRequest } from "@/lib/requests/queries";

/*
 * WHERE A WAITING QUESTION DRAWS: ONCE.
 *
 * Wherever the decision dock is in charge (`useRequestDock(...).on`: the new design, on a server that
 * serves requests), what a Bot waits on the person for is drawn by the dock and by nothing else. No
 * transcript surface draws a second copy of it: not the main chat, a subthread, a group, a hand-off's
 * row or card, nor the line a task posts when it needs the person ("Needs your input"). Questions go
 * through the dock.
 *
 * The transcript still leads to the question: a work item's menu offers Review request and Write a
 * reply, which bring it forward in the dock (`WorkItemMenu`). Where the dock is off (the old design, or
 * an older server), nothing here is provided and today's cards draw as they always did.
 *
 * The conversation that owns the dock hands it on with the conversation (`ConversationProvider`'s
 * `workDock`, from channel-chat.tsx); everything drawn inside reads it here. A group's Bot lines, drawn
 * by the group itself, are told the same by group-chat.tsx. One rule, read in one place.
 */

/**
 * WHERE ONE WAITING REQUEST TAKES ITS ANSWER: ONE SURFACE, PICKED BY ONE RULE.
 *
 * Every kind of request (an approval, a question, a card's choice or form, a run paused at its limit,
 * a connected Bot's own interrupt) reads this, live and after a reload alike, so no two surfaces ever
 * offer live answers to the same request:
 * - `closed`: the server closed it (answered, stopped, moved past). Nothing offers an answer; the
 *   transcript draws how it closed.
 * - `dock`: the dock is in charge and lists it. Only the dock offers its answers; the transcript draws
 *   at most a way to it.
 * - `here`: no dock in charge of it (the old design, an older server, a wait the server doesn't list
 *   yet). The transcript's own card offers the answers, as it always did.
 *
 * Found by dogfooding with a stock AG-UI Bot: its question was drawn twice, the conversation's notice
 * and the dock's card each with live Allow and Don't allow, and after a Stop the notice kept offering
 * an answer the server had already closed.
 */
export type AnswerSurface = "closed" | "dock" | "here";

export function answerSurface({
  closed,
  dockInCharge,
}: {
  /** The server says it no longer waits. */
  closed: boolean;
  /** A dock is in charge of this conversation and lists this request. */
  dockInCharge: boolean;
}): AnswerSurface {
  if (closed) return "closed";
  return dockInCharge ? "dock" : "here";
}

/**
 * The request the dock lists for what a transcript surface draws, by the key its card is offered
 * under (`liveCardKey`: its tool call, or a Bot's own interrupt's id), in this conversation.
 */
export function dockRequestFor(
  dock: WorkDock | null,
  key: string | null | undefined,
): BotRequest | undefined {
  if (!dock || !key) return undefined;
  return dock.requests.find((request) => liveCardKey(request) === key);
}

/**
 * Where what a transcript draws under `key` takes its answer (`answerSurface`), with the dock's request
 * for it when the dock is the one.
 */
export function useAnswerSurface(
  key: string | null | undefined,
  closed = false,
): { surface: AnswerSurface; request: BotRequest | undefined } {
  const request = dockRequestFor(useWorkDock(), key);
  return {
    surface: answerSurface({ closed, dockInCharge: request !== undefined }),
    request,
  };
}

/** What a conversation's dock gives what its transcript draws. */
export type WorkDock = {
  /** What waits on the person here, as the dock lists it. */
  requests: readonly BotRequest[];
  /** Bring one request forward in the dock: selected, open, its title focused. */
  review: (requestId: string) => void;
  /** Open the dock's reply to one request, in the message box. */
  startReply: (requestId: string) => void;
  /** Save one request for Later, as the dock's own Later does. */
  later: (requestId: string) => void;
  /**
   * Open the message box to tell a working piece of work more, in the person's own words (Redirect).
   * Absent where this conversation can't: a server that doesn't take it, or a box that isn't here.
   */
  redirect?: ((work: RedirectTarget) => void) | undefined;
};

/** The work a Redirect tells more: which task, and its title, for the box to say. */
export type RedirectTarget = { taskId: string; title: string };

const WorkDockContext = createContext<WorkDock | null>(null);

export const WorkDockProvider = WorkDockContext.Provider;

/** The dock in charge of this conversation's questions, or null where there is none. */
export function useWorkDock(): WorkDock | null {
  return useContext(WorkDockContext);
}

/**
 * Whether the dock draws this conversation's waiting questions, so nothing in the transcript may draw
 * one too.
 */
export function useDockOwnsQuestions(): boolean {
  return useContext(WorkDockContext) !== null;
}

/**
 * The value a conversation provides from its dock: null while the dock is off. Kept the same object
 * while the requests are the same, so what reads it isn't drawn again for nothing.
 */
export function useWorkDockValue(dock: {
  on: boolean;
  requests: readonly BotRequest[];
  review: (requestId: string) => void;
  startReply: (requestId: string) => void;
  later: (requestId: string) => void;
  redirect?: ((work: RedirectTarget) => void) | undefined;
}): WorkDock | null {
  const latest = useRef(dock);
  latest.current = dock;
  const { on, requests } = dock;
  const redirects = dock.redirect !== undefined;
  return useMemo(
    () =>
      on
        ? {
            requests,
            review: (id) => latest.current.review(id),
            startReply: (id) => latest.current.startReply(id),
            later: (id) => latest.current.later(id),
            ...(redirects
              ? {
                  redirect: (work: RedirectTarget) =>
                    latest.current.redirect?.(work),
                }
              : {}),
          }
        : null,
    [on, requests, redirects],
  );
}

/**
 * A transcript's messages without the lines a task posts when it needs the person ("Needs your input ·
 * Waiting for your answer: …"), where the dock draws what it waits for. Everywhere else, all of them.
 *
 * What the task drew before it stopped to wait (a table, a chart) is not the question: the server
 * carries it under that line (its calls and their answers), and it stays where the line was, drawn as
 * any drawing is, with the line's words left to the dock. Under an id that is no task's report, so it
 * is not framed as one. FOUND ON STAGING (1.5): a job's step drew a table and asked the person to take
 * over its browser; the table came with the job's "needs you" line, and went with it, so the chat that
 * asked for the job never showed it.
 */
export function withoutDockQuestions<
  T extends { id: string; content?: unknown; toolCalls?: unknown },
>(messages: readonly T[], dockOwnsQuestions: boolean): readonly T[] {
  if (!dockOwnsQuestions) return messages;
  let changed = false;
  const kept: T[] = [];
  for (const message of messages) {
    if (readTaskReport(message.id)?.kind !== "needs") {
      kept.push(message);
      continue;
    }
    changed = true;
    if (Array.isArray(message.toolCalls) && message.toolCalls.length > 0)
      kept.push({
        ...message,
        id: drawnBeforeWaitingId(message.id),
        content: "",
      });
  }
  return changed ? kept : messages;
}

/** The id what a "needs you" line drew is kept under, where the dock says the line: no report's. */
export function drawnBeforeWaitingId(reportId: string): string {
  return `drawn-before-waiting:${reportId}`;
}

/**
 * What a line that waits on the person says. The server's reason is the question itself, so where the
 * dock draws the question the line says only that it waits: the words are in the dock, once.
 */
export function waitingSaid(
  reason: string | undefined,
  dockOwnsQuestions: boolean,
): string {
  const waiting = "Waiting for your answer.";
  return dockOwnsQuestions ? waiting : (reason ?? waiting);
}

/**
 * The request a piece of work waits on the person for, of those the dock lists: the newest raised,
 * as the dock orders them. Undefined when it waits on nothing.
 */
export function requestForWork(
  requests: readonly BotRequest[],
  taskId: string,
): BotRequest | undefined {
  return requests.find((request) => request.job?.taskId === taskId);
}
