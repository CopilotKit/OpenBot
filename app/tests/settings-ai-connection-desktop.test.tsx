/**
 * Settings → AI providers inside OpenBot Desktop: a plan or a sign-in changes the connection
 * with OpenBot running.
 *
 * Before, Change there only asked Desktop to stop OpenBot and reopen its setup window
 * (`change_ai_connection`). Now the page signs in through Desktop, has Desktop start the one engine a
 * plan needs, switches the server, and has Desktop settle to it; a refused switch settles Desktop
 * back to the connection still in use.
 *
 * The IPC Tauri injects stands in for Desktop's page commands as the contract names them
 * (desktop_page.rs: `ai_providers`, `begin_plan_sign_in`, `finish_plan_sign_in`,
 * `prepare_ai_connection`, `settle_ai_connection`), and `fetch` answers the API as
 * api/openapi.yaml says, every body checked against the generated schemas. The General page, its
 * queries and its mutation are the real ones.
 */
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
import { cleanup, render, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ComponentType } from "react";
import { ThemeProvider } from "@/components/theme-provider";
import { finishesInDesktop } from "@/lib/ai-connection/desktop";
import type { AiConnection } from "@/lib/api/generated/model";
import {
  GetAiConnectionResponse,
  ReplaceAiConnectionBody,
} from "@/lib/api/generated/models/models.zod";
import { modelKeys } from "@/lib/models/queries";
import { queryClient } from "@/query-client";
import { Route as ProvidersRoute } from "@/routes/_authed/settings/providers";
import { settleReactWork } from "./settle-react-work";

const AI_CONNECTION = "/api/v2/organizations/default/ai-connection";

const OPENAI_KEY: AiConnection = {
  provider: "openai",
  login: "api-key",
  model: null,
  endpointHost: null,
  keySet: true,
  ready: true,
  source: "stored",
  editable: true,
  saved: [{ provider: "openai", login: "api-key", endpointHost: null }],
  changedAt: "2026-11-14T09:00:00.000Z",
};

const ENGINE_NOT_READY = {
  type: "https://open.bot/errors/ai-connection-refused",
  title: "OpenBot couldn't use that connection.",
  status: 422,
  detail: "Claude hasn't started yet. Try again in a moment.",
  code: "AI_CONNECTION_ENGINE_NOT_READY",
  category: "validation",
  retryable: true,
  requestId: "req_test",
  traceId: "trace_test",
};

/**
 * Claude's authorize address as Desktop answers it: the loopback redirect, which finishes on its
 * own, or Claude's code page, from a Desktop older than that (it ignores `redirect`).
 */
function claudeAuthorize(redirectUri: string) {
  const url = new URL("https://claude.com/cai/oauth/authorize");
  for (const [name, value] of [
    ["code", "true"],
    ["client_id", "9d1c250a-e61b-44d9-88ed-5944d1962f5e"],
    ["response_type", "code"],
    ["redirect_uri", redirectUri],
    ["scope", "user:inference"],
    ["code_challenge", "challenge"],
    ["code_challenge_method", "S256"],
    ["state", "state"],
  ])
    url.searchParams.set(name, value);
  return url.toString();
}
const LOOPBACK = claudeAuthorize("http://localhost:53682/callback");
const MANUAL = claudeAuthorize(
  "https://platform.claude.com/oauth/code/callback",
);

let connection: AiConnection;
let refuse: boolean;
/**
 * What `prepare_ai_connection` rejects with when set: Desktop's Problem (`said` + `detail`), so the
 * dialog can show the technical details the setup sentence points at.
 */
let prepareRefusal: { said: string; detail?: string } | null;
/** The sign-ins Desktop runs that this server says it serves (the deployment answer's `desktopSignIns`). */
let served: string[] | undefined;
/** What this Desktop answers `begin_plan_sign_in` for Claude with. */
let claudeUrl: string;
/** Everything Desktop and the server were asked, in order. */
let calls: { what: string; args?: unknown }[];

