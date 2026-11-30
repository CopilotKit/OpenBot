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
  expect(w.on.workflow_run.workflows).toEqual(["CI"]);
  expect(w.jobs.prepare.if).toContain(
    "head_repository.full_name == github.repository",
  );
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

test("reusable builders use GitHub local workflow references", () => {
  const w = parse(build);
  expect(w.jobs.images.uses).toBe("./.github/workflows/images.yml");
  expect(w.jobs.desktop.uses).toBe("./.github/workflows/desktop-build.yml");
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
