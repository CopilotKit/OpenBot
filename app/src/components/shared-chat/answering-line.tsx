import { useId } from "react";
import { BotOrb } from "@/components/agents/bot-orb";
import { cn } from "@/lib/utils";

/**
 * Above the message box in a shared conversation, while a Bot works for someone else: "{Bot} is
 * answering {Person}", in the look of a subthread's driver bar (`DriverBar`): the Bot's 24px orb and
 * 14px muted words with the names in ink. The person typing can still talk to the room; only the
 * one who asked stops the Bot or answers it (on its line).
 *
 * TAKE OVER IS THE SERVER'S TO OFFER. Taking a turn from another person is not built yet; the button
 * shows only when a caller passes `onTakeOver`, so the real one plugs in here without a rewrite.
 */
export function AnsweringLine({
  bot,
  person,
  onTakeOver,
  pending = false,
}: {
  bot: { name: string; seed: string };
  /** The person the Bot is working for: the one driving it. */
  person: { id: string; name: string };
  onTakeOver?: () => void;
  pending?: boolean;
}) {
  const labelId = useId();
  return (
    // Its own container, so it narrows with the column it sits in, as the message box does.
    <div className="@container/composer w-full">
      <div
        className="flex min-h-[38px] items-center justify-between gap-3 ps-[7px] @max-[490px]/composer:gap-2 @max-[490px]/composer:ps-[5px] phone:min-h-11 phone:gap-1.5 phone:ps-2"
        data-driver-id={person.id}
        data-slot="answering-line"
        role="status"
      >
        <div
          className="flex min-w-0 items-center gap-2.5 text-[14px]/[1.36] tracking-[-.013em] text-muted-foreground @max-[490px]/composer:gap-2 @max-[490px]/composer:text-[13px] phone:min-h-11 phone:text-[14px]"
          id={labelId}
        >
          <BotOrb name={bot.name} seed={bot.seed} size={24} />
          <span className="min-w-0 truncate @max-[370px]/composer:text-[12.5px]">
            <bdi className="font-[535] text-foreground">{bot.name}</bdi> is
            answering <bdi className="font-[535] text-foreground">{person.name}</bdi>
          </span>
        </div>
        {onTakeOver ? (
          <button
            aria-describedby={labelId}
            className={cn(
              "min-h-[38px] shrink-0 whitespace-nowrap rounded-full px-[17px] py-2 text-[13px]/[1.25] font-[560] tracking-[-.012em] transition-colors @max-[490px]/composer:px-[13px] @max-[370px]/composer:px-[11px] phone:min-h-11 phone:min-w-11 phone:px-3.5! disabled:opacity-60",
              "bg-bot-choice text-bot-choice-ink hover:bg-bot-choice-hover active:bg-bot-choice-hover",
            )}
            disabled={pending}
            onClick={onTakeOver}
            type="button"
          >
            Take over
          </button>
        ) : null}
      </div>
    </div>
  );
}

/**
 * The turn another person is driving now, if any: the first Bot line that is running or waiting
 * and was asked by someone other than the reader. Only the asker controls a turn, so the reader's
 * own turns need no line (their Stop is on the Bot's line).
 */
export function turnDrivenByOther<
  L extends {
    agentId: string | null;
    status: string;
    askedBy?: string;
    ownerUserId: string;
  },
>(lines: readonly L[], me: string | undefined): L | undefined {
  return lines.find(
    (line) =>
      line.agentId !== null &&
      (line.status === "running" || line.status === "waiting") &&
      (line.askedBy ?? line.ownerUserId) !== me,
  );
}
