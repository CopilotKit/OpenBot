import type { Message } from "@ag-ui/core";
import { CopilotChatConfigurationProvider } from "@copilotkit/react-core/v2";
import { subagentThreadId } from "@openbot/shared/subagent";
import { useQuery } from "@tanstack/react-query";
import { type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import { IconChevronLeft, IconChevronRight } from "@/components/icons";
import { SidebarToggle } from "@/components/layout/sidebar-toggle";
import { Button } from "@/components/ui/button";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { channelAgentId } from "@/lib/copilot/active-bot";
import { subagentStepsQueryOptions } from "@/lib/subagents/queries";
import { useThreadSubtask } from "@/lib/subagents/thread-subtasks";
import { cn } from "@/lib/utils";
import { ChatTranscript, RestoringTranscript } from "./chat-transcript";
import { transcriptColumn } from "./conversation-columns";
import { SubtaskAskContext } from "./subtask-ask";
import { HandedBack, SUBTASK_LINE_EVERY_MS } from "./subtask-step";
import { stepDetails } from "./tool-activity";

/**
 * One subtask, read as a conversation of its own: what the Bot asked it, its thinking and steps on
 * the same grouped line and rows a conversation draws, and its answer, live while it runs.
 *
 * It is the conversation's own transcript, given the subagent's thread. A subagent is the same Bot
 * run again on one part of the work, in a thread of its own, so what it did reads exactly as what
 * the Bot does in the conversation, drawn by the same code and changing with it.
 *
 * WHAT IT WAS ASKED IS THE CALL'S, NOT THE THREAD'S. The thread starts with the server's framing of
 * the task for the model ("You are a subagent: …"), which the person never needs to read; the view
 * draws the task the Bot wrote, from its call, in that message's place, sent from the Bot. Whether
 * it is still running and how it ended are the call's too (`thread-subtasks.ts`): the thread says
 * what the subagent did, never whether it is still doing it.
 *
 * Read only: a subtask can't be written to. Its steps are read from its thread every five seconds
 * while it works, the same read its row in the conversation makes, so the two never disagree and
 * the store is asked once for both.
 */
export function SubtaskView({
  channelId,
  parentThreadId,
  toolCallId,
  botName,
}: {
  /** The conversation the subtask was started in. */
  channelId: string;
  /** Its thread, which the subagent's thread is derived from. */
  parentThreadId: string;
  toolCallId: string;
  /** The Bot that asked, by name: the task is drawn as sent from it. */
  botName: string;
}) {
  const subtask = useThreadSubtask(parentThreadId, toolCallId);
  const step = subtask ? stepDetails(subtask.call) : undefined;
  const running = Boolean(subtask?.inFlight && step?.pending);
  const result = step?.subtask?.result ?? null;
  const agentId = channelAgentId(channelId);
  const options = subagentStepsQueryOptions({
    toolCallId,
    parentThreadId,
    threadId: result?.threadId,
    agentId,
    live: running,
    every: SUBTASK_LINE_EVERY_MS,
  });
  const thread = useQuery({
    ...options,
    enabled: Boolean(subtask) && options.enabled !== false,
  });
  const threadId = useSubagentThreadId(
    parentThreadId,
    toolCallId,
    result?.threadId,
  );
  const ask = step?.subtask?.task ?? step?.detail;
  const stored = thread.data?.messages;
  const messages = useMemo((): Message[] => {
    if (ask === undefined) return [];
    const asked: Message = {
      id: askId(toolCallId),
      role: "user",
      content: ask,
    };
    // The thread's first message is the server's framing of the task; the task is drawn in its place.
    const work =
      stored?.[0]?.role === "user" ? stored.slice(1) : (stored ?? []);
    // A thread that can't be read still has its answer, in the call's result.
    if (work.length === 0 && result && "answer" in result)
      return [
        asked,
        {
          id: `${askId(toolCallId)}:answer`,
          role: "assistant",
          content: result.answer,
        },
      ];
    return [asked, ...work];
  }, [ask, stored, result, toolCallId]);
  // One value while it names the same task and Bot, so the messages under it aren't drawn again.
  const asking = useMemo(
    () => ({ messageId: askId(toolCallId), from: botName }),
    [toolCallId, botName],
  );
  const givenUp = useAfter(MISSING_AFTER_MS, subtask === null);
  const handedBack =
    result && "handedBack" in result ? result.handedBack : null;
  const error =
    !running && step?.failed && result && "error" in result
      ? { message: result.error }
      : undefined;

  /*
   * Opened at its own address, the conversation is still reading its history, which names it. A
   * reload draws it in steps (what was kept from last time, then the history the join replays, then
   * the live conversation), and a step may not hold this turn yet: the subtask is said to be missing
   * only once the conversation has had a moment to draw it all.
   */
  if (!subtask && !(subtask === null && givenUp))
    return (
      <div className={cn("py-6", transcriptColumn)} data-slot="subtask-view">
        <RestoringTranscript />
      </div>
    );
  if (!subtask)
    return (
      <p className={cn("py-6 text-muted-foreground text-sm", transcriptColumn)}>
        This subtask isn't in this conversation.
      </p>
    );
  return (
    <div className="flex h-full min-h-0 flex-1" data-slot="subtask-view">
      <CopilotChatConfigurationProvider agentId={agentId} threadId={threadId}>
        <SubtaskAskContext.Provider value={asking}>
          <ChatTranscript
            busy={running}
            messages={messages}
            readOnly
            threadId={threadId}
            {...(error ? { stopped: error } : {})}
            {...(handedBack
              ? {
                  working: (
                    <div className="text-sm">
                      <HandedBack {...handedBack} />
                    </div>
                  ),
                }
              : {})}
          />
        </SubtaskAskContext.Provider>
      </CopilotChatConfigurationProvider>
    </div>
  );
}

/** What Back is called, to the eye and to a screen reader: where it goes. */
const BACK_LABEL = "Back to the conversation";

/**
 * A subtask in place of its conversation, at an address of its own: its view under one header row,
 * which starts with the sidebar's toggle (when the sidebar is hidden) and the way back, and names
 * where the person is: the conversation, then the subtask. Drawn as an artifact's full page is
 * (`ArtifactFullPage`): Escape is Back too, and Back takes the focus, since the row that opened it
 * is behind the page now.
 *
 * The conversation stays drawn underneath, so going back finds it where it was: scrolled where it
 * was, its turn still running, its message box as it was left.
 */
export function SubtaskPage({
  conversation,
  onBack,
  children,
}: {
  /** The conversation it leads back to, by name. */
  conversation: string | undefined;
  onBack: () => void;
  /** The subtask's view. */
  children: ReactNode;
}) {
  const back = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    back.current?.focus();
    const onKey = (event: KeyboardEvent) => {
      if (!escapeIsOurs(event)) return;
      event.preventDefault();
      back.current?.click();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, []);
  return (
    <div
      className="absolute inset-0 z-10 flex min-h-0 flex-col bg-background"
      data-slot="subtask-page"
    >
      <div
        className="flex min-h-12 shrink-0 flex-row items-center gap-1.5 border-b border-border px-3 py-2"
        data-slot="subtask-header"
      >
        <SidebarToggle />
        <Tooltip>
          <TooltipTrigger
            render={
              <Button
                aria-label={BACK_LABEL}
                onClick={onBack}
                ref={back}
                size="icon"
                variant="ghost"
              />
            }
          >
            <IconChevronLeft />
          </TooltipTrigger>
          <TooltipContent side="bottom">{BACK_LABEL}</TooltipContent>
        </Tooltip>
        <span className="min-w-0 truncate text-muted-foreground text-sm">
          {conversation}
        </span>
        <IconChevronRight
          aria-hidden
          className="size-3.5 shrink-0 text-muted-foreground"
        />
        <h1 className="shrink-0 text-sm tracking-tight">Subtask</h1>
      </div>
      {children}
    </div>
  );
}

/** Escape goes back, unless something else takes it: a field, or a menu or dialog over the page. */
function escapeIsOurs(event: KeyboardEvent): boolean {
  if (event.key !== "Escape" || event.defaultPrevented || event.isComposing)
    return false;
  const target = event.target instanceof Element ? event.target : null;
  if (target?.closest("input, textarea, select, [contenteditable=true]"))
    return false;
  return !document.querySelector(
    "[role=dialog], [role=alertdialog], [role=menu], [role=listbox]",
  );
}

/** How long a subtask the conversation hasn't drawn may take before it is said to be missing. */
const MISSING_AFTER_MS = 5_000;

/** True once `when` has held for `ms` without a break. */
function useAfter(ms: number, when: boolean): boolean {
  const [after, setAfter] = useState(false);
  useEffect(() => {
    setAfter(false);
    if (!when) return;
    const timer = setTimeout(() => setAfter(true), ms);
    return () => clearTimeout(timer);
  }, [ms, when]);
  return after;
}

/** The id of the message that carries the task: the same for the subtask's whole life. */
function askId(toolCallId: string): string {
  return `subtask-ask:${toolCallId}`;
}

/** The subagent's thread: the one its result named, or derived as the server derived it. */
function useSubagentThreadId(
  parentThreadId: string,
  toolCallId: string,
  named: string | undefined,
): string | undefined {
  const [derived, setDerived] = useState<string>();
  useEffect(() => {
    if (named) return;
    let current = true;
    void subagentThreadId(parentThreadId, toolCallId).then((id) => {
      if (current) setDerived(id);
    });
    return () => {
      current = false;
    };
  }, [named, parentThreadId, toolCallId]);
  return named ?? derived;
}
