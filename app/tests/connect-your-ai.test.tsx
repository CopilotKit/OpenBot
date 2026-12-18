import { afterAll, beforeAll, describe, expect } from "bun:test";
import { existsSync, mkdirSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type {
  Browser,
  BrowserType,
  Locator,
  Page,
  Request,
} from "playwright-core";
import { compile } from "tailwindcss";
import { parse } from "yaml";
import type {
  AiConnection,
  AiConnectionEntry,
  AiConnectionProvider,
  PersonalAiConnection,
} from "@/lib/api/generated/model";
import {
  ConnectPersonalAiConnectionBody,
  ConnectPersonalAiConnectionResponse,
  FinishPersonalAiSignInBody,
  FinishPersonalAiSignInResponse,
  GetAiConnectionResponse,
  GetPersonalAiConnectionResponse,
  GetPersonalAiSignInResponse,
  ListPersonalAiConnectionsResponse,
  ReplaceAiConnectionBody,
  ReplacePersonalAiConnectionBody,
  StartPersonalAiSignInBody,
  StartPersonalAiSignInResponse,
} from "@/lib/api/generated/models/models.zod";
import { ListOrganizationsResponse } from "@/lib/api/generated/organizations/organizations.zod";
import {
  CHATGPT_DEVICE_CODE_OFF,
  OUTSIDE_STEPS,
} from "../../shared/outside-steps";
import { expectSettled } from "../../tests/support/settled-read";
import { personBody } from "./accounts-api";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";
import { connectionBody } from "./connections-api";
import { still } from "./page-still";
import { addStyle } from "./page-style";
import { test } from "./renderer-crash";
import { browserBuild } from "./browser-bundle";

/**
 * Connect your AI, on an OpenBot that provides no AI of its own (OpenBot Cloud).
 *
 * In a real browser, through the app's own signed-in gate (`_authed`), its onboarding route and
 * Settings → General:
 *
 * - A new person whose organization has no AI is held at onboarding's Your AI. Continue appears
 *   when they connect, and the gate sends them back to this step from anywhere in the app. A key the provider
 *   refuses says why; a good one connects, and Continue goes on to the next step. Which steps a
 *   person has, and the walk through them, are onboarding-walks.test.tsx's.
 * - Somebody who finished onboarding before the step existed is sent to it as their only step, and
 *   its Continue takes them where they were headed without finishing onboarding again.
 * - Providers the server signs in to offer a choice between sign-in and an API key,
 *   as the setup window does. xAI sign-in is read until approved; Google Gemini takes an API key only, whatever the server lists; a Claude
 *   plan finishes with the code Claude's page shows. A ChatGPT plan signs in with a code first,
 *   read until approved like xAI's, with the ChatGPT setting it needs and its link said before it starts, and again when ChatGPT gives no code. The other way, below
 *   it, finishes with the address ChatGPT sends the browser to.
 *   Failed and expired sign-ins say why and sign in again, and leaving the row stops the reading.
 *   Inside OpenBot Desktop the sign-in is still the server's, never Desktop's.
 * - Inside OpenBot Desktop, Desktop takes a Claude or ChatGPT plan's redirect, so nothing is pasted:
 *   Claude's is sent to Desktop's port and finishes with code#state, ChatGPT's browser sign-in comes
 *   first and finishes with the address it was sent to, and cancelling or leaving stops Desktop
 *   listening. Where Desktop can't listen, the server refuses the port, or the page isn't sent to
 *   Desktop, what the person gets today: Claude's paste, and ChatGPT's code sign-in first.
 * - Use an API key still connects every provider.
 * - Settings shows Your AI: theirs, which can be removed, back to the organization's.
 *
 * The server is served as routes at the API's address, answering as api/openapi.yaml says: the
 * spec's own examples for the person's AI connection, every body the page sends checked against the
 * generated request schema, every answer against the response schema.
 *
 *   OPENBOT_APP_BROWSER=1 bun test app/tests/connect-your-ai.test.tsx
 *
 * Chromium by default, as CI has it. With OPENBOT_APP_SHOTS=<dir> each screen is saved as
 * connect-ai-<screen>-<engine>-<theme>-<width>.png, beside Settings' AI connection dialog from
 * before.
 */
const asked = process.env.OPENBOT_APP_BROWSER === "1";
const shots = process.env.OPENBOT_APP_SHOTS;
const engines = (process.env.OPENBOT_APP_ENGINES ?? "chromium")
  .split(",")
  .map((engine) => engine.trim())
  .filter((engine) => engine === "chromium" || engine === "webkit") as (
  | "chromium"
  | "webkit"
)[];

const APP = join(import.meta.dir, "..");
/** On https, as OpenBot Cloud is: the page is a secure context, so the clipboard is offered. */
const ORIGIN = "https://openbot.test";
const ORGANIZATION = "/api/v2/organizations/default";
const ME = `${ORGANIZATION}/people/me`;
const PERSONAL = `${ME}/ai-connection`;
const SIGN_INS = `${PERSONAL}/sign-ins`;
const CONNECTIONS = `${ME}/ai-connections`;

const WIDE = { width: 1440, height: 900 };
const PHONE = { width: 390, height: 844 };
const THEMES = ["light", "dark"] as const;
type Theme = (typeof THEMES)[number];
type Window = { width: number; height: number };

type Example = { value: Record<string, unknown> };
const spec = parse(
  readFileSync(join(APP, "..", "api", "openapi.yaml"), "utf8"),
) as {
  components: {
    examples: Record<string, Example>;
    responses: Record<
      string,
      {
        content: {
          "application/problem+json": { examples: Record<string, Example> };
        };
      }
    >;
  };
};
/** One of the spec's examples, as the server would send it. */
function example(name: string): Record<string, unknown> {
  const found = spec.components.examples[name]?.value;
  if (!found) throw new Error(`the spec has no ${name} example`);
  return structuredClone(found);
}
const REFUSED =
  spec.components.responses.AiConnectionRefused?.content[
    "application/problem+json"
  ].examples.keyRefused?.value;
if (!REFUSED) throw new Error("the spec has no keyRefused example");
const UNREACHABLE =
  spec.components.responses.AiConnectionRefused?.content[
    "application/problem+json"
  ].examples.unreachable?.value;
if (!UNREACHABLE) throw new Error("the spec has no unreachable example");

const GOOD_KEY = "sk-ant-api03-good";
const BAD_KEY = "sk-ant-api03-refused";

type Start = "none" | "organization";

/**
 * The person's AI connection as the spec's example for `start` says it, on an older server that
 * still names Google among its sign-ins: the page offers Gemini its API key alone all the same.
 */
function personalFor(start: Start): PersonalAiConnection {
  const found = example(
    start === "none"
      ? "PersonalAiConnectionNoneExample"
      : "PersonalAiConnectionOrganizationExample",
  ) as { signIns: string[] };
  return GetPersonalAiConnectionResponse.parse({
    ...found,
    signIns: [...found.signIns, "google"],
  }) as PersonalAiConnection;
}

/** How a sign-in the server runs ends: `never` stays pending for as long as it is read. */
type Outcome = "approved" | "failed" | "expired" | "never";
type SignIn = {
  id: string;
  provider: AiConnectionProvider;
  outcome: Outcome;
  reads: number;
};

/**
 * A sign-in as the server starts it for each provider: the spec's own examples for ChatGPT (in the
 * browser, or with a code when `method` is device) and Claude. xAI follows the shape of ChatGPT's
 * code sign-in and finishes by itself (poll): xAI's device
 * page asks for the code shown here.
 */
function signInStarted(
  provider: AiConnectionProvider,
  method: "browser" | "device" | undefined,
) {
  if (provider === "openai")
    return example(
      method === "device"
        ? "AiSignInChatGptExample"
        : "AiSignInChatGptBrowserExample",
    );
  if (provider === "anthropic") return example("AiSignInClaudeExample");
  if (provider === "xai")
    return {
      ...example("AiSignInChatGptExample"),
      id: "eGFpLXNpZ24taW4",
      provider,
      url: "https://accounts.x.ai/oauth2/device?user_code=MQ7T-WD4X",
      userCode: "MQ7T-WD4X",
    };
  return example("AiSignInExample");
}

/** What finishes Claude's sign-in: the spec's example of the code Claude's page shows. */
const CLAUDE_CODE = "Zm9vYmFyLWNvZGU#c3RhdGUtZXhhbXBsZQ";

/**
 * Claude's sign-in inside OpenBot Desktop: the port Desktop listens on, and the page the server
 * opens with it, sending Claude's redirect to Desktop with the state CLAUDE_CODE carries. Its code
 * arrives at Desktop, and the app sends it on as code#state: CLAUDE_CODE, nothing pasted.
 */
const DESKTOP_PORT = 53682;
const CLAUDE_REDIRECT_CODE = "Zm9vYmFyLWNvZGU";
const CLAUDE_REDIRECT_STATE = "c3RhdGUtZXhhbXBsZQ";
function claudeLoopbackPage(port: number): string {
  const url = new URL(String(example("AiSignInClaudeExample").url));
  // Claude's code page is asked for with code=true; a redirect to Desktop is not.
  url.searchParams.delete("code");
  url.searchParams.set("redirect_uri", `http://localhost:${port}/callback`);
  url.searchParams.set("state", CLAUDE_REDIRECT_STATE);
  return url.toString();
}
/** What finishes ChatGPT's browser sign-in inside Desktop: the address built from what arrived. */
const CHATGPT_REDIRECT_ADDRESS =
  "http://localhost:1455/auth/callback?code=ac_ZXhhbXBsZS1jb2Rl&state=example";
/**
 * What finishes ChatGPT's sign-in in the browser: the address ChatGPT sends the browser to once the
 * person approves, on the redirect the spec's example asks for, with its state.
 */
const CHATGPT_ADDRESS =
  "http://localhost:1455/auth/callback?code=ac_ZXhhbXBsZS1jb2Rl&scope=openid+profile+email+offline_access&state=example";
const GOOD_CODES: Partial<Record<AiConnectionProvider, string>> = {
  anthropic: CLAUDE_CODE,
};
/** The code inside CHATGPT_ADDRESS, and the state the spec's example sign-in started with. */
const CHATGPT_CODE = "ac_ZXhhbXBsZS1jb2Rl";
const CHATGPT_STATE = "example";

/**
 * The server's sentences for a ChatGPT paste it can't use. A paste from another sign-in, or with no
 * code in it, is refused (400) and the sign-in waits on; one ChatGPT sent back with an error ends it.
 */
const CHATGPT_OTHER_SIGN_IN =
  "That address is from another sign-in. Paste the address from the newest ChatGPT sign-in, or sign in again.";
const CHATGPT_NO_CODE =
  "That address has no sign-in code in it. Approve the sign-in at ChatGPT, then paste the whole address your browser went to.";
const CHATGPT_NOT_APPROVED =
  "The ChatGPT sign-in was not approved. Sign in again.";
/** The server's sentence when OpenAI gives it no code for ChatGPT's code sign-in. */
const CHATGPT_NO_START = "OpenBot could not start the sign-in with OpenAI.";
/**
 * What the person reads then: the setting that is most likely off, for a personal account and for a
 * work or school workspace, and a key instead. The words held to OpenAI's docs in shared/outside-steps.ts.
 */
const CHATGPT_DEVICE_OFF = `ChatGPT didn't give OpenBot a code. ${CHATGPT_DEVICE_CODE_OFF}`;
/** ChatGPT's security settings, as OpenAI's help center links to them. */
const CHATGPT_SECURITY_SETTINGS = "https://chatgpt.com/#settings/Security";

/**
 * What the server reads from a ChatGPT paste, as it reads it: the whole address, its query alone,
 * or just the code, with the whitespace around it ignored.
 */
function chatGptPaste(pasted: string) {
  const given = pasted.trim();
  let query: URLSearchParams | null = null;
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(given))
    query = new URL(given).searchParams;
  else if (given.includes("?"))
    query = new URLSearchParams(given.slice(given.indexOf("?") + 1));
  else if (/(^|&)(code|state|error)=/.test(given))
    query = new URLSearchParams(given);
  if (!query) return { code: given || null, state: null, error: null };
  const field = (name: string) => query.get(name)?.trim() || null;
  return { code: field("code"), state: field("state"), error: field("error") };
}

/** A refusal in the spec's problem shape, as the server answers a 400. */
function invalid(detail: string) {
  return {
    status: 400,
    json: {
      type: "https://open.bot/errors/validation-error",
      title: "Request validation failed.",
      status: 400,
      detail,
      code: "VALIDATION_ERROR",
      category: "validation",
      retryable: false,
    },
  };
}
/** What the server's sentences call each sign-in. */
const SIGN_IN_NAMES: Record<string, string> = {
  anthropic: "Claude",
  google: "Google",
  openai: "ChatGPT",
  xai: "Grok",
};

/** Where a sign-in stands, in the spec's shape, with the server's sentence when it is over. */
function signInStatus(
  signIn: SignIn,
  status: "pending" | "approved" | "failed" | "expired",
) {
  const name = SIGN_IN_NAMES[signIn.provider];
  return GetPersonalAiSignInResponse.parse({
    ...example(
      status === "approved"
        ? "AiSignInApprovedExample"
        : "AiSignInPendingExample",
    ),
    id: signIn.id,
    provider: signIn.provider,
    status,
    detail:
      status === "failed"
        ? `${name} didn't approve the sign-in. Sign in again.`
        : status === "expired"
          ? `The ${name} sign-in expired. Sign in again.`
          : null,
    interval: 1,
  });
}

/** One of the person's own connections, as their list answers it. */
function connectedEntry(
  provider: AiConnectionProvider,
  login: AiConnectionEntry["login"],
  model: string | null,
  isDefault: boolean,
): AiConnectionEntry {
  return ListPersonalAiConnectionsResponse.parse({
    connections: [
      {
        id: provider,
        provider,
        login,
        model,
        endpointHost: null,
        isDefault,
        ready: true,
        problem: null,
        connectedAt: "2026-11-25T09:00:00.000Z",
      },
    ],
    signIns: [],
    nextCursor: null,
  }).connections[0] as AiConnectionEntry;
}

/**
 * The organization's own AI, as an admin reads it, agreeing with what the person's answer says of
 * it: none on OpenBot Cloud until one is set.
 */
function organizationAi(personal: PersonalAiConnection) {
  const organization: AiConnection = {
    provider: personal.organization.provider,
    login: personal.organization.provider ? "api-key" : null,
    model: null,
    endpointHost: null,
    keySet: personal.organization.ready,
    ready: personal.organization.ready,
    source: personal.organization.ready ? "stored" : "none",
    editable: true,
    saved: [],
    changedAt: null,
  };
  return GetAiConnectionResponse.parse(organization);
}

/** The other organizations a person can be in, beside `default`, by id, with their names. */
const OTHERS = { acme: "Acme", globex: "Globex" } as const;
type Other = keyof typeof OTHERS;
const isOther = (id: string | undefined): id is Other =>
  id !== undefined && Object.hasOwn(OTHERS, id);

/** One organization, as the person's list of their own answers it. */
function organizationRow(id: string, name: string, active: boolean) {
  return { personal: false, id, slug: id, name, role: "member", active };
}

/** One OpenBot Cloud's server, as far as these screens ask it. */
class FakeServer {
  personal: PersonalAiConnection;
  /**
   * The person's answer in Acme, a second organization they are in, or null when they are in only
   * `default` (the list of their organizations is then not served, as OpenBot with one answers).
   */
  acme: PersonalAiConnection | null = null;
  /** The person's answer in Globex, a third organization, or null when they are not in it. */
  globex: PersonalAiConnection | null = null;
  /** The organization the session works in. */
  active = "default";
  /**
   * The person's role. A member, whose Your AI connects their own AI: an admin's connects the
   * organization's, for everyone, unless they choose Only for me.
   */
  role: "admin" | "member" = "member";
  /** Which edition this OpenBot is: the personal one has no organization on the About step. */
  edition: "team" | "personal" = "team";
  /** OpenBot's own catalogue, as the app directory lists it: nothing unless a test sets it. */
  catalogue: { key: string; title: string }[] = [];
  /** The Bots this person sees: none unless a test sets them. */
  bots: unknown[] = [];
  /** The apps this person has connected, by id: none unless a test sets them. */
  connected: string[] = [];
  onboarding: { step: number; completedAt: string | null };
  replaces: unknown[] = [];
  /**
   * The person's own connections, several at once (listPersonalAiConnections), or null for a
   * server from before them, which answers the list 404 as these tests' first server did.
   */
  list: AiConnectionEntry[] | null = null;
  /** Every body connectPersonalAiConnection was sent, as checked. */
  connects: unknown[] = [];
  removes = 0;
  completes = 0;
  signIns: unknown[] = [];
  signInReads = 0;
  signOuts = 0;
  /** How each sign-in started from now on ends, in order; approved once these run out. */
  outcomes: Outcome[] = [];
  /** The sign-in under way, as the server keeps it. */
  signIn: SignIn | null = null;
  /** Every code sent to finish a sign-in, as its body was checked. */
  finishes: unknown[] = [];
  /** Every page the app opened in a new tab. */
  opened: string[] = [];
  /**
   * OpenAI gives no code for ChatGPT's code sign-in: the server answers its 422 with its own
   * sentence, as it does when OpenAI's device code endpoint refuses.
   */
  deviceOff = false;
  /**
   * How this server takes Desktop's port for Claude (loopbackPort): `takes` sends Claude's redirect
   * there; `refuses` is a server from before the field, whose strict schema answers 400 for a key it
   * doesn't know; `ignores` starts the sign-in as if it weren't sent, with Claude's code page.
   */
  loopback: "takes" | "refuses" | "ignores" = "takes";

  constructor(start: Start, onboarded = false) {
    this.personal = personalFor(start);
    this.onboarding = onboarded
      ? { step: 1, completedAt: "2026-11-01T09:00:00.000Z" }
      : { step: 0, completedAt: null };
  }

