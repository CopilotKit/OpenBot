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
import {
  act,
  cleanup,
  fireEvent,
  render,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { RULE_TEMPLATES } from "@/lib/boundaries/rules";
import { computerKeys } from "@/lib/computers/queries";
import { Route as BoundariesRoute } from "@/routes/_authed/admin/boundaries";
import { Route as RuleRoute } from "@/routes/_authed/admin/boundaries_.$index";
import { Route as NewRuleRoute } from "@/routes/_authed/admin/boundaries_.new";
import {
  boundaries,
  boundariesServer,
  everythingElse,
  rule,
} from "./boundaries-api";
import { answerBotsList } from "./bots-api";

/**
 * The Boundaries screens open in two tabs, or by two admins, at once.
 *
 * Every save used to send the mode and every rule as the screen had last read them, so the later
 * save wrote its copy back over the earlier one: switching Trial mode dropped a rule another tab
 * had just added, and rewriting one rule brought back a rule another tab had removed. And another
 * admin's change to the rule being edited started the editor afresh, losing what was typed.
 *
 * Each tab here is its own page with its own cache, over one fake server that applies each write
 * as the real one does (boundaries-api.ts): to the boundary stored when it arrives.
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
const NO_DELETING =
  'forbid (principal, action == OpenBot::Action::"run_command", resource);';

/** Type over a field as a person does, a key at a time. */
async function retype(box: HTMLTextAreaElement, text: string) {
  const user = userEvent.setup({ document });
  await user.clear(box);
  await user.type(box, text);
}

function serve(...rules: Parameters<typeof boundaries>[0]) {
  const server = boundariesServer(boundaries(rules));
  global.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = String(input);
    const answered = server.answer(path, init);
    if (answered) return answered;
    const bots = answerBotsList(path, init, {
      visible: [{ id: "general-assistant", name: "General Assistant" }],
    });
    if (bots) return bots;
    return Response.json({ error: "unexpected" }, { status: 404 });
  }) as typeof fetch;
  return server;
}

/** One tab: its own router and its own cache, on the screen at `path`. */
function tab(path: string) {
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
  const client = new QueryClient({
    defaultOptions: {
      queries: { retry: false, staleTime: Number.POSITIVE_INFINITY },
      mutations: { retry: false },
    },
  });
  const view = render(
    <QueryClientProvider client={client}>
      <RouterProvider router={router as never} />
    </QueryClientProvider>,
  );
  const screen = within(view.container as HTMLElement);
  return {
    screen,
    /**
     * The rule's field in this tab. Found in the tab, not by its label: both tabs' fields have the
     * same id, which a label names document-wide.
     */
    ruleBox: async () => {
      await screen.findByText("Rule", { selector: "label" });
      return view.container.querySelector(
        "textarea#rule-expression",
      ) as HTMLTextAreaElement;
    },
    router,
    /** The tab reads the boundaries again, as it does when it is brought back to the front. */
    reread: () =>
      act(() =>
        client.invalidateQueries({ queryKey: computerKeys.policy() }),
      ),
  };
}

const names = (server: ReturnType<typeof serve>) =>
  (server.stored.rules ?? []).map((one) => one.name ?? one.id);

test("Trial mode switched in a tab that saved before keeps the rule another tab added since", async () => {
  const server = serve(rule("rule_rm", { cel: custom, name: "No rm" }), everythingElse);
  const b = tab("/admin/boundaries");
  const trial = () =>
    b.screen.findByRole("switch", { name: "Trial mode" }) as Promise<HTMLElement>;

  // Tab B switches Trial mode on.
  fireEvent.click(await trial());
  await waitFor(() => expect(server.stored.mode).toBe("dry-run"));

  // Tab A adds a rule from a template.
  const a = tab("/admin/boundaries/new");
  fireEvent.click(await a.screen.findByText(template.name));
  fireEvent.click(a.screen.getByRole("button", { name: "Add rule" }));
  await waitFor(() => expect(names(server)).toContain(template.name));

  // Tab B reads the boundaries again, then switches Trial mode off.
  await b.reread();
  await waitFor(async () =>
    expect((await trial()).getAttribute("aria-checked")).toBe("true"),
  );
  fireEvent.click(await trial());
  await waitFor(() => expect(server.stored.mode).toBe("enforce"));

  // Tab A's rule is still there, and Tab B sent the mode alone.
  expect(names(server)).toEqual(["No rm", "rule_rest", template.name]);
  expect(server.writes.at(-1)).toEqual({
    method: "PATCH",
    path: "",
    body: { mode: "enforce" },
  });
});

