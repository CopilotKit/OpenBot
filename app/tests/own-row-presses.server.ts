import { ListArtifactCommentThreadsResponse } from "@/lib/api/generated/artifact-comments/artifact-comments.zod";
import {
  GrantComponentFunctionResponse,
  ListComponentFunctionsResponse,
  PublishComponentResponse,
  ReplaceComponentDraftResponse,
  UnpublishComponentResponse,
} from "@/lib/api/generated/components/components.zod";
import type { BotLifecycle } from "@/lib/api/generated/model";
import { UpdateBotNotificationSettingsResponse } from "@/lib/api/generated/notification-settings/notification-settings.zod";
import {
  ListOrganizationMembersResponse,
  UpdateOrganizationMemberResponse,
} from "@/lib/api/generated/organizations/organizations.zod";
import {
  ListPeopleResponse,
  RevokePersonAccessResponse,
  UpdatePersonResponse,
} from "@/lib/api/generated/people/people.zod";
import {
  ApproveSharedUseRequestResponse,
  ListSharedUseRequestsResponse,
} from "@/lib/api/generated/shared-use/shared-use.zod";
import { ME_PATH, meResponse, PEOPLE_PATH, personBody } from "./accounts-api";
import {
  APPS_SETTING_PATH,
  appsSettingResponse,
  DEPLOYMENT_PATH,
  deploymentResponse,
  SETUP_CHECKLIST_PATH,
  SHARED_CONVERSATIONS_SETTING_PATH,
  setupChecklistResponse,
  sharedConversationsSettingBody,
} from "./admin-settings-api";
import { approvalInboxResponse } from "./approvals-api";
import {
  APPS_PATH,
  answerAppsApi,
  appBody,
  type TodayDirectoryApp,
  type TodayServer,
} from "./apps-api";
import {
  DANA as ARTIFACT_OWNER,
  createArtifactsServer,
  seedArtifacts,
} from "./artifacts-api";
import {
  APP_ACCESS_REQUESTS_PATH,
  appAccessRequestsResponse,
} from "./bot-grants-api";
import {
  activityResponse,
  answerBotsList,
  BOT_ATTENTION_PATH,
  botOperationPath,
  lifecycleOf,
  lifecycleResponse,
  pauseResponse,
} from "./bots-api";
import { COMPONENTS_PATH, componentBody } from "./components-api";
import { connectionPage, MY_CONNECTIONS_PATH } from "./connections-api";
import { botNotificationSettingsPath } from "./notifications-api";
import { OrganizationsServed } from "./organizations-served";
import { EXPENSES } from "./own-row-presses.bot";
import { HeldServer, ORGANIZATION } from "./press-at-once.harness";

/** Dana's one organization, as the server lists it (organizations-served.ts). */
const ACME = new OrganizationsServed(
  [{ id: "default", slug: "acme", name: "Acme Freight", role: "admin" }],
  { canCreate: true },
);

/**
 * The server the screens of own-row-presses.fixture.tsx reach, for own-row-presses-browser.test.tsx
 * and refusals-said-browser.test.tsx: Acme Freight's people and members, two requests to use a shared
 * account, a small app directory, one Bot and its own state, a UI component with two data functions,
 * and the artifacts of artifacts-api.ts. Each write changes what later reads say, as the server's
 * does, and answers in the API's shapes (the generated contract parses each one).
 */

export const MEMBERS_PATH = `${ORGANIZATION}/members`;
export const SHARED_USE_PATH = `${ORGANIZATION}/shared-use-requests`;
export const BOT_ID = EXPENSES.id;
export const COMPONENT = "refund_card";

type Role = "owner" | "admin" | "member";
type Someone = {
  id: string;
  email: string;
  name: string;
  role: Role;
  revoked: boolean;
};

const shareRequest = (
  id: string,
  botName: string,
  title: string,
  reason: string,
) => ({
  id,
  botId: `bot-${id}`,
  botName,
  ownerUserId: "sam",
  serverId: `app-${id}`,
  title,
  proposed: { audience: "team", outsideInput: false, members: [] },
  current: { audience: "owner", outsideInput: false, members: [] },
  reason,
  requestedBy: "sam",
  status: "pending",
  createdAt: "2026-12-05T09:00:00.000Z",
});

