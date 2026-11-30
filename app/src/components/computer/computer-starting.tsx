import {
  IconDeviceDesktop,
  IconDeviceDesktopExclamation,
} from "@tabler/icons-react";
import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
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
}: {
  /** Whose computer, possessive and lower case: "Sales's", or "the Bot's" without a name. */
  owner: string;
  className?: string;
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
        <span className="tool-line-running font-heading font-medium text-foreground text-sm tracking-tighter">
          {title}
        </span>
        <span className="text-muted-foreground text-xs @sm:text-sm">
          The first start takes about a minute.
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
 */
export function ComputerTrouble({
  title,
  said,
  onRetry,
  retrying = false,
  className,
}: {
  title: string;
  /** Why, in the person's terms. The next step is added here. */
  said: string;
  onRetry: () => void;
  /** A Try again is on its way: the button waits for it. */
  retrying?: boolean;
  className?: string;
}) {
  const role = useQuery(currentUserQueryOptions()).data?.role;
  const admin = isOrganizationAdmin(role);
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
          <span>{said}</span>{" "}
          {admin
            ? "Try again, or check it in Computers."
            : "Try again, or ask an admin if it keeps happening."}
        </EmptyDescription>
      </EmptyHeader>
      <EmptyContent className="flex-row justify-center gap-2">
        <Button
          disabled={retrying}
          onClick={onRetry}
          size="sm"
          type="button"
          variant="outline"
        >
          {retrying ? "Trying again…" : "Try again"}
        </Button>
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
    </Empty>
  );
}
