import { useEffect, useRef, useState } from "react";
import { BOT_GONE, readControlOrGone } from "@/lib/computers/control";
import {
  forgetHandoff,
  hasActiveHandoff,
  type PendingHandoff,
  pendingHandoff,
  rememberHandoff,
  wasHandoffAnswered,
} from "@/lib/computers/handoff";
import { nextReadIn, STEADY_READS } from "@/lib/computers/poll-pace";
import {
  findPendingTool,
  type HandoffAgent,
  resumeHandoffTask,
} from "@/lib/copilot/handoff-resume";
import { useNoBotComputers } from "@/lib/deployment/queries";
import {
  watchWindowAttention,
  windowAttention,
} from "@/lib/desktop/window-attention";
import { type Failure, failureOf, failureSaid } from "@/lib/load-failure";

/** The pace of the check while something is moving. See `nextReadIn` for when it slows. */
const CHECK_EVERY_MS = 1000;

/** SDK reconnect replays human-in-the-loop tools only; ordinary frontend handlers need this action. */
export function HandoffResumeNotice({
  botId,
  agent,
  ready,
  run,
}: {
  botId: string;
  agent: HandoffAgent;
  ready: boolean;
  run: () => Promise<unknown>;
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
  useEffect(() => {
    if (!ready) return;
    let live = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let checking = false;
    /*
     * The Bot is not one this person can use any more (deleted, or shared with a team they were
     * taken out of while this conversation was open): the read answers "not found", and would
     * again every second for as long as the conversation stays open. It is the last read this
     * conversation makes; opening it again asks once more.
     */
    let gone = false;
    /** Checks in a row that found what the one before did, which slows the next (`nextReadIn`). */
    let unchanged = 0;
    let lastFound: string | undefined;
    let attention = windowAttention();
    /*
     * The next check, at the pace `nextReadIn` gives: none while the window is out of sight, rarely
     * while OpenBot Desktop is behind another app, and less often while nothing changes.
     */
    const plan = () => {
      clearTimeout(timer);
      timer = undefined;
      if (!live || gone) return;
      const wait = nextReadIn(attention, unchanged, CHECK_EVERY_MS);
      if (wait !== null) timer = setTimeout(() => void check(), wait);
    };
    const check = async () => {
      checking = true;
      let stored = pendingHandoff(botId);
      /** What the read answered, `null` when it did not come back; not read when nothing was asked. */
      let answered: unknown;
      if (!stored && !noComputers) {
        const answer = await readControlOrGone(botId).catch(() => null);
        answered = answer;
        gone = answer === BOT_GONE;
        const state = answer === BOT_GONE ? null : answer;
        const request = state?.request;
        if (request?.toolCallId) {
          const candidate = {
            requestId: request.id,
            toolCallId: request.toolCallId,
          };
          if (
            !wasHandoffAnswered(botId, candidate.requestId) &&
            findPendingTool(agent.messages, candidate)
          ) {
            rememberHandoff(botId, candidate.requestId, candidate.toolCallId);
            stored = candidate;
          }
        }
      }
      if (!live) return;
      if (stored && !findPendingTool(agent.messages, stored)) {
        const toolCallId = stored.toolCallId;
        const answered = agent.messages.some(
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
      // A read that did not come back is not a conversation standing still.
      const found = JSON.stringify({ answered, stored });
      unchanged = answered !== null && found === lastFound ? unchanged + 1 : 0;
      lastFound = found;
      checking = false;
      plan();
    };
    const stopWatching = watchWindowAttention({
      // Back in front, or shown again: checked at once, at full pace from then on.
      attention: (next) => {
        const before = attention;
        attention = next;
        if (next === "hidden" || (next === "unfocused" && before === "shown")) {
          if (!checking) plan();
          return;
        }
        unchanged = 0;
        if (!checking && !gone) {
          clearTimeout(timer);
          void check();
        }
      },
      // Anything the person presses: a check put off because nothing moved comes round within a second.
      activity: () => {
        if (unchanged < STEADY_READS) return;
        unchanged = 0;
        if (!checking) plan();
      },
    });
    void check();
    return () => {
      live = false;
      clearTimeout(timer);
      stopWatching();
      controller.current?.abort("detached");
    };
  }, [botId, agent, ready, noComputers]);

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
  if (!pending && !busy && !problem) return null;
  return (
    <div
      className="mb-3 flex flex-wrap items-center gap-2 rounded-md border bg-warning/10 p-3 text-sm"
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
