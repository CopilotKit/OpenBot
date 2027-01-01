import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  expect,
  setDefaultTimeout,
  test,
} from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { Message } from "@ag-ui/core";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { HttpResponse, http } from "msw";
import { setupServer } from "msw/node";
import type { ReactNode } from "react";
import { parse } from "yaml";
import { problemTitle } from "@/lib/ai-connection/problem-words";
import type {
  AiConnectionEntry,
  AiConnectionProblem,
} from "@/lib/api/generated/model";
import {
  getCheckAiConnectionMockHandler,
  getCheckPersonalAiConnectionMockHandler,
  getGetAiConnectionMockHandler,
  getGetAiConnectionResponseMock,
  getGetPersonalAiConnectionMockHandler,
  getGetPersonalAiConnectionResponseMock,
} from "@/lib/api/generated/models/models.msw";
import {
  getGetPersonMockHandler,
  getGetPersonResponseMock,
} from "@/lib/api/generated/people/people.msw";
import type { TurnEnding } from "@/lib/copilot/stopped-turn";
import { PICKER_MODE_STORAGE_KEY } from "@/lib/models/picker-mode";
import type { CatalogueConnection, ModelCatalogue } from "@/lib/models/queries";
import { setCurrentOrganization } from "@/lib/organizations/current";
import { queryClient } from "@/query-client";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";
import { mockModuleForThisFile } from "./module-mock";
import { settleReactWork } from "./settle-react-work";
import { vendoredMarkFor } from "./vendored-marks";

// It reads a directory tree, which grows with the repository (scripts/test-timeouts.ts).
setDefaultTimeout(15_000);

await mockModuleForThisFile("@/lib/marks", () => ({
  markFor: vendoredMarkFor,
}));
const { StoppedConnectionNotice } = await import(
  "@/components/channels/stopped-connection-notice"
);
const { ModelPicker } = await import(
  "@/components/channels/composer/model-picker"
);
const { ChatTranscript } = await import(
  "@/components/channels/chat-transcript"
);

/*
 * A run refused because the AI connection it would use can't serve it: the person's own AI account
 * is out of credit, its key was turned down, its model doesn't exist, nothing is connected, a sign-in
 * ended. After the refusal the conversation reads its model choice again; its `stopped` names the
 * connection and why, and the card says so with the one press that fixes it, Check again where a
 * check can clear it, and Choose another model. Driven by the server's state, never by matching the
 * refusal's words, so the same card is drawn after a reload.
 */

const ORG = "/api/v2/organizations/default";
const CHANNEL = "conversation-a";
const SENTENCE = "Your Claude plan sign-in ended. Sign in again to use it.";
const OUT_OF_CREDIT =
  "OpenAI says this account is out of credit or over its spending limit. Add credit or raise the limit, then check again.";

const SOL = { id: "gpt-6.2-sol", label: "GPT-6.2 Sol", vendor: "openai" };
const OPUS = { id: "claude-opus-5-5", label: "Claude Opus 5.5" };

function connection(
  overrides: Partial<CatalogueConnection> &
    Pick<CatalogueConnection, "id" | "provider">,
): CatalogueConnection {
  return {
    owner: "personal",
    login: "plan",
    source: "chatgpt",
    isDefault: false,
    ready: true,
    problem: null,
    default: SOL.id,
    models: [SOL],
    listed: true,
    ...overrides,
  };
}

function catalogueWith(owner: "personal" | "organization"): ModelCatalogue {
  return {
    provider: "openai",
    source: "chatgpt",
    exposure: "all",
    default: SOL.id,
    models: [SOL],
    choosable: true,
    connections: [
      connection({ id: "openai", provider: "openai", isDefault: true, owner }),
      connection({
        id: "anthropic",
        provider: "anthropic",
        source: "claude",
        owner,
        ready: false,
        problem: { code: "sign-in-ended", detail: SENTENCE },
        default: OPUS.id,
        models: [OPUS],
      }),
    ],
  };
}

const server = setupServer(
  http.all("*", () => new HttpResponse(null, { status: 404 })),
);
let choiceReads = 0;

beforeAll(() => {
  GlobalRegistrator.register({ url: "http://openbot.invalid/" });
  server.listen({ onUnhandledRequest: "error" });
  setCurrentOrganization("default");
});
// These tests cover the full list of models and efforts: All models (lib/models/picker-mode.ts).
beforeEach(() => window.localStorage.setItem(PICKER_MODE_STORAGE_KEY, "all"));
afterEach(() => {
  cleanup();
  queryClient.clear();
  server.resetHandlers();
  choiceReads = 0;
});
afterAll(async () => {
  server.close();
  await settleReactWork();
  setCurrentOrganization(undefined);
  GlobalRegistrator.unregister();
}, BROWSER_TEARDOWN_MS);

