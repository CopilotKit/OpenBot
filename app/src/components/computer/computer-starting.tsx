import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import {
  IconDeviceDesktop,
  IconDeviceDesktopExclamation,
  IconMoon,
} from "@/components/icons";
import { Button, buttonVariants } from "@/components/ui/button";
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@/components/ui/empty";
import { Progress } from "@/components/ui/progress";
import { currentUserQueryOptions } from "@/lib/auth/queries";
import { isOrganizationAdmin } from "@/lib/auth/roles";
import { pauseComputerMutationOptions } from "@/lib/computers/mutations";
import { failureSaid } from "@/lib/load-failure";
import { cn } from "@/lib/utils";

/**
 * A Bot's computer on its way up, in the frame where its screen will be.
 *
 * A start is not instant: a computer that was off takes a few seconds, and a first start about a
 * minute. The frame used to hold one muted line on grey for all of it, nothing on it moving, and a
 * person who had just opened the Computer read that as nothing happening. Now it is the app's own
 * in-progress look: the computer's icon on a tile, what is happening in the shimmer a running step
 * has in the conversation, how long it takes, and a bar that moves. The bar claims no percentage,
 * because nothing knows how far a start has got; the sentence says how long one takes.
 *
 * Said to a screen reader once, politely (`role="status"`), and the bar is named for what it waits
 * on. Reduced motion stills the bar's travel and the shimmer: the bar breathes in place instead.
 */
export function ComputerStarting({
  owner,
  className,
  said = "The first start takes about a minute.",
}: {
  /** Whose computer, possessive and lower case: "Sales's", or "the Bot's" without a name. */
  owner: string;
  className?: string;
  /** The line under the title: how long it takes. A first start by default. */
  said?: string;
}) {
  const title = `Starting ${owner} computer`;
  return (
    <div
      className={cn(
        "flex flex-col items-center justify-center gap-2.5 p-4 text-center @sm:gap-3",
        className,
      )}
      data-slot="computer-starting"
    >
      <span
        aria-hidden="true"
        // The empty state's icon tile (`EmptyMedia variant="icon"`), raised off the muted frame.
        className="flex size-8 shrink-0 items-center justify-center rounded-lg border bg-background text-foreground shadow-xs"
      >
        <IconDeviceDesktop className="size-4" />
      </span>
      <span className="flex max-w-xs flex-col gap-0.5" role="status">
        {/* The empty state's heading type, as the problem in this frame has (`ComputerTrouble`). */}
        <span className="tool-line-running font-heading font-medium text-foreground text-sm tracking-tight">
          {title}
        </span>
        <span className="text-muted-foreground text-xs @sm:text-sm">
          {said}
        </span>
      </span>
      <Progress
        aria-label={title}
        // The track a shade darker than the muted frame it sits in, which is its own colour.
        className="w-full max-w-40 @sm:max-w-48 [&_[data-slot=progress-track]]:bg-foreground/10"
        value={null}
      />
    </div>
  );
}

/**
 * A Bot's computer that is off, in the frame where its screen will be, with Turn on.
 *
 * OPENING A SCREEN NEVER STARTS ANYTHING; A PRESS DOES. The screen used to start a computer that was off the moment it
 * came into view, so scrolling a conversation, or leaving the Computer open in a tab, kept computers running nobody had
 * asked for. Now it says the computer is off and that the Bot starts it when it next uses it, and Turn on starts it for
 * a person who wants to see or drive it now (as ChatGPT's browser starts for a task, and taking it over is a press).
 *
 * Drawn as the starting state is (`ComputerStarting`): the computer's icon on a tile, then the sentence, said to a
 * screen reader once (`role="status"`), then the button. `className` places it over the tile; the tile's own button
 * stays under it, so only Turn on takes a press here.
 */
export function ComputerOff({
  owner,
  onTurnOn,
  turningOn = false,
  failed = false,
  className,
}: {
  /** Whose computer, possessive and lower case: "Sales's", or "the Bot's" without a name. */
  owner: string;
  onTurnOn: () => void;
  /** Turn on was pressed and the server has not answered yet. */
  turningOn?: boolean;
  /** Turn on was pressed and could not reach the server: said, so a press is never met with nothing. */
  failed?: boolean;
  className?: string;
}) {
  return (
    <div
      className={cn(
        "flex flex-col items-center justify-center gap-2.5 p-4 text-center @sm:gap-3",
        className,
      )}
      data-slot="computer-off"
    >
      <span
        aria-hidden="true"
        className="flex size-8 shrink-0 items-center justify-center rounded-lg border bg-background text-muted-foreground shadow-xs"
      >
        <IconDeviceDesktop className="size-4" />
      </span>
      <span
        className="max-w-xs text-muted-foreground text-xs @sm:text-sm"
        role="status"
      >
        {`${owner.charAt(0).toUpperCase()}${owner.slice(1)} computer is off. It starts when the Bot next uses it.`}
      </span>
      {failed ? (
        <span className="max-w-xs text-destructive text-xs" role="alert">
          Couldn't turn it on. Try again.
        </span>
      ) : null}
      <Button
        className="pointer-events-auto"
        disabled={turningOn}
        onClick={onTurnOn}
        size="sm"
        type="button"
        variant="outline"
      >
        {turningOn ? "Turning on…" : "Turn on"}
      </Button>
    </div>
  );
}

