import {
  type Job,
  type Pull,
  type Run,
  prActivity,
  eventScope,
  SHA,
  stamp,
  successfulJob,
} from "./ci-evidence";

/** Checks required by each Desktop plan output, for reuse and for the PR gate. */
export const DESKTOP_CHECKS = {
  core: ["core"],
  app: [
    "app / app (macos)",
    "app / app (windows)",
    "app / app (linux)",
    "app / tests (windows, rust)",
    "app / tests (windows, window)",
    "live (images)",
    "live (engines)",
  ],
};

export function desktopProof(run: Run, jobs: Job[], pull: Pull) {
  const planner = successfulJob(jobs, "changes");
  const plan = stamp(planner, "Ready Desktop plan: ");
  const match = plan?.match(/^(true|false) (true|false) (.+)$/);
  const action = prActivity(match?.[3], pull);
  const event = eventScope(run, jobs, pull);
  const provenance = stamp(planner, "Desktop checkout: ")?.split(" ");
  const merge = provenance?.[0];
  if (
    run.status !== "completed" ||
    run.conclusion !== "success" ||
    !action ||
    !event ||
    event.kind !== "ready" ||
    event.action !== action ||
    !merge ||
    !SHA.test(merge) ||
    merge === run.head_sha ||
    provenance?.length !== 3 ||
    provenance[1] !== "head" ||
    provenance[2] !== run.head_sha ||
    !SHA.test(run.head_sha)
  )
    throw new Error(
      "Desktop attempt lacks a passing plan for this PR, target and checkout.",
    );
  const selected = [
    ...(match?.[1] === "true" ? DESKTOP_CHECKS.core : []),
    ...(match?.[2] === "true" ? DESKTOP_CHECKS.app : []),
  ];
  const missing = selected.filter((name) => !successfulJob(jobs, name));
  if (missing.length)
    throw new Error(
      `The Desktop plan requires successful jobs: ${missing.join(", ")}.`,
    );
  // Desktop's selected jobs explicitly check out the PR head. The merge proof is for the planner.
  return {
    action,
    selected,
    checkout: run.head_sha,
    updatedAt: event.updatedAt,
  };
}
