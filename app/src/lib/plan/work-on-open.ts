import { useQuery } from "@tanstack/react-query";
import { useEffect } from "react";
import { useCurrentOrganizationId } from "@/lib/organizations/current";
import { planQueryOptions, stopIfNeedsCard } from "./queries";

/*
 * WORK THAT STARTS BECAUSE A SCREEN OPENED. Opening a page is a read: it never starts a run that
 * costs the person a run of their plan, as RFC 9110 holds a GET to no state change the client didn't
 * ask for, and as ChatGPT's scheduled tasks, Gemini's scheduled actions and Claude Code's routines
 * start paid work only on the schedule the person set or on their own Run now. So a list, a deep
 * link or a notification's link starts nothing. The few screens where opening is itself the person's
 * ask (the Chief of Staff's own page, whose first look runs as it opens, decided 9 Dec) start it only
 * through here, with the same check as a press of Look now: `stopIfNeedsCard`, read once the plan is
 * known, so a plan not read yet never lets it through. Stopped, the dialog that says why opens, as it
 * does for a press, and the work is not sent; the server's own refusal stays behind it.
 */

/** The work each page load has already started or stopped, by key: once per page load. */
const asked = new Set<string>();

/**
 * Start `start` once per page load for `key`, as the screen opens, after the same no-card check as
 * Look now. `key` null: nothing is due. Waits for the organization's plan to be read (or to fail to
 * be), so the check never runs on a plan not known yet.
 */
export function useWorkOnOpen(key: string | null, start: () => void): void {
  const known = useCurrentOrganizationId() !== undefined;
  const plan = useQuery({ ...planQueryOptions(), enabled: known });
  const settled = plan.status !== "pending";
  useEffect(() => {
    if (key === null || !settled || asked.has(key)) return;
    asked.add(key);
    if (stopIfNeedsCard()) return;
    start();
  }, [key, settled, start]);
}

/** Forget which work was started, for a test that opens the page afresh. */
export function forgetWorkOnOpen(): void {
  asked.clear();
}
