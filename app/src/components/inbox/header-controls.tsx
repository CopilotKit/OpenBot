import { QueryObserver, useMutation, useQuery } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import { useState } from "react";
import { clockTime } from "@/components/chief-of-staff/page-frame";
import {
  IconBell,
  IconDots,
  IconRefresh,
  IconRepeat,
} from "@/components/icons";
import {
  followLook,
  sayLookAnswer,
  sayLookFailed,
  useLookFollowed,
} from "@/components/proactivity/look-answer";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { lookNowMutationOptions } from "@/lib/chief-of-staff/mutations";
import {
  type ChiefOfStaffAnswer,
  chiefOfStaffQueryOptions,
} from "@/lib/chief-of-staff/queries";
import { stopIfNeedsCard } from "@/lib/plan/queries";
import { lookRunning } from "@/lib/tasks-list/paused-run";
import { queryClient } from "@/query-client";

/** Why a press of Check now ran nothing, said in a dialog with the way to change it. */
type Stopped = "off" | "admin" | "paused";

const STOPPED: Record<
  Stopped,
  {
    title: string;
    body: string;
    link: string;
    to: "/settings/notifications" | "/settings/notifications/checks";
  }
> = {
  off: {
    title: "Proactive checks",
    body: "Proactive checks are off for all Bots.",
    link: "Notification settings",
    to: "/settings/notifications",
  },
  admin: {
    title: "Proactive checks",
    body: "Your admin turned proactive checks off for all Bots.",
    link: "Notification settings",
    to: "/settings/notifications",
  },
  paused: {
    title: "Checks paused",
    body: "Your Bots can still check on their own schedules.",
    link: "Checks across Bots",
    to: "/settings/notifications/checks",
  },
};

/**
 * CHECK NOW, the Inbox's own press: one check across the person's Bots, at once, the same check
 * their schedule runs (runCheckIn on the check-in that reviews the Bots' checks together).
 *
 * Opening Inbox reads nothing for it: the checks' state is read only on the press (a read of it sets
 * the checks up where there are none, which is the person's choice, never the page's). Then:
 *
 * - proactivity off for the person: a dialog says so, with Notification settings;
 * - checks across Bots paused: a dialog says the Bots still check on their own, with the setting;
 * - otherwise the check starts, and what it found is said when it ends (`followLook`), with Open to
 *   Inbox. The button reads as working until then.
 *
 * Its title says when it last checked, in the person's business-day time zone (`zone`).
 */
export function CheckNow({ zone }: { zone: string | undefined }) {
  const navigate = useNavigate();
  // What is already known, never read for this: `enabled: false` only watches the cache.
  const known = useQuery({ ...chiefOfStaffQueryOptions(), enabled: false });
  const chief = known.data?.chiefOfStaff ?? null;
  const look = useMutation(lookNowMutationOptions(queryClient));
  const followed = useLookFollowed(chief?.checkInId);
  const [reading, setReading] = useState(false);
  const [stopped, setStopped] = useState<Stopped | null>(null);
  const running = lookRunning(chief?.lastRun) || followed;
  const busy = reading || look.isPending || running;
  const toInbox = () => void navigate({ to: "/inbox" });

  const press = async () => {
    if (busy || stopIfNeedsCard()) return;
    setReading(true);
    let state: ChiefOfStaffAnswer;
    try {
      state = await queryClient.fetchQuery({
        ...chiefOfStaffQueryOptions(),
        staleTime: 0,
      });
    } catch (error) {
      sayLookFailed(error instanceof Error ? error : new Error(String(error)));
      return;
    } finally {
      setReading(false);
    }
    if (state.off) {
      setStopped(state.off === "admin" ? "admin" : "off");
      return;
    }
    const ready = state.chiefOfStaff;
    if (!ready) {
      sayLookFailed(new Error("Checks across Bots aren't set up yet."));
      return;
    }
    if (ready.paused) {
      setStopped("paused");
      return;
    }
    const before = ready.lastRun?.startedAt ?? null;
    const pressedAt = Date.now();
    look.mutate(ready.checkInId, {
      onSuccess: (answer) =>
        sayLookAnswer(answer, toInbox, () =>
          followLook({
            checkInId: ready.checkInId,
            before,
            pressedAt,
            runs: new QueryObserver(queryClient, {
              ...chiefOfStaffQueryOptions(),
              select: (answered) => answered.chiefOfStaff?.lastRun ?? null,
            }),
            found: toInbox,
          }),
        ),
      onError: sayLookFailed,
    });
  };

  const last = chief?.lastRun?.startedAt;
  const said = stopped ? STOPPED[stopped] : null;
  return (
    <>
      <button
        aria-busy={busy}
        aria-label="Check now"
        className="inbox-glyph"
        data-check-now=""
        data-checking={running ? "" : undefined}
        onClick={() => void press()}
        title={
          last
            ? `Check now · Last checked ${clockTime(last, zone ? { zone } : {})}`
            : "Check now"
        }
        type="button"
      >
        <IconRefresh aria-hidden="true" />
      </button>
      <Dialog
        onOpenChange={(open) => !open && setStopped(null)}
        open={said !== null}
      >
        <DialogContent className="shadow-dialog" showCloseButton={false}>
          <DialogHeader>
            <DialogTitle>{said?.title}</DialogTitle>
            <DialogDescription>{said?.body}</DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <DialogClose render={<Button type="button" variant="ghost" />}>
              Close
            </DialogClose>
            {said ? (
              <Button
                onClick={() => setStopped(null)}
                render={<Link to={said.to} />}
              >
                {said.link}
              </Button>
            ) : null}
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}

/**
 * The Inbox's "···": where its rows come from that it doesn't list itself. All routines (a routine's
 * runs are on its page) and Notifications (how and when the Bots reach the person, and their checks).
 */
export function InboxOptions() {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        aria-label="Inbox options"
        className="inbox-glyph"
        data-inbox-options=""
        title="Inbox options"
      >
        <IconDots aria-hidden="true" />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-max min-w-44">
        <DropdownMenuItem render={<Link to="/routines" />}>
          <IconRepeat aria-hidden="true" />
          All routines
        </DropdownMenuItem>
        <DropdownMenuItem render={<Link to="/settings/notifications" />}>
          <IconBell aria-hidden="true" />
          Notifications
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