function servePerson(role: "admin" | "member") {
  const person = getGetPersonResponseMock();
  server.use(
    getGetPersonMockHandler({ ...person, person: { ...person.person, role } }),
  );
}

function serve({
  owner,
  role,
  stopped,
}: {
  owner: "personal" | "organization";
  role: "admin" | "member";
  stopped: boolean;
}) {
  servePerson(role);
  server.use(
    http.get(`*${ORG}/model-catalogue`, () =>
      HttpResponse.json(catalogueWith(owner)),
    ),
    http.get(`*${ORG}/people/me/model-choices/${CHANNEL}`, () => {
      choiceReads += 1;
      return HttpResponse.json({
        model: OPUS.id,
        effort: null,
        connection: "anthropic",
        stopped: stopped
          ? {
              connection: "anthropic",
              problem: { code: "sign-in-ended", detail: SENTENCE },
            }
          : null,
      });
    }),
  );
}

/**
 * The conversation's connection stopped with `problem`: listed in the catalogue as `listed`, and
 * named by the choice's `stopped` until `fixed()` says it works (`stopped` null after).
 */
function serveStopped({
  listed,
  problem,
  role = "member",
  fixed = () => false,
}: {
  listed: CatalogueConnection | null;
  problem: AiConnectionProblem;
  role?: "admin" | "member";
  fixed?: () => boolean;
}) {
  servePerson(role);
  server.use(
    http.get(`*${ORG}/model-catalogue`, () =>
      HttpResponse.json({
        ...catalogueWith(
          listed?.owner === "organization" ? "organization" : "personal",
        ),
        connections: listed
          ? [{ ...listed, ready: false, problem, isDefault: true }]
          : [],
      }),
    ),
    http.get(`*${ORG}/people/me/model-choices/${CHANNEL}`, () => {
      choiceReads += 1;
      return HttpResponse.json({
        model: null,
        effort: null,
        connection: null,
        stopped: fixed() ? null : { connection: listed?.id ?? null, problem },
      });
    }),
  );
}

function entry(
  id: string,
  provider: string,
  problem: AiConnectionProblem | null,
): AiConnectionEntry {
  return {
    id,
    provider,
    login: "api-key",
    model: null,
    endpointHost: null,
    isDefault: true,
    ready: problem === null,
    problem,
    connectedAt: "2026-12-09T09:00:00.000Z",
  };
}

const OPENAI_KEY = connection({
  id: "openai",
  provider: "openai",
  login: "api-key",
  source: "openai",
});

const wrapper = ({ children }: { children: ReactNode }) => (
  <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
);

const user = () => userEvent.setup({ document });

test("a refused run with stopped set draws the card: its sentence, Sign in again and Choose another model", async () => {
  serve({ owner: "personal", role: "member", stopped: true });
  let chose = 0;
  const view = render(
    <StoppedConnectionNotice
      channelId={CHANNEL}
      onChooseModel={() => {
        chose += 1;
      }}
    />,
    { wrapper },
  );
  await view.findByText(SENTENCE);
  expect(choiceReads).toBeGreaterThan(0);
  const signIn = view.getByRole("link", { name: "Sign in again" });
  expect(signIn.getAttribute("href")).toBe(
    "/settings/providers/anthropic?owner=personal",
  );
  // A sign-in that ended isn't cleared by asking the provider again.
  expect(view.queryByRole("button", { name: "Check again" })).toBeNull();
  await user().click(
    view.getByRole("button", { name: "Choose another model" }),
  );
  expect(chose).toBe(1);
});

test("outside a refusal's row, a sentence already said above isn't said twice: only the title and the ways on", async () => {
  serve({ owner: "personal", role: "member", stopped: true });
  const view = render(
    <StoppedConnectionNotice
      channelId={CHANNEL}
      onChooseModel={() => {}}
      said={[SENTENCE]}
    />,
    { wrapper },
  );
  await view.findByRole("link", { name: "Sign in again" });
  expect(view.queryByText(SENTENCE)).toBeNull();
});

test("a member on the organization's connection gets no fix", async () => {
  serve({ owner: "organization", role: "member", stopped: true });
  const view = render(
    <StoppedConnectionNotice channelId={CHANNEL} onChooseModel={() => {}} />,
    { wrapper },
  );
  await view.findByText(SENTENCE);
  expect(view.queryByRole("link")).toBeNull();
  expect(
    view.getByRole("button", { name: "Choose another model" }),
  ).toBeTruthy();
});

test("an admin on the organization's connection gets the fix, to its page in Settings → AI providers", async () => {
  serve({ owner: "organization", role: "admin", stopped: true });
  const view = render(
    <StoppedConnectionNotice channelId={CHANNEL} onChooseModel={() => {}} />,
    { wrapper },
  );
  const signIn = await view.findByRole("link", { name: "Sign in again" });
  expect(signIn.getAttribute("href")).toBe("/settings/providers/anthropic");
});

