/**
 * Report a bug in a real browser, with this page playing the server to the API spec
 * (api/openapi/bug-reports.yaml): the report goes to CopilotKit, and the answer says so with its
 * issue. Beside it, a screen that was already there, drawn the same way, to hold it against: adding
 * a credential (a form on a screen of its own).
 *
 * `?theme=dark` draws it dark. `?bugReports=off` is an OpenBot whose bug reporting is switched off.
 * The path picks the screen.
 */
import "@copilotkit/react-core/v2/styles.css";
import { CopilotKitProvider } from "@copilotkit/react-core/v2";
import { QueryClientProvider } from "@tanstack/react-query";
import {
  createBrowserHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
} from "@tanstack/react-router";
import type * as React from "react";
import { useState } from "react";
import { createRoot } from "react-dom/client";
import { ReportBugPage } from "@/components/bug-reports/report-bug-page";
import { ChatTranscript } from "@/components/channels/chat-transcript";
import { RouteError } from "@/components/layout/route-error";
import { NewCredentialPage } from "@/components/manage/new-credential-page";
import { Toaster } from "@/components/ui/toast";
import { TooltipProvider } from "@/components/ui/tooltip";
import type { BugReport } from "@/lib/api/generated/model";
import { deploymentKeys } from "@/lib/deployment/queries";
import { followHistory, useOpensFromHere } from "@/lib/history-trail";
import { setCurrentOrganization } from "@/lib/organizations/current";
import { queryClient } from "@/query-client";

const params = new URLSearchParams(location.search);
if (params.get("theme") === "dark") {
  document.documentElement.classList.remove("light");
  document.documentElement.classList.add("dark");
  document.documentElement.style.colorScheme = "dark";
}
setCurrentOrganization("default");

const REPORTS = "/api/v2/organizations/default/bug-reports";

/** The server, as the spec answers each address. Anything else isn't served. */
const original = window.fetch.bind(window);
window.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = new URL(String(input), location.href);
  const path = url.pathname;
  if (!path.startsWith("/api/")) return original(input, init);
  if (path === "/api/copilotkit/info")
    return Response.json({
      version: "fixture",
      agents: {},
      mode: "sse",
      telemetryDisabled: true,
    });
  if (path === REPORTS && init?.method === "POST") {
    const form = init.body as FormData;
    const files = form.getAll("attachments") as File[];
    const sent: BugReport = {
      id: "0b6f3c1e-7d2a-4f5b-9c8e-1a2b3c4d5e6f",
      number: 15,
      status: "received",
      whatHappened: String(form.get("whatHappened")),
      expected: form.get("expected") ? String(form.get("expected")) : null,
      pageUrl: form.get("pageUrl") ? String(form.get("pageUrl")) : null,
      reporter: { id: "person_1", name: null, email: null },
      attachments: files.map((file, index) => ({
        id: `file_${index}`,
        name: file.name,
        contentType: file.type,
        bytes: file.size,
        url: `${REPORTS}/0b6f3c1e-7d2a-4f5b-9c8e-1a2b3c4d5e6f/attachments/file_${index}`,
      })),
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      sentTo: "copilotkit",
      issue: "FOR-123",
    };
    return Response.json(sent, { status: 201 });
  }
  if (path === "/api/v2/organizations/default/model-key")
    return Response.json({
      provider: "anthropic",
      keyId: "anthropic-api-key",
      set: true,
    });
  return Response.json(
    { status: 404, title: "Not found", detail: "Not served here." },
    { status: 404, headers: { "content-type": "application/problem+json" } },
  );
}) as typeof fetch;

queryClient.setDefaultOptions({ queries: { retry: false } });
queryClient.setQueryData(deploymentKeys.capabilities(), {
  generativeUi: true,
  selfHostBanner: false,
  localEvaluation: false,
  edition: "team",
  bugReports: params.get("bugReports") !== "off",
});

