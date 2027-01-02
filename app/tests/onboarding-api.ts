import type {
  AiConnectionEntry,
  AiConnectionPage,
} from "@/lib/api/generated/model";
import { RecordOnboardingEventBody } from "@/lib/api/generated/product-events/product-events.zod";
import {
  ME_PATH,
  meResponse,
  ONBOARDING_ADVANCE_PATH,
  ONBOARDING_COMPLETE_PATH,
  personBody,
} from "./accounts-api";
import {
  APPS_SETTING_PATH,
  CAPABILITIES_PATH,
  DEPLOYMENT_PATH,
  deploymentResponse,
  MY_CAPABILITIES_PATH,
  myCapabilitiesResponse,
} from "./admin-settings-api";
import {
  APPROVAL_PREFERENCES_PATH,
  approvalInboxResponse,
  approvalPreferencesBody,
} from "./approvals-api";
import {
  APPS_PATH,
  type AppsFixture,
  answerAppsApi,
  appBody,
  type TodayServer,
} from "./apps-api";
import { answerBotsList } from "./bots-api";
import {
  confirmationResponse,
  connectionPage,
  connectionsCall,
  MY_CONNECTIONS_PATH,
  startResponse,
} from "./connections-api";
import { OrganizationsServed } from "./organizations-served";

/**
 * The server onboarding talks to, as one of the setups a person can be in. A test picks a setup,
 * overrides what it is about, and reads back what was written: the steps saved, the completions,
 * the names, the organization renames and the Ask before changes.
 *
 * Everything the setup holds is live: a test changes `server.state` (an AI connected, an app
 * connected) and the next read answers from it.
 */

const NativeResponse = globalThis.Response;
const ORGANIZATION = "/api/v2/organizations/default";
export const TERMS_PATH = `${ORGANIZATION}/people/me/terms`;
export const TERMS_ACCEPT_PATH = `${TERMS_PATH}/accept`;
export const PERSONAL_AI_PATH = `${ORGANIZATION}/people/me/ai-connection`;
export const ORGANIZATION_AI_PATH = `${ORGANIZATION}/ai-connection`;
export const ORGANIZATION_PROFILE_PATH = `${ORGANIZATION}/profile`;
export const ONBOARDING_EVENTS_PATH = `${ORGANIZATION}/onboarding-events`;

export type OnboardingSetup =
  | "cloud-owner"
  | "cloud-member"
  | "company-admin"
  | "company-member"
  | "desktop";

export type OnboardingState = {
  user: {
    email: string;
    name: string | null;
    image?: string;
    needsName: boolean;
    role: "owner" | "admin" | "member";
    step: number;
    completedAt: string | null;
  };
  organizationName: string;
  /** Whether the organization is the person's own (`personal`), as OpenBot Cloud gives everybody. */
  organizationPersonal?: boolean;
  /** Null: this OpenBot has no terms. */
  terms: { version: string; accepted: string | null } | null;
  deployment: {
    edition: "team" | "personal";
    localEvaluation: boolean;
    botComputers: boolean;
    generativeUi: boolean;
  };
  personalAi: {
    uses: "personal" | "organization" | "none";
    required: boolean;
    available: boolean;
  } | null;
  organizationAi: {
    ready: boolean;
    editable: boolean;
    source: "stored" | "environment" | "none";
  };
  capabilities: Record<string, boolean>;
  apps: AppsFixture;
  appsLockedDown: boolean;
  /** Scoped multi-provider support. Undefined simulates an older server. */
  personalConnections?: AiConnectionEntry[];
  /** The ids of the apps this person has connected. */
  connected: string[];
  bots: unknown[];
  askFirst: boolean;
};