/*
 * Every problem the server can name gets its card, with the one press that names its fix. The
 * sentence is the server's, drawn as it comes.
 */
test("out of credit on an API key: Add credit opens the provider's own billing page in a new tab", async () => {
  serveStopped({
    listed: OPENAI_KEY,
    problem: { code: "out-of-credit", detail: OUT_OF_CREDIT },
  });
  const view = render(
    <StoppedConnectionNotice channelId={CHANNEL} onChooseModel={() => {}} />,
    { wrapper },
  );
  await view.findByText(OUT_OF_CREDIT);
  const add = view.getByRole("link", { name: "Add credit" });
  expect(add.getAttribute("href")).toBe(
    "https://platform.openai.com/settings/organization/billing/overview",
  );
  expect(add.getAttribute("target")).toBe("_blank");
  expect(add.getAttribute("rel")).toContain("noreferrer");
  expect(view.getByRole("button", { name: "Check again" })).toBeTruthy();
});

test("out of credit where the provider has no one billing page: Add credit goes to the connection's page", async () => {
  serveStopped({
    listed: connection({
      id: "my-gateway",
      provider: "openai-compatible",
      login: "endpoint",
      source: "gateway",
    }),
    problem: {
      code: "out-of-credit",
      detail: "Your gateway is out of credit.",
    },
  });
  const view = render(
    <StoppedConnectionNotice channelId={CHANNEL} onChooseModel={() => {}} />,
    { wrapper },
  );
  const add = await view.findByRole("link", { name: "Add credit" });
  expect(add.getAttribute("href")).toBe(
    "/settings/providers/my-gateway?owner=personal",
  );
  expect(add.getAttribute("target")).toBeNull();
});

test("a key turned down, or gone: Fix your key, to the connection's page", async () => {
  for (const code of ["key-refused", "no-key"]) {
    serveStopped({
      listed: OPENAI_KEY,
      problem: { code, detail: "OpenAI turned down this key." },
    });
    const view = render(
      <StoppedConnectionNotice channelId={CHANNEL} onChooseModel={() => {}} />,
      { wrapper },
    );
    const fix = await view.findByRole("link", { name: "Fix your key" });
    expect(fix.getAttribute("href")).toBe(
      "/settings/providers/openai?owner=personal",
    );
    // Check again only where the provider's own answer made the mark.
    expect(view.queryByRole("button", { name: "Check again" }) !== null).toBe(
      code === "key-refused",
    );
    cleanup();
    queryClient.clear();
    server.resetHandlers();
  }
});

/*
 * FOUND 30 DEC 2026, on a person's own AI server that turned down every run: the card said "Model not
 * found" of a model that exists, over "Choose a model that exists" and "Choose another model" side by
 * side. Each problem another model fixes has its own title and one press for it.
 */
test("a problem another model fixes: its own title, Check again, and one press that chooses a model", async () => {
  const titles = [
    ["model-not-found", "Model not found"],
    ["refuses-runs", "Requests turned down"],
    ["limit-too-small", "Too small for a Bot"],
  ] as const;
  for (const [code, title] of titles) {
    serveStopped({
      listed: OPENAI_KEY,
      problem: { code, detail: `The server's sentence for ${code}.` },
    });
    const view = render(
      <StoppedConnectionNotice channelId={CHANNEL} onChooseModel={() => {}} />,
      { wrapper },
    );
    const choose = await view.findByRole("link", {
      name: "Choose another model",
    });
    expect(choose.getAttribute("href")).toContain(
      "/settings/providers/openai/change",
    );
    expect(view.getByText(title)).toBeTruthy();
    expect(view.getByText(`The server's sentence for ${code}.`)).toBeTruthy();
    // One button per action: the composer's picker isn't offered beside it.
    expect(
      [...view.getAllByRole("link"), ...view.getAllByRole("button")].map(
        (control) => control.textContent,
      ),
    ).toEqual(["Choose another model", "Check again"]);
    cleanup();
    queryClient.clear();
    server.resetHandlers();
  }
});

test("a member on the organization's connection chooses another model for the conversation", async () => {
  serveStopped({
    listed: { ...OPENAI_KEY, owner: "organization" },
    problem: { code: "refuses-runs", detail: "An admin has to choose." },
  });
  let chose = 0;
  const view = render(
    <StoppedConnectionNotice
      channelId={CHANNEL}
      onChooseModel={() => {
        chose += 1;
      }}
    />,
    { wrapper },
  );
  await user().click(
    await view.findByRole("button", { name: "Choose another model" }),
  );
  expect(chose).toBe(1);
  expect(view.queryByRole("link")).toBeNull();
});

