import { describe, expect, test } from "bun:test";
import { LIVE_RUN_STATUS } from "../model-overload";
import {
  CALL_TURNED_DOWN,
  mayHaveStarted,
  NO_WORK,
  OPENBOT_RUN_NOTICES,
  workAfter,
} from "../run-work";
import { RUN_WORK_CASES } from "./run-work-cases";

/**
 * Whether a failed run may have started on the work, on real runs' events. Wrong one way, a task that
 * ran is offered to run again; wrong the other, a refused message says it may have started.
 */
describe("whether a failed run may have started", () => {
  for (const { name, events, metadata, mayHaveStarted: may } of RUN_WORK_CASES)
    test(name, () => {
      const run = [
        { type: "RUN_STARTED" },
        ...events,
        { type: "RUN_ERROR", message: "Failed.", metadata },
      ];
      expect(
        mayHaveStarted(run.reduce(workAfter, NO_WORK), {
          kind: metadata.refusalKind,
          reason: metadata.failureReason,
        }),
      ).toBe(may);
    });
});

test("every kind of refusal the rule decides has its example", () => {
  const shown = new Set(
    RUN_WORK_CASES.map(({ metadata }) => metadata.refusalKind),
  );
  expect(
    Object.keys(CALL_TURNED_DOWN).filter((kind) => !shown.has(kind)),
  ).toEqual([]);
});

test("OpenBot's notices are the ones it sends about the way to the model", () => {
  expect([...OPENBOT_RUN_NOTICES].sort()).toEqual([...LIVE_RUN_STATUS].sort());
});
