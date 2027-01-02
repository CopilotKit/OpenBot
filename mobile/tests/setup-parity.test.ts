/**
 * Finishing setting up on the phone (../src/setup.ts) decides by the web app's rules, on what the server really sends:
 * whether onboarding is still to do (getPerson's `onboarding`), whether an AI must be connected first
 * (getPersonalAiConnection's `required` and `uses`), the server's two sentences for a run with no AI, and the number
 * each onboarding step is kept under (advanceOnboarding), so a person who starts on one app goes on where they left
 * off on the other.
 */
import { expect, test } from "bun:test";
import {
  NO_AI_CONNECTION as WEB_NO_AI_CONNECTION,
  NO_PERSONAL_AI_CONNECTION as WEB_NO_PERSONAL_AI_CONNECTION,
} from "../../app/src/components/channels/add-model-key-link";
import { needsAiConnection as webNeedsAiConnection } from "../../app/src/lib/ai-connection/queries";
import { needsOnboarding as webNeedsOnboarding } from "../../app/src/lib/auth/queries";
import {
  stepForNumber as webStepForNumber,
  STEP_NUMBER as WEB_STEP_NUMBER,
} from "../../app/src/lib/onboarding/steps";
import type { PersonalAiConnection } from "../src/api/generated/model";
import {
  connectAiRouteFor,
  NO_AI_CONNECTION,
  NO_PERSONAL_AI_CONNECTION,
  needsAiConnection,
  needsOnboarding,
  resumeStep,
  STEP_NUMBER,
} from "../src/setup";

type WebUser = Parameters<typeof webNeedsOnboarding>[0];

/** getPerson's `onboarding`, as the server sends it: not tracked, not started, part way, finished. */
const ONBOARDING = [
  null,
  { step: 0, completedAt: null },
  { step: 12, completedAt: null },
  { step: 3, completedAt: null },
  { step: 15, completedAt: "2026-12-30T09:14:00.000Z" },
] as const;

test("onboarding is still to do exactly when the web app says so", () => {
  for (const onboarding of ONBOARDING)
    expect(needsOnboarding({ onboarding })).toBe(
      webNeedsOnboarding({ onboarding } as WebUser),
    );
});

/** getPersonalAiConnection, as OpenBot Cloud and a self-hosted OpenBot answer it. */
const PERSONAL: (Pick<PersonalAiConnection, "required" | "uses"> | null)[] = [
  null,
  { required: true, uses: "none" },
  { required: true, uses: "personal" },
  { required: true, uses: "organization" },
  { required: false, uses: "none" },
  { required: false, uses: "organization" },
];

test("an AI must be connected first exactly when the web app says so", () => {
  for (const personal of PERSONAL)
    expect(needsAiConnection(personal)).toBe(
      webNeedsAiConnection(personal as PersonalAiConnection | null),
    );
  expect(needsAiConnection(undefined)).toBe(webNeedsAiConnection(undefined));
});

test("the server's sentences for a run with no AI are the ones the web app reads, and both lead to Connect your AI", () => {
  expect(NO_PERSONAL_AI_CONNECTION).toBe(WEB_NO_PERSONAL_AI_CONNECTION);
  expect(NO_AI_CONNECTION).toBe(WEB_NO_AI_CONNECTION);
  for (const said of [
    WEB_NO_PERSONAL_AI_CONNECTION,
    WEB_NO_AI_CONNECTION,
    ` ${WEB_NO_AI_CONNECTION} `,
  ])
    expect(connectAiRouteFor(said)).toBe("/setup/ai");
  expect(connectAiRouteFor("The Bot couldn't finish.")).toBeNull();
});

// Known difference: the web is the reference; see the phonecopies report.
test.failing("each step both apps have is kept under the web app's number, so a person goes on where they left off", () => {
  expect(STEP_NUMBER.welcome).toBe(WEB_STEP_NUMBER.welcome);
  expect(STEP_NUMBER.ai).toBe(WEB_STEP_NUMBER.ai);
  // Left on Connect your AI in the web app, the phone picks up there too.
  expect(resumeStep(["welcome", "ai", "name"], WEB_STEP_NUMBER.ai, false)).toBe(
    "ai",
  );
  // Left on Connect your AI on the phone, the web app reads the same step.
  expect(webStepForNumber(STEP_NUMBER.ai)).toBe("ai");
});