/** What was asked of the AI connection: the rest of General reads its own things. */
const AI_CALLS = new Set([
  "ai_providers",
  "begin_plan_sign_in",
  "finish_plan_sign_in",
  "cancel_plan_sign_in",
  "begin_provider_sign_in",
  "finish_provider_sign_in",
  "prepare_ai_connection",
  "replaceAiConnection",
  "settle_ai_connection",
  "change_ai_connection",
]);
const aiCalls = () => calls.filter((call) => AI_CALLS.has(call.what));

async function shellInvoke(command: string, args?: Record<string, unknown>) {
  const what = command.replace("plugin:openbot-desktop|", "");
  calls.push({ what, args });
  switch (what) {
    case "ai_providers":
      return [];
    case "begin_plan_sign_in":
      return { url: claudeUrl };
    case "begin_provider_sign_in":
      return {
        ...(args?.provider === "trustedrouter"
          ? {
              attemptId: "tr-attempt",
              url: "https://trustedrouter.com/v1/auth?callback_url=http%3A%2F%2F127.0.0.1%3A54321%2Foauth%2Fcallback%3Fstate%3Ds&code_challenge=c&code_challenge_method=S256&key_label=OpenBot",
            }
          : {
              attemptId: "cloudflare-attempt",
              url: "https://dash.cloudflare.com/oauth2/auth?synthetic=1",
            }),
        userCode: null,
      };
    /*
     * Nothing handed back where the session stays in the file Desktop wrote for the server
     * (Cloudflare); the key TrustedRouter's sign-in minted, for the page to send on.
     */
    case "finish_provider_sign_in":
      return args?.attemptId === "tr-attempt"
        ? { apiKey: "sk-tr-v1-synthetic" }
        : null;
    case "cancel_provider_sign_in":
    case "finish_plan_sign_in":
    case "cancel_plan_sign_in":
    case "settle_ai_connection":
      return null;
    case "prepare_ai_connection":
      if (prepareRefusal) throw prepareRefusal;
      return { ready: true };
  }
  throw `command ${command} not found`;
}

const originalFetch = global.fetch;