/** The directory Browse apps lists: two apps that need no account, and one that takes a key. */
export const DIRECTORY: TodayDirectoryApp[] = [
  {
    slug: "weatherdesk",
    name: "Weather Desk",
    description: "Forecasts for any city, hour by hour.",
    actionCount: 6,
    connection: { kind: "no-auth" },
  },
  {
    slug: "tidetables",
    name: "Tide Tables",
    description: "High and low tides for every harbour.",
    actionCount: 4,
    connection: { kind: "no-auth" },
  },
  {
    slug: "ledgerly",
    name: "Ledgerly",
    description: "Invoices, bills and the books they go in.",
    actionCount: 31,
    connection: { kind: "fields" },
  },
];

/** The data functions this OpenBot offers components. */
export const FUNCTIONS = [
  {
    name: "refunds.lookup",
    description: "A refund by its number: amount, reason and status.",
    reads: "Refunds",
  },
  {
    name: "orders.lookup",
    description: "The order a refund is for, with its lines.",
    reads: "Orders",
  },
];

export class OwnRowServer extends HeldServer {
  protected override organizations = ACME;
  people: Someone[] = [
    {
      id: "dana",
      email: "dana@acme.test",
      name: "Dana Whitfield",
      role: "admin",
      revoked: false,
    },
    {
      id: "sam",
      email: "sam@acme.test",
      name: "Sam Ortiz",
      role: "member",
      revoked: false,
    },
    {
      id: "lee",
      email: "lee@acme.test",
      name: "Lee Park",
      role: "member",
      revoked: false,
    },
  ];
  requests = [
    shareRequest("r1", "Helpdesk", "Team GitHub", "refused_call" as const),
    shareRequest("r2", "Invoices", "Team Stripe", "publish" as const),
  ];
  servers: TodayServer[] = [];
  lifecycle: BotLifecycle = lifecycleOf(BOT_ID, { paused: false });
  component = {
    name: COMPONENT,
    title: "Refund card",
    kind: "card",
    published: true,
    publishedDescription: "Show a refund with its amount, reason and status.",
    draftDescription: "Show a refund with its amount, reason and status.",
    functions: [] as string[],
  };
  artifacts = createArtifactsServer({
    me: ARTIFACT_OWNER,
    artifacts: seedArtifacts(),
  });
  /** Reads nobody answered here, as `METHOD path`, for a test to show none were missed. */
  unanswered: string[] = [];

  private find(id: string) {
    const one = this.people.find((each) => each.id === id);
    if (!one) throw new Error(`nobody called ${id}`);
    return one;
  }

  private person(one: Someone) {
    return { ...personBody(one), revoked: one.revoked };
  }

  private member(one: Someone) {
    return {
      id: one.id,
      email: one.email,
      name: one.name,
      image: null,
      role: one.role,
      joinedAt: "2026-11-02T09:00:00.000Z",
      removable: one.id !== "dana",
      // Dana is an admin: she moves people between admin and member, and makes nobody an owner.
      assignableRoles:
        one.id === "dana"
          ? []
          : (["admin", "member"] as Role[]).filter((role) => role !== one.role),
    };
  }

  private artifact(
    method: string,
    url: URL,
    body: unknown,
  ): Response | undefined {
    const said = this.artifacts.answer(
      method,
      url,
      { "idempotency-key": "test-key" },
      body,
    );
    if (!said) return undefined;
    if (said.status === 204) return new Response(null, { status: 204 });
    return said.text !== undefined
      ? new Response(said.text, { status: said.status, headers: said.headers })
      : Response.json(said.json, {
          status: said.status,
          headers: said.headers,
        });
  }

