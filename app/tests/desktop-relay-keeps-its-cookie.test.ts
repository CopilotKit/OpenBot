/**
 * OPENBOT DESKTOP'S WINDOW THROUGH ITS RELAY NEVER ASKS WITHOUT ITS COOKIES.
 *
 * Connected to an OpenBot that runs somewhere else (OpenBot Cloud, for one), Desktop's window shows
 * the web app from `http://127.0.0.1:<port>`, its relay, which admits a request only by the window's
 * own cookie and signs every request of OpenBot's API in itself. The web app asked the OpenBot's
 * `deployment` "as nobody", with `credentials: "omit"`, whenever the person's organization wasn't
 * known yet (every page load) or its read was answered "not found". The relay refused it, took it for
 * the window having lost its cookie, and the desktop app loaded the window again: in the middle of a
 * Bot's task, while OpenBot Cloud was being updated, the person was dropped back on the app's home
 * (OpenBot Desktop 1.2.22, 15 December 2026).
 *
 * The relay here is the real one's rule, as `connected/relay.rs` keeps it: a request without the
 * window's cookie is refused 403 and noted, anything else is passed on to an OpenBot that answers as
 * OpenBot Cloud does (signed in, not a member of `default`: "not found"). In a browser the read as
 * nobody stays as it was, for the sign-in screen of a hosted OpenBot.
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
import { deploymentCompatibilityQueryOptions } from "@/lib/deployment/queries";
import { setCurrentOrganization } from "@/lib/organizations/current";
import { queryClient } from "@/query-client";
import {
  MY_ORGANIZATIONS_PATH,
  OrganizationsServed,
} from "./organizations-served";

const RELAY = "http://127.0.0.1:49731";
const OWN = { id: "org_ada", slug: "ada", name: "Ada's organization" };
const RECORD_PROBLEM = "plugin:openbot-desktop|record_problem";
/** Ada's one organization, as the server lists it (organizations-served.ts). */
const ORGANIZATIONS = new OrganizationsServed([{ ...OWN, role: "owner" }], {
  canCreate: true,
});

beforeAll(() => {
  GlobalRegistrator.register({
    url: `${RELAY}/channel/channel_1ed78a89?watch=browser`,
  });
});
afterAll(() => {
  GlobalRegistrator.unregister();
});

/** Every request the page made, as the relay saw it: its path, and whether it carried the cookie. */
let seen: { path: string; cookie: boolean }[] = [];
/** The requests the relay refused for coming without the window's cookie. */
let refused: string[] = [];
/** Whether OpenBot answers the person's own organization's `deployment` "not found" right now. */
let ownNotFound = false;
const originalFetch = globalThis.fetch;

function problem(status: number, code: string): Response {
  return new Response(
    JSON.stringify({ status, code, title: code, detail: "Not found." }),
    { status, headers: { "content-type": "application/problem+json" } },
  );
}

const DEPLOYMENT = {
  edition: "team",
  generativeUi: true,
  localEvaluation: false,
  selfHostBanner: false,
};

/** OpenBot Cloud, behind the relay, answering a person signed in through it. */
function openbot(path: string): Response {
  const listed = ORGANIZATIONS.answer(path);
  if (listed) return Response.json(listed);
  if (path === "/api/v2/organizations/default/deployment")
    return problem(404, "ORGANIZATION_NOT_FOUND");
  if (path === `/api/v2/organizations/${OWN.id}/deployment`)
    return ownNotFound
      ? problem(404, "ORGANIZATION_NOT_FOUND")
      : Response.json(DEPLOYMENT);
  return problem(404, "NOT_FOUND");
}

function insideDesktop() {
  (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__ = {
    transformCallback: () => 0,
    invoke: async (command: string) => {
      if (command === RECORD_PROBLEM) return null;
      // As the desktop app answers it: this window shows an OpenBot it is connected to.
      if (command === "plugin:openbot-desktop|connection")
        return { mode: "connected", address: "https://my.open.bot" };
      return null;
    },
  };
}

beforeEach(() => {
  seen = [];
  refused = [];
  ownNotFound = false;
  queryClient.clear();
  setCurrentOrganization(undefined);
  globalThis.fetch = Object.assign(
    async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = new URL(String(input), RELAY).pathname;
      // The page's cookies go unless it leaves them off; the relay's is among them.
      const cookie = init?.credentials !== "omit";
      seen.push({ path, cookie });
      if (!cookie) {
        refused.push(path);
        return new Response("This relay is for the OpenBot window.", {
          status: 403,
          headers: { "content-type": "text/plain; charset=utf-8" },
        });
      }
      return openbot(path);
    },
    { preconnect: originalFetch.preconnect },
  );
});
afterEach(() => {
  globalThis.fetch = originalFetch;
  delete (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__;
  queryClient.clear();
  setCurrentOrganization(undefined);
});

test("a page just loaded through the relay reads the deployment with its cookie, in the person's own organization", async () => {
  insideDesktop();
  const fit = await queryClient.fetchQuery(
    deploymentCompatibilityQueryOptions(),
  );
  expect(fit).toBeDefined();
  expect(refused).toEqual([]);
  expect(seen.map(({ path }) => path)).toEqual([
    "/api/v2/organizations/default/deployment",
    MY_ORGANIZATIONS_PATH,
    `/api/v2/organizations/${OWN.id}/deployment`,
  ]);
});

test("mid-task, a read of the person's organization answered not found is never asked again without the cookie", async () => {
  insideDesktop();
  setCurrentOrganization(OWN.id);
  ownNotFound = true;
  await queryClient
    .fetchQuery(deploymentCompatibilityQueryOptions())
    .catch(() => undefined);
  expect(refused).toEqual([]);
  expect(seen.every(({ cookie }) => cookie)).toBe(true);
});

test("in a browser, a hosted OpenBot's deployment is still read as nobody before the organization is known", async () => {
  await queryClient
    .fetchQuery(deploymentCompatibilityQueryOptions())
    .catch(() => undefined);
  expect(seen[0]).toEqual({
    path: "/api/v2/organizations/default/deployment",
    cookie: false,
  });
});