test("every reason the API description lists has a title of its own; one this app doesn't know is still drawn", async () => {
  const spec = parse(
    readFileSync(join(import.meta.dir, "../../api/openapi.yaml"), "utf8"),
  ) as {
    components: {
      schemas: {
        AiConnectionProblem: {
          properties: { code: { "x-extensible-enum": string[] } };
        };
      };
    };
  };
  const listed =
    spec.components.schemas.AiConnectionProblem.properties.code[
      "x-extensible-enum"
    ];
  const unknown = problemTitle("a-reason-from-a-newer-server");
  expect(unknown).toBe("Your AI can't run");
  const titles = listed.map(problemTitle);
  expect(listed.filter((code) => problemTitle(code) === unknown)).toEqual([]);
  expect(new Set(titles).size).toBe(listed.length);

  serveStopped({
    listed: OPENAI_KEY,
    problem: {
      code: "a-reason-from-a-newer-server",
      detail: "The server says why.",
    },
  });
  const view = render(
    <StoppedConnectionNotice channelId={CHANNEL} onChooseModel={() => {}} />,
    { wrapper },
  );
  await view.findByRole("link", { name: "Reconnect" });
  expect(view.getByText(unknown)).toBeTruthy();
  expect(view.getByText("The server says why.")).toBeTruthy();
});

test("no AI connected at all: Connect your AI, to the person's own chooser on OpenBot Cloud, and no other model to choose", async () => {
  servePerson("member");
  server.use(
    getGetAiConnectionMockHandler({
      ...getGetAiConnectionResponseMock(),
      editable: false,
    }),
    getGetPersonalAiConnectionMockHandler({
      ...getGetPersonalAiConnectionResponseMock(),
      available: true,
      uses: "none",
    }),
  );
  serveStopped({
    listed: null,
    problem: {
      code: "not-connected",
      detail: "Connect your AI to use Bots.",
    },
  });
  const view = render(
    <StoppedConnectionNotice channelId={CHANNEL} onChooseModel={() => {}} />,
    { wrapper },
  );
  const connect = await view.findByRole("link", { name: "Connect your AI" });
  expect(connect.getAttribute("href")).toBe(
    "/settings/providers/new?owner=personal",
  );
  expect(
    view.queryByRole("button", { name: "Choose another model" }),
  ).toBeNull();
});

/*
 * NO AI ON A COMPANY'S OWN OPENBOT (FOUND 15 DEC 2026). Its configuration names the provider and has
 * no key, and nobody may bring their own: Settings → AI providers has nothing to connect, so the card
 * never offers Connect your AI there. The admin adds the provider's key in Admin, under Vault; a
 * member reads the server's sentence, which says an admin has to, with no press of their own.
 */
const NO_AI_HERE =
  "This organization doesn't have an AI connection yet. An admin can add a model key in Admin, under Vault.";

function serveNoAiOnCompanysOwn(role: "admin" | "member") {
  server.use(
    getGetAiConnectionMockHandler({
      ...getGetAiConnectionResponseMock(),
      editable: false,
      ready: false,
      keySet: false,
    }),
    getGetPersonalAiConnectionMockHandler({
      ...getGetPersonalAiConnectionResponseMock(),
      available: false,
      required: false,
      uses: "none",
    }),
  );
  serveStopped({
    listed: null,
    role,
    problem: { code: "not-connected", detail: NO_AI_HERE },
  });
}

test("no AI on a company's own OpenBot: the admin gets Add a model key, to the Vault, never Connect your AI", async () => {
  serveNoAiOnCompanysOwn("admin");
  const view = render(
    <StoppedConnectionNotice channelId={CHANNEL} onChooseModel={() => {}} />,
    { wrapper },
  );
  const add = await view.findByRole("link", { name: "Add a model key" });
  expect(add.getAttribute("href")).toBe("/admin/credentials/new");
  expect(view.queryByRole("link", { name: "Connect your AI" })).toBeNull();
  expect(
    view.queryByRole("button", { name: "Choose another model" }),
  ).toBeNull();
});

test("no AI on a company's own OpenBot: a member reads that an admin has to, with nothing to press", async () => {
  serveNoAiOnCompanysOwn("member");
  const view = render(
    <StoppedConnectionNotice channelId={CHANNEL} onChooseModel={() => {}} />,
    { wrapper },
  );
  await view.findByText(NO_AI_HERE);
  await settleReactWork();
  expect(view.queryAllByRole("link")).toEqual([]);
  expect(view.queryAllByRole("button")).toEqual([]);
});

/*
 * Check again: one real call with the connection's key, through the generated client. Checking says
 * so on its button; still broken draws the new sentence; working again says so and reads the
 * conversation's model choice again; a failed check says why and can be pressed again.
 */
