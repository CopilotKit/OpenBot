import { afterEach, expect, test } from "bun:test";
import type { QueryClient } from "@tanstack/react-query";
import {
  hostAccessKeys,
  hostAccessQueryOptions,
  requestHostFolderGrantMutationOptions,
  revokeHostFolderGrantMutationOptions,
  stopHostAccessMutationOptions,
} from "../src/lib/computers/host-access";

const realFetch = globalThis.fetch;

afterEach(() => {
  globalThis.fetch = realFetch;
});

type SeenRequest = { url: string; init: RequestInit | undefined };

/** A person's folder access at the API's address, which answers for the person asking as `me`. */
const HOST_ACCESS = "/api/v2/organizations/default/people/me/host-access";

function capturingFetch(body: unknown = {}) {
  const seen: SeenRequest[] = [];
  globalThis.fetch = (async (url: unknown, init?: RequestInit) => {
    seen.push({ url: String(url), init });
    // Taking a folder away and stopping answer with no body, as the API does.
    if (init?.method === "DELETE" || String(url).endsWith("/stop"))
      return new Response(null, { status: 204 });
    return new Response(JSON.stringify(body), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  }) as unknown as typeof fetch;
  return seen;
}

function invalidationRecorder() {
  const invalidated: unknown[] = [];
  const queryClient = {
    invalidateQueries: async (filter: unknown) => {
      invalidated.push(filter);
    },
    // The folder the answer names goes into the read first; nothing is read here.
    cancelQueries: async () => {},
    setQueryData: () => undefined,
  } as unknown as QueryClient;
  return { invalidated, queryClient };
}

function mutationContext(queryClient: QueryClient) {
  return { client: queryClient, meta: undefined };
}

test("host access status has its own stable query key", async () => {
  const seen = capturingFetch({ connected: false, grants: [], pending: [] });
  const options = hostAccessQueryOptions();

  expect([...options.queryKey]).toEqual(["host-access", "status"]);
  const queryFn = options.queryFn;
  if (!queryFn) throw new Error("host access query is missing its fetcher");
  await expect(queryFn({} as never)).resolves.toEqual({
    connected: false,
    grants: [],
    pending: [],
  });
  expect(seen[0]?.url).toBe(HOST_ACCESS);
});

test("requesting a host folder sends only the Bot id", async () => {
  const grant = {
    id: "grant-1",
    botId: "research",
    actorId: "dana",
    displayName: "Invoices",
    revoked: false,
  };
  const seen = capturingFetch(grant);
  const { invalidated, queryClient } = invalidationRecorder();
  const options = requestHostFolderGrantMutationOptions(queryClient);

  const answered = await options.mutationFn?.(
    { botId: "research" },
    mutationContext(queryClient),
  );
  expect(answered).toEqual(grant);
  await options.onSuccess?.(
    grant,
    { botId: "research" },
    undefined as never,
    undefined as never,
  );

  expect(seen[0]?.url).toBe(`${HOST_ACCESS}/grants`);
  // A write names itself once, so a retry of it is not a second folder chooser.
  expect(
    new Headers(seen[0]?.init?.headers).get("idempotency-key"),
  ).toBeTruthy();
  expect(seen[0]?.init?.method).toBe("POST");
  expect(JSON.parse(String(seen[0]?.init?.body))).toEqual({
    botId: "research",
  });
  expect(invalidated).toEqual([{ queryKey: hostAccessKeys.all }]);
});

test("revoking and stopping host access use their dedicated endpoints", async () => {
  const seen = capturingFetch();
  const { queryClient } = invalidationRecorder();

  const revoke = revokeHostFolderGrantMutationOptions(queryClient);
  await revoke.mutationFn?.(
    { grantId: "grant/with/slash" },
    mutationContext(queryClient),
  );

  const stop = stopHostAccessMutationOptions(queryClient);
  await stop.mutationFn?.(undefined, mutationContext(queryClient));

  expect(seen.map((request) => [request.url, request.init?.method])).toEqual([
    [`${HOST_ACCESS}/grants/grant%2Fwith%2Fslash`, "DELETE"],
    [`${HOST_ACCESS}/stop`, "POST"],
  ]);
});

// Shown on the Computer page when the server sends no words of its own. They said "host folder
// grant" and "Host folder access", which is how the server names it, not the person.
test("a failed revoke or stop says so in the person's words", async () => {
  globalThis.fetch = (async () =>
    new Response("", { status: 502 })) as unknown as typeof fetch;
  const { queryClient } = invalidationRecorder();

  const revoke = revokeHostFolderGrantMutationOptions(queryClient);
  const stop = stopHostAccessMutationOptions(queryClient);
  const messages = [
    await revoke
      .mutationFn?.({ grantId: "host-grant-1" }, mutationContext(queryClient))
      .catch((error: Error) => error.message),
    await stop
      .mutationFn?.(undefined, mutationContext(queryClient))
      .catch((error: Error) => error.message),
  ];

  expect(messages).toEqual([
    "Access to that folder could not be revoked.",
    "Folder access could not be stopped.",
  ]);
});
