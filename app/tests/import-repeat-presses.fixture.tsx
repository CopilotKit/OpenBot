import { QueryClientProvider, useQuery } from "@tanstack/react-query";
import {
  createBrowserHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
  useParams,
} from "@tanstack/react-router";
import { createRoot } from "react-dom/client";
import { BotSwitcher } from "@/components/channels/composer/bot-switcher";
import { MESSAGE_BOX_FRAME } from "@/components/channels/composer/frame";
import { ExportDrop } from "@/components/imports/export-drop";
import { importSource } from "@/components/imports/sources";
import { MemoryPromptSourceSteps } from "@/components/imports/sources/memory-prompt";
import { PageShell } from "@/components/layout/page-shell";
import { TooltipProvider } from "@/components/ui/tooltip";
import { channelKeys } from "@/lib/channels/queries";
import { deploymentKeys } from "@/lib/deployment/queries";
import type { HistorySyncSource } from "@/lib/import-sync/queries";
import { setCurrentOrganization } from "@/lib/organizations/current";
import { queryClient } from "@/query-client";
import { HistorySyncSourcePage } from "@/routes/_authed/admin/history-sync_.$source";
import { Route as ProjectRoute } from "@/routes/_authed/settings/imports_.$importId.projects.$botId";

/**
 * The screens import-repeat-presses-browser.test.tsx presses again and again, as pages of their own
 * for it to bundle and load in a browser:
 *
 * - `/settings/imports/new`: the import screen's drop for a ChatGPT export, which goes on to the
 *   import it started (`/settings/imports/<id>`);
 * - `/memory/import`: Memory, bring it from another assistant, with Add to memory;
 * - `/settings/imports/<id>/projects/<bot>`: a ChatGPT project's paste of the project prompt's answer;
 * - `/admin/history-sync/claude-enterprise`: Admin, Enterprise history, with Connect, Sync now, the
 *   hourly switch and Disconnect;
 * - `/channel/conversation-lisbon`: a conversation's composer, with Continue with.
 *
 * What the server answers comes from the test, as the server answers: each write with an
 * Idempotency-Key made once, a press again with the same key answered with the first answer.
 */
setCurrentOrganization("default");
queryClient.setDefaultOptions({ queries: { retry: false } });
queryClient.setQueryData(deploymentKeys.capabilities(), {
  generativeUi: true,
  selfHostBanner: false,
  localEvaluation: false,
  edition: "team",
} as never);

const CHANNEL = "conversation-lisbon";

/** A conversation's composer, with the Bot switcher where composer.tsx puts it. */
function Composer() {
  const channel = useQuery({
    queryKey: channelKeys.detail(CHANNEL),
    // The conversation as the server has it now (the test's), read again after a change.
    queryFn: async (): Promise<{
      id: string;
      agentIds: string[];
      threadId: string;
    }> =>
      (
        await fetch(`/api/v2/organizations/default/conversations/${CHANNEL}`)
      ).json(),
    staleTime: Number.POSITIVE_INFINITY,
  }).data;
  if (!channel) return null;
  return (
    <div className="flex min-h-svh flex-col justify-end bg-background px-4 pb-24 text-foreground">
      <div className="mx-auto w-full max-w-3xl">
        <form
          className={`flex flex-col px-3 py-3 ${MESSAGE_BOX_FRAME}`}
          data-slot="composer"
        >
          <div className="h-12 text-muted-foreground text-sm">
            What about Sunday?
          </div>
          <div className="mt-2 flex items-center gap-1">
            <BotSwitcher
              botId={channel.agentIds[0] ?? ""}
              channelId={channel.id}
              key={channel.threadId}
            />
          </div>
        </form>
      </div>
    </div>
  );
}

/** Where a screen goes on to, named so the test can see it got there. */
function Landed({ what }: { what: string }) {
  const params = useParams({ strict: false }) as Record<string, string>;
  return (
    <p className="p-6 text-sm" data-landed>
      {what} {Object.values(params).join(" ")}
    </p>
  );
}

const page = (children: React.ReactNode) => (
  <div className="h-svh overflow-auto bg-background text-foreground">
    {children}
  </div>
);

const rootRoute = createRootRoute({ component: () => <Outlet /> });
const settingsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "settings",
  component: () => page(<Outlet />),
});
const adminRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "admin",
  component: () => page(<Outlet />),
});
const chatgpt = importSource("chatgpt");

const router = createRouter({
  history: createBrowserHistory(),
  context: { queryClient },
  routeTree: rootRoute.addChildren([
    settingsRoute.addChildren([
      createRoute({
        getParentRoute: () => settingsRoute,
        path: "/imports/new",
        component: () =>
          chatgpt ? (
            <PageShell title="Import from ChatGPT">
              <ExportDrop source={chatgpt} />
            </PageShell>
          ) : null,
      }),
      createRoute({
        getParentRoute: () => settingsRoute,
        path: "/imports/$importId",
        component: () => <Landed what="Import" />,
      }),
      ProjectRoute.update({
        id: "/imports_/$importId/projects/$botId",
        path: "/imports/$importId/projects/$botId",
        getParentRoute: () => settingsRoute,
      } as never),
      createRoute({
        getParentRoute: () => settingsRoute,
        path: "/",
        component: () => <Landed what="Settings" />,
      }),
    ]),
    adminRoute.addChildren([
      createRoute({
        getParentRoute: () => adminRoute,
        path: "/history-sync/$source",
        component: function Source() {
          const { source } = useParams({ strict: false }) as {
            source: HistorySyncSource;
          };
          return <HistorySyncSourcePage source={source} />;
        },
      }),
      createRoute({
        getParentRoute: () => adminRoute,
        path: "/history-sync",
        component: () => <Landed what="Enterprise history" />,
      }),
    ]),
    createRoute({
      getParentRoute: () => rootRoute,
      path: "/memory/import",
      component: () =>
        page(
          <PageShell title="Bring your memory">
            <MemoryPromptSourceSteps />
          </PageShell>,
        ),
    }),
    createRoute({
      getParentRoute: () => rootRoute,
      path: "/channel/$channelId",
      component: Composer,
    }),
    createRoute({
      getParentRoute: () => rootRoute,
      path: "/bots/$agentId",
      component: () => <Landed what="Bot" />,
    }),
    createRoute({
      getParentRoute: () => rootRoute,
      path: "/skills/$slug",
      component: () => <Landed what="Skill" />,
    }),
  ]),
});

const root = document.getElementById("root");
if (root)
  createRoot(root).render(
    <QueryClientProvider client={queryClient}>
      <TooltipProvider>
        <RouterProvider router={router as never} />
      </TooltipProvider>
    </QueryClientProvider>,
  );
