import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  expect,
  test,
} from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import {
  act,
  cleanup,
  fireEvent,
  render,
  waitFor,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { NetworkSection } from "@/components/admin/controls/computer-sections";
import { deploymentKeys } from "@/lib/deployment/queries";
import type { NetworkAllowlistTranslation } from "@/lib/enterprise/network-allowlist";
import type {
  NetworkCandidate,
  NetworkPolicy,
  NetworkReplayReport,
} from "@/lib/enterprise/queries";
import { queryClient } from "@/query-client";
import {
  NETWORK_POLICIES_PATH,
  overviewResponse,
  REPLAY_NETWORK_POLICY_PATH,
  TRANSLATE_NETWORK_POLICY_PATH,
} from "./admin-settings-api";
import { answerBotsList } from "./bots-api";
import recorded from "./fixtures/network-allowlist-recorded.json";
import { settleReactWork } from "./settle-react-work";

/*
 * Admin, Computers, Network: the allowlist described in a sentence. The model's list lands in the
 * Allowlist field with its mode, beside an independent reading of what becomes reachable; the list is
 * replayed over recent page visits as it stands; and only Save saves it, with the sentence. The server
 * is faked at the fetch boundary with the API's answers: the translation is the one the API's
 * `network-policies/translate` returns for the answers recorded from the real model API.
 */

beforeAll(() => GlobalRegistrator.register());
afterEach(cleanup);
afterAll(async () => {
  await settleReactWork();
  GlobalRegistrator.unregister();
});

const originalFetch = global.fetch;
afterEach(() => {
  global.fetch = originalFetch;
});

const written = JSON.parse(recorded.writtenFirstTime.writer[0] as string) as {
  mode: "allowlist_only";
  entries: { type: "domain"; value: string }[];
};
const reading = JSON.parse(recorded.writtenFirstTime.reader) as {
  summary: string;
  reachable: string[];
  explanation: string;
};
const TRANSLATION: NetworkAllowlistTranslation = {
  mode: written.mode,
  rules: written.entries.map(({ type, value }) => ({ type, value })),
  summary: reading.summary,
  reachable: reading.reachable,
  explanation: reading.explanation,
  check: { ok: true },
  warning: null,
};

/** What the replay answered for the visits the server's own test recorded. */
const REPORT: NetworkReplayReport = {
  scanned: 6,
  covered: 5,
  wouldBlock: 3,
  wouldAllow: 1,
  undecided: 0,
  unchanged: 1,
  hosts: [
    {
      host: "www.linkedin.com",
      change: "block",
      visits: 2,
      bots: ["ops-bot"],
      lastVisit: "2026-11-09T18:00:00.000Z",
    },
    {
      host: "docs.google.com",
      change: "allow",
      visits: 1,
      bots: ["ops-bot"],
      lastVisit: "2026-11-09T18:01:00.000Z",
    },
  ],
  sites: 2,
};

/** The organization's policy in force: a domain on its own port, and one on every port. */
const IN_FORCE: NetworkPolicy = {
  scopeKind: "organization",
  scopeId: "",
  mode: "defaults_plus_allowlist",
  rules: [
    { type: "domain", value: "intranet.acme.example", ports: "8443" },
    { type: "domain", value: "hubspot.com" },
  ],
  locked: false,
  updatedBy: "admin@acme.test",
  updatedAt: "2026-11-01T00:00:00.000Z",
};

const saved: Record<string, unknown>[] = [];
const described: string[] = [];
const replayed: NetworkCandidate[] = [];
/** The organization's policy as the server stores it. */
let stored: NetworkPolicy = IN_FORCE;

function serving() {
  saved.length = 0;
  described.length = 0;
  replayed.length = 0;
  stored = IN_FORCE;
  global.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = String(input);
    const method = init?.method ?? "GET";
    if (path === TRANSLATE_NETWORK_POLICY_PATH) {
      described.push(JSON.parse(String(init?.body)).text);
      return Response.json(TRANSLATION);
    }
    if (path === REPLAY_NETWORK_POLICY_PATH) {
      replayed.push(JSON.parse(String(init?.body)));
      return Response.json(REPORT);
    }
    if (path.startsWith(`${NETWORK_POLICIES_PATH}/`) && method === "PUT") {
      // The policy's scope is its address: organization, or group: and the group's name.
      const id = decodeURIComponent(
        path.slice(NETWORK_POLICIES_PATH.length + 1),
      );
      const scope =
        id === "organization"
          ? { scopeKind: "organization", scopeId: "" }
          : { scopeKind: "group", scopeId: id.slice("group:".length) };
      const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
      saved.push({ ...scope, ...body });
      const { authoring: _authoring, ...policy } = body;
      return Response.json({
        id,
        ...scope,
        ...policy,
        updatedBy: "dana@acme.test",
        updatedAt: "2026-11-14T00:00:00.000Z",
      });
    }
    /*
     * A change to the organization's policy, as the server makes it (settings-operations.ts,
     * `changeNetworkPolicy`): only the parts sent change, the rest keep what is stored now.
     */
    if (
      path === `${NETWORK_POLICIES_PATH}/organization` &&
      method === "PATCH"
    ) {
      const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
      saved.push({ patch: body });
      const { authoring: _authoring, ...change } = body;
      stored = {
        ...stored,
        ...change,
        updatedAt: "2026-11-14T00:00:00.000Z",
      } as NetworkPolicy;
      return Response.json({ id: "organization", ...stored });
    }
    const bots = answerBotsList(input, init, {
      visible: [{ id: "ops-bot", name: "Ops Bot" }],
    });
    if (bots) return bots;
    const overview = overviewResponse(path, {
      capabilities: [],
      settings: {
        ssoRequired: false,
        actionRecording: false,
        inactiveComputerDays: 30,
        modelAllowlist: { enabled: false, models: [] },
        mcpAllowlist: { enabled: false, servers: [] },
        skillSharing: false,
        proactiveDailyRuns: 24,
        modelSelection: false,
      },
      groups: [],
      network: [stored],
      defaultDestinations: [
        "github.com",
        "githubusercontent.com",
        "ghcr.io",
        "registry.npmjs.org",
        "pypi.org",
      ],
      mcpServers: [],
      builtInModel: "openai/gpt-5.6-terra",
      scim: {
        configured: false,
        connectionId: "directory",
        baseUrl: null,
        rotating: false,
      },
      otel: { configured: false },
      actionRecordRetentionDays: 90,
    });
    if (overview) return overview;
    return Response.json({ error: "not served" }, { status: 404 });
  }) as unknown as typeof fetch;
}

