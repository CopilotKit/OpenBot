import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  test,
} from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import {
  GATE_IDS,
  GATES,
  type GateId,
  type GateReader,
  type GateState,
  gateNotice,
  gateState,
  reachSentence,
} from "@openbot/shared/feature-gates";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { cleanup, render, waitFor } from "@testing-library/react";
import { parse } from "yaml";
import { ReachingYou } from "@/components/delivery/reaching-you";
import { ME_PATH, meResponse } from "./accounts-api";
import {
  DEPLOYMENT_PATH,
  deploymentBody,
  MY_CAPABILITIES_PATH,
  myCapabilitiesResponse,
} from "./admin-settings-api";
import { answerBotsList } from "./bots-api";
import { CONVERSATIONS_PATH, conversationPage } from "./conversations-api";
import { notificationsResponse } from "./notifications-api";
import { settleReactWork } from "./settle-react-work";

/**
 * EVERY FEATURE THAT CAN BE MISSING, IN ITS THREE STATES: not set up where OpenBot runs, turned off
 * for the person by an admin, and on (shared/feature-gates.ts).
 *
 * Found by Sam, the admin of his own organization on OpenBot Cloud: a Bot's Reaching you said "Not
 * set up yet. An admin has to turn on Slack and Teams first." OpenBot Cloud has no Slack pairing,
 * and no admin anywhere can turn one on. Every screen worded its own unavailable state, and "not
 * set up here" and "an admin turned it off" both came out as "ask an admin".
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

const READERS: Record<string, GateReader> = {
  member: { admin: false, setsUp: false, edition: "team" },
  admin: { admin: true, setsUp: true, edition: "team" },
  "OpenBot Desktop's one person": {
    admin: true,
    setsUp: true,
    edition: "personal",
  },
};

describe("the rule, for every gate the API can name", () => {
  test("every feature the API's notSetUp names is a gate here, and no other", () => {
    // A feature added to the API without its gate would be said by nothing: this fails until it is.
    const spec = parse(
      readFileSync(join(import.meta.dir, "../../api/openapi.yaml"), "utf8"),
    ) as {
      components: {
        schemas: Record<
          string,
          { properties: Record<string, { items?: Record<string, unknown> }> }
        >;
      };
    };
    const named = spec.components.schemas.FeaturesNotSetUp?.properties.features
      ?.items?.["x-extensible-enum"] as string[];
    const gates: string[] = [...GATE_IDS];
    expect(gates.sort()).toEqual([...named].sort());
  });

  for (const id of GATE_IDS) {
    test(`${id}: not set up here is said plainly, sends nobody to an admin, and offers Setup only to whoever runs OpenBot`, () => {
      for (const setUpBy of ["admin", "openbot"] as const) {
        const state = gateState(id, {
          deployment: { notSetUp: { features: [id], setUpBy } },
        });
        expect(state).toEqual({ kind: "notSetUp", setUpBy });
        for (const [who, reader] of Object.entries(READERS)) {
          const notice = gateNotice(id, state, reader);
          expect(notice?.text).toMatch(/ available on this OpenBot yet\.$/);
          expect(notice?.text.toLowerCase()).not.toContain("admin");
          const offersSetup =
            setUpBy === "admin" &&
            reader.setsUp &&
            (GATES[id].setupRow === "always" ||
              (GATES[id].setupRow === "team" && reader.edition === "team"));
          expect({ who, setUpBy, to: notice?.action?.to }).toEqual({
            who,
            setUpBy,
            to: offersSetup ? "/settings/setup" : undefined,
          });
        }
      }
    });

    test(`${id}: turned off by an admin is said as that, and only where an admin has a switch`, () => {
      const state = gateState(id, {
        deployment: { notSetUp: { features: [], setUpBy: "openbot" } },
        switchOn: false,
      });
      if (!GATES[id].switch) {
        // No switch turns it off: set up here is on.
        expect(state).toEqual({ kind: "on" });
        return;
      }
      expect(state).toEqual({ kind: "turnedOff" });
      expect(gateNotice(id, state, READERS.member as GateReader)?.text).toMatch(
        /^An admin turned off .+ for you\. Ask an admin to turn (it|them) on\.$/,
      );
      expect(gateNotice(id, state, READERS.admin as GateReader)).toEqual({
        text: expect.stringMatching(/turned off for you in Permissions\.$/),
        action: { label: "Open Permissions", to: "/admin/permissions" },
      });
    });

    test(`${id}: on says nothing`, () => {
      const state: GateState = gateState(id, {
        deployment: { notSetUp: { features: [], setUpBy: "admin" } },
        switchOn: true,
      });
      expect(state).toEqual({ kind: "on" });
      expect(gateNotice(id, state, READERS.admin as GateReader)).toBeNull();
    });
  }

  test("an older server, which doesn't say notSetUp, is read where the app read it before", () => {
    const id: GateId = "slack";
    expect(gateState(id, { deployment: {}, before: false })).toEqual({
      kind: "notSetUp",
      setUpBy: "admin",
    });
    // OpenBot Cloud is the one whose people sign in through it.
    expect(
      gateState(id, { deployment: { hostedSignIn: true }, before: false }),
    ).toEqual({ kind: "notSetUp", setUpBy: "openbot" });
    expect(gateState(id, { deployment: {}, before: true })).toEqual({
      kind: "on",
    });
  });

  test("where Bots can reach you names only the ways that are on, and none where none is", () => {
    const cases: [Parameters<typeof reachSentence>[0], string][] = [
      [
        { slack: true, teams: true, sms: true },
        "Bots reach you here once you link Slack or Microsoft Teams, or connect a phone.",
      ],
      [
        { slack: true, teams: true, sms: false },
        "Bots reach you here once you link Slack or Microsoft Teams.",
      ],
      [
        { slack: false, teams: false, sms: true },
        "Bots reach you here once you connect a phone.",
      ],
      [
        { slack: true, teams: false, sms: true },
        "Bots reach you here once you link Slack, or connect a phone.",
      ],
      // OpenBot Cloud: nothing is named that isn't there.
      [
        { slack: false, teams: false, sms: false },
        "Bots reach you in OpenBot for now.",
      ],
    ];
    for (const [on, says] of cases) expect(reachSentence(on)).toBe(says);
  });
});

type Scene = {
  role: "admin" | "member";
  notSetUp: { features: string[]; setUpBy: "admin" | "openbot" };
  slackTeams: boolean;
  available: { slack: boolean; teams: boolean; sms: boolean };
};

/** A Bot's Reaching you, on a router so its links go somewhere, with the server answering `scene`. */
function drawReachingYou(scene: Scene) {
  global.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const path = url.split("?")[0];
    const method = init?.method ?? "GET";
    if (path === DEPLOYMENT_PATH)
      return Response.json({
        ...deploymentBody(),
        notSetUp: scene.notSetUp,
      });
    if (path === ME_PATH)
      return meResponse({ user: { id: "sam", role: scene.role } });
    if (path === MY_CAPABILITIES_PATH)
      return myCapabilitiesResponse({
        capabilities: { slackTeams: scene.slackTeams },
      });
    const answered = notificationsResponse(method, url, {
      bindings: [],
      available: { ...scene.available, push: false },
    });
    if (answered) return answered;
    if (path === CONVERSATIONS_PATH) return Response.json(conversationPage([]));
    return (
      answerBotsList(input, init, {
        visible: [{ id: "expenses", name: "Expenses" }],
      }) ?? Response.json({})
    );
  }) as unknown as typeof fetch;
  const root = createRootRoute();
  const router = createRouter({
    history: createMemoryHistory({ initialEntries: ["/"] }),
    routeTree: root.addChildren([
      createRoute({
        getParentRoute: () => root,
        path: "/",
        component: () => <ReachingYou agentId="expenses" />,
      }),
      createRoute({
        getParentRoute: () => root,
        path: "/settings/setup",
        component: () => <p>Setup</p>,
      }),
      createRoute({
        getParentRoute: () => root,
        path: "/admin/permissions",
        component: () => <p>Permissions</p>,
      }),
    ]),
  });
  return render(
    <QueryClientProvider
      client={
        new QueryClient({ defaultOptions: { queries: { retry: false } } })
      }
    >
      <RouterProvider router={router as never} />
    </QueryClientProvider>,
  );
}

