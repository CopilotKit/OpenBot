import { useEffect, useRef, useState } from "react";
import { statusFill } from "@/components/ui/status-tint";
import {
  forgetHandoff,
  hasActiveHandoff,
  type PendingHandoff,
  pendingHandoff,
  rememberHandoff,
  wasHandoffAnswered,
} from "@/lib/computers/handoff";
import { useComputerControl } from "@/lib/computers/use-control";
import {
  findPendingTool,
  type HandoffAgent,
  type HandoffRunInput,
  resumeHandoffTask,
} from "@/lib/copilot/handoff-resume";
import { useNoBotComputers } from "@/lib/deployment/queries";
import { type Failure, failureOf, failureSaid } from "@/lib/load-failure";

/** SDK reconnect replays human-in-the-loop tools only; ordinary frontend handlers need this action. */
export function HandoffResumeNotice({
  botId,
  agent,
  ready,
  run,
  jobEnded = false,
}: {
  botId: string;
  agent: HandoffAgent;
  ready: boolean;
  /**
   * The conversation is a job's, and the job has ended, however it ended: no browser task of it is
   * paused, so there is nothing to resume (components/computer/job-ended-ask.ts). FOUND ON STAGING
   * (1.5): a job taken over, handed back and Done still said "A browser task is paused".
   */
  jobEnded?: boolean;
  /** Carries the task on: a run of the conversation's agent, with the `resume` it is given. */
  run: (input: HandoffRunInput) => Promise<unknown>;
}) {
  const [pending, setPending] = useState<PendingHandoff | null>(null);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<Failure | null>(null);
  const controller = useRef<AbortController | null>(null);
  /*
   * An OpenBot with no computers for Bots has no wheel to read, and the server refuses the read:
   * once a second, for as long as a conversation is open. A handoff this tab remembers is still
   * looked at, since that needs no computer. Until the deployment has answered, and when it can't
   * be read, the wheel is read as before.
   */
  const noComputers = useNoBotComputers() === true;
  /*
   * WHO HAS THE WHEEL, FROM THE ONE READ EVERY VIEW OF THIS COMPUTER SHARES (`useComputerControl`):
   * read again when the server says the computer changed hands (its `computers` hint), at the pace a
   * server without that hint needs, never while the window is out of sight, and not at all once the
   * Bot is gone. This used to be a read of its own, every second, restarted at once on every render of
   * the conversation (the agent it was handed is a new object each time), so an idle conversation of a
   * Bot with a computer asked about 60 times a minute whatever the server announced.
   */
  const { control } = useComputerControl(botId, ready && !noComputers);
  const requestId = control?.request?.id;
  const requestToolCallId = control?.request?.toolCallId;
  /*
   * The conversation's messages, read when the effect below runs. The agent is a new object on every
   * render, so it is not what the effect waits on: what the transcript holds is (how many messages,
   * and the last one's id and length), which changes exactly when the transcript does.
   */
  const agentRef = useRef(agent);
  agentRef.current = agent;
  const messageCount = agent.messages.length;
  const last = agent.messages.at(-1);
  const lastMessageId = `${last?.id ?? ""}:${
    typeof last?.content === "string"
      ? last.content.length
      : JSON.stringify(last?.content ?? "").length
  }`;
  useEffect(() => {
    if (!ready) return;
    // Read for the transcript as it stands now; the values above are what re-run this.
    void messageCount;
    void lastMessageId;
    const messages = agentRef.current.messages;
    let stored = pendingHandoff(botId);
    if (!stored && !noComputers && requestId && requestToolCallId) {
      const candidate = { requestId, toolCallId: requestToolCallId };
      if (
        !wasHandoffAnswered(botId, candidate.requestId) &&
        findPendingTool(messages, candidate)
      ) {
        rememberHandoff(botId, candidate.requestId, candidate.toolCallId);
        stored = candidate;
      }
    }
    if (stored && !findPendingTool(messages, stored)) {
      const toolCallId = stored.toolCallId;
      const answered = messages.some(
        (m) => m.role === "tool" && m.toolCallId === toolCallId,
      );
      if (answered) forgetHandoff(botId, stored.requestId);
      stored = null;
    }
    /*
     * Nothing to resume while a call in this tab is still waiting on the request, nor once one has taken its answer:
     * a person who left the conversation while holding control comes back to a new chat whose restored call looks
     * unanswered, while the turn that was running carried on with the answer and the reply is on its way here.
     */
    setPending(
      stored &&
        !hasActiveHandoff(botId, stored.requestId) &&
        !wasHandoffAnswered(botId, stored.requestId)
        ? stored
        : null,
    );
  }, [
    botId,
    ready,
    noComputers,
    requestId,
    requestToolCallId,
    messageCount,
    lastMessageId,
  ]);
  // Leaving the conversation lets go of a resume still waiting.
  useEffect(
    () => () => {
      controller.current?.abort("detached");
    },
    [],
  );

  const resume = async () => {
    if (!pending || busy) return;
    const abort = new AbortController();
    controller.current = abort;
    setBusy(true);
    setProblem(null);
    try {
      await resumeHandoffTask(botId, pending, agent, run, abort.signal);
    } catch (error) {
      setProblem(failureOf(error, "Couldn't resume the task."));
    } finally {
      setBusy(false);
      controller.current = null;
    }
  };
  if (jobEnded && !busy) return null;
  if (!pending && !busy && !problem) return null;
  return (
    <div
      className={`mb-3 flex flex-wrap items-center gap-2 rounded-md border p-3 text-sm ${statusFill.warning}`}
      role="status"
    >
      <span>
        {failureSaid(problem) ??
          (busy
            ? "Waiting for this browser handoff to finish."
            : "A browser task is paused in this conversation.")}
      </span>
      {busy ? (
        <button
          type="button"
          className="underline"
          onClick={() => controller.current?.abort()}
        >
          Stop waiting
        </button>
      ) : (
        <button
          type="button"
          className="underline"
          disabled={!pending || agent.isRunning}
          onClick={() => void resume()}
        >
          Resume task
        </button>
      )}
    </div>
  );
}