/** The team edition, as a server from before the edition switch reads. */
function seedTeamEdition() {
  queryClient.setQueryData(deploymentKeys.capabilities(), {
    generativeUi: true,
    selfHostBanner: false,
    localEvaluation: false,
    edition: "team",
  });
}

beforeEach(() => {
  queryClient.clear();
  seedTeamEdition();
  serving();
});

async function openOrganization() {
  const router = createRouter({
    routeTree: createRootRoute({ component: NetworkSection }),
    history: createMemoryHistory({ initialEntries: ["/"] }),
  });
  await router.load();
  const view = render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router as never} />
    </QueryClientProvider>,
  );
  fireEvent.click(await view.findByRole("button", { name: /Organization/ }));
  return { view, dialog: await view.findByRole("dialog") };
}

test("a sentence becomes the list and its mode, read back independently, replayed over page visits, and saved with the sentence", async () => {
  const { view, dialog } = await openOrganization();
  await userEvent.type(
    await view.findByLabelText("Describe the allowlist"),
    recorded.writtenFirstTime.text,
  );
  fireEvent.click(view.getByRole("button", { name: "Write list" }));

  await view.findByText(
    "Every entry is valid. Bot computers can enforce this list.",
  );
  expect(described).toEqual([recorded.writtenFirstTime.text]);
  // The reading, one line for each service, from a call that never saw the sentence.
  expect(view.getByText("What becomes reachable")).toBeTruthy();
  for (const line of reading.reachable)
    expect(view.getByText(line)).toBeTruthy();
  // The list and its mode, in the fields the admin saves from.
  const field = view.getByLabelText("Allowlist") as HTMLTextAreaElement;
  expect(field.value.split("\n")).toEqual(
    TRANSLATION.rules.map((rule) => rule.value),
  );
  expect(dialog.textContent).toContain("Organization allowlist only");

  // Replayed as it stands, for the organization, once, after it rests.
  await waitFor(
    () =>
      expect(replayed).toEqual([
        {
          scopeKind: "organization",
          scopeId: "",
          mode: "allowlist_only",
          rules: TRANSLATION.rules,
          locked: false,
        },
      ]),
    { timeout: 3_000 },
  );
  await view.findByText(
    "Of the last 5 visits by Bots this policy applies to, this list would block 3 that are allowed today and would allow 1 that is blocked today.",
  );
  expect(dialog.textContent).toContain("www.linkedin.com");
  expect(dialog.textContent).toContain("2 visits by Ops Bot");
  expect(view.getAllByText("Would block")).toHaveLength(1);
  expect(view.getAllByText("Would allow")).toHaveLength(1);
  // What the replay can't see, said beside it.
  expect(dialog.textContent).toContain("Only page visits are recorded.");
  // Text beside the host rows runs full width: a Field holding their horizontal separators
  // balanced it into half-width lines.
  const headline = view.getByText(/^Of the last 5 visits/);
  expect(
    headline
      .closest("[data-slot=field]")
      ?.querySelector("[data-orientation=horizontal]") ?? null,
  ).toBeNull();
  // The body scrolls up and down only: Lock's switch, whose tap target reaches 12px past it, sat at
  // the right edge and gave the dialog a sideways scrollbar.
  expect(
    dialog
      .querySelector("[data-slot=dialog-body]")
      ?.classList.contains("overflow-x-hidden"),
  ).toBe(true);

  fireEvent.click(view.getByRole("button", { name: "Save" }));
  await waitFor(() => expect(saved).toHaveLength(1));
  expect(saved[0]).toEqual({
    scopeKind: "organization",
    scopeId: "",
    mode: "allowlist_only",
    rules: TRANSLATION.rules,
    locked: false,
    authoring: { source: "english", text: recorded.writtenFirstTime.text },
  });
});

