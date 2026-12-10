import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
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
import { cleanup, render, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { SignInForm } from "@/components/passwords/sign-in-form";
import { useOpenComputerOnRequest } from "@/lib/computers/panel-view";
import {
  type OnePasswordFilled,
  onePasswordKeys,
} from "@/lib/desktop/onepassword";
import { queryClient } from "@/query-client";
import {
  type DesktopShellOptions,
  installDesktopShell,
  removeDesktopShell,
  type ShellCall,
} from "./desktop-shell.fixture";
import { settleReactWork } from "./settle-react-work";

/**
 * "Fill from 1Password" on the private sign-in form, inside OpenBot Desktop only.
 *
 * The real `SignInForm`, against a server that answers like the passwords routes and a desktop window that answers
 * like OpenBot Desktop. The page offers the choice only when the desktop says it can fill, hands the desktop the
 * request's id and nothing else, never posts a login itself, and shows how it went: the server's own status once the
 * desktop has filled, or the desktop's sentence when it didn't.
 */

beforeAll(() => GlobalRegistrator.register());
afterEach(() => {
  cleanup();
  queryClient.clear();
  removeDesktopShell();
});
afterAll(async () => {
  await settleReactWork();
  GlobalRegistrator.unregister();
});

const originalFetch = global.fetch;
afterEach(() => {
  global.fetch = originalFetch;
});

const ID = "request-1password";
const SIGN_IN_REQUESTS =
  "/api/v2/organizations/default/people/me/sign-in-requests";
const FILL = "plugin:openbot-desktop|onepassword_fill";
const AVAILABLE = "plugin:openbot-desktop|onepassword_available";
const NOT_FILLED = "Nothing was filled from 1Password.";
const LOCKED = "1Password is locked. Unlock it, then try again.";
const WRONG = "That login didn't work.";

/**
 * A server that answers like the passwords routes. `answering` may answer a POST itself, given the last part of its
 * path (`submit`, `take-over`, ...) and the request's state; otherwise the POST answers with the request as it is.
 */
function serving({
  passwordManager = true,
  answering,
}: {
  passwordManager?: boolean;
  answering?: (
    action: string,
    state: { status: string; outcome: string | null },
  ) => Response | Promise<Response> | undefined;
} = {}) {
  const state = {
    id: ID,
    botId: "default",
    origin: "https://portal.example",
    reason: null,
    status: "pending",
    method: null as string | null,
    outcome: null as string | null,
    threadId: null,
    toolCallId: null,
    controlRequestId: null,
    createdAt: "2026-10-12T10:00:00Z",
    expiresAt: "2026-10-12T10:15:00Z",
    resolvedAt: null,
    fillingUntil: null,
    passwordManager,
    savedLogins: [],
  };
  const posted: string[] = [];
  global.fetch = Object.assign(
    async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = new URL(String(input), "http://127.0.0.1").pathname;
      if (init?.method && init.method !== "GET") {
        posted.push(path);
        const answer = await answering?.(path.split("/").at(-1) ?? "", state);
        return answer ?? Response.json({ signInRequest: state });
      }
      if (path === `${SIGN_IN_REQUESTS}/${ID}`)
        return Response.json({ signInRequest: state });
      return Response.json({ detail: "Not found" }, { status: 404 });
    },
    { preconnect: originalFetch.preconnect },
  );
  return { state, posted };
}

/** The form on a page of its own, in a router: the take-over step links to the Bot's browser. */
/** The form in a conversation, whose Computer panel the Bot's browser opens in on a take-over. */
function InConversation() {
  useOpenComputerOnRequest("default", () => undefined);
  return <SignInForm requestId={ID} />;
}

function renderForm() {
  const root = createRootRoute({ component: Outlet });
  const form = createRoute({
    path: "/",
    getParentRoute: () => root,
    component: InConversation,
  });
  const router = createRouter({
    routeTree: root.addChildren([form]),
    history: createMemoryHistory({ initialEntries: ["/"] }),
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router as never} />
    </QueryClientProvider>,
  );
}

/** A desktop window whose 1Password commands answer as `onepassword` and `fill` say. */
function desktop(
  fill: DesktopShellOptions["fill"],
  onepassword: DesktopShellOptions["onepassword"] = { available: true },
) {
  return installDesktopShell({ onepassword, fill });
}

const fillCalls = (calls: ShellCall[]) =>
  calls.filter((call) => call.command === FILL);

/** Once the page has its answer to whether it can fill: before then, a missing button proves nothing. */
const answered = (can: boolean) =>
  waitFor(() => {
    const state = queryClient.getQueryState(onePasswordKeys.available);
    expect(state?.status).toBe("success");
    expect(state?.data).toBe(can);
  });

