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
import {
  firstTaskSuggestions,
  useFirstTaskHandOff,
} from "@/lib/onboarding/first-task";
import { cardNeededShown, hideCardNeeded } from "@/lib/plan/card-needed";
import { planKeys } from "@/lib/plan/queries";
import { queryClient } from "@/query-client";
import { serveOnboarding } from "./onboarding-api";
import { type OnboardingView, openOnboarding } from "./onboarding-open";
import { settleReactWork } from "./settle-react-work";

/**
 * Your first task, drawn as a conversation inside the app's frame: the starter Bot in the header,
 * "Welcome! Let's create your first task" as its words, up to three suggestions in our decision
 * card ("Start task") and the conversation's own box ("What would you like me to do?"). Start task, or what was
 * typed, finishes onboarding and hands the words to home, which sends them to that Bot as it sends
 * a starter task, once. Router state, never the address: a link can't start a task.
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

/** The element a selector finds, or a failure that names it. */
const found = (view: OnboardingView, selector: string) => {
  const element = view.container.querySelector<HTMLElement>(selector);
  if (!element) throw new Error(`no ${selector}`);
  return element;
};
/** The suggestions' card, once it's on the page. */
const card = (view: OnboardingView) =>
  waitFor(() => found(view, "[data-first-task]"), { timeout: 3_000 });
const startTask = (view: OnboardingView) =>
  waitFor(
    () => {
      const button = view.getByRole("button", { name: "Start task" });
      if (!button.closest("[data-first-task]"))
        throw new Error("Start task isn't the card's");
      return button as HTMLButtonElement;
    },
    { timeout: 3_000 },
  );
/** The starter Bot's name, as the conversation's header shows it. */
const whoSaid = (view: OnboardingView) =>
  waitFor(() => found(view, "[data-first-task-who]").textContent ?? "", {
    timeout: 3_000,
  });

test("the starter Bot's own name and the greeting", async () => {
  serveOnboarding("desktop");
  const view = openOnboarding("/onboarding?step=task");
  expect(await whoSaid(view)).toBe("Personal Assistant");
  await view.findByLabelText("You're all set, Maya.");
  await waitFor(() =>
    expect(found(view, "[data-first-task-box]").innerHTML).toContain(
      "What would you like me to do?",
    ),
  );
});

const phaseOf = (view: OnboardingView) =>
  view.container
    .querySelector("[data-first-task-phase]")
    ?.getAttribute("data-first-task-phase");

test("with reduce motion the whole conversation is there on the first frame", async () => {
  serveOnboarding("cloud-member");
  const view = openOnboarding("/onboarding?step=task");
  expect(await whoSaid(view)).toBe("General Assistant");
  expect(phaseOf(view)).toBe("3");
  expect(found(view, "[data-first-task-box]").closest("[inert]")).toBeNull();
  expect(found(view, "[data-first-task]").closest("[inert]")).toBeNull();
});

test("inside the app's frame as it draws while it loads, still rather than pulsing", async () => {
  serveOnboarding("cloud-member");
  const view = openOnboarding("/onboarding?step=task");
  await whoSaid(view);
  const frame = found(view, "[data-slot=sidebar-wrapper]");
  expect(frame.contains(found(view, "[data-first-task-phase]"))).toBe(true);
  expect(frame.className).toContain("[&_[data-slot=skeleton]]:animate-none");
});

test("the suggestions are our decision card: one row each, the connected app's first, and Start task", async () => {
  serveOnboarding("cloud-member", { connected: ["composio-gmail"] });
  const view = openOnboarding("/onboarding?step=task");
  const suggestions = await card(view);
  const recap = view.container.querySelector("[data-setup-recap]");
  expect(recap?.compareDocumentPosition(suggestions) ?? 0).toBe(
    Node.DOCUMENT_POSITION_FOLLOWING,
  );
  expect(suggestions.querySelector("[data-slot=decision-card]")).not.toBeNull();
  expect(suggestions.textContent).toContain("Pick your first task");
  expect(suggestions.textContent).toContain(
    "Or write a task of your own below.",
  );
  const rows = [
    ...suggestions.querySelectorAll<HTMLInputElement>("input[type=radio]"),
  ];
  expect(rows).toHaveLength(3);
  expect(rows[0].getAttribute("aria-label")).toBe("Triage my inbox");
  expect(rows[0].checked).toBe(true);
  await startTask(view);
});

test("with motion, the suggestions and the box are on the page from the start and can't be reached before their turn", async () => {
  serveOnboarding("cloud-member");
  const view = openOnboarding("/onboarding?step=task", { motion: true });
  await whoSaid(view);
  expect(
    found(view, "[data-first-task-box]").closest("[inert]"),
  ).not.toBeNull();
  expect(found(view, "[data-first-task]").closest("[inert]")).not.toBeNull();
});

test("in the middle the Bot is drawn at its size there, not a small one blown up", async () => {
  serveOnboarding("cloud-member");
  const view = openOnboarding("/onboarding?step=task", { motion: true });
  await whoSaid(view);
  const middle = await waitFor(() =>
    found(view, "[data-first-task-who-middle]"),
  );
  expect(phaseOf(view)).toBe("0");
  // Laid out larger by a zoom, with no scale: WebKit stretched the scaled one's pixels.
  const zoomed = middle.querySelector<HTMLElement>("[style*=zoom]");
  expect(zoomed?.style.zoom).toBe("2.5");
  expect(middle.style.transform).toBe("");
  // Its orb's silk is the picture for the size it shows at (55px), not the header's 22px.
  const silk = middle.querySelector(".bot-orb-silk")?.getAttribute("href");
  const headerSilk = found(
    view,
    "[data-first-task-orb] .bot-orb-silk",
  ).getAttribute("href");
  expect(silk).not.toBe(headerSilk);
  expect(silk).toContain("48");
  // The header's Bot waits unseen under it, to travel once the pair moves.
  expect(found(view, "[data-first-task-who]").style.visibility).toBe("hidden");
});

