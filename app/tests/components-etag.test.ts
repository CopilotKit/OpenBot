import { afterAll, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClient } from "@tanstack/react-query";
import {
  agentComponentsQueryOptions,
  publishedPlaygroundQueryOptions,
} from "@/lib/components/queries";
import {
  currentOrganizationId,
  setCurrentOrganization,
} from "@/lib/organizations/current";

/**
 * A COMPONENTS LIST READ AGAIN UNCHANGED COSTS A 304. A conversation reads a Bot's components and
 * every published Playground component's source; both were read whole every few seconds. Now each
 * page comes with an ETag, the app asks with it (If-None-Match), and an unchanged page is answered
 * 304 with no body while the page it holds stands. Sixty published components with large sources.
 */

const ORG = "default";
const BASE = `/api/v2/organizations/${ORG}`;
const SOURCE = "x".repeat(20_000);

const published = Array.from({ length: 60 }, (_, at) => ({
  name: `custom_card_${at}`,
  title: `Card ${at}`,
  kind: "playground",
  published: true,
  publishedAt: "2026-11-01T00:00:00.000Z",
  description: "A card.",
  source: {
    html: `<div>${SOURCE}</div>`,
    css: "",
    jsFunctions: "",
    argumentSchema: {},
    revision: 1,
  },
  draft: null,
  hasUnpublishedChanges: null,
  withheldFrom: null,
  functions: null,
  updatedBy: null,
  updatedAt: "2026-11-01T00:00:00.000Z",
}));

/** What each request asked with, and how it was answered. */
const seen: { path: string; ifNoneMatch: string | null; status: number }[] = [];
let version = 1;
const NativeResponse = globalThis.Response;
const originalFetch = globalThis.fetch;
let originalOrganization: string | undefined;

beforeAll(() => {
  GlobalRegistrator.register({ url: "http://127.0.0.1:3010" });
  originalOrganization = currentOrganizationId();
  setCurrentOrganization(ORG);
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input), "http://127.0.0.1:3010");
    const ifNoneMatch = new Headers(init?.headers).get("If-None-Match");
    const etag = `"v${version}-${url.search}"`;
    const answer = (status: number, body?: unknown) => {
      seen.push({ path: `${url.pathname}${url.search}`, ifNoneMatch, status });
      return status === 304
        ? new NativeResponse(null, { status, headers: { ETag: etag } })
        : NativeResponse.json(body, { headers: { ETag: etag } });
    };
    if (ifNoneMatch === etag) return answer(304);
    if (url.pathname === `${BASE}/components`)
      return answer(200, { components: published, nextCursor: null });
    if (url.pathname === `${BASE}/bots/b1/components`)
      return answer(200, {
        components: [{ name: "showBarChart", description: "A chart." }],
        nextCursor: null,
      });
    return NativeResponse.json({ error: "not served" }, { status: 404 });
  }) as unknown as typeof fetch;
});

afterAll(() => {
  globalThis.fetch = originalFetch;
  setCurrentOrganization(originalOrganization);
  GlobalRegistrator.unregister();
});

test("an unchanged page is asked for with its ETag and answered 304, and a changed one is read whole", async () => {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const first = await client.fetchQuery(publishedPlaygroundQueryOptions());
  expect(first).toHaveLength(60);
  await client.fetchQuery(agentComponentsQueryOptions("b1"));
  expect(seen.map(({ ifNoneMatch, status }) => [ifNoneMatch, status])).toEqual([
    [null, 200],
    [null, 200],
  ]);
  // A conversation draws only the published source, never the drafts.
  expect(seen[0]?.path).toBe(
    `${BASE}/components?limit=100&kind=playground&view=published`,
  );

  // Read again (a hint, a window looked at again): unchanged, a 304 each, and the same answer.
  await client.invalidateQueries();
  const again = await client.fetchQuery(publishedPlaygroundQueryOptions());
  const bot = await client.fetchQuery(agentComponentsQueryOptions("b1"));
  expect(again).toEqual(first);
  expect(bot).toEqual([{ name: "showBarChart", description: "A chart." }]);
  expect(seen.slice(2).map(({ status }) => status)).toEqual([304, 304]);
  expect(seen[2]?.ifNoneMatch).toBe(
    '"v1-?limit=100&kind=playground&view=published"',
  );

  // A component published again: the page has a new ETag, and is read whole.
  version = 2;
  await client.invalidateQueries();
  await client.fetchQuery(publishedPlaygroundQueryOptions());
  expect(seen.at(-1)?.status).toBe(200);
});
