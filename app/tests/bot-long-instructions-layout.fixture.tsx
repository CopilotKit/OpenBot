import { botTemplate } from "@openbot/shared/bot-templates";
import { QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { createRoot } from "react-dom/client";
import { NewBotSheet } from "@/components/agents/new-bot-sheet";
import { BotSubpage } from "@/components/bot-profile/bot-subpage";
import { SetupSections } from "@/components/bot-profile/setup";
import { BotSetupFieldPage } from "@/components/bot-profile/setup-fields";
import { TooltipProvider } from "@/components/ui/tooltip";
import type { AgentProfile } from "@/lib/agents/queries";
import { deploymentKeys } from "@/lib/deployment/queries";
import { setCurrentOrganization } from "@/lib/organizations/current";
import { queryClient } from "@/query-client";

/**
 * A Bot whose instructions run to the most they take, 5000 characters, for
 * bot-long-instructions-layout.test.tsx to bundle and load in a browser. `?screen=new-bot` opens
 * the New Bot sheet; anything else, the Bot's Setup page, whose fields are edited in place. The server's answers come from a fetch
 * here, as the API gives them, and a change is kept and read back.
 *
 * For the New Bot sheet, `&template=<id>` opens it filled in from that template, as Use template on
 * a template's details does, and `&builtin=0` is a deployment where an admin hasn't enabled Bots that
 * run here, so every new Bot is a custom agent (new-bot-pinned-header-layout.test.tsx).
 */
const search = new URLSearchParams(location.search);
setCurrentOrganization("default");
queryClient.setDefaultOptions({
  queries: { retry: false, staleTime: Number.POSITIVE_INFINITY },
});
queryClient.setQueryData(deploymentKeys.capabilities(), {
  generativeUi: true,
  selfHostBanner: false,
  localEvaluation: false,
  edition: "team",
  builtInBots: search.get("builtin") !== "0",
  isolatedBots: false,
});

/** Instructions as a person writes them: sentences and paragraphs, 5000 characters in all. */
const LONG_INSTRUCTIONS = (() => {
  const paragraph =
    "Review every expense report the day it arrives. Check each receipt against the policy, flag anything over the limit, and ask the submitter for a missing receipt before you approve. ";
  let text = "";
  while (text.length < 5000) text += `${paragraph.repeat(3).trim()}\n\n`;
  return text.slice(0, 5000);
})();

let bot: AgentProfile = {
  assignedToMe: false,
  runsOnOpenBotModel: true,
  keyFromOpenBot: false,
  id: "expense-review",
  name: "Expense Review",
  title: "Finance operations",
  roleDescription: LONG_INSTRUCTIONS,
  avatarSeed: "expense-review",
  visibility: "private",
  endpoint: null,
  builtIn: false,
  hasAuth: false,
  hasCallbackToken: false,
  isolated: false,
  isolationActive: false,
  isolationOffReason: null,
  hidden: false,
  pinned: false,
  systemOwned: false,
  canManage: true,
  mine: true,
};

const BOTS_PATH = "/api/v2/organizations/default/bots";
const BOT_PATH = `${BOTS_PATH}/expense-review`;

window.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const path = new URL(String(input), location.origin).pathname;
  if (path === BOT_PATH && init?.method === "PATCH") {
    const body = JSON.parse(String(init.body));
    bot = { ...bot, name: body.name, roleDescription: body.roleDescription };
    return Response.json({ bot });
  }
  if (path === BOT_PATH) return Response.json({ bot });
  // A new Bot is made as the API makes it, under its own id.
  if (path === BOTS_PATH && init?.method === "POST") {
    const body = JSON.parse(String(init.body));
    return Response.json(
      {
        bot: {
          ...bot,
          ...body,
          id: "new-bot",
          endpoint: body.endpoint ?? null,
        },
      },
      { status: 201 },
    );
  }
  // An address this deployment can't reach: a failed test is an answer, said in the server's words.
  if (path === `${BOTS_PATH}/test-connection`)
    return Response.json({
      ok: false,
      reason:
        "Couldn't reach an agent at that address. Check that it's running and that OpenBot can reach it.",
    });
  if (path === "/api/v2/people/me/capabilities")
    return Response.json({
      capabilities: { isolatedComputers: true },
      enforced: true,
    });
  if (path.endsWith("/giveable-apps"))
    return Response.json({ apps: [], nextCursor: null });
  return Response.json({ detail: "not served" }, { status: 404 });
}) as typeof fetch;

const newBot = search.get("screen") === "new-bot";
const template = botTemplate(search.get("template") ?? "");
const rootRoute = createRootRoute();
const setupRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/bots/$agentId/setup",
  component: () => (
    <div className="h-svh overflow-auto bg-background text-foreground">
      <BotSubpage
        agentId="expense-review"
        description="Edit this Bot’s name, instructions and model."
        title="Setup"
      >
        {(agent) => <SetupSections agent={agent} />}
      </BotSubpage>
    </div>
  ),
});
// A row's own screen, as the app's `bots.$agentId.setup_.$field.tsx` draws it.
const fieldRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/bots/$agentId/setup/$field",
  component: function FieldScreen() {
    const { agentId, field } = fieldRoute.useParams();
    return (
      <div className="h-svh overflow-auto bg-background text-foreground">
        <BotSetupFieldPage agentId={agentId} slug={field} />
      </div>
    );
  },
});
const newBotRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/",
  component: () => (
    <NewBotSheet
      onClose={() => {}}
      onCreated={() => {}}
      open
      template={template}
    />
  ),
});
const router = createRouter({
  routeTree: rootRoute.addChildren([newBotRoute, setupRoute, fieldRoute]),
  history: createMemoryHistory({
    initialEntries: [newBot ? "/" : "/bots/expense-review/setup"],
  }),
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
