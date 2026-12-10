import type { Message } from "@ag-ui/core";
import { CopilotKitProvider } from "@copilotkit/react-core/v2";
import { QueryClientProvider } from "@tanstack/react-query";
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
import { ChatTranscript } from "@/components/channels/chat-transcript";
import { ChiefOfStaffActivityScreen } from "@/components/chief-of-staff/activity-screen";
import { ChiefOfStaffInstructionsPage } from "@/components/chief-of-staff/instructions";
import { ChiefOfStaffSettingsPage } from "@/components/chief-of-staff/settings-page";
import { SettingsToolCall } from "@/components/settings-tools/settings-tool-card";
import { TooltipProvider } from "@/components/ui/tooltip";
import { setCurrentOrganization } from "@/lib/organizations/current";
import { queryClient } from "@/query-client";
import {
  BOTS,
  CHIEF_OF_STAFF_CALLS,
  type ChiefOfStaffCall,
  cosApi,
} from "./settings-tool-cards-chief-of-staff.calls";

/**
 * `manage_chief_of_staff`'s cards, for settings-tool-cards-chief-of-staff-layout.test.tsx to load in a
 * browser. Two kinds of page:
 *
 * - `/conversation/reads` and `/conversation/changes`: the app's own transcript given the messages a
 *   turn leaves, the same transcript a conversation draws live and after a reload. A change waiting
 *   on the person is the approval card, from the approvals the test's routes serve.
 * - `/beside`: each read card beside its screen, from the same answers: the Chief of Staff's page
 *   (Schedule, Instructions, Bots it covers, What it closed) and its Instructions page. Side by
 *   side at a laptop's width, one over the other at a phone's.
 *
 * The Chief of Staff's routes and the Bots list are answered here; anything else goes to the test.
 */
setCurrentOrganization("default");
queryClient.setDefaultOptions({
  queries: { retry: false, staleTime: Number.POSITIVE_INFINITY },
});

const passOn = window.fetch.bind(window);
window.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = new URL(
    String(input instanceof Request ? input.url : input),
    location.origin,
  );
  const answered = cosApi(url.pathname);
  if (answered !== undefined) return Response.json(answered);
  if (url.pathname.endsWith("/bots"))
    return Response.json({ bots: BOTS, nextCursor: null });
  return passOn(input, init);
}) as typeof fetch;

function turn(call: ChiefOfStaffCall): Message[] {
  const messages: Message[] = [
    { id: `${call.id}-ask`, role: "user", content: call.ask },
    {
      id: `${call.id}-call`,
      role: "assistant",
      content: "",
      toolCalls: [
        {
          id: call.id,
          type: "function",
          function: {
            name: "mcp__openbot-settings__manage_chief_of_staff",
            arguments: JSON.stringify(call.args),
          },
        },
      ],
    },
  ];
  if (call.result !== undefined)
    messages.push({
      id: `${call.id}-result`,
      role: "tool",
      toolCallId: call.id,
      content: call.result,
    });
  return messages;
}

function Conversation() {
  const { scene } = useParams({ strict: false }) as { scene: string };
  const calls = CHIEF_OF_STAFF_CALLS.filter((call) => call.scene === scene);
  return (
    <main className="flex min-h-svh flex-col bg-background text-foreground">
      <div className="mx-auto w-full max-w-3xl px-4">
        <ChatTranscript
          busy={false}
          messages={calls.flatMap(turn)}
          restoring={false}
        />
      </div>
    </main>
  );
}

const call = (id: string) =>
  CHIEF_OF_STAFF_CALLS.find((each) => each.id === id) as ChiefOfStaffCall;

const PAIRS = [
  {
    part: "page",
    calls: ["call-status", "call-closed"],
    // The Chief of Staff's settings (its Bots and schedule) and their Activity screen (what it closed).
    screen: (
      <>
        <ChiefOfStaffSettingsPage />
        <ChiefOfStaffActivityScreen />
      </>
    ),
  },
  {
    part: "instructions",
    calls: ["call-instructions"],
    screen: <ChiefOfStaffInstructionsPage />,
  },
];

function Beside() {
  return (
    <main className="min-h-screen bg-background p-4 text-foreground">
      <div className="mx-auto flex w-full max-w-6xl flex-col gap-10">
        {PAIRS.map((pair) => (
          <div
            className="grid grid-cols-1 items-start gap-6 lg:grid-cols-2"
            data-pair={pair.part}
            key={pair.part}
          >
            <section aria-label="Conversation" data-side="card">
              {pair.calls.map((id) => (
                <SettingsToolCall
                  args={JSON.stringify(call(id).args)}
                  key={id}
                  name="mcp__openbot-settings__manage_chief_of_staff"
                  result={call(id).result}
                />
              ))}
            </section>
            <section aria-label="Screen" data-side="screen">
              {pair.screen}
            </section>
          </div>
        ))}
      </div>
    </main>
  );
}

const rootRoute = createRootRoute({ component: () => <Outlet /> });
const router = createRouter({
  history: createBrowserHistory(),
  routeTree: rootRoute.addChildren([
    createRoute({
      getParentRoute: () => rootRoute,
      path: "/conversation/$scene",
      component: Conversation,
    }),
    createRoute({
      getParentRoute: () => rootRoute,
      path: "/beside",
      component: Beside,
    }),
  ]),
});

const root = document.getElementById("root");
if (root)
  createRoot(root).render(
    <QueryClientProvider client={queryClient}>
      <CopilotKitProvider runtimeUrl="/api/copilotkit">
        <TooltipProvider>
          <RouterProvider router={router as never} />
        </TooltipProvider>
      </CopilotKitProvider>
    </QueryClientProvider>,
  );
