import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  expect,
  test,
} from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
} from "@tanstack/react-router";
import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type {
  Boundaries,
  BoundariesInput,
  BoundaryRule,
} from "@/lib/api/generated/model";
import { PERMIT_EVERYTHING, RULE_TEMPLATES } from "@/lib/boundaries/rules";
import { Route as BoundariesRoute } from "@/routes/_authed/admin/boundaries";
import { Route as RuleRoute } from "@/routes/_authed/admin/boundaries_.$index";
import { Route as NewRuleRoute } from "@/routes/_authed/admin/boundaries_.new";
import { answerBotsList } from "./bots-api";

/**
 * The Boundaries screens: the list reads rules in words, adding one saves it in Cedar with its name,
 * and removing one sends the rest back as they were. The server is a fake that stores what it is
 * sent, as records (`rules`), with the deprecated CEL lists beside them.
 */

beforeAll(() => GlobalRegistrator.register());
afterEach(cleanup);
afterAll(async () => {
  await new Promise((resolve) => setTimeout(resolve, 50));
  await GlobalRegistrator.unregister();
});

type Routed = { options: object };
const routes = [
  BoundariesRoute,
  NewRuleRoute,
  RuleRoute,
] as unknown as Routed[];
const pristine = routes.map((route) => ({
  ...route,
  options: { ...route.options },
}));
beforeEach(() => {
  routes.forEach((route, index) => {
    for (const key of Object.keys(route))
      if (!(key in pristine[index]!))
        delete (route as Record<string, unknown>)[key];
    Object.assign(route, pristine[index], {
      options: { ...pristine[index]!.options },
    });
  });
});

const originalFetch = global.fetch;
afterEach(() => {
  global.fetch = originalFetch;
});

const custom = 'tool.name == "computer_run" && contains(command, "rm")';
const template = RULE_TEMPLATES[1]!;

/** A rule as the server answers it, decided in Cedar unless it has only CEL. */
function rule(
  id: string,
  fields: Partial<BoundaryRule> & { cedar?: string | null },
): BoundaryRule {
  const cedar = fields.cedar ?? null;
  return {
    id,
    effect: "forbid",
    language: cedar ? "cedar" : "cel",
    cedar,
    cel: null,
    name: null,
    description: null,
    english: null,
    englishFrom: null,
    conversion: null,
    ...fields,
  };
}

const everythingElse = rule("rule_rest", {
  effect: "permit",
  cedar: PERMIT_EVERYTHING,
  cel: "true",
});

/** The boundaries as the server answers them: the records, and the CEL view beside them. */
function boundaries(
  rules: BoundaryRule[],
  mode: Boundaries["mode"] = "enforce",
): Boundaries {
  const cel = (effect: string) =>
    rules
      .filter((one) => one.effect === effect && one.cel)
      .map((one) => one.cel as string);
  return { mode, rules, deny: cel("forbid"), allow: cel("permit"), labels: {} };
}

let stored: Boundaries;
const saved: BoundariesInput[] = [];
/** Every candidate the screens asked the server to replay. */
const replayed: unknown[] = [];
const NOTHING_REPLAYED = Response.json({
  scanned: 0,
  wouldRefuse: 0,
  wouldAllow: 0,
  unchanged: 0,
  changes: [],
});
let replay: (candidate: BoundariesInput) => Response = () =>
  NOTHING_REPLAYED.clone();
function serving(policy: Boundaries) {
  stored = policy;
  saved.length = 0;
  replayed.length = 0;
  replay = () => NOTHING_REPLAYED.clone();
  global.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = String(input);
    if (
      path.endsWith("/api/v2/organizations/default/boundaries") &&
      init?.method === "PUT"
    ) {
      const body = JSON.parse(String(init.body)) as BoundariesInput;
      saved.push(body);
      stored = boundaries(
        (body.rules ?? []).map((one, index) =>
          rule(one.id ?? `rule_${index}`, {
            effect: one.effect,
            cedar: one.cedar ?? null,
            cel: one.cel ?? null,
            name: one.name ?? null,
            description: one.description ?? null,
            english: one.english ?? null,
          }),
        ),
        body.mode,
      );
      return Response.json(stored);
    }
    if (path.endsWith("/api/v2/organizations/default/boundaries"))
      return Response.json(stored);
    if (path.endsWith("/api/v2/organizations/default/boundaries/replay")) {
      const { boundaries: candidate } = JSON.parse(String(init?.body)) as {
        boundaries: BoundariesInput;
      };
      replayed.push(candidate);
      return replay(candidate);
    }
    const bots = answerBotsList(path, init, {
      visible: [{ id: "general-assistant", name: "General Assistant" }],
    });
    if (bots) return bots;
    return Response.json({ error: "unexpected" }, { status: 404 });
  }) as typeof fetch;
}

