import { QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { createRoot } from "react-dom/client";
import { BotSubpage } from "@/components/bot-profile/bot-subpage";
import { BotBrowserSignIns } from "@/components/bot-profile/browser-sign-ins";
import { BotComputerState } from "@/components/bot-profile/computer-state";
import { ComputersPage } from "@/components/manage/computers-page";
import { Toaster } from "@/components/ui/toast";
import { TooltipProvider } from "@/components/ui/tooltip";
import { WindowsComputerChoice } from "@/components/windows-computer/windows-computer-choice";
import { getGetBotResponseMock } from "@/lib/api/generated/bots/bots.msw";
import { setCurrentOrganization } from "@/lib/organizations/current";
import { queryClient } from "@/query-client";

/**
 * A Bot's Computer page with the sites the person signed its browser in to, as a page of its own for
 * bot-browser-sign-ins-layout.test.tsx to bundle and load in a browser. The page is the real one, in
 * the frame a Bot's page draws (`BotSubpage`), for a member of the organization (Sam's case), and
 * what the server answers is answered here.
 *
 * `?scene=list|empty|refused|before`, `?theme=dark`. `before` is the page as it was without the
 * Signed in section, for comparing. `refused` refuses Sign out.
 */
const query = new URLSearchParams(location.search);
const scene = query.get("scene") ?? "list";
if (query.get("theme") === "dark")
  document.documentElement.classList.add("dark");

setCurrentOrganization("default");
queryClient.setDefaultOptions({ queries: { retry: false } });

const BOT = "research-bot";
const ORGANIZATION = "/api/v2/organizations/default";
const SIGN_INS = `${ORGANIZATION}/computers/${BOT}/browser/sign-ins`;
const year = new Date().getFullYear();

let signIns =
  scene === "empty"
    ? []
    : [
        {
          site: "https://app-na2.hubspot.com",
          signedInAt: `${year}-12-08T16:20:00Z`,
        },
        {
          site: "https://analytics.northwind-intranet.example.com",
          signedInAt: `${year}-12-03T10:05:00Z`,
        },
        {
          site: "https://www.notion.so",
          signedInAt: `${year - 1}-11-28T09:00:00Z`,
        },
      ];

const bot = {
  ...getGetBotResponseMock().bot,
  id: BOT,
  name: "Research Bot",
  mine: false,
  canManage: false,
  hidden: false,
  isolated: false,
};

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: {
      "content-type":
        status >= 400 ? "application/problem+json" : "application/json",
    },
  });

globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = new URL(String(input), location.origin);
  const path = url.pathname;
  const method = (init?.method ?? "GET").toUpperCase();
  if (path === `${ORGANIZATION}/deployment`)
    return json({
      generativeUi: true,
      selfHostBanner: false,
      localEvaluation: false,
      edition: "team",
      hostedSignIn: true,
      botComputers: true,
      botBrowserSignIns: scene !== "before",
    });
  if (path === `${ORGANIZATION}/people/me`)
    return json({
      person: {
        id: "sam",
        email: "sam@example.com",
        name: "Sam Ortiz",
        image: null,
        role: "member",
        needsName: false,
        onboarding: null,
        providers: [],
        lastSignedInAt: null,
        revoked: false,
        configuredAdmin: false,
      },
      openbotVersion: null,
    });
  if (path === `${ORGANIZATION}/bots/${BOT}`) return json({ bot });
  if (path === `${ORGANIZATION}/bots`)
    return json({ bots: [bot], nextCursor: null });
  if (path === `${ORGANIZATION}/people/me/host-access`)
    return json({ connected: false, desktop: false, grants: [], pending: [] });
  if (path === `${ORGANIZATION}/computers/${BOT}`)
    return json({ botId: BOT, state: "absent" });
  if (path === SIGN_INS && method === "GET") return json({ signIns });
  if (path === `${SIGN_INS}/sign-out` && method === "POST") {
    if (scene === "refused")
      return json(
        {
          type: "about:blank",
          title: "Service Unavailable",
          status: 502,
          detail: "This Bot's computer isn't answering. Try again in a moment.",
        },
        502,
      );
    const { site } = JSON.parse(String(init?.body)) as { site: string };
    signIns = signIns.filter((signIn) => signIn.site !== site);
    return json({ signIns });
  }
  return json({ detail: "Not here." }, 404);
}) as typeof fetch;

const rootRoute = createRootRoute({
  component: () => (
    <div className="flex h-svh flex-col overflow-auto bg-background text-foreground">
      <BotSubpage
        agentId={BOT}
        description="Choose the folders this Bot can read on this computer, and manage its browser."
        title="Computer"
      >
        {(agent) => (
          <>
            <BotComputerState agentId={agent.id} />
            <WindowsComputerChoice agentId={agent.id} />
            {scene === "before" ? null : (
              <BotBrowserSignIns agentId={agent.id} />
            )}
            <ComputersPage agentId={agent.id} />
          </>
        )}
      </BotSubpage>
    </div>
  ),
});
const router = createRouter({
  routeTree: rootRoute,
  history: createMemoryHistory({ initialEntries: ["/"] }),
});

const root = document.getElementById("root");
if (root)
  createRoot(root).render(
    <QueryClientProvider client={queryClient}>
      <TooltipProvider>
        <Toaster>
          <RouterProvider router={router} />
        </Toaster>
      </TooltipProvider>
    </QueryClientProvider>,
  );
