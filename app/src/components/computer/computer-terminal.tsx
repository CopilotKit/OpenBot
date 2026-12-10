import { lazy, Suspense, useRef, useState } from "react";
import { Card } from "@/components/ui/card";
import { statusFill } from "@/components/ui/status-tint";
import { COMPUTER_REFUSED_LINE } from "@/lib/computers/access";
import { useComputerControl } from "@/lib/computers/use-control";
import { ComputerControlButton } from "./computer-controls";
import type { LiveTerminalHandle } from "./live-terminal";
import { TERMINAL_BACKGROUND } from "./terminal-theme";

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
export function ComputerTerminal({ computerId }: { computerId: string }) {
  const {
    control,
    someoneElse,
    refused: controlRefused,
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

  return (
    // As the design draws the Bot's terminal: a card, the terminal inset in it, and under it who has
    // the wheel, or, while the person has it, a warm note and Hand back.
    <Card className="overflow-hidden p-2">
      <figure className="flex flex-col">
        {refused ? (
          <div
            className="flex h-[clamp(16rem,55vh,30rem)] items-center justify-center rounded-lg bg-muted p-4 text-center text-muted-foreground text-sm"
            role="status"
          >
            {COMPUTER_REFUSED_LINE}
          </div>
        ) : (
          <>
            <div
              className={`relative h-[clamp(16rem,55vh,30rem)] p-2.5 ${driving ? "rounded-t-lg" : "rounded-lg"}`}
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
            <div
              className={
                driving
                  ? `flex flex-col items-start gap-3 rounded-b-lg p-3 ${statusFill.warning}`
                  : "flex flex-wrap items-center justify-between gap-2 px-3 pt-3 pb-1"
              }
            >
              {driving ? (
                <span className="text-xs">
                  <strong className="font-medium">You have control</strong> of
                  the terminal and the screen. Click the terminal and type. The
                  Bot waits until you hand it back.
                </span>
              ) : (
                <span className="font-semibold text-muted-foreground text-sm">
                  {!control
                    ? "Checking who has control…"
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
          </>
        )}
      </figure>
    </Card>
  );
}
