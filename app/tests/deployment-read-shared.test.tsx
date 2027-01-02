/**
 * Every answer the app takes from the server's `deployment` (the design, the capabilities, the
 * attachment limits, what the server offers the person, the sign-in options and the rest) shares one
 * read of it. While that read fails, each step of asking again is ONE request, however many screens
 * and gates are waiting on an answer.
 *
 * FOUND ON STAGING, 1 JAN 2027, with the deployment read answering 503: about 21 requests in 10
 * seconds, where the design's wait says 2 s, doubling. Each answer read the deployment itself and
 * retried on its own, so every step asked once per answer on the page.
 *
 * The app's own query client, with its real retry rule, and the app's real transport, to a real HTTP
 * server on this computer that answers the read 503 and counts each ask.
 */
import {
  afterAll,
  afterEach,
  beforeAll,
  expect,
  setDefaultTimeout,
  test,
} from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClientProvider, useQueries } from "@tanstack/react-query";
import { cleanup, render, waitFor } from "@testing-library/react";
import { authProvidersQueryOptions } from "@/lib/auth/queries";
import {
  attachmentLimitsQueryOptions,
  botAdminQueryOptions,
  deploymentCapabilitiesQueryOptions,
  deploymentCompatibilityQueryOptions,
  desktopSignInsQueryOptions,
  personalOrderQueryOptions,
  redesignQueryOptions,
  sharedConversationAttachmentsQueryOptions,
  sharedConversationsQueryOptions,
  subthreadListQueryOptions,
} from "@/lib/deployment/queries";
import { inboxOffersQueryOptions } from "@/lib/inbox/queries";
import { setCurrentOrganization } from "@/lib/organizations/current";
import { requestsServedQueryOptions } from "@/lib/requests/queries";
import { queryClient } from "@/query-client";
import { redesignToDraw } from "@/routes/_authed/_app/-redesign-old-address";
import { nativeFetch, pageFetch } from "./page-fetch";
import { settleReactWork } from "./settle-react-work";

setDefaultTimeout(15_000);

const NativeResponse = globalThis.Response;
let openbot: ReturnType<typeof Bun.serve>;
/** How many times the server was asked for the deployment, each refused 503. */
let asked = 0;

beforeAll(() => {
  openbot = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(request) {
      const path = new URL(request.url).pathname;
      if (path === "/api/v2/organizations/org_acme/deployment") {
        asked += 1;
        // As staging answered: a plain 503, no sentence and no Retry-After.
        return new NativeResponse(null, { status: 503 });
      }
      return new NativeResponse(null, { status: 404 });
    },
  });
  GlobalRegistrator.register({ url: `http://127.0.0.1:${openbot.port}/` });
  globalThis.fetch = pageFetch();
});
afterEach(async () => {
  cleanup();
  await settleReactWork();
  queryClient.clear();
});
afterAll(async () => {
  setCurrentOrganization(undefined);
  globalThis.fetch = nativeFetch;
  await settleReactWork();
  await GlobalRegistrator.unregister();
  openbot.stop(true);
});

/** Every answer taken from the deployment that a page can be waiting on at once. */
const ANSWERS = () => [
  deploymentCapabilitiesQueryOptions(),
  redesignQueryOptions(),
  attachmentLimitsQueryOptions(),
  sharedConversationsQueryOptions(),
  sharedConversationAttachmentsQueryOptions(),
  botAdminQueryOptions(),
  personalOrderQueryOptions(),
  subthreadListQueryOptions(),
  desktopSignInsQueryOptions(),
  deploymentCompatibilityQueryOptions(),
  requestsServedQueryOptions(),
  inboxOffersQueryOptions(),
  authProvidersQueryOptions(),
];

/** A screen reading every one of them, as the frame, the composer, Inbox and the gates do together. */
function EveryAnswer() {
  useQueries({ queries: ANSWERS() as never });
  return null;
}

/** Once every answer has failed and none is being asked again. */
async function allFailed() {
  await waitFor(
    () => {
      for (const options of ANSWERS()) {
        const state = queryClient.getQueryState(options.queryKey);
        expect(state?.status).toBe("error");
        expect(state?.fetchStatus).toBe("idle");
      }
    },
    { timeout: 10_000 },
  );
}

test("while the deployment can't be read, each step of asking again is one request, whatever waits on it", async () => {
  // The test preload starts every test in `default`; the person here works in Acme.
  setCurrentOrganization("org_acme");
  asked = 0;
  render(
    <QueryClientProvider client={queryClient}>
      <EveryAnswer />
    </QueryClientProvider>,
  );
  // The signed-in gate asks for the design at the same moment.
  const gate = redesignToDraw(queryClient).catch(() => undefined);
  await allFailed();
  await gate;
  // The first ask and the app's one retry: two steps, two requests.
  expect(asked).toBe(2);

  // The page that says OpenBot isn't answering asks again as Try again does
  // (components/layout/unavailable-page.tsx): every read that failed, at once.
  await queryClient.resetQueries({
    predicate: (query) => query.state.status === "error",
  });
  await allFailed();
  expect(asked).toBe(4);
});
