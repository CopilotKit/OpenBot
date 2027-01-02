import { useQuery } from "@tanstack/react-query";
import { IconDeviceDesktop, IconEye, IconPointer } from "@/components/icons";
import { useMedia } from "@/components/redesign-shell/shell-state";
import { COMPACT_PANEL } from "@/components/redesign-shell/side-panel/side-panel";
import { SwapLabel } from "@/components/swap-label";
import { Button } from "@/components/ui/button";
import { GONE_BOT, useBotNames } from "@/lib/agents/bot-names";
import {
  botsReason,
  passkeyNotice,
  waitingReason,
} from "@/lib/computers/control";
import { watchComputer } from "@/lib/computers/panel-view";
import { computerStatusQueryOptions } from "@/lib/computers/queries";
import {
  COMPUTER_STATE_WORDS,
  computerStanding,
  offersTakeControl,
  WHEEL_CHANGING_WORDS,
} from "@/lib/computers/state-words";
import { useComputerControl } from "@/lib/computers/use-control";
import { useSignInAtWheel } from "@/lib/passwords/at-wheel";
import { passwordKeys } from "@/lib/passwords/queries";
import { PANEL_SPOT, useSwapPress } from "@/lib/swap-press";
import { queryClient } from "@/query-client";
import {
  ComputerStopButton,
  laterTurn,
  useComputerStop,
} from "./computer-stop";

/** Who the Bot is, by name, or "The Bot" when it can't be named. */
export function useWho(botId: string, name?: string): string {
  const named = useBotNames()(botId);
  if (name) return name;
  return named && named !== GONE_BOT ? named : "The Bot";
}

/** The name of the panel's status line, which says how the computer stands. */
export const COMPUTER_STATE_NAME = "Computer state";

/** The id of the control the panel's block focuses when the conversation's card points at it. */
export const PANEL_PRIMARY_ID = "computer-panel-primary";

/**
 * Under the computer panel's screen, in the new design: who has the wheel and what the person can do about it.
 *
 * - The person holds it: "You have control", why, Open computer (watch it full size) and Hand back (or "I've signed
 *   in" for a sign-in they took over).
 * - The Bot asks for them: what it needs, Take control and Cancel request.
 * - Otherwise: how the computer stands, in the shared words (lib/computers/state-words.ts), with Take control only on
 *   a running computer, ready or in a Bot's use (or someone else has control, and nothing here is theirs to press).
 *
 * Every button sends the id of the request it was drawn for, so a press after that request ended is ignored. Taking
 * opens the screen full size, as the request card's Control computer does; nothing else here takes.
 */
