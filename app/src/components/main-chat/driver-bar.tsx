import { useId } from "react";
import { BotOrb } from "@/components/agents/bot-orb";
import { type Waiting, reviewLabel } from "@/lib/main-chat/driver";
import { cn } from "@/lib/utils";
import {
  DRIVER_INFO_NARROW_TYPE,
  DRIVER_INFO_TYPE,
  DRIVER_NAME_TYPE,
  REVIEW_TYPE,
  TAKE_OVER_TYPE,
} from "./type";

/**
 * In place of the message box, in a subthread its Bot drives: who is driving, and Take over.
 *
 * The design's `#driverBar`: the Bot's 24px orb and "{Bot} is driving" in 14px muted words with the
 * name in ink, and Take over as a 38px pill on the choice face. While the Bot waits on the person (an
 * approval, a pause, a request) a Review button shows that card in the transcript, in the Bot's own
 * signal color, and Take over goes quiet beside it: taking over answers nothing. On a phone every
 * button is at least 44px square.
 */
export function DriverBar({
  bot,
  waiting,
  computerStep = false,
  pending = false,
  onTakeOver,
  onReview,
}: {
  bot: { name: string; seed: string | null; finish: string | null | undefined };
  waiting: Waiting;
  /** The Bot is working on its computer: the bar names the subthread, which is all Take over takes. */
  computerStep?: boolean;
  pending?: boolean;
  onTakeOver: () => void;
  /** Scrolls the waiting card into view. Absent, no Review button. */
  onReview?: () => void;
}) {
  const labelId = useId();
  const review = onReview ? reviewLabel(waiting) : null;
  const asksUser = waiting.kind !== "none";
  return (
    // Its own container, so it narrows with the column it sits in, as the message box does.
    <div className="@container/composer w-full">
      <div
        className="flex min-h-[38px] items-center justify-between gap-3 ps-[7px] @max-[490px]/composer:gap-2 @max-[490px]/composer:ps-[5px] phone:min-h-11 phone:gap-1.5 phone:ps-2"
        data-asks-user={asksUser || undefined}
        data-slot="driver-bar"
      >
        <div
          className={cn(
            "flex min-w-0 items-center gap-2.5 text-muted-foreground @max-[490px]/composer:gap-2 phone:min-h-11",
            DRIVER_INFO_TYPE,
          )}
          id={labelId}
        >
          <BotOrb
            finish={bot.finish}
            name={bot.name}
            seed={bot.seed}
            size={24}
          />
          <span className={cn("min-w-0 truncate", DRIVER_INFO_NARROW_TYPE)}>
            <bdi className={cn("text-foreground", DRIVER_NAME_TYPE)}>
              {bot.name}
            </bdi>
            {computerStep && !asksUser
              ? " is driving this subthread"
              : " is driving"}
          </span>
        </div>
        <div className="flex shrink-0 items-center gap-1">
          {review ? (
            <button
              // The Bot's colour, kept readable (`bot-signal`).
              className={cn(
                "min-h-9 rounded-md p-1 text-bot-signal @max-[575px]/composer:min-h-11 @max-[575px]/composer:min-w-11 @max-[575px]/composer:px-0",
                REVIEW_TYPE,
              )}
              onClick={onReview}
              type="button"
            >
              {review}
            </button>
          ) : null}
          <button
            aria-describedby={labelId}
            className={cn(
              TAKE_OVER_TYPE,
              "min-h-[38px] whitespace-nowrap rounded-full px-[17px] py-2 transition-colors @max-[490px]/composer:px-[13px] @max-[370px]/composer:px-[11px] tap:min-h-11 tap:min-w-11 disabled:opacity-60",
              /*
               * The order the design's rules win in: a phone's 14px over the narrow column's 13px and
               * 11px; beside Review in a column of 575px or less, 10px over everything.
               */
              review
                ? "@max-[575px]/composer:px-2.5! phone:px-3.5"
                : "phone:px-3.5!",
              asksUser
                ? "bg-transparent text-muted-foreground hover:bg-muted hover:text-foreground"
                : "bg-bot-choice text-bot-choice-ink hover:bg-bot-choice-hover active:bg-bot-choice-hover",
            )}
            disabled={pending}
            onClick={onTakeOver}
            type="button"
          >
            {computerStep && !asksUser ? "Take over subthread" : "Take over"}
          </button>
        </div>
      </div>
    </div>
  );
}