export type OnboardingServer = {
  state: OnboardingState;
  saves: number[];
  completions: number;
  completionReports: { attemptId: string | null; version: string | null }[];
  names: string[];
  renames: string[];
  askFirstChanges: unknown[];
  accepted: number;
  /** How many sign-outs reached the server and were answered. */
  signOuts: number;
  /** While set, the Bots list is not answered until it settles: a slow server. */
  botsHeld: Promise<void> | null;
  /** How often a connection was checked again, and whether its provider runs things by now. */
  checks: number;
  fixed: boolean;
  /** Make a read or a write fail with a 503 until set back. */
  failing: Set<
    | "deployment"
    | "complete"
    | "apps"
    | "personal-ai"
    | "personal-ai-write"
    | "sign-out"
  >;
  /** Every request, as `METHOD path`. */
  requests: string[];
  /** The app of each sign-in started, which answers `https://<app>.test/consent`. */
  connects: string[];
  /** App directory entries added through the Apps step. */
  addedApps: string[];
  /** The app of each confirm asked after a sign-in, which records it as connected. */
  confirms: string[];
  /** What each onboarding report said (recordOnboardingEvent), with its Idempotency-Key. */
  onboardingEvents: { body: Record<string, unknown>; key: string | null }[];
};

// The General Assistant OpenBot makes each member, as the server lists it to its owner.
export const GENERAL_ASSISTANT = {
  id: "general",
  name: "General Assistant",
  title: "Everyday work",
  roleDescription: "",
  avatarSeed: "general",
  visibility: "private",
  endpoint: null,
  builtIn: true,
  hasAuth: false,
  mine: true,
  systemOwned: false,
  packageBotId: "general-assistant",
};

// The personal edition's starter: nobody's by owner, and the one Bot with `instructions`.
export const PERSONAL_ASSISTANT = {
  ...GENERAL_ASSISTANT,
  id: "personal",
  name: "Personal Assistant",
  avatarSeed: "personal",
  mine: false,
  packageBotId: "personal-assistant",
  instructions: "Help with everyday life.",
};

const GMAIL: TodayServer = {
  id: "composio-gmail",
  title: "Gmail",
  provenance: "composio",
  accountMode: "personal",
};
const SLACK: TodayServer = {
  id: "composio-slack",
  title: "Slack",
  provenance: "composio",
  accountMode: "personal",
};

function base(): OnboardingState {
  return {
    user: {
      email: "maya@example.com",
      name: "Maya Lopez",
      needsName: false,
      role: "owner",
      step: 0,
      completedAt: null,
    },
    organizationName: "Acme",
    terms: { version: "2026-11-01", accepted: "2026-11-01" },
    deployment: {
      edition: "team",
      localEvaluation: false,
      botComputers: true,
      generativeUi: true,
    },
    personalAi: { uses: "none", required: true, available: true },
    organizationAi: { ready: false, editable: true, source: "none" },
    capabilities: { customRules: true, proactive: true },
    apps: { servers: [GMAIL, SLACK], catalogue: [] },
    appsLockedDown: true,
    connected: [],
    bots: [GENERAL_ASSISTANT],
    askFirst: false,
  };
}

const SETUPS: Record<OnboardingSetup, (state: OnboardingState) => void> = {
  "cloud-owner": () => undefined,
  "cloud-member": (state) => {
    state.user.role = "member";
    state.personalAi = {
      uses: "organization",
      required: true,
      available: true,
    };
    state.organizationAi = { ready: true, editable: false, source: "stored" };
  },
  "company-admin": (state) => {
    state.user.role = "admin";
    state.terms = null;
    state.personalAi = {
      uses: "organization",
      required: false,
      available: false,
    };
    state.organizationAi = {
      ready: true,
      editable: false,
      source: "environment",
    };
  },
  "company-member": (state) => {
    state.user.role = "member";
    state.terms = null;
    state.personalAi = { uses: "none", required: false, available: false };
    state.organizationAi = { ready: false, editable: false, source: "none" };
  },
  desktop: (state) => {
    state.user.role = "owner";
    state.terms = null;
    state.deployment = {
      edition: "personal",
      localEvaluation: true,
      botComputers: true,
      generativeUi: true,
    };
    state.personalAi = { uses: "none", required: false, available: false };
    state.organizationAi = { ready: false, editable: true, source: "none" };
    state.bots = [PERSONAL_ASSISTANT];
  },
};

type Overrides = Partial<Omit<OnboardingState, "user">> & {
  user?: Partial<OnboardingState["user"]>;
};

