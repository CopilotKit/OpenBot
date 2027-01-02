import { QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { useState } from "react";
import { createRoot } from "react-dom/client";
import { DeleteConversationDialog } from "@/components/channels/delete-conversation-dialog";
import { LeaveConversationDialog } from "@/components/shared-conversation/leave-conversation";
import { PeopleContextLine } from "@/components/shared-conversation/people-context-line";
import { SharedPeoplePanel } from "@/components/shared-conversation/people-panel";
import { StartGroupDialog } from "@/components/shared-conversation/start-group-dialog";
import {
  deploymentKeys,
  sharedConversationsQueryOptions,
} from "@/lib/deployment/queries";
import { setCurrentOrganization } from "@/lib/organizations/current";
import { queryClient } from "@/query-client";
import { ME_PATH, meResponse } from "./accounts-api";
import { answerBotsList } from "./bots-api";
import { answerGroupRead } from "./conversations-api";
import {
  MEMBERS_PATH,
  membersResponse,
  organizationMember,
} from "./organizations-api";

/**
 * Who is in a shared conversation, in the new design, as a page of its own for
 * shared-people-panel-layout.test.tsx to bundle and load in a browser: the "N people · M Bots" line
 * over a transcript, and the People panel beside it, as the side panel holds it. The owner is
 * looking, with a long name, someone added before they signed in, and two Bots. The server's answers
 * come from a fetch here, as the API gives them.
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
});
queryClient.setQueryData(sharedConversationsQueryOptions().queryKey, {
  offered: true,
  start: true,
});

const CHANNEL = "conv-launch";
/** `?kind=group`: a plain group's People in this group, which takes a Bot from Add a Bot. */
const GROUP = new URLSearchParams(location.search).get("kind") === "group";
const NAMES: Record<string, string> = {
  atlas: "Atlas",
  scout: "Scout",
  quill: "Quill",
};
let botIds = ["atlas", "scout"];
let people = [
  {
    userId: "priya",
    email: "priya@acme.test",
    name: "Priya Raman",
    creator: true,
  },
  {
    userId: "sam",
    email: "samantha.ortiz-villanueva@acme-freight-logistics.example",
    name: "Samantha Ortiz-Villanueva",
    creator: false,
  },
  {
    userId: "marcus",
    email: "marcus@acme.test",
    name: "Marcus Lee",
    creator: false,
  },
  {
    userId: "pending-lena",
    email: "lena.koch@acme.test",
    name: "lena.koch@acme.test",
    creator: false,
    status: "pending",
  },
];

window.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = new URL(String(input), location.origin);
  // Handing it over, as the server does: the person named owns it now.
  if (init?.method === "PUT" && url.pathname.endsWith("/owner")) {
    const { personId } = JSON.parse(String(init.body)) as { personId: string };
    people = people.map((one) => ({
      ...one,
      creator: one.userId === personId,
    }));
    return Response.json({ personId });
  }
  // Adding a Bot, as the server answers addConversationBot: 201 with its id.
  if (init?.method === "POST" && url.pathname.endsWith("/bots")) {
    const { botId } = JSON.parse(String(init.body)) as { botId: string };
    if (!botIds.includes(botId)) botIds = [...botIds, botId];
    return Response.json({ botId }, { status: 201 });
  }
  if (url.pathname === ME_PATH)
    return meResponse({
      user: { id: "priya", role: "user", email: "priya@acme.test" },
    });
  if (url.pathname === MEMBERS_PATH)
    return membersResponse(String(input), [
      organizationMember("Dana Whitfield", "dana@acme.test", "member", {
        id: "dana",
      }),
      organizationMember("Marcus Lee", "marcus@acme.test", "member", {
        id: "marcus",
      }),
      organizationMember("Noor Haddad", "noor@acme.test", "member", {
        id: "noor",
      }),
    ]);
  const bots = answerBotsList(url, init, {
    visible: [
      { id: "atlas", name: "Atlas", avatarSeed: "atlas", mine: true },
      { id: "scout", name: "Scout", avatarSeed: "scout", mine: true },
      { id: "quill", name: "Quill", avatarSeed: "quill", mine: true },
    ],
  });
  if (bots) return bots;
  const read = answerGroupRead(url, init, CHANNEL, {
    bots: botIds.map((id) => ({ id, name: NAMES[id] ?? id })),
    // A plain group has nobody pending: only people of the organization are added to one.
    people: GROUP ? people.filter((one) => !("status" in one)) : people,
    messages: [],
  });
  if (read) return read;
  return Response.json({ detail: "not served" }, { status: 404 });
}) as typeof fetch;

/**
 * What other screens open over a shared conversation, each behind a plain button: Start a group
 * (a one-Bot chat's Add people), and a row's Leave conversation and Delete, which takes only the
 * owner out of a shared conversation.
 */
function Openers() {
  const [open, setOpen] = useState<"start" | "leave" | "delete" | null>(null);
  const shut = (next: boolean) => (next ? undefined : setOpen(null));
  return (
    <div className="flex flex-wrap gap-2 p-2">
      <button onClick={() => setOpen("start")} type="button">
        Start a group
      </button>
      <button onClick={() => setOpen("leave")} type="button">
        Leave conversation
      </button>
      <button onClick={() => setOpen("delete")} type="button">
        Delete group
      </button>
      <StartGroupDialog
        bot={{ id: "atlas", name: "Atlas" }}
        onOpenChange={shut}
        open={open === "start"}
      />
      <LeaveConversationDialog
        channelId={CHANNEL}
        onOpenChange={shut}
        open={open === "leave"}
        title="Launch plan"
      />
      <DeleteConversationDialog
        channelId={CHANNEL}
        onOpenChange={shut}
        kind="group"
        open={open === "delete"}
        title="Launch plan"
      />
    </div>
  );
}

const router = createRouter({
  routeTree: createRootRoute({
    component: () => (
      <div className="flex h-svh bg-background text-foreground">
        <main className="min-w-0 flex-1 pt-8 phone:hidden">
          <PeopleContextLine channelId={CHANNEL} onOpen={() => undefined} />
        </main>
        <aside
          aria-label="People in this conversation"
          className="h-svh w-[360px] overflow-auto border-border border-l px-2 phone:w-full phone:border-l-0"
        >
          <SharedPeoplePanel
            channelId={CHANNEL}
            onMention={() => undefined}
            shared={!GROUP}
          />
          <Openers />
        </aside>
      </div>
    ),
  }),
  history: createMemoryHistory({ initialEntries: ["/"] }),
});

const root = document.getElementById("root");
if (root)
  createRoot(root).render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router as never} />
    </QueryClientProvider>,
  );