test("a slow Bots list holds the greeting back, so nothing jumps when the Bot arrives", async () => {
  const server = serveOnboarding("cloud-member");
  let answer = () => {};
  server.botsHeld = new Promise<void>((done) => {
    answer = done;
  });
  const view = openOnboarding("/onboarding?step=task", { motion: true });
  const greeting = await waitFor(() =>
    found(view, "[data-first-task-greeting]"),
  );
  // Waiting for the answer: in its place, but not playing and not read.
  expect(greeting.closest("[inert]")).not.toBeNull();
  expect(phaseOf(view)).toBe("0");
  answer();
  expect(await whoSaid(view)).toBe("General Assistant");
  await waitFor(() =>
    expect(
      found(view, "[data-first-task-greeting]").closest("[inert]"),
    ).toBeNull(),
  );
});

test("the Bot in the conversation's header, the greeting in its column, the box in the composer's", async () => {
  serveOnboarding("cloud-member");
  const view = openOnboarding("/onboarding?step=task");
  await whoSaid(view);
  // The header's orb, at the size a conversation's header draws it.
  expect(
    found(view, "[data-first-task-orb] .bot-orb").getAttribute("style"),
  ).toContain("22px");
  expect(
    found(view, "[data-first-task-greeting]").closest(".max-w-3xl"),
  ).not.toBeNull();
  expect(
    found(view, "[data-first-task-box]").closest("[data-slot=composer-column]"),
  ).not.toBeNull();
});

test("Start task finishes onboarding once and hands the picked task's words to home", async () => {
  const server = serveOnboarding("cloud-member", {
    connected: ["composio-gmail"],
  });
  const view = openOnboarding("/onboarding?step=task");
  const suggestions = await card(view);
  const second =
    suggestions.querySelectorAll<HTMLInputElement>("input[type=radio]")[1];
  fireEvent.click(second);
  const button = await startTask(view);
  fireEvent.click(button);
  fireEvent.click(button);
  await home(view);
  expect(server.completions).toBe(1);
  expect(handedTo(view)).toBe(second.getAttribute("aria-label") ?? "");
  expect(view.router.state.location.searchStr).toBe("");
});

/*
 * Home runs the task as it opens, so Start task is where the card is checked, as Look now and the
 * message box check it: with the free trial used up and no card, the dialog says why, onboarding
 * stays where it is and nothing is handed home.
 */
test("Start task with no card stops at the card check, and hands nothing home", async () => {
  const server = serveOnboarding("cloud-member");
  const view = openOnboarding("/onboarding?step=task");
  const button = await startTask(view);
  queryClient.setQueryData(planKeys.current(), {
    required: true,
    status: "none",
    trialEndsAt: null,
    renewsAt: null,
    addCardUrl: null,
    freeRunsAllowance: 50,
  });
  fireEvent.click(button);
  expect(cardNeededShown()).toBeTrue();
  hideCardNeeded();
  await settleReactWork();
  expect(view.router.state.location.pathname).toBe("/onboarding");
  expect(server.completions).toBe(0);
  expect(handedTo(view)).toBeUndefined();
});

test("what was typed in the box goes the same way", async () => {
  serveOnboarding("cloud-member");
  const view = openOnboarding("/onboarding?step=task");
  await whoSaid(view);
  const box = await waitFor(() =>
    found(view, '[data-first-task-box] [role="textbox"]'),
  );
  const user = userEvent.setup({ document: box.ownerDocument });
  await user.click(box);
  await user.keyboard("Find me a dentist");
  await user.click(view.getByLabelText("Send message"));
  await home(view);
  expect(handedTo(view)).toBe("Find me a dentist");
});

test("a completion that fails says so, and Start task still works", async () => {
  const server = serveOnboarding("cloud-member");
  server.failing.add("complete");
  const view = openOnboarding("/onboarding?step=task");
  const button = await startTask(view);
  fireEvent.click(button);
  await view.findByRole("alert");
  expect(view.router.state.location.pathname).toBe("/onboarding");
  expect(view.router.state.location.state).not.toHaveProperty("firstTaskRun");
  expect(
    server.onboardingEvents.some(
      ({ body }) => body.step === "task" && body.action === "left",
    ),
  ).toBe(false);
  const submitted = () =>
    server.onboardingEvents
      .filter(({ body }) => body.step === "task" && body.action === "sent")
      .map(({ body }) => body.properties as Record<string, unknown>);
  await waitFor(() => expect(submitted()).toHaveLength(1));
  const [failed] = submitted();
  server.failing.delete("complete");
  await waitFor(() => expect(button.disabled).toBe(false));
  fireEvent.click(button);
  await home(view);
  expect(server.completions).toBe(1);
  await waitFor(() => expect(submitted()).toHaveLength(2));
  const [, retried] = submitted();
  expect(retried?.onboardingAttemptId).toBe(failed?.onboardingAttemptId);
  expect(retried?.runId).not.toBe(failed?.runId);
  expect(view.router.state.location.state).toMatchObject({
    firstTaskRun: { runId: retried?.runId },
  });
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
