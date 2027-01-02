/**
 * When a Bot's computer needs the person, the phone's conversation picks the same step for its card as the web app's
 * does, says the same reason, and counts a request open by the same rule: app/src/lib/computers/browser-wait.ts
 * (`browserWaitStep`, `requestOpen`) and control.ts (`waitingReason`, `PASSKEY_NOTICE`).
 *
 * The phone also draws a card for the steps the Bot asks with itself (`computer_request_help` and the rest), because it
 * draws no card of its own for them, as the web app does; those steps are left out of the comparison.
 *
 * Where the phone differs from the web app today, the case is `test.failing`: the web app is the reference.
 */
import { describe, expect, test } from "bun:test";
import * as web from "../../app/src/lib/computers/browser-wait";
import {
  PASSKEY_NOTICE as WEB_PASSKEY_NOTICE,
  waitingReason,
} from "../../app/src/lib/computers/control";
import type { ComputerControlState } from "../../shared/computer-control";
import type { ComputerControl } from "../src/api/generated/model";
import * as phone from "../src/browser-wait";

const STATUSES = [
  "waiting",
  "taken",
  "completed",
  "cancelled",
  "expired",
  "interrupted",
] as const;

/** A step both apps hold: its id, its tool, and whether it has an answer. */
type Step = { id: string; name: string; answered: boolean };

const phoneSteps = (steps: readonly Step[]): phone.WaitStep[] =>
  steps.map(({ id, name, answered }) => ({ id, name, answered }));
const webSteps = (steps: readonly Step[]): web.HeldStep[] =>
  steps.map(({ id, name, answered }) => ({
    id,
    name,
    result: answered ? '{"ok":true}' : undefined,
  }));

function control(
  request: {
    status: (typeof STATUSES)[number];
    source: "model" | "cloudflare" | "visible-challenge" | "manual" | "passkey";
    toolCallId?: string;
    reason?: string;
    passkey?: boolean;
  },
  extra: { holder?: "bot" | "human"; reason?: string } = {},
): ComputerControlState {
  return {
    holder: extra.holder ?? "bot",
    since: "2026-12-01T09:00:00.000Z",
    requested: true,
    ...(extra.reason !== undefined ? { reason: extra.reason } : {}),
    request: {
      id: "req-1",
      reason: request.reason ?? "",
      source: request.source,
      status: request.status,
      createdAt: "2026-12-01T09:00:00.000Z",
      updatedAt: "2026-12-01T09:00:00.000Z",
      ...(request.toolCallId ? { toolCallId: request.toolCallId } : {}),
      ...(request.passkey
        ? {
            passkey: {
              host: "accounts.example.com",
              askedAt: "2026-12-01T09:00:00.000Z",
            },
          }
        : {}),
    },
    transitioning: false,
    resumeSnapshotRequired: false,
    recoveryRequired: false,
  };
}

/** The step each app draws the computer's card under, or null for none. */
function bothPick(steps: readonly Step[], state: ComputerControlState) {
  const drawn = phone.browserWaitOf(
    "research",
    phoneSteps(steps),
    state as unknown as ComputerControl,
    true,
  );
  return {
    phone: drawn?.toolCallId ?? null,
    web: web.browserWaitStep(webSteps(steps), state)?.toolCallId ?? null,
  };
}

const OPENED: Step[] = [
  { id: "s1", name: "computer_open", answered: true },
  { id: "s2", name: "search_web", answered: true },
  { id: "s3", name: "computer_click", answered: false },
];

describe("when a Bot's computer needs the person", () => {
  test("a request is open by the same rule", () => {
    for (const status of [...STATUSES, undefined])
      expect(phone.requestOpen(status ? { status } : undefined)).toBe(
        web.requestOpen(
          status ? control({ status, source: "model" }).request : undefined,
        ),
      );
  });

  test("the passkey notice is the web app's", () => {
    expect(phone.PASSKEY_NOTICE).toBe(WEB_PASSKEY_NOTICE);
  });

  const SAME: Record<string, { steps: Step[]; state: ComputerControlState }> = {
    "the step the request names": {
      steps: OPENED,
      state: control({
        status: "waiting",
        source: "cloudflare",
        toolCallId: "s1",
      }),
    },
    "a named step, taken by the person": {
      steps: OPENED,
      state: control(
        { status: "taken", source: "cloudflare", toolCallId: "s3" },
        { holder: "human" },
      ),
    },
    "a named step, over": {
      steps: OPENED,
      state: control({
        status: "completed",
        source: "cloudflare",
        toolCallId: "s1",
      }),
    },
    "no step named: the last computer step with no answer": {
      steps: OPENED,
      state: control({ status: "waiting", source: "visible-challenge" }),
    },
    "a step named that isn't here: the last computer step with no answer": {
      steps: OPENED,
      state: control({
        status: "waiting",
        source: "model",
        toolCallId: "elsewhere",
      }),
    },
    "the last computer step answered: nothing": {
      steps: [
        { id: "s1", name: "computer_open", answered: true },
        { id: "s2", name: "search_web", answered: false },
      ],
      state: control({ status: "waiting", source: "cloudflare" }),
    },
    "an ended request naming no step here: nothing": {
      steps: OPENED,
      state: control({ status: "expired", source: "cloudflare" }),
    },
    "the person's own take, waiting: nothing": {
      steps: OPENED,
      state: control({ status: "waiting", source: "manual" }),
    },
    "no computer steps: nothing": {
      steps: [{ id: "s1", name: "search_web", answered: false }],
      state: control({ status: "waiting", source: "passkey" }),
    },
  };
  for (const [name, { steps, state }] of Object.entries(SAME))
    test(`${name}: the same step on both`, () => {
      const { phone: phonePick, web: webPick } = bothPick(steps, state);
      expect(phonePick).toBe(webPick);
    });

  test("the reason the Bot gives, with a passkey asked for since", () => {
    for (const state of [
      control(
        { status: "waiting", source: "cloudflare", toolCallId: "s1" },
        { reason: "A check to get past." },
      ),
      control(
        {
          status: "waiting",
          source: "cloudflare",
          toolCallId: "s1",
          passkey: true,
        },
        { reason: "A check to get past." },
      ),
      control(
        {
          status: "waiting",
          source: "passkey",
          toolCallId: "s1",
          passkey: true,
        },
        { reason: "Sign in." },
      ),
      control(
        { status: "waiting", source: "model", toolCallId: "s1", passkey: true },
        { reason: "" },
      ),
    ]) {
      const drawn = phone.browserWaitOf(
        "research",
        phoneSteps(OPENED),
        state as unknown as ComputerControl,
        true,
      );
      expect(drawn?.reason).toBe(waitingReason(state));
    }
  });

  // Known difference: the web is the reference; see the phonecopies report
  test.failing("the person's own take, held while the Bot's last step waits: the card says so", () => {
    const { phone: phonePick, web: webPick } = bothPick(
      OPENED,
      control({ status: "taken", source: "manual" }, { holder: "human" }),
    );
    expect(phonePick).toBe(webPick);
  });

  // Known difference: the web is the reference; see the phonecopies report
  test.failing("a request whose reason only the request gives says what the web app says", () => {
    const state = control({
      status: "waiting",
      source: "cloudflare",
      toolCallId: "s1",
      reason: "The request's own words.",
    });
    const drawn = phone.browserWaitOf(
      "research",
      phoneSteps(OPENED),
      state as unknown as ComputerControl,
      true,
    );
    expect(drawn?.reason).toBe(waitingReason(state));
  });
});
