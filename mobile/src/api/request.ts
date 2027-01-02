/**
 * How the phone reaches OpenBot's API: Orval's mutator for src/api/generated.
 *
 * Every operation the app uses calls this with the address, method, headers and serialised body the spec gives it. It
 * goes to the deployment the app was built for, in the organization the signed-in person is working in, with the
 * signed-in person's access token (../auth.ts) and never the platform's cookie jar, and a refusal is thrown as an {@link ApiError} in the server's own sentence.
 * Every request names the app and the OpenBot release it was built from (`OpenBot-Client: mobile/<release>`), and a
 * refusal of this app as too old (CLIENT_UPDATE_REQUIRED) is also told to the root layout, which shows Update OpenBot.
 */
import * as Crypto from "expo-crypto";
import * as auth from "../auth";
import { authClient, serverUrl } from "../auth";
import {
  CLIENT_UPDATE_REQUIRED,
  phoneUpdateDetail,
  reportUpdateRequired,
} from "../client-version";
import { base64 } from "../oauth";
import {
  createOrganizationChoice,
  IN_NO_ORGANIZATION,
  type ListedOrganization,
  ORGANIZATION,
  ORGANIZATION_HEADER,
  type OrganizationChoices,
} from "../organization";
import { reportOrganizationChosen } from "../organization-chosen";
import { reportOrganizationGone } from "../organization-gone";
import { clientHeaders } from "../release";
import {
  renewals,
  renewOnce,
  reportRenewalNeedsClick,
  reportRenewed,
} from "../renewal";
import { frameUri } from "../screenshot-ask";
import { reportSessionRefused } from "../session-refused";
import { isPersonControl } from "../shared-copy/person-controls";
import { openBotAnswered } from "../shared-copy/unsent-words";
import type { Deployment } from "./generated/model";
import { getDeployment } from "./generated/organization-settings/organization-settings";
import {
  getListOrganizationsUrl,
  listOrganizations,
} from "./generated/organizations/organizations";
import { createRequestHold } from "./hold";

/**
 * A refusal from the server, with its status and the API's problem code when it gave one, whether a refusal of this
 * app as too old was for a security problem, and how long the server asked to be left alone (its Retry-After, in
 * milliseconds) when it said, and the sentence the server wrote for the person (`said`) when it wrote one: undefined
 * when the message is the app's own fallback.
 */
export class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly code?: string,
    readonly security = false,
    readonly retryAfterMs?: number,
    readonly said?: string,
    /**
     * Whether OpenBot itself answered: false for a server error only something in front of it
     * answered, with a page or a bare status (shared/unsent-words.ts `openBotAnswered`).
     */
    readonly fromOpenBot = true,
  ) {
    super(message);
    this.name = "ApiError";
  }
}

/** A Retry-After header in milliseconds from now: seconds, or a date (RFC 9110). Undefined when there is none to read. */
function readRetryAfter(
  value: string | null,
  now = Date.now(),
): number | undefined {
  if (!value) return undefined;
  const trimmed = value.trim();
  if (/^\d+$/.test(trimmed)) return Number(trimmed) * 1000;
  const date = Date.parse(trimmed);
  return Number.isNaN(date) ? undefined : Math.max(0, date - now);
}

/**
 * The organization every request is in: the one the signed-in person is working in. A generated call is given this in
 * place of an id, and the request below fills in the id from the person's own organizations, read once for each sign-in
 * (../organization.ts). So no screen names an organization, and none can name the wrong one.
 */
export const ORGANIZATION_ID = "{organizationId}";

/**
 * The organization every install has. What the deployment itself offers (how people sign in) is asked of it before
 * anybody has signed in, when the organization a person works in is not known yet. Once somebody is signed in it is
 * asked of the organization they work in ({@link readDeployment}), since `default` need not be one of theirs.
 */
export const DEPLOYMENT_ORGANIZATION_ID = "default";

/** The API's code for a hosted OpenBot's sign-in needing renewal: the session is still signed in. */
const RENEWAL_REQUIRED = "HOSTED_SIGN_IN_RENEWAL_REQUIRED";

/** The header that names where sign-in renews it. */
const SIGN_IN_HEADER = "OpenBot-Sign-In";

/** Where the hosted sign-in starts: the path the server named, when it is one of its own, else the usual one. */
function signInAddress(named: string | null): string {
  return named?.startsWith("/") && !named.startsWith("//")
    ? named
    : "/api/auth/hosted/sign-in";
}

/** The API's code for an organization that isn't there for the person asking: never theirs, left, or deleted. */
const ORGANIZATION_NOT_FOUND = "ORGANIZATION_NOT_FOUND";

