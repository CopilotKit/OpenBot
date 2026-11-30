/** A Dev push waits for its own successful CI; it never substitutes an older green SHA. */
import { parseArgs } from "node:util";
import { object } from "./preview-release";

export async function waitForPreviewCI(
  sha: string,
  readRuns: () => Promise<unknown>,
  wait: () => Promise<void> = () =>
    new Promise((resolve) => setTimeout(resolve, 30_000)),
  maxAttempts = 120,
): Promise<string> {
  if (
    !/^[0-9a-f]{40}$/.test(sha) ||
    !Number.isSafeInteger(maxAttempts) ||
    maxAttempts < 1
  )
    throw new Error("Expected exact source SHA and positive CI wait bound");
  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    const input = await readRuns();
    if (!Array.isArray(input)) throw new Error("Expected CI workflow runs");
    const runs = input
      .map((r) => object(r, "CI run"))
      .filter(
        (r) =>
          r.head_sha === sha &&
          r.head_branch === "main" &&
          r.event === "push" &&
          Number.isSafeInteger(r.run_number),
      );
    runs.sort(
      (a, b) =>
        Number(b.run_number) - Number(a.run_number) ||
        Number(b.run_attempt ?? 1) - Number(a.run_attempt ?? 1),
    );
    const current = runs[0];
    if (current?.conclusion === "success") return sha;
    if (current?.status === "completed" || current?.conclusion)
      throw new Error(
        `Main CI did not pass for ${sha}: ${String(current.conclusion)}`,
      );
    if (attempt + 1 < maxAttempts) await wait();
  }
  throw new Error(
    `Timed out waiting for successful main CI at ${sha}; no preview candidate is selected`,
  );
}
if (import.meta.main) {
  try {
    const { values } = parseArgs({
      options: { repository: { type: "string" }, sha: { type: "string" } },
    });
    if (!/^[\w.-]+\/[\w.-]+$/.test(values.repository ?? ""))
      throw new Error(
        "Provide --repository owner/repo --sha <exact-push-commit>",
      );
    const sha = values.sha ?? "";
    const result = await waitForPreviewCI(sha, async () => {
      const command = Bun.spawnSync(
        [
          "gh",
          "api",
          `repos/${values.repository}/actions/workflows/ci.yml/runs?branch=main&event=push&head_sha=${sha}&per_page=100`,
        ],
        { stdout: "pipe", stderr: "pipe" },
      );
      if (command.exitCode !== 0)
        throw new Error(
          `Could not read main CI: ${command.stderr.toString().trim()}`,
        );
      return object(
        JSON.parse(command.stdout.toString()),
        "workflow runs response",
      ).workflow_runs;
    });
    console.log(result);
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  }
}