test("an edit after the list was written says the reading is for the written list", async () => {
  const { view } = await openOrganization();
  await userEvent.type(
    await view.findByLabelText("Describe the allowlist"),
    recorded.writtenFirstTime.text,
  );
  fireEvent.click(view.getByRole("button", { name: "Write list" }));
  await view.findByText("What becomes reachable");

  await userEvent.type(view.getByLabelText("Allowlist"), "\nslack.com");
  await view.findByText(
    "You've changed the list since it was written. The check and the reading above are for the written list, not your edit.",
  );
});

test("a domain's ports survive opening the policy and saving it, and an unchanged list isn't replayed", async () => {
  const { view } = await openOrganization();
  const field = (await view.findByLabelText(
    "Allowlist",
  )) as HTMLTextAreaElement;
  expect(field.value).toBe("intranet.acme.example 8443\nhubspot.com");

  // Saved with nothing changed, the dialog closes and sends nothing.
  fireEvent.click(view.getByRole("button", { name: "Save" }));
  await waitFor(() => expect(view.queryByRole("dialog")).toBeNull());
  expect(saved).toEqual([]);

  // A server that takes only the whole policy gets the list as read, ports and all.
  fireEvent.click(await view.findByRole("button", { name: /Organization/ }));
  fireEvent.click(
    await view.findByRole("switch", {
      name: "Lock so teams can't replace this policy",
    }),
  );
  fireEvent.click(view.getByRole("button", { name: "Save" }));
  await waitFor(() => expect(saved).toHaveLength(1));
  // It used to save `intranet.acme.example` alone, which allows every port.
  expect(saved[0]?.rules).toEqual(IN_FORCE.rules);
  expect(saved[0]?.locked).toBe(true);
  expect(saved[0]).not.toHaveProperty("authoring");
  expect(replayed).toEqual([]);
});

/*
 * The policy open in two tabs. The other saves a new list; this tab reads the policy again, as it
 * does when the admin comes back to it, and only locks the policy. The dialog used to copy the policy
 * once when it opened, so its Save sent the old list back over the new one. Untouched, the list
 * follows what is stored, and the save sends the lock alone.
 */
test("locking in a second tab keeps the list another tab saved since", async () => {
  queryClient.setQueryData(deploymentKeys.capabilities(), {
    generativeUi: true,
    selfHostBanner: false,
    localEvaluation: false,
    edition: "team",
    partialNetworkPolicyChanges: true,
  });
  const { view } = await openOrganization();
  const field = (await view.findByLabelText(
    "Allowlist",
  )) as HTMLTextAreaElement;
  expect(field.value).toBe("intranet.acme.example 8443\nhubspot.com");

  // The other tab saves a new list, through the same server.
  const newer = [{ type: "domain", value: "salesforce.com" }];
  await fetch(`${NETWORK_POLICIES_PATH}/organization`, {
    method: "PATCH",
    body: JSON.stringify({ rules: newer }),
  });
  // This tab reads the policy again.
  await act(() => queryClient.invalidateQueries({ queryKey: ["enterprise"] }));
  await waitFor(() => expect(field.value).toBe("salesforce.com"));

  fireEvent.click(
    view.getByRole("switch", {
      name: "Lock so teams can't replace this policy",
    }),
  );
  fireEvent.click(view.getByRole("button", { name: "Save" }));
  await waitFor(() => expect(view.queryByRole("dialog")).toBeNull());

  // This tab sent the lock alone, so the list stays the one the other tab saved.
  expect(saved).toEqual([
    { patch: { rules: newer } },
    { patch: { locked: true } },
  ]);
  expect(stored).toMatchObject({ rules: newer, locked: true });
});
