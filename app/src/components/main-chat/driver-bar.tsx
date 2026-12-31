import { useId } from "react";
import { BotOrb } from "@/components/agents/bot-orb";
import { type Waiting, reviewLabel } from "@/lib/main-chat/driver";
import { cn } from "@/lib/utils";

/**
 * In place of the message box, in a subthread its Bot drives: who is driving, and Take over.
 *
 * The handoff's `#driverBar`: the Bot's 24px orb and "{Bot} is driving" in 14px muted words with the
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
  bot: { name: string; seed: string };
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
        className="flex min-h-[38px] items-center justify-between gap-3 ps-[7px] @max-[490px]/composer:gap-2 @max-[490px]/composer:ps-[5px] max-md:min-h-11 max-md:gap-1.5 max-md:ps-2"
        data-asks-user={asksUser || undefined}
        data-slot="driver-bar"
      >
        <div
          className="flex min-w-0 items-center gap-2.5 text-[14px]/[1.36] tracking-[-.013em] text-muted-foreground @max-[490px]/composer:gap-2 @max-[490px]/composer:text-[13px] max-md:min-h-11 max-md:text-[14px]"
          id={labelId}
        >
          <BotOrb name={bot.name} seed={bot.seed} size={24} />
          <span className="min-w-0 truncate @max-[370px]/composer:text-[12.5px]">
            <bdi className="font-[535] text-foreground">{bot.name}</bdi>
            {computerStep && !asksUser
              ? " is driving this subthread"
              : " is driving"}
          </span>
        </div>
        <div className="flex shrink-0 items-center gap-1">
          {review ? (
            <button
              className="min-h-9 rounded-full p-1 text-[13px] font-[560] max-md:min-h-11 max-md:min-w-11"
              onClick={onReview}
              style={{ color: "var(--signal-text, var(--foreground))" }}
              type="button"
            >
              {review}
            </button>
          ) : null}
          <button
            aria-describedby={labelId}
            className={cn(
              "min-h-[38px] whitespace-nowrap rounded-full px-[17px] py-2 text-[13px]/[1.25] font-[560] tracking-[-.012em] transition-colors @max-[490px]/composer:px-[13px] @max-[370px]/composer:px-[11px] max-md:min-h-11 max-md:min-w-11 max-md:px-3.5 disabled:opacity-60",
              asksUser
                ? "bg-transparent text-muted-foreground hover:bg-muted"
                : "bg-secondary text-secondary-foreground hover:bg-muted active:bg-muted",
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