  write(method: string, url: URL, body: unknown): Response | undefined {
    const path = url.pathname;
    const person = /^\/api\/v2\/organizations\/default\/people\/([^/]+)$/.exec(
      path,
    );
    if (method === "PATCH" && person?.[1]) {
      const one = this.find(person[1]);
      one.role = (body as { role: Role }).role;
      return Response.json(
        UpdatePersonResponse.parse({ person: this.person(one) }),
      );
    }
    const revoke =
      /^\/api\/v2\/organizations\/default\/people\/([^/]+)\/revoke-access$/.exec(
        path,
      );
    if (method === "POST" && revoke?.[1]) {
      const one = this.find(revoke[1]);
      one.revoked = true;
      return Response.json(
        RevokePersonAccessResponse.parse({ person: this.person(one) }),
      );
    }
    const member = /^\/api\/v2\/organizations\/default\/members\/([^/]+)$/.exec(
      path,
    );
    if (method === "PATCH" && member?.[1]) {
      const one = this.find(member[1]);
      one.role = (body as { role: Role }).role;
      return Response.json(
        UpdateOrganizationMemberResponse.parse({ member: this.member(one) }),
      );
    }
    if (method === "DELETE" && member?.[1]) {
      this.find(member[1]).revoked = true;
      return new Response(null, { status: 204 });
    }
    const decided =
      /^\/api\/v2\/organizations\/default\/shared-use-requests\/([^/]+)\/(approve|decline)$/.exec(
        path,
      );
    if (method === "POST" && decided?.[1]) {
      const request = this.requests.find((one) => one.id === decided[1]);
      if (!request) return undefined;
      this.requests = this.requests.filter((one) => one !== request);
      return Response.json(
        ApproveSharedUseRequestResponse.parse({
          ...request,
          status: decided[2] === "approve" ? "approved" : "declined",
        }),
      );
    }
    if (method === "POST" && path === APPS_PATH) {
      const { directoryEntryId } = body as { directoryEntryId: string };
      const slug = directoryEntryId.replace(/^directory:/, "");
      const app = DIRECTORY.find((one) => one.slug === slug);
      if (!app) return undefined;
      const server: TodayServer = {
        id: `composio-${slug}`,
        title: app.name,
        url: `composio://${slug}`,
        provenance: "composio",
        authScheme: app.connection.kind === "fields" ? "API_KEY" : "NO_AUTH",
      };
      this.servers = [...this.servers, server];
      return Response.json(appBody(server), { status: 201 });
    }
    if (method === "POST" && path === botOperationPath(BOT_ID, "pause")) {
      this.lifecycle = { ...this.lifecycle, paused: true };
      return pauseResponse(this.lifecycle);
    }
    if (method === "POST" && path === botOperationPath(BOT_ID, "resume")) {
      this.lifecycle = { ...this.lifecycle, paused: false };
      return lifecycleResponse(this.lifecycle);
    }
    if (method === "PATCH" && path === botNotificationSettingsPath(BOT_ID)) {
      const { notify } = body as { notify: BotLifecycle["notify"] };
      this.lifecycle = { ...this.lifecycle, notify };
      return Response.json(
        UpdateBotNotificationSettingsResponse.parse({ botId: BOT_ID, notify }),
      );
    }
    const componentAt = `${COMPONENTS_PATH}/${COMPONENT}`;
    const theComponent = () => componentBody(this.component);
    if (method === "POST" && path === `${componentAt}/publish`) {
      this.component.published = true;
      return Response.json(PublishComponentResponse.parse(theComponent()));
    }
    if (method === "POST" && path === `${componentAt}/unpublish`) {
      this.component.published = false;
      return Response.json(UnpublishComponentResponse.parse(theComponent()));
    }
    const fn = new RegExp(`^${componentAt}/functions/([^/]+)$`).exec(path);
    if (fn?.[1] && method === "PUT") {
      const name = decodeURIComponent(fn[1]);
      this.component.functions = [
        ...new Set([...this.component.functions, name]),
      ];
      const granted = FUNCTIONS.find((one) => one.name === name);
      if (!granted) return undefined;
      // The function as it now stands for the component.
      return Response.json(
        GrantComponentFunctionResponse.parse({ ...granted, granted: true }),
      );
    }
    if (fn?.[1] && method === "DELETE") {
      const name = decodeURIComponent(fn[1]);
      this.component.functions = this.component.functions.filter(
        (one) => one !== name,
      );
      return new Response(null, { status: 204 });
    }
    if (method === "PUT" && path === `${componentAt}/draft`) {
      this.component.draftDescription = (
        body as { description: string }
      ).description;
      return Response.json(ReplaceComponentDraftResponse.parse(theComponent()));
    }
    return this.artifact(method, url, body);
  }

  read(url: URL, body?: unknown): Response | undefined {
    // The pause banner looks up its Bot by id, even when the roster was never opened.
    const method = body === undefined ? "GET" : "POST";
    const answered =
      answerBotsList(
        url.href,
        { method, body: JSON.stringify(body) },
        { visible: [EXPENSES] },
      ) ?? this.answerRead(url);
    if (!answered) this.unanswered.push(`${method} ${url.pathname}`);
    return answered;
  }

