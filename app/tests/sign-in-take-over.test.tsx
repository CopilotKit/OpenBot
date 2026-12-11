import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { CopilotKitProvider, useCopilotKit } from "@copilotkit/react-core/v2";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import {
  cleanup,
  fireEvent,
  render,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { type ComponentType, useEffect, useState } from "react";
import { ComputerControlButton } from "@/components/computer/computer-controls";
import {
  onDriveRequest,
  takeDriveRequest,
  useOpenComputerOnRequest,
} from "@/lib/computers/panel-view";
import { SignInTool } from "@/lib/copilot/sign-in-tool";
import { settleReactWork } from "./settle-react-work";

/**
 * A private sign-in handed to the person's hands, in the conversation, through the card the SDK keeps.
 *
 * Heidi's HubSpot sign-in (8 December): her account signs in with Google, so the request was taken
 * over. "Open the Bot's browser" was a link to the Bot's own page, which left the conversation (and
 * crashed on the way). Once the request's time passed the list left it out, though nothing had
 * closed it, and the card read "Waiting for you to sign in" with nothing to press.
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

const TOOL_CALL_ID = "call-sign-in";
const SITE = "https://app-na2.hubspot.com";
const BOT = "hubspot-bot";
const GOOGLE =
  "app-na2.hubspot.com signs you in with Google. Take over to finish signing in there.";
const base = {
  id: "request-1",
  botId: BOT,
  origin: SITE,
  reason: null,
  status: "pending",
  method: null,
  outcome: null as string | null,
  threadId: "thread",
  toolCallId: TOOL_CALL_ID,
  controlRequestId: null as string | null,
  createdAt: "2026-12-08T16:18:00Z",
  expiresAt: "2026-12-08T16:33:00Z",
  resolvedAt: null,
  passwordManager: false,
  savedLogins: [],
};
const takenOver = {
  ...base,
  status: "taken_over",
  outcome: GOOGLE,
  controlRequestId: "control-1",
};

const SIGN_IN_REQUESTS =
  "/api/v2/organizations/default/people/me/sign-in-requests";

/** Every write the page sent, by path. */
const submits: string[] = [];

/** The API, answering with the requests still open and the one request by id. */
function serving(
  open: (typeof base)[],
  one: typeof base = open[0] ?? base,
  submitted?: { status: number; body: unknown },
) {
  submits.length = 0;
  global.fetch = Object.assign(
    async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = new URL(String(input), "http://127.0.0.1").pathname;
      if (init?.method === "POST") submits.push(path);
      if (path === SIGN_IN_REQUESTS)
        return Response.json({ signInRequests: open, nextCursor: null });
      if (path === `${SIGN_IN_REQUESTS}/${one.id}/submit` && submitted)
        return Response.json(submitted.body, { status: submitted.status });
      if (
        path === `${SIGN_IN_REQUESTS}/${one.id}` &&
        (init?.method ?? "GET") === "GET"
      )
        return Response.json({ signInRequest: one });
      return Response.json({ detail: "Not found" }, { status: 404 });
    },
    { preconnect: originalFetch.preconnect },
  );
}

type Renderer = ComponentType<Record<string, unknown>>;

class Registry {
  copilotkit?: ReturnType<typeof useCopilotKit>["copilotkit"];
  get renderer() {
    return this.copilotkit?.renderToolCalls.find(
      (candidate) => candidate.name === "computer_request_sign_in",
    )?.render as Renderer | undefined;
  }
}

function Capture({ kept }: { kept: Registry }) {
  kept.copilotkit = useCopilotKit().copilotkit;
  return null;
}

/**
 * A conversation with this Bot, as the channel route has it: the call's card, and the Computer panel
 * it owns, which opens on a request to see the Bot's screen.
 */