test("Check again on the person's own connection: checking, then still broken with the provider's new sentence", async () => {
  serveStopped({
    listed: OPENAI_KEY,
    problem: { code: "out-of-credit", detail: OUT_OF_CREDIT },
  });
  const NOW = "OpenAI says this account is over its monthly spending limit.";
  let answer: () => void = () => {};
  const answered = new Promise<void>((resolve) => {
    answer = resolve;
  });
  const checked: string[] = [];
  server.use(
    getCheckPersonalAiConnectionMockHandler(async ({ request }) => {
      checked.push(new URL(request.url).pathname);
      await answered;
      return entry("openai", "openai", { code: "out-of-credit", detail: NOW });
    }),
  );
  const view = render(
    <StoppedConnectionNotice channelId={CHANNEL} onChooseModel={() => {}} />,
    { wrapper },
  );
  await user().click(await view.findByRole("button", { name: "Check again" }));
  const checking = await view.findByRole("button", { name: "Checking…" });
  expect(checking.hasAttribute("disabled")).toBe(true);
  expect(checked).toEqual([`${ORG}/people/me/ai-connections/openai/check`]);
  answer();
  await view.findByText(NOW);
  expect(view.getByRole("status")).toBeTruthy();
  expect(
    view.getByRole("button", { name: "Check again" }).hasAttribute("disabled"),
  ).toBe(false);
});

test("Check again that finds it working: Working again, and the conversation's model choice read again", async () => {
  let fixed = false;
  serveStopped({
    listed: OPENAI_KEY,
    problem: { code: "key-refused", detail: "OpenAI turned down this key." },
    fixed: () => fixed,
  });
  server.use(
    getCheckPersonalAiConnectionMockHandler(() => {
      fixed = true;
      return entry("openai", "openai", null);
    }),
  );
  const view = render(
    <StoppedConnectionNotice channelId={CHANNEL} onChooseModel={() => {}} />,
    { wrapper },
  );
  const press = await view.findByRole("button", { name: "Check again" });
  const readsBefore = choiceReads;
  await user().click(press);
  await view.findByText("Working again.");
  // The model choice is read again, and says the connection runs now; the card stays to say so.
  await waitFor(() => expect(choiceReads).toBeGreaterThan(readsBefore));
  await waitFor(() =>
    expect(
      view.container
        .querySelector('[data-slot="stopped-connection"]')
        ?.getAttribute("data-state"),
    ).toBe("working"),
  );
  expect(view.queryByRole("button", { name: "Check again" })).toBeNull();
  expect(view.queryByRole("link")).toBeNull();
});

test("a member can check the organization's connection, through the organization's check, with no fix of their own", async () => {
  serveStopped({
    listed: { ...OPENAI_KEY, owner: "organization", login: null },
    problem: {
      code: "out-of-credit",
      detail:
        "Your organization's OpenAI account is out of credit. Ask an admin to add credit.",
    },
  });
  const checked: string[] = [];
  server.use(
    getCheckAiConnectionMockHandler(({ request }) => {
      checked.push(new URL(request.url).pathname);
      return entry("openai", "openai", {
        code: "out-of-credit",
        detail: "Still out of credit. Ask an admin to add credit.",
      });
    }),
  );
  const view = render(
    <StoppedConnectionNotice channelId={CHANNEL} onChooseModel={() => {}} />,
    { wrapper },
  );
  await user().click(await view.findByRole("button", { name: "Check again" }));
  await view.findByText("Still out of credit. Ask an admin to add credit.");
  expect(checked).toEqual([`${ORG}/ai-connections/openai/check`]);
  expect(view.queryByRole("link")).toBeNull();
});

test("a check that fails says why and can be pressed again", async () => {
  serveStopped({
    listed: OPENAI_KEY,
    problem: { code: "out-of-credit", detail: OUT_OF_CREDIT },
  });
  server.use(
    http.post(`*${ORG}/people/me/ai-connections/openai/check`, () =>
      HttpResponse.json(
        {
          type: "about:blank",
          title: "Too many requests",
          status: 429,
          detail: "Too many checks. Try again in a minute.",
        },
        {
          status: 429,
          headers: { "Content-Type": "application/problem+json" },
        },
      ),
    ),
  );
  const view = render(
    <StoppedConnectionNotice channelId={CHANNEL} onChooseModel={() => {}} />,
    { wrapper },
  );
  await user().click(await view.findByRole("button", { name: "Check again" }));
  await waitFor(() =>
    expect(
      view.container
        .querySelector('[data-slot="stopped-connection"]')
        ?.getAttribute("data-state"),
    ).toBe("check-failed"),
  );
  expect(
    view.getByRole("button", { name: "Check again" }).hasAttribute("disabled"),
  ).toBe(false);
  // The server's sentence stays, beside why the check didn't happen.
  expect(view.getByText(OUT_OF_CREDIT)).toBeTruthy();
});

const GOOGLE_RETIRED =
  "Google sign-in for Gemini has ended. Add a Gemini API key in Settings under AI providers to keep using Gemini.";