/** {@link ORGANIZATION_ID} as a generated call writes it into an address: each parameter is encoded as one segment. */
const WRITTEN = `/api/v2/organizations/${encodeURIComponent(ORGANIZATION_ID)}`;

/** Where the person's organizations are listed. It names no organization, and is what tells which ones there are. */
const OWN_ORGANIZATIONS = getListOrganizationsUrl();

/** Every organization the person is in, page by page. */
async function everyOrganization(): Promise<ListedOrganization[]> {
  const listed: ListedOrganization[] = [];
  const seen = new Set<string>();
  let cursor: string | undefined;
  try {
    do {
      const page = await listOrganizations({
        limit: 100,
        ...(cursor ? { cursor } : {}),
      });
      listed.push(...page.organizations);
      if (cursor) seen.add(cursor);
      cursor =
        typeof page.nextCursor === "string" ? page.nextCursor : undefined;
    } while (cursor && !seen.has(cursor));
  } catch (error) {
    // An OpenBot that keeps one organization may have no list of them.
    if (error instanceof ApiError && error.status === 404)
      return [{ id: DEPLOYMENT_ORGANIZATION_ID, active: true }];
    throw error;
  }
  return listed;
}

/** Who the sign-in client says is signed in, by their account's id: the root layout says (`setSignedInPerson`). */
let signedInPerson: string | undefined;

/**
 * Say who is signed in, as the sign-in client reports them, or that nobody is. Each person's pick of organization is
 * their own (../organization.ts), so the phone works in the one this person picked, never the last person's.
 */
export function setSignedInPerson(person: string | undefined): void {
  signedInPerson = person || undefined;
}

/** Who hears that the person now works in another organization (`onOrganizationMoved`). */
const movedListeners = new Set<(organizationId: string) => void>();

/**
 * Hear each time the signed-in person comes to work in another organization: they picked it, or the one they worked in
 * went. What the app holds from the last one is not theirs to show there. Returns how to stop hearing.
 */
export function onOrganizationMoved(
  listener: (organizationId: string) => void,
): () => void {
  movedListeners.add(listener);
  return () => {
    movedListeners.delete(listener);
  };
}

const organizations = createOrganizationChoice(
  everyOrganization,
  // Read off the module when used, so a phone with nowhere to keep it (a test that stands in for sign-in) keeps nothing.
  {
    read: async (person) =>
      (await auth.organizationStore?.read(person)) ?? null,
    write: async (person, id) => {
      await auth.organizationStore?.write(person, id);
    },
    forget: async (person) => {
      await auth.organizationStore?.forget(person);
    },
  },
  () => signedInPerson,
  (organizationId) => {
    for (const listener of [...movedListeners]) listener(organizationId);
  },
);

/** An address with its organization filled in, for whoever holds `token`. Any other address is left as it is. */
function inOrganization(url: string, token: string | null): Promise<string> {
  return organizations.address(
    url.startsWith(WRITTEN)
      ? `${ORGANIZATION}${url.slice(WRITTEN.length)}`
      : url,
    token ?? "",
  );
}

/**
 * The organization a request is for, for its OpenBot-Organization header: the one its address names, else the one the
 * person works in. Nothing before sign-in, when nobody works anywhere yet, and nothing for the list of the person's
 * organizations, which is how the one they work in is found.
 */
async function organizationFor(
  address: string,
  token: string | null,
): Promise<string | undefined> {
  if (!token || address.startsWith(OWN_ORGANIZATIONS)) return undefined;
  const named = /^\/api\/v2\/organizations\/([^/?]+)/.exec(address)?.[1];
  if (named) return decodeURIComponent(named);
  // A token that is no longer good can't read the person's organizations: the request goes without the header, and is
  // answered as whoever holds that token is.
  return organizations.current(token).catch(() => undefined);
}

/**
 * An address under the person's organization, for one that is opened and not fetched: a socket. `rest` is what follows
 * the organization, starting with a slash.
 */
export async function organizationAddress(rest: string): Promise<string> {
  return inOrganization(
    `${ORGANIZATION}${rest}`,
    await authClient.getAccessToken(),
  );
}

/**
 * A picture only the signed-in person may read (a generated `get…Url`), for an `Image`: the picture itself as a `data:`
 * address, never where it is. An `Image` given a web address keeps a copy on an Android phone's disk, whatever the
 * server says about keeping it, and it would still be there after the server deleted the picture.
 */
export const signedInPicture = (url: string): Promise<string> =>
  apiRequest<string>(url);

