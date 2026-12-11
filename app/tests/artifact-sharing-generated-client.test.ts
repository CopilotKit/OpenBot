import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import {
  MutationObserver,
  QueryClient,
  QueryObserver,
} from "@tanstack/react-query";
import { HttpResponse, http } from "msw";
import { setupServer } from "msw/node";
import {
  getArtifactSharingMock,
  getGetArtifactSharingResponseMock,
} from "@/lib/api/generated/artifact-sharing/artifact-sharing.msw";
import {
  knownInviteStatus,
  knownPolicy,
  knownRole,
  knownVisibility,
} from "@/lib/artifacts/sharing/known";
import {
  createArtifactInviteMutationOptions,
  dismissArtifactAccessRequestMutationOptions,
  redeemArtifactInviteMutationOptions,
  requestArtifactAccessMutationOptions,
  revokeArtifactInviteMutationOptions,
  setArtifactVisibilityMutationOptions,
  shareArtifactWithPersonMutationOptions,
  shareArtifactWithTeamMutationOptions,
  unshareArtifactWithPersonMutationOptions,
  unshareArtifactWithTeamMutationOptions,
  updateArtifactPolicyMutationOptions,
} from "@/lib/artifacts/sharing/mutations";
import {
  artifactPolicyQueryOptions,
  artifactSharingQueryOptions,
} from "@/lib/artifacts/sharing/queries";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";
import { settleReactWork } from "./settle-react-work";

/**
 * An artifact's sharing is read and written through the client generated from api/openapi.yaml, and
 * only through it: the server here is the spec's own MSW handlers, at the API's addresses, and any
 * other address is refused. Every write carries its own Idempotency-Key, and every write reads the
 * artifact's sharing again, so the Share dialog shows what the server decided.
 */

const ARTIFACT = "6Qm2vX9kLp4Rt8Wz1Nc7Hb";
/** An artifact of another organization than the one the person works in: its own is in the address. */
const ORG = "org_8sQ2";
const BASE = `/api/v2/organizations/${ORG}/artifacts/${ARTIFACT}`;

type Seen = { line: string; key: string | null; body: unknown };
const seen: Seen[] = [];

const server = setupServer(
  ...getArtifactSharingMock(),
  http.all("*", () => new HttpResponse(null, { status: 404 })),
);
server.events.on("request:start", async ({ request }) => {
  const url = new URL(request.url);
  const text = await request.clone().text();
  seen.push({
    line: `${request.method} ${url.pathname}`,
    key: request.headers.get("idempotency-key"),
    body: text ? JSON.parse(text) : undefined,
  });
});

beforeAll(() => {
  GlobalRegistrator.register({ url: "http://openbot.invalid/" });
  server.listen({ onUnhandledRequest: "error" });
});
afterEach(() => {
  server.resetHandlers();
  seen.length = 0;
});
afterAll(async () => {
  server.close();
  await settleReactWork();
  GlobalRegistrator.unregister();
}, BROWSER_TEARDOWN_MS);

const freshClient = () =>
  new QueryClient({ defaultOptions: { queries: { retry: false } } });

function mutate<Variables>(
  queryClient: QueryClient,
  options: object,
  variables: Variables,
) {
  return new MutationObserver(queryClient, options as never).mutate(
    variables as never,
  );
}

const ref = { organizationId: ORG, artifactId: ARTIFACT };

test("the sharing is read at the artifact's own organization's address, with the spec's answer", async () => {
  const queryClient = freshClient();
  const sharing = await queryClient.fetchQuery(
    artifactSharingQueryOptions(ORG, ARTIFACT),
  );
  expect(sharing).toEqual(getGetArtifactSharingResponseMock());
  expect(seen.map((one) => one.line)).toEqual([`GET ${BASE}/sharing`]);
});

