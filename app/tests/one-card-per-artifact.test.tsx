import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import type { Message } from "@ag-ui/core";
import { CopilotKitProvider } from "@copilotkit/react-core/v2";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { cleanup, render, waitFor } from "@testing-library/react";
import { ChatTranscript } from "@/components/channels/chat-transcript";
import type { AuthenticatedUser } from "@/lib/auth/queries";
import { currentUserQueryOptions } from "@/lib/auth/queries";
import { ArtifactTools } from "@/lib/copilot/artifact-tools";
import { setCurrentOrganization } from "@/lib/organizations/current";
import { queryClient } from "@/query-client";
import { approvalInboxResponse } from "./approvals-api";
import {
  ANSWER_LEAD,
  BRIEF,
  BRIEF_TURN,
  BRIEF_TURN_LIVE,
  EDIT_NOTE,
  EDIT_TURN,
  PLAN,
} from "./one-card-per-artifact.replay";
import { settleReactWork } from "./settle-react-work";

/**
 * One card per artifact in a turn, through the real transcript and the renderers the app registers,
 * from turns stored as the server stores them (`one-card-per-artifact.replay.ts`).
 *
 * Found in dogfooding: a Bot made a brief, said it was checking the saved version, and read it back,
 * and the turn showed the same "Document · v1" card twice. The read-back is now part of the one
 * card, live and when the conversation is opened again, and a change in the same turn moves that one
 * card on to the version it made. The server answers the artifact tools for every Bot alike, built-in
 * or connected over plain AG-UI, so nothing here says which Bot called.
 */

const originalFetch = globalThis.fetch;
const ARTIFACT_READ =
  /^\/api\/v2\/organizations\/[^/]+\/artifacts\/([^/]+)(?:\/versions\/(\d+))?$/;
const ME = { name: "Dana Whitfield", email: "dana@example.com" };

/** An artifact's record as the artifacts API answers it (api/openapi/artifacts.yaml, `Artifact`). */
function record(id: string) {
  const known = id === PLAN.id ? { ...PLAN, version: 2 } : BRIEF;
  return {
    id: known.id,
    title: known.title,
    kind: known.kind,
    visibility: known.visibility,
    owner: { id: "person-dana", name: ME.name },
    source: null,
    pinned: false,
    canEdit: true,
    canDelete: true,
    canShare: true,
    createdAt: "2026-12-09T19:53:35.000Z",
    updatedAt: "2026-12-09T19:53:35.000Z",
    currentVersion: known.version,
  };
}

beforeAll(() => {
  GlobalRegistrator.register({ url: "http://localhost/" });
  globalThis.fetch = Object.assign(
    async (input: RequestInfo | URL) => {
      const url = new URL(
        input instanceof Request ? input.url : String(input),
        "http://localhost/",
      );
      const approvals = approvalInboxResponse(url.pathname, {
        enabled: true,
        requests: [],
      });
      if (approvals) return approvals;
      const read = ARTIFACT_READ.exec(url.pathname);
      if (read?.[1] && read[2])
        return Response.json({
          version: {
            version: Number(read[2]),
            author: { kind: "person", personId: "person-dana", name: ME.name },
            note: null,
            createdAt: "2026-12-09T19:53:35.000Z",
            restoredFrom: null,
          },
          content: { markdown: "# Pricing decision brief" },
        });
      if (read?.[1]) return Response.json({ artifact: record(read[1]) });
      return Response.json({ error: "not served" }, { status: 404 });
    },
    { preconnect: originalFetch.preconnect },
  );
});

afterEach(() => {
  cleanup();
  queryClient.clear();
});

afterAll(async () => {
  await settleReactWork();
  globalThis.fetch = originalFetch;
  GlobalRegistrator.unregister();
});

