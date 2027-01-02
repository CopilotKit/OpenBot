import { useId } from "react";
import { BotOrb } from "@/components/agents/bot-orb";
import { type Failure, failureSaid } from "@/lib/load-failure";
import { useSwapPress } from "@/lib/swap-press";
import { PersonFace } from "./person-face";

/**
 * Above the message box in a shared conversation, while a Bot works for someone else: "{Bot} is
 * answering {Person}", in the look of a subthread's driver bar (`DriverBar`): the Bot's 24px orb and
 * 14px muted words with the names in ink. The reader can still talk to the room; only the one who
 * asked stops the Bot or answers it, on its line.
 *
 * No Take over here: taking a shared conversation over changes who drives it, not whose turn this
 * is, and the Bot's reply carries on, so the button is on the driving line (`DrivingLine`) instead.
 */
export function AnsweringLine({
  bot,
  person,
  waiting,
  onTakeOver,
  pending = false,
}: {
  /** `finish`: the one the Bot saved, so its orb is the one it has everywhere. */
  bot: { name: string; seed: string | null; finish: string | null };
  /** The person the Bot is working for: the one driving it. */
  person: { id: string; name: string };
  /**
   * The Bot stopped to ask that person something: "{Bot} is waiting on {Person} to answer" (or "to
   * approve something"). Only they answer it, in their own dock; everyone else reads whom it waits
   * on, and never what it asked (an onlooker sees who is awaited, not the question's body).
   */
  waiting?: "answer" | "approve";
  onTakeOver?: () => void;
  pending?: boolean;
}) {
  const labelId = useId();
  return (
    // Its own container, so it narrows with the column it sits in, as the message box does.
    <div className="@container/composer w-full">
      <div
        className="flex min-h-[38px] items-center justify-between gap-3 ps-[7px] @max-[490px]/composer:gap-2 @max-[490px]/composer:ps-[5px] tap:min-h-11 phone:gap-1.5 phone:ps-2"
        data-driver-id={person.id}
        data-slot="answering-line"
        data-waiting={waiting}
        role="status"
      >
        <div
          className="flex min-w-0 items-center gap-2.5 text-driver text-muted-foreground @max-[490px]/composer:gap-2 @max-[490px]/composer:text-driver-narrow phone:text-driver"
          id={labelId}
        >
          <BotOrb
            finish={bot.finish}
            name={bot.name}
            seed={bot.seed}
            size={24}
          />
          <span className="min-w-0 truncate @max-[370px]/composer:text-driver-name">
            <bdi className="font-[535] text-foreground">{bot.name}</bdi> is{" "}
            {waiting ? "waiting on" : "answering"}{" "}
            <bdi className="font-[535] text-foreground">{person.name}</bdi>
            {waiting === "answer"
              ? " to answer"
              : waiting === "approve"
                ? " to approve something"
                : null}
          </span>
        </div>
        {onTakeOver ? (
          <TakeOverButton
            describedBy={labelId}
            onTakeOver={onTakeOver}
            pending={pending}
          />
        ) : null}
      </div>
    </div>
  );
}

/**
 * Take over, on the choice face, as a subthread's driver bar draws it, and pressed once as it is
 * (lib/swap-press.ts): a second press landing before the first's answer is drawn is ignored where it
 * lands.
 */
function TakeOverButton({
  describedBy,
  onTakeOver,
  pending,
}: {
  describedBy: string;
  onTakeOver: () => void;
  pending: boolean;
}) {
  const press = useSwapPress("take-over", { pending });
  return (
    <button
      aria-busy={press.busy || undefined}
      aria-describedby={describedBy}
      aria-disabled={press.inert || undefined}
      className="min-h-[38px] shrink-0 whitespace-nowrap rounded-full bg-bot-choice px-[17px] py-2 text-action font-[560] text-bot-choice-ink transition-colors hover:bg-bot-choice-hover active:bg-bot-choice-hover disabled:opacity-60 @max-[490px]/composer:px-[13px] @max-[370px]/composer:px-[11px] tap:min-h-11 tap:min-w-11 phone:px-3.5!"
      disabled={pending}
      onClick={() => press.press(onTakeOver)}
      type="button"
    >
      Take over
    </button>
  );
}

/**
 * Above the message box in a shared conversation another person drives: "{Person} is driving", with
 * Take over, as anyone in a Google Meet call can present instead of the person presenting. One person
 * drives at a time, its owner until somebody takes it over. Before anything is said in it nobody does
 * (the server names no driver), so nothing is drawn, as Meet names no presenter until somebody
 * presents. Taking it over changes who drives and
 * nothing else: everyone still writes, and a Bot's reply carries on. Drawn in the answering line's
 * look, with the person's face where a Bot has its orb. Nothing is drawn while the reader drives.
 * Someone who can only read gets no Take over (`onTakeOver` absent).
 */
export function DrivingLine({
  person,
  onTakeOver,
  pending = false,
  error,
}: {
  person: { id: string; name: string };
  onTakeOver?: () => void;
  pending?: boolean;
  /**
   * Why the last Take over didn't go through: said through `failureSaid`, in the server's words for a
   * refusal and calm for a hold that says when to come back.
   */
  error?: Failure | null;
}) {
  const labelId = useId();
  return (
    <div className="@container/composer w-full">
      <div
        className="flex min-h-[38px] items-center justify-between gap-3 ps-[7px] @max-[490px]/composer:gap-2 @max-[490px]/composer:ps-[5px] tap:min-h-11 phone:gap-1.5 phone:ps-2"
        data-driver-id={person.id}
        data-slot="driving-line"
        role="status"
      >
        <div
          className="flex min-w-0 items-center gap-2.5 text-driver text-muted-foreground @max-[490px]/composer:gap-2 @max-[490px]/composer:text-driver-narrow phone:text-driver"
          id={labelId}
        >
          <PersonFace className="size-6" name={person.name} />
          <span className="min-w-0 truncate @max-[370px]/composer:text-driver-name">
            <bdi className="font-[535] text-foreground">{person.name}</bdi> is
            driving
          </span>
        </div>
        {onTakeOver ? (
          <TakeOverButton
            describedBy={labelId}
            onTakeOver={onTakeOver}
            pending={pending}
          />
        ) : null}
      </div>
      {error ? (
        <p
          className="ps-[7px] pt-1 text-12.5 text-destructive"
          data-slot="take-over-error"
          role="alert"
        >
          {failureSaid(error)}
        </p>
      ) : null}
    </div>
  );
}

/**
 * Who drives a shared conversation, as the reader should see it: the member the server names, or,
 * from a server that predates it (`driverPersonId` absent), nobody, so no line is drawn. Undefined
 * while the reader drives.
 */
export function otherDriver(
  driverPersonId: string | undefined,
  me: string | undefined,
): string | undefined {
  if (driverPersonId === undefined || me === undefined) return undefined;
  return driverPersonId === me ? undefined : driverPersonId;
}

/**
 * The turn another person is driving now, if any: the first Bot line that is running or waiting
 * and was asked by someone other than the reader. The reader's own turns need no line: their Stop
 * is on the Bot's line.
 */
export function turnDrivenByOther<
  L extends {
    agentId: string | null;
    status: string;
    askedBy?: string;
    ownerUserId: string;
  },
>(lines: readonly L[], me: string | undefined): L | undefined {
  if (me === undefined) return undefined;
  return lines.find(
    (line) =>
      line.agentId !== null &&
      (line.status === "running" || line.status === "waiting") &&
      (line.askedBy ?? line.ownerUserId) !== me,
  );
}
