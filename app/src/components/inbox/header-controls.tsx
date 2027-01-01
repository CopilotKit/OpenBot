import { checkFound } from "@openbot/shared/inbox-words";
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
  sayLookEnded,
  sayLookFailed,
  useLookFollowed,
} from "@/components/proactivity/look-answer";
import { Button } from "@/components/ui/button";
import { toast } from "@/components/ui/toast";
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
import type { LastCheckIn } from "@/lib/api/generated/model";
import { rowBot } from "@/lib/inbox/model";
import { stopIfNeedsCard } from "@/lib/plan/queries";
import { lookRunning, lookWaitsOnYou } from "@/lib/tasks-list/paused-run";
import { tasksListQueryOptions } from "@/lib/tasks-list/queries";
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
export function CheckNow({
  zone,
  inWords = false,
}: {
  zone: string | undefined;
  /** Said in words, as a button of its own: For review's empty state, as the old list's Look now was. */
  inWords?: boolean;
}) {
  const navigate = useNavigate();
  // What is already known, never read for this: `enabled: false` only watches the cache.
  const known = useQuery({ ...chiefOfStaffQueryOptions(), enabled: false });
  const chief = known.data?.chiefOfStaff ?? null;
  const look = useMutation(lookNowMutationOptions(queryClient));
  const followed = useLookFollowed(chief?.checkInId);
  const [reading, setReading] = useState(false);
  const [stopped, setStopped] = useState<Stopped | null>(null);
  /** What the last check pressed for here found, in the design's words, kept on the title. */
  const [found, setFound] = useState<string | null>(null);
  const running = lookRunning(chief?.lastRun) || followed;
  const busy = reading || look.isPending || running;
  // What it raised is For review: the first tab, where the design opens once a check finds something.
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
            ended: (run, found) => sayCheckEnded(run, found, setFound),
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
        className={inWords ? "inbox-act" : "inbox-glyph"}
        {...(inWords ? { "data-empty-check": "" } : { "data-check-now": "" })}
        data-checking={running ? "" : undefined}
        onClick={() => void press()}
        title={
          found
            ? `Check now · ${found}`
            : last
              ? `Check now · Last checked ${clockTime(last, zone ? { zone } : {})}`
              : "Check now"
        }
        type="button"
      >
        <IconRefresh aria-hidden="true" />
        {inWords ? <span>Check now</span> : null}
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
 * What a check pressed for on Inbox found, once it ends, in the design's words: "One new finding from
 * {Bot}" (the Bot whose finding it raised, read from the list as it now stands), or "No new findings".
 * Said in a toast, with Open to For review when it found something, and kept on Check now's title. A
 * check that waits on the person, couldn't look or was skipped says so as every look does.
 */
export function sayCheckEnded(
  run: LastCheckIn,
  found: () => void,
  keep: (words: string) => void,
): void {
  if (
    lookWaitsOnYou(run) ||
    (run.outcome !== "raised" && run.outcome !== "quiet")
  ) {
    sayLookEnded(run, found);
    return;
  }
  const tell = (words: string) => {
    keep(words);
    toast.add({
      title: words,
      type: "info",
      ...(run.outcome === "raised"
        ? { actionProps: { children: "Open", onClick: found } }
        : {}),
    });
  };
  if (run.outcome === "quiet") {
    tell(checkFound(0));
    return;
  }
  void newFindingsSince(run.startedAt).then(
    (fresh) =>
      tell(
        checkFound(
          Math.max(run.itemsRaised, fresh.count),
          fresh.bots.length === 1 ? fresh.bots[0] : null,
        ),
      ),
    () => tell(checkFound(Math.max(run.itemsRaised, 1))),
  );
}

/** The findings raised since a check started, read from the list again, and the Bots they came from. */
async function newFindingsSince(
  startedAt: string,
): Promise<{ count: number; bots: string[] }> {
  const list = await queryClient.fetchQuery({
    ...tasksListQueryOptions(),
    staleTime: 0,
  });
  const since = Date.parse(startedAt);
  const fresh = list.entries.filter(
    (entry) =>
      entry.kind === "item" &&
      entry.state === "needs_you" &&
      Date.parse(entry.raisedAt) >= since,
  );
  // Who found it: the Bot it came from, where another raised it (the checks across Bots), else its holder.
  const bots = new Set(
    fresh
      .map(
        (entry) =>
          (entry.bots.find((bot) => bot.role === "origin") ?? rowBot(entry))
            ?.name,
      )
      .filter((name): name is string => Boolean(name)),
  );
  return { count: fresh.length, bots: [...bots] };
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