export function ComputerPanelControl({
  botId,
  name,
}: {
  botId: string;
  name?: string;
}) {
  const { control, busy, changing, turnedAt, problem, change, someoneElse } =
    useComputerControl(botId);
  const who = useWho(botId, name);
  const holding =
    control?.holder === "human" && !control.transitioning && !someoneElse;
  const signIn = useSignInAtWheel(control, holding);
  const computer = useQuery(computerStatusQueryOptions(botId)).data;
  /*
   * STOP, WHERE THE PANEL COVERS THE MESSAGE BOX. Below the width the panel opens over the page at (a phone, a narrow
   * window), the box and its Stop are under it: while a run is live the panel offers that same Stop beside Take
   * control or Hand back (./computer-stop.tsx). Beside the page, the box's own Stop is in view, and the panel adds none.
   */
  const stop = useComputerStop(botId, useMedia(COMPACT_PANEL), {
    pending: busy,
    turnedAt,
    place: PANEL_SPOT,
  });
  /*
   * The block's main button is Hand back while the person holds the wheel and Take control once the Bot does, in the
   * same place at the block's end: one gate for both (shared/swap-press.ts), drawn above whichever is shown, so the
   * second click of a double click on one never lands on the other. Busy from the press until the wheel answers.
   */
  const primary = useSwapPress(
    holding ? "release" : control?.requested ? "answer" : "take",
    // The panel's spot: a control drawn there right after a press of this one (its Stop) waits out the second too,
    // and this one waits out the second after a press of the Stop already beside it.
    {
      pending: busy,
      turnedAt: laterTurn(turnedAt, stop.stoppedAt),
      place: PANEL_SPOT,
    },
  );
  // While a press is going, the status line says what is under way, as the button does.
  const underWay = changing ? WHEEL_CHANGING_WORDS[changing] : null;
  if (!control) return null;
  const standing = computerStanding(computer, control);
  const requestId = control.request?.id;
  const failed = problem ? (
    <p className="computer-control-problem" role="alert">
      {problem}
    </p>
  ) : null;

  if (holding) {
    const why = passkeyNotice(control) ?? botsReason(control);
    return (
      <div className="computer-help" data-held="">
        <div>
          <b aria-label={COMPUTER_STATE_NAME} role="status">
            <IconPointer aria-hidden />
            {underWay ?? COMPUTER_STATE_WORDS.held}
          </b>
          <p>{why ?? `${who} will wait until you hand the computer back.`}</p>
          {failed}
        </div>
        <div>
          <Button
            className="computer-button"
            data-quiet=""
            onClick={() => watchComputer(botId)}
            size="sm"
            variant="ghost"
          >
            Open computer
          </Button>
          <ComputerStopButton look="panel-quiet" stop={stop} />
          <Button
            className="computer-button"
            data-primary=""
            {...primary.button}
            id={PANEL_PRIMARY_ID}
            onClick={() =>
              primary.press(async () => {
                if (!(await change?.("release", requestId))) return;
                if (signIn)
                  void queryClient.invalidateQueries({
                    queryKey: passwordKeys.all,
                  });
              })
            }
            size="sm"
          >
            <SwapLabel
              busy={primary.busy}
              busyWords={underWay ?? WHEEL_CHANGING_WORDS.release}
            >
              {signIn ? "I've signed in" : "Hand back"}
            </SwapLabel>
          </Button>
        </div>
      </div>
    );
  }

  if (control.requested && !someoneElse) {
    const asked = waitingReason(control);
    return (
      <div className="computer-help">
        <div>
          <b>{`${who} needs you`}</b>
          {asked ? <p>{asked}</p> : null}
          {failed}
        </div>
        <div>
          <Button
            className="computer-button"
            data-primary=""
            {...primary.button}
            disabled={primary.button.disabled || control.transitioning}
            id={PANEL_PRIMARY_ID}
            onClick={() =>
              primary.press(async () => {
                if (await change?.("take", requestId)) watchComputer(botId);
              })
            }
            size="sm"
          >
            <SwapLabel
              busy={primary.busy}
              busyWords={underWay ?? WHEEL_CHANGING_WORDS.take}
            >
              Take control
            </SwapLabel>
          </Button>
          <Button
            className="computer-button"
            data-quiet=""
            disabled={busy || control.transitioning || !requestId}
            onClick={() => void change?.("cancel", requestId)}
            size="sm"
            variant="ghost"
          >
            Cancel request
          </Button>
          <ComputerStopButton look="panel-quiet" stop={stop} />
        </div>
      </div>
    );
  }

  /*
   * How the computer stands, in the one word list every place uses (lib/computers/state-words.ts), from the status the
   * screen reads too (which never wakes the computer). Take control only where the design offers it: on a running
   * computer, ready or in a Bot's use. Off, paused, starting or unable to start, there is no screen to drive.
   */
  const status = control.transitioning
    ? "Finishing the current action…"
    : someoneElse
      ? "Someone else has control"
      : (underWay ?? (standing ? COMPUTER_STATE_WORDS[standing] : null));
  if (status === null) return null;
  return (
    <div className="computer-status" data-standing={standing}>
      <span aria-label={COMPUTER_STATE_NAME} role="status">
        {someoneElse ? (
          <IconEye aria-hidden />
        ) : (
          <IconDeviceDesktop aria-hidden />
        )}
        {status}
      </span>
      <ComputerStopButton look="panel" stop={stop} />
      {someoneElse || !offersTakeControl(standing) ? null : (
        <Button
          className="computer-button"
          {...primary.button}
          disabled={primary.button.disabled || control.transitioning}
          onClick={() =>
            primary.press(async () => {
              if (await change?.("take")) watchComputer(botId);
            })
          }
          size="sm"
          variant="ghost"
        >
          <SwapLabel
            busy={primary.busy}
            busyWords={underWay ?? WHEEL_CHANGING_WORDS.take}
          >
            <IconPointer aria-hidden />
            Take control
          </SwapLabel>
        </Button>
      )}
      {failed}
    </div>
  );
}
