import { expect } from "bun:test";
import { waitFor } from "@testing-library/react";

/**
 * A control that turned into its opposite under a press, once it takes a press of its own: Stop the Bot
 * in the second after Send turned into it, or Resume computer after Pause computer, is the rest of a
 * double click and ignores a press (lib/swap-press.ts). So does one drawn within a second of a press of
 * any such control (the driver bar's Take over, drawn again after a first press). A person who means it
 * presses after that, and so does a test that stops the Bot it just started. Read off the control's own
 * state, never a fixed wait.
 */
export async function whenReady(
  control: HTMLElement | Promise<HTMLElement>,
): Promise<HTMLElement> {
  const element = await control;
  await waitFor(
    () =>
      expect({
        disabled: element.hasAttribute("disabled"),
        ariaDisabled: element.getAttribute("aria-disabled") === "true",
      }).toEqual({ disabled: false, ariaDisabled: false }),
    { timeout: 5000 },
  );
  return element;
}