function aiConnectionBody(ai: OnboardingState["organizationAi"]) {
  return {
    provider: ai.ready ? "openai" : null,
    login: ai.ready ? "api-key" : null,
    model: null,
    endpointHost: null,
    keySet: ai.ready,
    ready: ai.ready,
    source: ai.source,
    editable: ai.editable,
    saved: [],
    changedAt: null,
  };
}

const unavailable = () =>
  NativeResponse.json({ error: "down" }, { status: 503 });

/** Installs the fake server on `globalThis.fetch`. Put the original back in `afterEach`. */
export function serveOnboarding(
  setup: OnboardingSetup,
  overrides: Overrides = {},
): OnboardingServer {
  const state = base();
  SETUPS[setup](state);
  const { user, ...rest } = overrides;
  Object.assign(state, rest);
  Object.assign(state.user, user);
  const server: OnboardingServer = {
    state,
    saves: [],
    completions: 0,
    completionReports: [],
    names: [],
    renames: [],
    askFirstChanges: [],
    connects: [],
    addedApps: [],
    confirms: [],
    onboardingEvents: [],
    accepted: 0,
    signOuts: 0,
    botsHeld: null,
    checks: 0,
    fixed: false,
    failing: new Set(),
    requests: [],
  };
  // The person's one organization, as the server lists it (organizations-served.ts).
  const organizations = new OrganizationsServed(() => [
    {
      id: "default",
      slug: "default",
      name: state.organizationName,
      role: state.user.role,
      personal: state.organizationPersonal ?? false,
    },
  ]);
  const original = globalThis.fetch;
  globalThis.fetch = Object.assign(
    async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(input), "http://openbot.invalid");
      const path = url.pathname;
      const method = (init?.method ?? "GET").toUpperCase();
      server.requests.push(`${method} ${path}`);
      const listed = organizations.answer(url, { method });
      if (listed) return NativeResponse.json(listed);
      const body = () =>
        JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
      const person = () => ({
        id: "person-1",
        email: state.user.email,
        name: state.user.name,
        image: state.user.image,
        needsName: state.user.needsName,
        role: state.user.role,
        onboarding: {
          step: state.user.step,
          completedAt: state.user.completedAt,
        },
      });
      if (path === ME_PATH && method === "GET")
        return meResponse({ user: person() });
      if (path === ME_PATH && method === "PATCH") {
        const name = String(body().name);
        server.names.push(name);
        state.user.name = name;
        state.user.needsName = false;
        return NativeResponse.json({ person: personBody(person()) });
      }
      if (path === ONBOARDING_ADVANCE_PATH && method === "POST") {
        const step = Number(body().step);
        server.saves.push(step);
        state.user.step = step;
        return NativeResponse.json({ onboarding: { step, completedAt: null } });
      }
      if (path === ONBOARDING_COMPLETE_PATH && method === "POST") {
        const headers = new Headers(init?.headers);
        server.completionReports.push({
          attemptId: headers.get("OpenBot-Onboarding-Attempt-Id"),
          version: headers.get("OpenBot-Onboarding-Version"),
        });
        if (server.failing.has("complete")) return unavailable();
        server.completions += 1;
        state.user.completedAt = "2026-12-10T00:00:00Z";
        return NativeResponse.json({
          onboarding: {
            step: state.user.step,
            completedAt: state.user.completedAt,
          },
        });
      }
      if (path === "/api/auth/sign-out" && method === "POST") {
        if (server.failing.has("sign-out")) return unavailable();
        server.signOuts += 1;
        return NativeResponse.json({ success: true });
      }
      if (path === TERMS_PATH && method === "GET") {
        const terms = state.terms;
        return NativeResponse.json(
          terms
            ? {
                current: {
                  version: terms.version,
                  termsOfServiceUrl: "https://open.bot/terms",
                  acceptableUseUrl: "https://open.bot/aup",
                },
                accepted: terms.accepted
                  ? {
                      version: terms.accepted,
                      acceptedAt: "2026-11-02T00:00:00Z",
                    }
                  : null,
                acceptanceNeeded: terms.accepted !== terms.version,
              }
            : { current: null, accepted: null, acceptanceNeeded: false },
        );
      }
      if (path === TERMS_ACCEPT_PATH && method === "POST") {
        const version = String(body().version);
        server.accepted += 1;
        if (state.terms) state.terms.accepted = version;
        return NativeResponse.json({
          version,
          acceptedAt: "2026-12-10T00:00:00Z",
        });
      }
      if (path === DEPLOYMENT_PATH) {
        if (server.failing.has("deployment")) return unavailable();
        return deploymentResponse(state.deployment);
      }
      if (path === MY_CAPABILITIES_PATH)
        return myCapabilitiesResponse({ capabilities: state.capabilities });
      if (path === CAPABILITIES_PATH)
        return NativeResponse.json({ capabilities: [] });
      const checked = path.match(
        /\/people\/me\/ai-connections\/([^/]+)\/check$/,
      );
      if (checked && method === "POST") {
        const entry = state.personalConnections?.find(
          ({ id }) => id === checked[1],
        );
        if (!entry)
          return NativeResponse.json({ code: "NOT_FOUND" }, { status: 404 });
        server.checks += 1;
        if (server.fixed) Object.assign(entry, { ready: true, problem: null });
        return NativeResponse.json(entry);
      }
      if (path === PERSONAL_AI_PATH || path === `${PERSONAL_AI_PATH}s`) {
        if (server.failing.has("personal-ai")) return unavailable();
        if (!state.personalAi)
          return NativeResponse.json({ code: "NOT_FOUND" }, { status: 404 });
        const entries = state.personalConnections;
        if (path !== PERSONAL_AI_PATH && !entries)
          return NativeResponse.json({ code: "NOT_FOUND" }, { status: 404 });
        if (entries && (method === "POST" || method === "PUT")) {
          const input = body();
          if (server.failing.has("personal-ai-write")) return unavailable();
          const provider = String(
            input.provider,
          ) as AiConnectionEntry["provider"];
          const old = entries.find((entry) => entry.provider === provider);
          const entry: AiConnectionEntry = {
            id: provider,
            provider,
            login: "api-key",
            ready: true,
            isDefault: old?.isDefault ?? entries.length === 0,
            problem: null,
            model: null,
            endpointHost: null,
            connectedAt: "2026-12-16T00:00:00Z",
          };
          if (old) entries.splice(entries.indexOf(old), 1, entry);
          else entries.push(entry);
          state.personalAi.uses = "personal";
          if (method === "POST")
            return NativeResponse.json(entry, { status: 201 });
        }
        if (path !== PERSONAL_AI_PATH)
          return NativeResponse.json({
            connections: entries,
            signIns: [],
            nextCursor: null,
          });
        const defaultEntry = entries?.find((entry) => entry.isDefault);
        const connection = aiConnectionBody({
          ready: state.personalAi.uses === "personal",
          editable: true,
          source: "stored",
        });
        return NativeResponse.json({
          connection: {
            ...connection,
            provider: defaultEntry?.provider ?? connection.provider,
          },
          organization: { ready: state.organizationAi.ready, provider: null },
          uses: state.personalAi.uses,
          required: state.personalAi.required,
          available: state.personalAi.available,
          signIns: [],
        });
      }
      if (path === ONBOARDING_EVENTS_PATH && method === "POST") {
        // As the server takes it (api/product-events.ts): the spec's body, strict, or a 400. A
        // report the server would refuse never counts here either.
        if (!RecordOnboardingEventBody.strict().safeParse(body()).success)
          return NativeResponse.json(
            { code: "INVALID_REQUEST" },
            { status: 400 },
          );
        server.onboardingEvents.push({
          body: body(),
          key: new Headers(init?.headers).get("idempotency-key"),
        });
        return new NativeResponse(null, { status: 204 });
      }
      if (path === ORGANIZATION_AI_PATH && method === "GET") {
        if (state.user.role === "member")
          return NativeResponse.json({ code: "ADMIN_ONLY" }, { status: 403 });
        return NativeResponse.json(aiConnectionBody(state.organizationAi));
      }
      /*
       * The organization's AI connections (listAiConnections), as the server lists them: only to an
       * administrator, one page, the one connection getAiConnection describes when it is set (the
       * default), none when it isn't. Left to the catch-all's `{}`, the page had no connections and
       * Your AI said it couldn't load them.
       */
      if (path === `${ORGANIZATION_AI_PATH}s` && method === "GET") {
        if (state.user.role === "member")
          return NativeResponse.json({ code: "ADMIN_ONLY" }, { status: 403 });
        const page: AiConnectionPage = {
          connections: state.organizationAi.ready
            ? [
                {
                  id: "openai",
                  provider: "openai",
                  login: "api-key",
                  ready: true,
                  isDefault: true,
                  problem: null,
                  model: null,
                  endpointHost: null,
                  connectedAt: "2026-12-16T00:00:00Z",
                },
              ]
            : [],
          signIns: [],
          nextCursor: null,
        };
        return NativeResponse.json(page);
      }
      const organization = () => ({
        personal: state.organizationPersonal ?? false,
        id: "default",
        slug: "default",
        name: state.organizationName,
        role: state.user.role,
        active: true,
      });
      // Nobody's account is being deleted: the gate reads this before anything else.
      if (path === "/api/v2/people/me/account-deletion" && method === "GET")
        return NativeResponse.json({ status: "none" });
      if (path === ORGANIZATION_PROFILE_PATH && method === "PATCH") {
        const name = String(body().name);
        server.renames.push(name);
        state.organizationName = name;
        return NativeResponse.json({ organization: organization() });
      }
      {
        const call = connectionsCall(input, init);
        if (call?.operation === "connect" && call.appId) {
          server.connects.push(call.appId);
          return startResponse({
            authorizationUrl: `https://${call.appId}.test/consent`,
          });
        }
        if (call?.operation === "confirm" && call.appId) {
          server.confirms.push(call.appId);
          if (!state.connected.includes(call.appId))
            state.connected.push(call.appId);
          return confirmationResponse(true);
        }
      }
      if (path === MY_CONNECTIONS_PATH && method === "GET") {
        return connectionPage(
          state.connected.map((serverId) => ({ serverId })),
        );
      }
      if (path === APPROVAL_PREFERENCES_PATH && method === "PATCH") {
        const change = body();
        server.askFirstChanges.push(change);
        if (typeof change.enabled === "boolean")
          state.askFirst = change.enabled;
        return NativeResponse.json(
          approvalPreferencesBody({ enabled: state.askFirst }),
        );
      }
      {
        const approvals = approvalInboxResponse(String(input), {
          enabled: state.askFirst,
        });
        if (approvals) return approvals;
      }
      if (
        path.startsWith(`${ORGANIZATION}/apps`) ||
        path.startsWith(`${ORGANIZATION}/app-`)
      ) {
        if (server.failing.has("apps")) return unavailable();
        if (path === APPS_PATH && method === "POST") {
          if (state.user.role === "member" && state.appsLockedDown)
            return NativeResponse.json(
              { detail: "Apps are locked down." },
              { status: 403 },
            );
          const entryId = body().directoryEntryId;
          const entry = state.apps.directory?.find(
            (app) => entryId === `directory:${app.slug}`,
          );
          if (!entry)
            return NativeResponse.json(
              { detail: "No such app." },
              { status: 404 },
            );
          const provider = state.apps.provider ?? "composio";
          const app: TodayServer = {
            id: `${provider}-${entry.slug}`,
            title: entry.name,
            provenance: provider,
            accountMode: "personal",
            authScheme: "OAUTH2",
          };
          server.addedApps.push(`directory:${entry.slug}`);
          state.apps.servers = [...(state.apps.servers ?? []), app];
          return NativeResponse.json(appBody(app), { status: 201 });
        }
        const apps = answerAppsApi(input, init, state.apps);
        if (apps) return apps;
      }
      if (path === APPS_SETTING_PATH && method === "GET")
        return NativeResponse.json({ lockedDown: state.appsLockedDown });
      const bots = answerBotsList(input, init, { visible: state.bots });
      if (bots) {
        if (server.botsHeld) await server.botsHeld;
        return bots;
      }
      return NativeResponse.json({});
    },
    { preconnect: original.preconnect },
  );
  return server;
}