  answer(request: Request): { status: number; json: unknown } {
    const url = new URL(request.url());
    const method = request.method();
    // Another organization answers as `default` does, but for the person's AI there.
    const named = /^\/api\/v2\/organizations\/([^/]+)(\/.*)$/.exec(
      url.pathname,
    );
    const other = isOther(named?.[1]) ? named[1] : undefined;
    const there = other ? this[other] : null;
    const path = there && named ? `${ORGANIZATION}${named[2]}` : url.pathname;
    if (there && path === PERSONAL && method === "GET")
      return { status: 200, json: there };
    if (there && path === `${ORGANIZATION}/ai-connection`)
      return { status: 200, json: organizationAi(there) };
    const memberOf = (Object.keys(OTHERS) as Other[]).filter(
      (id) => this[id] !== null,
    );
    if (
      url.pathname === "/api/v2/people/me/organizations" &&
      memberOf.length > 0
    )
      return {
        status: 200,
        json: ListOrganizationsResponse.parse({
          organizations: [
            organizationRow("default", "Default", this.active === "default"),
            ...memberOf.map((id) =>
              organizationRow(id, OTHERS[id], this.active === id),
            ),
          ],
          canCreate: false,
          nextCursor: null,
        }),
      };
    if (url.pathname === "/api/auth/organization/set-active") {
      this.active = (
        request.postDataJSON() as { organizationId: string }
      ).organizationId;
      return { status: 200, json: {} };
    }
    if (url.pathname === "/api/auth/sign-out") {
      this.signOuts += 1;
      return { status: 200, json: { success: true } };
    }
    if (path === CONNECTIONS && this.list && method === "GET")
      return {
        status: 200,
        json: ListPersonalAiConnectionsResponse.parse({
          connections: this.list,
          signIns: this.personal.signIns,
          nextCursor: null,
        }),
      };
    if (path === CONNECTIONS && this.list && method === "POST") {
      expect(request.headers()["idempotency-key"]?.length ?? 0).toBeGreaterThan(
        0,
      );
      const body = request.postDataJSON() as Record<string, unknown>;
      this.connects.push(body);
      const input = ConnectPersonalAiConnectionBody.parse(body);
      for (const key of Object.keys(body))
        expect(Object.keys(input)).toContain(key);
      if (input.apiKey === BAD_KEY) return { status: 422, json: REFUSED };
      // One per provider, a provider connected again replaced; the first one the default.
      const before = this.list.find((one) => one.provider === input.provider);
      const host = input.baseUrl ? new URL(input.baseUrl).host : null;
      const entry = ConnectPersonalAiConnectionResponse.parse({
        id: input.provider,
        provider: input.provider,
        login: input.login,
        model: input.model ?? null,
        endpointHost: host,
        isDefault: before?.isDefault ?? this.list.length === 0,
        ready: true,
        problem: null,
        connectedAt: "2026-11-25T10:00:00.000Z",
      }) as AiConnectionEntry;
      this.list = [
        ...this.list.filter((one) => one.provider !== input.provider),
        entry,
      ];
      const first = this.list.find((one) => one.isDefault) ?? entry;
      this.personal = GetPersonalAiConnectionResponse.parse({
        ...this.personal,
        connection: {
          provider: first.provider,
          login: first.login,
          model: first.model,
          endpointHost: first.endpointHost,
          keySet: true,
          ready: true,
          source: "stored",
          editable: true,
          saved: [],
          changedAt: first.connectedAt,
        },
        uses: "personal",
      }) as PersonalAiConnection;
      return { status: 201, json: entry };
    }
    if (path === PERSONAL && method === "GET")
      return { status: 200, json: this.personal };
    if (path === PERSONAL && method === "PUT") {
      expect(request.headers()["idempotency-key"]?.length ?? 0).toBeGreaterThan(
        0,
      );
      const body = request.postDataJSON() as Record<string, unknown>;
      this.replaces.push(body);
      const input = ReplacePersonalAiConnectionBody.parse(body);
      for (const key of Object.keys(body))
        expect(Object.keys(input)).toContain(key);
      if (input.apiKey === BAD_KEY) return { status: 422, json: REFUSED };
      const host = input.baseUrl ? new URL(input.baseUrl).host : null;
      this.personal = GetPersonalAiConnectionResponse.parse({
        ...this.personal,
        connection: {
          provider: input.provider,
          login: input.login,
          model: input.model ?? null,
          endpointHost: host,
          keySet: true,
          ready: true,
          source: "stored",
          editable: true,
          saved: [
            {
              provider: input.provider,
              login: input.login,
              endpointHost: host,
            },
          ],
          changedAt: "2026-11-21T10:00:00.000Z",
        },
        uses: "personal",
      }) as PersonalAiConnection;
      return { status: 200, json: this.personal };
    }
    if (path === PERSONAL && method === "DELETE") {
      this.removes += 1;
      const none = example("PersonalAiConnectionNoneExample") as {
        connection: unknown;
      };
      this.personal = GetPersonalAiConnectionResponse.parse({
        ...this.personal,
        connection: none.connection,
        uses: this.personal.organization.ready ? "organization" : "none",
      }) as PersonalAiConnection;
      return { status: 200, json: this.personal };
    }
    if (path === SIGN_INS && method === "POST") {
      expect(request.headers()["idempotency-key"]?.length ?? 0).toBeGreaterThan(
        0,
      );
      const sent = request.postDataJSON() as Record<string, unknown>;
      const body = StartPersonalAiSignInBody.parse(sent);
      // As sent: nothing the spec's schema doesn't name.
      for (const key of Object.keys(sent))
        expect(Object.keys(body)).toContain(key);
      this.signIns.push(sent);
      if ("loopbackPort" in sent && this.loopback === "refuses")
        return invalid('Unrecognized key: "loopbackPort"');
      if (
        this.deviceOff &&
        body.provider === "openai" &&
        body.method === "device"
      )
        return {
          status: 422,
          json: { ...UNREACHABLE, detail: CHATGPT_NO_START },
        };
      // The spec's example, read again every second rather than five so the test is quick.
      const begun = StartPersonalAiSignInResponse.parse({
        ...signInStarted(body.provider, body.method),
        ...(body.provider === "anthropic" &&
        body.loopbackPort !== undefined &&
        this.loopback === "takes"
          ? { url: claudeLoopbackPage(body.loopbackPort) }
          : {}),
        interval: 1,
      });
      this.signIn = {
        id: begun.id,
        provider: body.provider,
        outcome: this.outcomes.shift() ?? "approved",
        reads: 0,
      };
      return { status: 201, json: begun };
    }
    if (path.startsWith(`${SIGN_INS}/`) && method === "GET") {
      this.signInReads += 1;
      const signIn = this.signIn;
      if (!signIn || !path.endsWith(`/${signIn.id}`))
        return { status: 404, json: { detail: "No such sign-in." } };
      signIn.reads += 1;
      return {
        status: 200,
        json: signInStatus(
          signIn,
          signIn.reads < 2 || signIn.outcome === "never"
            ? "pending"
            : signIn.outcome,
        ),
      };
    }
    if (
      path.startsWith(`${SIGN_INS}/`) &&
      path.endsWith("/code") &&
      method === "POST"
    ) {
      expect(request.headers()["idempotency-key"]?.length ?? 0).toBeGreaterThan(
        0,
      );
      const body = request.postDataJSON() as Record<string, unknown>;
      const input = FinishPersonalAiSignInBody.parse(body);
      for (const key of Object.keys(body))
        expect(Object.keys(input)).toContain(key);
      this.finishes.push(input);
      const signIn = this.signIn;
      if (!signIn || path !== `${SIGN_INS}/${signIn.id}/code`)
        return { status: 404, json: { detail: "No such sign-in." } };
      if (signIn.provider === "openai") {
        const read = chatGptPaste(input.code);
        if (read.state !== null && read.state !== CHATGPT_STATE)
          return invalid(CHATGPT_OTHER_SIGN_IN);
        if (read.error)
          return {
            status: 200,
            json: FinishPersonalAiSignInResponse.parse({
              ...signInStatus(signIn, "failed"),
              detail: CHATGPT_NOT_APPROVED,
            }),
          };
        if (!read.code) return invalid(CHATGPT_NO_CODE);
        return {
          status: 200,
          json: FinishPersonalAiSignInResponse.parse(
            signInStatus(
              signIn,
              read.code === CHATGPT_CODE ? "approved" : "failed",
            ),
          ),
        };
      }
      const good = GOOD_CODES[signIn.provider];
      return {
        status: 200,
        json: FinishPersonalAiSignInResponse.parse(
          signInStatus(
            signIn,
            good && input.code.trim() === good ? "approved" : "failed",
          ),
        ),
      };
    }
    if (path === ME && method === "GET")
      return {
        status: 200,
        json: {
          person: personBody({
            id: "dana",
            name: "Dana Whitfield",
            email: "dana@example.com",
            role: this.role,
            onboarding: this.onboarding,
          }),
          openbotVersion: "v1.1.3",
        },
      };
    // The name step's save: the name is the one they have, as far as these screens care.
    if (path === ME && method === "PATCH")
      return {
        status: 200,
        json: {
          person: personBody({
            id: "dana",
            name: "Dana Whitfield",
            email: "dana@example.com",
            role: this.role,
            onboarding: this.onboarding,
          }),
        },
      };
    if (path === `${ME}/onboarding/advance` && method === "POST") {
      const { step } = request.postDataJSON() as { step: number };
      this.onboarding = { ...this.onboarding, step };
      return { status: 200, json: { onboarding: this.onboarding } };
    }
    if (path === `${ME}/onboarding/complete` && method === "POST") {
      this.completes += 1;
      this.onboarding = {
        ...this.onboarding,
        completedAt: "2026-11-21T10:05:00.000Z",
      };
      return { status: 200, json: { onboarding: this.onboarding } };
    }
    if (path === `${ORGANIZATION}/ai-connection` && method === "GET")
      return { status: 200, json: organizationAi(this.personal) };
    if (path === `${ORGANIZATION}/ai-connection` && method === "PUT") {
      const input = ReplaceAiConnectionBody.parse(request.postDataJSON());
      this.replaces.push(input);
      this.personal = {
        ...this.personal,
        uses: "organization",
        organization: { provider: input.provider, ready: true },
      };
      return {
        status: 200,
        json: GetAiConnectionResponse.parse({
          ...organizationAi(this.personal),
          login: input.login,
        }),
      };
    }
    if (path === `${ORGANIZATION}/deployment`)
      return {
        status: 200,
        json: {
          generativeUi: true,
          selfHostBanner: false,
          localEvaluation: false,
          edition: this.edition,
          authProviders: [],
          ssoConfigured: false,
          ssoRequired: false,
        },
      };
    if (path === `${ME}/approval-preferences`)
      return {
        status: 200,
        json: {
          enabled: false,
          autoReview: false,
          hostCommands: "ask",
          effectiveHostCommands: "ask",
        },
      };
    if (path === `${ME}/preferences`)
      return {
        status: 200,
        json: {
          messageListEmphasis: "thread",
          selfHostBannerDismissed: false,
          narration: null,
          skin: "openbot",
          proactive: "on",
        },
      };
    // What onboarding's steps are decided from: no terms here, no switches, no apps to offer.
    if (path === `${ME}/terms`)
      return {
        status: 200,
        json: { current: null, accepted: null, acceptanceNeeded: false },
      };
    if (path === `${ME}/capabilities`)
      return { status: 200, json: { capabilities: {}, enforced: true } };
    if (path === `${ORGANIZATION}/apps`)
      return { status: 200, json: { apps: [], nextCursor: null } };
    if (path === `${ME}/connections` && method === "GET")
      return {
        status: 200,
        json: {
          connections: this.connected.map((serverId) =>
            connectionBody({ serverId }),
          ),
          nextCursor: null,
        },
      };
    if (path === `${ORGANIZATION}/bots` && method === "GET")
      return {
        status: 200,
        json: {
          bots: url.searchParams.get("hidden") === "true" ? [] : this.bots,
          nextCursor: null,
        },
      };
    if (path === `${ORGANIZATION}/app-directory`) {
      const entries = this.catalogue.map((item) => ({
        id: `catalogue:${item.key}`,
        source: "catalogue",
        title: item.title,
        summary: "",
        appId: null,
        vendor: "",
        docsUrl: "",
        auth: "user-oauth",
        perInstance: false,
        oneStep: true,
      }));
      return {
        status: 200,
        json: { entries, nextCursor: null, total: entries.length },
      };
    }
    return { status: 404, json: { detail: "Not found." } };
  }
}

/** The vendored marks as data URIs, as Vite's `import.meta.glob` hands them to `@/lib/marks`. */
function marksModule(): string {
  const dir = join(APP, "..", "shared", "marks");
  const marks = Object.fromEntries(
    readdirSync(dir)
      .filter((file) => file.endsWith(".svg"))
      .map((file) => [
        file.replace(".svg", ""),
        `data:image/svg+xml;base64,${readFileSync(join(dir, file)).toString("base64")}`,
      ]),
  );
  return `const marks = ${JSON.stringify(marks)}; export const markFor = (id) => (id && marks[id]) || null;`;
}

async function bundle(): Promise<string> {
  const built = await browserBuild({
    entrypoints: [join(import.meta.dir, "connect-your-ai.fixture.tsx")],
    target: "browser",
    define: {
      "process.env.NODE_ENV": JSON.stringify("production"),
      "import.meta.env": JSON.stringify({ DEV: true }),
    },
    // The gate's module brings the app behind it, whose chat loads a map library only when a Bot
    // draws a map. Nothing here does.
    external: ["maplibre-gl"],

    plugins: [
      {
        // The apps' bundled marks, in the page itself: this page serves no files beside the script.
        name: "svg-in-page",
        setup(build) {
          build.onLoad({ filter: /\.svg$/ }, async ({ path }) => ({
            contents: `export default ${JSON.stringify(
              `data:image/svg+xml;base64,${Buffer.from(
                await Bun.file(path).arrayBuffer(),
              ).toString("base64")}`,
            )};`,
            loader: "js",
          }));
        },
      },
      {
        name: "marks",
        setup(build) {
          build.onResolve({ filter: /^@\/lib\/marks$/ }, () => ({
            path: "marks",
            namespace: "marks",
          }));
          build.onLoad({ filter: /.*/, namespace: "marks" }, () => ({
            contents: marksModule(),
            loader: "js",
          }));
        },
      },
    ],
  });
  if (!built.success) throw new AggregateError(built.logs, "bundle failed");
  const script = built.outputs.find((output) => output.kind === "entry-point");
  if (!script) throw new Error("bundle has no entry point");
  return script.text();
}

/** The directory of an installed package, from the app or the repository root. */
function packageDir(name: string): string {
  const dir = [
    join(APP, "node_modules", name),
    join(APP, "..", "node_modules", name),
  ].find(existsSync);
  if (!dir) throw new Error(`no package ${name}`);
  return dir;
}

/** Where `@import "<package>[/<file>]"` lands, by the package's `style` export as Vite reads it. */
function packageStylesheet(id: string): string {
  const parts = id.split("/");
  const name = id.startsWith("@") ? parts.slice(0, 2).join("/") : parts[0];
  const dir = packageDir(name);
  const pkg = JSON.parse(readFileSync(join(dir, "package.json"), "utf8"));
  const subpath = `.${id.slice(name.length)}`;
  const entry = pkg.exports?.[subpath];
  const file =
    typeof entry === "string"
      ? entry
      : (entry?.style ?? entry?.default ?? pkg.main ?? "index.css");
  return join(dir, file);
}

/** The app's stylesheet, built by Tailwind for these classes, as the app's build does. */
async function stylesheet(classes: string[]): Promise<string> {
  const tailwind = dirname(Bun.resolveSync("tailwindcss/package.json", APP));
  const entry = join(APP, "src", "styles.css");
  const compiler = await compile(readFileSync(entry, "utf8"), {
    base: dirname(entry),
    loadStylesheet: async (id, base) => {
      const path =
        id === "tailwindcss"
          ? join(tailwind, "index.css")
          : id.startsWith(".")
            ? join(base, id)
            : packageStylesheet(id);
      return { path, base: dirname(path), content: readFileSync(path, "utf8") };
    },
  });
  return compiler.build(classes);
}

const browsers = new Map<string, Browser>();
let script: string;

beforeAll(async () => {
  if (!asked) return;
  script = await bundle();
  const playwright = await import("playwright-core");
  for (const engine of engines) {
    const type: BrowserType = playwright[engine];
    browsers.set(
      engine,
      // The CI job installs full Chromium without the headless shell.
      await type.launch(engine === "chromium" ? { channel: "chromium" } : {}),
    );
  }
}, 120_000);

afterAll(async () => {
  for (const browser of browsers.values()) await browser.close();
}, BROWSER_TEARDOWN_MS);

/**
 * OpenBot Desktop's window, as the page sees it. `true`: a Desktop from before it could take a
 * sign-in's redirect, answering nothing it is asked. `{ listens }`: one with the redirect commands,
 * answering them as desktop_page does, where `listens: false` can't have a port (one is busy).
 */
type DesktopWindow = boolean | { listens: boolean };

/** What the page asked Desktop for its sign-in's redirect, as the stub recorded it. */
type DesktopCall = { command: string; args: Record<string, unknown> };

/**
 * Desktop's three redirect commands, as desktop_page answers them: begin hands out an attempt and
 * its port (Claude's a free one, ChatGPT's always 1455), await waits for the browser's redirect
 * with that state, cancel ends the wait. The test plays the browser: `__desktopArrive` is the
 * redirect reaching Desktop's listener, with the state the page waits for.
 */
function desktopStub(listens: boolean | null, port: number) {
  type Pending = {
    attemptId: string;
    state: string;
    resolve: (value: unknown) => void;
    reject: (reason: unknown) => void;
  };
  const shell = window as unknown as Record<string, unknown>;
  const calls: DesktopCall[] = [];
  const pending: Pending[] = [];
  let attempts = 0;
  shell.__desktopCalls = calls;
  shell.__desktopWaiting = () => pending.map((one) => one.state);
  shell.__desktopArrive = (code: string | null, error: string | null) => {
    const one = pending.shift();
    if (!one) throw new Error("nothing waits for a redirect");
    one.resolve({ code, state: one.state, error });
  };
  shell.__TAURI_INTERNALS__ = {
    transformCallback: () => 1,
    invoke: async (command: string, args?: Record<string, unknown>) => {
      const name = command.split("|").pop() ?? command;
      if (listens === null) return null;
      if (!name.endsWith("_sign_in_redirect")) return null;
      calls.push({ command: name, args: { ...args } });
      if (name === "begin_sign_in_redirect") {
        if (!listens)
          throw "OpenBot Desktop couldn't listen for the sign-in. Another app is using its port.";
        attempts += 1;
        return {
          attemptId: `attempt-${attempts}`,
          port: args?.provider === "openai" ? 1455 : port,
        };
      }
      if (name === "await_sign_in_redirect")
        return new Promise((resolve, reject) =>
          pending.push({
            attemptId: String(args?.attemptId),
            state: String(args?.state),
            resolve,
            reject,
          }),
        );
      if (name === "cancel_sign_in_redirect") {
        const at = pending.findIndex(
          (one) => one.attemptId === args?.attemptId,
        );
        if (at >= 0)
          pending.splice(at, 1)[0]?.reject("The sign-in was cancelled.");
      }
      return null;
    },
  };
}

/** The page at `path`, its server answering from `server`; `desktop` puts it in a Desktop window. */
async function open(
  path: string,
  server: FakeServer,
  engine: string,
  theme: Theme,
  window: Window,
  desktop: DesktopWindow = false,
  motion: "reduce" | "no-preference" = "reduce",
): Promise<Page> {
  const browser = browsers.get(engine);
  if (!browser) throw new Error(`no ${engine}`);
  const page = await browser.newPage({
    viewport: window,
    colorScheme: theme,
    reducedMotion: motion,
  });
  page.on("pageerror", (error) => console.error(error));
  if (desktop)
    await page.addInitScript(
      `(${desktopStub.toString()})(${
        desktop === true ? "null" : String(desktop.listens)
      }, ${DESKTOP_PORT})`,
    );
  const inter = join(packageDir("@fontsource-variable/inter"), "files");
  // A provider's sign-in page, opened in a new tab: recorded, and never fetched from the provider.
  await page.context().route(
    (url) => url.origin !== ORIGIN,
    (route) => {
      server.opened.push(route.request().url());
      return route.fulfill({ contentType: "text/html", body: "" });
    },
  );
  await page.route(`${ORIGIN}/**`, (route) => {
    const where = new URL(route.request().url()).pathname;
    if (where === "/screens.js")
      return route.fulfill({ contentType: "text/javascript", body: script });
    const font = join(inter, where.split("/").pop() ?? "");
    if (where.startsWith("/files/") && existsSync(font))
      return route.fulfill({ path: font });
    if (where.startsWith("/api/")) {
      const { status, json } = server.answer(route.request());
      return route.fulfill({
        status,
        json,
        headers:
          status >= 400 ? { "content-type": "application/problem+json" } : {},
      });
    }
    return route.fulfill({
      contentType: "text/html",
      body: `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1.0"></head><body><div id="root"></div><script type="module" src="/screens.js"></script></body></html>`,
    });
  });
  await page.goto(`${ORIGIN}${path}`);
  return page;
}

/** Style the page for every class it draws now: what just opened brings classes of its own. */
async function style(page: Page) {
  const classes = await page.evaluate(() =>
    [...document.querySelectorAll("[class]")].flatMap((element) => [
      ...element.classList,
    ]),
  );
  await addStyle(page, await stylesheet([...new Set(classes)]));
  await page.evaluate(() => document.fonts.ready);
  await still(page);
}

async function shoot(
  page: Page,
  screen: string,
  engine: string,
  theme: Theme,
  window: Window,
) {
  if (!shots) return;
  await style(page);
  mkdirSync(shots, { recursive: true });
  await page.screenshot({
    path: join(
      shots,
      `connect-ai-${screen}-${engine}-${theme}-${window.width}.png`,
    ),
    fullPage: true,
  });
}

/** What a person would see wrong: sideways scroll, or a control cut off at the side. */
async function measured(page: Page) {
  await style(page);
  return page.evaluate(() => {
    const inside = (rect: DOMRect) =>
      rect.left >= -0.5 && rect.right <= innerWidth + 0.5;
    const cut = [...document.querySelectorAll("button, a, input")]
      .filter((control) => {
        const rect = control.getBoundingClientRect();
        // A switch's or a radio's own input is a 1px box out of sight; its control is what shows.
        return rect.width > 1 && rect.height > 1;
      })
      .filter((control) => !control.matches("[data-sidebar=rail]"))
      .filter((control) => !inside(control.getBoundingClientRect()))
      .map(
        (control) =>
          control.textContent?.trim() ||
          control.getAttribute("aria-label") ||
          control.tagName,
      );
    return { sideways: document.documentElement.scrollWidth > innerWidth, cut };
  });
}

