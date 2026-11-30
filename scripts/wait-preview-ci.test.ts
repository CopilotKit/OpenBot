import { expect, test } from "bun:test";
import { waitForPreviewCI } from "./wait-preview-ci";
const sha = "a".repeat(40),
  older = "b".repeat(40);
const success = (head_sha: string, run_number: number) => ({
  head_sha,
  run_number,
  run_attempt: 1,
  head_branch: "main",
  event: "push",
  status: "completed",
  conclusion: "success",
});
test("Dev waits for the exact pushed SHA instead of selecting an older successful build", async () => {
  let calls = 0,
    waits = 0;
  const picked = await waitForPreviewCI(
    sha,
    async () => {
      calls++;
      return calls === 1
        ? [
            success(older, 20),
            { ...success(sha, 21), status: "in_progress", conclusion: null },
          ]
        : [success(older, 20), success(sha, 21)];
    },
    async () => {
      waits++;
    },
    3,
  );
  expect(picked).toBe(sha);
  expect(calls).toBe(2);
  expect(waits).toBe(1);
});
test("missing or in-progress exact CI times out without falling back to prior success", async () => {
  let calls = 0;
  await expect(
    waitForPreviewCI(
      sha,
      async () => {
        calls++;
        return [success(older, 20)];
      },
      async () => {},
      2,
    ),
  ).rejects.toThrow(/timed out/i);
  expect(calls).toBe(2);
});
test("failed exact CI aborts rather than selecting old success", async () => {
  await expect(
    waitForPreviewCI(
      sha,
      async () => [
        success(older, 20),
        { ...success(sha, 21), conclusion: "failure" },
      ],
      async () => {},
      3,
    ),
  ).rejects.toThrow(/did not pass/);
});
test("a PR run and an older successful attempt cannot satisfy the main CI gate", async () => {
  await expect(
    waitForPreviewCI(
      sha,
      async () => [{ ...success(sha, 21), event: "pull_request" }],
      async () => {},
      1,
    ),
  ).rejects.toThrow(/timed out/i);
  await expect(
    waitForPreviewCI(
      sha,
      async () => [
        success(sha, 21),
        {
          ...success(sha, 21),
          run_attempt: 2,
          status: "in_progress",
          conclusion: null,
        },
      ],
      async () => {},
      1,
    ),
  ).rejects.toThrow(/timed out/i);
});
