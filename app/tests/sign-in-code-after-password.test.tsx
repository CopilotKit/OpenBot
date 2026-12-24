import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { SignInForm } from "@/components/passwords/sign-in-form";
import { queryClient } from "@/query-client";
import { settleReactWork } from "./settle-react-work";

/**
 * "All MFA codes are after the fact, none are during or before."
 *
 * The private sign-in form, rendered for real against a server that behaves like the passwords
 * routes: it asks for a username and password and nothing else, and only once the server says the
 * site sent a code (`code_required`) does it ask for that code, on its own, and send it on its own.
 */

beforeAll(() => GlobalRegistrator.register());
afterEach(() => {
  cleanup();
  queryClient.clear();
});
afterAll(async () => {
  await settleReactWork();
  GlobalRegistrator.unregister();
});

const originalFetch = global.fetch;
afterEach(() => {
  global.fetch = originalFetch;
});

const PASSWORD = "correct-horse-battery-staple";
const CODE = "731904";
const ID = "request-mfa";

/** Where the API answers a person's own sign-in requests. */
const SIGN_IN_REQUESTS =
  "/api/v2/organizations/default/people/me/sign-in-requests";

type Challenge = { kind: string; channel: string | null } | null;

/** A 409 as the API sends one, with the sentence a person reads. */
function conflict(detail: string) {
  return Response.json(
    {
      type: "https://open.bot/errors/conflict",
      title: "The request conflicts with the current state.",
      status: 409,
      detail,
      code: "CONFLICT",
      category: "conflict",
      retryable: false,
      requestId: "req_test",
      traceId: "trace_test",
    },
    {
      status: 409,
      headers: { "content-type": "application/problem+json" },
    },
  );
}

function serving(
  start: { status?: string; challenge?: Challenge } = {},
  /** How `/check` answers: moves the state on, or refuses with a sentence. */
  onCheck?: (
    state: { status: string; outcome: string | null; challenge?: Challenge },
    body: Record<string, unknown>,
  ) => string | undefined,
) {
  const state = {
    id: ID,
    botId: "default",
    origin: "https://www.portal.example",
    reason: null,
    status: start.status ?? "pending",
    method: null as string | null,
    outcome: null as string | null,
    threadId: null,
    toolCallId: null,
    controlRequestId: null,
    createdAt: "2026-10-12T10:00:00Z",
    expiresAt: "2026-10-12T10:15:00Z",
    resolvedAt: null,
    fillingUntil: null,
    passwordManager: true,
    savedLogins: [],
    // An older server leaves it out altogether.
    ...(start.challenge !== undefined ? { challenge: start.challenge } : {}),
  } as {
    status: string;
    outcome: string | null;
    method: string | null;
    challenge?: Challenge;
  } & Record<string, unknown>;
  const posted: { path: string; body: Record<string, unknown> }[] = [];
  global.fetch = Object.assign(
    async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = new URL(String(input), "http://127.0.0.1").pathname;
      if (init?.method === "POST") {
        const body = JSON.parse(String(init.body ?? "{}"));
        posted.push({ path, body });
        if (path.endsWith("/check")) {
          const refused = onCheck?.(state, body);
          if (refused) return conflict(refused);
        } else if (path.endsWith("/submit")) {
          state.status = "code_required";
          state.method = "typed";
        } else if (path.endsWith("/code") && body.code === CODE) {
          state.status = "signed_in";
          state.outcome = "Signed in to https://portal.example.";
        } else if (path.endsWith("/code")) {
          state.outcome =
            "The site did not accept that code. Check it, or ask the site for a new one, and try again.";
          return conflict(state.outcome);
        }
        return Response.json({ signInRequest: state });
      }
      if (path === `${SIGN_IN_REQUESTS}/${ID}`)
        return Response.json({ signInRequest: state });
      return Response.json({ detail: "Not found" }, { status: 404 });
    },
    { preconnect: originalFetch.preconnect },
  );
  return { state, posted };
}

