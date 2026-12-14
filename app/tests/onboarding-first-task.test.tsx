import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
} from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClientProvider } from "@tanstack/react-query";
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
import { BRAND_MARK } from "@/components/onboarding/brand-marks";
import {
  firstTaskSuggestions,
  useFirstTaskHandOff,
} from "@/lib/onboarding/first-task";
import { queryClient } from "@/query-client";
import { serveOnboarding } from "./onboarding-api";
import { type OnboardingView, openOnboarding } from "./onboarding-open";
import { settleReactWork } from "./settle-react-work";

/**
 * Your first task: the starter Bot, "Welcome! Let's create your first task", up to three
 * suggestions and a box for something else. A press finishes onboarding and hands the words to
 * home, which sends them to that Bot as it sends a starter task, once. Router state, never the
 * address: a link can't start a task.
 */

describe("which tasks are suggested", () => {
  test("a connected app's task comes first, in the most-used order", () => {
    const suggested = firstTaskSuggestions({
      connected: ["composio-slack", "composio-gmail"],
      botComputers: true,
      generativeUi: true,
    });
    expect(suggested).toHaveLength(3);
    expect(suggested[0]).toEqual({ text: "Triage my inbox", app: "gmail" });
    expect(suggested[1].app).toBe("slack");
    expect(suggested[2].app).toBeNull();
  });
  test("a task that needs a Bot computer is left out where there are none", () => {
    const all = firstTaskSuggestions({
      connected: [],
      botComputers: true,
      generativeUi: true,
    });
    const without = firstTaskSuggestions({
      connected: [],
      botComputers: false,
      generativeUi: true,
    });
    const computer = all.find((task) => !without.includes(task));
    expect(computer).toBeDefined();
    expect(without.map((task) => task.text)).not.toContain(computer?.text);
  });
  test("a task that needs an interactive answer is left out where there is none", () => {
    const all = firstTaskSuggestions({
      connected: [],
      botComputers: true,
      generativeUi: true,
    }).map((task) => task.text);
    const without = firstTaskSuggestions({
      connected: [],
      botComputers: true,
      generativeUi: false,
    }).map((task) => task.text);
    expect(without).not.toEqual(all);
    expect(without).toHaveLength(3);
  });
});

beforeAll(() => GlobalRegistrator.register({ url: "http://localhost:3010" }));
afterAll(async () => {
  await settleReactWork();
  GlobalRegistrator.unregister();
});
const originalFetch = globalThis.fetch;
const defaults = queryClient.getDefaultOptions();
beforeEach(() => {
  queryClient.clear();
  queryClient.setDefaultOptions({
    ...defaults,
    queries: { ...defaults.queries, retry: false },
    mutations: { ...defaults.mutations, retry: false },
  });
});
afterEach(() => {
  cleanup();
  globalThis.fetch = originalFetch;
  queryClient.clear();
  queryClient.setDefaultOptions(defaults);
});

const handedTo = (view: OnboardingView) =>
  (view.router.state.location.state as { firstTask?: string }).firstTask;
const home = (view: OnboardingView) =>
  waitFor(() => expect(view.router.state.location.pathname).toBe("/"), {
    timeout: 3_000,
  });

test("the starter Bot's own name and the greeting", async () => {
  serveOnboarding("desktop");
  const view = openOnboarding("/onboarding?step=task");
  await view.findByText("Personal Assistant");
  await view.findByLabelText("Welcome! Let's create your first task");
  await view.findByPlaceholderText("Type something else");
});

const phaseOf = (view: OnboardingView) =>
  view.container
    .querySelector("[data-first-task-phase]")
    ?.getAttribute("data-first-task-phase");

test("with reduce motion the whole conversation is there on the first frame", async () => {
  serveOnboarding("cloud-member");
  const view = openOnboarding("/onboarding?step=task");
  await view.findByText("General Assistant");
  expect(phaseOf(view)).toBe("3");
  const box = view.container.querySelector("[data-first-task-box]");
  expect(box).not.toBeNull();
  expect(box?.closest("[inert]")).toBeNull();
  expect(
    view.container.querySelector("[data-first-task]")?.closest("[inert]"),
  ).toBeNull();
});

test("the suggestions are one card, and a suggestion for a connected app starts with its mark", async () => {
  serveOnboarding("cloud-member", { connected: ["composio-gmail"] });
  const view = openOnboarding("/onboarding?step=task");
  const row = await view.findByRole("button", { name: "Triage my inbox" });
  expect(row.closest("[data-first-task]")?.getAttribute("data-slot")).toBe(
    "card",
  );
  expect(row.querySelector("img")?.getAttribute("src")).toBe(BRAND_MARK.gmail);
  const general = view.getAllByRole("button", {
    name: /Make a checklist|Write an email|Help me plan|Research the latest/,
  });
  expect(general.length).toBeGreaterThan(0);
  for (const row of general) expect(row.querySelector("img")).toBeNull();
});

test("with motion, the suggestions and the box are on the page from the start and can't be reached before their turn", async () => {
  serveOnboarding("cloud-member");
  const view = openOnboarding("/onboarding?step=task", { motion: true });
  await view.findByText("General Assistant");
  const box = view.container.querySelector("[data-first-task-box]");
  expect(box).not.toBeNull();
  expect(box?.closest("[inert]")).not.toBeNull();
  const suggestions = view.container.querySelector("[data-first-task]");
  expect(suggestions).not.toBeNull();
  expect(suggestions?.closest("[inert]")).not.toBeNull();
});

