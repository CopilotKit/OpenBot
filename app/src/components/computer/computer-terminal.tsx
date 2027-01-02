import { useQuery, useQueryClient } from "@tanstack/react-query";
import { lazy, Suspense, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { statusFill } from "@/components/ui/status-tint";
import type { ClientError } from "@/lib/client";
import { COMPUTER_REFUSED_LINE } from "@/lib/computers/access";
import {
  computerKeys,
  computerStatusQueryOptions,
} from "@/lib/computers/queries";
import { startComputer } from "@/lib/computers/screen";
import { computerLive } from "@/lib/computers/state-words";
import { WHEEL_CHANGING_WORDS } from "@/lib/computers/state-words";
import { useComputerControl } from "@/lib/computers/use-control";
import { hinted, hintedInterval } from "@/lib/live/hinted";
import { loadFailure } from "@/lib/load-failure";
import { ComputerBlocked } from "./computer-blocked";
import { ComputerControlButton } from "./computer-controls";
import {
  ComputerOff,
  ComputerPaused,
  ComputerTrouble,
} from "./computer-starting";
import type { LiveTerminalHandle } from "./live-terminal";
import { TERMINAL_BACKGROUND } from "./terminal-theme";

/** How often a computer that isn't up is asked where it is, as the screen asks (computer-view.tsx). */
const STATUS_POLL_MS = 2_000;

/**
 * xterm and its stylesheet load with the first terminal shown, not with every conversation: the
 * conversation screen draws the Computer panel, and most people never open its Terminal tab.
 */
const LiveTerminal = lazy(() =>
  import("./live-terminal").then((module) => ({
    default: module.LiveTerminal,
  })),
);

/**
 * The Computer panel's Terminal tab: the Bot's live shell, and the wheel under it.
 *
 * Drawn as the screen's card is (computer-view.tsx): the same rounded frame and border, and the same
 * row beneath it saying who has control, with the same Take control and Hand back. It is the same
 * wheel. Taking it here takes the whole computer, as it does from the screen, and the Bot waits until
 * it is handed back. The terminal inside is always a dark terminal, in either of the app's themes.
 */
export function ComputerTerminal({
  computerId,
  name,
  bare = false,
}: {
  computerId: string;
  /** The Bot's name, which says whose computer is off, as the screen says it. */
  name?: string;
  /**
   * In the new design's panel: no wheel under the terminal. The panel's one block under its tabs says how the
   * computer stands and offers Take control (panel-control.tsx), as the screen's `bare` leaves its strip out.
   */
  bare?: boolean;
}) {
  const owner = name ? `${name}'s` : "the Bot's";
  const {
    control,
    someoneElse,
    refused: controlRefused,
    changing,
  } = useComputerControl(computerId);
  /** The signed-in person holds the wheel. Someone else holding it on a shared Bot is not them typing. */
  const driving =
    control?.holder === "human" && !control.transitioning && !someoneElse;
  const terminal = useRef<LiveTerminalHandle>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [reconnecting, setReconnecting] = useState(false);
  const [retryKey, setRetryKey] = useState(0);
  /** The terminal's socket was refused: the server answered it 404 (lib/computers/access.ts). */
  const [socketRefused, setSocketRefused] = useState(false);

  /*
   * NOT THIS PERSON'S TO SEE. The socket, or the wheel, was refused, and asking again gets the same answer: one
   * sentence where the shell would be, and no socket, no Retry and no "Checking who has control…" under it. It used to
   * say "Reconnecting…" for as long as the tab was open.
   */
  const refused = socketRefused || controlRefused;

  /*
   * OPENING THE TAB NEVER STARTS THE COMPUTER; TURN ON DOES. The terminal's socket finds the computer it opens on, and
   * finding one that is off starts it, so opening this tab started a computer nobody had asked for. Where the computer
   * is, is read first (the status route never starts one), and the terminal is opened only on a computer that is up or
   * on its way; one that is off says so, with Turn on (`ComputerOff`), and one that can't start says why, with Try
   * again where trying again may work. It is read again every couple of seconds only while it starts, which is
   * something moving; off, up or unable to start, it is read again when the server says the Bot's computer changed
   * (`hinted`), so the terminal opens when the Bot starts it, with no read on a timer while nothing moves.
   */
  const queryClient = useQueryClient();
  const status = useQuery({
    ...computerStatusQueryOptions(computerId),
    ...hinted("computers"),
    enabled: !refused,
    refetchInterval: (query) => {
      const state = query.state.data?.state;
      return state === undefined ||
        state === "ready" ||
        state === "absent" ||
        state === "failed"
        ? hintedInterval("computers")
        : STATUS_POLL_MS;
    },
    retry: false,
  });
  const computerState = status.data?.state;
  const [turningOn, setTurningOn] = useState(false);
  const [turnOnFailed, setTurnOnFailed] = useState(false);
  /** Turn on was refused, by a limit or a hold: said as the screen says it, and not offered again. */
  const [startBlocked, setStartBlocked] = useState<ClientError | null>(null);
  const turnOn = () => {
    setTurningOn(true);
    setTurnOnFailed(false);
    void startComputer(computerId).then(({ state, refused: blocked }) => {
      setTurningOn(false);
      if (state)
        queryClient.setQueryData(computerKeys.status(computerId), {
          botId: computerId,
          state,
        });
      else if (blocked) setStartBlocked(blocked);
      else setTurnOnFailed(true);
    });
  };
  /**
   * Anything but off or unable to start, a state a newer server sends included: the terminal is opened. Off, failed,
   * not known yet, or not read: it is not, because opening it would start the computer.
   */
  const live = computerLive(status.data);
  const paused = status.data?.paused === true;

  return (
    <figure className="overflow-hidden rounded-2xl border dark:border-white/15">
      {refused ? (
        <div
          className="flex h-[clamp(16rem,55vh,30rem)] items-center justify-center bg-muted p-4 text-center text-muted-foreground text-sm"
          role="status"
        >
          {COMPUTER_REFUSED_LINE}
        </div>
      ) : !live ? (
        <>
          <div className="@container relative h-[clamp(16rem,55vh,30rem)] bg-muted">
            {paused ? (
              <ComputerPaused
                botId={computerId}
                className="absolute inset-0"
                owner={owner}
              />
            ) : startBlocked ? (
              <ComputerBlocked
                className="absolute inset-0"
                refusal={startBlocked}
                title={`Can't start ${owner} computer`}
              />
            ) : computerState === "absent" ? (
              <ComputerOff
                className="absolute inset-0"
                failed={turnOnFailed}
                onTurnOn={turnOn}
                owner={owner}
                turningOn={turningOn}
              />
            ) : computerState === "failed" ? (
              <ComputerTrouble
                className="absolute inset-0"
                onRetry={turnOn}
                recoverable={status.data?.recoverable === true}
                retrying={turningOn}
                said={status.data?.reason ?? "It stopped each time it started."}
                title={`Can't start ${owner} computer`}
              />
            ) : status.isError ? (
              <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 p-4 text-center text-muted-foreground text-sm">
                <span role="alert">
                  {loadFailure(status.error, "Couldn't check the computer.")}
                </span>
                <Button
                  onClick={() => void status.refetch()}
                  size="sm"
                  type="button"
                  variant="outline"
                >
                  Try again
                </Button>
              </div>
            ) : null}
          </div>
          {/*
           * No wheel under a terminal that isn't open: a computer that is off, paused or can't start has no shell to
           * drive, so nothing here says who has control or offers Take control. It used to say "The Bot has control."
           * with Take control under "is off", beside the panel's own Take control.
           */}
        </>
      ) : (
        <>
          <div
            className="relative h-[clamp(16rem,55vh,30rem)] p-2.5"
            style={{ background: TERMINAL_BACKGROUND }}
          >
            <Suspense fallback={null}>
              <LiveTerminal
                computerId={computerId}
                driving={driving}
                onProblem={setProblem}
                onReconnecting={setReconnecting}
                onRefused={() => setSocketRefused(true)}
                ref={terminal}
                retryKey={retryKey}
              />
            </Suspense>
            {reconnecting && !problem ? (
              <span
                className="absolute top-2 right-2 rounded-full bg-black/60 px-2.5 py-1 font-medium text-white text-xs backdrop-blur-sm"
                role="status"
              >
                Reconnecting…
              </span>
            ) : null}
            {problem ? (
              <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 bg-background/90 p-4 text-center text-muted-foreground text-sm">
                <span>{problem}</span>
                <button
                  className="underline"
                  onClick={() => {
                    setProblem(null);
                    setRetryKey((value) => value + 1);
                  }}
                  type="button"
                >
                  Retry
                </button>
              </div>
            ) : null}
          </div>
          {/* In the new design's panel the block under the tabs is the one place the wheel is said and changed. */}
          {bare ? null : (
            <div
              className={`flex flex-wrap items-center justify-between gap-2 border-t px-3 py-2 ${driving ? statusFill.warning : ""}`}
            >
              {/* While a press of the wheel is going, what is under way, as its button says (Handing back…). */}
              {driving && !changing ? (
                <span className="text-sm">
                  <strong className="font-medium">You have control</strong> of
                  the terminal and the screen. Click the terminal and type. The
                  Bot waits until you hand it back.
                </span>
              ) : (
                <span className="text-muted-foreground text-xs">
                  {!control
                    ? "Checking who has control…"
                    : changing
                      ? WHEEL_CHANGING_WORDS[changing]
                      : control.transitioning
                        ? "Finishing the current action…"
                        : someoneElse
                          ? "Someone else has control."
                          : "The Bot has control."}
                </span>
              )}
              <ComputerControlButton
                computerId={computerId}
                onTakeControl={() => terminal.current?.focus()}
              />
            </div>
          )}
        </>
      )}
    </figure>
  );
}