test("asks for the login first, and for the code only once the site has sent one", async () => {
  const server = serving();
  const user = userEvent.setup({ document });
  const tree = render(
    <QueryClientProvider client={queryClient}>
      <SignInForm requestId={ID} />
    </QueryClientProvider>,
  );
  const password = await tree.findByLabelText("Password");
  expect(tree.getByLabelText("Username or email")).toBeDefined();
  // Nothing about a code before the site has asked for one.
  expect(tree.queryByLabelText(/code/i)).toBeNull();
  expect(tree.queryByText(/verification code/i)).toBeNull();

  await user.type(
    tree.getByLabelText("Username or email"),
    "alice@portal.example",
  );
  await user.type(password, PASSWORD);
  await user.click(tree.getByRole("button", { name: /^Sign in$/ }));

  await tree.findByText(
    "The site sent a verification code. Enter it to finish signing in.",
  );
  // The login form is gone, and its password with it; one field is left: the code.
  expect(tree.queryByLabelText("Password")).toBeNull();
  const code = tree.getByLabelText("Verification code");
  expect(server.posted[0]?.path).toBe(`${SIGN_IN_REQUESTS}/${ID}/submit`);
  expect(server.posted[0]?.body).not.toHaveProperty("code");

  // A wrong code says so and keeps asking.
  await user.type(code, "000000");
  await user.click(tree.getByRole("button", { name: /Finish signing in/ }));
  await tree.findAllByText(/did not accept that code/);
  expect(tree.getByLabelText("Verification code")).toBeDefined();

  await user.type(tree.getByLabelText("Verification code"), CODE);
  await user.click(tree.getByRole("button", { name: /Finish signing in/ }));
  await tree.findByText("Signed in");
  await waitFor(() => expect(server.posted).toHaveLength(3));
  expect(server.posted.slice(1).map((post) => post.path)).toEqual([
    `${SIGN_IN_REQUESTS}/${ID}/code`,
    `${SIGN_IN_REQUESTS}/${ID}/code`,
  ]);
  // The code step carries the code and nothing else: no password is sent twice.
  expect(server.posted[2]?.body).toEqual({ code: CODE });
});

function form() {
  return render(
    <QueryClientProvider client={queryClient}>
      <SignInForm requestId={ID} />
    </QueryClientProvider>,
  );
}

/*
 * Atai, LinkedIn on 1.2.14: the site took the password and emailed a code. The code step says where
 * the code went, when the page said, so the person knows where to look. Wording is what is under test.
 */
test("the code step says where the site sent the code", async () => {
  const cases: [Challenge | undefined, string][] = [
    [
      { kind: "code", channel: "email" },
      "Enter the code portal.example emailed you",
    ],
    [
      { kind: "code", channel: "sms" },
      "Enter the code portal.example texted you",
    ],
    [
      { kind: "code", channel: "app" },
      "Enter the code from your authenticator app",
    ],
    [{ kind: "code", channel: null }, "Enter the verification code"],
    // An older server sends no challenge at all.
    [undefined, "Enter the verification code"],
    // A channel this app doesn't know yet.
    [
      { kind: "code", channel: "carrier-pigeon" },
      "Enter the verification code",
    ],
  ];
  for (const [challenge, heading] of cases) {
    serving({ status: "code_required", challenge });
    const tree = form();
    await tree.findByRole("heading", { name: heading });
    const code = tree.getByLabelText("Verification code");
    expect(code.getAttribute("autocomplete")).toBe("one-time-code");
    expect(code.getAttribute("inputmode")).toBe("numeric");
    expect(
      tree.getByRole("button", { name: /Take over to finish/ }),
    ).toBeDefined();
    expect(tree.getByRole("button", { name: "Cancel" })).toBeDefined();
    cleanup();
    queryClient.clear();
  }
});

/*
 * A magic link has to open where the sign-in started: the Bot's browser. The person pastes it, it
 * goes in one request to /check and nowhere else, and the field is emptied whatever the answer.
 */
