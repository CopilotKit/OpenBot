import { describe, expect, setDefaultTimeout, test } from "bun:test";
import {
  type CanaryRun,
  QUIET_POLLS,
  SETTLE_FLOOR_MS,
  settled,
  stillGoing,
} from "./bot-pr-canary";

// The script it imports starts processes (gh): bun's default of 5 seconds is too tight on a loaded runner.
setDefaultTimeout(15_000);

// The canary's pull request starts every workflow a pull request starts. It cancelled what one
// sweep saw and closed; a run that queued after that sweep went on running (11 Dec 2026). Now it
// polls until the runs it sees stop changing and have all ended, cancelling each one still going.

const run = (id: number, status = "completed"): CanaryRun => ({ id, status });
// The runs that pull request's head had at its first sweep: all cancelled at once.
const first = [1, 2, 3, 4, 5, 6].map((id) => run(id, "in_progress"));
const cancelled = [1, 2, 3, 4, 5, 6].map((id) => run(id));

describe("the canary ends only once every run its pull request started has ended", () => {
  test("a run that queues after the first sweep keeps it polling, and is cancelled", () => {
    const polls: CanaryRun[][] = [first];
    expect(stillGoing(first)).toEqual([1, 2, 3, 4, 5, 6]);
    expect(settled(polls, 20_000)).toBe(false);
    // The late run: the guards, queued after the sweep.
    const late = [...cancelled, run(7, "queued")];
    polls.push(late);
    expect(stillGoing(late)).toEqual([7]);
    expect(settled(polls, 30_000)).toBe(false);
    const all = [...cancelled, run(7)];
    for (let i = 0; i < QUIET_POLLS; i++) polls.push(all);
    expect(settled(polls, SETTLE_FLOOR_MS + 30_000)).toBe(true);
  });

  test("it never ends before the floor, on a run still going, or on no runs at all", () => {
    const quiet = Array.from({ length: QUIET_POLLS }, () => cancelled);
    expect(settled(quiet, SETTLE_FLOOR_MS - 1)).toBe(false);
    expect(settled(quiet, SETTLE_FLOOR_MS)).toBe(true);
    const going = [
      ...quiet.slice(1),
      [...cancelled.slice(1), run(1, "in_progress")],
    ];
    expect(settled(going, SETTLE_FLOOR_MS)).toBe(false);
    expect(
      settled(
        Array.from({ length: QUIET_POLLS }, () => []),
        SETTLE_FLOOR_MS,
      ),
    ).toBe(false);
  });
});
