import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { type ReactNode, useReducer, useState } from "react";
import { IconLock } from "@/components/icons";
import { Button, buttonVariants } from "@/components/ui/button";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { currentUserQueryOptions } from "@/lib/auth/queries";
import { deploymentCapabilitiesQueryOptions } from "@/lib/deployment/queries";
import { lockReason } from "@/lib/licence/billing";
import {
  CONNECT,
  lockedAction,
  lockedWords,
  MANAGEMENT_PATH,
} from "@/lib/licence/billing-words";
import { asksForLicence, licenceQueryOptions } from "@/lib/licence/queries";
import { useReadOnly } from "@/lib/licence/read-only";
import { didToday, markToday } from "@/lib/licence/today";
import { KEY_GUIDE_URL, KEY_PAGE_URL } from "@/lib/licence/words";
import { hideCardNeeded } from "@/lib/plan/card-needed";
import { cn } from "@/lib/utils";
import { AskForMoreTimeDialog } from "./ask-for-more-time";
import { BillingCheckLine, PayAction } from "./billing-check";
import { type HeldBilling, useHeldBilling } from "./billing-context";

/** The way to pay, for somebody who can, and nothing for anybody else. */
export function LockedPay({
  held,
  size = "sm",
  variant = "default",
}: {
  held: HeldBilling;
  size?: "sm" | "default";
  variant?: "default" | "outline";
}) {
  if (!held.billing.canPay) return null;
  return (
    <PayAction
      billing={held.billing}
      check={held.check}
      className={buttonVariants({ size, variant })}
    >
      {lockedAction(lockReason(held.billing))}
    </PayAction>
  );
}

/**
 * In place of something that starts a Bot, such as the message box or a form that makes one: why it is
 * off, and the one thing to do. Drawn from the billing state the app holds, and nothing without one.
 */
export function ReadOnlyNotice({
  what,
  className,
  children,
}: {
  /** What is off here: "You can't send messages now." */
  what: string;
  className?: string | undefined;
  /** What can still be done here, before the way to pay. */
  children?: ReactNode;
}) {
  const held = useHeldBilling();
  if (held?.status !== "locked") return null;
  const words = lockedWords(held.billing);
  return (
    <div
      className={cn(
        "flex flex-wrap items-center gap-x-4 gap-y-3 rounded-xl border border-border bg-muted/60 p-4 text-sm",
        className,
      )}
      data-slot="read-only-notice"
      role="note"
    >
      <IconLock
        aria-hidden
        className="size-4 shrink-0 self-start text-muted-foreground"
      />
      <div className="min-w-0 flex-1 basis-56">
        <p className="font-medium text-foreground">{what}</p>
        <p className="text-pretty text-muted-foreground">
          {words.why} {words.todo}
        </p>
      </div>
      {children}
      {/* Outlined: the bar over every page has the filled one. */}
      <LockedPay held={held} variant="outline" />
    </div>
  );
}

/** `children`, or while OpenBot is read-only the notice in its place. */
export function UnlessReadOnly({
  what,
  className,
  children,
}: {
  what: string;
  className?: string | undefined;
  children: ReactNode;
}) {
  return useReadOnly() ? (
    <ReadOnlyNotice className={className} what={what} />
  ) : (
    children
  );
}

/** Pressed something that is off: why, what still works, and what turns it on again. */
export function ReadOnlyDialog({
  held,
  open,
}: {
  held: HeldBilling;
  open: boolean;
}) {
  const { billing, check, organization } = held;
  const words = lockedWords(billing, organization);
  return (
    <Dialog onOpenChange={(next) => !next && hideCardNeeded()} open={open}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle className="[overflow-wrap:anywhere]">
            {words.title}
          </DialogTitle>
          <DialogDescription>
            {words.why} {words.todo} {words.kept}
          </DialogDescription>
        </DialogHeader>
        {billing.canPay ? (
          <DialogBody>
            <BillingCheckLine check={check} offered />
            {billing.connected ? null : <ConnectAfter />}
          </DialogBody>
        ) : null}
        <DialogFooter>
          <Button onClick={hideCardNeeded} size="sm" variant="outline">
            {billing.canPay ? "Not now" : "Got it"}
          </Button>
          <LockedPay held={held} />
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

const STEP_LINK = "text-foreground underline underline-offset-2";

/**
 * What follows paying where this OpenBot isn't connected, in the billing page's own order: connecting it
 * under Managed updates brings the new license. A key put in by hand is the second way, for an OpenBot
 * that can't connect.
 */
function ConnectAfter() {
  return (
    <section
      aria-labelledby="connect-after"
      className="text-muted-foreground text-sm"
    >
      <h3 className="font-medium text-foreground" id="connect-after">
        After you pay, connect OpenBot
      </h3>
      <ol className="mt-2 flex list-decimal flex-col gap-1.5 pl-5">
        <li>
          Go to Admin, then{" "}
          <Link
            className={STEP_LINK}
            onClick={hideCardNeeded}
            to={MANAGEMENT_PATH}
          >
            Managed updates
          </Link>
          .
        </li>
        <li>Press {CONNECT}, then approve the code.</li>
      </ol>
      <p className="mt-3">
        If you can't connect that way,{" "}
        <a
          className={STEP_LINK}
          href={KEY_PAGE_URL}
          rel="noreferrer"
          target="_blank"
        >
          create a new key
        </a>
        , then{" "}
        <a
          className={STEP_LINK}
          href={KEY_GUIDE_URL}
          rel="noreferrer"
          target="_blank"
        >
          put it in OpenBot
        </a>{" "}
        and restart it.
      </p>
    </section>
  );
}

/** Ask for more time, once a trial has ended with no card: where the server takes the request. */
export function MoreTime() {
  const user = useQuery(currentUserQueryOptions()).data;
  const capabilities = useQuery(deploymentCapabilitiesQueryOptions()).data;
  const licence = useQuery({
    ...licenceQueryOptions(),
    enabled: asksForLicence(capabilities, user?.role),
  }).data;
  const [asking, setAsking] = useState(false);
  const [, drawAgain] = useReducer((sent: number) => sent + 1, 0);
  if (!user || !licence?.canRequestMoreTime) return null;
  const asked = didToday("asked", user.id, Date.now());
  return (
    <>
      <Button
        disabled={asked}
        onClick={() => setAsking(true)}
        variant="outline"
      >
        {asked ? "Request sent" : "Ask for more time"}
      </Button>
      <AskForMoreTimeDialog
        onOpenChange={setAsking}
        onSent={() => {
          markToday("asked", user.id, Date.now());
          drawAgain();
        }}
        open={asking}
      />
    </>
  );
}
