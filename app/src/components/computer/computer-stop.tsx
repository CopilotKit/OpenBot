import { useState } from "react";
import { IconPlayerStopFilled } from "@/components/icons";
import { useSidePanelIfAny } from "@/components/redesign-shell/side-panel/side-panel";
import { Button } from "@/components/ui/button";
import { useLiveStop } from "@/lib/computers/live-stop";
import { type SwapPress, useSwapPress } from "@/lib/swap-press";

/** Stop's name, the one the message box's Stop has: a surface over the box offers the same control. */
export const STOP_NAME = "Stop the Bot";

/** A surface's Stop, and when it was last pressed, for the controls beside it. */
export type ComputerStop = {
  /** Offered: a run is live in the conversation this computer works for, and the surface covers its box. */
  shown: boolean;
  gate: SwapPress;
  press: () => void;
  /** When Stop was last pressed here: Take control beside it settles for the second after (shared/swap-press.ts). */
  stoppedAt: number | null;
};

/**
 * Stop for a surface that covers the message box while `botId`'s computer works for a live run (lib/computers/live-stop.ts):
 * the box's own Stop, offered only while `covers` and only while the run is live, gone the moment it ends.
 *
 * Beside Take control, on the one rule (shared/swap-press.ts): Stop waits while the wheel is changing hands and for
 * the second after it turned (`pending`, `turnedAt`), and Take control waits for the second after Stop (`stoppedAt`),
 * so the second click of a double click never does the other one.
 */
export function useComputerStop(
  botId: string,
  covers: boolean,
  wheel: {
    pending?: boolean;
    turnedAt?: number | null;
    /** The place it takes turns in with the wheel's button, where that button names one (`PANEL_SPOT`). */
    place?: string;
  },
): ComputerStop {
  const chat = useSidePanelIfAny()?.current?.chat ?? null;
  const live = useLiveStop(botId, chat);
  const stop = covers ? live : null;
  const [stoppedAt, setStoppedAt] = useState<number | null>(null);
  const gate = useSwapPress(stop ? "stop" : undefined, {
    pending: wheel.pending === true,
    turnedAt: wheel.turnedAt ?? null,
    ...(wheel.place ? { place: wheel.place } : {}),
  });
  return {
    shown: stop !== null,
    gate,
    press: () =>
      gate.press(() => {
        if (!stop) return;
        setStoppedAt(Date.now());
        stop();
      }),
    stoppedAt,
  };
}

/** The later of two turns, either unknown: what a control beside Stop settles from. */
export function laterTurn(
  a: number | null | undefined,
  b: number | null | undefined,
): number | null {
  if (a == null) return b ?? null;
  if (b == null) return a;
  return Math.max(a, b);
}

/**
 * The Stop button, drawn as the controls beside it are: the panel's block (`computer-button`, quiet or on its wash) or
 * the full-size screen's toolbar (the outlined small button its Take control is).
 */
export function ComputerStopButton({
  stop,
  look,
}: {
  stop: ComputerStop;
  look: "panel" | "panel-quiet" | "toolbar";
}) {
  if (!stop.shown) return null;
  const toolbar = look === "toolbar";
  return (
    <Button
      aria-label={STOP_NAME}
      className={toolbar ? undefined : "computer-button"}
      data-computer-stop=""
      {...(look === "panel-quiet" ? { "data-quiet": "" } : {})}
      {...stop.gate.button}
      onClick={stop.press}
      size="sm"
      variant={toolbar ? "outline" : "ghost"}
    >
      <IconPlayerStopFilled aria-hidden data-icon="inline-start" />
      Stop
    </Button>
  );
}