/**
 * What the deployment offers (how people sign in, which apps it serves), read in the organization the person works in
 * while they hold a live session (`signedIn`, the session the sign-in client reports), and in `default` otherwise.
 *
 * Whether somebody is signed in is the session's answer, never whether the phone holds a token: a token can outlive
 * its sign-in (revoked, or its owner removed), and reading the person's organizations with one of those is refused,
 * which would leave the signed-out screen with no way to sign in. A session that
 * turns out to have ended on the way (refused as signed out), or whose organization isn't found, is read in `default`
 * too.
 *
 * `default`'s is read as nobody: no token and no organization of the person's. It answers anybody, and a signed-in
 * person who isn't a member of `default` is refused there as if it didn't exist.
 */
export async function readDeployment(signedIn: boolean): Promise<Deployment> {
  const asNobody = () =>
    getDeployment(DEPLOYMENT_ORGANIZATION_ID, { anonymous: true });
  if (!signedIn) return asNobody();
  try {
    return await getDeployment(ORGANIZATION_ID);
  } catch (error) {
    if (
      error instanceof ApiError &&
      (error.status === 401 || error.status === 404)
    )
      return asNobody();
    throw error;
  }
}

/**
 * Every organization the signed-in person is in, or none: somebody removed from their last organization is in none,
 * which is an answer here and not a failure.
 */
export async function organizationsHeld(): Promise<ListedOrganization[]> {
  try {
    return (await organizationChoices()).organizations;
  } catch (error) {
    if (error instanceof Error && error.message === IN_NO_ORGANIZATION)
      return [];
    throw error;
  }
}

/** The signed-in person's organizations, and the one they work in. */
export async function organizationChoices(): Promise<OrganizationChoices> {
  return organizations.choices((await authClient.getAccessToken()) ?? "");
}

/**
 * Work in another of the person's organizations from now on: every request after this goes there, and the phone keeps
 * the pick for the next time the app opens.
 */
export async function chooseOrganization(
  id: string,
): Promise<OrganizationChoices> {
  const chosen = await organizations.choose(
    id,
    (await authClient.getAccessToken()) ?? "",
  );
  // What every screen holds is the other organization's: each reads again, now (../organization-chosen.ts).
  reportOrganizationChosen();
  return chosen;
}

/**
 * The person deleted one of their organizations from this phone, or left it: read which ones they have now. When it
 * was the one they worked in, they work in another of theirs from here on, and every screen is told, as for a pick.
 */
export async function rereadOrganizations(): Promise<OrganizationChoices> {
  const token = (await authClient.getAccessToken()) ?? "";
  const before = await organizations.current(token).catch(() => undefined);
  const now = await organizations.reread(token);
  if (now.currentId !== before) reportOrganizationChosen();
  return now;
}

/** The person asking, as the API addresses them in its `people/{personId}` operations. */
export const ME = "me";

/** Whether this request is a write to the API, which takes an Idempotency-Key. */
const apiWrite = (url: string, method: string) =>
  url.startsWith("/api/v2/") && method !== "GET";

/**
 * The phone's wait after a refusal as too many (./hold.ts): until it is over, no request is sent, and each one asked for
 * is refused here with the server's sentence and the time left.
 */
const hold = createRequestHold();

/** What a request refused here while the phone waits says, when the server's refusal said nothing. */
const TOO_MANY = "Too many requests. Try again in a minute.";

/**
 * The server's sentence for a refusal: the API's problems say it in `detail`, older routes in `error`, and a problem
 * with only a `title` (OpenBot Cloud's edge refusing the phone as too many) in that.
 */
function refusal(body: unknown): {
  said?: string;
  code?: string;
  minimumVersion?: string;
  security?: boolean;
} {
  if (!body || typeof body !== "object") return {};
  const field = (name: string) => {
    const value = (body as Record<string, unknown>)[name];
    return typeof value === "string" ? value : undefined;
  };
  return {
    said: field("detail") ?? field("error") ?? field("title"),
    code: field("code"),
    minimumVersion: field("minimumVersion"),
    security: (body as Record<string, unknown>).security === true,
  };
}

/**
 * What a generated call may add to its request. `anonymous` sends it as nobody: no session token and no organization,
 * for an address that answers anybody (`default`'s deployment) and would refuse the person's own session.
 */
export type ApiRequestInit = RequestInit & {
  anonymous?: boolean;
  /** Sent again after the hosted sign-in was renewed: refused for renewal again, it isn't renewed again. */
  renewed?: boolean;
  /** Sent again with a new access token after the last one was refused: refused again, the sign-in is over. */
  refreshed?: boolean;
};