function open(path: string) {
  const root = createRootRoute({ component: Outlet });
  const authed = createRoute({
    id: "/_authed",
    getParentRoute: () => root,
    component: Outlet,
  });
  const admin = createRoute({
    path: "/admin",
    getParentRoute: () => authed,
    component: Outlet,
  });
  const wire = (route: unknown, id: string, at: string) =>
    (route as { update: (options: unknown) => never }).update({
      id,
      path: at,
      getParentRoute: () => admin,
    });
  const audit = createRoute({
    path: "/audit",
    getParentRoute: () => admin,
    component: () => null,
  });
  const router = createRouter({
    routeTree: root.addChildren([
      authed.addChildren([
        admin.addChildren([
          wire(BoundariesRoute, "/boundaries", "/boundaries"),
          wire(NewRuleRoute, "/boundaries_/new", "/boundaries/new"),
          wire(RuleRoute, "/boundaries_/$index", "/boundaries/$index"),
          audit,
        ]),
      ]),
    ]),
    history: createMemoryHistory({ initialEntries: [path] }),
  });
  const view = render(
    <QueryClientProvider
      client={
        new QueryClient({ defaultOptions: { queries: { retry: false } } })
      }
    >
      <RouterProvider router={router as never} />
    </QueryClientProvider>,
  );
  return { view, router };
}

test("the list shows each rule by its name, a template's own name, or its English, never its Cedar", async () => {
  serving(
    boundaries([
      rule("rule_named", {
        cedar:
          'forbid (principal, action, resource) when { context.key == "f12" };',
        name: "No developer tools",
        description: "Stops F12.",
      }),
      // Stored in its old CEL, from before templates were written in Cedar: still the template.
      rule("rule_template", { cel: template.formerRules[0]! }),
      rule("rule_english", {
        cedar:
          'forbid (principal, action == OpenBot::Action::"run_command", resource) when { context.command like "*rm *" };',
        english: "Bots may not delete files",
        englishFrom: "authoring",
      }),
      everythingElse,
    ]),
  );
  const { view } = open("/admin/boundaries");

  expect(await view.findByText("No developer tools")).toBeTruthy();
  expect(view.getByText("Stops F12.")).toBeTruthy();
  expect(view.getByText(template.name)).toBeTruthy();
  expect(view.getByText("Bots may not delete files")).toBeTruthy();
  expect(view.container.textContent).not.toContain("forbid");
  expect(
    view.getByText(
      "Allowed. A Bot can do anything no rule above stops, within its own permissions.",
    ),
  ).toBeTruthy();
  // Each opens by its id.
  expect(
    view
      .getByText("Bots may not delete files")
      .closest("a")
      ?.getAttribute("href"),
  ).toBe("/admin/boundaries/rule_english");
});

test("a server from before Cedar is still read: its CEL rules by their labels, an unlabelled one by its text", async () => {
  serving({
    mode: "enforce",
    deny: ["true", template.formerRules[0]!, custom],
    allow: ["true"],
    labels: { true: { name: "Stop everything", description: "All of it." } },
  });
  const { view } = open("/admin/boundaries");

  expect(await view.findByText("Stop everything")).toBeTruthy();
  expect(view.getByText("All of it.")).toBeTruthy();
  expect(view.getByText(template.name)).toBeTruthy();
  expect(view.getByText("Custom rule")).toBeTruthy();
  expect(view.getByText(custom)).toBeTruthy();
  // Nothing to rewrite to on that server.
  expect(view.queryByText("Rewrite this")).toBeNull();
});