/*
 * Each conversation is drawn as its route draws it: the transcript is told which conversation it is
 * (`conversationId`, the id in its address, as `ConversationView` passes `channelId`). A message the
 * address names (`#message-<id>`, the way back from a reply's report) is landed on only by the
 * transcript of that conversation (`useShowAddressedMessage`), so a transcript drawn without it
 * never lands, whatever the product does.
 */

/** A screen in the app's panel, as the shell draws one: the panel's color and its height. */
function Panel({ children }: { children: React.ReactNode }) {
  return (
    <div className="flex h-svh flex-col bg-background text-foreground">
      {children}
    </div>
  );
}

function ReportConversation() {
  const [stopped, setStopped] = useState(true);
  return (
    <CopilotKitProvider runtimeUrl="/api/copilotkit">
      <ChatTranscript
        conversationId="report-review"
        threadId="thread-report-review"
        messages={[
          {
            id: "request-1",
            role: "user",
            content: "When is the planning meeting?",
          },
          {
            id: "reply-1",
            role: "assistant",
            content: "The planning meeting is at 10 on Tuesday.",
          },
          {
            id: "request-2",
            role: "user",
            content: "Can you also check who is attending?",
          },
          ...(stopped
            ? []
            : [
                {
                  id: "reply-2",
                  role: "assistant" as const,
                  content: "Maya and Jordan are attending.",
                },
              ]),
        ]}
        stopped={
          stopped
            ? { message: "The Bot stopped before it finished." }
            : undefined
        }
        onCarryOn={() => setStopped(false)}
      />
    </CopilotKitProvider>
  );
}

/**
 * A long conversation, as a person scrolls back through one: twelve questions and answers, so the
 * reply reported is far above the end the conversation opens at. Framed as the app's conversation
 * route frames one (`useOpensFromHere` around it).
 */
function LongConversation() {
  const opensFromHere = useOpensFromHere();
  const messages = Array.from({ length: 12 }, (_, index) => [
    {
      id: `ask-${index + 1}`,
      role: "user" as const,
      content: `Which supplier is the cheapest for order ${index + 101}?`,
    },
    {
      id: `answer-${index + 1}`,
      role: "assistant" as const,
      content: `For order ${index + 101}, Northwind is the cheapest at $${(index + 4) * 110}, two days faster than Contoso. Fabrikam couldn't quote in time, so it isn't compared.`,
    },
  ]).flat();
  return (
    <div className="contents" onClickCapture={opensFromHere}>
      <CopilotKitProvider runtimeUrl="/api/copilotkit">
        <ChatTranscript
          conversationId="report-long"
          threadId="thread-long-review"
          messages={messages}
        />
      </CopilotKitProvider>
    </div>
  );
}

const root = createRootRoute({ component: Outlet });
const screen = (path: string, draw: () => React.ReactNode) =>
  createRoute({
    getParentRoute: () => root,
    path,
    component: () => <Panel>{draw()}</Panel>,
  });
const router = createRouter({
  routeTree: root.addChildren([
    createRoute({
      getParentRoute: () => root,
      path: "/channel/c_8f2a1d",
      loader: () => {
        throw new Error("The conversation could not be displayed.");
      },
      errorComponent: RouteError,
    }),
    screen("/channel/report-review", () => <ReportConversation />),
    screen("/channel/report-long", () => <LongConversation />),
    // As the app's route reads it: where Report a bug was chosen, and the reply it was under.
    screen("/report-a-bug", () => {
      const search = new URLSearchParams(location.search);
      return (
        <ReportBugPage
          at={search.get("at") ?? undefined}
          from={search.get("from") ?? undefined}
        />
      );
    }),
    screen("/admin/credentials/new", () => <NewCredentialPage />),
  ]),
  history: createBrowserHistory(),
});

// The app's own record of where the person has been, as `router.tsx` starts it.
followHistory(router);

const mount = document.getElementById("root");
if (mount) {
  createRoot(mount).render(
    <QueryClientProvider client={queryClient}>
      <TooltipProvider>
        <Toaster>
          <RouterProvider router={router as never} />
        </Toaster>
      </TooltipProvider>
    </QueryClientProvider>,
  );
}
