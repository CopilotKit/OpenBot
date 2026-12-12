import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import type { Message } from "@ag-ui/core";
import { CopilotKitProvider } from "@copilotkit/react-core/v2";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import {
  ARTIFACT_COMMENT_TOOL,
  ARTIFACT_COMMENT_TOOL_REF,
  type ArtifactCommentActionOutcome,
} from "@openbot/shared/artifacts/comment-tools";
import { QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { cleanup, render, within } from "@testing-library/react";
import { ChatTranscript } from "@/components/channels/chat-transcript";
import {
  type AuthenticatedUser,
  currentUserQueryOptions,
} from "@/lib/auth/queries";
import { ArtifactCommentTools } from "@/lib/copilot/artifact-comment-tools";
import { setCurrentOrganization } from "@/lib/organizations/current";
import { queryClient } from "@/query-client";
import { approvalInboxResponse } from "./approvals-api";
import {
  COMMENT_AUTHOR,
  COMMENT_CASES,
  type CommentCase,
  commentTurn,
} from "./artifact-comment-tool-cards.data";
import { ME, PLAN } from "./artifact-tool-cards.data";
import { settleReactWork } from "./settle-react-work";

/**
 * A Bot commenting on an artifact for the person (`openbot_artifact_comment`), drawn by the real
 * transcript through the renderer the app registers, from answers shaped as the server writes them:
 * live (the turn running) and reloaded (the conversation opened again), from the same stored messages.
 * While OpenBot asks the person first, the approval card shows the comment as it will appear.
 */

const originalFetch = globalThis.fetch;
let inbox: Record<string, unknown>[] = [];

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
        requests: inbox,
      });
      if (approvals) return approvals;
      return Response.json({ error: "not served" }, { status: 404 });
    },
    { preconnect: originalFetch.preconnect },
  );
});

afterEach(() => {
  cleanup();
  queryClient.clear();
  inbox = [];
});

afterAll(async () => {
  await settleReactWork();
  globalThis.fetch = originalFetch;
  GlobalRegistrator.unregister();
});

function draw(messages: Message[], busy = false) {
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
        <ArtifactCommentTools />
        <RouterProvider router={router as never} />
      </CopilotKitProvider>
    </QueryClientProvider>,
  );
}

async function bothWays(
  call: CommentCase,
  check: (view: ReturnType<typeof draw>) => Promise<void>,
) {
  for (const busy of [true, false]) {
    const view = draw(commentTurn([call]), busy);
    await check(view);
    cleanup();
    queryClient.clear();
  }
}

function said(root: HTMLElement): string {
  const copy = root.cloneNode(true) as HTMLElement;
  for (const hidden of copy.querySelectorAll("[aria-hidden]")) hidden.remove();
  return copy.textContent ?? "";
}

test("a comment the Bot started shows as the panel draws it: the Bot for the person, the words it points at, and its own", async () => {
  await bothWays(COMMENT_CASES.started, async (view) => {
    const card = await view.findByRole("figure", { name: "Commented" });
    expect(card.getAttribute("data-comment-action")).toBe("start");
    const preview = card.querySelector(
      "[data-slot=comment-preview]",
    ) as HTMLElement;
    expect(within(preview).getByText("Scout for Dana Whitfield")).toBeTruthy();
    expect(said(preview)).toContain("Ship onboarding v2.");
    expect(said(preview)).toContain("Can we move this to the first week?");
    expect(
      within(card).getByRole("button", { name: `Open ${PLAN.title}` }),
    ).toBeTruthy();
    expect(said(view.container)).not.toContain('"ok"');
  });
});

test("a deleted comment is struck through, and says whether its thread went with it", async () => {
  await bothWays(COMMENT_CASES.deleted, async (view) => {
    const card = await view.findByRole("figure", { name: "Deleted a comment" });
    expect(card.querySelector("del")?.textContent).toBe(
      "Can we move this to the first week?",
    );
    expect(said(card)).toContain("Deleted, with its thread.");
  });
});

test("a reopened thread says it is open again", async () => {
  await bothWays(COMMENT_CASES.reopened, async (view) => {
    const card = await view.findByRole("figure", {
      name: "Reopened a comment thread",
    });
    expect(said(card)).toContain("Open again.");
  });
});

test("a delete nobody asked for says so in one sentence, and the person's no says they declined", async () => {
  await bothWays(COMMENT_CASES.deleteUnattended, async (view) => {
    const notice = await view.findByText(
      "Didn't delete the comment. That only happens when you ask for it in a conversation.",
    );
    expect(
      notice.closest("[data-slot=artifact-notice]")?.getAttribute("data-tone"),
    ).toBe("blocked");
    expect(said(view.container)).not.toContain("{");
  });
  await bothWays(COMMENT_CASES.declined, async (view) => {
    const notice = await view.findByText("Didn't comment. You declined it.");
    expect(
      notice.closest("[data-slot=artifact-notice]")?.getAttribute("data-tone"),
    ).toBe("declined");
  });
});

test("while OpenBot asks first, the approval card shows the comment exactly as it will appear", async () => {
  const call = `call-${COMMENT_CASES.started.key}-0`;
  inbox = [
    {
      id: "approval-comment",
      status: "pending",
      decision: null,
      decidedAt: null,
      createdAt: "2026-12-11T10:00:00.000Z",
      action: {
        botId: "personal-assistant",
        toolRef: ARTIFACT_COMMENT_TOOL_REF,
        effect: "write",
        scope: "openbot",
        threadId: "thread-1",
        toolCallId: call,
        args: COMMENT_CASES.started.args,
        target: {
          artifact: { id: PLAN.id, title: PLAN.title, kind: PLAN.kind },
          change: {
            summary: `Comment on “${PLAN.title}” as Scout for Dana Whitfield. Everyone who can open it sees it.`,
            before: null,
            after: {
              comment: {
                body: "Can we move this to the first week?",
                quote: "Ship onboarding v2.",
                author: COMMENT_AUTHOR,
              },
            },
          },
        },
        policy: {
          behaviour: "ask",
          source: "preference",
          reason: "You asked to approve changes.",
        },
      },
    },
  ];
  const view = draw(
    commentTurn([{ ...COMMENT_CASES.started, answer: undefined }]),
    true,
  );
  const card = await view.findByRole("region", {
    name: "Waiting for your approval",
  });
  expect(within(card).getByText("Comment on “Q4 launch plan”")).toBeTruthy();
  const preview = card.querySelector(
    "[data-slot=comment-preview]",
  ) as HTMLElement;
  expect(preview).not.toBeNull();
  expect(within(preview).getByText("Scout for Dana Whitfield")).toBeTruthy();
  expect(said(preview)).toContain("Can we move this to the first week?");
});

test("every case here is an answer as the server writes it: an outcome, or a refusal behind the marker", () => {
  for (const call of Object.values(COMMENT_CASES) as CommentCase[]) {
    expect(call.tool).toBe(ARTIFACT_COMMENT_TOOL);
    const outcome = (
      typeof call.answer === "string"
        ? JSON.parse(call.answer.replace(/^Refused\.\s*/, ""))
        : call.answer
    ) as ArtifactCommentActionOutcome;
    expect({ key: call.key, ok: typeof outcome.ok }).toEqual({
      key: call.key,
      ok: "boolean",
    });
  }
});