test("a rule OpenBot couldn't move is marked on its row, and the list says how many", async () => {
  serving(
    boundaries([
      rule("rule_moved", {
        cedar: template.rule,
        cel: template.formerRules[0]!,
        conversion: {
          tier: "exact",
          status: "converted",
          checked: 10,
          mismatches: 0,
          at: "2026-12-02T09:00:00.000Z",
        },
      }),
      rule("rule_kept", {
        cel: custom,
        name: "No rm",
        conversion: {
          tier: "model",
          status: "needs_rewrite",
          checked: 10,
          mismatches: 1,
          at: "2026-12-02T09:00:00.000Z",
        },
      }),
      everythingElse,
    ]),
  );
  const { view } = open("/admin/boundaries");

  const marked = await view.findByText("Rewrite this");
  expect(marked.closest("a")?.textContent).toContain("No rm");
  expect(view.getAllByText("Rewrite this")).toHaveLength(1);
  expect(
    view.getByText("1 rule uses the old rule language. Open it to rewrite it."),
  ).toBeTruthy();
});

test("adding from a template saves the rule in Cedar with its name and returns to the list", async () => {
  const kept = rule("rule_kept", {
    cedar: PERMIT_EVERYTHING,
    effect: "permit",
  });
  serving(boundaries([kept]));
  const { view, router } = open("/admin/boundaries/new");

  fireEvent.click(await view.findByText(template.name));
  fireEvent.click(view.getByRole("button", { name: "Add rule" }));

  await waitFor(() => expect(saved).toHaveLength(1));
  expect(saved[0]).toEqual({
    mode: "enforce",
    rules: [
      { id: "rule_kept", effect: "permit", cedar: PERMIT_EVERYTHING },
      {
        effect: "forbid",
        cedar: template.rule,
        name: template.name,
        description: template.description,
      },
    ],
  });
  await waitFor(() =>
    expect(router.state.location.pathname).toBe("/admin/boundaries"),
  );
});

test("a template already in place, in either language, can't be added twice", async () => {
  serving(boundaries([rule("rule_old", { cel: template.formerRules[0]! })]));
  const { view } = open("/admin/boundaries/new");

  expect(await view.findByText("Already one of your rules.")).toBeTruthy();
});

test("removing a rule is confirmed, and the others are sent back as they were", async () => {
  serving(
    boundaries([
      rule("rule_template", { cedar: template.rule }),
      rule("rule_rm", { cel: custom, name: "No rm" }),
      everythingElse,
    ]),
  );
  const { view } = open("/admin/boundaries/rule_rm");

  fireEvent.click(await view.findByRole("button", { name: "Remove rule" }));
  expect(saved).toHaveLength(0);
  fireEvent.click(await view.findByRole("button", { name: "Remove" }));

  await waitFor(() => expect(saved).toHaveLength(1));
  expect(saved[0]?.rules).toEqual([
    { id: "rule_template", effect: "forbid", cedar: template.rule },
    { id: "rule_rest", effect: "permit", cedar: PERMIT_EVERYTHING },
  ]);
  expect(saved[0]?.deny).toBeUndefined();
});

test("a rule is still found by its place in the list, for a link from before rules had ids", async () => {
  serving(
    boundaries([
      rule("rule_template", { cedar: template.rule }),
      rule("rule_rm", { cel: custom, name: "No rm" }),
    ]),
  );
  const { view } = open("/admin/boundaries/1");

  expect(await view.findByRole("heading", { name: "No rm" })).toBeTruthy();
});

const salesforceWrites = 'mcp.server == "salesforce" && mcp.effect == "write"';

/** One recorded action as the dry-run reports it. */
function changed(overrides: Record<string, unknown>) {
  return {
    createdAt: "2026-11-09T10:45:00.000Z",
    bot: "general-assistant",
    page: "",
    element: null,
    command: null,
    file: null,
    initiator: { kind: "person", id: "" },
    was: "allowed",
    would: "refused",
    rule: salesforceWrites,
    reason: "Blocked.",
    ...overrides,
  };
}