test("an emailed sign-in link is pasted once, sent alone to /check, and cleared", async () => {
  const GOOD = "https://www.portal.example/login/magic?token=abc123";
  const ELSEWHERE = "https://phish.example/login/magic?token=abc123";
  const server = serving(
    {
      status: "approval_required",
      challenge: { kind: "link", channel: "email" },
    },
    (state, body) => {
      if (body.link !== GOOD)
        return "That link isn't for portal.example. Paste the link from the email portal.example sent you.";
      state.status = "signed_in";
      state.outcome = "Signed in to https://www.portal.example.";
      state.challenge = null;
      return undefined;
    },
  );
  const user = userEvent.setup({ document });
  const tree = form();
  await tree.findByRole("heading", {
    name: "Open the link portal.example emailed you",
  });
  // Nothing asks for a password or a code on this step.
  expect(tree.queryByLabelText("Password")).toBeNull();
  expect(tree.queryByLabelText("Verification code")).toBeNull();
  const field = tree.getByLabelText("Sign-in link") as HTMLInputElement;
  expect(field.type).toBe("url");
  expect(
    tree.getByRole("button", { name: /Take over to finish/ }),
  ).toBeDefined();

  // A link for another site is refused, said, and not kept.
  await user.type(field, ELSEWHERE);
  await user.click(
    tree.getByRole("button", { name: /Open in the Bot's browser/ }),
  );
  await tree.findByRole("alert");
  await waitFor(() =>
    expect(
      (tree.getByLabelText("Sign-in link") as HTMLInputElement).value,
    ).toBe(""),
  );

  await user.type(tree.getByLabelText("Sign-in link"), GOOD);
  await user.click(
    tree.getByRole("button", { name: /Open in the Bot's browser/ }),
  );
  await tree.findByRole("heading", { name: "Signed in" });
  expect(tree.queryByLabelText("Sign-in link")).toBeNull();
  expect(server.posted.map((post) => post.path)).toEqual([
    `${SIGN_IN_REQUESTS}/${ID}/check`,
    `${SIGN_IN_REQUESTS}/${ID}/check`,
  ]);
  expect(server.posted.map((post) => post.body)).toEqual([
    { link: ELSEWHERE },
    { link: GOOD },
  ]);
});

/*
 * "Check your phone": the site waits for the sign-in to be approved on another device. The form
 * looks again on its own every few seconds, moves on once the server says signed in, and stops.
 */
test("an approval on the phone is looked at again by itself, and the looking stops once signed in", async () => {
  let looks = 0;
  const server = serving(
    {
      status: "approval_required",
      challenge: { kind: "approve", channel: "app" },
    },
    (state) => {
      looks += 1;
      // Still waiting the first time; approved by the second.
      if (looks >= 2) {
        state.status = "signed_in";
        state.outcome = "Signed in to https://www.portal.example.";
        state.challenge = null;
      }
      return undefined;
    },
  );
  const tree = form();
  await tree.findByRole("heading", {
    name: "Approve the sign-in on your phone",
  });
  expect(tree.getByRole("button", { name: /I've approved it/ })).toBeDefined();
  expect(
    tree.getByRole("button", { name: /Take over to finish/ }),
  ).toBeDefined();
  expect(server.posted).toEqual([]);

  // The first look finds it still waiting: nothing is said, and the step stays.
  await waitFor(() => expect(server.posted).toHaveLength(1), {
    timeout: 7_000,
  });
  expect(tree.queryByRole("alert")).toBeNull();
  expect(
    tree.getByRole("heading", { name: "Approve the sign-in on your phone" }),
  ).toBeDefined();

  await tree.findByRole("heading", { name: "Signed in" }, { timeout: 7_000 });
  expect(server.posted.map((post) => post.path)).toEqual([
    `${SIGN_IN_REQUESTS}/${ID}/check`,
    `${SIGN_IN_REQUESTS}/${ID}/check`,
  ]);
  // A look carries no link.
  for (const post of server.posted) expect(post.body).toEqual({});

  // Signed in: no more looks.
  await new Promise((resolve) => setTimeout(resolve, 6_000));
  expect(server.posted).toHaveLength(2);
}, 30_000);

test("pressing I've approved it looks at once", async () => {
  const server = serving(
    {
      status: "approval_required",
      challenge: { kind: "approve", channel: null },
    },
    (state) => {
      state.status = "signed_in";
      state.outcome = "Signed in to https://www.portal.example.";
      return undefined;
    },
  );
  const user = userEvent.setup({ document });
  const tree = form();
  await user.click(
    await tree.findByRole("button", { name: /I've approved it/ }),
  );
  await tree.findByRole("heading", { name: "Signed in" });
  expect(server.posted.map((post) => post.path)).toEqual([
    `${SIGN_IN_REQUESTS}/${ID}/check`,
  ]);
});

/*
 * A step or a status a newer server knows and this app doesn't still gets something to press, and
 * never the login form again: the site already has the password.
 */
test("a step or a status this app doesn't know yet still has a way through", async () => {
  const server = serving(
    {
      status: "approval_required",
      challenge: { kind: "security_key", channel: null },
    },
    (state) => {
      state.status = "signed_in";
      return undefined;
    },
  );
  const user = userEvent.setup({ document });
  let tree = form();
  await tree.findByRole("heading", {
    name: "Finish the step portal.example asked for",
  });
  expect(tree.queryByLabelText("Password")).toBeNull();
  expect(
    tree.getByRole("button", { name: /Take over to finish/ }),
  ).toBeDefined();
  await user.click(tree.getByRole("button", { name: /I've done it/ }));
  await tree.findByRole("heading", { name: "Signed in" });
  expect(server.posted).toEqual([
    { path: `${SIGN_IN_REQUESTS}/${ID}/check`, body: {} },
  ]);
  cleanup();
  queryClient.clear();

  serving({ status: "passkey_required", challenge: null });
  tree = form();
  await tree.findByRole("heading", {
    name: "Finish signing in to portal.example",
  });
  expect(tree.queryByLabelText("Password")).toBeNull();
  expect(
    tree.getByRole("button", { name: /Take over to finish/ }),
  ).toBeDefined();
  expect(tree.getByRole("button", { name: "Cancel" })).toBeDefined();
});
