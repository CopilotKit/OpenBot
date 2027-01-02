import { useEffect, useRef } from "react";
import { IconDeviceDesktop } from "@/components/icons";
import { SwapLabel } from "@/components/swap-label";
import { Button } from "@/components/ui/button";
import { WHEEL_CHANGING_WORDS } from "@/lib/computers/state-words";
import { useComputerControl } from "@/lib/computers/use-control";
import { useListWords } from "@/lib/inbox/design-words";
import { useSignInAtWheel } from "@/lib/passwords/at-wheel";
import { passwordKeys } from "@/lib/passwords/queries";
import { useSwapPress } from "@/lib/swap-press";
import { queryClient } from "@/query-client";
import { laterTurn } from "./computer-stop";
import { useComputerInUse } from "./use-computer-in-use";

/** The same ownership action appears in chat, the computer sidebar, and the full-size viewer. */
export function ComputerControlButton({
  computerId,
  onTakeControl,
  onSignedIn,
  prominent = false,
  pressedBeside = null,
}: {
  computerId: string;
  onTakeControl?: () => void;
  /** The person said "I've signed in" here: the sign-in they held the wheel for is done, and so is their screen. */
  onSignedIn?: () => void;
  /** Take control drawn solid rather than outlined: where it is the one action offered, over the Bot's screen. */
  prominent?: boolean;
  /** When a control beside it was pressed (Stop): this one waits out the rest of that second (shared/swap-press.ts). */
  pressedBeside?: number | null;
}) {
  const { control, busy, changing, turnedAt, problem, change, someoneElse } =
    useComputerControl(computerId);
  // Someone else's wheel is not the person's to hand back, and not theirs to take from under them either.
  const human = control?.holder === "human" && !someoneElse;
  // Holding it to sign in: handing it back is saying so, and the server finishes the sign-in with it.
  const signIn = useSignInAtWheel(control, human);
  /*
   * ONE BUTTON, TWO OPPOSITE ACTIONS, IN ONE PLACE. Busy from the press until the wheel answers (from here or any other
   * view of this computer), then the action it turned into ignores a press for a second: the second click of a double
   * click on Hand back took the computer back from the Bot (shared/swap-press.ts). A Hand back drawn in the screen a
   * take just opened waits out the same second.
   */
  const swap = useSwapPress(human ? "release" : "take", {
    pending: busy,
    turnedAt: laterTurn(turnedAt, pressedBeside),
    disabled: !control || control.transitioning || someoneElse,
  });
  return (
    <div className="flex flex-col items-start gap-1">
      <Button
        size="sm"
        variant={human || prominent ? "default" : "outline"}
        {...swap.button}
        aria-busy={
          swap.button["aria-busy"] ?? (control?.transitioning || undefined)
        }
        onClick={() =>
          swap.press(async () => {
            if (await change?.(human ? "release" : "take")) {
              if (!human) onTakeControl?.();
              // The sign-in finished with the hand-back: its card and form say so now, not at their next look.
              if (signIn) {
                void queryClient.invalidateQueries({
                  queryKey: passwordKeys.all,
                });
                onSignedIn?.();
              }
            }
          })
        }
      >
        <SwapLabel
          busy={swap.busy}
          busyWords={
            WHEEL_CHANGING_WORDS[changing ?? (human ? "release" : "take")]
          }
        >
          {human ? (signIn ? "I've signed in" : "Hand back") : "Take control"}
        </SwapLabel>
      </Button>
      {control?.transitioning ? (
        <span className="text-xs text-muted-foreground" role="status">
          Finishing the current action…
        </span>
      ) : null}
      {problem ? (
        <span className="max-w-64 text-xs text-destructive" role="alert">
          {problem}
        </span>
      ) : null}
    </div>
  );
}

/**
 * The header's way into the Computer: an icon that opens and closes it, with a dot when the
 * Computer wants the person, and a green one, pulsing, while the Bot is using it
 * (`useComputerInUse`). Using it never opens the Computer: that took the conversation away from
 * the person reading it, during the first task too. The live dot is the browser narration's own. Taking and handing back control happen inside the Computer, where the
 * person can see what they are taking over; the Computer opens itself once for each new prompt.
 *
 * NOT OVER THE CARD ASKING. Where the Computer has no room beside the conversation (`fitsBeside`, a
 * phone or a narrow window) it is a sheet over all of it, and a Bot asking to be taken over has its
 * card, with Take control, in the conversation: the sheet hid that card. There the take-over does
 * not open the Computer, and the dot is the prompt (`useCardsFirst` closes it if it is open). The
 * masked box a Bot asks for a password in is drawn only in the Computer, so for that the sheet
 * still opens, and closing it is the way back to the conversation.
 */
export function ComputerChatControls({
  computerId,
  noComputers = false,
  fitsBeside = true,
  open,
  onOpenChange,
}: {
  computerId?: string;
  /**
   * This OpenBot has no computers for Bots (`useNoBotComputers`). The icon stays, because the
   * Computer it opens is where a person is told so, but nobody can hold a wheel that isn't there,
   * so who has control is not read: the server refuses it, once a second, for as long as a
   * conversation is open.
   */
  noComputers?: boolean;
  /** The Computer opens beside the conversation, not over it. */
  fitsBeside?: boolean;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const { control, someoneElse } = useComputerControl(
    computerId ?? "",
    Boolean(computerId) && !noComputers,
  );
  const needsYou = Boolean(
    control &&
      (control.requested ||
        (control.holder === "human" && !someoneElse) ||
        control.recoveryRequired ||
        control.secretWanted !== undefined),
  );
  const inUse = useComputerInUse(noComputers ? undefined : computerId);
  const listWords = useListWords();
  const promptKey = needsYou
    ? `${computerId}:${control?.secretWanted ?? control?.request?.id ?? "human"}`
    : null;
  // Over the conversation, only the masked box, which is nowhere else.
  const opensItself = fitsBeside || control?.secretWanted !== undefined;
  const shownPrompt = useRef<string | null>(null);
  const mayOpen = useRef(opensItself);
  mayOpen.current = opensItself;
  useEffect(() => {
    if (shownPrompt.current === promptKey) return;
    shownPrompt.current = promptKey;
    // Surface each new prompt once; closing the Computer remains a real dismissal.
    if (promptKey && mayOpen.current) onOpenChange(true);
  }, [promptKey, onOpenChange]);
  return (
    <Button
      aria-expanded={open}
      aria-label={open ? "Close Computer" : "Open Computer"}
      className={open ? "relative bg-foreground/5" : "relative"}
      data-computer-button=""
      disabled={!computerId}
      onClick={() => onOpenChange(!open)}
      size="icon"
      variant="ghost"
    >
      <IconDeviceDesktop className="size-4.5" />
      {needsYou ? (
        <span
          aria-label={listWords.input}
          className="absolute top-1 right-1 size-2 rounded-full bg-warning ring-2 ring-background"
          role="img"
        />
      ) : inUse && !open ? (
        <span
          aria-label="In use"
          className="absolute top-1 right-1 size-2 rounded-full bg-success ring-2 ring-background motion-safe:animate-pulse"
          role="img"
        />
      ) : null}
    </Button>
  );
}