function Conversation({
  kept,
  Panel,
}: {
  kept: Registry;
  /** What the Computer panel draws once open; a line saying it opened, by default. */
  Panel?: ComponentType;
}) {
  const [screen, setScreen] = useState(false);
  useOpenComputerOnRequest(BOT, () => setScreen(true));
  // The SDK registers the renderer after the first render, and tells nobody: look again until then.
  const [, look] = useState(0);
  const Kept = kept.renderer;
  useEffect(() => {
    if (Kept) return;
    const again = setInterval(() => look((n) => n + 1), 20);
    return () => clearInterval(again);
  }, [Kept]);
  return (
    <>
      <SignInTool />
      <Capture kept={kept} />
      {Kept ? (
        <Kept
          name="computer_request_sign_in"
          args={{ site: SITE }}
          // The server holds this call: its run stopped on the server's own wait.
          status="complete"
          result={JSON.stringify({ waiting: true })}
          toolCallId={TOOL_CALL_ID}
        />
      ) : null}
      {screen ? Panel ? <Panel /> : <p>The Bot's screen</p> : null}
    </>
  );
}

/**
 * The Computer panel beside the conversation, as the channel route has it: the wheel's button, and its screen opened
 * full size when the person asks to drive (`driveComputer`), as `ComputerView` opens it.
 */
function DrivablePanel() {
  const [fullSize, setFullSize] = useState(() => takeDriveRequest(BOT));
  useEffect(
    () =>
      onDriveRequest((asked) => {
        if (asked === BOT && takeDriveRequest(BOT)) setFullSize(true);
      }),
    [],
  );
  return (
    <section aria-label="Computer">
      {fullSize ? <p>The Bot's screen, full size</p> : null}
      <ComputerControlButton computerId={BOT} />
    </section>
  );
}

function open(kept: Registry, Panel?: ComponentType) {
  const root = createRootRoute();
  const router = createRouter({
    history: createMemoryHistory({ initialEntries: ["/channel/c1"] }),
    routeTree: root.addChildren([
      createRoute({
        getParentRoute: () => root,
        path: "/channel/$channelId",
        component: () => <Conversation kept={kept} Panel={Panel} />,
      }),
      createRoute({
        getParentRoute: () => root,
        path: "/bot",
        component: () => <p>The Bot's own page</p>,
      }),
    ]),
  });
  const view = render(
    <QueryClientProvider
      client={
        new QueryClient({ defaultOptions: { queries: { retry: false } } })
      }
    >
      <CopilotKitProvider>
        <RouterProvider router={router as never} />
      </CopilotKitProvider>
    </QueryClientProvider>,
  );
  return { view, router };
}

/** The card drawn once the SDK has registered the tool's renderer. */
async function drawn(kept: Registry, _view: ReturnType<typeof render>) {
  await waitFor(() => expect(kept.renderer).toBeDefined());
}

test("a taken-over sign-in keeps its control, and opens the Bot's browser beside the conversation", async () => {
  // Past its quarter hour, still open: the server keeps it listed while it is open.
  serving([takenOver]);
  const kept = new Registry();
  const { view, router } = open(kept);
  await drawn(kept, view);

  fireEvent.click(
    await view.findByRole(
      "button",
      { name: /Open private sign-in/ },
      { timeout: 4000 },
    ),
  );
  const dialog = await view.findByRole("dialog");
  // Why it is the person's to finish, said once.
  await within(dialog).findByText(GOOGLE);
  expect(within(dialog).getAllByText(GOOGLE)).toHaveLength(1);
  within(dialog).getByRole("button", { name: "I've signed in" });
  within(dialog).getByRole("button", { name: "Cancel" });

  fireEvent.click(
    within(dialog).getByRole("button", { name: "Open the Bot's browser" }),
  );
  await view.findByText("The Bot's screen");
  expect(router.state.location.pathname).toBe("/channel/c1");
  await waitFor(() => expect(view.queryByRole("dialog")).toBeNull());
  expect(view.queryByText("The Bot's own page")).toBeNull();
});

/*
 * Sam (10 December, OpenBot Desktop 1.2.14): "Take over to sign in" stopped on a step of its own, "Sign in by hand",
 * whose "Open the Bot's browser" showed a small picture beside the conversation with "Take control" still to press,
 * and "I've signed in" left behind in the dialog. ChatGPT, Gemini and Chrome put the person at the wheel of the
 * agent's browser with that one press, and handing it back is how they say they are done.
 */
test("Take over to sign in puts the person at the wheel of the Bot's browser in one press, and I've signed in is there", async () => {
  const CONTROL = "control-1";
  let request: typeof base = base;
  let control = {
    holder: "bot" as "bot" | "human",
    since: "2026-12-10T15:17:00Z",
    requested: false,
    transitioning: false,
    resumeSnapshotRequired: false,
    recoveryRequired: false,
    request: undefined as
      | {
          id: string;
          status: string;
          reason: string;
          source: string;
          createdAt: string;
          updatedAt: string;
        }
      | undefined,
  };
  const writes: { path: string; body: unknown }[] = [];
  global.fetch = Object.assign(
    async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = new URL(String(input), "http://127.0.0.1").pathname;
      const method = init?.method ?? "GET";
      const body: unknown = init?.body ? JSON.parse(String(init.body)) : null;
      if (method === "POST") writes.push({ path, body });
      if (path === SIGN_IN_REQUESTS)
        return Response.json({ signInRequests: [request], nextCursor: null });
      if (path === `${SIGN_IN_REQUESTS}/${base.id}/take-over`) {
        // The server asks for a person at the Bot's computer, for this sign-in (`handBrowser`).
        request = { ...base, status: "taken_over", controlRequestId: CONTROL };
        control = {
          ...control,
          requested: true,
          request: {
            id: CONTROL,
            status: "waiting",
            reason: `Sign in to ${SITE}`,
            source: "bot",
            createdAt: control.since,
            updatedAt: control.since,
          },
        };
        return Response.json({ signInRequest: request });
      }
      if (path === `${SIGN_IN_REQUESTS}/${base.id}`)
        return Response.json({ signInRequest: request });
      if (path.endsWith(`/computers/${BOT}/control/take`) && control.request) {
        control = {
          ...control,
          holder: "human",
          requested: false,
          request: { ...control.request, status: "taken" },
        };
        return Response.json(control);
      }
      if (
        path.endsWith(`/computers/${BOT}/control/release`) &&
        control.request
      ) {
        // Handing back the sign-in's own request finishes the sign-in (`handedBack`).
        control = {
          ...control,
          holder: "bot",
          request: { ...control.request, status: "completed" },
        };
        request = { ...request, status: "signed_in" };
        return Response.json(control);
      }
      if (path.endsWith(`/computers/${BOT}/control`))
        return Response.json(control);
      return Response.json({ detail: "Not found" }, { status: 404 });
    },
    { preconnect: originalFetch.preconnect },
  );

  const kept = new Registry();
  const { view, router } = open(kept, DrivablePanel);
  await drawn(kept, view);
  fireEvent.click(
    await view.findByRole(
      "button",
      { name: /Open private sign-in/ },
      { timeout: 4000 },
    ),
  );
  const dialog = await view.findByRole("dialog");
  fireEvent.click(
    await within(dialog).findByRole("button", { name: "Take over to sign in" }),
  );

  // One press: the wheel taken for the sign-in's own request, the dialog gone, the Bot's browser open full size.
  await view.findByText("The Bot's screen, full size");
  await waitFor(() => expect(view.queryByRole("dialog")).toBeNull());
  expect(view.queryByText("Sign in by hand")).toBeNull();
  expect(
    writes
      .filter((write) => write.path.endsWith("/control/take"))
      .map((write) => write.body),
  ).toEqual([{ requestId: CONTROL }]);
  expect(router.state.location.pathname).toBe("/channel/c1");

  // On that screen, the person says they are signed in: the hand-back of the sign-in's request.
  const computer = within(view.getByRole("region", { name: "Computer" }));
  fireEvent.click(
    await computer.findByRole("button", { name: "I've signed in" }),
  );
  await computer.findByRole("button", { name: "Take control" });
  expect(
    writes
      .filter((write) => write.path.endsWith("/control/release"))
      .map((write) => write.body),
  ).toEqual([{ requestId: CONTROL }]);
});

/*
 * Taken over, then reloaded: the person still holds the wheel for this sign-in, and "Open the Bot's browser" in the
 * card's dialog opens the screen again without asking the computer for a wheel already in their hands.
 */
test("Open the Bot's browser while already at the wheel for the sign-in opens it, and takes nothing", async () => {
  const held = {
    holder: "human",
    heldBy: "usr_me",
    since: "2026-12-10T15:17:00Z",
    requested: false,
    transitioning: false,
    resumeSnapshotRequired: false,
    recoveryRequired: false,
    reason: `Sign in to ${SITE}`,
    request: {
      id: "control-1",
      status: "taken",
      reason: `Sign in to ${SITE}`,
      source: "bot",
      createdAt: "2026-12-10T15:17:00Z",
      updatedAt: "2026-12-10T15:17:00Z",
    },
  };
  const writes: string[] = [];
  global.fetch = Object.assign(
    async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = new URL(String(input), "http://127.0.0.1").pathname;
      if ((init?.method ?? "GET") === "POST") writes.push(path);
      if (path === SIGN_IN_REQUESTS)
        return Response.json({ signInRequests: [takenOver], nextCursor: null });
      if (path === `${SIGN_IN_REQUESTS}/${takenOver.id}`)
        return Response.json({ signInRequest: takenOver });
      if (path.endsWith(`/computers/${BOT}/control`))
        return Response.json(held);
      return Response.json({ detail: "Not found" }, { status: 404 });
    },
    { preconnect: originalFetch.preconnect },
  );
  const kept = new Registry();
  const { view } = open(kept, DrivablePanel);
  await drawn(kept, view);
  fireEvent.click(
    await view.findByRole(
      "button",
      { name: /Open private sign-in/ },
      { timeout: 4000 },
    ),
  );
  const dialog = await view.findByRole("dialog");
  fireEvent.click(
    await within(dialog).findByRole("button", {
      name: "Open the Bot's browser",
    }),
  );
  await view.findByText("The Bot's screen, full size");
  expect(writes.filter((path) => path.endsWith("/control/take"))).toEqual([]);
});