/*
 * A run refused on a Google sign-in OpenBot no longer offers: the server's words, and one press to
 * Google Gemini's API key on the same connection, never a sign-in that can't be made.
 */
test("a run on a retired Google sign-in says so, with Add a Gemini API key straight to its key", async () => {
  serveStopped({
    listed: connection({
      id: "google",
      provider: "google",
      login: "oauth",
      source: "google",
    }),
    problem: { code: "sign-in-retired", detail: GOOGLE_RETIRED },
  });
  const view = render(
    <StoppedConnectionNotice channelId={CHANNEL} onChooseModel={() => {}} />,
    { wrapper },
  );
  await view.findByText(GOOGLE_RETIRED);
  const add = view.getByRole("link", { name: "Add a Gemini API key" });
  expect(add.getAttribute("href")).toBe(
    "/settings/providers/google/change?owner=personal",
  );
});

const RETIRED_SAYS =
  "OpenBot no longer offers this AI provider. Remove it and connect another AI.";
const RETIRED_SAYS_TO_A_MEMBER =
  "OpenBot no longer offers your organization's AI provider. An admin has to connect another one.";

function retired(owner: "personal" | "organization", member = false) {
  return connection({
    id: "retired-ai",
    provider: "retired-ai",
    login: member ? null : "endpoint",
    source: "gateway",
    owner,
    default: "",
    models: [],
    listed: false,
  });
}

test("a run on a provider OpenBot no longer offers says so, with Remove it to its page", async () => {
  serveStopped({
    listed: retired("personal"),
    problem: { code: "provider-retired", detail: RETIRED_SAYS },
  });
  const view = render(
    <StoppedConnectionNotice channelId={CHANNEL} onChooseModel={() => {}} />,
    { wrapper },
  );
  await view.findByText(RETIRED_SAYS);
  const remove = view.getByRole("link", { name: "Remove it" });
  expect(remove.getAttribute("href")).toBe(
    "/settings/providers/retired-ai?owner=personal",
  );
});

test("the organization's retired provider: an admin gets Remove it, a member reads that an admin has to", async () => {
  serveStopped({
    listed: retired("organization"),
    problem: { code: "provider-retired", detail: RETIRED_SAYS },
    role: "admin",
  });
  const admin = render(
    <StoppedConnectionNotice channelId={CHANNEL} onChooseModel={() => {}} />,
    { wrapper },
  );
  const remove = await admin.findByRole("link", { name: "Remove it" });
  expect(remove.getAttribute("href")).toBe("/settings/providers/retired-ai");
  cleanup();
  queryClient.clear();
  server.resetHandlers();

  serveStopped({
    listed: retired("organization", true),
    problem: { code: "provider-retired", detail: RETIRED_SAYS_TO_A_MEMBER },
  });
  const member = render(
    <StoppedConnectionNotice channelId={CHANNEL} onChooseModel={() => {}} />,
    { wrapper },
  );
  await member.findByText(RETIRED_SAYS_TO_A_MEMBER);
  expect(member.queryByRole("link")).toBeNull();
});

test("a refused run with stopped null draws nothing here", async () => {
  serve({ owner: "personal", role: "member", stopped: false });
  const view = render(
    <StoppedConnectionNotice channelId={CHANNEL} onChooseModel={() => {}} />,
    { wrapper },
  );
  await waitFor(() => expect(choiceReads).toBeGreaterThan(0));
  expect(view.container.textContent).toBe("");
});

test("the trigger shows the warning mark while stopped is set, and none after the choice changes", () => {
  const catalogue = catalogueWith("personal");
  const pick = { model: SOL.id, effort: null, connection: "openai" };
  const view = render(
    <ModelPicker
      catalogue={catalogue}
      onChange={() => {}}
      stopped
      value={pick}
    />,
  );
  const trigger = view.getByRole("combobox", { name: /GPT-6.2 Sol/ });
  expect(trigger.getAttribute("aria-label")).toContain("can't run now");
  expect(trigger.querySelector("svg.icon-alert-triangle")).not.toBeNull();
  view.rerender(
    <ModelPicker catalogue={catalogue} onChange={() => {}} value={pick} />,
  );
  const after = view.getByRole("combobox", { name: /GPT-6.2 Sol/ });
  expect(after.getAttribute("aria-label")).not.toContain("can't run now");
  expect(after.querySelector("svg.icon-alert-triangle")).toBeNull();
});

const NO_DEFAULT = "Choose a default AI in Settings so Bots can start work.";

function serveNoDefault(
  role: "admin" | "member",
  owner: "personal" | "organization",
) {
  servePerson(role);
  server.use(
    http.get(`*${ORG}/model-catalogue`, () =>
      HttpResponse.json(catalogueWith(owner)),
    ),
    http.get(`*${ORG}/people/me/model-choices/${CHANNEL}`, () => {
      choiceReads += 1;
      return HttpResponse.json({
        model: null,
        effort: null,
        connection: null,
        stopped: {
          connection: null,
          problem: { code: "no-default", detail: NO_DEFAULT },
        },
      });
    }),
  );
}