test("a rule rewritten in a tab opened before another tab removed a rule doesn't bring that rule back", async () => {
  const server = serve(
    rule("rule_rm", { cel: custom, name: "No rm" }),
    rule("rule_template", { cedar: template.rule }),
    everythingElse,
  );
  // Tab B opens "No rm" to rewrite it.
  const b = tab("/admin/boundaries/rule_rm");
  const box = await b.ruleBox();

  // Tab A removes the template's rule.
  const a = tab("/admin/boundaries/rule_template");
  fireEvent.click(await a.screen.findByRole("button", { name: "Remove rule" }));
  fireEvent.click(
    await within(document.body).findByRole("button", { name: "Remove" }),
  );
  await waitFor(() => expect(names(server)).toEqual(["No rm", "rule_rest"]));

  // Tab B, which never read that, saves its rewrite.
  await retype(box, NO_DELETING);
  fireEvent.click(await b.screen.findByRole("button", { name: "Save rule" }));
  await waitFor(() =>
    expect(server.stored.rules?.[0]?.cedar).toBe(NO_DELETING),
  );

  // The removed rule stays removed, and Tab B sent that one rule's new text alone.
  expect(names(server)).toEqual(["No rm", "rule_rest"]);
  expect(server.writes.at(-1)).toEqual({
    method: "PATCH",
    path: "/rules/rule_rm",
    body: { cedar: NO_DELETING },
  });
});

test("another admin's change to the rule being edited keeps what is typed", async () => {
  const server = serve(rule("rule_rm", { cel: custom, name: "No rm" }), everythingElse);
  // Tab B starts rewriting "No rm".
  const b = tab("/admin/boundaries/rule_rm");
  const typing = await b.ruleBox();
  await retype(typing, NO_DELETING);

  // Tab A rewrites the same rule another way and saves.
  const a = tab("/admin/boundaries/rule_rm");
  const other = await a.ruleBox();
  await retype(other, 'contains(command, "rmdir")');
  fireEvent.click(await a.screen.findByRole("button", { name: "Save rule" }));
  await waitFor(() =>
    expect(server.stored.rules?.[0]?.cel).toBe('contains(command, "rmdir")'),
  );

  // Tab B reads the rule again: what was typed there is still there, ready to save.
  await b.reread();
  await waitFor(() =>
    expect(
      b.router.state.location.pathname,
    ).toBe("/admin/boundaries/rule_rm"),
  );
  await new Promise((resolve) => setTimeout(resolve, 50));
  expect(
    (await b.ruleBox()).value,
  ).toBe(NO_DELETING);
  expect(
    (b.screen.getByRole("button", { name: "Save rule" }) as HTMLButtonElement)
      .disabled,
  ).toBe(false);
});

test("an untouched editor follows another admin's change to its rule", async () => {
  const server = serve(rule("rule_rm", { cel: custom, name: "No rm" }), everythingElse);
  const b = tab("/admin/boundaries/rule_rm");
  const box = await b.ruleBox();
  expect(box.value).toBe(custom);

  const a = tab("/admin/boundaries/rule_rm");
  await retype(await a.ruleBox(), NO_DELETING);
  fireEvent.click(await a.screen.findByRole("button", { name: "Save rule" }));
  await waitFor(() =>
    expect(server.stored.rules?.[0]?.cedar).toBe(NO_DELETING),
  );

  await b.reread();
  await waitFor(async () =>
    expect(
      (await b.ruleBox()).value,
    ).toBe(NO_DELETING),
  );
  // Nothing typed here, so nothing to save.
  expect(b.screen.queryByRole("button", { name: "Save rule" })).toBeNull();
});
