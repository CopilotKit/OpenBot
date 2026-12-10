import { QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import type { ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { BotBrowserSignIns } from "@/components/bot-profile/browser-sign-ins";
import { PageSection } from "@/components/layout/page-shell";
import { InvitationsPage } from "@/components/organizations/invitations-page";
import { ApiKeysPage } from "@/components/settings/api-keys";
import { ConnectedBrowsers } from "@/components/settings/browsers/connected-browsers";
import { NativeDevices } from "@/components/settings/devices";
import { SettingsToolCall } from "@/components/settings-tools/settings-tool-card";
import { SavedLogins } from "@/components/vault/saved-logins";
import { agentKeys } from "@/lib/agents/queries";
import { apiKeyKeys } from "@/lib/api-keys/queries";
import { botBrowserKeys } from "@/lib/bot-browser/queries";
import { deliveryKeys } from "@/lib/delivery";
import { deploymentKeys } from "@/lib/deployment/queries";
import { setCurrentOrganization } from "@/lib/organizations/current";
import { organizationKeys } from "@/lib/organizations/queries";
import { passwordKeys } from "@/lib/passwords/queries";
import { recorderKeys } from "@/lib/recorder/queries";
import { queryClient } from "@/query-client";
import { ranResult } from "./settings-tool-cards-admin.calls";
import { MINE_CALLS, SIGN_INS_OUTPUT } from "./settings-tool-cards-mine.calls";

/**
 * Each of the person's-own cards beside the screen it lists or changes, as a page of its own for
 * settings-tool-cards-mine-layout.test.tsx: the card as the conversation draws it, and the screen's
 * own sections from the same answers (API keys, the Vault's saved logins, Computer's connected
 * browsers, Invitations, Notifications' Your devices, a Bot's Computer page's Signed in). Side by
 * side at a laptop's width, one over the
 * other at a phone's. Nothing is asked of a server: every read is answered here, and a read the
 * screens repeat (Connected browsers asks again while it is open) waits, keeping what they showed.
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
  // Bots have computers here, so a Bot's Computer page lists the sites it is signed in to.
  botBrowserSignIns: true,
});
// Scout's Computer page's Signed in list, from the same answer the card's list came from.
queryClient.setQueryData(
  botBrowserKeys.signIns("bot-scout"),
  SIGN_INS_OUTPUT.signIns.sites.map(({ site, signedInAt }) => ({
    site,
    signedInAt,
  })) as never,
);
queryClient.setQueryData(agentKeys.list(false), [] as never);
queryClient.setQueryData(apiKeyKeys.list(), {
  state: "ready",
  apiKeys: [
    {
      id: "key_nightly",
      name: "Nightly report",
      start: null,
      createdAt: "2026-11-20T09:00:00.000Z",
      lastUsedAt: "2026-12-05T22:00:00.000Z",
      expiresAt: null,
    },
    {
      id: "key_sheets",
      name: "Sheets sync for the quarterly freight reconciliation workbook",
      start: null,
      createdAt: "2026-10-01T09:00:00.000Z",
      lastUsedAt: null,
      expiresAt: "2027-01-01T09:00:00.000Z",
    },
  ],
} as never);
queryClient.setQueryData(passwordKeys.logins(), {
  passwordManager: true,
  logins: [
    {
      id: "login_portal",
      origin: "carrier-portal.northwind-freight.example",
      username: "dana.whitfield@northwind.example",
      createdAt: "2026-11-01T10:00:00.000Z",
      updatedAt: "2026-11-01T10:00:00.000Z",
      lastUsedAt: "2026-12-01T10:00:00.000Z",
    },
  ],
} as never);
queryClient.setQueryData(recorderKeys.connections(), {
  connections: [
    {
      id: "rec_chrome",
      label: "Chrome on Dana's MacBook",
      via: "web",
      extensionId: "abcdefghijklmnopabcdefghijklmnop",
      installId: "0123456789abcdef0123456789abcdef",
      createdAt: "2026-11-12T09:00:00.000Z",
      lastUsedAt: "2026-12-04T10:00:00.000Z",
      recording: false,
    },
  ],
  extensionIds: [],
} as never);
queryClient.setQueryData(organizationKeys.invitations(), [
  {
    id: "inv_harbor",
    organization: { id: "org_harbor", slug: "harbor", name: "Harbor Legal" },
    role: "member",
    status: "pending",
    invitedBy: { name: "Sara Lindqvist", email: "sara@harbor.example" },
    createdAt: "2026-12-04T09:00:00.000Z",
    expiresAt: "2026-12-11T09:00:00.000Z",
  },
  {
    id: "inv_old",
    organization: {
      id: "org_bayside",
      slug: "bayside",
      name: "Bayside Logistics Cooperative of the Western Seaboard",
    },
    role: "admin",
    status: "expired",
    invitedBy: { name: "Tom Becker", email: "tom@bayside.example" },
    createdAt: "2026-10-01T09:00:00.000Z",
    expiresAt: "2026-10-08T09:00:00.000Z",
  },
] as never);
// After the change: the old iPhone is gone, the Android phone stays.
queryClient.setQueryData(deliveryKeys.devices, [
  {
    id: "dev_android",
    platform: "android",
    createdAt: "2026-11-30T09:00:00.000Z",
  },
] as never);

// Every read the screens repeat waits: what they drew stays on screen.
window.fetch = (() => new Promise(() => undefined)) as unknown as typeof fetch;

const resultOf = (id: string) =>
  MINE_CALLS.find((call) => call.id === id)?.result ?? ranResult({});

const PAIRS: { part: string; tool: string; call: string; screen: ReactNode }[] =
  [
    {
      part: "connections",
      tool: "manage_my_connections",
      call: "call-list",
      screen: (
        <>
          <ApiKeysPage />
          <PageSection title="Logins">
            <SavedLogins />
          </PageSection>
          <ConnectedBrowsers />
        </>
      ),
    },
    {
      part: "membership",
      tool: "manage_my_membership",
      call: "call-orgs",
      screen: <InvitationsPage />,
    },
    {
      part: "devices",
      tool: "update_my_settings",
      call: "call-phone-done",
      screen: <NativeDevices />,
    },
    {
      part: "browser",
      tool: "manage_my_connections",
      call: "call-sign-ins",
      screen: <BotBrowserSignIns agentId="bot-scout" />,
    },
  ];

function Page() {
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
              <SettingsToolCall
                args={JSON.stringify(
                  MINE_CALLS.find((call) => call.id === pair.call)?.args ?? {},
                )}
                name={`mcp__openbot-settings__${pair.tool}`}
                result={resultOf(pair.call)}
              />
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
