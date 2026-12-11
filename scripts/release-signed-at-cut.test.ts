/**
 * Which signing run's installers a release attaches: only a run that signed the release commit's
 * very tree, and only one that did not fail. Runs and artifacts in the REST API's shape, named as
 * the signing workflows name them (1.2.18's own Windows signing run is 48823097829).
 */
import { expect, setDefaultTimeout, test } from "bun:test";
import {
  type Artifact,
  pickInstallers,
  pickRun,
  type Run,
  WORKFLOW,
} from "./release-signed-at-cut";

setDefaultTimeout(15_000);

const RELEASE_TREE = "4b825dc642cb6eb9a060e54bf8d69288fbee4904";
const OTHER_TREE = "9d1b3c2a7e5f4d6c8b0a1e2f3d4c5b6a7e8f9d0c";
const run = (overrides: Partial<Run>): Run => ({
  id: 48900000001,
  head_branch: "release/publish/v1.2.19",
  head_sha: "a1b2c3d4e5f60718293a4b5c6d7e8f9012345678",
  path: WORKFLOW,
  event: "workflow_dispatch",
  status: "completed",
  conclusion: "success",
  run_attempt: 1,
  created_at: "2026-12-12T10:01:00Z",
  ...overrides,
});
const trees: Record<string, string> = {
  a1b2c3d4e5f60718293a4b5c6d7e8f9012345678: RELEASE_TREE,
  b2c3d4e5f60718293a4b5c6d7e8f901234567890: OTHER_TREE,
};
const treeOf = (sha: string) => trees[sha] ?? null;

test("the run that signed the release's own tree is taken", () => {
  const signed = run({});
  expect(pickRun([signed], "v1.2.19", RELEASE_TREE, treeOf).run).toBe(signed);
});

test("a run still waiting for its approval or signing is taken, to be waited for", () => {
  for (const status of ["waiting", "queued", "in_progress"]) {
    const signing = run({ status, conclusion: null });
    expect(pickRun([signing], "v1.2.19", RELEASE_TREE, treeOf).run).toBe(
      signing,
    );
  }
});

test("a release PR changed after the cut is signed again from its tag", () => {
  const stale = run({ head_sha: "b2c3d4e5f60718293a4b5c6d7e8f901234567890" });
  const choice = pickRun([stale], "v1.2.19", RELEASE_TREE, treeOf);
  expect(choice.run).toBeNull();
  expect(choice.reason).toContain(OTHER_TREE);
});

test("the newest run of the release's tree that did not fail wins", () => {
  const failed = run({
    id: 3,
    conclusion: "failure",
    created_at: "2026-12-12T10:30:00Z",
  });
  const cancelled = run({
    id: 2,
    conclusion: "cancelled",
    created_at: "2026-12-12T10:20:00Z",
  });
  const passed = run({ id: 1, created_at: "2026-12-12T10:01:00Z" });
  expect(
    pickRun([passed, failed, cancelled], "v1.2.19", RELEASE_TREE, treeOf).run
      ?.id,
  ).toBe(1);
  expect(
    pickRun([failed, cancelled], "v1.2.19", RELEASE_TREE, treeOf).run,
  ).toBeNull();
});

test("only Release signing's own dispatched runs of this release's branch count", () => {
  for (const other of [
    run({ path: ".github/workflows/desktop-macos-signing.yml" }),
    run({ head_branch: "release/publish/v1.2.18" }),
    run({ head_branch: "main" }),
    run({ event: "push" }),
  ]) {
    expect(pickRun([other], "v1.2.19", RELEASE_TREE, treeOf).run).toBeNull();
  }
});

test("a candidate or beta, and a tree that cannot be read, are signed from the tag", () => {
  expect(
    pickRun(
      [run({ head_branch: "release/publish/v1.3.0-rc.1" })],
      "v1.3.0-rc.1",
      RELEASE_TREE,
      treeOf,
    ).run,
  ).toBeNull();
  expect(
    pickRun(
      [run({ head_sha: "0000000000000000000000000000000000000000" })],
      "v1.2.19",
      RELEASE_TREE,
      treeOf,
    ).run,
  ).toBeNull();
});

test("the installers are the run's own artifacts, the latest attempt of each", () => {
  const id = 48823097829;
  const artifacts: Artifact[] = [
    { name: `openbot-macos-signed-darwin-aarch64-${id}-1`, expired: false },
    { name: `openbot-macos-signed-darwin-x86_64-${id}-1`, expired: false },
    // Windows failed on attempt 1 and passed when its failed jobs ran again.
    { name: `openbot-windows-signed-${id}-1`, expired: false },
    { name: `openbot-windows-signed-${id}-2`, expired: false },
    { name: `openbot-windows-updater-signature-${id}-2`, expired: false },
    { name: `openbot-windows-signatures-${id}-2`, expired: false },
    // Another run's, by a name that only looks alike.
    { name: `openbot-macos-signed-darwin-aarch64-${id}0-3`, expired: false },
  ];
  expect(pickInstallers(artifacts, id)).toEqual({
    mac_arm64: `openbot-macos-signed-darwin-aarch64-${id}-1`,
    mac_x64: `openbot-macos-signed-darwin-x86_64-${id}-1`,
    windows: `openbot-windows-signed-${id}-2`,
    updater: `openbot-windows-updater-signature-${id}-2`,
  });
});

test("a run missing an installer, or whose artifacts expired, is not attached", () => {
  const id = 7;
  const result = pickInstallers(
    [
      { name: `openbot-macos-signed-darwin-aarch64-${id}-1`, expired: false },
      { name: `openbot-macos-signed-darwin-x86_64-${id}-1`, expired: true },
      { name: `openbot-windows-signed-${id}-1`, expired: false },
    ],
    id,
  );
  expect(result).toEqual({ error: `Run ${id} has no mac_x64 artifact.` });
});
