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
import { SkillsSections } from "@/components/bot-profile/access";
import { BotSubpage } from "@/components/bot-profile/bot-subpage";
import { SetupSections } from "@/components/bot-profile/setup";
import { TooltipProvider } from "@/components/ui/tooltip";
import type { AgentProfile } from "@/lib/agents/queries";
import { deploymentKeys } from "@/lib/deployment/queries";
import { setCurrentOrganization } from "@/lib/organizations/current";
import { queryClient } from "@/query-client";

/**
 * The New Bot sheet with its templates, for bot-template-layout.test.tsx to bundle and load in a
 * browser, and the Bot it makes. The server's answers come from a fetch here, as the API gives them:
 * a create keeps the Bot it was sent, a skill saved and granted is kept, and the person has one data
 * app to give. When the Bot is made, the page goes to its Setup, as the app goes to the new Bot;
 * `/bots/<id>/skills` draws its Skills.
 */
setCurrentOrganization("default");
queryClient.setDefaultOptions({
  queries: { retry: false, staleTime: Number.POSITIVE_INFINITY },
});
queryClient.setQueryData(deploymentKeys.capabilities(), {
  generativeUi: true,
  selfHostBanner: false,
  localEvaluation: false,
  edition: "team",
  builtInBots: true,
  isolatedBots: false,
});

const ORGANIZATION = "/api/v2/organizations/default";
const BOT_ID = "agent_new";
let bot: AgentProfile | undefined;
type SavedSkill = {
  slug: string;
  title: string;
  summary: string;
  instructions: string;
  tools: string[];
  ownerId: string | null;
  botIds: string[];
  usableOnYourBots: boolean;
};
const skills: SavedSkill[] = [];

window.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const path = new URL(String(input), location.origin).pathname;
  const method = init?.method ?? "GET";
  const body = init?.body ? JSON.parse(String(init.body)) : undefined;
  if (path === `${ORGANIZATION}/bots` && method === "POST") {
    bot = {
      assignedToMe: false,
      runsOnOpenBotModel: true,
      keyFromOpenBot: true,
      id: BOT_ID,
      name: body.name,
      title: body.title,
      roleDescription: body.roleDescription,
      avatarSeed: BOT_ID,
      visibility: body.visibility,
      endpoint: null,
      builtIn: true,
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
      framework: "OpenBot",
    };
    return Response.json({ bot }, { status: 201 });
  }
  if (path === `${ORGANIZATION}/bots/${BOT_ID}` && bot)
    return Response.json({ bot });
  if (path === `${ORGANIZATION}/skills` && method === "GET")
    return Response.json({ skills, nextCursor: null });
  if (path.startsWith(`${ORGANIZATION}/skills/`) && method === "PUT") {
    const slug = decodeURIComponent(path.split("/").pop() ?? "");
    const skill: SavedSkill = {
      slug,
      title: body.title,
      summary: body.summary,
      instructions: body.instructions,
      tools: body.tools,
      ownerId: "usr_me",
      botIds: [],
      usableOnYourBots: true,
    };
    skills.push(skill);
    return Response.json(skill);
  }
  const grant = /\/bots\/([^/]+)\/grants\/([^/]+)$/.exec(path);
  if (grant && method === "PUT") {
    const slug = decodeURIComponent(grant[2] ?? "").replace(/^skill:/, "");
    const skill = skills.find((each) => each.slug === slug);
    skill?.botIds.push(BOT_ID);
    return Response.json({
      id: `skill:${slug}`,
      kind: "skill",
      ref: slug,
      action: null,
      skill: {
        slug,
        title: skill?.title ?? slug,
        summary: skill?.summary ?? "",
      },
    });
  }
  if (path === `${ORGANIZATION}/bots/${BOT_ID}/grants`)
    return Response.json({
      grants: skills
        .filter((skill) => skill.botIds.includes(BOT_ID))
        .map((skill) => ({
          id: `skill:${skill.slug}`,
          kind: "skill",
          ref: skill.slug,
          action: null,
          skill: {
            slug: skill.slug,
            title: skill.title,
            summary: skill.summary,
          },
        })),
      nextCursor: null,
    });
  if (path.endsWith("/apps/sales-data/give") && method === "POST")
    return Response.json({ given: [] });
  if (path === "/api/v2/people/me/capabilities")
    return Response.json({
      capabilities: { isolatedComputers: true },
      enforced: true,
    });
  if (path.endsWith("/giveable-apps"))
    return Response.json({
      apps: [
        {
          id: "sales-data",
          title: "Sales data",
          logo: null,
          account: "personal",
        },
      ],
      nextCursor: null,
    });
  return Response.json({ detail: "not served" }, { status: 404 });
}) as typeof fetch;

const rootRoute = createRootRoute();
const page = (children: React.ReactNode) => (
  <div className="h-svh overflow-auto bg-background text-foreground">
    {children}
  </div>
);
const setupRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/bots/$agentId/setup",
  component: () =>
    page(
      <BotSubpage
        agentId={BOT_ID}
        description="Edit this Bot’s name, instructions and model."
        title="Setup"
      >
        {(agent) => <SetupSections agent={agent} />}
      </BotSubpage>,
    ),
});
const skillsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/bots/$agentId/skills",
  component: () =>
    page(
      <BotSubpage
        agentId={BOT_ID}
        description="Choose which of your skills this Bot has. Type / and a skill's name to give it that instruction."
        title="Skills"
      >
        {(agent) => <SkillsSections agent={agent} />}
      </BotSubpage>,
    ),
});
const newBotRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/",
  component: () => (
    <NewBotSheet
      onClose={() => {}}
      onCreated={(id) =>
        void router.navigate({
          to: "/bots/$agentId/setup",
          params: { agentId: id },
        })
      }
      open
    />
  ),
});
const router = createRouter({
  routeTree: rootRoute.addChildren([newBotRoute, setupRoute, skillsRoute]),
  history: createMemoryHistory({ initialEntries: ["/"] }),
});
// For the test, to open the new Bot's Skills once it is made.
(window as unknown as { openSkills: () => void }).openSkills = () =>
  void router.navigate({
    to: "/bots/$agentId/skills",
    params: { agentId: BOT_ID },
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
