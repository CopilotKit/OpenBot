/**
 * Report a bug, Your bug reports and Admin's Bug reports, in a real browser, with this page playing
 * the server to the API spec (api/openapi/bug-reports.yaml). Beside them, two screens that were
 * already there, drawn the same way, to hold the new ones against: adding a credential (a form on a
 * screen of its own) and Admin's Vault (a list of rows).
 *
 * `?theme=dark` draws it dark. The path picks the screen.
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
import { ReportDetailPage } from "@/components/bug-reports/report-detail-page";
import { ReportListPage } from "@/components/bug-reports/report-list-page";
import { ChatTranscript } from "@/components/channels/chat-transcript";
import { RouteError } from "@/components/layout/route-error";
import { CredentialsPage } from "@/components/manage/credentials-page";
import { NewCredentialPage } from "@/components/manage/new-credential-page";
import { TooltipProvider } from "@/components/ui/tooltip";
import type { BugReport } from "@/lib/api/generated/model";
import { deploymentKeys } from "@/lib/deployment/queries";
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

const REPORTER = {
  id: "person_1",
  name: "Maya Chen",
  email: "maya@northwind.test",
};

const REPORTS_HELD: BugReport[] = [
  {
    id: "bug_14",
    number: 14,
    status: "received",
    whatHappened:
      "The routine I set for Monday mornings didn't run this week.\nIt said it was scheduled.",
    expected: "A summary in my inbox at 9.",
    pageUrl: "/routines",
    reporter: REPORTER,
    attachments: [],
    createdAt: "2026-12-02T09:10:00.000Z",
    updatedAt: "2026-12-02T09:10:00.000Z",
  },
  {
    id: "bug_12",
    number: 12,
    status: "looked-at",
    whatHappened:
      "My Bot stopped halfway through drafting the email to the Northwind team, and nothing happened after that.\nThe conversation still said it was working.",
    expected: "The whole email, ready for me to send.",
    pageUrl: "/channel/c_8f2a1d",
    reporter: REPORTER,
    attachments: [
      {
        id: "file_1",
        name: "conversation-stuck.png",
        contentType: "image/png",
        bytes: 482_304,
        url: `${REPORTS}/bug_12/attachments/file_1`,
      },
      {
        id: "file_2",
        name: "openbot-troubleshooting.log",
        contentType: "text/plain",
        bytes: 18_944,
        url: `${REPORTS}/bug_12/attachments/file_2`,
      },
    ],
    createdAt: "2026-11-28T15:42:00.000Z",
    updatedAt: "2026-11-29T10:00:00.000Z",
  },
  {
    id: "bug_9",
    number: 9,
    status: "fixed",
    whatHappened: "Connecting Notion sent me back to a blank page.",
    expected: null,
    pageUrl: "/connections/notion",
    reporter: { id: "person_2", name: "Priya Raman", email: null },
    attachments: [],
    createdAt: "2026-11-20T11:05:00.000Z",
    updatedAt: "2026-11-25T08:00:00.000Z",
  },
  {
    id: "bug_4",
    number: 4,
    status: "closed",
    whatHappened: "The sidebar flickered when I switched organizations.",
    expected: null,
    pageUrl: "/",
    reporter: REPORTER,
    attachments: [],
    createdAt: "2026-11-11T16:30:00.000Z",
    updatedAt: "2026-11-12T09:00:00.000Z",
  },
];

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
    const number = REPORTS_HELD[0].number + 1;
    const saved: BugReport = {
      id: `bug_${number}`,
      number,
      status: "received",
      whatHappened: String(form.get("whatHappened")),
      expected: form.get("expected") ? String(form.get("expected")) : null,
      pageUrl: form.get("pageUrl") ? String(form.get("pageUrl")) : null,
      reporter: REPORTER,
      attachments: files.map((file, index) => ({
        id: `file_${index}`,
        name: file.name,
        contentType: file.type,
        bytes: file.size,
        url: `${REPORTS}/bug_${number}/attachments/file_${index}`,
      })),
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };
    REPORTS_HELD.unshift(saved);
    return Response.json(saved, { status: 201 });
  }
  if (path === REPORTS) {
    const everyone = url.searchParams.get("scope") === "organization";
    return Response.json({
      bugReports: everyone
        ? REPORTS_HELD
        : REPORTS_HELD.filter((one) => one.reporter.id === REPORTER.id),
      nextCursor: null,
    });
  }
  const one = REPORTS_HELD.find((report) => path === `${REPORTS}/${report.id}`);
  if (one) return Response.json(one);
  if (path === "/api/v2/organizations/default/credentials")
    return Response.json({
      credentials: [
        {
          id: "cred_1",
          kind: "model",
          provider: "anthropic",
          keyId: "anthropic-api-key",
          metadata: {},
          revokedAt: null,
          createdAt: "2026-11-14T09:00:00.000Z",
        },
        {
          id: "cred_2",
          kind: "connector",
          provider: "GitHub",
          keyId: "production",
          metadata: {},
          revokedAt: null,
          createdAt: "2026-11-20T09:00:00.000Z",
        },
      ],
      nextCursor: null,
    });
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
});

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
    screen("/report-a-bug", () => (
      <ReportBugPage
        from={
          new URLSearchParams(location.search).get("from") ??
          "/channel/c_8f2a1d"
        }
      />
    )),
    screen("/bug-reports", () => <ReportListPage scope="mine" />),
    screen("/bug-reports/$reportId", () => (
      <ReportDetailPage
        reportId={location.pathname.split("/").pop() ?? ""}
        scope="mine"
      />
    )),
    screen("/admin/bug-reports", () => <ReportListPage scope="organization" />),
    screen("/admin/bug-reports/$reportId", () => (
      <ReportDetailPage
        reportId={location.pathname.split("/").pop() ?? ""}
        scope="organization"
      />
    )),
    screen("/admin/credentials", () => <CredentialsPage />),
    screen("/admin/credentials/new", () => <NewCredentialPage />),
  ]),
  history: createBrowserHistory(),
});

const mount = document.getElementById("root");
if (mount) {
  createRoot(mount).render(
    <QueryClientProvider client={queryClient}>
      <TooltipProvider>
        <RouterProvider router={router as never} />
      </TooltipProvider>
    </QueryClientProvider>,
  );
}
