import { QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { createRoot } from "react-dom/client";
import { SettingsToolCall } from "@/components/settings-tools/settings-tool-card";
import { setCurrentOrganization } from "@/lib/organizations/current";
import { queryClient } from "@/query-client";
import { ACTIVITY_CALLS } from "./settings-tool-cards-proactivity-activity.calls";

/**
 * The cards `get_proactivity_activity` and `raise_held_back_item` draw, as a page of its own for
 * settings-tool-cards-proactivity-activity-layout.test.tsx to bundle and load in a real browser:
 * the looks, the day's looks, an item raised anyway, and a read still running and refused. Each is
 * drawn as the transcript draws it, from the call's name and the result as the server writes it.
 */
setCurrentOrganization("default");
queryClient.setDefaultOptions({
  queries: { retry: false, staleTime: Number.POSITIVE_INFINITY },
});

const PARTS = [
  ...ACTIVITY_CALLS.map((call) => ({
    part: call.id,
    tool: call.tool,
    args: call.args,
    result: call.result,
  })),
  {
    part: "call-running",
    tool: "get_proactivity_activity",
    args: { show: "usage" },
    result: undefined,
  },
  {
    part: "call-refused",
    tool: "raise_held_back_item",
    args: { itemId: "nothing" },
    result: "Refused. That item isn't one your Chief of Staff held back.",
  },
];

function Page() {
  return (
    <main className="min-h-screen bg-background p-4 text-foreground">
      <section
        aria-label="Conversation"
        className="mx-auto flex w-full max-w-3xl flex-col gap-4"
      >
        {PARTS.map((call) => (
          <div data-part={call.part} key={call.part}>
            <SettingsToolCall
              args={JSON.stringify(call.args)}
              name={`mcp__openbot-settings__${call.tool}`}
              {...(call.result === undefined ? {} : { result: call.result })}
            />
          </div>
        ))}
      </section>
    </main>
  );
}

const router = createRouter({
  routeTree: createRootRoute({ component: Page }),
  history: createMemoryHistory({ initialEntries: ["/"] }),
});

const root = document.getElementById("root");
if (root)
  createRoot(root).render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