/** A transport's row, found by its title. */
async function row(view: ReturnType<typeof render>, title: string) {
  const heading = await view.findByText(title);
  const item = heading.closest("[data-slot='item-content']")?.parentElement;
  if (!item) throw new Error(`No row for ${title}`);
  return item as HTMLElement;
}

describe("a Bot's Reaching you, in each state", () => {
  test("on OpenBot Cloud, its own admin is told Slack, Teams and text messages aren't available here, and shown no way that doesn't exist", async () => {
    const view = drawReachingYou({
      role: "admin",
      notSetUp: { features: ["slack", "teams", "sms"], setUpBy: "openbot" },
      slackTeams: true,
      available: { slack: false, teams: false, sms: false },
    });
    for (const [title, words] of [
      ["Link Slack", "Slack isn't available on this OpenBot yet."],
      [
        "Link Microsoft Teams",
        "Microsoft Teams isn't available on this OpenBot yet.",
      ],
      [
        "Connect a phone",
        "Text messages aren't available on this OpenBot yet.",
      ],
    ] as const) {
      const item = await row(view, title);
      expect(item.textContent).toContain(words);
      expect(item.textContent?.toLowerCase()).not.toContain("admin");
      // Says why instead of opening, and offers nothing to press.
      expect(item.tagName).not.toBe("BUTTON");
      expect(item.querySelector("a, button")).toBeNull();
    }
    // Nothing above the rows sends them to Slack, Teams or a phone either.
    expect(
      await view.findByText("Bots reach you in OpenBot for now."),
    ).toBeTruthy();
    expect(view.queryByText(/In a Slack or Teams channel/)).toBeNull();
  });

  test("on an OpenBot a company runs, its admin is taken to Setup for Slack and Teams, and nobody is sent to an admin", async () => {
    const view = drawReachingYou({
      role: "admin",
      notSetUp: { features: ["slack", "teams", "sms"], setUpBy: "admin" },
      slackTeams: true,
      available: { slack: false, teams: false, sms: false },
    });
    const slack = await row(view, "Link Slack");
    expect(slack.textContent).toContain(
      "Slack isn't available on this OpenBot yet.",
    );
    const setUp = slack.querySelector("a");
    expect(setUp?.textContent).toBe("Set it up");
    expect(setUp?.getAttribute("href")).toBe("/settings/setup");
    // Setup says nothing of text messages: no way is offered there.
    expect((await row(view, "Connect a phone")).querySelector("a")).toBeNull();
  });

  test("set up here but turned off by an admin: a member is told so, and an admin is taken to the switch", async () => {
    const member = drawReachingYou({
      role: "member",
      notSetUp: { features: ["sms"], setUpBy: "admin" },
      slackTeams: false,
      available: { slack: true, teams: true, sms: false },
    });
    const slack = await row(member, "Link Slack");
    await waitFor(() =>
      expect(slack.textContent).toContain(
        "An admin turned off Slack for you. Ask an admin to turn it on.",
      ),
    );
    expect(slack.querySelector("a, button")).toBeNull();
    cleanup();

    const admin = drawReachingYou({
      role: "admin",
      notSetUp: { features: ["sms"], setUpBy: "admin" },
      slackTeams: false,
      available: { slack: true, teams: true, sms: false },
    });
    const own = await row(admin, "Link Microsoft Teams");
    await waitFor(() =>
      expect(own.textContent).toContain(
        "Microsoft Teams is turned off for you in Permissions.",
      ),
    );
    const open = own.querySelector("a");
    expect(open?.textContent).toBe("Open Permissions");
    expect(open?.getAttribute("href")).toBe("/admin/permissions");
  });

  test("on: Link Slack opens", async () => {
    const view = drawReachingYou({
      role: "member",
      notSetUp: { features: ["sms"], setUpBy: "admin" },
      slackTeams: true,
      available: { slack: true, teams: true, sms: false },
    });
    expect(
      await view.findByRole("button", { name: /^Link Slack/ }),
    ).toBeTruthy();
    expect(
      view.getByRole("button", { name: /^Link Microsoft Teams/ }),
    ).toBeTruthy();
    expect(view.queryByRole("button", { name: /^Connect a phone/ })).toBeNull();
    // Only the ways that are on: no phone where text messages aren't.
    expect(
      view.getByText(
        "Bots reach you here once you link Slack or Microsoft Teams.",
      ),
    ).toBeTruthy();
  });
});