export async function apiRequest<T>(
  url: string,
  options: ApiRequestInit = {},
): Promise<T> {
  const {
    anonymous = false,
    renewed = false,
    refreshed = false,
    ...init
  } = options;
  if (!url.startsWith("/api/")) throw new Error("Use an OpenBot API path.");
  const method = (init.method ?? "GET").toUpperCase();
  /*
   * Refused as too many a moment ago: nothing is sent until the wait is over, so a loop can't keep the phone shut out.
   * Except what the person pressed (a send, Stop, Take over, Hand back, Allow, an answer: shared/person-controls.ts):
   * one press is never a loop, and a Stop held for a minute lets the Bot go on.
   */
  const waitLeft = isPersonControl(method, url) ? 0 : hold.left();
  if (waitLeft > 0)
    throw new ApiError(
      hold.said() ?? TOO_MANY,
      429,
      undefined,
      false,
      waitLeft,
      hold.said() ?? TOO_MANY,
    );
  // The renewals finished before this is sent: one that finishes after it has already replaced the proof it carries.
  const renewalsAtSend = renewals();
  const headers: Record<string, string> = {};
  new Headers(init.headers).forEach((value, name) => {
    headers[name] = value;
  });
  // A new key for each write, unless the caller sends its own to retry with.
  if (apiWrite(url, method) && !headers["idempotency-key"])
    headers["idempotency-key"] = Crypto.randomUUID();
  Object.assign(headers, clientHeaders());
  const token = anonymous ? null : await authClient.getAccessToken();
  if (token) headers.authorization = `Bearer ${token}`;
  const address = await inOrganization(url, token);
  const organization = await organizationFor(address, token);
  if (organization) headers[ORGANIZATION_HEADER] = organization;
  const response = await fetch(`${serverUrl}${address}`, {
    ...init,
    method,
    headers,
    credentials: "omit",
  });
  if (response.status !== 429) hold.answered();
  if (response.status === 204) return undefined as T;
  const mediaType = response.headers.get("content-type") ?? "";
  if (response.ok && mediaType.startsWith("image/"))
    return frameUri({
      mediaType,
      base64: base64(new Uint8Array(await response.arrayBuffer())),
    }) as T;
  const body: unknown = await response.json().catch(() => null);
  if (!response.ok) {
    const { said, code, minimumVersion, security } = refusal(body);
    const retryAfterMs = readRetryAfter(response.headers.get("retry-after"));
    if (response.status === 429) hold.refused(retryAfterMs, said);
    /*
     * Sent as somebody signed in and refused as nobody. The access token may have ended early: replaced once, the
     * request is sent again exactly as it was, its Idempotency-Key and all. Refused again, or with no new token to be
     * had, the sign-in is over, and the app reads it again. Except a hosted OpenBot's sign-in needing renewal, which is
     * never being signed out: the sign-in still works.
     */
    if (response.status === 401 && token && code !== RENEWAL_REQUIRED) {
      if (!refreshed && (await authClient.refreshAfterRefusal(token))) {
        const { authorization: _refused, ...again } = headers;
        return apiRequest<T>(url, {
          ...init,
          headers: again,
          renewed,
          refreshed: true,
        });
      }
      reportSessionRefused();
    }
    /*
     * A hosted OpenBot's proof ran out. Under something the person did (a write), it is renewed through the hosted
     * sign-in in the in-app browser, one renewal for every request refused together, then the request is sent again,
     * once, exactly as it was, its Idempotency-Key and all, so a write that did land is answered as a repeat and never
     * done twice. A read never opens the browser by itself, and neither does a write refused again: the person is
     * offered "Sign in again".
     */
    if (code === RENEWAL_REQUIRED && token) {
      const signIn = signInAddress(response.headers.get(SIGN_IN_HEADER));
      const renewHostedSignIn = auth.renewHostedSignIn;
      if (!renewed && apiWrite(url, method) && renewHostedSignIn) {
        const { authorization: _sent, ...again } = headers;
        await renewOnce(() => renewHostedSignIn(signIn), renewalsAtSend);
        const answer = await apiRequest<T>(url, {
          ...init,
          headers: again,
          renewed: true,
          refreshed,
        });
        reportRenewed();
        return answer;
      }
      reportRenewalNeedsClick(signIn);
    }
    // The organization the person works in isn't there for them any more: forgotten, so the next request reads their
    // organizations again and works in another of theirs, and Home is told.
    if (
      code === ORGANIZATION_NOT_FOUND &&
      token &&
      organization &&
      (await organizations.gone(organization, token))
    )
      reportOrganizationGone();
    if (code === CLIENT_UPDATE_REQUIRED) {
      // A minimum raised for a security problem is always said in the app's own words for it.
      const detail = security
        ? phoneUpdateDetail(minimumVersion, true)
        : (said ?? phoneUpdateDetail(minimumVersion));
      reportUpdateRequired(detail, security);
      throw new ApiError(
        detail,
        response.status,
        code,
        security,
        undefined,
        detail,
      );
    }
    throw new ApiError(
      said ?? `Request failed (${response.status}).`,
      response.status,
      code,
      false,
      retryAfterMs,
      said,
      openBotAnswered(response.status, body),
    );
  }
  return body as T;
}