const FINE = { sideways: false, cut: [] };

/**
 * The dialog's last step, connected to `provider`: the row naming it with its Connected check,
 * whatever the step's title says.
 */
function connectedTo(dialog: Locator, provider: string): Locator {
  return dialog
    .getByRole("status")
    .filter({ hasText: provider })
    .getByRole("img", { name: "Connected" });
}
/** Your AI's own button: Continue, or Skip for now where the step can be skipped. */
const primary = (page: Page) =>
  page
    .locator('[data-onboarding-step="ai"]')
    .getByRole("button", { name: /^(Continue|Skip for now)$/ });

/**
 * The chooser, and on Your AI the scope around it, where the connection made is shown in its place.
 */
const chooserOf = (page: Page) =>
  page.locator("[data-ai-scope], [data-ai-chooser]").first();

/** Your AI's sentence, its heading. */
const YOUR_AI = "Bring your own AI, we won't restrict your usage.";

/**
 * Wait for the provider's page the app opened in a new tab: its request reaches the route a moment
 * after the tab opens, and later in WebKit than in Chromium.
 */
async function openedIn(page: Page, server: FakeServer, url: string) {
  for (let tries = 0; !server.opened.includes(url) && tries < 50; tries++)
    await page.waitForTimeout(100);
}

/** Every redirect command the page sent the Desktop stub, in order. */
const desktopCalls = (page: Page) =>
  page.evaluate(
    () =>
      (window as unknown as Record<string, unknown>)
        .__desktopCalls as DesktopCall[],
  );

/**
 * The provider's redirect reaching Desktop's listener, once the page waits for it: Desktop hands
 * the page its code, or the error the provider sent, with the state the page waits for.
 */
async function arrive(
  page: Page,
  code: string | null,
  error: string | null = null,
) {
  await page.waitForFunction(
    () =>
      (
        (
          window as unknown as Record<string, () => string[]>
        ).__desktopWaiting?.() ?? []
      ).length > 0,
  );
  await page.evaluate(
    ([given, failed]) =>
      (
        window as unknown as Record<
          string,
          (code: string | null, error: string | null) => void
        >
      ).__desktopArrive?.(given ?? null, failed ?? null),
    [code, error] as const,
  );
}
const heading = (page: Page, name: string) =>
  page.getByRole("heading", { level: 1, name }).waitFor();

/** The starter Bot, as the Bots list gives it. */
const STARTER_BOT = {
  id: "general",
  name: "General Assistant",
  title: "Everyday work",
  roleDescription: "",
  avatarSeed: "general",
  visibility: "private",
  endpoint: null,
  builtIn: true,
  hasAuth: false,
  mine: false,
};

/** The first task's phase: "0" in the middle, "1" moving, "2" the suggestions, "3" the box. */
const phaseIs = (page: Page, phase: string) =>
  page.waitForFunction(
    (wanted) =>
      document
        .querySelector("[data-first-task-phase]")
        ?.getAttribute("data-first-task-phase") === wanted,
    phase,
    { timeout: 15_000 },
  );

type Rect = { left: number; top: number; right: number; bottom: number };
const rectOf = (page: Page, selector: string): Promise<Rect> =>
  page.evaluate((wanted) => {
    const element = document.querySelector(wanted);
    if (!element) throw new Error(`no ${wanted}`);
    const { left, top, right, bottom } = element.getBoundingClientRect();
    return { left, top, right, bottom };
  }, selector);

/** The lines the greeting's words are on: how many different tops they have. */
const greetingLines = (page: Page) =>
  page.evaluate(
    () =>
      new Set(
        [
          ...document.querySelectorAll<HTMLElement>(
            "[data-first-task-greeting] [data-word]",
          ),
        ].map((word) => word.offsetTop),
      ).size,
  );

describe.skipIf(!asked)("The first task's move", () => {
  /*
   * The starter Bot and the greeting start in the middle of the screen, then travel to their places
   * in the conversation as whole pieces: a move and one scale, never a stretch. The suggestions and
   * the box come in after, and nothing already there moves.
   */
  const openTask = async (
    engine: string,
    window: Window,
    motion: "reduce" | "no-preference" = "no-preference",
    bots: unknown[] = [STARTER_BOT],
  ) => {
    const server = new FakeServer("organization");
    server.edition = "personal";
    server.bots = bots;
    return open(
      "/onboarding?step=task",
      server,
      engine,
      "light",
      window,
      false,
      motion,
    );
  };

  for (const engine of engines)
    test(`the orb stays a circle and the greeting keeps its shape all the way, in ${engine}`, async () => {
      const page = await openTask(engine, WIDE);
      try {
        await phaseIs(page, "0");
        // Styled once the Bot is drawn: the page is styled from the classes on it at that moment.
        await page.locator("[data-first-task-who]").waitFor();
        await style(page);
        const frames = await page.evaluate(async () => {
          const root = document.querySelector("[data-first-task-phase]");
          // The orb itself, the circle a conversation draws, not the box around it.
          const orb = document.querySelector("[data-first-task-orb] .bot-orb");
          const greeting = document.querySelector("[data-first-task-greeting]");
          if (!root || !orb || !greeting) throw new Error("no first task");
          const frame = () =>
            new Promise((done) => requestAnimationFrame(done));
          const phase = () => root.getAttribute("data-first-task-phase");
          const seen: { orb: number; greeting: number }[] = [];
          while (phase() === "0") await frame();
          while (phase() === "1") {
            const o = orb.getBoundingClientRect();
            const g = greeting.getBoundingClientRect();
            seen.push({
              orb: o.width - o.height,
              greeting: g.width / g.height,
            });
            await frame();
          }
          return seen;
        });
        expect(frames.length).toBeGreaterThan(10);
        for (const one of frames)
          expect(Math.abs(one.orb)).toBeLessThanOrEqual(1);
        const shapes = frames.map((one) => one.greeting);
        expect(Math.max(...shapes) / Math.min(...shapes)).toBeLessThan(1.02);
      } finally {
        await page.close();
      }
    }, 60_000);

  for (const engine of engines)
    for (const window of [WIDE, PHONE])
      test(`in the middle, then in the conversation's places, and nothing moves after, at ${window.width}, in ${engine}`, async () => {
        const page = await openTask(engine, window);
        try {
          await phaseIs(page, "0");
          // Styled once the Bot is drawn: the page is styled from the classes on it at that moment.
          await page.locator("[data-first-task-who]").waitFor();
          await style(page);
          await page.evaluate(
            () =>
              new Promise((done) =>
                requestAnimationFrame(() => requestAnimationFrame(done)),
              ),
          );
          // In the middle, side to side, and inside the window with 16px a side for the greeting.
          for (const selector of [
            "[data-first-task-who]",
            "[data-first-task-greeting]",
          ]) {
            const box = await rectOf(page, selector);
            expect(
              Math.abs((box.left + box.right) / 2 - window.width / 2),
            ).toBeLessThanOrEqual(2);
            expect(box.top).toBeGreaterThanOrEqual(0);
            expect(box.bottom).toBeLessThanOrEqual(window.height);
          }
          const middle = await rectOf(page, "[data-first-task-greeting]");
          expect(middle.left).toBeGreaterThanOrEqual(16 - 0.5);
          expect(middle.right).toBeLessThanOrEqual(window.width - 16 + 0.5);
          const linesInTheMiddle = await greetingLines(page);

          await phaseIs(page, "2");
          // Arrived: neither piece has a move or a scale left on it.
          await page.waitForFunction(() =>
            ["[data-first-task-who]", "[data-first-task-greeting]"].every(
              (selector) => {
                const element = document.querySelector(selector);
                if (!element) return false;
                const transform = getComputedStyle(element).transform;
                return (
                  transform === "none" ||
                  transform === "matrix(1, 0, 0, 1, 0, 0)"
                );
              },
            ),
          );
          const arrived = {
            who: await rectOf(page, "[data-first-task-who]"),
            greeting: await rectOf(page, "[data-first-task-greeting]"),
          };
          await phaseIs(page, "3");
          await page.waitForTimeout(1_500);
          for (const [selector, before] of [
            ["[data-first-task-who]", arrived.who],
            ["[data-first-task-greeting]", arrived.greeting],
          ] as const) {
            const after = await rectOf(page, selector);
            for (const edge of ["left", "top", "right", "bottom"] as const)
              expect(Math.abs(after[edge] - before[edge])).toBeLessThanOrEqual(
                1,
              );
          }
          /*
           * The Bot in the conversation's header, 12px in from the panel's left edge; the
           * greeting at the top left of the conversation's column; the box at the screen's foot.
           */
          const panel = await rectOf(page, "[data-first-task-phase]");
          expect(
            Math.abs(arrived.who.left - (panel.left + 12)),
          ).toBeLessThanOrEqual(1);
          expect(arrived.who.top - panel.top).toBeLessThan(48);
          const column =
            panel.left +
            (panel.right -
              panel.left -
              Math.min(panel.right - panel.left, 768)) /
              2 +
            16;
          expect(Math.abs(arrived.greeting.left - column)).toBeLessThanOrEqual(
            1,
          );
          expect(arrived.greeting.top).toBeGreaterThan(arrived.who.top);
          // The box at the foot of the panel, the composer's 16px under it.
          const box = await rectOf(page, "[data-first-task-box]");
          expect(panel.bottom - box.bottom).toBeLessThanOrEqual(16 + 1);
          expect(
            await page.evaluate(
              () =>
                document.documentElement.scrollWidth <=
                document.documentElement.clientWidth,
            ),
          ).toBe(true);
          expect(await greetingLines(page)).toBe(linesInTheMiddle);
        } finally {
          await page.close();
        }
      }, 60_000);

  for (const engine of engines)
    test(`with no Bot the greeting is in the middle alone, and the rest still comes, in ${engine}`, async () => {
      const page = await openTask(engine, WIDE, "no-preference", []);
      try {
        await phaseIs(page, "0");
        await style(page);
        await expectSettled(() =>
          page.locator("[data-first-task-who]").count(),
        ).toBe(0);
        const box = await rectOf(page, "[data-first-task-greeting]");
        expect(
          Math.abs((box.left + box.right) / 2 - WIDE.width / 2),
        ).toBeLessThanOrEqual(2);
        expect(
          Math.abs((box.top + box.bottom) / 2 - WIDE.height / 2),
        ).toBeLessThanOrEqual(2);
        await phaseIs(page, "3");
        await page.locator("[data-first-task] button").first().waitFor();
      } finally {
        await page.close();
      }
    }, 60_000);

  for (const engine of engines)
    test(`a window resized in the middle keeps the pair in its middle, in ${engine}`, async () => {
      const page = await openTask(engine, WIDE);
      try {
        await phaseIs(page, "0");
        // Styled once the Bot is drawn: the page is styled from the classes on it at that moment.
        await page.locator("[data-first-task-who]").waitFor();
        await style(page);
        await page.setViewportSize({ width: 1000, height: 900 });
        await page.evaluate(
          () =>
            new Promise((done) =>
              requestAnimationFrame(() => requestAnimationFrame(done)),
            ),
        );
        const phase = await page
          .locator("[data-first-task-phase]")
          .getAttribute("data-first-task-phase");
        expect(phase).toBe("0");
        const box = await rectOf(page, "[data-first-task-greeting]");
        expect(Math.abs((box.left + box.right) / 2 - 500)).toBeLessThanOrEqual(
          2,
        );
      } finally {
        await page.close();
      }
    }, 60_000);

  /*
   * ON A PHONE NOTHING IS CUT AND NOTHING STANDS ALONE. The Bot's name is whole, as the
   * conversation a moment later draws it, and a suggestion for an app keeps its mark beside its
   * words, however long they are.
   */
  const PHONES = [
    { width: 360, height: 780 },
    { width: 375, height: 812 },
    PHONE,
  ];
  for (const engine of engines)
    for (const window of PHONES)
      test(`the Bot's name is whole and a long suggestion wraps inside the card, at ${window.width}, in ${engine}`, async () => {
        const server = new FakeServer("organization");
        server.edition = "personal";
        server.bots = [
          { ...STARTER_BOT, id: "personal", name: "Personal Assistant" },
        ];
        server.connected = ["composio-googledrive"];
        const page = await open(
          "/onboarding?step=task",
          server,
          engine,
          "light",
          window,
        );
        try {
          await page
            .locator("[data-first-task] input[type=radio]")
            .first()
            .waitFor();
          await style(page);
          const name = await page.evaluate(() => {
            const element = document.querySelector<HTMLElement>(
              "[data-first-task-who] > span:last-child",
            );
            if (!element) throw new Error("no name");
            return {
              text: element.textContent,
              cut: element.scrollWidth > element.clientWidth + 0.5,
            };
          });
          expect(name).toEqual({ text: "Personal Assistant", cut: false });
          // The row's words wrap inside the card: none cut, none past its edge or the window's.
          const row = await page.evaluate(() => {
            const input = document.querySelector<HTMLInputElement>(
              '[data-first-task] input[aria-label="Summarize my latest documents in Google Drive"]',
            );
            const row = input?.closest("label") ?? input?.parentElement;
            const card = document.querySelector("[data-slot=decision-card]");
            if (!row || !card) throw new Error("no row");
            const words = row.getBoundingClientRect();
            const edge = card.getBoundingClientRect();
            return {
              inside: words.right <= edge.right + 0.5,
              cut: row.scrollWidth > row.clientWidth + 0.5,
              window: edge.right <= document.documentElement.clientWidth + 0.5,
            };
          });
          expect(row).toEqual({ inside: true, cut: false, window: true });
        } finally {
          await page.close();
        }
      }, 60_000);

  for (const engine of engines)
    test(`with reduce motion the last places are there on the first frame, in ${engine}`, async () => {
      const page = await openTask(engine, WIDE, "reduce");
      try {
        await page.locator("[data-first-task-phase]").waitFor();
        // at once: the first frame is the point, so the step is read the moment it is there.
        expect(
          await page
            .locator("[data-first-task-phase]")
            .getAttribute("data-first-task-phase"),
        ).toBe("3");
        const moved = await page.evaluate(() =>
          ["[data-first-task-who]", "[data-first-task-greeting]"].map(
            (selector) => {
              const element = document.querySelector<HTMLElement>(selector);
              return element ? getComputedStyle(element).transform : "missing";
            },
          ),
        );
        expect(moved).toEqual(["none", "none"]);
      } finally {
        await page.close();
      }
    }, 60_000);
});

describe.skipIf(!asked)("Your apps' marks", () => {
  /*
   * An app among the ten most used draws its own bundled mark, which loads, and in dark mode
   * stands on a white tile like every loaded logo.
   */
  for (const engine of engines)
    test(`a catalogue app's mark loads and stands on a white tile in dark, in ${engine}`, async () => {
      const server = new FakeServer("organization");
      server.edition = "personal";
      server.catalogue = [{ key: "gmail", title: "Gmail" }];
      const page = await open(
        "/onboarding?step=apps",
        server,
        engine,
        "dark",
        WIDE,
      );
      try {
        const mark = page.locator("[data-apps] img").first();
        await mark.waitFor();
        await style(page);
        // Loaded, not a broken picture: it has a size of its own.
        await page.waitForFunction(
          () =>
            (
              document.querySelector(
                "[data-apps] img",
              ) as HTMLImageElement | null
            )?.complete === true,
        );
        expect(
          await mark.evaluate(
            (element) => (element as HTMLImageElement).naturalWidth,
          ),
        ).toBeGreaterThan(0);
        expect(
          await mark.evaluate(
            (element) => getComputedStyle(element).backgroundColor,
          ),
        ).toBe("rgb(255, 255, 255)");
      } finally {
        await page.close();
      }
    }, 60_000);
});

/**
 * How many distinct colors an element shows, as the screen draws it: read from a screenshot of it,
 * since a WebGL canvas (the Business card's light) can't be read back with a 2D context.
 */
async function colorsOf(element: Locator): Promise<number> {
  const png = (await element.screenshot()).toString("base64");
  return element.page().evaluate(async (data) => {
    const picture = new Image();
    picture.src = `data:image/png;base64,${data}`;
    await picture.decode();
    const canvas = document.createElement("canvas");
    canvas.width = picture.naturalWidth;
    canvas.height = picture.naturalHeight;
    const context = canvas.getContext("2d");
    if (!context) return 0;
    context.drawImage(picture, 0, 0);
    const pixels = context.getImageData(0, 0, canvas.width, canvas.height).data;
    const seen = new Set<string>();
    for (let at = 0; at < pixels.length; at += 4 * 97)
      seen.add(
        `${pixels[at] >> 4},${pixels[at + 1] >> 4},${pixels[at + 2] >> 4}`,
      );
    return seen.size;
  }, png);
}

describe.skipIf(!asked)("OpenBot for Business's card", () => {
  /*
   * One card: the light across its top, what it adds under it, and Maybe later
   * and Book a demo at its foot. Whole inside the window at every width, in light and dark, and the
   * light is drawn: many colors on screen, not an empty box.
   */
  for (const engine of engines)
    for (const theme of THEMES)
      for (const window of [WIDE, PHONE])
        test(`holds its layout and draws its light, ${theme} at ${window.width}, in ${engine}`, async () => {
          const server = new FakeServer("organization");
          server.edition = "personal";
          const page = await open(
            "/onboarding?step=business",
            server,
            engine,
            theme,
            window,
          );
          try {
            const card = page.locator("[data-business-offer]");
            await card.waitFor();
            await style(page);
            const box = await card.boundingBox();
            const light = await card.locator("canvas").boundingBox();
            if (!box || !light) throw new Error("no card");
            expect(box.x).toBeGreaterThanOrEqual(0);
            expect(box.x + box.width).toBeLessThanOrEqual(window.width);
            // Across the top, the card's width, above the words.
            expect(light.width).toBeGreaterThan(box.width - 40);
            const heading = await card.locator("h1").boundingBox();
            if (!heading) throw new Error("no heading");
            expect(heading.y).toBeGreaterThan(light.y + light.height);
            for (const name of ["Maybe later", "Book a demo"]) {
              const button = await page
                .getByRole("button", { name })
                .boundingBox();
              if (!button) throw new Error(`no ${name}`);
              expect(button.x + button.width).toBeLessThanOrEqual(
                box.x + box.width,
              );
              expect(button.y + button.height).toBeLessThanOrEqual(
                box.y + box.height,
              );
            }
            expect(
              await page.evaluate(
                () =>
                  document.documentElement.scrollWidth <=
                  document.documentElement.clientWidth,
              ),
            ).toBe(true);
            // Drawn: many distinct colors across the canvas.
            const colors = await colorsOf(card.locator("canvas"));
            expect(colors).toBeGreaterThan(12);
            await shoot(page, "business", engine, theme, window);
          } finally {
            await page.close();
          }
        }, 60_000);

  // With motion allowed, the light moves: two frames a moment apart differ.
  for (const engine of engines)
    test(`its light moves when motion is allowed, in ${engine}`, async () => {
      const server = new FakeServer("organization");
      server.edition = "personal";
      const page = await open(
        "/onboarding?step=business",
        server,
        engine,
        "light",
        WIDE,
        false,
        "no-preference",
      );
      try {
        const canvas = page.locator("[data-business-offer] canvas");
        await canvas.waitFor();
        /*
         * As the screen shows it: a WebGL canvas keeps no picture to read back between frames. The
         * page's own screenshot of where it is, since the card still settles as it comes in and an
         * element's screenshot waits for it to stand still.
         */
        const box = await canvas.boundingBox();
        if (!box) throw new Error("no light");
        const frame = () => page.screenshot({ clip: box });
        const first = await frame();
        await page.waitForTimeout(400);
        expect((await frame()).equals(first)).toBe(false);
      } finally {
        await page.close();
      }
    }, 60_000);
});

