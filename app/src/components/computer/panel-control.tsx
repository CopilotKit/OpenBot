import { useQuery } from "@tanstack/react-query";
import { IconDeviceDesktop, IconEye, IconPointer } from "@/components/icons";
import { Button } from "@/components/ui/button";
import { GONE_BOT, useBotNames } from "@/lib/agents/bot-names";
import {
  botsReason,
  passkeyNotice,
  waitingReason,
} from "@/lib/computers/control";
import { watchComputer } from "@/lib/computers/panel-view";
import {
  activityState,
  computerStatusQueryOptions,
} from "@/lib/computers/queries";
import { useComputerControl } from "@/lib/computers/use-control";
import { useSignInAtWheel } from "@/lib/passwords/at-wheel";
import { passwordKeys } from "@/lib/passwords/queries";
import { queryClient } from "@/query-client";

/** Who the Bot is, by name, or "The Bot" when it can't be named. */
export function useWho(botId: string, name?: string): string {
  const named = useBotNames()(botId);
  if (name) return name;
  return named && named !== GONE_BOT ? named : "The Bot";
}

/** The id of the control the panel's block focuses when the conversation's card points at it. */
export const PANEL_PRIMARY_ID = "computer-panel-primary";

/**
 * Under the computer panel's screen, in the new design: who has the wheel and what the person can do about it.
 *
 * - The person holds it: "You have control", why, Open computer (watch it full size) and Hand back (or "I've signed
 *   in" for a sign-in they took over).
 * - The Bot asks for them: what it needs, Take control and Cancel request.
 * - Otherwise: the Bot has control (or someone else does, and nothing here is theirs to press), with Take control.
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
  const { control, busy, problem, change, someoneElse } =
    useComputerControl(botId);
  const who = useWho(botId, name);
  const holding =
    control?.holder === "human" && !control.transitioning && !someoneElse;
  const signIn = useSignInAtWheel(control, holding);
  const activity = useQuery(computerStatusQueryOptions(botId)).data?.activity;
  if (!control) return null;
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
          <b>
            <IconPointer aria-hidden />
            You have control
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
          <Button
            className="computer-button"
            data-primary=""
            disabled={busy}
            id={PANEL_PRIMARY_ID}
            onClick={async () => {
              if (!(await change?.("release", requestId))) return;
              if (signIn)
                void queryClient.invalidateQueries({
                  queryKey: passwordKeys.all,
                });
            }}
            size="sm"
          >
            {signIn ? "I've signed in" : "Hand back"}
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
            disabled={busy || control.transitioning}
            id={PANEL_PRIMARY_ID}
            onClick={async () => {
              if (await change?.("take", requestId)) watchComputer(botId);
            }}
            size="sm"
          >
            Take control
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
        </div>
      </div>
    );
  }

  /*
   * In use or ready, where the server says (`activity`, read with the screen's own status, which never wakes the
   * computer). An older server doesn't say: then only who has the wheel, as the control read gives it.
   */
  const state = activity ? activityState(activity) : null;
  const status = control.transitioning
    ? "Finishing the current action…"
    : someoneElse
      ? "Someone else has control"
      : state === "working"
        ? `${who} is using the computer`
        : state === "idle"
          ? "Ready"
          : `${who} has control`;
  return (
    <div className="computer-status">
      <span>
        {someoneElse ? (
          <IconEye aria-hidden />
        ) : (
          <IconDeviceDesktop aria-hidden />
        )}
        {status}
      </span>
      {someoneElse ? null : (
        <Button
          className="computer-button"
          disabled={busy || control.transitioning}
          onClick={async () => {
            if (await change?.("take")) watchComputer(botId);
          }}
          size="sm"
          variant="ghost"
        >
          <IconPointer aria-hidden />
          Take control
        </Button>
      )}
      {failed}
    </div>
  );
}