test("every sharing write goes to the API's address with its own Idempotency-Key", async () => {
  const queryClient = freshClient();
  await mutate(queryClient, setArtifactVisibilityMutationOptions(queryClient), {
    ...ref,
    visibility: "organization",
  });
  await mutate(
    queryClient,
    shareArtifactWithPersonMutationOptions(queryClient),
    { ...ref, personId: "alex", role: "editor" },
  );
  await mutate(
    queryClient,
    unshareArtifactWithPersonMutationOptions(queryClient),
    { ...ref, personId: "alex" },
  );
  await mutate(queryClient, shareArtifactWithTeamMutationOptions(queryClient), {
    ...ref,
    teamId: "sales",
    role: "viewer",
  });
  await mutate(
    queryClient,
    unshareArtifactWithTeamMutationOptions(queryClient),
    { ...ref, teamId: "sales" },
  );
  const created = await mutate(
    queryClient,
    createArtifactInviteMutationOptions(queryClient),
    { ...ref, invite: { email: "dana@example.com" } },
  );
  expect((created as { code: string }).code).toBe("K7QXM-2RTPB-9WNCD-4HJLF");
  await mutate(queryClient, revokeArtifactInviteMutationOptions(queryClient), {
    ...ref,
    inviteId: "inv_3hT9qW2mZ",
  });
  await mutate(
    queryClient,
    dismissArtifactAccessRequestMutationOptions(queryClient),
    { ...ref, requestId: "req_1" },
  );
  await mutate(queryClient, requestArtifactAccessMutationOptions(), {
    ...ref,
    request: { role: "viewer" },
  });
  await mutate(queryClient, updateArtifactPolicyMutationOptions(queryClient), {
    publicLinks: false,
  });
  await mutate(queryClient, redeemArtifactInviteMutationOptions(queryClient), {
    artifactId: ARTIFACT,
    code: "K7QXM-2RTPB-9WNCD-4HJLF",
  });

  const writes = seen.filter((one) => !one.line.startsWith("GET "));
  expect(writes.map(({ line, body }) => ({ line, body }))).toEqual([
    {
      line: `PUT ${BASE}/sharing/visibility`,
      body: { visibility: "organization" },
    },
    { line: `PUT ${BASE}/sharing/people/alex`, body: { role: "editor" } },
    { line: `DELETE ${BASE}/sharing/people/alex`, body: undefined },
    { line: `PUT ${BASE}/sharing/teams/sales`, body: { role: "viewer" } },
    { line: `DELETE ${BASE}/sharing/teams/sales`, body: undefined },
    {
      line: `POST ${BASE}/sharing/invites`,
      body: { email: "dana@example.com" },
    },
    { line: `DELETE ${BASE}/sharing/invites/inv_3hT9qW2mZ`, body: undefined },
    {
      line: `DELETE ${BASE}/sharing/access-requests/req_1`,
      body: undefined,
    },
    { line: `POST ${BASE}/access-requests`, body: { role: "viewer" } },
    {
      // The policy is the organization the person works in.
      line: "PATCH /api/v2/organizations/default/settings/artifacts",
      body: { publicLinks: false },
    },
    {
      line: "POST /api/v2/artifact-invites/redeem",
      body: { artifactId: ARTIFACT, code: "K7QXM-2RTPB-9WNCD-4HJLF" },
    },
  ]);
  for (const write of writes) expect(write.key).toMatch(/^[0-9a-f]{32}$/);
  expect(new Set(writes.map((write) => write.key)).size).toBe(writes.length);
});

test("a sharing write reads the artifact's sharing again, and the policy with it", async () => {
  const queryClient = freshClient();
  // Shown on screen: a query somebody is watching is read again when it is invalidated.
  const sharing = new QueryObserver(
    queryClient,
    artifactSharingQueryOptions(ORG, ARTIFACT),
  );
  const policy = new QueryObserver(queryClient, artifactPolicyQueryOptions());
  const stop = [sharing.subscribe(() => {}), policy.subscribe(() => {})];
  try {
    await sharing.refetch();
    await policy.refetch();
    const reads = () =>
      seen.filter((one) => one.line.startsWith("GET ")).length;
    const before = reads();
    await mutate(
      queryClient,
      shareArtifactWithPersonMutationOptions(queryClient),
      { ...ref, personId: "alex", role: "viewer" },
    );
    // Both are read again: who it is shared with, and what the policy offers.
    expect(reads() - before).toBeGreaterThanOrEqual(2);
    expect(
      seen
        .map((one) => one.line)
        .slice(-2)
        .sort(),
    ).toEqual(
      [
        `GET ${BASE}/sharing`,
        "GET /api/v2/organizations/default/settings/artifacts",
      ].sort(),
    );
  } finally {
    for (const unsubscribe of stop) unsubscribe();
  }
});

test("a value a newer server adds is read the safe way, never shown raw", () => {
  expect(knownVisibility("unlisted")).toBe("private");
  expect(knownVisibility("public")).toBe("public");
  expect(knownRole("commenter")).toBe("viewer");
  expect(knownRole("editor")).toBe("editor");
  expect(knownPolicy("review")).toBe("off");
  expect(knownPolicy("allowed")).toBe("allowed");
  expect(knownInviteStatus("bounced")).toBe("pending");
});
