import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test";
import { HTML_GUIDE_POINTER } from "@openbot/shared/native-ui-guidance";
import { waitFor } from "@testing-library/react";
import { getGetDeploymentResponseMock } from "@/lib/api/generated/organization-settings/organization-settings.msw";
import { GetDeploymentResponse } from "@/lib/api/generated/organization-settings/organization-settings.zod";
import { OPENBOT_UI } from "@/lib/copilot/a2ui";
import { forgetHeldRunParts } from "@/lib/copilot/run-parts";
import { deploymentKeys } from "@/lib/deployment/queries";
import { queryClient } from "@/query-client";
import {
  answerDeploymentWith,
  answerRunsWith,
  openConversation,
  reply,
  type SentRun,
  setUpApp,
  sse,
  tearDownApp,
} from "./run-parts-app";

/**
 * EVERY TURN CAN DRAW: THE FIRST MESSAGE ON A CHAT CARRIES OPENBOT'S GENERATIVE UI CATALOG, AND WHAT
 * THE BOT DRAWS WITH IT SHOWS.
 *
 * The catalog goes with each run in its forwarded properties (`copilotkit.ui`), put there by
 * CopilotKit as the run starts, and only while the provider is given it; the provider draws a Bot's
 * interface only then too. The signed-in gate reads what the server can do before the app is drawn,
 * but when that read failed, the answer stayed out and every message of the visit went without the
 * catalog, so the Bot could draw nothing. Only a server that said it draws no generated interfaces
 * is sent none; and a failed read is asked again by itself until the answer is in
 * (lib/deployment/capabilities-read.ts), which brings OpenBot's design guidance back too.
 *
 * The real app, through its own CopilotKit provider and the conversation's own message box. The
 * server answers the run as the runtime does when a Bot draws: the interface as an activity.
 */

beforeAll(setUpApp);
afterAll(() => {
  answerRunsWith((run) => reply(run.body));
  return tearDownApp();
});
beforeEach(forgetHeldRunParts);

/** The run's catalog entry, as CopilotKit puts it in the forwarded properties. */
function catalogOf(run: SentRun): unknown {
  const forwarded = run.body.forwardedProps as
    | { copilotkit?: { ui?: Record<string, unknown> } }
    | undefined;
  return forwarded?.copilotkit?.ui?.["1.0"];
}

/** The run answered with an interface in the chat, as the runtime streams one a Bot drew. */
function drawsTrip(run: SentRun): Response {
  const { threadId, runId } = run.body;
  return sse([
    { type: "RUN_STARTED", threadId, runId },
    {
      type: "ACTIVITY_SNAPSHOT",
      messageId: "genui:trip",
      activityType: "generative-ui-surface",
      replace: true,
      content: {
        surfaceId: "trip",
        target: "chat",
        catalogId: OPENBOT_UI.id,
        status: "ready",
        rejected: [],
        operations: [
          {
            version: "1.0",
            createSurface: { surfaceId: "trip", catalogId: OPENBOT_UI.id },
          },
          {
            version: "1.0",
            updateComponents: {
              surfaceId: "trip",
              components: [
                { id: "root", component: "Column", children: ["title"] },
                { id: "title", component: "Text", text: "Trip preferences" },
              ],
            },
          },
        ],
      },
    },
    { type: "RUN_FINISHED", threadId, runId },
  ]);
}

/** OpenBot's deployment, answered: generated interfaces on, everything else as a plain team server. */
function deployment(): Response {
  return Response.json(
    GetDeploymentResponse.parse({
      ...getGetDeploymentResponseMock(),
      edition: "team",
      generativeUi: true,
      licenceStatus: false,
      runPartsByReference: false,
      runStateByReference: false,
      runHistoryByReference: false,
    }),
  );
}

/** The server too busy to answer, as a 503 with no Retry-After. */
function unavailable(): Response {
  return new Response(
    JSON.stringify({
      status: 503,
      code: "UNAVAILABLE",
      title: "OpenBot isn't answering.",
      detail: "OpenBot isn't answering.",
    }),
    { status: 503, headers: { "content-type": "application/problem+json" } },
  );
}

/** What CopilotKit's context holds of a run: each entry's words for the model. */
function contextValues(run: SentRun): unknown[] {
  const context = run.body.context as { value?: unknown }[] | undefined;
  return (context ?? []).map((entry) => entry.value);
}

/*
 * The read at load failed, and nothing asked again: the visit went without the answer, so without
 * OpenBot's design guidance for the interfaces a Bot writes itself. Read again on the shared rule
 * for a failed read (`failure-wait.ts`), it comes in by itself, a few reads later, not a flood.
 */
test("a failed read of what the server can do comes in by itself, and the next turn has OpenBot's design guidance", async () => {
  let reads = 0;
  answerDeploymentWith(() => {
    reads += 1;
    return reads <= 2 ? unavailable() : deployment();
  });
  try {
    const { send } = await openConversation({
      runPartsByReference: false,
      capabilitiesRead: false,
    });
    await waitFor(
      () =>
        expect(
          queryClient.getQueryData<{ generativeUi?: boolean }>(
            deploymentKeys.capabilities(),
          )?.generativeUi,
        ).toBe(true),
      { timeout: 15_000 },
    );
    expect(reads).toBeLessThanOrEqual(4);
    const run = await send("Plan my trip");
    expect(catalogOf(run)).toBeDefined();
    // OpenBot's design guide, as the run leaves: with the catalog offered, the guide is put as the line
    // that says to read it on request (`withNativeUiGuidance`), which stands only where ours was sent.
    expect(contextValues(run)).toContain(HTML_GUIDE_POINTER);
  } finally {
    answerDeploymentWith(undefined);
  }
}, 30_000);

for (const [how, capabilitiesRead] of [
  ["as the signed-in gate leaves it", true],
  ["after the read of what the server can do failed", false],
] as const)
  test(`the first message on a chat opened ${how} carries the catalog, and the Bot's interface draws`, async () => {
    answerRunsWith(drawsTrip);
    const { view, send } = await openConversation({
      runPartsByReference: false,
      capabilitiesRead,
    });
    expect(catalogOf(await send("Plan my trip"))).toBeDefined();
    expect(await view.findByText("Trip preferences")).toBeTruthy();
  }, 30_000);