  private answerRead(url: URL): Response | undefined {
    const path = url.pathname;
    if (path === DEPLOYMENT_PATH)
      return deploymentResponse({
        edition: "team",
        generativeUi: true,
        builtInBots: true,
      });
    if (path === ME_PATH)
      return meResponse({
        user: {
          id: "dana",
          name: "Dana Whitfield",
          email: "dana@acme.test",
          role: "admin",
        },
        version: "v1.2.12",
      });
    if (path === PEOPLE_PATH)
      return Response.json(
        ListPeopleResponse.parse({
          people: this.people.map((one) => this.person(one)),
          nextCursor: null,
        }),
      );
    if (path === MEMBERS_PATH)
      return Response.json(
        ListOrganizationMembersResponse.parse({
          members: this.people
            .filter((one) => !one.revoked)
            .map((one) => this.member(one)),
          nextCursor: null,
        }),
      );
    if (path === `${ORGANIZATION}/invitations`)
      return Response.json({ invitations: [], nextCursor: null });
    if (path === `${ORGANIZATION}/plan`)
      return Response.json({
        required: false,
        status: "not_required",
        trialEndsAt: null,
        renewsAt: null,
        addCardUrl: null,
      });
    if (path === SHARED_USE_PATH)
      return Response.json(
        ListSharedUseRequestsResponse.parse({
          sharedUseRequests: this.requests,
          nextCursor: null,
        }),
      );
    if (path === `${ORGANIZATION}/teams`)
      return Response.json({ teams: [], canCreate: true, nextCursor: null });
    if (path === APP_ACCESS_REQUESTS_PATH) return appAccessRequestsResponse([]);
    if (path === SETUP_CHECKLIST_PATH)
      return setupChecklistResponse({ audience: "admin", rows: [] });
    if (path === APPS_SETTING_PATH) return appsSettingResponse(false);
    if (path === SHARED_CONVERSATIONS_SETTING_PATH)
      return Response.json(sharedConversationsSettingBody());
    if (path.startsWith(MY_CONNECTIONS_PATH)) return connectionPage([]);
    const apps = answerAppsApi(url, undefined, {
      servers: this.servers,
      directory: DIRECTORY,
      composioConfigured: true,
      provider: "composio",
      botsMayCallBack: true,
    });
    if (apps) return apps;
    if (path === botOperationPath(BOT_ID, "lifecycle"))
      return lifecycleResponse(this.lifecycle);
    if (path === botOperationPath(BOT_ID, "activity"))
      return activityResponse();
    if (path === BOT_ATTENTION_PATH)
      return Response.json({
        attention: [],
        lastPingId: null,
        nextCursor: null,
      });
    // What a Bot's page lists under it: nothing waiting, nothing scheduled, nothing done.
    const inbox = approvalInboxResponse(url.href);
    if (inbox) return inbox;
    const empty: Record<string, Record<string, unknown>> = {
      [`${ORGANIZATION}/tasks`]: { tasks: [] },
      [`${ORGANIZATION}/conversations`]: { conversations: [] },
      [`${ORGANIZATION}/routines`]: { routines: [] },
      [`${ORGANIZATION}/goals`]: { goals: [] },
      [`${ORGANIZATION}/check-ins`]: { checkIns: [], allowed: true },
      [`${ORGANIZATION}/check-in-items`]: { checkInItems: [] },
    };
    const none = empty[path];
    if (none) return Response.json({ ...none, nextCursor: null });
    if (path === COMPONENTS_PATH)
      return Response.json({
        components: [componentBody(this.component)],
        nextCursor: null,
      });
    if (path === `${COMPONENTS_PATH}/${COMPONENT}/functions`)
      return Response.json(
        ListComponentFunctionsResponse.parse({
          functions: FUNCTIONS.map((one) => ({
            ...one,
            granted: this.component.functions.includes(one.name),
          })),
          nextCursor: null,
        }),
      );
    // Nobody has commented on an artifact here.
    if (
      /^\/api\/v2\/organizations\/default\/artifacts\/[^/]+\/comment-threads$/.test(
        path,
      )
    )
      return Response.json(
        ListArtifactCommentThreadsResponse.parse({
          threads: [],
          nextCursor: null,
        }),
      );
    return this.artifact("GET", url, undefined);
  }
}
