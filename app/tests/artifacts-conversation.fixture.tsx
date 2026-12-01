import { server } from "./artifacts-browser";
import { QueryClientProvider } from "@tanstack/react-query";
import {
  createBrowserHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
} from "@tanstack/react-router";
import { createRoot } from "react-dom/client";
import { z } from "zod";
import { AppSidebar } from "@/components/app-sidebar/app-sidebar";
import { ArtifactCard } from "@/components/artifacts/artifact-card";
import {
  ARTIFACT_PANEL_WIDTH,
  ArtifactPanelViewer,
  artifactPanelSearch,
} from "@/components/artifacts/artifact-panel";
import { ArtifactPanelTitle } from "@/components/artifacts/viewer/artifact-viewer";
import { DetailPanel } from "@/components/layout/detail-panel";
import { SidebarShell } from "@/components/layout/sidebar-shell";
import { SidebarToggle } from "@/components/layout/sidebar-toggle";
import { ThemeProvider } from "@/components/theme-provider";
import { Bubble, BubbleContent } from "@/components/ui/bubble";
import { SidebarInset } from "@/components/ui/sidebar";
import { Toaster } from "@/components/ui/toast";
import { TooltipProvider } from "@/components/ui/tooltip";
import { artifactSnapshotOf } from "@/lib/artifacts/card";
import { BotMarkdown } from "@/lib/markdown";
import { setCurrentOrganization } from "@/lib/organizations/current";
import { queryClient } from "@/query-client";
import {
  ARTIFACTS_HOST,
  DASHBOARD_ID,
  DECK_ID,
  DIAGRAM_ID,
  PAGE_ID,
  PAGE_LATER_ID,
  PAGE_MAKING_ID,
  PLAN_ID,
  SHEET_ID,
} from "./artifacts-api";

/**
 * A conversation in the app's frame where a Bot made and changed artifacts, for
 * artifacts-screens.test.tsx to bundle and load in a real browser: the real sidebar, each artifact
 * tool's answer drawn as the real `ArtifactCard` (from the answer alone, `artifactSnapshotOf`, as the
 * conversation draws it on a reload), and the real detail panel and viewer they open, wired to the
 * address as the conversation route wires them (`artifactPanelSearch`). Only the transcript around
 * the cards is a stand-in: the conversation itself is CopilotKit's, which these screens don't touch.
 */
setCurrentOrganization("default");
void server;

const ref = (id: string, title: string, kind: string, version: number) => ({
  id,
  title,
  kind,
  version,
  url: `${ARTIFACTS_HOST}/${id}`,
  visibility: "private",
});

/** What the artifact tools answered in this conversation, in order, with the call's arguments. */
const ANSWERS: { args: unknown; result: string }[] = [
  {
    args: { kind: "document", title: "Q3 launch plan" },
    result: JSON.stringify({
      ok: true,
      artifact: ref(PLAN_ID, "Q3 launch plan", "document", 1),
    }),
  },
  {
    args: { id: PLAN_ID, if_version: 1, note: "Added the risks" },
    result: JSON.stringify({
      ok: true,
      artifact: ref(PLAN_ID, "Q3 launch plan", "document", 2),
    }),
  },
  {
    args: { kind: "dashboard", title: "Pipeline dashboard" },
    result: JSON.stringify({
      ok: true,
      artifact: ref(DASHBOARD_ID, "Pipeline dashboard", "dashboard", 1),
    }),
  },
  {
    args: { kind: "page", title: "Pricing calculator" },
    result: JSON.stringify({
      ok: true,
      artifact: ref(PAGE_ID, "Pricing calculator", "page", 1),
    }),
  },
  {
    args: { kind: "slides", title: "Board update, November" },
    result: JSON.stringify({
      ok: true,
      artifact: ref(DECK_ID, "Board update, November", "slides", 1),
    }),
  },
  {
    args: { kind: "sheet", title: "Hiring tracker" },
    result: JSON.stringify({
      ok: true,
      artifact: ref(SHEET_ID, "Hiring tracker", "sheet", 1),
    }),
  },
  {
    args: { kind: "diagram", title: "Signup flow" },
    result: JSON.stringify({
      ok: true,
      artifact: ref(DIAGRAM_ID, "Signup flow", "diagram", 1),
    }),
  },
  {
    args: { kind: "page", title: "Mortgage calculator" },
    result: JSON.stringify({
      ok: true,
      artifact: ref(PAGE_MAKING_ID, "Mortgage calculator", "page", 1),
    }),
  },
  {
    args: { kind: "page", title: "Launch countdown" },
    result: JSON.stringify({
      ok: true,
      artifact: ref(PAGE_LATER_ID, "Launch countdown", "page", 1),
    }),
  },
];

