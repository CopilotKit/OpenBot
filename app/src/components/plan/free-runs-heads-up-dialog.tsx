import { useQuery } from "@tanstack/react-query";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { IconExternalLink } from "@/components/icons";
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
import {
  Progress,
  ProgressLabel,
  ProgressValue,
} from "@/components/ui/progress";
import { currentUserQueryOptions } from "@/lib/auth/queries";
import { isOrganizationAdmin } from "@/lib/auth/roles";
import { useCurrentOrganizationId } from "@/lib/organizations/current";
import { cardNeededShown, subscribeCardNeeded } from "@/lib/plan/card-needed";
import {
  dueHeadsUp,
  freeRunsCount,
  HEADS_UP_READ_EVERY_MS,
  type HeadsUp,
  headsUpSeen,
  markHeadsUpSeen,
} from "@/lib/plan/heads-up";
import { planQueryOptions } from "@/lib/plan/queries";
import {
  headsUpWords,
  PRICING_URL,
  runsUsed,
  SEE_PRICING,
} from "@/lib/plan/words";
import { cn } from "@/lib/utils";

/**
 * A friendly heads-up before a person's free Bot runs are used up on OpenBot Cloud: once at 100 runs
 * to go, once at 50 (lib/plan/heads-up.ts says where and for whom). It says how many are used, that
 * nothing stops now, and that at the limit they'll be asked to set up billing, or an admin will. No
 * price, and a link to the pricing page in a new tab. Got it, the close button, Escape or a click
 * outside close it, and this browser remembers it was closed, so it never opens again for that mark.
 *
 * It only tells. Nothing here stops, pauses or holds back a Bot, a run or a routine; the server
 * decides that, only at the limit, and the dialog for that is `CardNeededDialog`, which this never
 * opens over.
 *
 * One for the whole app, mounted once in the signed-in layout beside `CardNeededDialog`, so every
 * skin and OpenBot Desktop's window have it. While one could still be due it reads the plan again
 * every minute, so it opens while the person works, their routines' runs included. Nowhere else
 * does it ask anything.
 */
export function FreeRunsHeadsUpDialog() {
  const organizationId = useCurrentOrganizationId();
  const known = organizationId !== undefined;
  const plan = useQuery({
    ...planQueryOptions(),
    enabled: known,
    refetchInterval: (query) =>
      freeRunsCount(query.state.data) ? HEADS_UP_READ_EVERY_MS : false,
  }).data;
  const person = useQuery({
    ...currentUserQueryOptions(),
    enabled: known,
  }).data;
  const cardNeeded = useSyncExternalStore(
    subscribeCardNeeded,
    cardNeededShown,
    cardNeededShown,
  );
  // The heads-up showing: kept as it opened, so a read while it is open doesn't change it, and kept
  // drawn once closed, so the dialog's closing animation still has its words.
  const [shown, setShown] = useState<HeadsUp | null>(null);
  const [closed, setClosed] = useState(false);
  const personId = person?.id;
  const open = shown !== null && !closed;
  // Focus starts on Got it, the dialog's main button, as the app's other dialogs start on theirs.
  const gotIt = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (open || cardNeeded || !personId) return;
    const due = dueHeadsUp(plan, (mark) => headsUpSeen(personId, mark));
    if (!due) return;
    setShown(due);
    setClosed(false);
  }, [plan, personId, open, cardNeeded]);

  const close = () => {
    if (shown && personId) markHeadsUpSeen(personId, shown.mark, shown.limit);
    setClosed(true);
  };

  const words = shown
    ? headsUpWords(
        shown,
        isOrganizationAdmin(person?.role),
        plan?.cardOnFile === true,
      )
    : null;
  return (
    <Dialog
      onOpenChange={(next) => {
        if (!next) close();
      }}
      open={open && !cardNeeded}
    >
      {shown && words ? (
        <DialogContent data-slot="free-runs-heads-up" initialFocus={gotIt}>
          <DialogHeader>
            <DialogTitle>{words.title}</DialogTitle>
            <DialogDescription>{words.said}</DialogDescription>
          </DialogHeader>
          <DialogBody>
            {/* The same bar as the Plan row in Settings, at the person's own count. */}
            <Progress
              className="gap-2"
              value={Math.floor((shown.used * 100) / shown.limit)}
            >
              <ProgressLabel>Free trial</ProgressLabel>
              <ProgressValue>
                {() => runsUsed(shown.used, shown.limit)}
              </ProgressValue>
            </Progress>
          </DialogBody>
          <DialogFooter>
            <a
              className={cn(buttonVariants({ size: "sm", variant: "outline" }))}
              href={PRICING_URL}
              rel="noopener noreferrer"
              target="_blank"
            >
              {SEE_PRICING}
              <IconExternalLink aria-hidden="true" />
            </a>
            <Button onClick={close} ref={gotIt} size="sm">
              Got it
            </Button>
          </DialogFooter>
        </DialogContent>
      ) : null}
    </Dialog>
  );
}