function draw(messages: Message[], busy: boolean) {
  setCurrentOrganization("default");
  queryClient.setQueryData(currentUserQueryOptions().queryKey, {
    id: "person-dana",
    email: ME.email,
    name: ME.name,
    role: "member",
    onboarding: null,
  } as unknown as AuthenticatedUser);
  const router = createRouter({
    routeTree: createRootRoute({
      component: () => (
        <ChatTranscript busy={busy} messages={messages} restoring={false} />
      ),
    }),
    history: createMemoryHistory({ initialEntries: ["/"] }),
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <CopilotKitProvider>
        <ArtifactTools />
        <RouterProvider router={router as never} />
      </CopilotKitProvider>
    </QueryClientProvider>,
  );
}

function cards(root: HTMLElement): HTMLElement[] {
  return [...root.querySelectorAll<HTMLElement>("[data-slot=artifact-card]")];
}

test("a Bot that makes an artifact and reads it back shows its card once, live and opened again", async () => {
  // Live: the read-back is on its way. The brief's card, and the read's own line under the words.
  const live = draw(BRIEF_TURN_LIVE, true);
  await live.findByRole("button", { name: `Open ${BRIEF.title}` });
  await live.findByText("Reading an artifact");
  expect(cards(live.container)).toHaveLength(1);
  cleanup();
  queryClient.clear();

  // The read answered, then the turn over and the conversation opened again: still the one card, v1,
  // and the read-back no line or card of its own.
  for (const busy of [true, false]) {
    const view = draw(BRIEF_TURN, busy);
    await view.findByRole("button", { name: `Open ${BRIEF.title}` });
    await waitFor(() => expect(cards(view.container)).toHaveLength(1));
    const [card] = cards(view.container);
    expect(card?.textContent).toContain("Document · v1");
    expect(view.queryByText("Reading an artifact")).toBeNull();
    expect(view.queryByText("Read an artifact")).toBeNull();
    if (!busy) {
      // Above the answer, in view.
      const answer = view.getByText(ANSWER_LEAD);
      expect(answer.closest("details:not([open])")).toBeNull();
      expect(
        card &&
          card.compareDocumentPosition(answer) &
            Node.DOCUMENT_POSITION_FOLLOWING,
      ).toBeTruthy();
    }
    cleanup();
    queryClient.clear();
  }
});

/**
 * A turn as a built-in Bot's run stores it: each artifact answer is its JSON written as a JSON
 * string again (`readArtifactAnswer`). A connected Bot's, as the replay has them, are encoded once.
 */
function builtIn(messages: Message[]): Message[] {
  return messages.map((message) =>
    message.role === "tool" &&
    typeof message.content === "string" &&
    message.content.startsWith("{")
      ? { ...message, content: JSON.stringify(message.content) }
      : message,
  );
}

test("a built-in Bot's make and read-back are one card too, its answers encoded twice", async () => {
  const view = draw(builtIn(BRIEF_TURN), false);
  await view.findByRole("button", { name: `Open ${BRIEF.title}` });
  await waitFor(() => expect(cards(view.container)).toHaveLength(1));
  expect(cards(view.container)[0]?.textContent).toContain("Document · v1");
});

test("an artifact made and changed in one turn is one card at the version the change made", async () => {
  for (const [busy, turn] of [
    [true, EDIT_TURN],
    [false, EDIT_TURN],
    [false, builtIn(EDIT_TURN)],
  ] as const) {
    const view = draw(turn, busy);
    await view.findByRole("button", { name: `Open ${PLAN.title}` });
    await waitFor(() => expect(cards(view.container)).toHaveLength(1));
    const [card] = cards(view.container);
    expect(card?.textContent).toContain("Document · v2");
    expect(
      card?.querySelector("[data-slot=artifact-card-note]")?.textContent,
    ).toBe(EDIT_NOTE);
    // The newest version is the one it shows, so it never says it was updated since.
    expect(card?.textContent).not.toContain("Updated since");
    cleanup();
    queryClient.clear();
  }
});

test("each turn has its own card for the artifact, and the earlier one says it was updated since", async () => {
  // The plan made in one turn, then changed in the next.
  const [ask, created, createdAnswer, edited, editedAnswer, answer] = EDIT_TURN;
  if (!ask || !created || !createdAnswer || !edited || !editedAnswer || !answer)
    throw new Error("the edit turn changed shape");
  const view = draw(
    [
      ask,
      created,
      createdAnswer,
      { id: "u-again", role: "user", content: "Move it to week two." },
      edited,
      editedAnswer,
      answer,
    ],
    false,
  );
  await waitFor(() => expect(cards(view.container)).toHaveLength(2));
  const [first, second] = cards(view.container);
  expect(first?.textContent).toContain("Document · v1");
  await waitFor(() => expect(first?.textContent).toContain("Updated since"));
  expect(second?.textContent).toContain("Document · v2");
});