function Card({ index }: { index: number }) {
  const answer = ANSWERS[index];
  const snapshot = answer
    ? artifactSnapshotOf(answer.result, answer.args)
    : null;
  return snapshot ? <ArtifactCard artifact={snapshot} /> : null;
}

function BotSays({ children }: { children: string }) {
  return (
    <div className="text-sm leading-relaxed">
      <BotMarkdown>{children}</BotMarkdown>
    </div>
  );
}

function YouSay({ children }: { children: string }) {
  return (
    <Bubble align="end" variant="secondary">
      <BubbleContent>{children}</BubbleContent>
    </Bubble>
  );
}

const rootRoute = createRootRoute({
  component: () => (
    <ThemeProvider>
      <TooltipProvider>
        <Outlet />
        <Toaster />
      </TooltipProvider>
    </ThemeProvider>
  ),
});

const appRoute = createRoute({
  getParentRoute: () => rootRoute,
  id: "app-frame",
  component: () => (
    <SidebarShell className="h-svh overflow-hidden">
      <AppSidebar />
      <SidebarInset className="min-h-0 overflow-hidden">
        <Outlet />
      </SidebarInset>
    </SidebarShell>
  ),
});

const conversationRoute = createRoute({
  getParentRoute: () => appRoute,
  path: "/channel/$channelId",
  validateSearch: z.object(artifactPanelSearch),
  component: Conversation,
});

function Conversation() {
  const { artifact, artifactVersion } = conversationRoute.useSearch();
  const navigate = conversationRoute.useNavigate();
  return (
    <DetailPanel
      detail={
        artifact ? (
          <ArtifactPanelViewer
            artifactId={artifact}
            onVersionChange={(next) =>
              void navigate({
                replace: true,
                search: (previous) => ({ ...previous, artifactVersion: next }),
              })
            }
            version={artifactVersion}
          />
        ) : null
      }
      detailWidth={ARTIFACT_PANEL_WIDTH}
      onClose={() =>
        void navigate({
          search: (previous) => ({
            ...previous,
            artifact: undefined,
            artifactVersion: undefined,
          }),
        })
      }
      open={artifact !== undefined}
      title={
        artifact ? <ArtifactPanelTitle artifactId={artifact} /> : undefined
      }
    >
      <div className="flex h-full min-h-0 flex-col">
        <div
          className="sticky top-0 flex min-h-12 items-center gap-1.5 border-border border-b px-3 py-2"
          data-slot="conversation-header"
        >
          <SidebarToggle />
          <span className="min-w-0 truncate text-sm tracking-tight">
            Q3 launch
          </span>
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto">
          <div className="mx-auto flex w-full max-w-3xl flex-col gap-4 px-4 py-6">
            <YouSay>Draft the Q3 launch plan as a document I can share.</YouSay>
            <BotSays>Here's a first draft of the launch plan.</BotSays>
            <Card index={0} />
            <YouSay>Add the risks.</YouSay>
            <BotSays>I added a risks section.</BotSays>
            <Card index={1} />
            <YouSay>
              Make a dashboard of the pipeline, and a pricing calculator.
            </YouSay>
            <BotSays>Both are ready.</BotSays>
            <Card index={2} />
            <Card index={3} />
            <YouSay>
              Now the board deck, the hiring tracker and the signup flow.
            </YouSay>
            <BotSays>Here they are.</BotSays>
            <Card index={4} />
            <Card index={5} />
            <Card index={6} />
            <YouSay>And a mortgage calculator, and a launch countdown.</YouSay>
            <BotSays>Both pages are built.</BotSays>
            <Card index={7} />
            <Card index={8} />
          </div>
        </div>
      </div>
    </DetailPanel>
  );
}

const fullScreenRoute = createRoute({
  getParentRoute: () => appRoute,
  path: "/artifacts/$artifactId",
  component: () => null,
});

const router = createRouter({
  history: createBrowserHistory(),
  routeTree: rootRoute.addChildren([
    appRoute.addChildren([conversationRoute, fullScreenRoute]),
  ]),
});

const root = document.getElementById("root");
if (root)
  createRoot(root).render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router as never} />
    </QueryClientProvider>,
  );