test("a rule typed by hand is tested as it is written, and lists the app calls it would stop beside computer actions", async () => {
  // A rule already in force, which this one's answer must not borrow from.
  serving(boundaries([rule("rule_rm", { cel: custom }), everythingElse]));
  replay = () =>
    Response.json({
      scanned: 9,
      wouldRefuse: 2,
      wouldAllow: 0,
      unchanged: 7,
      changes: [
        changed({
          id: "a",
          kind: "app",
          action: "salesforce/update_record",
          initiator: { kind: "routine", id: "weekly-review" },
        }),
        changed({
          id: "c",
          kind: "computer",
          action: "computer_run_command",
          command: "sf data update record",
        }),
      ],
    });
  const { view } = open("/admin/boundaries/new");

  fireEvent.click(await view.findByText("Write your own"));
  // Typed a key at a time: replayed once it rests, not once a keystroke. Typed in CEL, which is
  // still taken and moved to Cedar on save.
  await userEvent
    .setup({ document })
    .type(view.getByLabelText("Rule"), salesforceWrites);

  // Nobody presses anything: the answer arrives under the rule.
  expect(view.queryByRole("button", { name: /test/i })).toBeNull();
  expect(
    await view.findByText(
      "Of the last 9 recorded actions, this rule would have stopped 2.",
    ),
  ).toBeTruthy();
  // Once, when the rule rested, and the rule on its own: the rule in force stops what it stops
  // whether or not this one is added, so what it would have stopped is no part of this answer.
  expect(replayed).toEqual([
    {
      mode: "enforce",
      rules: [
        { effect: "forbid", cel: salesforceWrites },
        { effect: "permit", cedar: PERMIT_EVERYTHING },
      ],
    },
  ]);

  // The app call reads as Audit reads it: the action in words, the app's tool, who started it.
  expect(view.getByText("Update record")).toBeTruthy();
  expect(view.getByText("salesforce/update_record")).toBeTruthy();
  expect(view.getByText("Started by a routine")).toBeTruthy();
  expect(view.getByRole("img", { name: "App call" })).toBeTruthy();
  // Beside the computer action it would also stop.
  expect(view.getByText("sf data update record")).toBeTruthy();
  expect(view.getByRole("img", { name: "Computer action" })).toBeTruthy();
  expect(view.getAllByText("Would stop")).toHaveLength(2);
});

test("a rule that doesn't compile says why under it, and isn't replayed as one that stops everything", async () => {
  serving(boundaries([everythingElse]));
  const why =
    'A rule can\'t check "elemnt". It can check tool, intent, bot, actor, initiator, page, element, key, file, command and mcp.';
  replay = (candidate) =>
    Response.json(
      {
        type: "about:blank",
        title: "Request validation failed.",
        status: 400,
        detail: why,
        code: "VALIDATION_ERROR",
        problems: [{ rule: candidate.rules?.[0]?.cel, error: why }],
      },
      { status: 400, headers: { "content-type": "application/problem+json" } },
    );
  const { view } = open("/admin/boundaries/new");

  fireEvent.click(await view.findByText("Write your own"));
  await userEvent
    .setup({ document })
    .type(view.getByLabelText("Rule"), 'elemnt.name == "Submit"');

  expect((await view.findByRole("alert")).textContent).toBe(why);
  expect(view.queryByText(/recorded actions/)).toBeNull();
});

test("a rule's page lists the app calls it stopped", async () => {
  serving(
    boundaries([
      rule("rule_sf", {
        cel: salesforceWrites,
        name: "Never change Salesforce",
      }),
      everythingElse,
    ]),
  );
  replay = () =>
    Response.json({
      scanned: 4,
      wouldRefuse: 0,
      wouldAllow: 1,
      unchanged: 3,
      changes: [
        changed({
          id: "s",
          kind: "app",
          action: "salesforce/delete_record",
          was: "refused",
          would: "allowed",
        }),
      ],
    });
  const { view } = open("/admin/boundaries/rule_sf");

  expect(
    await view.findByText("It stopped 1 of the last 4 recorded actions."),
  ).toBeTruthy();
  expect(view.getByText("Delete record")).toBeTruthy();
  expect(view.getByText("salesforce/delete_record")).toBeTruthy();
  expect(view.getByText("Stopped")).toBeTruthy();
  // Replayed without the rule: what it stopped is what would have gone through.
  expect(replayed).toEqual([
    {
      mode: "enforce",
      rules: [{ id: "rule_rest", effect: "permit", cedar: PERMIT_EVERYTHING }],
    },
  ]);
});