test("a held sign-in whose request has ended says so, never waiting with nothing to press", async () => {
  // Closed at its time, or left behind once the conversation went on: no longer listed.
  serving([]);
  const kept = new Registry();
  const { view } = open(kept);
  await drawn(kept, view);
  await view.findByText("Sign-in ended", undefined, { timeout: 4000 });
  expect(view.queryByText("Waiting for you to sign in")).toBeNull();
  expect(
    view.queryByRole("button", { name: /Open private sign-in/ }),
  ).toBeNull();
});

test("a refused login is said once, not over the form and again under it", async () => {
  const refused = {
    ...base,
    outcome:
      "The site still shows a password field, so the login was probably not accepted.",
  };
  serving([refused], refused, {
    status: 409,
    body: {
      type: "about:blank",
      title: "Conflict",
      status: 409,
      detail: refused.outcome,
    },
  });
  const kept = new Registry();
  const { view } = open(kept);
  await drawn(kept, view);
  fireEvent.click(
    await view.findByRole(
      "button",
      { name: /Open private sign-in/ },
      { timeout: 4000 },
    ),
  );
  const dialog = await view.findByRole("dialog");
  const user = userEvent.setup({ document });
  await user.type(
    await within(dialog).findByLabelText("Password"),
    "wrong-password",
  );
  await user.click(within(dialog).getByRole("button", { name: /^Sign in$/ }));
  await waitFor(() =>
    expect(submits).toEqual([`${SIGN_IN_REQUESTS}/${refused.id}/submit`]),
  );
  // Answered: the button is back, and the refusal is on screen.
  await within(dialog).findByRole("button", { name: "Sign in" });
  await waitFor(() =>
    expect(within(dialog).getAllByText(refused.outcome).length).toBeGreaterThan(
      0,
    ),
  );
  await new Promise((resolve) => setTimeout(resolve, 100));
  expect(within(dialog).getAllByText(refused.outcome)).toHaveLength(1);
  expect(within(dialog).getAllByRole("alert")).toHaveLength(1);
});