test("no default: it says to choose one, with Choose a default into Settings for whoever can fix it", async () => {
  serveNoDefault("member", "personal");
  const view = render(
    <StoppedConnectionNotice channelId={CHANNEL} onChooseModel={() => {}} />,
    { wrapper },
  );
  await view.findByText(NO_DEFAULT);
  const link = view.getByRole("link", { name: "Choose a default" });
  expect(link.getAttribute("href")).toBe("/settings/providers");
  expect(
    view.getByRole("button", { name: "Choose another model" }),
  ).toBeTruthy();
});

test("no default on the organization's connections: a member reads it and gets no link", async () => {
  serveNoDefault("member", "organization");
  const view = render(
    <StoppedConnectionNotice channelId={CHANNEL} onChooseModel={() => {}} />,
    { wrapper },
  );
  await view.findByText(NO_DEFAULT);
  expect(view.queryByRole("link")).toBeNull();
});

/*
 * In the conversation: the card is the refusal. Under a refused turn whose sentence is the server's
 * `stopped`, it takes the place of the refusal's row and says the sentence once; after a reload it
 * is drawn the same, from the refused turns the server keeps.
 */
const messages: Message[] = [
  { id: "u1", role: "user", content: "Summarise my inbox." },
];

test("under a refused turn the card takes the refusal row's place, saying the sentence once", async () => {
  serveStopped({
    listed: OPENAI_KEY,
    problem: { code: "out-of-credit", detail: OUT_OF_CREDIT },
  });
  const view = render(
    <ChatTranscript
      messages={messages}
      refusals={new Map([["u1", OUT_OF_CREDIT]])}
      restoring={false}
      stoppedNotice={
        <StoppedConnectionNotice
          channelId={CHANNEL}
          onChooseModel={() => {}}
          said={[OUT_OF_CREDIT]}
        />
      }
    />,
    { wrapper },
  );
  await view.findByRole("link", { name: "Add credit" });
  expect(view.queryByTestId("transcript-stopped")).toBeNull();
  expect(view.getAllByText(OUT_OF_CREDIT)).toHaveLength(1);
});

test("a refusal in other words keeps its row, with the card under it", async () => {
  serveStopped({
    listed: OPENAI_KEY,
    problem: { code: "out-of-credit", detail: OUT_OF_CREDIT },
  });
  const view = render(
    <ChatTranscript
      messages={messages}
      refusals={new Map([["u1", "This organization needs a card on file."]])}
      restoring={false}
      stoppedNotice={
        <StoppedConnectionNotice
          channelId={CHANNEL}
          onChooseModel={() => {}}
          said={["This organization needs a card on file."]}
        />
      }
    />,
    { wrapper },
  );
  await view.findByText(OUT_OF_CREDIT);
  expect(view.getByTestId("transcript-stopped")).toBeTruthy();
});

/*
 * A Bot somebody connected over AG-UI picks no model here. OpenBot's gateway refuses its model calls
 * in the server's sentence, and its run ends in those words: the same card, and nothing for a run
 * that ended in other words.
 */
test("a connected Bot's run that ended in the server's sentence gets the card; one in other words gets none", async () => {
  serveStopped({
    listed: OPENAI_KEY,
    problem: { code: "out-of-credit", detail: OUT_OF_CREDIT },
  });
  const other = render(
    <StoppedConnectionNotice
      channelId={CHANNEL}
      onlyWhenSaid
      said={["The Bot's server didn't answer."]}
    />,
    { wrapper },
  );
  await waitFor(() => expect(choiceReads).toBeGreaterThan(0));
  await settleReactWork();
  expect(other.container.textContent).toBe("");
  cleanup();

  const same = render(
    <StoppedConnectionNotice
      channelId={CHANNEL}
      onlyWhenSaid
      said={[OUT_OF_CREDIT]}
    />,
    { wrapper },
  );
  await same.findByRole("link", { name: "Add credit" });
  // No model picker for a Bot that takes no pick.
  expect(
    same.queryByRole("button", { name: "Choose another model" }),
  ).toBeNull();
});

/*
 * SAID ONCE, FOR EVERY REASON A RUN CAN MEET FIRST. FOUND 30 DEC 2026: the run ended in one sentence
 * and the card under it said nearly the same again. The two are matched by what the server calls the
 * refusal (`metadata.refusalKind` on RUN_ERROR), never by their words, so the card stands in the row's
 * place with the row's line, which has the provider's own words, and the turn's own Continue.
 */
const FROM_THE_RUN =
  "Your model provider turned this down. The server said: no thanks (400).";

