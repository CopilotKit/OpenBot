import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { type Job, releaseNote, rerunsOnEdit } from "./release-note-edited";

// Editing a pull request's description re-runs CI's failed jobs when its release note check did not
// pass (.github/workflows/release-note-edited.yml). A failing check stops its own run
// (.github/actions/stop-on-failure), and the stop cancels the check's job too, so the check most
// often ends "cancelled", not "failure". Re-running only on "failure" left #2787 red after its
// description was fixed, until someone re-ran the run by hand.

// CI's run 46889202538 on #2787, its first attempt: the jobs as the API reported them, less two
// skipped matrix jobs.
const RUN_46889202538: Job[] = [
  { name: "changes", conclusion: "success" },
  { name: "app (real browser, WebKit) (shard 3 of 3)", conclusion: "success" },
  { name: "app (real browser, WebKit) (shard 1 of 3)", conclusion: "success" },
  { name: "format, lint, types", conclusion: "success" },
  { name: "build", conclusion: "success" },
  { name: "API spec", conclusion: "success" },
  { name: "app (real browser)", conclusion: "success" },
  {
    name: "app (real browser, desktop setup window)",
    conclusion: "success",
  },
  { name: "startup (macos-latest)", conclusion: "success" },
  { name: "startup (windows-latest)", conclusion: "success" },
  { name: "app (real browser, WebKit) (shard 2 of 3)", conclusion: "success" },
  { name: "tests (shard 5 of 5)", conclusion: "success" },
  { name: "tests (shard 4 of 5)", conclusion: "success" },
  { name: "tests (shard 1 of 5)", conclusion: "success" },
  { name: "tests (shard 3 of 5)", conclusion: "success" },
  { name: "tests (shard 2 of 5)", conclusion: "success" },
  { name: "tests (changed files)", conclusion: "skipped" },
  { name: "native types", conclusion: "skipped" },
  { name: "compose config", conclusion: "skipped" },
  { name: "typescript langgraph engine", conclusion: "skipped" },
  { name: "component list", conclusion: "skipped" },
  { name: "tests", conclusion: "success" },
  { name: "release note", conclusion: "cancelled" },
  { name: "verify", conclusion: "failure" },
];

const ROOT = join(import.meta.dir, "..");
const WORKFLOW = ".github/workflows/release-note-edited.yml";

describe("editing the description re-runs a release note check that did not pass", () => {
  test("a check its own stop cancelled is re-run: CI's run on #2787", () => {
    expect(releaseNote(RUN_46889202538)).toBe("cancelled");
    expect(rerunsOnEdit(releaseNote(RUN_46889202538))).toBe(true);
  });

  test("a failed or cancelled check is re-run; one that passed, was skipped or did not run is not", () => {
    expect(rerunsOnEdit("failure")).toBe(true);
    expect(rerunsOnEdit("cancelled")).toBe(true);
    for (const conclusion of ["success", "skipped", ""])
      expect(rerunsOnEdit(conclusion)).toBe(false);
    // Not in the run at all, or not finished: the API's conclusion is null.
    expect(releaseNote([])).toBe("");
    expect(releaseNote([{ name: "release note", conclusion: null }])).toBe("");
  });

  test("the workflow decides with this script", () => {
    const workflow = Bun.YAML.parse(
      readFileSync(join(ROOT, WORKFLOW), "utf8"),
    ) as {
      jobs: Record<string, { steps: { run?: string; with?: object }[] }>;
    };
    const steps = Object.values(workflow.jobs).flatMap((job) => job.steps);
    expect(steps.some((step) => step.run?.includes("gh run rerun"))).toBe(
      false,
    );
    expect(
      steps.some((step) =>
        step.run?.includes("bun scripts/release-note-edited.ts"),
      ),
    ).toBe(true);
    expect(
      steps.some(
        (step) =>
          (step.with as { "sparse-checkout"?: string } | undefined)?.[
            "sparse-checkout"
          ] === "scripts/release-note-edited.ts",
      ),
    ).toBe(true);
  });
});
