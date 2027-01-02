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
  choicesOf,
  expired,
  type HeldInterrupt,
  type InterruptRunInput,
  interruptedCall,
  interruptRunInput,
} from "@/lib/copilot/bot-raised-interrupts";
import { type Failure, failureOf, failureSaid } from "@/lib/load-failure";
import { noteAnsweredHere } from "@/lib/requests/answered-here";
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
}: {
  agent: InterruptedAgent;
  botName: string;
  ready: boolean;
  run: (input: InterruptRunInput) => Promise<unknown>;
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
  /*
   * A QUESTION THAT LISTS ITS ANSWERS (`choicesOf`, the rule the server fills the request's options
   * by) is answered here with one of them, sent as the next run's `resume` payload, as AG-UI carries
   * it. Before, only a yes or no could be answered, and every other question was "an answer this app
   * can't give": the dock offered nothing but a reply. Asked beside an approval, the approval is
   * answered first, as one run answers every wait of the step.
   */
  const choosing =
    open.length === 0
      ? pending.flatMap((asked) => {
          const choices = expired(asked, renderedAt) ? null : choicesOf(asked);
          return choices ? [{ asked, choices }] : [];
        })
      : [];
  const answerable = open.length > 0 ? open : choosing.map((one) => one.asked);
  // Keep expired waits visible when the card only offers to continue without them.
  const waiting =
    answerable.length === 0
      ? pending
      : pending.filter((interrupt) => !expired(interrupt, renderedAt));
  // What the person picked for each question of the step, held until every one has its answer.
  const [picked, setPicked] = useState<ReadonlyMap<string, unknown>>(
    () => new Map(),
  );
  /*
   * ONE SURFACE (`answerSurface`, drawn-once.ts). Where the dock is in charge and lists what the Bot
   * asks, the dock alone offers the answers (Allow and Don't allow, or a question's choices), and this
   * card draws none: it was drawn twice, each with live buttons. One answer covers every wait of the
   * step, so one wait the dock lists puts them all there.
   */
  const inDock = answerable.some(
    (asked) =>
      answerSurface({
        closed: false,
        dockInCharge:
          dockRequestFor(dock, asked.toolCallId ?? asked.id) !== undefined,
      }) === "dock",
  );

  /*
   * THE DOCK ANSWERS IT TOO, the card's own way (`lib/requests/live-cards.ts`): the server lists the
   * Bot's interrupt as a request, and the dock shows Allow and Don't allow for it, sent as this card
   * sends them, in the next run's `resume`. Offered under the call it is about, or its own id when it
   * names none, as the request names it.
   */
  const answerRef = useRef<(approved: boolean) => Promise<void>>(
    async () => undefined,
  );
  const chooseRef = useRef<(id: string, payload: unknown) => void>(
    () => undefined,
  );
  const offered = open.map((asked) => asked.toolCallId ?? asked.id).join(" ");
  useEffect(() => {
    if (!offered) return;
    const card = {
      options: [
        { value: "allow", label: "Allow" },
        { value: "deny", label: "Don't allow" },
      ],
      takesWords: false,
      submit: (given: { value: string } | { words: string }) => {
        if ("value" in given)
          void answerRef.current(given.value === "allow").catch(() => {});
      },
    };
    const withdraw = offered.split(" ").map((key) => offerCard(key, card));
    return () => {
      for (const one of withdraw) one();
    };
  }, [offered]);
  /*
   * A question's choices, offered to the dock the same way, each under its own call or id: the dock
   * draws them as the request's answers and a press here and there sends the same payload. Words are
   * not its answer (the schema lists what it takes), so a reply goes as the conversation's next message.
   */
  const choicesOffered = JSON.stringify(
    choosing.map(({ asked, choices }) => [
      asked.toolCallId ?? asked.id,
      asked.id,
      choices.map((choice) => [choice.label, choice.payload]),
    ]),
  );
  useEffect(() => {
    const offers = JSON.parse(choicesOffered) as [
      string,
      string,
      [string, unknown][],
    ][];
    const withdraw = offers.map(([key, id, choices]) =>
      offerCard(key, {
        options: choices.map(([label], index) => ({
          value: String(index),
          label,
        })),
        takesWords: false,
        submit: (given) => {
          if (!("value" in given)) return;
          const choice = choices[Number(given.value)];
          if (choice) chooseRef.current(id, choice[1]);
        },
      }),
    );
    return () => {
      for (const one of withdraw) one();
    };
  }, [choicesOffered]);

  // What this card drew, as it drew it: the answer is to these, at these versions, and to nothing else.
  const shownRef = useRef<readonly HeldInterrupt[]>([]);
  shownRef.current = pending;

  const answer = async (
    approved: boolean,
    chosen: ReadonlyMap<string, unknown> = new Map(),
  ) => {
    if (busy || sending.current) return;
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
      chosen,
    );
    if (!input) {
      redraw((count) => count + 1);
      return;
    }
    sending.current = true;
    setBusy(true);
    setProblem(null);
    noteAnsweredHere(
      ...input.resume.map((one) => `interrupt:${one.interruptId}`),
      ...shownRef.current.map((one) =>
        one.toolCallId ? `call:${one.toolCallId}` : null,
      ),
    );
    try {
      await run(input);
    } catch (error) {
      // What OpenBot answered, or nothing answering, is said as every answer box says it
      // (lib/channels/unsent.ts); the chat's own sentences for a resume (busy, not sent) stay.
      setProblem(answerLine(failureOf(error, ANSWER_NOT_SENT)));
    } finally {
      sending.current = false;
      setBusy(false);
      setPicked(new Map());
    }
  };
  answerRef.current = answer;
  /*
   * One pick per question: sent at once where it is the step's only question, else held until each
   * question of the step has its answer, since one run answers them all.
   */
  const choose = (id: string, payload: unknown) => {
    if (busy || sending.current) return;
    const next = new Map(picked);
    next.set(id, payload);
    setPicked(next);
    if (choosing.every(({ asked }) => next.has(asked.id)))
      void answer(false, next).catch(() => {});
  };
  chooseRef.current = choose;

  // Nothing to answer here: the dock offers the answers.
  if (pending.length === 0 || inDock) return null;

  return (
    <div
      className={`mb-3 flex flex-col gap-2 rounded-md border p-3 text-sm ${statusFill.warning}`}
      data-bot-approval
      role="status"
    >
      {open.length > 0 ? (
        <p className="font-medium">{botName} asks before it goes on</p>
      ) : choosing.length > 0 ? (
        <p className="font-medium">{botName} is waiting for your answer</p>
      ) : approvals.length > 0 ? (
        <p className="font-medium">
          {botName} waited too long for this answer and no longer takes it
        </p>
      ) : (
        <p className="font-medium">
          {botName} is waiting for an answer this app can't give
        </p>
      )}
      {waiting.map((interrupt) => {
        const found = interruptedCall(interrupt, agent.messages);
        const call = found
          ? { ...found, named: readToolName(found.name) }
          : undefined;
        // What the Bot asks, in its own words. Not an error's: nothing here failed.
        const asked = interrupt.message;
        const choices = choosing.find(
          (one) => one.asked.id === interrupt.id,
        )?.choices;
        // A question with its answers: its words, and one button per answer, the one picked pressed.
        if (choices)
          return (
            <div className="flex min-w-0 flex-col gap-2" key={interrupt.id}>
              {asked ? (
                <p className="break-words" id={`asked-${interrupt.id}`}>
                  {asked}
                </p>
              ) : null}
              <fieldset
                aria-labelledby={asked ? `asked-${interrupt.id}` : undefined}
                className="m-0 flex min-w-0 flex-wrap gap-2 border-0 p-0"
              >
                {choices.map((choice) => (
                  <Button
                    aria-pressed={
                      picked.has(interrupt.id) &&
                      JSON.stringify(picked.get(interrupt.id)) ===
                        JSON.stringify(choice.payload)
                    }
                    disabled={busy}
                    key={choice.label}
                    onClick={() => choose(interrupt.id, choice.payload)}
                    size="sm"
                    variant="outline"
                  >
                    {choice.label}
                  </Button>
                ))}
              </fieldset>
            </div>
          );
        return (
          <div className="flex min-w-0 flex-col gap-1" key={interrupt.id}>
            {/*
             * The call itself when the conversation has it: its name and what it was given, as the
             * person would check them. A harness words its question for a terminal (`Approve
             * "shell"? Input: {...}`), so its words are only for a wait that names no call.
             */}
            {call ? (
              <>
                <p>
                  {/*
                   * In the words its step in the conversation uses ("Send email" on Gmail), never
                   * the name it was offered as (`mcp__composio-gmail__GMAIL_SEND_EMAIL`).
                   */}
                  Use{" "}
                  <span className="font-medium">
                    {lowerFirst(call.named.label)}
                  </span>
                  {call.named.detail
                    ? ` on ${connectorName(call.named.detail)}`
                    : null}
                </p>
                <CallArguments args={call.args} />
              </>
            ) : asked ? (
              <p className="break-words">{asked}</p>
            ) : null}
          </div>
        );
      })}
      {problem ? (
        <p className="text-destructive" role="alert">
          {failureSaid(problem)}
        </p>
      ) : null}
      {/* A question with its answers has them above; a reply in the conversation answers it too. */}
      {choosing.length > 0 ? null : (
        <div className="flex flex-wrap gap-2">
          {open.length > 0 ? (
            <>
              <Button
                disabled={busy}
                onClick={() => void answer(true)}
                size="sm"
              >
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
      )}
    </div>
  );
}