const alerts = (tree: ReturnType<typeof renderForm>) =>
  tree.queryAllByRole("alert").map((alert) => alert.textContent);

test("a plain browser is not offered Fill from 1Password", async () => {
  serving();
  const tree = renderForm();
  await tree.findByLabelText("Password");
  await answered(false);
  await settleReactWork();
  expect(tree.queryByText("Fill from 1Password")).toBeNull();
  expect(tree.queryByRole("button", { name: /1Password/ })).toBeNull();
});

test("a desktop app without the command is not offered it", async () => {
  serving();
  const shell = desktop(undefined, null);
  const tree = renderForm();
  await tree.findByLabelText("Password");
  await answered(false);
  expect(shell.calls.map((call) => call.command)).toContain(AVAILABLE);
  await settleReactWork();
  expect(tree.queryByRole("button", { name: /1Password/ })).toBeNull();
});

test("a desktop that can't fill is not offered it", async () => {
  serving();
  const shell = desktop(undefined, { available: false });
  const tree = renderForm();
  await tree.findByLabelText("Password");
  await answered(false);
  expect(shell.calls.map((call) => call.command)).toContain(AVAILABLE);
  await settleReactWork();
  expect(tree.queryByRole("button", { name: /1Password/ })).toBeNull();
});

test("the desktop fills with the request's id alone; the page posts nothing and shows the server's status", async () => {
  const server = serving();
  const shell = desktop(async (): Promise<OnePasswordFilled> => {
    server.state.status = "signed_in";
    server.state.method = "typed";
    server.state.outcome = "Signed in to https://portal.example.";
    return { status: "signed_in", outcome: server.state.outcome };
  });
  const user = userEvent.setup({ document });
  const tree = renderForm();
  const button = await tree.findByRole("button", {
    name: "Fill from 1Password",
  });
  expect(
    tree.getByText(
      "OpenBot Desktop asks 1Password for your login for https://portal.example. You pick it and confirm in OpenBot Desktop, and it goes straight into the Bot's browser.",
    ),
  ).toBeDefined();

  // A login typed before choosing 1Password is never part of the desktop's call.
  await user.type(tree.getByLabelText("Username or email"), "alice");
  await user.type(tree.getByLabelText("Password"), "typed-not-sent");
  await user.click(button);

  await tree.findByText("Signed in");
  expect(tree.getByText("Signed in to https://portal.example.")).toBeDefined();
  const calls = fillCalls(shell.calls);
  expect(calls).toHaveLength(1);
  expect(calls[0]?.args).toEqual({ signInRequestId: ID });
  expect(JSON.stringify(shell.calls)).not.toContain("typed-not-sent");
  expect(JSON.stringify(shell.calls)).not.toContain("alice");
  expect(server.posted).toEqual([]);
});

test("the button waits on the desktop, and the typed password is untouched by the fill", async () => {
  serving();
  let answer: (filled: OnePasswordFilled) => void = () => {};
  desktop(
    () =>
      new Promise<OnePasswordFilled>((resolve) => {
        answer = resolve;
      }),
  );
  const user = userEvent.setup({ document });
  const tree = renderForm();
  const button = await tree.findByRole("button", {
    name: "Fill from 1Password",
  });
  await user.type(tree.getByLabelText("Password"), "kept-locally");
  await user.click(button);
  const waiting = await tree.findByRole("button", {
    name: "Waiting for you in OpenBot Desktop…",
  });
  expect(waiting.hasAttribute("disabled")).toBe(true);
  // The other answers wait too: one at a time.
  expect(
    tree.getByRole("button", { name: /^Sign in$/ }).hasAttribute("disabled"),
  ).toBe(true);
  answer({ status: "pending", outcome: null });
  await tree.findByRole("button", { name: "Fill from 1Password" });
  expect((tree.getByLabelText("Password") as HTMLInputElement).value).toBe(
    "kept-locally",
  );
});

test("another answer still waiting on the server keeps Fill from 1Password from starting", async () => {
  let answer: (response: Response) => void = () => {};
  serving({
    answering: (action) =>
      action === "submit"
        ? new Promise<Response>((resolve) => {
            answer = resolve;
          })
        : undefined,
  });
  const shell = desktop(async () => ({ status: "pending", outcome: null }));
  const user = userEvent.setup({ document });
  const tree = renderForm();
  const fill = await tree.findByRole("button", { name: "Fill from 1Password" });
  await user.type(tree.getByLabelText("Password"), "on-its-way");
  await user.click(tree.getByRole("button", { name: /^Sign in$/ }));
  await tree.findByRole("button", { name: "Signing in…" });
  expect(fill.hasAttribute("disabled")).toBe(true);
  await user.click(fill);
  expect(fillCalls(shell.calls)).toEqual([]);

  answer(Response.json({ detail: WRONG, status: 422 }, { status: 422 }));
  await waitFor(() => expect(fill.hasAttribute("disabled")).toBe(false));
});