test("a slow Bots list holds the greeting back, so nothing jumps when the Bot arrives", async () => {
  const server = serveOnboarding("cloud-member");
  let answer = () => {};
  server.botsHeld = new Promise<void>((done) => {
    answer = done;
  });
  const view = openOnboarding("/onboarding?step=task", { motion: true });
  const greeting = await waitFor(() => {
    const found = view.container.querySelector("[data-first-task-greeting]");
    if (!found) throw new Error("no greeting");
    return found;
  });
  // Waiting for the answer: in its place, but not playing and not read.
  expect(greeting.closest("[inert]")).not.toBeNull();
  expect(phaseOf(view)).toBe("0");
  answer();
  await view.findByText("General Assistant");
  await waitFor(() =>
    expect(
      view.container
        .querySelector("[data-first-task-greeting]")
        ?.closest("[inert]"),
    ).toBeNull(),
  );
});

test("the Bot and the greeting sit in the conversation's column, the box in the composer's", async () => {
  serveOnboarding("cloud-member");
  const view = openOnboarding("/onboarding?step=task");
  await view.findByText("General Assistant");
  const found = (selector: string) => {
    const element = view.container.querySelector(selector);
    if (!element) throw new Error(`no ${selector}`);
    return element;
  };
  expect(found("[data-first-task-who]").closest(".max-w-3xl")).not.toBeNull();
  expect(
    found("[data-first-task-greeting]").closest(".max-w-3xl"),
  ).not.toBeNull();
  expect(
    found("[data-first-task-box]").closest("[data-slot=composer-column]"),
  ).not.toBeNull();
  // The orb at the conversation's own size, 96px, as a conversation introduces its Bot.
  expect(
    (found("[data-first-task-orb]").firstElementChild as HTMLElement | null)
      ?.style.width,
  ).toBe("96px");
});

test("a suggestion finishes onboarding once and hands its words to home", async () => {
  const server = serveOnboarding("cloud-member", {
    connected: ["composio-gmail"],
  });
  const view = openOnboarding("/onboarding?step=task");
  await view.findByText("General Assistant");
  const first = await view.findByRole("button", { name: "Triage my inbox" });
  fireEvent.click(first);
  fireEvent.click(first);
  await home(view);
  expect(server.completions).toBe(1);
  expect(handedTo(view)).toBe("Triage my inbox");
  expect(view.router.state.location.searchStr).toBe("");
});

test("what was typed goes the same way", async () => {
  serveOnboarding("cloud-member");
  const view = openOnboarding("/onboarding?step=task");
  const box = (await view.findByPlaceholderText(
    "Type something else",
  )) as HTMLInputElement;
  const user = userEvent.setup({ document: box.ownerDocument });
  await user.type(box, "Find me a dentist");
  fireEvent.click(view.getByRole("button", { name: "Send" }));
  await home(view);
  expect(handedTo(view)).toBe("Find me a dentist");
});

test("a completion that fails says so, and the suggestions still work", async () => {
  const server = serveOnboarding("cloud-member");
  server.failing.add("complete");
  const view = openOnboarding("/onboarding?step=task");
  const buttons = await waitFor(async () => {
    const found = view.container.querySelectorAll<HTMLButtonElement>(
      "[data-first-task] button",
    );
    if (found.length === 0) throw new Error("no suggestions");
    return found;
  });
  fireEvent.click(buttons[0]);
  await view.findByRole("alert");
  expect(view.router.state.location.pathname).toBe("/onboarding");
  expect(buttons[0].disabled).toBe(false);
  server.failing.delete("complete");
  fireEvent.click(buttons[0]);
  await home(view);
  expect(server.completions).toBe(1);
});

describe("home's hand-off", () => {
  function Home({ sent }: { sent: string[] }) {
    useFirstTaskHandOff((text) => sent.push(text), true);
    return <p>Home</p>;
  }
  function open(start: string, sent: string[]) {
    const root = createRootRoute({ component: Outlet });
    const router = createRouter({
      routeTree: root.addChildren([
        createRoute({
          getParentRoute: () => root,
          path: "/",
          component: () => <Home sent={sent} />,
        }),
        createRoute({
          getParentRoute: () => root,
          path: "/elsewhere",
          component: () => <p>Elsewhere</p>,
        }),
      ]),
      history: createMemoryHistory({ initialEntries: [start] }),
    });
    render(
      <QueryClientProvider client={queryClient}>
        <RouterProvider router={router as never} />
      </QueryClientProvider>,
    );
    return router;
  }

  test("sends the words once, and drops them from the router state", async () => {
    const sent: string[] = [];
    const router = open("/elsewhere", sent);
    await waitFor(() =>
      expect(router.state.location.pathname).toBe("/elsewhere"),
    );
    await router.navigate({
      to: "/",
      state: { firstTask: "Plan my week" } as never,
    });
    await waitFor(() => expect(sent).toEqual(["Plan my week"]));
    await waitFor(() =>
      expect(
        (router.state.location.state as { firstTask?: string }).firstTask,
      ).toBeUndefined(),
    );
    await Bun.sleep(50);
    expect(sent).toEqual(["Plan my week"]);
  });

  test("words in the address send nothing", async () => {
    const sent: string[] = [];
    const router = open("/?firstTask=Delete%20everything", sent);
    await waitFor(() => expect(router.state.location.pathname).toBe("/"));
    await Bun.sleep(50);
    expect(sent).toEqual([]);
  });
});
