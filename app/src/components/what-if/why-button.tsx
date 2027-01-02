import { whatIfExplainable } from "@openbot/shared/what-if";
import { Link } from "@tanstack/react-router";
import { useState } from "react";
import type { AuditEvent } from "@/components/audit/audit-cells";
import { IconHelpCircle } from "@/components/icons";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { type Failure, failureOf, failureSaid } from "@/lib/load-failure";
import { cn } from "@/lib/utils";
import { explainAuditEvent, type WhatIfExplained } from "@/lib/what-if/check";
import { handOver } from "@/lib/what-if/handover";
import { OUTCOMES, WhatIfResultView } from "./what-if-result";

/** Whether "Why did this happen?" can answer for a row: one OpenBot's controls decided. */
export function explainable(event: AuditEvent): boolean {
  return whatIfExplainable(event);
}

const RECORDED_WORDS = {
  allowed: "Allowed",
  refused: "Refused",
  asks: "Asked first",
  hands_off: "Handed to the person",
  failed: "Allowed, then didn't finish",
} as const;

/**
 * "Why?" on an Audit row: the same check "What would happen" runs, asked about the row's own recorded
 * facts, with no model. The dialog says what the row recorded, then what every control says about it
 * today, and where the two differ because a setting has changed since.
 */
export function WhyButton({ event }: { event: AuditEvent }) {
  const [open, setOpen] = useState(false);
  const [answer, setAnswer] = useState<WhatIfExplained | null>(null);
  const [problem, setProblem] = useState<Failure | null>(null);
  const [loading, setLoading] = useState(false);
  const [tryChange, setTryChange] = useState<ReturnType<
    typeof handOver
  > | null>(null);

  const show = async () => {
    setOpen(true);
    if (answer) {
      // Handed over again as it opens: its link then names an action the tab has, however many
      // other rows' Why? were opened since.
      setTryChange(handOver(answer.action, answer.labels));
      return;
    }
    if (loading) return;
    setProblem(null);
    setLoading(true);
    try {
      const explained = await explainAuditEvent(event.id);
      setAnswer(explained);
      // Kept for "Try a change" now, so the link carries a handle rather than the action itself.
      // With the names it gave the Bot and the person, which the page can't look up in a list of all.
      setTryChange(handOver(explained.action, explained.labels));
    } catch (thrown) {
      setProblem(failureOf(thrown, "Couldn't explain why. Try again."));
    } finally {
      setLoading(false);
    }
  };

  const differs =
    answer &&
    answer.recorded.outcome !== "failed" &&
    (answer.recorded.outcome !== answer.result.outcome ||
      (answer.recorded.layer !== null &&
        answer.recorded.layer !== answer.result.decidedBy));

  return (
    <>
      <Button
        className="-ms-2 mt-1 text-muted-foreground"
        data-why={event.id}
        onClick={() => void show()}
        size="xs"
        variant="ghost"
      >
        <IconHelpCircle />
        Why?
      </Button>
      <Dialog onOpenChange={setOpen} open={open}>
        <DialogContent className="sm:max-w-xl">
          <DialogHeader>
            <DialogTitle>Why did this happen?</DialogTitle>
            <DialogDescription>
              Each of OpenBot's controls, asked about this event's own facts
              with today's settings.
            </DialogDescription>
          </DialogHeader>
          <DialogBody className="mt-4 overflow-y-auto">
            {loading ? null : problem ? (
              <p className="text-destructive text-sm" role="alert">
                {failureSaid(problem)}
              </p>
            ) : answer ? (
              <div className="flex flex-col gap-4">
                <div
                  className="flex items-start gap-2 text-sm"
                  data-why-recorded={answer.recorded.outcome}
                >
                  <span
                    className={cn(
                      "mt-px whitespace-nowrap rounded-full px-2 py-0.5 font-medium text-xs",
                      answer.recorded.outcome === "failed"
                        ? "bg-muted text-muted-foreground"
                        : OUTCOMES[answer.recorded.outcome].tone,
                    )}
                  >
                    {RECORDED_WORDS[answer.recorded.outcome]}
                  </span>
                  <span>
                    <span className="font-medium">Then: </span>
                    <span className="text-muted-foreground">
                      {answer.recorded.summary}
                    </span>
                  </span>
                </div>
                {differs ? (
                  <p className="text-warning text-sm">
                    Today's settings decide this differently. Something has
                    changed since it happened.
                  </p>
                ) : null}
                <WhatIfResultView inDialog result={answer.result} />
              </div>
            ) : null}
          </DialogBody>
          <DialogFooter className="mt-4">
            {answer && tryChange ? (
              <Button
                render={(props) => (
                  <Link {...props} search={tryChange} to="/admin/what-if" />
                )}
                size="sm"
                variant="outline"
              >
                Try a change
              </Button>
            ) : null}
            <Button onClick={() => setOpen(false)} size="sm">
              Done
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