/**
 * A Bot's computer the person paused (`ComputerStatus.paused`), in the frame where its screen or terminal would be,
 * with Resume computer: as the design draws a paused computer in its panel, in place of the screen and the terminal.
 * Nothing starts or acts on it until it is resumed, so it is never called off, and Turn on is not offered.
 */
export function ComputerPaused({
  owner,
  botId,
  className,
}: {
  /** Whose computer, possessive and lower case: "Sales's", or "the Bot's" without a name. */
  owner: string;
  botId: string;
  className?: string;
}) {
  const client = useQueryClient();
  const resume = useMutation(pauseComputerMutationOptions(client, false));
  return (
    <div
      className={cn(
        "flex flex-col items-center justify-center gap-2.5 p-4 text-center @sm:gap-3",
        className,
      )}
      data-slot="computer-paused"
    >
      <span
        aria-hidden="true"
        className="flex size-8 shrink-0 items-center justify-center rounded-lg border bg-background text-muted-foreground shadow-xs"
      >
        <IconMoon className="size-4" />
      </span>
      <span
        className="max-w-xs text-muted-foreground text-xs @sm:text-sm"
        role="status"
      >
        {`${owner.charAt(0).toUpperCase()}${owner.slice(1)} computer is paused. Nothing runs on it until you resume it.`}
      </span>
      {resume.error ? (
        <span className="max-w-xs text-destructive text-xs" role="alert">
          {failureSaid(resume.error)}
        </span>
      ) : null}
      <Button
        className="pointer-events-auto"
        disabled={resume.isPending}
        onClick={() => resume.mutate(botId)}
        size="sm"
        type="button"
        variant="outline"
      >
        {resume.isPending ? "Resuming…" : "Resume computer"}
      </Button>
    </div>
  );
}

/**
 * A computer that should be showing its screen and isn't: it can't be reached, or it has gone well
 * past what a start can take.
 *
 * Drawn as the app's empty state, as a computer refused a start is (`ComputerBlocked`): what is wrong
 * as a heading, the sentence that says why, and a way forward. Try again asks for the computer once
 * more, which starts one that is off. An admin also gets the way to Computers, where a computer can
 * be stopped or reset; anybody else is told to ask one.
 *
 * Sized by the frame it is in (a container query): in the small frame beside a conversation the
 * icon is left out, so the heading, the sentence and the buttons fit.
 *
 * A COMPUTER THAT CAN'T START, for a reason starting it again won't change (it can't write to its own disk, say), gets no Try
 * again: pressed, it would fail the same way. The way to Computers, or asking an admin, is the next step.
 */
export function ComputerTrouble({
  title,
  said,
  onRetry,
  retrying = false,
  recoverable = true,
  className,
}: {
  title: string;
  /** Why, in the person's terms. The next step is added here. */
  said: string;
  onRetry: () => void;
  /** A Try again is on its way: the button waits for it. */
  retrying?: boolean;
  /** Whether trying again may work. False draws no Try again. */
  recoverable?: boolean;
  className?: string;
}) {
  const role = useQuery(currentUserQueryOptions()).data?.role;
  const admin = isOrganizationAdmin(role);
  const next = recoverable
    ? admin
      ? "Try again, or check it in Computers."
      : "Try again, or ask an admin if it keeps happening."
    : admin
      ? "Check it in Computers."
      : "Ask an admin to check it.";
  return (
    <Empty
      className={cn("gap-2.5 p-3 @sm:gap-4 @sm:p-4", className)}
      data-slot="computer-unreachable"
      role="alert"
    >
      <EmptyHeader className="gap-1 @sm:gap-2">
        <EmptyMedia
          className="mb-1 border bg-background shadow-xs @sm:mb-2"
          variant="icon"
        >
          <IconDeviceDesktopExclamation />
        </EmptyMedia>
        <EmptyTitle>{title}</EmptyTitle>
        <EmptyDescription className="text-xs/relaxed @sm:text-sm/relaxed">
          <span>{said}</span> {next}
        </EmptyDescription>
      </EmptyHeader>
      {recoverable || admin ? (
        <EmptyContent className="flex-row justify-center gap-2">
          {recoverable ? (
            <Button
              disabled={retrying}
              onClick={onRetry}
              size="sm"
              type="button"
              variant="outline"
            >
              {retrying ? "Trying again…" : "Try again"}
            </Button>
          ) : null}
          {admin ? (
            // A link that looks like a button: it goes somewhere, so it is a link to assistive technology too.
            <Link
              className={cn(buttonVariants({ size: "sm", variant: "ghost" }))}
              to="/admin/computers"
            >
              Open Computers
            </Link>
          ) : null}
        </EmptyContent>
      ) : null}
    </Empty>
  );
}
