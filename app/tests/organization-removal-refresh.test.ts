import { afterEach, beforeEach, expect, test } from "bun:test";
import {
  currentOrganizationId,
  onOrganizationChange,
  setCurrentOrganization,
} from "@/lib/organizations/current";
import {
  dismissLeftOrganization,
  leftOrganization,
} from "@/lib/organizations/left";
import {
  ownOrganizationsQueryOptions,
  sentInvitationsQueryOptions,
} from "@/lib/organizations/queries";
import { queryClient } from "@/query-client";
import { problem } from "./conversations-api";
import { OrganizationsServed } from "./organizations-served";

// Either the account menu's refresh sees a removal first or Settings asks for invitations in the
// organization that no longer admits the person. Both take them to the same place and say why.
const team = { id: "northwind", name: "Northwind" };
const own = { id: "own", name: "Dana's organization", personal: true };
const originalFetch = globalThis.fetch;
let active = team.id;
let removed = false;
let reads = 0;
let held: (() => Promise<void>) | undefined;
const listed = new OrganizationsServed(() => (removed ? [own] : [team, own]), {
  active: () => active,
  others: [team.id],
});
let stop: () => void;
let moved: Promise<void>;

beforeEach(async () => {
  queryClient.clear();
  setCurrentOrganization(team.id);
  active = team.id;
  removed = false;
  reads = 0;
  globalThis.fetch = Object.assign(
    async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(
        typeof input === "string" || input instanceof URL ? input : input.url,
        "https://app.example.com",
      );
      const page = listed.answer(url, init);
      if (page) {
        reads++;
        if (held) await held();
        return Response.json(page);
      }
      if (url.pathname.endsWith("/invitations"))
        return problem(
          404,
          "Couldn't find that organization.",
          "ORGANIZATION_NOT_FOUND",
        );
      return Response.json({});
    },
    { preconnect: originalFetch.preconnect },
  );
  await queryClient.fetchQuery(ownOrganizationsQueryOptions());
  moved = new Promise<void>((resolve) => {
    stop = onOrganizationChange(() => resolve());
  });
  active = own.id;
});

afterEach(() => {
  held = undefined;
  stop();
  globalThis.fetch = originalFetch;
  queryClient.clear();
  dismissLeftOrganization();
  setCurrentOrganization("default");
});

test("a list read before the refusal cannot settle whether the person is still in the organization", async () => {
  active = team.id;
  const started = Promise.withResolvers<void>();
  const finish = Promise.withResolvers<void>();
  held = () => {
    held = undefined;
    started.resolve();
    return finish.promise;
  };
  const refreshing = queryClient
    .fetchQuery({ ...ownOrganizationsQueryOptions(), staleTime: 0 })
    .catch(() => null);
  await started.promise;
  active = own.id;
  removed = true;
  try {
    await expect(
      queryClient.fetchQuery({
        ...sentInvitationsQueryOptions(team.id),
        retry: false,
      }),
    ).rejects.toMatchObject({ status: 404 });
  } finally {
    finish.resolve();
    await refreshing;
  }
  await moved;
  expect(currentOrganizationId()).toBe(own.id);
  expect(leftOrganization()?.leftName).toBe(team.name);
  expect(reads).toBe(3);
});

for (const first of ["list", "refusal", "normal switch"] as const) {
  test(`membership follows the server and says when the person was removed (${first})`, async () => {
    removed = first !== "normal switch";
    if (first === "refusal") {
      await expect(
        queryClient.fetchQuery({
          ...sentInvitationsQueryOptions(team.id),
          retry: false,
        }),
      ).rejects.toMatchObject({ status: 404 });
    } else {
      await queryClient.fetchQuery({
        ...ownOrganizationsQueryOptions(),
        staleTime: 0,
      });
    }
    await moved;
    expect(currentOrganizationId()).toBe(own.id);
    expect(reads).toBe(2);
    expect(leftOrganization()).toEqual(
      removed
        ? {
            leftName: team.name,
            nowId: own.id,
            nowName: own.name,
          }
        : undefined,
    );
  });
}
