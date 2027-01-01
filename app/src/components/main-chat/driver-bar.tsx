import { useId } from "react";
import { BotOrb } from "@/components/agents/bot-orb";
import { IconArrowUp } from "@/components/icons";
import {
  MessageBoxStack,
  MessageBoxStop,
} from "@/components/message-box/message-box";
import { reviewLabel, type Waiting } from "@/lib/main-chat/driver";
import { cn } from "@/lib/utils";
import {
  DRIVER_INFO_NARROW_TYPE,
  DRIVER_INFO_TYPE,
  DRIVER_NAME_TYPE,
  REVIEW_TYPE,
  TAKE_OVER_TYPE,
} from "./type";

/**
 * In place of the message box, in a subthread its Bot drives: who is driving, Take over, and while the
 * Bot's job here is open, its Stop, where the box's own Stop sits.
 *
 * The design's `#driverBar` and its `status`: the Bot's 24px orb and "{Bot} is driving" in 14px muted
 * words with the name in ink, and Take over as a 38px pill on the choice face.
 *
 * - While an approval, a pause or a request waits on the person, Review takes the place of "is
 *   driving", right after the name, in the Bot's own readable colour with an up arrow: it brings
 *   that request forward where it is decided (`onReview`). Take over goes quiet beside it: taking
 *   over answers nothing.
 * - While a question waits, the bar says only "{Bot} is driving", without the orb: the question is
 *   answered where it is asked. Take over goes quiet too.
 * - On its computer the Bot is "driving this subthread", and Take over says "Take over subthread".
 * - Once the Bot's job here ended without its result (`jobEnded`: the person stopped it, or it
 *   couldn't finish), nothing runs or waits: the bar says where the job stands ("{Bot} · Stopped"),
 *   never that the Bot is driving, and offers neither Take over nor Stop. The design's quiet status
 *   "still tells the truth", and its stopped job is over.
 *
 * On a phone, and in a column of 575px or less, every button is at least 44px square.
 */
export function DriverBar({
  bot,
  waiting,
  computerStep = false,
  pending = false,
  onTakeOver,
  onReview,
  stop,
  ended,
}: {
  bot: { name: string; seed: string | null; finish: string | null | undefined };
  waiting: Waiting;
  /** The Bot is working on its computer: the bar names the subthread, which is all Take over takes. */
  computerStep?: boolean;
  pending?: boolean;
  onTakeOver: () => void;
  /** Brings the waiting request forward. Absent, no Review button. */
  onReview?: () => void;
  /**
   * Stops the job the Bot is doing here, named for it: the subthread's own Stop, as a background
   * subagent has its own (Claude Code's `x` on its row). Absent while nothing here can be stopped.
   */
  stop?: { name: string; pending: boolean; onStop: () => void };
  /**
   * The Bot's job here ended without its result (`jobEnded`): where it stands, and its word. The bar
   * then says that, and offers no Take over and no Stop.
   */
  ended?: { state: "stopped" | "failed"; label: string };
}) {
  const labelId = useId();
  if (ended)
    return (
      <MessageBoxStack place="conversation">
        <div
          className="@container/composer w-full"
          data-glass=""
          data-slot="composer"
        >
          <div
            className="flex min-h-[38px] items-center gap-3 ps-[7px] @max-[490px]/composer:ps-[5px] phone:min-h-11 phone:ps-2"
            data-ended={ended.state}
            data-slot="driver-bar"
          >
            <div
              className={cn(
                "flex min-w-0 items-center gap-2.5 text-muted-foreground @max-[490px]/composer:gap-2 phone:min-h-11",
                DRIVER_INFO_TYPE,
              )}
            >
              <BotOrb
                finish={bot.finish ?? null}
                name={bot.name}
                seed={bot.seed}
                size={24}
              />
              <span className={cn("min-w-0 truncate", DRIVER_INFO_NARROW_TYPE)}>
                <bdi className={cn("text-foreground", DRIVER_NAME_TYPE)}>
                  {bot.name}
                </bdi>
                {` · ${ended.label}`}
              </span>
            </div>
          </div>
        </div>
      </MessageBoxStack>
    );
  const review = onReview && !computerStep ? reviewLabel(waiting) : null;
  const question = waiting.kind === "question";
  const asksUser = Boolean(review) || question;
  return (
    /*
     * In the message box's own frame and glass, as the design draws it (its `#driverBar` sits inside
     * `#composer`, the fields hidden): the stack draws the conversation's decision dock on the same
     * glass, as the box's does (`MessageBoxDock`), and the transcript runs on under both. Its own container, so it narrows with its column.
     */
    <MessageBoxStack place="conversation">
      <div
        className="@container/composer w-full"
        data-driving=""
        data-glass=""
        data-slot="composer"
      >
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
            {question ? (
              <span className={cn("min-w-0 truncate", DRIVER_INFO_NARROW_TYPE)}>
                {bot.name} is driving
              </span>
            ) : (
              <>
                <BotOrb
                  finish={bot.finish ?? null}
                  name={bot.name}
                  seed={bot.seed}
                  size={24}
                />
                <span
                  className={cn(
                    "min-w-0",
                    review ? "flex flex-wrap items-center gap-x-2" : "truncate",
                    DRIVER_INFO_NARROW_TYPE,
                  )}
                >
                  <bdi className={cn("text-foreground", DRIVER_NAME_TYPE)}>
                    {bot.name}
                  </bdi>
                  {review ? (
                    <button
                      // The Bot's colour, kept readable (`bot-signal`).
                      className={cn(
                        "inline-flex min-h-9 items-center gap-1 rounded-md p-1 text-bot-signal @max-[575px]/composer:min-h-11 @max-[575px]/composer:min-w-11 @max-[575px]/composer:px-0",
                        REVIEW_TYPE,
                      )}
                      data-slot="driver-review"
                      onClick={onReview}
                      type="button"
                    >
                      {review}
                      <IconArrowUp aria-hidden className="size-4 shrink-0" />
                    </button>
                  ) : computerStep ? (
                    " is driving this subthread"
                  ) : (
                    " is driving"
                  )}
                </span>
              </>
            )}
          </div>
          <button
            aria-describedby={labelId}
            className={cn(
              TAKE_OVER_TYPE,
              "min-h-[38px] shrink-0 whitespace-nowrap rounded-full px-[17px] py-2 transition-colors @max-[490px]/composer:px-[13px] @max-[370px]/composer:px-[11px] tap:min-h-11 tap:min-w-11 disabled:opacity-60",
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
            data-slot="driver-take-over"
            disabled={pending}
            onClick={onTakeOver}
            type="button"
          >
            {computerStep ? "Take over subthread" : "Take over"}
          </button>
          {stop ? (
            // Where Send and Stop sit in the message box, the same square.
            <MessageBoxStop
              aria-label={`Stop ${stop.name}`}
              className="shrink-0"
              data-slot="driver-stop"
              disabled={stop.pending}
              onClick={stop.onStop}
              title={`Stop ${stop.name}`}
            />
          ) : null}
        </div>
      </div>
    </MessageBoxStack>
  );
}