test("a site that sends a code after the fill gets the existing code step", async () => {
  const server = serving();
  desktop(async () => {
    server.state.status = "code_required";
    server.state.method = "typed";
    return { status: "code_required", outcome: null };
  });
  const user = userEvent.setup({ document });
  const tree = renderForm();
  await user.click(
    await tree.findByRole("button", { name: "Fill from 1Password" }),
  );
  await tree.findByLabelText("Verification code");
  expect(server.posted).toEqual([]);
});

test("the desktop's refusal shows in the form's alert", async () => {
  serving();
  desktop(() => Promise.reject(LOCKED));
  const user = userEvent.setup({ document });
  const tree = renderForm();
  await user.click(
    await tree.findByRole("button", { name: "Fill from 1Password" }),
  );
  await waitFor(() => expect(alerts(tree)).toEqual([LOCKED]));
});

test("nothing filled shows the same way", async () => {
  const server = serving();
  desktop(() => Promise.reject(NOT_FILLED));
  const user = userEvent.setup({ document });
  const tree = renderForm();
  await user.click(
    await tree.findByRole("button", { name: "Fill from 1Password" }),
  );
  await waitFor(() => expect(alerts(tree)).toEqual([NOT_FILLED]));
  expect(tree.getByLabelText("Password")).toBeDefined();
  expect(server.posted).toEqual([]);
});

test("a refusal shows beside what the server said of the last attempt", async () => {
  const server = serving();
  server.state.outcome = WRONG;
  desktop(() => Promise.reject(LOCKED));
  const user = userEvent.setup({ document });
  const tree = renderForm();
  await user.click(
    await tree.findByRole("button", { name: "Fill from 1Password" }),
  );
  await waitFor(() => expect(alerts(tree)).toEqual([WRONG, LOCKED]));
});

test("a fill refused after another answer failed shows the fill's own sentence, not the old one", async () => {
  serving({
    answering: (action) =>
      action === "submit"
        ? Response.json({ detail: WRONG, status: 422 }, { status: 422 })
        : undefined,
  });
  desktop(() => Promise.reject(LOCKED));
  const user = userEvent.setup({ document });
  const tree = renderForm();
  const fill = await tree.findByRole("button", { name: "Fill from 1Password" });
  await user.type(tree.getByLabelText("Password"), "wrong-password");
  await user.click(tree.getByRole("button", { name: /^Sign in$/ }));
  await waitFor(() => expect(alerts(tree)).toEqual([WRONG]));

  await user.click(fill);
  await waitFor(() => expect(alerts(tree)).toEqual([LOCKED]));
});

test("a refused fill says nothing on the code step a typed login then reaches", async () => {
  serving({
    answering: (action, state) => {
      if (action !== "submit") return undefined;
      state.status = "code_required";
      return Response.json({ signInRequest: state });
    },
  });
  desktop(() => Promise.reject(NOT_FILLED));
  const user = userEvent.setup({ document });
  const tree = renderForm();
  await user.click(
    await tree.findByRole("button", { name: "Fill from 1Password" }),
  );
  await waitFor(() => expect(alerts(tree)).toEqual([NOT_FILLED]));

  await user.type(tree.getByLabelText("Password"), "typed-after");
  await user.click(tree.getByRole("button", { name: /^Sign in$/ }));
  await tree.findByLabelText("Verification code");
  await settleReactWork();
  expect(alerts(tree)).toEqual([]);
});

test("a refused fill says nothing on the take-over step either", async () => {
  serving({
    answering: (action, state) => {
      if (action !== "take-over") return undefined;
      state.status = "taken_over";
      return Response.json({ signInRequest: state });
    },
  });
  desktop(() => Promise.reject(NOT_FILLED));
  const user = userEvent.setup({ document });
  const tree = renderForm();
  await user.click(
    await tree.findByRole("button", { name: "Fill from 1Password" }),
  );
  await waitFor(() => expect(alerts(tree)).toEqual([NOT_FILLED]));

  await user.click(tree.getByRole("button", { name: "Take over to sign in" }));
  await tree.findByText("Sign in by hand");
  await settleReactWork();
  expect(alerts(tree)).toEqual([]);
});

test("offered with the Password manager switch off too, since a fill never saves", async () => {
  serving({ passwordManager: false });
  desktop(async () => ({ status: "pending", outcome: null }));
  const tree = renderForm();
  await tree.findByRole("button", { name: "Fill from 1Password" });
  expect(tree.queryByText("Save to Vault")).toBeNull();
});