beforeAll(() => GlobalRegistrator.register({ url: "http://127.0.0.1:3010/" }));
beforeEach(() => {
  calls = [];
  refuse = false;
  prepareRefusal = null;
  served = ["xai", "cloudflare"];
  connection = OPENAI_KEY;
  claudeUrl = LOOPBACK;
  (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__ = {
    invoke: shellInvoke,
    transformCallback: () => 0,
  };
  // The sign-in page opens in the browser; nothing to open here.
  window.open = () => null;
  global.fetch = Object.assign(
    async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(input), "http://127.0.0.1:3010/");
      // What this OpenBot offers: here, only which Desktop sign-ins it serves.
      if (url.pathname.endsWith("/deployment"))
        return Response.json(served ? { desktopSignIns: served } : {});
      if (url.pathname !== AI_CONNECTION)
        return new Response(null, { status: 404 });
      if ((init?.method ?? "GET") === "GET")
        return Response.json(GetAiConnectionResponse.parse(connection));
      const body = JSON.parse(String(init?.body));
      calls.push({ what: "replaceAiConnection", args: body });
      const input_ = ReplaceAiConnectionBody.parse(body);
      if (refuse)
        return new Response(JSON.stringify(ENGINE_NOT_READY), {
          status: 422,
          headers: { "content-type": "application/problem+json" },
        });
      connection = {
        ...OPENAI_KEY,
        provider: input_.provider,
        login: input_.login,
        model: "model" in input_ ? (input_.model ?? null) : null,
        endpointHost:
          "baseUrl" in input_ && input_.baseUrl
            ? new URL(input_.baseUrl).host
            : null,
        changedAt: "2026-11-17T23:30:00.000Z",
      };
      return Response.json(GetAiConnectionResponse.parse(connection));
    },
    { preconnect: originalFetch.preconnect },
  );
});
afterEach(() => {
  cleanup();
  queryClient.clear();
  global.fetch = originalFetch;
  delete (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__;
});
afterAll(async () => {
  await settleReactWork();
  await GlobalRegistrator.unregister();
});

function renderProviders() {
  const Page = ProvidersRoute.options.component as ComponentType;
  return render(
    <QueryClientProvider client={queryClient}>
      <ThemeProvider>
        <Page />
      </ThemeProvider>
    </QueryClientProvider>,
  );
}

/** Open the AI model row, choose Change, then Anthropic, and start the Claude plan's sign-in. */
async function startClaude(view: ReturnType<typeof renderProviders>) {
  await userEvent.click(
    await view.findByRole("button", { name: /Uses your OpenAI API key/ }),
  );
  const dialog = await view.findByRole("dialog");
  await userEvent.click(within(dialog).getByRole("button", { name: "Change" }));
  await userEvent.click(
    await within(dialog).findByRole("button", { name: /^Anthropic/ }),
  );
  // Inside Desktop the plan is offered, first, as at setup.
  await userEvent.click(
    await within(dialog).findByRole("button", {
      name: "Sign in with Anthropic",
    }),
  );
  return dialog;
}

/**
 * Sign in with the Claude plan: approved in the browser, which comes back to Desktop. The sign-in
 * switches to it at once, with nothing else pressed.
 */
async function signInWithClaude(view: ReturnType<typeof renderProviders>) {
  return startClaude(view);
}

test("a Claude plan: signed in, its engine started alone, the server switched, Desktop settled, and OpenBot never stopped", async () => {
  const view = renderProviders();
  const dialog = await signInWithClaude(view);
  await within(dialog).findByText("Connected to Anthropic");
  // Nothing to paste: the sign-in finished on its own.
  expect(within(dialog).queryByLabelText("Code from your browser")).toBeNull();

  const asked = aiCalls();
  expect(asked.map((call) => call.what)).toEqual([
    "ai_providers",
    "begin_plan_sign_in",
    "finish_plan_sign_in",
    "prepare_ai_connection",
    "replaceAiConnection",
    "settle_ai_connection",
  ]);
  expect(asked[1]?.args).toEqual({ plan: "claude", redirect: "loopback" });
  expect(asked[2]?.args).toEqual({ plan: "claude" });
  expect(asked[3]?.args).toEqual({ provider: "anthropic", login: "plan" });
  expect(asked[4]?.args).toEqual({ provider: "anthropic", login: "plan" });
  expect(asked[5]?.args).toEqual({ provider: "anthropic", login: "plan" });
  expect(calls.map((call) => call.what)).not.toContain("change_ai_connection");
});

/**
 * A Desktop older than Claude's loopback sign-in ignores `redirect` and sends Claude's code page:
 * the page keeps its paste box, and finishes with the code the person brings back.
 */
test("a Claude plan in an older Desktop: the code Claude's page shows is pasted, as before", async () => {
  claudeUrl = MANUAL;
  const view = renderProviders();
  const dialog = await startClaude(view);
  await userEvent.type(
    await within(dialog).findByLabelText("Code from your browser"),
    "code#state",
  );
  await userEvent.click(within(dialog).getByRole("button", { name: "Finish" }));
  // Finish signs in and switches at once.
  await within(dialog).findByText("Connected to Anthropic");
  const asked = aiCalls();
  expect(asked.map((call) => call.what)).toEqual([
    "ai_providers",
    "begin_plan_sign_in",
    "finish_plan_sign_in",
    "prepare_ai_connection",
    "replaceAiConnection",
    "settle_ai_connection",
  ]);
  expect(asked[2]?.args).toEqual({ plan: "claude", code: "code#state" });
});

/** The rule that picks between the two, read off the address Desktop answered. */
test("a Claude sign-in finishes in Desktop only when its redirect comes back to this computer", () => {
  expect(finishesInDesktop(LOOPBACK)).toBe(true);
  expect(
    finishesInDesktop(claudeAuthorize("http://127.0.0.1:53682/callback")),
  ).toBe(true);
  expect(finishesInDesktop(MANUAL)).toBe(false);
  // What a Desktop before both answered in tests: no redirect named at all.
  expect(finishesInDesktop("https://claude.ai/oauth/authorize?code=true")).toBe(
    false,
  );
  expect(
    finishesInDesktop(claudeAuthorize("https://localhost.example/callback")),
  ).toBe(false);
  expect(finishesInDesktop("not an address")).toBe(false);
});

/*
 * Cloudflare's row has one way in, the sign-in, which Desktop runs. The model goes to the server
 * under the name AI Gateway knows it by, and no key ever passes through the page.
 */
test("a Cloudflare sign-in: signed in through Desktop, and the server switched to its gateway model", async () => {
  const view = renderProviders();
  await userEvent.click(
    await view.findByRole("button", { name: /Uses your OpenAI API key/ }),
  );
  const dialog = await view.findByRole("dialog");
  await userEvent.click(within(dialog).getByRole("button", { name: "Change" }));
  // Cloudflare is behind Show more, after the six every picker shows first.
  await userEvent.click(
    await within(dialog).findByRole("button", { name: "Show more" }),
  );
  await userEvent.click(
    await within(dialog).findByRole("button", { name: /^Cloudflare/ }),
  );
  // One way in, so no tabs to choose between.
  expect(within(dialog).queryByRole("tablist")).toBeNull();
  await userEvent.click(
    await within(dialog).findByRole("button", {
      name: "Sign in with Cloudflare",
    }),
  );
  // The sign-in switches at once, and asks for no model: the connection names the one new Bots
  // run on.
  await within(dialog).findByText("Connected to Cloudflare");
  expect(within(dialog).queryByLabelText("Model name")).toBeNull();

  const asked = aiCalls();
  expect(asked.map((call) => call.what)).toEqual([
    "ai_providers",
    "begin_provider_sign_in",
    "finish_provider_sign_in",
    // No engine to start first: that is a plan's, and this session is served by the server itself.
    "replaceAiConnection",
    "settle_ai_connection",
  ]);
  expect(asked[1]?.args).toEqual({ provider: "cloudflare" });
  expect(asked[2]?.args).toEqual({ attemptId: "cloudflare-attempt" });
  expect(asked[3]?.args).toEqual({
    provider: "cloudflare",
    login: "oauth",
    model: "openai/gpt-5.5",
  });
  expect(asked[4]?.args).toMatchObject({
    provider: "cloudflare",
    login: "oauth",
  });
});

/*
 * Desktop can be newer than the OpenBot it started. Signed in to Cloudflare on a server that does
 * not serve it, every model call would be refused, so the row is offered only where the server names
 * the sign-in: not on one that names xAI's alone, nor on one from before it named any.
 */
test.each([
  ["names xAI's alone", ["xai"]],
  ["is from before it named any", undefined],
])(
  "a server that %s is not offered Cloudflare's sign-in, and xAI's stays",
  async (_, names) => {
    served = names;
    const view = renderProviders();
    await userEvent.click(
      await view.findByRole("button", { name: /Uses your OpenAI API key/ }),
    );
    const dialog = await view.findByRole("dialog");
    await userEvent.click(
      within(dialog).getByRole("button", { name: "Change" }),
    );
    await within(dialog).findByRole("button", { name: /^Grok/ });
    // Every row behind Show more, open: Cloudflare is not among them either.
    await userEvent.click(
      await within(dialog).findByRole("button", { name: "Show more" }),
    );
    await within(dialog).findByRole("button", { name: /^LiteLLM/ });
    await settleReactWork();
    expect(
      within(dialog).queryByRole("button", { name: /^Cloudflare/ }),
    ).toBeNull();
    await userEvent.click(
      within(dialog).getByRole("button", { name: /^Grok/ }),
    );
    expect(
      await within(dialog).findByRole("tab", { name: "Sign in" }),
    ).toBeDefined();
  },
);

test("a refused switch says why in one sentence, and Desktop settles back to the connection still in use", async () => {
  refuse = true;
  const view = renderProviders();
  const dialog = await signInWithClaude(view);
  // The switch the sign-in makes at once is refused: why, in the dialog, still signed in.
  const alert = await within(dialog).findByRole("alert");
  expect(within(dialog).getByText("Signed in to Anthropic.")).toBeDefined();
  expect(alert.textContent).toBe(
    "Claude hasn't started yet. Try again in a moment.",
  );
  await waitFor(() =>
    expect(aiCalls().at(-1)).toEqual({
      what: "settle_ai_connection",
      args: { provider: "openai", login: "api-key" },
    }),
  );
  expect(calls.map((call) => call.what)).not.toContain("change_ai_connection");
});

/**
 * Prepare keeps Problem.detail for the page (#2258): the setup sentence promises details below, and
 * the dialog shows them behind Technical details instead of dropping them at the IPC boundary.
 */
test("a prepare failure shows Desktop's sentence and its technical details", async () => {
  const refusal = {
    said: "Something went wrong while setting OpenBot up. The details below are worth sending to whoever set this up.",
    detail: "compose up: engine refused: port 4202 is already allocated",
  };
  prepareRefusal = refusal;
  const view = renderProviders();
  const dialog = await signInWithClaude(view);
  await userEvent.click(
    within(dialog).getByRole("button", { name: "Connect" }),
  );
  const alert = await within(dialog).findByRole("alert");
  expect(alert.textContent).toContain(refusal.said);
  expect(
    within(alert).getByText("Technical details").closest("details"),
  ).toBeDefined();
  expect(alert.textContent).toContain(refusal.detail);
  // Prepare refused before the server switch; settle restores the connection still in use.
  expect(aiCalls().map((call) => call.what)).toContain("prepare_ai_connection");
  expect(aiCalls().map((call) => call.what)).not.toContain(
    "replaceAiConnection",
  );
  expect(aiCalls().at(-1)).toEqual({
    what: "settle_ai_connection",
    args: { provider: "openai", login: "api-key" },
  });
});

test("after a switch, the models a person may pick and each conversation's pick are read again", async () => {
  queryClient.setQueryData(modelKeys.catalogue, { models: [] });
  queryClient.setQueryData(modelKeys.conversation("channel-1"), {
    model: "gpt-6.1-pro",
    effort: null,
  });
  const view = renderProviders();
  const dialog = await signInWithClaude(view);
  await within(dialog).findByText("Connected to Anthropic");
  expect(queryClient.getQueryState(modelKeys.catalogue)?.isInvalidated).toBe(
    true,
  );
  expect(
    queryClient.getQueryState(modelKeys.conversation("channel-1"))
      ?.isInvalidated,
  ).toBe(true);
  // And the row under the dialog reads the new connection.
  await userEvent.click(within(dialog).getByRole("button", { name: "Done" }));
  await view.findByRole("button", { name: /Signed in with your Claude plan/ });
});

test("TrustedRouter signs in through Desktop, mints a key, and connects at once with nothing else pressed", async () => {
  const view = renderProviders();
  await userEvent.click(
    await view.findByRole("button", { name: /Uses your OpenAI API key/ }),
  );
  const dialog = await view.findByRole("dialog");
  await userEvent.click(within(dialog).getByRole("button", { name: "Change" }));
  // TrustedRouter is behind Show more, after the six every picker shows first.
  await userEvent.click(
    await within(dialog).findByRole("button", { name: "Show more" }),
  );
  await userEvent.click(
    await within(dialog).findByRole("button", { name: /^TrustedRouter/ }),
  );
  expect(
    within(dialog)
      .getByRole("tab", { name: "Sign in" })
      .getAttribute("aria-selected"),
  ).toBe("true");
  await userEvent.click(
    within(dialog).getByRole("button", { name: "Sign in with TrustedRouter" }),
  );
  await within(dialog).findByText("Connected to TrustedRouter");
  expect(dialog.textContent).not.toContain("sk-tr-v1-synthetic");

  const asked = aiCalls();
  expect(asked.map((call) => call.what)).toEqual([
    "ai_providers",
    "begin_provider_sign_in",
    "finish_provider_sign_in",
    "replaceAiConnection",
    "settle_ai_connection",
  ]);
  expect(asked[1]?.args).toEqual({ provider: "trustedrouter" });
  expect(asked[2]?.args).toEqual({ attemptId: "tr-attempt" });
  expect(asked[3]?.args).toEqual({
    provider: "trustedrouter",
    login: "endpoint",
    apiKey: "sk-tr-v1-synthetic",
    baseUrl: "https://api.trustedrouter.com/v1",
    model: "anthropic/claude-sonnet-5.5",
  });
  expect(asked[4]?.args).toEqual({
    provider: "trustedrouter",
    login: "endpoint",
    model: "anthropic/claude-sonnet-5.5",
    endpointHost: "api.trustedrouter.com",
  });
});
