import type { RoutineRunRecord } from "./queries";

/**
 * What started a routine's run, as its row says it. A run a person started reads "Manual", not
 * "Run now": those are the words on the button that starts one, and a record of what happened
 * should not read as a button.
 */
const RUN_SOURCE: Record<RoutineRunRecord["source"], string> = {
  run_now: "Manual",
  trigger: "Triggered",
  schedule: "Scheduled",
};

/** How a run's source reads; a source a newer server sends that this app doesn't know reads Scheduled. */
export function runSourceLabel(source: string): string {
  const known: Partial<Record<string, string>> = RUN_SOURCE;
  return known[source] ?? "Scheduled";
}