function transcript(refusalKind: string | undefined, onlyWhenSaid = false) {
  return render(
    <ChatTranscript
      messages={messages}
      onCarryOn={() => {}}
      restoring={false}
      stopped={
        { message: FROM_THE_RUN, ending: "failed", refusalKind } as TurnEnding
      }
      stoppedNotice={
        <StoppedConnectionNotice
          channelId={CHANNEL}
          onlyWhenSaid={onlyWhenSaid}
          said={[FROM_THE_RUN]}
          {...(onlyWhenSaid ? {} : { onChooseModel: () => {} })}
        />
      }
    />,
    { wrapper },
  );
}

const SAME_TROUBLE = [
  ["key-refused", "key"],
  ["out-of-credit", "billing"],
  ["out-of-credit", "usage_limit"],
  ["model-not-found", "model"],
  ["model-not-found", "provider_refuses_runs"],
  ["refuses-runs", "provider_refuses_runs"],
  ["unreachable", "unreachable"],
  ["unreachable", "no_end"],
  ["limit-too-small", "window_too_small"],
] as const;

test("a run that ended for the connection's own reason is said once, with the provider's words and Continue kept", async () => {
  for (const [code, kind] of SAME_TROUBLE) {
    serveStopped({
      listed: OPENAI_KEY,
      problem: { code, detail: `The connection's sentence for ${code}.` },
    });
    const view = transcript(kind);
    await view.findByText(problemTitle(code));
    expect([kind, view.queryByTestId("transcript-stopped")]).toEqual([
      kind,
      null,
    ]);
    expect(view.getAllByText(FROM_THE_RUN)).toHaveLength(1);
    expect(
      view.queryByText(`The connection's sentence for ${code}.`),
    ).toBeNull();
    expect(view.getByRole("button", { name: "Continue" })).toBeTruthy();
    cleanup();
    queryClient.clear();
    server.resetHandlers();
  }
});

/*
 * FOUND 30 DEC 2026, live, on a server started with an 8,192-token window: "What is on my list today?"
 * was "too long for the model. Shorten it", over a card saying no Bot fits. A shorter message can't help.
 */
test("a run refused for its size on a connection too small for any Bot is said once, in the connection's words", async () => {
  for (const kind of ["message_too_long", "too_long", "too_large"]) {
    const detail =
      "Your own AI server can't take requests as big as a Bot needs.";
    serveStopped({
      listed: OPENAI_KEY,
      problem: { code: "limit-too-small", detail },
    });
    const view = transcript(kind);
    await view.findByText(problemTitle("limit-too-small"));
    expect([kind, view.queryByTestId("transcript-stopped")]).toEqual([
      kind,
      null,
    ]);
    expect(view.getAllByText(detail)).toHaveLength(1);
    expect(view.queryByText(FROM_THE_RUN)).toBeNull();
    cleanup();
  }
});

test("out of credit, a message too long is another matter: both are said", async () => {
  serveStopped({
    listed: OPENAI_KEY,
    problem: { code: "out-of-credit", detail: "Out of credit, it says." },
  });
  const view = transcript("message_too_long");
  await view.findByText("Out of credit, it says.");
  expect(view.getByTestId("transcript-stopped")).toBeTruthy();
});

test("a run that ended for another reason, a rate limit or one not named, keeps its own row", async () => {
  for (const kind of ["rate_limit", "declined", undefined]) {
    serveStopped({
      listed: OPENAI_KEY,
      problem: { code: "refuses-runs", detail: "The connection's sentence." },
    });
    const view = transcript(kind);
    await view.findByText("The connection's sentence.");
    expect(view.getByTestId("transcript-stopped")).toBeTruthy();
    cleanup();
    queryClient.clear();
    server.resetHandlers();
  }
});

test("a connected Bot's run turned down by OpenBot's own connection gets the one card; its own provider's trouble doesn't", async () => {
  serveStopped({
    listed: OPENAI_KEY,
    problem: { code: "refuses-runs", detail: "The connection's sentence." },
  });
  const ours = transcript("provider_refuses_runs", true);
  await ours.findByText("Requests turned down");
  expect(ours.queryByTestId("transcript-stopped")).toBeNull();
  expect(ours.getAllByText(FROM_THE_RUN)).toHaveLength(1);
  cleanup();
  queryClient.clear();
  server.resetHandlers();
  choiceReads = 0;

  // A key of the Bot's own: this person's connection has nothing to do with it.
  serveStopped({
    listed: OPENAI_KEY,
    problem: { code: "key-refused", detail: "The connection's sentence." },
  });
  const theirs = transcript("key", true);
  await waitFor(() => expect(choiceReads).toBeGreaterThan(0));
  await settleReactWork();
  expect(theirs.getByTestId("transcript-stopped")).toBeTruthy();
  expect(theirs.queryByText("Key not accepted")).toBeNull();
});