/*
 * W.build (9 December): the dialog said a refusal over the form and again under it. The two were
 * kept apart by comparing their words, so whenever the request's outcome and the press's refusal
 * were not the very same string, both were drawn. Here the request still carries an earlier
 * attempt's outcome when the press is refused: one notice, the press's own, and nothing else.
 */
test("a press refused while the request still says an earlier attempt's outcome is one notice, the press's", async () => {
  const earlier = {
    ...base,
    outcome: "The last sign-in attempt did not finish. Try again.",
  };
  const REFUSAL =
    "The site still shows a password field, so the login was probably not accepted.";
  serving([earlier], earlier, {
    status: 409,
    body: {
      type: "https://open.bot/errors/conflict",
      title: "Conflict",
      status: 409,
      detail: REFUSAL,
      code: "CONFLICT",
    },
  });
  const kept = new Registry();
  const { view } = open(kept);
  await drawn(kept, view);
  fireEvent.click(
    await view.findByRole(
      "button",
      { name: /Open private sign-in/ },
      { timeout: 4000 },
    ),
  );
  const dialog = await view.findByRole("dialog");
  // Before any press, the request's own outcome is the notice.
  await within(dialog).findByText(earlier.outcome);
  expect(within(dialog).getAllByRole("alert")).toHaveLength(1);
  const user = userEvent.setup({ document });
  await user.type(
    await within(dialog).findByLabelText("Password"),
    "wrong-password",
  );
  await user.click(within(dialog).getByRole("button", { name: /^Sign in$/ }));
  await within(dialog).findByText(REFUSAL);
  await within(dialog).findByRole("button", { name: "Sign in" });
  await new Promise((resolve) => setTimeout(resolve, 100));
  expect(within(dialog).getAllByRole("alert")).toHaveLength(1);
  expect(within(dialog).queryByText(earlier.outcome)).toBeNull();
});