describe.skipIf(!asked)("Connect your AI on OpenBot Cloud", () => {
  for (const engine of engines)
    test(`the dev preview shows sign-in options on a key-only server, in ${engine}`, async () => {
      const server = new FakeServer("none");
      server.personal.signIns = [];
      const page = await open(
        "/onboarding?step=ai&preview",
        server,
        engine,
        "dark",
        WIDE,
      );
      try {
        const chooser = chooserOf(page);
        const openAi = chooser.getByRole("button", {
          name: "OpenAI",
          exact: true,
        });
        const previewSignIn = page.getByRole("switch", {
          name: "Preview sign-in",
        });
        await openAi.click();
        await chooser.getByLabel("OpenAI API key").waitFor();
        await expectSettled(() => chooser.getByRole("tab").count()).toBe(0);

        await style(page);
        await previewSignIn.click();
        await openAi.click();
        await chooser
          .getByRole("heading", { name: "Choose how to connect" })
          .waitFor();
        await style(page);
        const methods = chooser.getByRole("region", {
          name: "Choose how to connect",
        });
        const planMethod = methods.getByRole("button", {
          name: "Sign in with my plan",
        });
        const keyMethod = methods.getByRole("button", {
          name: "Use an API key",
        });
        const planHeight = (await planMethod.boundingBox())?.height;
        expect(planHeight ?? 0).toBeGreaterThan(60);
        expect((await keyMethod.boundingBox())?.height).toBe(planHeight);
        const mark = chooser.locator('fieldset [data-mark="OpenAI"]');
        expect((await mark.boundingBox())?.width).toBe(32);
        const card = page.locator("[data-ai-chooser]");
        const methodHeight = (await card.boundingBox())?.height ?? 0;
        await shoot(page, "onboarding-method", engine, "dark", WIDE);
        await chooser
          .getByRole("button", { name: /^Sign in with my plan/ })
          .click();
        const signIn = chooser.getByRole("button", {
          name: "Sign in with ChatGPT",
          exact: true,
        });
        await signIn.waitFor();
        await expectSettled(() => signIn.isDisabled()).toBe(true);
        await style(page);
        const signInHeight = (await card.boundingBox())?.height;
        expect(signInHeight ?? 0).toBeGreaterThan(methodHeight);
        expect(signInHeight ?? 0).toBeGreaterThan(550);
        await shoot(page, "onboarding-sign-in", engine, "dark", WIDE);
        await chooser.getByRole("button", { name: "Back" }).click();
        await chooser.getByRole("button", { name: "Use an API key" }).click();
        await chooser.getByLabel("OpenAI API key").fill(GOOD_KEY);
        await expectSettled(() =>
          chooser.getByRole("button", { name: "Connect" }).isDisabled(),
        ).toBe(true);
        await style(page);
        expect((await card.boundingBox())?.height).toBe(signInHeight);
        await shoot(page, "onboarding-api-key", engine, "dark", WIDE);

        await previewSignIn.click();
        await openAi.click();
        await chooser.getByLabel("OpenAI API key").waitFor();
        await expectSettled(() => chooser.getByRole("tab").count()).toBe(0);
        expect(server.signIns).toEqual([]);
        expect(server.replaces).toEqual([]);
      } finally {
        await page.close();
      }
    }, 60_000);

  /*
   * A ChatGPT or Claude plan is one person's sign-in, so on OpenBot Cloud the organization's AI is an
   * API key (#4067, AI_CONNECTION_PLAN_PERSONAL): onboarding's organization chooser offers an admin
   * the provider's key and never their plan for everyone. Their plan is still theirs, under Only for
   * me, where it connects their own AI and nobody else's.
   */
  for (const engine of engines)
    test(`an admin's onboarding offers the organization an API key, never a plan for everyone, and their own plan under Only for me, in ${engine}`, async () => {
      const server = new FakeServer("none");
      server.role = "admin";
      const page = await open(
        "/onboarding?step=ai",
        server,
        engine,
        "light",
        WIDE,
      );
      try {
        const scope = page.locator("[data-ai-scope]");
        await expectSettled(() => scope.getAttribute("data-ai-scope")).toBe(
          "organization",
        );
        const openAi = scope.getByRole("button", {
          name: "OpenAI",
          exact: true,
        });
        await openAi.click();
        await scope.getByLabel("OpenAI API key").waitFor();
        await expectSettled(() =>
          scope.getByRole("button", { name: /^Sign in with my plan/ }).count(),
        ).toBe(0);
        await expectSettled(() =>
          scope.getByRole("button", { name: /for everyone/ }).count(),
        ).toBe(0);
        await shoot(page, "onboarding-organization-key", engine, "light", WIDE);

        await scope.getByRole("button", { name: "Back" }).click();
        await page.getByRole("button", { name: "Only for me" }).click();
        await expectSettled(() => scope.getAttribute("data-ai-scope")).toBe(
          "personal",
        );
        await openAi.click();
        await scope
          .getByRole("button", { name: /^Sign in with my plan/ })
          .click();
        await scope
          .getByRole("button", { name: "Sign in with ChatGPT", exact: true })
          .waitFor();
        expect(server.replaces).toEqual([]);
      } finally {
        await page.close();
      }
    }, 60_000);

  for (const engine of engines)
    test(`a new person is held at Your AI until they connect, then goes on, in ${engine}`, async () => {
      const server = new FakeServer("none");
      const page = await open(
        "/onboarding?step=ai",
        server,
        engine,
        "light",
        WIDE,
      );
      try {
        await heading(page, YOUR_AI);
        await chooserOf(page)
          .getByRole("button", { name: "OpenAI", exact: true })
          .waitFor();
        await expectSettled(() => primary(page).count()).toBe(0);

        // Anywhere else in the app sends them back to it.
        await page.goto(`${ORIGIN}/settings/providers`);
        await heading(page, YOUR_AI);
        expect(new URL(page.url()).pathname).toBe("/onboarding");
        expect(new URL(page.url()).searchParams.get("step")).toBe("ai");

        const chooser = chooserOf(page);
        // The plan's sign-in first, which the server runs, and a key as the alternative.
        await chooser.getByRole("button", { name: /^OpenAI/ }).click();
        await chooser
          .getByRole("heading", { level: 2, name: "OpenAI" })
          .waitFor();
        await expectSettled(() => primary(page).count()).toBe(0);
        await expectSettled(() =>
          chooser.getByRole("button", { name: "OpenAI", exact: true }).count(),
        ).toBe(0);
        await chooser.getByRole("button", { name: "Use an API key" }).waitFor();
        await chooser
          .getByRole("button", { name: /^Sign in with my plan/ })
          .click();
        await chooser
          .getByRole("button", { name: "Sign in with ChatGPT", exact: true })
          .waitFor();
        await chooser.getByRole("button", { name: "Back" }).click();
        await chooser.getByRole("button", { name: "Back" }).click();
        await expectSettled(() => primary(page).count()).toBe(0);

        await chooser.getByRole("button", { name: /^Anthropic/ }).click();
        await chooser.getByRole("button", { name: "Use an API key" }).click();
        const key = chooser.getByLabel("Anthropic API key");
        await key.fill(BAD_KEY);
        await chooser.getByRole("button", { name: "Connect" }).click();
        const alert = chooser.getByRole("alert");
        await alert.waitFor();
        await expectSettled(() => alert.textContent()).toBe(
          "Anthropic didn't accept that key. Check it and paste it again.",
        );
        expect(server.personal.uses).toBe("none");
        await expectSettled(() => primary(page).count()).toBe(0);

        await key.fill(GOOD_KEY);
        await chooser.getByRole("button", { name: "Connect" }).click();
        await chooser.getByRole("status").waitFor();
        await expectSettled(() => chooser.textContent()).not.toContain(
          GOOD_KEY,
        );
        expect(server.replaces).toEqual([
          { provider: "anthropic", login: "api-key", apiKey: BAD_KEY },
          { provider: "anthropic", login: "api-key", apiKey: GOOD_KEY },
        ]);
        expect(await measured(page)).toEqual(FINE);

        // Connected: Continue goes on to the next step, and onboarding isn't finished yet.
        await expectSettled(() => primary(page).isDisabled()).toBe(false);
        await primary(page).click();
        await page.waitForURL(
          (url) =>
            url.pathname === "/onboarding" &&
            url.searchParams.get("step") !== "ai",
        );
        expect(server.completes).toBe(0);
      } finally {
        await page.close();
      }
    }, 90_000);

  for (const engine of engines)
    test(`a failed connections refresh preserves the key form in ${engine}`, async () => {
      const server = new FakeServer("none", true);
      server.list = [];
      const page = await open(
        "/onboarding?step=ai",
        server,
        engine,
        "light",
        WIDE,
      );
      try {
        const chooser = chooserOf(page);
        await chooser.getByRole("button", { name: /^Anthropic/ }).click();
        await chooser.getByRole("button", { name: "Use an API key" }).click();
        const key = chooser.getByLabel("Anthropic API key");
        await key.fill(GOOD_KEY);

        await page.route(
          (url) => url.pathname === CONNECTIONS,
          (route) => route.fulfill({ status: 503, json: {} }),
        );
        await page.evaluate(
          () =>
            new Promise<void>((resolve) => {
              window.addEventListener(
                "ai-connections-refreshed",
                () => resolve(),
                { once: true },
              );
              window.dispatchEvent(new Event("refresh-ai-connections"));
            }),
        );

        await expectSettled(() => key.inputValue()).toBe(GOOD_KEY);
      } finally {
        await page.close();
      }
    }, 90_000);

  /*
   * The system's Reduce motion is the person's: the app follows it, so Your AI's providers are there
   * with the sentence instead of two seconds after it. Tests elsewhere set it on the app directly,
   * which never checked that the app reads it from the system.
   */
  for (const engine of engines)
    test(`with the system's Reduce motion on, Your AI's providers are there at once, in ${engine}`, async () => {
      const server = new FakeServer("none", true);
      const page = await open(
        "/onboarding?step=ai",
        server,
        engine,
        "light",
        WIDE,
      );
      try {
        await heading(page, YOUR_AI);
        // clock: the proof. Without Reduce motion the providers come 2s after the sentence.
        await chooserOf(page)
          .getByRole("button", { name: /^Anthropic/ })
          .waitFor({ timeout: 1_500 });
      } finally {
        await page.close();
      }
    }, 60_000);

  /*
   * A step's parts come in one after another, and what is already there stays put: the heading
   * does not jump each time a sentence or the providers come in under it.
   */
  for (const engine of engines)
    test(`what is on a step stays put while the rest comes in, in ${engine}`, async () => {
      const server = new FakeServer("organization");
      const page = await open(
        "/onboarding?step=welcome",
        server,
        engine,
        "light",
        WIDE,
        false,
        "no-preference",
      );
      try {
        const title = page.getByRole("heading", { name: "Welcome to OpenBot" });
        await title.waitFor();
        // The stage's own classes, drawn from the start, are what place it.
        const classes = await page.evaluate(() =>
          [...document.querySelectorAll("[class]")].flatMap((element) => [
            ...element.classList,
          ]),
        );
        await page.addStyleTag({
          content: await stylesheet([...new Set(classes)]),
        });
        // Measured from the step's own top, in layout: the step as a whole rises in as it
        // arrives, which is its entrance, not a part making room.
        const tops: number[] = [];
        // A count of samples, not a clock deadline: a slow machine only spreads them out.
        for (let sample = 0; sample < 80; sample++) {
          // Layout positions (`offsetTop`), which a transform leaves alone.
          const top = await title.evaluate((element) => {
            const step = element.closest<HTMLElement>("[data-onboarding-step]");
            if (!step) return null;
            const layoutTop = (node: HTMLElement) => {
              let y = 0;
              for (
                let at: HTMLElement | null = node;
                at;
                at = at.offsetParent as HTMLElement | null
              )
                y += at.offsetTop;
              return y;
            };
            return layoutTop(element as HTMLElement) - layoutTop(step);
          });
          if (top !== null) tops.push(Math.round(top));
          await page.waitForTimeout(50);
        }
        await page.getByRole("button", { name: "Continue" }).waitFor();
        expect(Math.max(...tops) - Math.min(...tops)).toBeLessThanOrEqual(1);
      } finally {
        await page.close();
      }
    }, 60_000);

  /*
   * The About step as the prototype draws it: the name large at the bottom of the business card,
   * and the fields under it in two columns, so the name's box is about half the column, never a
   * bar across the whole of it. In both editions, and in dark too.
   */
  for (const engine of engines)
    for (const edition of ["team", "personal"] as const)
      test(`the business card and the name field keep the prototype's shape, ${edition}, in ${engine}`, async () => {
        const server = new FakeServer("organization");
        server.edition = edition;
        const page = await open(
          "/onboarding?step=about",
          server,
          engine,
          "dark",
          WIDE,
          false,
          "reduce",
        );
        try {
          const field = page.getByRole("textbox", { name: "Your name" });
          await field.waitFor();
          const classes = await page.evaluate(() =>
            [...document.querySelectorAll("[class]")].flatMap((element) => [
              ...element.classList,
            ]),
          );
          await page.addStyleTag({
            content: await stylesheet([...new Set(classes)]),
          });
          const card = await page.locator("[data-business-card]").boundingBox();
          const name = await page.locator("[data-card-name]").boundingBox();
          const box = await field.boundingBox();
          const column = await page
            .getByRole("heading", { name: "Tell us about yourself" })
            .boundingBox();
          if (!card || !name || !box || !column) throw new Error("not drawn");
          // The name sits in the card's lower half, not under the tile at the top.
          expect(name.y).toBeGreaterThan(card.y + card.height / 2);
          // The name's box takes one of two columns.
          expect(box.width).toBeLessThanOrEqual(column.width / 2);
          // A tile big enough to read as a logo, square with soft corners rather than a pill (below).
          // The card on the left, flush with the heading and the fields, and narrower than them.
          expect(Math.abs(card.x - column.x)).toBeLessThanOrEqual(1);
          expect(Math.abs(card.width - 400)).toBeLessThanOrEqual(1);
          await expectSettled(() =>
            page.locator("[data-card-backdrop]").count(),
          ).toBe(0);
          const tile = page.locator("[data-card-logo]");
          const size = await tile.boundingBox();
          if (!size) throw new Error("no tile");
          expect(size.width).toBeGreaterThanOrEqual(40);
          const radius = await tile.evaluate((element) =>
            Number.parseFloat(getComputedStyle(element).borderTopLeftRadius),
          );
          expect(radius).toBeLessThanOrEqual(size.width / 4);
        } finally {
          await page.close();
        }
      }, 60_000);

  /*
   * Moving on, the step on screen fades out first, then the next comes in, as in the prototype:
   * never a cut from one to the other.
   */
  for (const engine of engines)
    test(`the step on screen fades out before the next comes in, in ${engine}`, async () => {
      const server = new FakeServer("organization");
      const page = await open(
        "/onboarding?step=welcome",
        server,
        engine,
        "light",
        WIDE,
        false,
        "no-preference",
      );
      try {
        const go = page.getByRole("button", { name: "Continue" });
        await go.waitFor();
        await style(page);
        await page.evaluate(() => {
          const root = document.documentElement;
          const end = performance.now() + 1_500;
          const watch = () => {
            if (root.scrollHeight > root.clientHeight)
              root.dataset.onboardingOverflow = "";
            if (performance.now() < end) requestAnimationFrame(watch);
          };
          requestAnimationFrame(watch);
        });
        await go.click();
        const seen: { step: string | null; opacity: number; at: number }[] = [];
        const start = Date.now();
        // A count of samples, not a clock deadline: a slow machine only spreads them out.
        for (let sample = 0; sample < 75; sample++) {
          seen.push({
            ...(await page.evaluate(() => {
              const step = document.querySelector("[data-onboarding-step]");
              return {
                step: step?.getAttribute("data-onboarding-step") ?? null,
                opacity: step
                  ? Number(
                      getComputedStyle(step.parentElement ?? step).opacity,
                    ) * Number(getComputedStyle(step).opacity)
                  : 0,
              };
            })),
            at: Date.now() - start,
          });
          await page.waitForTimeout(20);
        }
        const fading = seen.filter(
          (one) => one.step === "welcome" && one.opacity > 0 && one.opacity < 1,
        );
        expect(fading.length).toBeGreaterThan(0);
        const next = seen.find((one) => one.step === "about");
        expect(next?.at ?? 0).toBeGreaterThanOrEqual(200);
        await expectSettled(() =>
          page.locator("html[data-onboarding-overflow]").count(),
        ).toBe(0);
      } finally {
        await page.close();
      }
    }, 60_000);

  /*
   * A step's heading comes in word by word, as every heading does: never drawn whole the moment
   * the step arrives. After the step before it, and as the first step on the page too, which is
   * where Cloud starts onboarding after the terms.
   */
  for (const engine of engines)
    for (const from of ["the step before", "the page's start"] as const)
      test(`a step's heading comes in word by word, after ${from}, in ${engine}`, async () => {
        const server = new FakeServer("organization");
        const page = await open(
          from === "the step before"
            ? "/onboarding?step=welcome"
            : "/onboarding?step=about",
          server,
          engine,
          "light",
          WIDE,
          false,
          "no-preference",
        );
        try {
          if (from === "the step before") {
            const go = page.getByRole("button", { name: "Continue" });
            await go.waitFor();
            await go.click();
          }
          const seen: (number | null)[] = [];
          // A count of samples, not a clock deadline: a slow machine only spreads them out.
          for (let sample = 0; sample < 150; sample++) {
            seen.push(
              await page.evaluate(() => {
                const word = document.querySelector(
                  '[data-onboarding-step="about"] h1 [data-word]',
                );
                return word ? Number(getComputedStyle(word).opacity) : null;
              }),
            );
            await page.waitForTimeout(20);
          }
          const drawn = seen.filter((one): one is number => one !== null);
          expect(drawn.length).toBeGreaterThan(0);
          // Its first word starts hidden and comes in.
          expect(drawn[0]).toBeLessThan(0.5);
          expect(drawn.at(-1)).toBe(1);
        } finally {
          await page.close();
        }
      }, 60_000);

  for (const engine of engines)
    test(`somebody who finished onboarding before has the step alone, in ${engine}`, async () => {
      const server = new FakeServer("none", true);
      const page = await open(
        "/settings/providers",
        server,
        engine,
        "light",
        WIDE,
      );
      try {
        await heading(page, YOUR_AI);
        const chooser = chooserOf(page);
        await chooser.getByRole("button", { name: /^Anthropic/ }).click();
        await chooser.getByRole("button", { name: "Use an API key" }).click();
        await chooser.getByLabel("Anthropic API key").fill(GOOD_KEY);
        await chooser.getByRole("button", { name: "Connect" }).click();
        await chooser.getByRole("status").waitFor();
        await primary(page).click();
        // On to Settings, where they were going when the gate stopped them.
        await page.waitForURL((url) => url.pathname === "/settings/providers");
        await page.getByRole("heading", { name: "Your AI" }).waitFor();
        // Already finished: not finished again, and no place in it saved.
        expect(server.completes).toBe(0);
        expect(server.onboarding.step).toBe(1);
      } finally {
        await page.close();
      }
    }, 60_000);

  /*
   * Reported on 1.2.0-rc.1: after the move to OpenBot Cloud, an app's Reconnect opened OpenBot
   * Cloud, the gate asked for Connect your AI first, and its button then left the person on home,
   * nowhere near the app. Where they were headed is kept through the step, and a reload on it.
   */
  for (const engine of engines)
    test(`an app's Reconnect that meets Connect your AI opens that app once the AI is connected, in ${engine}`, async () => {
      const server = new FakeServer("none", true);
      const page = await open(
        "/connections/gmail",
        server,
        engine,
        "light",
        WIDE,
      );
      try {
        await heading(page, YOUR_AI);
        const asked = new URL(page.url());
        expect(asked.pathname).toBe("/onboarding");
        expect(asked.searchParams.get("step")).toBe("ai");
        expect(asked.searchParams.get("next")).toBe("/connections/gmail");
        await page.reload();
        await heading(page, YOUR_AI);
        const chooser = chooserOf(page);
        await chooser.getByRole("button", { name: /^Anthropic/ }).click();
        await chooser.getByRole("button", { name: "Use an API key" }).click();
        await chooser.getByLabel("Anthropic API key").fill(GOOD_KEY);
        await chooser.getByRole("button", { name: "Connect" }).click();
        await chooser.getByRole("status").waitFor();
        await primary(page).click();
        await page.locator('[data-app-connect="gmail"]').waitFor();
        expect(new URL(page.url()).pathname).toBe("/connections/gmail");
        await expectSettled(() => page.locator("[data-app-home]").count()).toBe(
          0,
        );
        expect(server.completes).toBe(0);
      } finally {
        await page.close();
      }
    }, 60_000);

  for (const engine of engines)
    test(`an address that isn't a page of OpenBot is never followed out of onboarding, in ${engine}`, async () => {
      const server = new FakeServer("none", true);
      const page = await open(
        `/onboarding?step=ai&next=${encodeURIComponent("//evil.example/x")}`,
        server,
        engine,
        "light",
        WIDE,
      );
      try {
        await heading(page, YOUR_AI);
        expect(new URL(page.url()).searchParams.get("next")).toBe(null);
        const chooser = chooserOf(page);
        await chooser.getByRole("button", { name: /^Anthropic/ }).click();
        await chooser.getByRole("button", { name: "Use an API key" }).click();
        await chooser.getByLabel("Anthropic API key").fill(GOOD_KEY);
        await chooser.getByRole("button", { name: "Connect" }).click();
        await chooser.getByRole("status").waitFor();
        await primary(page).click();
        await page.locator("[data-app-home]").waitFor();
        expect(new URL(page.url()).pathname).toBe("/");
      } finally {
        await page.close();
      }
    }, 60_000);

  for (const engine of engines)
    test(`inside OpenBot Desktop: the ChatGPT plan signs in through the server, in ${engine}`, async () => {
      const server = new FakeServer("none", true);
      const page = await open(
        "/onboarding?step=ai",
        server,
        engine,
        "light",
        WIDE,
        true,
      );
      try {
        await heading(page, YOUR_AI);
        const chooser = chooserOf(page);
        // The plan's sign-in is the server's, never Desktop's. This Desktop is from before it
        // could take the sign-in's redirect and answers nothing it is asked: ChatGPT signs in as
        // it does there today, with a code, never the address paste, and still finishes.
        await chooser.getByRole("button", { name: /^OpenAI/ }).click();
        await chooser
          .getByRole("button", { name: /^Sign in with my plan/ })
          .click();
        await chooser
          .getByRole("button", { name: "Sign in with ChatGPT", exact: true })
          .click();
        await chooser.getByText("VU3W-87566").waitFor();
        await expectSettled(() =>
          chooser.getByLabel("Address from your browser").count(),
        ).toBe(0);
        // Signed in, and connected at once, with nothing else pressed.
        await chooser.getByRole("status").waitFor();
        expect(server.signIns).toEqual([
          { provider: "openai", method: "device" },
        ]);
        expect(server.finishes).toEqual([]);
        expect(server.replaces).toEqual([
          { provider: "openai", login: "plan" },
        ]);
        await expectSettled(() => primary(page).isDisabled()).toBe(false);
      } finally {
        await page.close();
      }
    }, 60_000);

  for (const engine of engines)
    test(`inside OpenBot Desktop, a Claude plan finishes with nothing pasted: Desktop takes Claude's redirect, in ${engine}`, async () => {
      const server = new FakeServer("none", true);
      const page = await open(
        "/onboarding?step=ai",
        server,
        engine,
        "light",
        WIDE,
        { listens: true },
      );
      try {
        await heading(page, YOUR_AI);
        const chooser = chooserOf(page);
        await chooser.getByRole("button", { name: /^Anthropic/ }).click();
        await chooser
          .getByRole("button", { name: /^Sign in with my plan/ })
          .click();
        await chooser
          .getByText(
            "Anthropic opens in your browser. It finishes on its own once you approve.",
          )
          .waitFor();
        await shoot(page, "desktop-claude", engine, "light", WIDE);
        await chooser
          .getByRole("button", { name: "Sign in with Anthropic", exact: true })
          .click();
        await chooser
          .getByText("Waiting for you to approve it in your browser…")
          .waitFor();
        // The server sends Claude's redirect to Desktop's port; that page is opened, and linked.
        const claude = claudeLoopbackPage(DESKTOP_PORT);
        expect(server.signIns).toEqual([
          { provider: "anthropic", loopbackPort: DESKTOP_PORT },
        ]);
        await expectSettled(() =>
          chooser
            .getByRole("link", { name: "Open the sign-in page" })
            .getAttribute("href"),
        ).toBe(claude);
        await openedIn(page, server, claude);
        expect(server.opened).toContain(claude);
        // Nothing to paste: no box, and no word of one.
        await expectSettled(() => chooser.getByRole("textbox").count()).toBe(0);
        await expectSettled(() => chooser.textContent()).not.toContain("paste");
        expect(await desktopCalls(page)).toEqual([
          {
            command: "begin_sign_in_redirect",
            args: { provider: "anthropic" },
          },
          {
            command: "await_sign_in_redirect",
            args: { attemptId: "attempt-1", state: CLAUDE_REDIRECT_STATE },
          },
        ]);
        expect(await measured(page)).toEqual(FINE);
        await shoot(page, "desktop-claude-waiting", engine, "light", WIDE);

        // Claude's redirect reaches Desktop: its code and state go on to the server as code#state.
        await arrive(page, CLAUDE_REDIRECT_CODE);
        // Signed in, and connected at once, with nothing else pressed.
        await chooser.getByRole("status").waitFor();
        expect(server.finishes).toEqual([{ code: CLAUDE_CODE }]);
        expect(server.signInReads).toBe(0);
        await expectSettled(() => chooser.getByRole("textbox").count()).toBe(0);
        expect(server.replaces).toEqual([
          { provider: "anthropic", login: "plan" },
        ]);
        await expectSettled(() => primary(page).isDisabled()).toBe(false);
        await shoot(page, "desktop-claude-connected", engine, "light", WIDE);
      } finally {
        await page.close();
      }
    }, 90_000);

  for (const engine of engines)
    test(`inside OpenBot Desktop, Claude declining says so and signs in again, in ${engine}`, async () => {
      const server = new FakeServer("none", true);
      const page = await open(
        "/onboarding?step=ai",
        server,
        engine,
        "light",
        WIDE,
        { listens: true },
      );
      try {
        await heading(page, YOUR_AI);
        const chooser = chooserOf(page);
        await chooser.getByRole("button", { name: /^Anthropic/ }).click();
        await chooser
          .getByRole("button", { name: /^Sign in with my plan/ })
          .click();
        const signIn = chooser.getByRole("button", {
          name: "Sign in with Anthropic",
          exact: true,
        });
        await signIn.click();
        await arrive(page, null, "access_denied");
        const alert = chooser.getByRole("alert");
        await alert.waitFor();
        await expectSettled(() => alert.textContent()).toBe(
          "The Claude sign-in wasn't approved. Sign in again.",
        );
        expect(server.finishes).toEqual([]);
        await shoot(page, "desktop-claude-declined", engine, "light", WIDE);
        await signIn.click();
        await arrive(page, CLAUDE_REDIRECT_CODE);
        // Signed in, and connected at once.
        await chooser.getByRole("status").waitFor();
        expect(server.finishes).toEqual([{ code: CLAUDE_CODE }]);
      } finally {
        await page.close();
      }
    }, 60_000);

  for (const engine of engines)
    test(`inside OpenBot Desktop, ChatGPT's browser sign-in comes first and finishes with nothing pasted, and a code is the other way, in ${engine}`, async () => {
      const server = new FakeServer("none", true);
      const page = await open(
        "/onboarding?step=ai",
        server,
        engine,
        "light",
        WIDE,
        { listens: true },
      );
      try {
        await heading(page, YOUR_AI);
        const chooser = chooserOf(page);
        await chooser.getByRole("button", { name: /^OpenAI/ }).click();
        await chooser
          .getByRole("button", { name: /^Sign in with my plan/ })
          .click();
        // The browser first, with none of the paste's warnings: its last page loads here.
        await chooser
          .getByText(
            "OpenAI opens in your browser. It finishes on its own once you approve.",
          )
          .waitFor();
        await expectSettled(() =>
          chooser.getByText("This site can't be reached").count(),
        ).toBe(0);
        await expectSettled(() =>
          chooser
            .getByRole("img", { name: /This site can't be reached/ })
            .count(),
        ).toBe(0);
        await chooser
          .getByText(
            "You can also sign in with a code. It needs device code sign-in turned on in ChatGPT.",
          )
          .waitFor();
        await chooser
          .getByRole("button", { name: "Sign in with a code instead" })
          .waitFor();
        expect(await measured(page)).toEqual(FINE);
        await shoot(page, "desktop-chatgpt", engine, "light", WIDE);

        const signIn = chooser.getByRole("button", {
          name: "Sign in with ChatGPT",
          exact: true,
        });
        const waitingLine = chooser.getByText(
          "Waiting for you to approve it in your browser…",
        );
        await signIn.click();
        await waitingLine.waitFor();
        expect(server.signIns).toEqual([
          { provider: "openai", method: "browser" },
        ]);
        await expectSettled(() => chooser.getByRole("textbox").count()).toBe(0);
        await expectSettled(() =>
          chooser.getByLabel("Address from your browser").count(),
        ).toBe(0);
        await expectSettled(() => chooser.textContent()).not.toContain("paste");
        expect(await measured(page)).toEqual(FINE);
        await shoot(page, "desktop-chatgpt-waiting", engine, "light", WIDE);

        // Cancel sign-in: Desktop stops listening for it.
        await chooser.getByRole("button", { name: "Cancel sign-in" }).click();
        await signIn.waitFor();
        await signIn.click();
        await waitingLine.waitFor();
        await arrive(page, CHATGPT_CODE);
        // Signed in, and connected at once.
        await chooser.getByRole("status").waitFor();
        // The whole address, built from what arrived, as a person would have pasted it.
        expect(server.finishes).toEqual([{ code: CHATGPT_REDIRECT_ADDRESS }]);
        expect(await desktopCalls(page)).toEqual([
          { command: "begin_sign_in_redirect", args: { provider: "openai" } },
          {
            command: "await_sign_in_redirect",
            args: { attemptId: "attempt-1", state: CHATGPT_STATE },
          },
          {
            command: "cancel_sign_in_redirect",
            args: { attemptId: "attempt-1" },
          },
          { command: "begin_sign_in_redirect", args: { provider: "openai" } },
          {
            command: "await_sign_in_redirect",
            args: { attemptId: "attempt-2", state: CHATGPT_STATE },
          },
        ]);
        await shoot(page, "desktop-chatgpt-signed-in", engine, "light", WIDE);

        // The code, the other way: its steps, and the browser offered back below it.
        await chooser.getByRole("button", { name: "Change" }).click();
        await chooser.getByRole("button", { name: /^OpenAI/ }).click();
        await chooser
          .getByRole("button", { name: /^Sign in with my plan/ })
          .click();
        await chooser
          .getByRole("button", { name: "Sign in with a code instead" })
          .click();
        await chooser
          .getByRole("listitem")
          .filter({ hasText: "Get a sign-in code" })
          .waitFor();
        await chooser
          .getByText(
            "Your browser can sign in instead. It finishes on its own once you approve.",
          )
          .waitFor();
        await shoot(page, "desktop-chatgpt-code-way", engine, "light", WIDE);

        // Leaving the row while the browser sign-in waits: Desktop stops listening.
        await chooser
          .getByRole("button", { name: "Sign in with your browser instead" })
          .click();
        await signIn.click();
        await waitingLine.waitFor();
        await chooser.getByRole("button", { name: "Back" }).click();
        await page.waitForFunction(() =>
          (
            (window as unknown as Record<string, unknown>)
              .__desktopCalls as DesktopCall[]
          ).some(
            (call) =>
              call.command === "cancel_sign_in_redirect" &&
              call.args.attemptId === "attempt-3",
          ),
        );
      } finally {
        await page.close();
      }
    }, 90_000);

  for (const engine of engines)
    test(`inside OpenBot Desktop, Claude falls back to today's paste when Desktop can't listen, the server refuses the port, or the page isn't Desktop's, and ChatGPT to its code sign-in, in ${engine}`, async () => {
      const cases: {
        name: string;
        listens: boolean;
        loopback: FakeServer["loopback"];
        signIns: Record<string, unknown>[];
        calls: DesktopCall[];
      }[] = [
        {
          name: "busy",
          listens: false,
          loopback: "takes",
          signIns: [{ provider: "anthropic" }],
          calls: [
            {
              command: "begin_sign_in_redirect",
              args: { provider: "anthropic" },
            },
          ],
        },
        {
          name: "older-server",
          listens: true,
          loopback: "refuses",
          signIns: [
            { provider: "anthropic", loopbackPort: DESKTOP_PORT },
            { provider: "anthropic" },
          ],
          calls: [
            {
              command: "begin_sign_in_redirect",
              args: { provider: "anthropic" },
            },
            {
              command: "cancel_sign_in_redirect",
              args: { attemptId: "attempt-1" },
            },
          ],
        },
        {
          name: "not-desktops",
          listens: true,
          loopback: "ignores",
          signIns: [{ provider: "anthropic", loopbackPort: DESKTOP_PORT }],
          calls: [
            {
              command: "begin_sign_in_redirect",
              args: { provider: "anthropic" },
            },
            {
              command: "cancel_sign_in_redirect",
              args: { attemptId: "attempt-1" },
            },
          ],
        },
      ];
      for (const one of cases) {
        const server = new FakeServer("none", true);
        server.loopback = one.loopback;
        const page = await open(
          "/onboarding?step=ai",
          server,
          engine,
          "light",
          WIDE,
          { listens: one.listens },
        );
        try {
          await heading(page, YOUR_AI);
          const chooser = chooserOf(page);
          await chooser.getByRole("button", { name: /^Anthropic/ }).click();
          await chooser
            .getByRole("button", { name: /^Sign in with my plan/ })
            .click();
          await chooser
            .getByRole("button", {
              name: "Sign in with Anthropic",
              exact: true,
            })
            .click();
          // Today's paste, exactly as in a browser: Claude's code page, and the box for its code.
          const code = chooser.getByLabel("Code from your browser");
          await code.waitFor();
          await chooser
            .getByText(
              "Anthropic opens in your browser. Approve the request there, then paste the code it shows you.",
            )
            .waitFor();
          await expectSettled(() =>
            chooser
              .getByRole("link", { name: "Open the sign-in page" })
              .getAttribute("href"),
          ).toBe(String(example("AiSignInClaudeExample").url));
          expect(server.signIns).toEqual(one.signIns);
          expect(await desktopCalls(page)).toEqual(one.calls);
          if (one.name === "busy")
            await shoot(page, "desktop-fallback-claude", engine, "light", WIDE);
          await code.fill(CLAUDE_CODE);
          await chooser
            .getByRole("button", { name: "Finish", exact: true })
            .click();
          // Signed in, and connected at once.
          await chooser.getByRole("status").waitFor();
          expect(server.finishes).toEqual([{ code: CLAUDE_CODE }]);
        } finally {
          await page.close();
        }
      }

      // ChatGPT, where Desktop can't listen: what it does today, its code sign-in first, started at
      // once, with the address paste still the other way. Never the address paste first.
      const server = new FakeServer("none", true);
      // The first code waits, to be seen and cancelled; the next is approved.
      server.outcomes = ["never", "approved"];
      const page = await open(
        "/onboarding?step=ai",
        server,
        engine,
        "light",
        WIDE,
        { listens: false },
      );
      try {
        await heading(page, YOUR_AI);
        const chooser = chooserOf(page);
        await chooser.getByRole("button", { name: /^OpenAI/ }).click();
        await chooser
          .getByRole("button", { name: /^Sign in with my plan/ })
          .click();
        const signIn = chooser.getByRole("button", {
          name: "Sign in with ChatGPT",
          exact: true,
        });
        await signIn.click();
        await chooser.getByText("VU3W-87566").waitFor();
        await chooser
          .getByText(
            "OpenAI opens in your browser. Enter the code shown here, then approve. It finishes on its own.",
          )
          .waitFor();
        expect(server.signIns).toEqual([
          { provider: "openai", method: "device" },
        ]);
        await expectSettled(() =>
          chooser.getByLabel("Address from your browser").count(),
        ).toBe(0);
        await expectSettled(() =>
          chooser.getByText("This site can't be reached").count(),
        ).toBe(0);
        expect(await desktopCalls(page)).toEqual([
          { command: "begin_sign_in_redirect", args: { provider: "openai" } },
        ]);
        expect(await measured(page)).toEqual(FINE);
        await shoot(page, "desktop-fallback-chatgpt", engine, "light", WIDE);

        // Stopped: today's code steps, with the address paste offered below as the other way.
        await chooser.getByRole("button", { name: "Cancel sign-in" }).click();
        await chooser
          .getByRole("listitem")
          .filter({ hasText: "Get a sign-in code" })
          .waitFor();
        await chooser
          .getByText(
            "Can't turn on device code sign-in? Your browser can sign in instead. Its last page won't load, and you paste that page's address here.",
          )
          .waitFor();
        await chooser
          .getByRole("button", { name: "Copy an address instead" })
          .waitFor();
        expect(await measured(page)).toEqual(FINE);
        await shoot(
          page,
          "desktop-fallback-chatgpt-other-way",
          engine,
          "light",
          WIDE,
        );

        // Again: the code straight away, Desktop not asked again, and it finishes and connects.
        await signIn.click();
        await chooser.getByRole("status").waitFor();
        expect(server.signIns).toEqual([
          { provider: "openai", method: "device" },
          { provider: "openai", method: "device" },
        ]);
        expect(server.finishes).toEqual([]);
        expect((await desktopCalls(page)).length).toBe(1);
      } finally {
        await page.close();
      }
    }, 120_000);

  // The sign-in screens inside Desktop and in a plain browser, wide and at a phone's width, to set
  // beside the same screens before Desktop took the redirect.
  test.skipIf(!shots)(
    "screenshots of Claude's and ChatGPT's sign-in, inside Desktop and in a browser",
    async () => {
      for (const engine of engines)
        for (const window of [WIDE, PHONE])
          for (const where of ["desktop", "browser"] as const) {
            const server = new FakeServer("none", true);
            server.outcomes = ["never", "never", "never", "never"];
            const page = await open(
              "/onboarding?step=ai",
              server,
              engine,
              "light",
              window,
              where === "desktop" ? { listens: true } : false,
            );
            try {
              await heading(page, YOUR_AI);
              const chooser = chooserOf(page);
              for (const [row, button, name] of [
                [/^Anthropic/, "Sign in with Anthropic", "claude"],
                [/^OpenAI/, "Sign in with ChatGPT", "chatgpt"],
              ] as const) {
                await chooser.getByRole("button", { name: row }).click();
                await chooser
                  .getByRole("button", { name: /^Sign in with my plan/ })
                  .click();
                const signIn = chooser.getByRole("button", {
                  name: button,
                  exact: true,
                });
                await signIn.waitFor();
                expect(await measured(page)).toEqual(FINE);
                await shoot(
                  page,
                  `cmp-${where}-${name}`,
                  engine,
                  "light",
                  window,
                );
                await signIn.click();
                await chooser
                  .getByRole("button", { name: "Cancel sign-in" })
                  .waitFor();
                expect(await measured(page)).toEqual(FINE);
                await shoot(
                  page,
                  `cmp-${where}-${name}-waiting`,
                  engine,
                  "light",
                  window,
                );
                await chooser.getByRole("button", { name: "Back" }).click();
                await chooser.getByRole("button", { name: "Back" }).click();
              }
            } finally {
              await page.close();
            }
          }
    },
    300_000,
  );

  for (const engine of engines)
    test(`Settings shows Your AI, and removing it goes back to the organization's, in ${engine}`, async () => {
      const server = new FakeServer("organization", true);
      server.personal = GetPersonalAiConnectionResponse.parse(
        example("PersonalAiConnectionExample"),
      ) as PersonalAiConnection;
      const page = await open(
        "/settings/providers",
        server,
        engine,
        "light",
        WIDE,
      );
      try {
        await page.getByRole("heading", { name: "Your AI" }).waitFor();
        // The admin's section for the organization's AI says it is the organization's.
        await page
          .getByRole("heading", { name: "Organization's AI" })
          .waitFor();
        await page
          .getByRole("button", {
            name: /Anthropic.*Uses your Anthropic API key\./,
          })
          .click();
        const dialog = page.getByRole("dialog");
        await dialog.getByText("Your AI", { exact: true }).waitFor();
        await style(page);
        await dialog.getByRole("button", { name: "Remove" }).click();
        await page
          .getByRole("button", { name: /Your organization's AI/ })
          .waitFor();
        expect(server.removes).toBe(1);
      } finally {
        await page.close();
      }
    }, 60_000);

  for (const engine of engines)
    test(`switching into an organization with no AI sends them to the step at once, in ${engine}`, async () => {
      // Default has an AI for everyone; Acme has none, and the person has none of their own.
      const server = new FakeServer("organization", true);
      server.acme = personalFor("none");
      const page = await open("/", server, engine, "light", WIDE);
      try {
        await page.locator("[data-app-home]").waitFor();
        await page.getByRole("button", { name: "Work in Acme" }).click();
        // No second click: the gate decides again in Acme as soon as the app works there.
        await heading(page, YOUR_AI);
        expect(server.active).toBe("acme");
        expect(new URL(page.url()).searchParams.get("step")).toBe("ai");
        await expectSettled(() => page.locator("[data-app-home]").count()).toBe(
          0,
        );
      } finally {
        await page.close();
      }
    }, 60_000);

  for (const engine of engines)
    test(`the step lets them work in another organization of theirs, and says nothing of who is signed in, in ${engine}`, async () => {
      // Default has no AI and neither do they; Acme has one for everyone.
      const server = new FakeServer("none", true);
      server.acme = personalFor("organization");
      const page = await open("/", server, engine, "light", WIDE);
      try {
        await heading(page, YOUR_AI);
        await page
          .getByRole("heading", { name: "Or work in another organization" })
          .waitFor();
        await style(page);
        // Only the others: Default is where they are.
        const others = page.getByRole("group", {
          name: "Or work in another organization",
        });
        await expectSettled(() =>
          others.locator("[data-slot=item-title]").allTextContents(),
        ).toEqual(["Acme"]);
        await others.getByRole("button", { name: /Acme/ }).click();
        await page.locator("[data-app-home]").waitFor();
        expect(server.active).toBe("acme");
      } finally {
        await page.close();
      }

      // In one organization there is no list. Who is signed in is the account menu's, and Sign
      // out is the page's, at its top right: the step has neither.
      const alone = new FakeServer("none", true);
      const single = await open("/", alone, engine, "light", WIDE);
      try {
        await heading(single, YOUR_AI);
        await single.locator("[data-ai-scope]").waitFor();
        await expectSettled(() =>
          single
            .getByRole("heading", { name: "Or work in another organization" })
            .count(),
        ).toBe(0);
        await expectSettled(() =>
          single.getByText("Signed in as dana@example.com").count(),
        ).toBe(0);
        await expectSettled(() =>
          single
            .locator("[data-ai-scope]")
            .getByRole("button", { name: "Sign out" })
            .count(),
        ).toBe(0);
        await expectSettled(() =>
          single.getByRole("button", { name: "Sign out" }).count(),
        ).toBe(1);
      } finally {
        await single.close();
      }
    }, 90_000);

  /*
   * Your AI opens as the prototype's does: the providers' room grows, so the sentence above glides
   * up rather than jumping. And the providers are one list that scrolls inside its card, its foot
   * fading while there is more below and its top once it is scrolled.
   */
  for (const engine of engines)
    test(`Your AI opens smoothly, onto one list whose edges fade where it scrolls, in ${engine}`, async () => {
      // The page's classes, read from the step once it is open, style the page measured below
      // from its first frame.
      const first = await open(
        "/onboarding?step=ai",
        new FakeServer("none", true),
        engine,
        "light",
        WIDE,
      );
      let classes: string[];
      try {
        await first.locator("[data-ai-providers-scroll]").waitFor();
        classes = await first.evaluate(() => [
          ...new Set(
            [...document.querySelectorAll("[class]")].flatMap((element) => [
              ...element.classList,
            ]),
          ),
        ]);
      } finally {
        await first.close();
      }
      const page = await open(
        "/onboarding?step=ai",
        new FakeServer("none", true),
        engine,
        "light",
        WIDE,
        false,
        "no-preference",
      );
      try {
        const title = page.getByRole("heading", { name: YOUR_AI });
        await title.waitFor();
        await page.addStyleTag({ content: await stylesheet(classes) });
        // Measured on a slow computer too: Chromium's CPU slowed six times drops frames as
        // GitHub's standard runner does for a pull request from a fork, where a limit on each
        // frame's step failed every run (OpenBot PR 4071).
        const cdp =
          engine === "chromium"
            ? await page.context().newCDPSession(page)
            : null;
        await cdp?.send("Emulation.setCPUThrottlingRate", {
          rate: 6,
        });
        // Every frame's top of the sentence and the frame's time, until the providers have opened.
        await page.evaluate(() => {
          const frames: { at: number; top: number }[] = [];
          (window as unknown as { frames_: typeof frames }).frames_ = frames;
          const look = (at: number) => {
            const h1 = document.querySelector("h1");
            if (h1) frames.push({ at, top: h1.getBoundingClientRect().top });
            if (!document.querySelector("[data-ai-providers-open]"))
              requestAnimationFrame(look);
          };
          requestAnimationFrame(look);
        });
        await page.locator("[data-ai-providers-open]").waitFor();
        const frames = await page.evaluate(
          () =>
            (window as unknown as { frames_: { at: number; top: number }[] })
              .frames_,
        );
        const tops = frames.map((frame) => frame.top);
        const [low, high] = [Math.min(...tops), Math.max(...tops)];
        // It moved, through frames on the way rather than in one jump, and never faster than
        // its glide does, measured by the frame's time as MDN has an animation measure it
        // (https://developer.mozilla.org/docs/Web/API/Window/requestAnimationFrame): a slower
        // machine drops frames, so a frame's step grows with it, but the speed doesn't. The
        // glide's fastest is about 1.2px a millisecond, and a jump of the whole way in one frame
        // about ten times that.
        expect(high - low).toBeGreaterThan(40);
        // In between: clear of where it rests at each end, and of its last few pixels of
        // settling from the step's own entrance at the top.
        expect(
          tops.filter((top) => top > low + 2 && top < high - (high - low) / 10)
            .length,
        ).toBeGreaterThanOrEqual(5);
        // Each frame took at least the time its step needs at 4px a millisecond. Bounded from
        // below, as a real clock may be: load only lengthens a frame.
        const spare = frames
          .slice(1)
          .map(
            (frame, at) =>
              frame.at -
              frames[at].at -
              Math.abs(frame.top - frames[at].top) / 4,
          );
        expect(Math.min(...spare)).toBeGreaterThanOrEqual(0);
        await cdp?.send("Emulation.setCPUThrottlingRate", { rate: 1 });
        await cdp?.detach();

        const list = page.locator("[data-ai-providers-scroll]");
        const edges = () =>
          list.evaluate((element) => ({
            scrolls: element.scrollHeight > element.clientHeight,
            above: element.hasAttribute("data-more-above"),
            below: element.hasAttribute("data-more-below"),
            fades: /transparent|rgba\(0, 0, 0, 0\)/.test(
              getComputedStyle(element).maskImage,
            ),
          }));
        expect(await edges()).toEqual({
          scrolls: true,
          above: false,
          below: true,
          fades: true,
        });
        await list.evaluate((element) => {
          element.scrollTop = element.scrollHeight;
        });
        await page.waitForFunction(() =>
          document
            .querySelector("[data-ai-providers-scroll]")
            ?.hasAttribute("data-more-above"),
        );
        expect(await edges()).toEqual({
          scrolls: true,
          above: true,
          below: false,
          fades: true,
        });

        const fadesOnClick = (button: Locator) =>
          button.evaluate((element) => {
            const panel = element.closest("[data-ai-provider-panel]");
            if (!panel) return false;
            const end = performance.now() + 600;
            return new Promise<boolean>((resolve) => {
              const sample = () => {
                if (!panel.isConnected || performance.now() >= end) {
                  resolve(false);
                  return;
                }
                const opacity = Number(getComputedStyle(panel).opacity);
                if (opacity > 0 && opacity < 1) resolve(true);
                else requestAnimationFrame(sample);
              };
              (element as HTMLButtonElement).click();
              requestAnimationFrame(sample);
            });
          });
        const chooser = chooserOf(page);
        expect(
          await fadesOnClick(
            chooser.getByRole("button", { name: "OpenAI", exact: true }),
          ),
        ).toBe(true);
        const back = chooser.getByRole("button", { name: "Back" });
        await back.waitFor();
        // Let the form finish entering before checking the reverse exit.
        await page.waitForFunction(() => {
          const panel = document.querySelector("[data-ai-provider-panel]");
          return panel && getComputedStyle(panel).opacity === "1";
        });
        expect(await fadesOnClick(back)).toBe(true);
        await list.waitFor();
      } finally {
        await page.close();
      }
    }, 90_000);

  /** Your AI, opened at its address, with its way out drawn. */
  async function toTheStep(page: Page, other: string) {
    await heading(page, YOUR_AI);
    await page.getByText(other).first().waitFor();
    await style(page);
    return page.getByRole("group", { name: "Or work in another organization" });
  }

  /*
   * Reported on 1.2.0-rc.2: on Connect your AI, picking another organization skipped the step to the
   * name, its Get started left a blank page, and a reload was back at Connect your AI offering the
   * organization just left. Only an organization with an AI for everyone is offered, and picking it
   * goes on with onboarding there, past Your AI.
   */
  for (const engine of engines)
    test(`a new person picks another organization's AI on the step and goes on there, in ${engine}`, async () => {
      // Default and Acme have no AI, and neither does the person; Globex has one for everyone.
      const server = new FakeServer("none");
      server.acme = personalFor("none");
      server.globex = personalFor("organization");
      const page = await open(
        "/onboarding?step=ai",
        server,
        engine,
        "light",
        WIDE,
      );
      try {
        const others = await toTheStep(page, "Globex");
        // Acme has no AI either, so it is no way out.
        await expectSettled(() =>
          others.locator("[data-slot=item-title]").allTextContents(),
        ).toEqual(["Globex"]);
        await others.getByRole("button", { name: /Globex/ }).click();
        // Globex has an AI for everyone, so onboarding goes on there without Your AI, and isn't
        // finished by the switch.
        await page.waitForURL(
          (url) =>
            url.pathname === "/onboarding" &&
            url.searchParams.get("step") !== null &&
            url.searchParams.get("step") !== "ai",
        );
        expect(server.active).toBe("globex");
        expect(server.completes).toBe(0);
      } finally {
        await page.close();
      }
    }, 60_000);

  for (const engine of engines)
    test(`an organization whose AI is gone by the time it is picked holds them at the step there, in ${engine}`, async () => {
      const server = new FakeServer("none");
      server.globex = personalFor("organization");
      const page = await open(
        "/onboarding?step=ai",
        server,
        engine,
        "light",
        WIDE,
      );
      try {
        const others = await toTheStep(page, "Globex");
        // Its AI is removed after the list was drawn and before the pick.
        server.globex = personalFor("none");
        const asked = page.waitForResponse((response) =>
          response
            .url()
            .endsWith("/api/v2/organizations/globex/people/me/ai-connection"),
        );
        await others.getByRole("button", { name: /Globex/ }).click();
        await asked;
        await page.waitForFunction(() => document.querySelector("h1") !== null);
        // Held at Connect your AI in Globex: not the name step, and not finished.
        await heading(page, YOUR_AI);
        await expectSettled(() =>
          page
            .getByRole("heading", { name: "What should we call you?" })
            .count(),
        ).toBe(0);
        expect(server.active).toBe("globex");
        expect(new URL(page.url()).searchParams.get("step")).toBe("ai");
        expect(server.completes).toBe(0);
        expect(server.onboarding.step).toBe(12);
        await chooserOf(page)
          .getByRole("button", { name: "OpenAI", exact: true })
          .waitFor();
        await expectSettled(() => primary(page).count()).toBe(0);
      } finally {
        await page.close();
      }
    }, 60_000);

  for (const engine of engines)
    test(`on Cloud the organization's AI is said to be the organization's, in ${engine}`, async () => {
      const server = new FakeServer("organization", true);
      server.personal = GetPersonalAiConnectionResponse.parse(
        example("PersonalAiConnectionExample"),
      ) as PersonalAiConnection;
      const page = await open(
        "/settings/providers",
        server,
        engine,
        "light",
        WIDE,
      );
      try {
        // Its key is the organization's, not the admin's own.
        await page
          .getByRole("button", {
            name: /OpenAI.*Uses your organization's OpenAI API key\./,
          })
          .waitFor();
      } finally {
        await page.close();
      }

      // With none set yet, the dialog sets one up rather than changing it.
      const unset = new FakeServer("organization", true);
      unset.personal = GetPersonalAiConnectionResponse.parse({
        ...example("PersonalAiConnectionExample"),
        organization: { ready: false, provider: null },
      }) as PersonalAiConnection;
      const second = await open(
        "/settings/providers",
        unset,
        engine,
        "light",
        WIDE,
      );
      try {
        await second
          .getByRole("button", {
            name: /Not chosen yet.*Choose an AI for everyone in your organization\./,
          })
          .click();
        const dialog = second.getByRole("dialog");
        await dialog
          .getByText("Set up your organization's AI", { exact: true })
          .waitFor();
        await expectSettled(() =>
          dialog.getByText("Change AI connection").count(),
        ).toBe(0);
      } finally {
        await second.close();
      }
    }, 60_000);

  for (const engine of engines)
    test(`the other way, a ChatGPT plan signs in in the browser with the address it lands on, connects, and Settings names it, in ${engine}`, async () => {
      const server = new FakeServer("none", true);
      const page = await open(
        "/onboarding?step=ai",
        server,
        engine,
        "light",
        WIDE,
      );
      try {
        await heading(page, YOUR_AI);
        const chooser = chooserOf(page);
        await chooser.getByRole("button", { name: /^OpenAI/ }).click();
        await chooser
          .getByRole("button", { name: /^Sign in with my plan/ })
          .click();
        // The code comes first; copying the address is the other way, below it.
        await expectSettled(() =>
          chooser.getByText("This site can't be reached").count(),
        ).toBe(0);
        await chooser
          .getByRole("button", { name: "Copy an address instead" })
          .click();
        // Before OpenAI opens: what will happen, in order, and the page they will land on.
        for (const step of [
          "Sign in to ChatGPT and approve the request.",
          "Your browser then shows “This site can't be reached”. That's expected.",
          "Copy the address at the top of that page and paste it here.",
        ])
          await chooser
            .getByRole("listitem")
            .filter({ hasText: step })
            .waitFor();
        await chooser
          .getByRole("img", {
            name: "A browser tab that says “This site can't be reached”, with its address at the top marked to copy",
          })
          .waitFor();
        const signIn = chooser.getByRole("button", {
          name: "Sign in with ChatGPT",
          exact: true,
        });
        await signIn.click();
        // ChatGPT's page, opened and linked, and the field for the address it sends the browser to.
        const address = chooser.getByLabel("Address from your browser");
        await address.waitFor();
        await chooser
          .getByText(
            "Approve the request in OpenAI's tab. When it says “This site can't be reached”, copy its address and paste it below.",
          )
          .waitFor();
        await expectSettled(() => address.getAttribute("placeholder")).toBe(
          "http://localhost:1455/auth/callback?code=…",
        );
        // An address to paste here, never Claude's code.
        await expectSettled(() =>
          chooser.getByLabel("Code from your browser").count(),
        ).toBe(0);
        const chatgpt = String(example("AiSignInChatGptBrowserExample").url);
        await expectSettled(() =>
          chooser
            .getByRole("link", { name: "Open the sign-in page" })
            .getAttribute("href"),
        ).toBe(chatgpt);
        await openedIn(page, server, chatgpt);
        expect(server.opened).toContain(chatgpt);
        // No code to enter at ChatGPT, and no way to the code sign-in while this one waits.
        await expectSettled(() =>
          chooser.getByRole("group", { name: "Your code" }).count(),
        ).toBe(0);
        await expectSettled(() =>
          chooser
            .getByRole("button", { name: "Sign in with a code instead" })
            .count(),
        ).toBe(0);
        const alert = chooser.getByRole("alert");
        const finish = chooser.getByRole("button", {
          name: "Finish",
          exact: true,
        });

        // The wrong tab's address (OpenAI's own sign-in page): said here, and nothing is sent.
        await address.fill(chatgpt);
        await finish.click();
        await alert.waitFor();
        await expectSettled(() => alert.textContent()).toBe(
          "That's the address of OpenAI's sign-in page. Finish signing in there, then copy the address of the page that won't load.",
        );
        expect(server.finishes).toEqual([]);
        await expectSettled(() => address.getAttribute("aria-invalid")).toBe(
          "true",
        );

        // The clipboard, as a person's copy leaves it. Chromium's, as CI runs it; elsewhere typed.
        const clipboard = engine === "chromium";
        if (clipboard)
          await page
            .context()
            .grantPermissions(["clipboard-read", "clipboard-write"], {
              origin: ORIGIN,
            });
        const copy = (text: string) =>
          page.evaluate(
            (copied) => navigator.clipboard.writeText(copied),
            text,
          );

        // An address from another sign-in, pasted with the keyboard: sent at once, the server
        // refuses it, and the box stays open for the right one.
        const stale =
          "http://localhost:1455/auth/callback?code=ac_older&state=older";
        await address.fill("");
        if (clipboard) {
          await copy(stale);
          await address.focus();
          await page.keyboard.press("ControlOrMeta+V");
        } else {
          await address.fill(stale);
          await finish.click();
        }
        await chooser.getByText(CHATGPT_OTHER_SIGN_IN).waitFor();
        await expectSettled(() => address.isVisible()).toBe(true);
        await expectSettled(() => address.inputValue()).toBe(stale);
        await expectSettled(() =>
          chooser.getByRole("button", { name: "Connect" }).count(),
        ).toBe(0);

        // Back from OpenAI's tab with the box empty: the cursor waits in it.
        await address.fill("");
        await page.evaluate(() => {
          (document.activeElement as HTMLElement | null)?.blur();
          window.dispatchEvent(new Event("focus"));
        });
        expect(
          await page.evaluate(() => document.activeElement?.id ?? null),
        ).toBe("ai-connection-code");

        // ChatGPT sent the browser back with an error: the sign-in is over, and starts again.
        await address.fill(
          "http://localhost:1455/auth/callback?error=access_denied&state=example",
        );
        await finish.click();
        await chooser.getByText(CHATGPT_NOT_APPROVED).waitFor();
        await signIn.waitFor();
        await expectSettled(() => address.count()).toBe(0);
        await signIn.click();
        await address.waitFor();

        // The right address, with the spaces a copy brings, by Paste: it finishes at once.
        if (clipboard) {
          await copy(`  ${CHATGPT_ADDRESS}\n`);
          await chooser.getByRole("button", { name: "Paste" }).click();
        } else {
          await address.fill(`  ${CHATGPT_ADDRESS}\n`);
          await finish.click();
        }
        // Signed in, and connected at once, with nothing else pressed.
        const connected = chooser.getByRole("status");
        await connected.waitFor();
        // The browser sign-in, the default: no method asked for.
        expect(server.signIns).toEqual([
          { provider: "openai" },
          { provider: "openai" },
        ]);
        expect(server.finishes).toEqual([
          { code: stale },
          {
            code: "http://localhost:1455/auth/callback?error=access_denied&state=example",
          },
          { code: CHATGPT_ADDRESS },
        ]);
        // Finished by the address alone: never read in a loop.
        expect(server.signInReads).toBe(0);
        expect(server.replaces).toEqual([
          { provider: "openai", login: "plan" },
        ]);
        await expectSettled(() => connected.textContent()).toContain(
          "Signed in with your ChatGPT plan.",
        );

        await primary(page).click();
        await page.locator("[data-app-home]").waitFor();
        await page.goto(`${ORIGIN}/settings/providers`);
        await page
          .getByRole("button", {
            name: /OpenAI.*Signed in with your ChatGPT plan\./,
          })
          .click();
        const dialog = page.getByRole("dialog");
        await dialog
          .getByText(
            "Bots use OpenAI when they work for you. It's yours alone, and OpenBot keeps you signed in.",
          )
          .waitFor();
        await dialog.getByText("ChatGPT plan", { exact: true }).waitFor();
      } finally {
        await page.close();
      }
    }, 90_000);

  for (const engine of engines)
    test(`a ChatGPT plan signs in with a code first, the setting it needs said and linked, read until approved, in ${engine}`, async () => {
      const server = new FakeServer("none", true);
      // The first code is never approved (the setting was off at ChatGPT); a new one is.
      server.outcomes = ["never", "approved"];
      const page = await open(
        "/onboarding?step=ai",
        server,
        engine,
        "light",
        WIDE,
      );
      try {
        await heading(page, YOUR_AI);
        const chooser = chooserOf(page);
        await chooser.getByRole("button", { name: /^OpenAI/ }).click();
        await chooser
          .getByRole("button", { name: /^Sign in with my plan/ })
          .click();
        // First: the setting ChatGPT needs, and the link straight to it. No page that won't load.
        for (const step of [
          "Turn on device code sign-in",
          "Get a sign-in code",
          "Approve in your browser",
        ])
          await chooser
            .getByRole("listitem")
            .filter({ hasText: step })
            .waitFor();
        // A work or school account: its admin turns it on, and a key needs neither.
        await chooser
          .getByText(OUTSIDE_STEPS.chatgptDeviceCodeWorkspace.says, {
            exact: false,
          })
          .first()
          .waitFor();
        const settings = chooser.getByRole("link", {
          name: "Open ChatGPT's security settings",
        });
        await expectSettled(() => settings.getAttribute("href")).toBe(
          CHATGPT_SECURITY_SETTINGS,
        );
        await expectSettled(() => settings.getAttribute("target")).toBe(
          "_blank",
        );
        await expectSettled(() =>
          chooser.getByText("This site can't be reached").count(),
        ).toBe(0);
        // The other way, below it.
        await chooser
          .getByRole("button", { name: "Copy an address instead" })
          .waitFor();
        await chooser
          .getByRole("button", { name: "Sign in with ChatGPT", exact: true })
          .click();
        // The code to enter on ChatGPT's page, and the page itself: opened, and linked.
        // The code stands on its own, big, with a copy button, and the line that says OpenAI's
        // page asks for it in Codex's words (found in use, 12 Dec 2026).
        const code = chooser.getByRole("group", { name: "Your code" });
        const shown = code.getByText("VU3W-87566", { exact: true });
        await shown.waitFor();
        await style(page);
        expect(
          await shown.evaluate((node) =>
            Number.parseFloat(getComputedStyle(node).fontSize),
          ),
        ).toBeGreaterThanOrEqual(20);
        await code.getByRole("button", { name: "Copy the code" }).waitFor();
        await code
          .getByText(OUTSIDE_STEPS.chatgptDeviceCodePage.says)
          .waitFor();
        await chooser
          .getByText(
            "OpenAI opens in your browser. Enter the code shown here, then approve. It finishes on its own.",
          )
          .waitFor();
        const device = String(example("AiSignInChatGptExample").url);
        await expectSettled(() =>
          chooser
            .getByRole("link", { name: "Open the sign-in page" })
            .getAttribute("href"),
        ).toBe(device);
        await expectSettled(() =>
          chooser.getByLabel("Address from your browser").count(),
        ).toBe(0);
        // Waiting: if ChatGPT's page says the setting is off, the link to it, and a new code.
        await expectSettled(() =>
          chooser
            .getByRole("link", { name: "ChatGPT's security settings" })
            .getAttribute("href"),
        ).toBe(CHATGPT_SECURITY_SETTINGS);
        await chooser
          .getByRole("button", { name: "Copy an address instead" })
          .waitFor({ state: "detached" });
        await chooser.getByRole("button", { name: "Get a new code" }).click();
        // Read every interval until ChatGPT says it is approved: pending once, then approved, and
        // connected at once.
        const connected = chooser.getByRole("status");
        await connected.waitFor();
        expect(server.signIns).toEqual([
          { provider: "openai", method: "device" },
          { provider: "openai", method: "device" },
        ]);
        expect(server.signIn?.reads).toBe(2);
        expect(server.finishes).toEqual([]);
        await openedIn(page, server, device);
        expect(server.opened).toContain(device);
        expect(server.replaces).toEqual([
          { provider: "openai", login: "plan" },
        ]);
        await expectSettled(() => connected.textContent()).toContain(
          "Signed in with your ChatGPT plan.",
        );
      } finally {
        await page.close();
      }
    }, 90_000);

  for (const engine of engines)
    test(`regression: a ChatGPT code OpenAI refuses on its side carries on in place with a new code, in ${engine}`, async () => {
      const server = new FakeServer("none", true);
      /*
       * First: OpenAI's page refuses the code (device code sign-in was off), which its poll never
       * says, so it reads as waiting. Then OpenAI ends one on its side, which the server reads and
       * says. Then the setting is on, and a new code is approved.
       */
      server.outcomes = ["never", "failed", "approved"];
      const page = await open(
        "/onboarding?step=ai",
        server,
        engine,
        "light",
        WIDE,
      );
      try {
        await heading(page, YOUR_AI);
        const chooser = page.locator("[data-ai-chooser]");
        await chooser.getByRole("button", { name: /^OpenAI/ }).click();
        await chooser
          .getByRole("button", { name: /^Sign in with my plan/ })
          .click();
        await chooser
          .getByRole("button", { name: "Sign in with ChatGPT", exact: true })
          .click();
        await chooser.getByText("VU3W-87566").waitFor();
        const newCode = chooser.getByRole("button", { name: "Get a new code" });
        // Waiting: what to do if OpenAI's page refuses, with the setting's link, said in a group of
        // its own, never as an alert while nothing has gone wrong.
        const help = chooser.getByRole("group").filter({
          has: page.getByRole("button", { name: "Get a new code" }),
        });
        await help.waitFor();
        await expectSettled(() =>
          help
            .getByRole("link", { name: "ChatGPT's security settings" })
            .getAttribute("href"),
        ).toBe(CHATGPT_SECURITY_SETTINGS);
        await expectSettled(() => chooser.getByRole("alert").count()).toBe(0);

        // Back from OpenAI's tab, where the setting was just turned on: one key from a new code.
        await page.evaluate(() => {
          (document.activeElement as HTMLElement | null)?.blur();
          window.dispatchEvent(new Event("blur"));
          window.dispatchEvent(new Event("focus"));
        });
        expect(
          await newCode.evaluate((button) => button === document.activeElement),
        ).toBe(true);
        await page.keyboard.press("Enter");

        // A new code, in place: the provider still chosen, never the list. OpenAI ends this one, and
        // the server says so: why, the setting, and the same press.
        const alert = chooser.getByRole("alert");
        await alert.waitFor();
        expect(server.signIns).toEqual([
          { provider: "openai", method: "device" },
          { provider: "openai", method: "device" },
        ]);
        await expectSettled(() =>
          chooser.getByRole("button", { name: /^Grok/ }).count(),
        ).toBe(0);
        await expectSettled(() =>
          chooser
            .getByRole("link", { name: "Open ChatGPT's security settings" })
            .last()
            .getAttribute("href"),
        ).toBe(CHATGPT_SECURITY_SETTINGS);
        await expectSettled(() =>
          chooser
            .getByRole("button", { name: "Sign in with ChatGPT", exact: true })
            .count(),
        ).toBe(0);
        await newCode.click();

        // The third code is approved, and connected at once.
        await chooser.getByRole("status").waitFor();
        expect(server.signIns).toHaveLength(3);
        expect(server.replaces).toEqual([
          { provider: "openai", login: "plan" },
        ]);
      } finally {
        await page.close();
      }
    }, 90_000);

  for (const engine of engines)
    test(`the code to enter on the provider's page copies with one press, for ChatGPT and xAI, in ${engine}`, async () => {
      const server = new FakeServer("none", true);
      // Both wait to be approved, so the code stays on screen.
      server.outcomes = ["never", "never"];
      const page = await open(
        "/onboarding?step=ai",
        server,
        engine,
        "light",
        WIDE,
      );
      // Chromium reads the clipboard back with leave to. WebKit writes on a press without asking,
      // but refuses a read that no press started, so there the test notes what the page handed
      // the real clipboard and reads that.
      if (engine === "chromium")
        await page
          .context()
          .grantPermissions(["clipboard-read", "clipboard-write"], {
            origin: ORIGIN,
          });
      const clipboard = () =>
        engine === "chromium"
          ? page.evaluate(() => navigator.clipboard.readText())
          : page.evaluate(
              () =>
                (window as unknown as { __written?: string }).__written ?? "",
            );
      try {
        await heading(page, YOUR_AI);
        if (engine !== "chromium")
          await page.evaluate(() => {
            const board = navigator.clipboard;
            const write = board.writeText.bind(board);
            board.writeText = async (text: string) => {
              await write(text);
              (window as unknown as { __written?: string }).__written = text;
            };
          });
        const chooser = chooserOf(page);
        const copy = chooser.getByRole("button", { name: "Copy the code" });

        // ChatGPT's code: copied as shown, and the button says so.
        await chooser.getByRole("button", { name: /^OpenAI/ }).click();
        await chooser
          .getByRole("button", { name: /^Sign in with my plan/ })
          .click();
        await chooser
          .getByRole("button", { name: "Sign in with ChatGPT", exact: true })
          .click();
        await chooser.getByText("VU3W-87566").waitFor();
        await expectSettled(() => copy.textContent()).toBe("Copy");
        await copy.click();
        await chooser
          .getByRole("button", { name: "Copy the code" })
          .filter({
            hasText: "Copied",
          })
          .waitFor();
        expect(await clipboard()).toBe("VU3W-87566");
        await expectSettled(() => chooser.getByRole("alert").count()).toBe(0);

        // xAI's, the same way.
        await chooser.getByRole("button", { name: "Cancel sign-in" }).click();
        await copy.waitFor({ state: "detached" });
        await chooser.getByRole("button", { name: "Back" }).click();
        await chooser.getByRole("button", { name: "Back" }).click();
        await chooser.getByRole("button", { name: /^Grok/ }).click();
        await chooser
          .getByRole("button", { name: "Sign in", exact: true })
          .click();
        await chooser
          .getByRole("button", { name: "Sign in with Grok", exact: true })
          .click();
        await chooser.getByText("MQ7T-WD4X").waitFor();
        await expectSettled(() => copy.textContent()).toBe("Copy");
        await copy.click();
        await chooser
          .getByRole("button", { name: "Copy the code" })
          .filter({
            hasText: "Copied",
          })
          .waitFor();
        expect(await clipboard()).toBe("MQ7T-WD4X");
      } finally {
        await page.close();
      }
    }, 90_000);

  for (const engine of engines)
    test(`ChatGPT giving no code says the setting is off and links to it, and the address is still a way in, in ${engine}`, async () => {
      const server = new FakeServer("none", true);
      server.deviceOff = true;
      const page = await open(
        "/onboarding?step=ai",
        server,
        engine,
        "light",
        WIDE,
      );
      try {
        await heading(page, YOUR_AI);
        const chooser = chooserOf(page);
        await chooser.getByRole("button", { name: /^OpenAI/ }).click();
        await chooser
          .getByRole("button", { name: /^Sign in with my plan/ })
          .click();
        const signIn = chooser.getByRole("button", {
          name: "Sign in with ChatGPT",
          exact: true,
        });
        await signIn.click();
        // What is off, said plainly, never the server's own sentence, with the link to the setting.
        const alert = chooser.getByRole("alert");
        await alert.waitFor();
        await expectSettled(() => alert.textContent()).toBe(CHATGPT_DEVICE_OFF);
        const links = chooser.getByRole("link", {
          name: "Open ChatGPT's security settings",
        });
        // In the first step, and again under what went wrong.
        await expectSettled(() => links.count()).toBe(2);
        for (const href of await links.evaluateAll((all) =>
          all.map((link) => link.getAttribute("href")),
        ))
          expect(href).toBe(CHATGPT_SECURITY_SETTINGS);
        await expectSettled(() => chooser.getByText("VU3W-87566").count()).toBe(
          0,
        );
        await expectSettled(() =>
          chooser.getByRole("button", { name: "Connect" }).count(),
        ).toBe(0);
        expect(server.signIns).toEqual([
          { provider: "openai", method: "device" },
        ]);

        // The other way is still there: the address, with its steps first, and it finishes.
        await chooser
          .getByRole("button", { name: "Copy an address instead" })
          .click();
        await expectSettled(() => alert.count()).toBe(0);
        await chooser
          .getByRole("listitem")
          .filter({
            hasText:
              "Your browser then shows “This site can't be reached”. That's expected.",
          })
          .waitFor();
        await signIn.click();
        const address = chooser.getByLabel("Address from your browser");
        await address.fill(CHATGPT_ADDRESS);
        await chooser
          .getByRole("button", { name: "Finish", exact: true })
          .click();
        // Signed in, and connected at once.
        await chooser.getByRole("status").waitFor();
        expect(server.signIns).toEqual([
          { provider: "openai", method: "device" },
          { provider: "openai" },
        ]);
        expect(server.finishes).toEqual([{ code: CHATGPT_ADDRESS }]);

        // And back: the code is one press away, the address steps gone.
        await chooser.getByRole("button", { name: "Change" }).click();
        await chooser.getByRole("button", { name: /^OpenAI/ }).click();
        await chooser
          .getByRole("button", { name: /^Sign in with my plan/ })
          .click();
        await chooser
          .getByRole("button", { name: "Copy an address instead" })
          .click();
        await chooser
          .getByRole("button", { name: "Sign in with a code instead" })
          .click();
        await chooser
          .getByRole("link", { name: "Open ChatGPT's security settings" })
          .waitFor();
        await expectSettled(() =>
          chooser.getByText("This site can't be reached").count(),
        ).toBe(0);
      } finally {
        await page.close();
      }
    }, 90_000);

  for (const engine of engines)
    test(`a Claude plan signs in with the code Claude's page shows, in Settings, in ${engine}`, async () => {
      const server = new FakeServer("organization", true);
      const page = await open(
        "/settings/providers",
        server,
        engine,
        "light",
        WIDE,
      );
      try {
        await page
          .getByRole("button", { name: /Your organization's AI/ })
          .click();
        const dialog = page.getByRole("dialog");
        await dialog.getByRole("button", { name: /^Anthropic/ }).waitFor();
        // Styled, so the dialog sits over its backdrop as it does in the app.
        await style(page);
        await dialog.getByRole("button", { name: /^Anthropic/ }).click();
        await expectSettled(() =>
          dialog.getByRole("tab").allTextContents(),
        ).toEqual(["Sign in with my plan", "Use an API key"]);
        const signIn = dialog.getByRole("button", {
          name: "Sign in with Anthropic",
          exact: true,
        });
        await signIn.click();
        const code = dialog.getByLabel("Code from your browser");
        await code.waitFor();
        await expectSettled(() =>
          dialog
            .getByRole("link", { name: "Open the sign-in page" })
            .getAttribute("href"),
        ).toBe(String(example("AiSignInClaudeExample").url));

        // A code Claude didn't give: the server's sentence, and the way to sign in again.
        await code.fill("not-the-code");
        await dialog
          .getByRole("button", { name: "Finish", exact: true })
          .click();
        const alert = dialog.getByRole("alert");
        await alert.waitFor();
        await expectSettled(() => alert.textContent()).toBe(
          "Claude didn't approve the sign-in. Sign in again.",
        );
        await signIn.click();
        await code.fill(`  ${CLAUDE_CODE}  `);
        await dialog
          .getByRole("button", { name: "Finish", exact: true })
          .click();
        // Signed in, and connected at once, with nothing else pressed.
        await connectedTo(dialog, "Anthropic").waitFor();
        expect(server.signIns).toEqual([
          { provider: "anthropic" },
          { provider: "anthropic" },
        ]);
        expect(server.finishes).toEqual([
          { code: "not-the-code" },
          { code: CLAUDE_CODE },
        ]);
        // Finished by the code alone: never read in a loop.
        expect(server.signInReads).toBe(0);
        expect(server.replaces).toEqual([
          { provider: "anthropic", login: "plan" },
        ]);
        await dialog.getByRole("button", { name: "Done" }).click();
        await page
          .getByRole("button", {
            name: /Anthropic.*Signed in with your Claude plan\./,
          })
          .waitFor();
      } finally {
        await page.close();
      }
    }, 90_000);

  for (const engine of engines)
    test(`xAI signs in with the code on its page, and Google offers its API key alone, in ${engine}`, async () => {
      const server = new FakeServer("none", true);
      const page = await open(
        "/onboarding?step=ai",
        server,
        engine,
        "light",
        WIDE,
      );
      try {
        await heading(page, YOUR_AI);
        const chooser = chooserOf(page);
        await chooser.getByRole("button", { name: /^Grok/ }).click();
        await chooser.getByRole("button", { name: "Use an API key" }).waitFor();
        await chooser
          .getByRole("button", { name: "Sign in", exact: true })
          .click();
        await chooser
          .getByRole("button", { name: "Sign in with Grok", exact: true })
          .click();
        await chooser.getByText("MQ7T-WD4X").waitFor();
        /*
         * Nothing to type: a sign-in asks for no model, as a key or a plan doesn't. The picker
         * offers what xAI lists for it; the connection names xAI's usual one for runs nobody picked.
         */
        await expectSettled(() =>
          chooser.getByLabel("Model name").count(),
        ).toBe(0);
        await expectSettled(() => chooser.getByRole("textbox").count()).toBe(0);
        // Signed in, and connected at once, with nothing else pressed.
        const connected = chooser.getByRole("status");
        await connected.waitFor();
        expect(server.replaces).toEqual([
          { provider: "xai", login: "oauth", model: "grok-4.7" },
        ]);
        await expectSettled(() => connected.textContent()).toContain(
          "Signed in with your Grok account. Model: grok-4.7",
        );
      } finally {
        await page.close();
      }

      const google = new FakeServer("none", true);
      const second = await open(
        "/onboarding?step=ai",
        google,
        engine,
        "light",
        WIDE,
      );
      try {
        await heading(second, YOUR_AI);
        const chooser = chooserOf(second);
        await chooser.getByRole("button", { name: /^Google Gemini/ }).click();
        /*
         * Gemini takes an API key only: its key, and no sign-in, though this server still names
         * Google among its sign-ins.
         */
        await chooser.getByLabel("Google Gemini API key").waitFor();
        await expectSettled(() => chooser.getByRole("tab").count()).toBe(0);
        await expectSettled(() =>
          chooser.getByRole("button", { name: /^Sign in/ }).count(),
        ).toBe(0);
        expect(google.signIns).toEqual([]);
      } finally {
        await second.close();
      }
    }, 90_000);

  /*
   * Settings → AI providers → Connect another AI, as it was reported on 1.2.0: xAI's sign-in asked for
   * a model name typed in raw, and once connected the page went on to xAI's own page. Now nothing is
   * typed, and the list comes back with xAI checked, as onboarding's Connect your AI does. As
   * reported on 1.2.1, a sign-in that looked finished saved nothing until Connect was pressed: it
   * now connects as soon as it succeeds.
   */
  for (const engine of engines)
    for (const theme of THEMES)
      for (const window of [WIDE, PHONE])
        test(`Settings' Connect another AI signs in to xAI with nothing to type, and goes back to its list with xAI checked, in ${engine}, ${theme}, ${window.width}`, async () => {
          // Their organization has an AI, so the app doesn't hold them at Connect your AI.
          const server = new FakeServer("organization", true);
          server.list = [connectedEntry("anthropic", "api-key", null, true)];
          const page = await open(
            "/settings/providers/new?owner=personal",
            server,
            engine,
            theme,
            window,
          );
          try {
            await heading(page, "Connect another AI");
            const chooser = chooserOf(page);
            await chooser.getByRole("button", { name: /^Grok/ }).click();
            await chooser
              .getByRole("button", { name: "Sign in with Grok", exact: true })
              .click();
            // While it waits: nothing to type, no model name, no field at all.
            await chooser.getByText("MQ7T-WD4X").waitFor();
            const fields = await chooser.getByRole("textbox").count();
            await shoot(page, "settings-xai-waiting", engine, theme, window);

            // Approved: connected at once, with nothing else pressed.
            const xai = chooser.getByRole("button", { name: /^Grok/ });
            const checked = xai.getByRole("img", { name: "Connected" });
            // Wherever it leads, it is seen first, then held to where it should lead.
            await checked
              .or(page.getByText(/Pick one of its models in a conversation/))
              .waitFor();
            await shoot(page, "settings-xai-connected", engine, theme, window);
            expect(fields).toBe(0);
            expect(new URL(page.url()).pathname).toBe(
              "/settings/providers/new",
            );
            await expectSettled(() => checked.count()).toBe(1);
            await expectSettled(() => xai.textContent()).toContain(
              "Signed in with your Grok account.",
            );
            // Two now: the first stays the default, and says so.
            await expectSettled(() =>
              chooser.getByRole("button", { name: /^Anthropic/ }).textContent(),
            ).toContain("Default");
            await expectSettled(() =>
              page
                .getByRole("status")
                .filter({ hasText: "Grok is connected." })
                .count(),
            ).toBe(1);
            expect(await measured(page)).toEqual(FINE);
            expect(server.connects).toEqual([
              { provider: "xai", login: "oauth", model: "grok-4.7" },
            ]);

            // Nothing to cancel: Done goes back to AI providers, xAI listed there.
            await expectSettled(() =>
              chooser.getByRole("button", { name: "Cancel" }).count(),
            ).toBe(0);
            await chooser.getByRole("button", { name: "Done" }).click();
            await page.waitForURL(
              (url) => url.pathname === "/settings/providers",
            );
            await page.getByRole("link", { name: /^Grok/ }).waitFor();
            await shoot(page, "settings-providers", engine, theme, window);
          } finally {
            await page.close();
          }
        }, 90_000);

  for (const engine of engines)
    test(`signing in again to a sign-in that names its own model keeps that model, in ${engine}`, async () => {
      const server = new FakeServer("organization", true);
      server.list = [
        connectedEntry("anthropic", "api-key", null, true),
        {
          ...connectedEntry("xai", "oauth", "grok-4.3", false),
          ready: false,
          problem: {
            code: "sign-in-ended",
            detail: "Your xAI sign-in ended. Sign in again.",
          },
        },
      ];
      const page = await open(
        "/settings/providers/xai/change?owner=personal",
        server,
        engine,
        "light",
        WIDE,
      );
      try {
        const chooser = chooserOf(page);
        await chooser
          .getByRole("button", { name: "Sign in with Grok", exact: true })
          .click();
        await chooser.getByText("MQ7T-WD4X").waitFor();
        await expectSettled(() => chooser.getByRole("textbox").count()).toBe(0);
        // Signed in, and connected at once: changing one still goes back to its own page, where
        // the person started.
        await page.waitForURL(
          (url) => url.pathname === "/settings/providers/xai",
        );
        // The model it named before, not xAI's usual one: an upgrade changes nothing it runs on.
        expect(server.connects).toEqual([
          { provider: "xai", login: "oauth", model: "grok-4.3" },
        ]);
      } finally {
        await page.close();
      }
    }, 90_000);

  for (const engine of engines)
    test(`a failed or expired sign-in says why and signs in again, and leaving the row stops reading it, in ${engine}`, async () => {
      const server = new FakeServer("none", true);
      server.outcomes = ["failed", "expired", "approved", "never"];
      const page = await open(
        "/onboarding?step=ai",
        server,
        engine,
        "light",
        WIDE,
      );
      try {
        await heading(page, YOUR_AI);
        const chooser = chooserOf(page);
        await chooser.getByRole("button", { name: /^Grok/ }).click();
        await chooser
          .getByRole("button", { name: "Sign in", exact: true })
          .click();
        const signIn = chooser.getByRole("button", {
          name: "Sign in with Grok",
          exact: true,
        });
        const alert = chooser.getByRole("alert");
        await signIn.click();
        await alert.waitFor();
        await expectSettled(() => alert.textContent()).toBe(
          "Grok didn't approve the sign-in. Sign in again.",
        );
        // Nothing to connect yet.
        await expectSettled(() =>
          chooser.getByRole("button", { name: "Connect" }).count(),
        ).toBe(0);
        await signIn.click();
        await chooser
          .getByText("The Grok sign-in expired. Sign in again.")
          .waitFor();
        await signIn.click();
        // Approved, and connected at once.
        await chooser.getByRole("status").waitFor();
        await expectSettled(() => alert.count()).toBe(0);
        expect(server.signIns).toHaveLength(3);

        // A sign-in still waiting stops being read once the person leaves the row.
        await chooser.getByRole("button", { name: "Change" }).click();
        await chooser.getByRole("button", { name: /^Grok/ }).click();
        await chooser
          .getByRole("button", { name: "Sign in", exact: true })
          .click();
        await signIn.click();
        await page.waitForFunction(
          () => document.body.textContent?.includes("MQ7T-WD4X") ?? false,
        );
        await page.waitForTimeout(1_500);
        await chooser.getByRole("button", { name: "Back" }).click();
        const reads = server.signIn?.reads ?? 0;
        expect(reads).toBeGreaterThan(0);
        await page.waitForTimeout(2_500);
        expect(server.signIn?.reads).toBe(reads);
      } finally {
        await page.close();
      }
    }, 90_000);

  for (const engine of engines)
    test(`Use an API key still connects each provider, in ${engine}`, async () => {
      const keys: [RegExp, string, Record<string, unknown>][] = [
        [
          /^OpenAI/,
          "OpenAI API key",
          { provider: "openai", login: "api-key", apiKey: "sk-typed-key" },
        ],
        [
          /^Anthropic/,
          "Anthropic API key",
          { provider: "anthropic", login: "api-key", apiKey: "sk-typed-key" },
        ],
        [
          /^Google Gemini/,
          "Google Gemini API key",
          {
            provider: "google",
            login: "endpoint",
            baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai/",
            model: "gemini-3.8-flash",
            apiKey: "sk-typed-key",
          },
        ],
        [
          /^Grok/,
          "Grok API key",
          {
            provider: "xai",
            login: "endpoint",
            baseUrl: "https://api.x.ai/v1",
            model: "grok-4.7",
            apiKey: "sk-typed-key",
          },
        ],
      ];
      for (const [row, label, body] of keys) {
        const server = new FakeServer("none", true);
        const page = await open(
          "/onboarding?step=ai",
          server,
          engine,
          "light",
          WIDE,
        );
        try {
          await heading(page, YOUR_AI);
          const chooser = chooserOf(page);
          await chooser.getByRole("button", { name: row }).click();
          // Google Gemini has one method and goes directly to its key form.
          if (body.provider !== "google")
            await chooser
              .getByRole("button", { name: "Use an API key" })
              .click();
          // A key alone: the picker offers every model the provider lists once it's connected.
          await expectSettled(() =>
            chooser.getByLabel("Model name").count(),
          ).toBe(0);
          await chooser.getByLabel(label).fill("sk-typed-key");
          await chooser.getByRole("button", { name: "Connect" }).click();
          await chooser.getByRole("status").waitFor();
          expect(server.replaces).toEqual([body]);
          expect(server.signIns).toEqual([]);
        } finally {
          await page.close();
        }
      }
    }, 120_000);

  /*
   * ATAI'S REPORT: adding Google asked for a model name above the key, which read as picking the one
   * model you get. The server lists every model at a named provider's address and the picker offers
   * them all, as it does for an OpenAI or Anthropic key, so a named provider asks for its key alone.
   * The connection still names a model, the one a run uses when nobody picked: the preset's, or,
   * where the provider's key is being replaced, the one it already named, so nothing else changes.
   * Only an address of the person's own asks for a model by name.
   */
  for (const engine of engines)
    test(`a named provider's key asks for no model name, in ${engine}`, async () => {
      // Settings' Connect another AI, whose list keeps every connection with its check. Their
      // organization has an AI, so the app doesn't hold them at Your AI.
      const server = new FakeServer("organization", true);
      server.list = [
        connectedEntry("google", "endpoint", "gemini-3.1-pro-preview", true),
      ];
      const page = await open(
        "/settings/providers/new?owner=personal",
        server,
        engine,
        "light",
        WIDE,
      );
      try {
        await heading(page, "Connect another AI");
        const chooser = chooserOf(page);
        const presets: [RegExp, string, boolean][] = [
          [/^Google Gemini/, "Google Gemini API key", false],
          [/^Grok/, "Grok API key", true],
          [/^OpenRouter/, "OpenRouter API key", false],
          [/^TrustedRouter/, "TrustedRouter API key", false],
          [/^Privatemode AI/, "Privatemode AI API key", false],
        ];
        for (const [name, label, tabs] of presets) {
          const row = chooser.getByRole("button", { name });
          // TrustedRouter and Privatemode AI are behind Show more, after the six shown first.
          const more = chooser.getByRole("button", { name: "Show more" });
          if ((await row.count()) === 0 && (await more.count()) > 0)
            await more.click();
          await row.click();
          if (tabs)
            await chooser.getByRole("tab", { name: "Use an API key" }).click();
          await chooser.getByLabel(label).waitFor();
          await expectSettled(() =>
            chooser.getByLabel("Model name").count(),
          ).toBe(0);
          await expectSettled(() => chooser.getByLabel("Address").count()).toBe(
            0,
          );
          await chooser.getByLabel(label).fill("sk-typed-key");
          await chooser.getByRole("button", { name: "Connect" }).click();
          await row.getByRole("img", { name: "Connected" }).waitFor();
        }
        expect(server.connects).toEqual([
          {
            provider: "google",
            login: "endpoint",
            baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai/",
            // Replaced: the model it already named stays its default.
            model: "gemini-3.1-pro-preview",
            apiKey: "sk-typed-key",
          },
          {
            provider: "xai",
            login: "endpoint",
            baseUrl: "https://api.x.ai/v1",
            model: "grok-4.7",
            apiKey: "sk-typed-key",
          },
          {
            provider: "openrouter",
            login: "endpoint",
            baseUrl: "https://openrouter.ai/api/v1",
            model: "anthropic/claude-sonnet-5.5",
            apiKey: "sk-typed-key",
          },
          {
            provider: "trustedrouter",
            login: "endpoint",
            baseUrl: "https://api.trustedrouter.com/v1",
            model: "anthropic/claude-sonnet-5.5",
            apiKey: "sk-typed-key",
          },
          {
            provider: "privatemode",
            login: "endpoint",
            baseUrl: "https://proxyless-api.privatemode.ai/v1",
            model: "glm-latest",
            apiKey: "sk-typed-key",
          },
        ]);

        // An address of the person's own still asks which model it serves.
        await chooser
          .getByRole("button", { name: /^Any OpenAI-compatible endpoint/ })
          .click();
        await chooser.getByLabel("Model name").waitFor();
      } finally {
        await page.close();
      }
    }, 120_000);

  // Every screen this adds, light and dark, wide and at a phone's width, beside the screen from
  // before it should match: Settings' AI connection dialog.
  test.skipIf(!shots)(
    "screenshots of the step and Settings, beside the AI connection dialog",
    async () => {
      for (const engine of engines)
        for (const theme of THEMES)
          for (const window of [WIDE, PHONE]) {
            const fresh = new FakeServer("none");
            const page = await open(
              "/onboarding?step=ai",
              fresh,
              engine,
              theme,
              window,
            );
            try {
              await heading(page, YOUR_AI);
              expect(await measured(page)).toEqual(FINE);
              await shoot(page, "step", engine, theme, window);
              const chooser = chooserOf(page);
              await chooser.getByRole("button", { name: /^Grok/ }).click();
              expect(await measured(page)).toEqual(FINE);
              await shoot(page, "step-xai", engine, theme, window);
              await chooser
                .getByRole("button", { name: "Use an API key" })
                .click();
              await chooser.getByLabel("Grok API key").fill("xai-key");
              await chooser.getByRole("button", { name: "Connect" }).click();
              await chooser.getByRole("status").waitFor();
              expect(await measured(page)).toEqual(FINE);
              await shoot(page, "step-connected", engine, theme, window);
            } finally {
              await page.close();
            }

            const own = new FakeServer("organization", true);
            own.personal = GetPersonalAiConnectionResponse.parse(
              example("PersonalAiConnectionExample"),
            ) as PersonalAiConnection;
            const settings = await open(
              "/settings/providers",
              own,
              engine,
              theme,
              window,
            );
            try {
              await settings
                .getByRole("heading", { name: "Your AI" })
                .waitFor();
              await settings
                .getByRole("heading", { name: "Organization's AI" })
                .waitFor();
              expect(await measured(settings)).toEqual(FINE);
              await shoot(settings, "settings", engine, theme, window);
              await settings
                .getByRole("button", { name: /Anthropic.*Uses your Anthropic/ })
                .click();
              await settings.getByRole("dialog").waitFor();
              await shoot(settings, "settings-dialog", engine, theme, window);
              await settings
                .getByRole("dialog")
                .getByRole("button", { name: "Change", exact: true })
                .click();
              await settings
                .getByRole("dialog")
                .getByRole("button", { name: /^Grok/ })
                .waitFor();
              await shoot(settings, "settings-chooser", engine, theme, window);
              await settings.keyboard.press("Escape");
              await settings.getByRole("dialog").waitFor({ state: "detached" });
              // The organization's AI connection dialog from before, to compare.
              await settings
                .getByRole("button", { name: /Not chosen yet|OpenAI/ })
                .first()
                .click();
              await settings.getByRole("dialog").waitFor();
              await shoot(
                settings,
                "compare-org-dialog",
                engine,
                theme,
                window,
              );
            } finally {
              await settings.close();
            }

            // The step for somebody in two organizations: the other one to work in instead.
            const two = new FakeServer("none", true);
            two.acme = personalFor("organization");
            const both = await open("/", two, engine, theme, window);
            try {
              await heading(both, YOUR_AI);
              await both
                .getByRole("heading", {
                  name: "Or work in another organization",
                })
                .first()
                .waitFor();
              expect(await measured(both)).toEqual(FINE);
              await shoot(
                both,
                "step-other-organizations",
                engine,
                theme,
                window,
              );
            } finally {
              await both.close();
            }

            // The organization's AI with none set yet: the dialog sets one up.
            const unset = new FakeServer("organization", true);
            unset.personal = GetPersonalAiConnectionResponse.parse({
              ...example("PersonalAiConnectionExample"),
              organization: { ready: false, provider: null },
            }) as PersonalAiConnection;
            const setup = await open(
              "/settings/providers",
              unset,
              engine,
              theme,
              window,
            );
            try {
              await setup
                .getByRole("button", { name: /Not chosen yet/ })
                .click();
              await setup.getByRole("dialog").waitFor();
              await shoot(setup, "org-setup-dialog", engine, theme, window);
            } finally {
              await setup.close();
            }
          }
    },
    600_000,
  );

  // Each sign-in state, on the step and in Settings, light and dark, wide and at a phone's width.
  test.skipIf(!shots)(
    "screenshots of every sign-in state, on the step and in Settings",
    async () => {
      for (const engine of engines)
        for (const theme of THEMES)
          for (const window of [WIDE, PHONE]) {
            const server = new FakeServer("none", true);
            // ChatGPT waits with its code, then gives none, then waits for its address; Claude
            // finishes by its code; xAI fails once.
            server.outcomes = ["never", "never", "approved", "failed"];
            const page = await open(
              "/onboarding?step=ai",
              server,
              engine,
              theme,
              window,
            );
            const look = async (screen: string) => {
              expect(await measured(page)).toEqual(FINE);
              await shoot(page, screen, engine, theme, window);
            };
            try {
              await heading(page, YOUR_AI);
              const chooser = chooserOf(page);
              const row = (name: RegExp) =>
                chooser.getByRole("button", { name }).click();
              const back = () =>
                chooser.getByRole("button", { name: "Back" }).click();

              await row(/^OpenAI/);
              await chooser
                .getByRole("button", { name: /^Sign in with my plan/ })
                .click();
              await look("sign-in-chatgpt");
              const chatGpt = chooser.getByRole("button", {
                name: "Sign in with ChatGPT",
                exact: true,
              });
              await chatGpt.click();
              await chooser.getByText("VU3W-87566").waitFor();
              await look("sign-in-chatgpt-code-waiting");
              await chooser
                .getByRole("button", { name: "Cancel sign-in" })
                .click();
              server.deviceOff = true;
              await chatGpt.click();
              await chooser.getByText(CHATGPT_DEVICE_OFF).waitFor();
              await look("sign-in-chatgpt-code-off");
              server.deviceOff = false;
              await chooser
                .getByRole("button", { name: "Copy an address instead" })
                .click();
              await look("sign-in-chatgpt-address-steps");
              await chatGpt.click();
              await chooser.getByLabel("Address from your browser").waitFor();
              await look("sign-in-chatgpt-paste");
              await chooser
                .getByLabel("Address from your browser")
                .fill(
                  "http://localhost:1455/auth/callback?code=ac_older&state=older",
                );
              await chooser
                .getByRole("button", { name: "Finish", exact: true })
                .click();
              await chooser.getByText(CHATGPT_OTHER_SIGN_IN).waitFor();
              await look("sign-in-chatgpt-wrong-paste");
              await back();
              await back();

              await row(/^Anthropic/);
              await chooser
                .getByRole("button", { name: /^Sign in with my plan/ })
                .click();
              await chooser
                .getByRole("button", { name: "Sign in with Anthropic" })
                .click();
              await chooser.getByLabel("Code from your browser").waitFor();
              await look("sign-in-claude-code");
              await chooser
                .getByLabel("Code from your browser")
                .fill(CLAUDE_CODE);
              await chooser
                .getByRole("button", { name: "Finish", exact: true })
                .click();
              // Signed in, and connected at once.
              await chooser.getByRole("status").waitFor();
              await look("sign-in-claude-connected");
              await chooser.getByRole("button", { name: "Change" }).click();

              // Gemini takes an API key only: its key form, with no sign-in.
              await row(/^Google Gemini/);
              await chooser.getByLabel("Google Gemini API key").waitFor();
              await look("key-google");
              await back();

              await row(/^Grok/);
              await chooser
                .getByRole("button", { name: "Sign in", exact: true })
                .click();
              await chooser
                .getByRole("button", { name: "Sign in with Grok" })
                .click();
              await chooser.getByRole("alert").waitFor();
              await look("sign-in-xai-failed");
              await chooser
                .getByRole("button", { name: "Sign in with Grok" })
                .click();
              await chooser.getByRole("status").waitFor();
              await look("sign-in-xai-connected");
            } finally {
              await page.close();
            }

            // Settings, on a Claude plan the server signed in to.
            const own = new FakeServer("organization", true);
            const mine = example("PersonalAiConnectionExample") as {
              connection: Record<string, unknown>;
            };
            own.personal = GetPersonalAiConnectionResponse.parse({
              ...mine,
              connection: {
                ...mine.connection,
                provider: "anthropic",
                login: "plan",
                model: null,
                endpointHost: null,
              },
            }) as PersonalAiConnection;
            // ChatGPT's code and its address both stay waiting, to be seen.
            own.outcomes = ["never", "never"];
            const settings = await open(
              "/settings/providers",
              own,
              engine,
              theme,
              window,
            );
            try {
              await settings
                .getByRole("button", {
                  name: /Anthropic.*Signed in with your Claude plan\./,
                })
                .waitFor();
              expect(await measured(settings)).toEqual(FINE);
              await shoot(settings, "settings-plan", engine, theme, window);
              await settings
                .getByRole("button", {
                  name: /Anthropic.*Signed in with your Claude plan\./,
                })
                .click();
              await settings.getByRole("dialog").waitFor();
              await shoot(
                settings,
                "settings-plan-dialog",
                engine,
                theme,
                window,
              );
              await settings
                .getByRole("dialog")
                .getByRole("button", { name: "Change", exact: true })
                .click();
              await settings
                .getByRole("dialog")
                .getByRole("button", { name: /^OpenAI/ })
                .click();
              await shoot(
                settings,
                "settings-chatgpt-steps",
                engine,
                theme,
                window,
              );
              const dialogSignIn = settings
                .getByRole("dialog")
                .getByRole("button", {
                  name: "Sign in with ChatGPT",
                  exact: true,
                });
              await dialogSignIn.click();
              await settings
                .getByRole("dialog")
                .getByText("VU3W-87566")
                .waitFor();
              await shoot(
                settings,
                "settings-chatgpt-code-waiting",
                engine,
                theme,
                window,
              );
              await settings
                .getByRole("dialog")
                .getByRole("button", { name: "Cancel sign-in" })
                .click();
              await settings
                .getByRole("dialog")
                .getByRole("button", { name: "Copy an address instead" })
                .click();
              await shoot(
                settings,
                "settings-chatgpt-address-steps",
                engine,
                theme,
                window,
              );
              await dialogSignIn.click();
              await settings
                .getByRole("dialog")
                .getByLabel("Address from your browser")
                .waitFor();
              await shoot(
                settings,
                "settings-chatgpt-paste",
                engine,
                theme,
                window,
              );
            } finally {
              await settings.close();
            }
          }
    },
    600_000,
  );
});
