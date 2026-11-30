import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { parse } from "yaml";
const build = readFileSync(".github/workflows/preview-build.yml", "utf8");
const publish = readFileSync(".github/workflows/preview-publish.yml", "utf8");
test("candidate scheduling is inactive until explicitly configured and reuses immutable builds", () => {
  const w = parse(build);
  expect(w.jobs.prepare.if).toContain(
    "PREVIEW_CHANNEL_BUILDS_ENABLED == 'true'",
  );
  expect(w.on.schedule).toHaveLength(1);
  expect(w.on.push.branches).toEqual(["main"]);
  expect(w.on.workflow_run).toBeUndefined();
  expect(w.jobs.prepare.if).toContain("github.ref == 'refs/heads/main'");
  expect(w.jobs.images.with.latest).toBe(false);
  expect(w.jobs.images.with.ref).toContain("needs.prepare.outputs.commit");
  expect(w.jobs.desktop.with.channel).toBe("internal");
});
test("channel promotion is explicit, protected, serialized and not a Stable release path", () => {
  const w = parse(publish);
  expect(w.on.workflow_dispatch.inputs.channel.options).toEqual([
    "nightly",
    "dev",
  ]);
  expect(w.on.schedule).toBeUndefined();
  expect(w.jobs.preflight.if).toContain(
    "PREVIEW_CHANNEL_PUBLISH_ENABLED == 'true'",
  );
  expect(w.jobs.publish.environment).toBe("preview-publishing");
  expect(w.jobs.publish.needs).toBe("preflight");
  expect(w.concurrency["cancel-in-progress"]).toBe(false);
  expect(publish).toContain('"$REF" != refs/heads/main');
  expect(publish).not.toContain("release-make-latest");
});

test("reusable builders use GitHub dedicated self-repository references", () => {
  const w = parse(build);
  expect(w.jobs.images.uses).toBe("$/.github/workflows/images.yml");
  expect(w.jobs.desktop.uses).toBe("$/.github/workflows/desktop-build.yml");
});

test("preview candidates and reusable installers prepare the same channel-distinct version", () => {
  const candidate = parse(build);
  const desktop = parse(
    readFileSync(".github/workflows/desktop-build.yml", "utf8"),
  );
  expect(candidate.jobs.desktop.with.preview_channel).toBe(
    `\${{ needs.prepare.outputs.channel }}`,
  );
  expect(build).toContain('bun desktop/scripts/preview-version.ts "$channel"');
  expect(desktop.on.workflow_call.inputs.preview_channel.default).toBe("");
  const prepare = desktop.jobs.app.steps.find(
    (s: { name?: string }) => s.name === "Prepare build version",
  );
  expect(prepare.env.PREVIEW_CHANNEL).toBe(`\${{ inputs.preview_channel }}`);
  expect(prepare.run).toContain(
    'bun scripts/preview-version.ts "$PREVIEW_CHANNEL"',
  );
});

test("Dev uses an exact-SHA CI wait on a trusted main push, without privileged triggers", () => {
  const w = parse(build);
  expect(w.on.workflow_run).toBeUndefined();
  expect(w.on.pull_request_target).toBeUndefined();
  expect(w.on.issue_comment).toBeUndefined();
  expect(w.jobs.prepare["timeout-minutes"]).toBeGreaterThan(60);
  const select = w.jobs.prepare.steps.find(
    (s: { name?: string }) => s.name === "Select successful main CI source",
  );
  expect(select.env.SOURCE_SHA).toBe(`\${{ github.sha }}`);
  expect(select.run).toContain(
    'bun scripts/wait-preview-ci.ts --repository "$REPOSITORY" --sha "$SOURCE_SHA"',
  );
  expect(select.run).toContain('if [ "$channel" = nightly ]');
  const checkout = w.jobs.prepare.steps.find((s: { uses?: string }) =>
    s.uses?.startsWith("actions/checkout@"),
  );
  expect(checkout.with.ref).toBe(`\${{ github.sha }}`);
  expect(checkout.with["persist-credentials"]).toBe(false);
});
