import type { Message } from "@ag-ui/core";
import {
  approvalDetails,
  connectorName,
  readToolName,
} from "@openbot/shared/tool-name";
import { lowerFirst } from "@openbot/shared/tool-name-words";
import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { statusFill } from "@/components/ui/status-tint";
import { ANSWER_NOT_SENT, answerLine } from "@/lib/channels/unsent";
import {
  asksForApproval,
  botRaisedInterrupts,
  expired,
  type HeldInterrupt,
  type InterruptRunInput,
  interruptedCall,
  interruptRunInput,
} from "@/lib/copilot/bot-raised-interrupts";
import { type Failure, failureOf, failureSaid } from "@/lib/load-failure";
import {
  forgetAnsweredHere,
  noteAnsweredHere,
} from "@/lib/requests/answered-here";
import {
  answerSurface,
  dockRequestFor,
  useWorkDock,
} from "@/lib/requests/drawn-once";
import { offerCard } from "@/lib/requests/live-cards";

type InterruptedAgent = {
  pendingInterrupts: HeldInterrupt[];
  messages: readonly Message[];
  isRunning: boolean;
  subscribe(subscriber: {
    onRunInitialized?: () => void;
    onRunFinalized?: () => void;
    onRunFailed?: () => void;
  }): { unsubscribe(): void };
};

/**
 * What a call would be sent, as an approval card's lines ("Command: ls"), never as JSON. Arguments
 * that aren't a JSON object stay as they came.
 */
function CallArguments({ args }: { args: string }) {
  let lines: { label: string; value: string }[] | null = null;
  try {
    lines = approvalDetails(JSON.parse(args));
  } catch {
    lines = null;
  }
  if (lines === null)
    return (
      <p className="min-w-0 break-words font-mono text-muted-foreground text-xs">
        {args}
      </p>
    );
  if (lines.length === 0) return null;
  return (
    <dl className="min-w-0 text-muted-foreground text-xs">
      {lines.map((line) => (
        <div className="flex min-w-0 gap-1" key={line.label}>
          <dt className="shrink-0">{line.label}:</dt>
          <dd className="min-w-0 whitespace-pre-wrap break-words">
            {line.value}
          </dd>
        </div>
      ))}
    </dl>
  );
}

/**
 * One wait, as the card shows it: the call itself when the conversation has it, its name and what it
 * was given, as the person would check them. A harness words its question for a terminal (`Approve
 * "shell"? Input: {...}`), so its words (`words`) are only for a wait that names no call. `said`:
 * why only Continue without it is offered, where nothing heads it (the dock).
 */
function WaitDetails({
  call,
  said,
  words,
}: {
  call: { args: string; named: ReturnType<typeof readToolName> } | undefined;
  said: string | null;
  words: string | null;
}) {
  if (!call && !words && !said) return null;
  return (
    <div className="flex min-w-0 flex-col gap-1" data-slot="wait-details">
      {said ? <p>{said}</p> : null}
      {call ? (
        <>
          <p>
            {/*
             * In the words its step in the conversation uses ("Send email" on Gmail), never the
             * name it was offered as (`mcp__composio-gmail__GMAIL_SEND_EMAIL`).
             */}
            Use{" "}
            <span className="font-medium">{lowerFirst(call.named.label)}</span>
            {call.named.detail
              ? ` on ${connectorName(call.named.detail)}`
              : null}
          </p>
          <CallArguments args={call.args} />
        </>
      ) : words ? (
        <p className="break-words">{words}</p>
      ) : null}
    </div>
  );
}

/**
 * What a Bot stopped its own run to ask, with the person's answer to it.
 *
 * Only for a wait the Bot raised itself; OpenBot's own approvals have their cards
 * (`bot-raised-interrupts.ts` says which is which). The answer is sent as the next run's `resume`,
 * which is how AG-UI carries one, with the version of each wait as this card showed it in the run's
 * forwarded props (`interruptRunInput`), so the server takes it for that version only.
 */
