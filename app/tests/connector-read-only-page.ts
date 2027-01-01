import { getResponse, HttpResponse } from "msw";
import type { Bot } from "@/lib/api/generated/model";
import { ME_PATH, meResponse } from "./accounts-api";
import {
  APPS_SETTING_PATH,
  appsSettingResponse,
  DEPLOYMENT_PATH,
  deploymentResponse,
} from "./admin-settings-api";
import { approvalInboxResponse, approvalWriteResponse } from "./approvals-api";
import { answerAppsApi } from "./apps-api";
import {
  APP_ACCESS_REQUESTS_PATH,
  appAccessRequestsResponse,
} from "./bot-grants-api";
import { answerBotsList } from "./bots-api";
import {
  confirmationResponse,
  connectionPage,
  MY_CONNECTIONS_PATH,
  myConnectionPath,
} from "./connections-api";
import { answerNoTeamGrants } from "./no-team-grants-api";
import {
  type ToolPermissionsServer,
  toolPermissionsHandlers,
} from "./tool-permissions-api";

/**
 * Everything a connector's admin page and its Read only page read, answered from one server state:
 * review and apply by the contract's handlers (tool-permissions-api.ts), and the rest by each area's
 * own helper. The levels set for everybody, read-only and the app's actions all come from `state`,
 * so a save shows on the next read. Shared by connector-read-only.test.tsx and the browser fixture.
 */
export async function connectorPageAnswer(
  state: ToolPermissionsServer,
  request: Request,
  role: "admin" | "member",
  /** The Bots a grant's count is out of. */
  bots: readonly Bot[] = [],
): Promise<Response> {
  const handled = await getResponse(toolPermissionsHandlers(state), request);
  if (handled) return handled;
  const init = {
    method: request.method,
    body:
      request.method === "GET"
        ? undefined
        : (await request.text()) || undefined,
    headers: request.headers,
  };
  const inbox = {
    preferences: { mode: null },
    toolPermissions: Object.entries(state.mine).map(([name, level]) => ({
      toolRef: `${state.app.id}/${name}`,
      level,
    })),
    teamToolPermissions: Object.entries(state.levels).map(([name, level]) => ({
      toolRef: `${state.app.id}/${name}`,
      level,
    })),
  };
  const path = new URL(request.url).pathname;
  if (path === DEPLOYMENT_PATH) return deploymentResponse({ edition: "team" });
  if (path === ME_PATH)
    return meResponse({
      user: {
        id: "user_me",
        name: "Dana Whitfield",
        email: "dana@example.com",
        role,
      },
    });
  if (path === MY_CONNECTIONS_PATH) return connectionPage([]);
  // The page asks whether a sign-in it may have come back from is done: none is.
  if (path === myConnectionPath(state.app.id, "confirm"))
    return confirmationResponse(false);
  if (path === APPS_SETTING_PATH) return appsSettingResponse(false);
  if (path === APP_ACCESS_REQUESTS_PATH) return appAccessRequestsResponse([]);
  return (
    approvalWriteResponse(request.url, init, inbox) ??
    approvalInboxResponse(request.url, inbox) ??
    answerBotsList(request.url, init, { visible: bots, hidden: [] }) ??
    // The Teams row: this organization has no teams.
    answerNoTeamGrants(request.url, init) ??
    answerAppsApi(request.url, init, {
      catalogue: [],
      servers: [state.app],
      botsMayCallBack: true,
      redirectUri: null,
      composioConfigured: true,
      provider: "composio",
      authorizesPerAction: false,
    }) ??
    HttpResponse.json({ detail: "Not here." }, { status: 404 })
  );
}