export function BotApprovalNotice({
  agent,
  botName,
  ready,
  run,
  docked = false,
}: {
  agent: InterruptedAgent;
  botName: string;
  ready: boolean;
  run: (input: InterruptRunInput) => Promise<unknown>;
  /**
   * The decision dock is in charge here (the new design, on a server that serves requests): the
   * server lists each of these waits as a request, and the dock draws and answers it, with this
   * card's answers, its call and its failure (`offerCard`). The card draws nothing of its own then,
   * so one wait is never drawn twice, in two designs.
   */
  docked?: boolean;
}) {
  const [, redraw] = useState(0);
  const [busy, setBusy] = useState(false);
  // Held from the press itself, not the next render: two presses in one moment send one answer.
  const sending = useRef(false);
  const [problem, setProblem] = useState<Failure | null>(null);
  const dock = useWorkDock();
  // The agent's interrupts change when a run ends or starts, which is not a render of its own.
  useEffect(() => {
    const again = () => redraw((count) => count + 1);
    const watching = agent.subscribe({
      onRunInitialized: again,
      onRunFinalized: again,
      onRunFailed: again,
    });
    return () => watching.unsubscribe();
  }, [agent]);

  const pending =
    ready && !agent.isRunning
      ? botRaisedInterrupts(agent.pendingInterrupts)
      : [];
  const approvals = pending.filter(asksForApproval);
  const renderedAt = new Date();
  const open = approvals.filter((asked) => !expired(asked, renderedAt));
  // Keep expired waits visible when the card only offers to continue without them.
  const waiting =
    open.length === 0
      ? pending
      : pending.filter((interrupt) => !expired(interrupt, renderedAt));
  /*
   * ONE SURFACE (`answerSurface`, drawn-once.ts). Where the dock is in charge and lists what the Bot
   * asks, the dock alone offers Allow and Don't allow, and this card draws none: it was drawn twice,
   * each with live buttons. One answer covers every wait of the step, so one wait the dock lists puts
   * them all there.
   */
  const inDock = open.some(
    (asked) =>
      answerSurface({
        closed: false,
        dockInCharge:
          dockRequestFor(dock, asked.toolCallId ?? asked.id) !== undefined,
      }) === "dock",
  );

  /*
   * What the card says of one wait beyond the Bot's question: the call itself when the conversation
   * has it, its name and what it was given, as the person would check them.
   */
  const callOf = (interrupt: HeldInterrupt) => {
    const found = interruptedCall(interrupt, agent.messages);
    return found ? { ...found, named: readToolName(found.name) } : undefined;
  };
  // Why only Continue without it is offered: said where the card's heading would say it.
  const letGoWords =
    approvals.length > 0
      ? `${botName} waited too long for this answer and no longer takes it`
      : `${botName} is waiting for an answer this app can't give`;

  /*
   * THE DOCK ANSWERS IT TOO, the card's own way (`lib/requests/live-cards.ts`): the server lists each
   * of the Bot's waits as a request, and the dock offers this card's answers for it, sent as this card
   * sends them, in the next run's `resume`: Allow and Don't allow while one may still be decided,
   * else Continue without it, with the call each is about and the failure of an answer that didn't
   * go. Offered under the call it is about, or its own id when it names none, as the request names it.
   * Every wait this card draws is offered, so none is left in the dock with no way to answer it.
   */
  const sendRef = useRef<(approved: boolean) => Promise<void>>(
    async () => undefined,
  );
  const deciding = open.length > 0;
  const offers = (deciding ? open : pending).map((interrupt) => {
    const call = callOf(interrupt);
    return {
      key: interrupt.toolCallId ?? interrupt.id,
      detail: (
        <WaitDetails
          call={call}
          said={deciding ? null : letGoWords}
          // A wait that names no call is headed by its own words already (the request's subject).
          words={null}
        />
      ),
      // What the card says of it: a new offer whenever that changes.
      signature: `${interrupt.toolCallId ?? interrupt.id}\u0000${call?.name ?? ""}\u0000${call?.args ?? ""}`,
    };
  });
  const offersRef = useRef(offers);
  offersRef.current = offers;
  const offered = `${deciding ? "decide" : "let-go"}\u0001${offers.map((one) => one.signature).join("\u0001")}\u0001${deciding ? "" : letGoWords}`;
  useEffect(() => {
    if (offersRef.current.length === 0) return;
    const options = offered.startsWith("decide")
      ? [
          { value: "allow", label: "Allow" },
          { value: "deny", label: "Don't allow" },
        ]
      : [{ value: "let-go", label: "Continue without it" }];
    const withdraw = offersRef.current.map((one) =>
      offerCard(one.key, {
        options,
        takesWords: false,
        detail: one.detail,
        submit: (given) =>
          "value" in given
            ? sendRef.current(given.value === "allow")
            : undefined,
      }),
    );
    return () => {
      for (const one of withdraw) one();
    };
  }, [offered]);

  // What this card drew, as it drew it: the answer is to these, at these versions, and to nothing else.
  const shownRef = useRef<readonly HeldInterrupt[]>([]);
  shownRef.current = pending;

  /**
   * Send the answer as the next run's `resume`. Nothing goes when what waits is no longer what was
   * shown (a displayed approval ran out of time, or the Bot asks something the card didn't show): the
   * card draws again, and the person answers what they see. Nothing goes while an answer is on its
   * way, from the card or the dock. Throws when the run failed on the way.
   */
  const send = async (approved: boolean) => {
    if (sending.current) return;
    const now = new Date();
    // If a displayed approval expired, redraw the card before taking the decision.
    if (approved && open.some((asked) => expired(asked, now))) {
      redraw((count) => count + 1);
      return;
    }
    // The Bot asks something the card didn't show (a new wait, or the same id asking again): draw it.
    const input = interruptRunInput(
      shownRef.current,
      agent.pendingInterrupts,
      approved,
      now,
    );
    if (!input) {
      redraw((count) => count + 1);
      return;
    }
    const names = [
      ...input.resume.map((one) => `interrupt:${one.interruptId}`),
      ...shownRef.current.map((one) =>
        one.toolCallId ? `call:${one.toolCallId}` : null,
      ),
    ];
    sending.current = true;
    noteAnsweredHere(...names);
    try {
      await run(input);
    } catch (error) {
      // Never sent: whatever closes the wait later, it wasn't this answer.
      forgetAnsweredHere(...names);
      throw error;
    } finally {
      sending.current = false;
    }
  };
  sendRef.current = send;

  const answer = async (approved: boolean) => {
    if (busy || sending.current) return;
    setBusy(true);
    setProblem(null);
    try {
      await send(approved);
    } catch (error) {
      // What OpenBot answered, or nothing answering, is said as every answer box says it
      // (lib/channels/unsent.ts); the chat's own sentences for a resume (busy, not sent) stay.
      setProblem(answerLine(failureOf(error, ANSWER_NOT_SENT)));
    } finally {
      setBusy(false);
    }
  };

  // Nothing to answer here: the dock offers the answers.
  if (docked || inDock || pending.length === 0) return null;

  return (
    <div
      className={`mb-3 flex flex-col gap-2 rounded-md border p-3 text-sm ${statusFill.warning}`}
      data-bot-approval
      role="status"
    >
      {open.length > 0 ? (
        <p className="font-medium">{botName} asks before it goes on</p>
      ) : approvals.length > 0 ? (
        <p className="font-medium">
          {botName} waited too long for this answer and no longer takes it
        </p>
      ) : (
        <p className="font-medium">
          {botName} is waiting for an answer this app can't give
        </p>
      )}
      {waiting.map((interrupt) => (
        <WaitDetails
          call={callOf(interrupt)}
          key={interrupt.id}
          said={null}
          // What the Bot asks, in its own words. Not an error's: nothing here failed.
          words={interrupt.message ?? null}
        />
      ))}
      {problem ? (
        <p className="text-destructive" role="alert">
          {failureSaid(problem)}
        </p>
      ) : null}
      <div className="flex flex-wrap gap-2">
        {open.length > 0 ? (
          <>
            <Button disabled={busy} onClick={() => void answer(true)} size="sm">
              Allow
            </Button>
            <Button
              disabled={busy}
              onClick={() => void answer(false)}
              size="sm"
              variant="outline"
            >
              Don't allow
            </Button>
          </>
        ) : (
          <Button
            disabled={busy}
            onClick={() => void answer(false)}
            size="sm"
            variant="outline"
          >
            Continue without it
          </Button>
        )}
      </div>
    </div>
  );
}
