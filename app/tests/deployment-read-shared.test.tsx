/**
 * Every answer the app takes from the server's `deployment` (the capabilities, the attachment
 * limits, what the server offers the person, the sign-in options and the rest) shares one read of
 * it. While that read fails, each step of asking again is ONE request, however many screens are
 * waiting on an answer.
 *
 * SEEN IN REAL USE: the server refused this read as too many requests. Each answer read the
 * deployment itself and retried on its own, so every step asked once per answer on the page.
 *
 * And refused as too many requests (429): only the shared read asks again, on one schedule, and an
 * answer with nothing to show says OpenBot is busy after the same 30 seconds a read of its own would.
 * FOUND IN REVIEW, 1 JAN 2027: the client's 429 rule came before each answer's own `retry: false`,
 * so the calm sentence came after about a minute, and after it every answer asked on its own again.
 *
 * The app's own query client, with its real retry rules, and the app's real transport: to a real
 * HTTP server on this computer for the 503, and for the 429 to a stand-in `fetch` answering at once,
 * on TanStack Query's own clock moved by hand (./query-clock.ts), so 30 seconds take no time.
 */
import {
  afterAll,
  afterEach,
  beforeAll,
  expect,
  jest,
  setDefaultTimeout,
  test,
} from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClientProvider, useQueries } from "@tanstack/react-query";
import { cleanup, render, waitFor } from "@testing-library/react";
import { authProvidersQueryOptions } from "@/lib/auth/queries";
import {
  askWhetherOpenBotAnswers,
  attachmentLimitsQueryOptions,
  botAdminQueryOptions,
  deploymentAnswerOnce,
  deploymentCapabilitiesQueryOptions,
  deploymentCompatibilityQueryOptions,
  deploymentReadQueryOptions,
  desktopSignInsQueryOptions,
  sharedConversationsQueryOptions,
} from "@/lib/deployment/queries";
import { noteAnswer, RELAY_UNREACHABLE } from "@/lib/desktop/reachability";
import { BUSY, unavailableSaid } from "@/lib/load-failure";
import { setCurrentOrganization } from "@/lib/organizations/current";
import { queryClient } from "@/query-client";
import { deploymentBody } from "./admin-settings-api";
import { nativeFetch, pageFetch } from "./page-fetch";
import { queryClock } from "./query-clock";
import { settleReactWork } from "./settle-react-work";

setDefaultTimeout(15_000);

const NativeResponse = globalThis.Response;
const DEPLOYMENT = "/api/v2/organizations/org_acme/deployment";
let openbot: ReturnType<typeof Bun.serve>;
/** How many times the server was asked for the deployment. */
let asked = 0;
/** What TanStack's clock and `Math.random` were before a test moved them, put back after it. */
let putBack: Array<() => void> = [];

beforeAll(() => {
  openbot = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(request) {
      const path = new URL(request.url).pathname;
      if (path === DEPLOYMENT) {
        asked += 1;
        // A plain 503, no sentence and no Retry-After.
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
  for (const undo of putBack.reverse()) undo();
  putBack = [];
  globalThis.fetch = pageFetch();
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
  attachmentLimitsQueryOptions(),
  sharedConversationsQueryOptions(),
  botAdminQueryOptions(),
  desktopSignInsQueryOptions(),
  deploymentCompatibilityQueryOptions(),
  authProvidersQueryOptions(),
];

/** A screen reading every one of them, as the frame, the composer and the gates do together. */
function EveryAnswer() {
  useQueries({ queries: ANSWERS() as never });
  return null;
}

function showEveryAnswer() {
  render(
    <QueryClientProvider client={queryClient}>
      <EveryAnswer />
    </QueryClientProvider>,
  );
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
  showEveryAnswer();
  await allFailed();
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

test("a caller that reads an answer once never waits out the shared read's retry", async () => {
  setCurrentOrganization("org_acme");
  asked = 0;
  // Every screen waiting on the deployment, as a Bot's Setup page is when its Save is pressed.
  showEveryAnswer();
  const once = await deploymentAnswerOnce(
    queryClient,
    deploymentCapabilitiesQueryOptions(),
  );
  expect(once).toBeUndefined();
  // Settled on the first refusal: the shared read is still on its way to its retry.
  const shared = queryClient.getQueryState(
    deploymentReadQueryOptions().queryKey,
  );
  expect(shared?.fetchFailureCount).toBe(1);
  expect(shared?.fetchStatus).toBe("fetching");
  await allFailed();
});

/**
 * The deployment read answered in this process, at once: refused 429 with a Retry-After of a second
 * while `busy()` says so, else answered. TanStack's clock is moved by hand from here, and the 429's
 * waits drawn with no spread, so each step lands on a whole second.
 */
function refusedAsTooMany(busy: () => boolean) {
  const clock = queryClock({ moveDate: true });
  const draw = jest.spyOn(Math, "random").mockReturnValue(0);
  putBack.push(
    () => clock.stop(),
    () => draw.mockRestore(),
  );
  globalThis.fetch = Object.assign(
    (input: Parameters<typeof fetch>[0]) => {
      const path = new URL(String(input), "http://openbot.invalid").pathname;
      if (path !== DEPLOYMENT)
        return Promise.resolve(new NativeResponse(null, { status: 404 }));
      asked += 1;
      return Promise.resolve(
        busy()
          ? new NativeResponse(null, {
              status: 429,
              headers: { "Retry-After": "1" },
            })
          : NativeResponse.json(deploymentBody()),
      );
    },
    { preconnect: () => undefined },
  );
  /** Lets what was asked at this moment answer, with the clock still. */
  const answer = async () => {
    for (let turn = 0; turn < 4; turn += 1) await clock.pass(0);
  };
  return {
    /** Move the clock on a second at a time, letting each request asked on the way answer. */
    async pass(seconds: number) {
      await answer();
      for (let second = 0; second < seconds; second += 1) {
        await clock.pass(1_000);
        await answer();
      }
    },
  };
}

/** What a screen says for `options`' answer, in its own calm words if it is OpenBot being busy. */
function said(options: { queryKey: readonly unknown[] }) {
  const state = queryClient.getQueryState(options.queryKey);
  return state?.status === "error" ? unavailableSaid(state.error) : undefined;
}

test("refused as too many requests, only the shared read asks again, and every answer says busy at 30 seconds", async () => {
  setCurrentOrganization("org_acme");
  asked = 0;
  const server = refusedAsTooMany(() => true);
  showEveryAnswer();

  // Asked, then after 1, 2, 4 and 8 seconds more: the wait doubles from the Retry-After.
  await server.pass(29);
  expect(asked).toBe(5);
  // Quiet so far: nothing is said while it waits.
  for (const options of ANSWERS()) expect(said(options)).toBeUndefined();

  // At 30 seconds every answer says, calmly, that OpenBot is busy.
  await server.pass(1);
  for (const options of ANSWERS()) expect(said(options)).toBe(BUSY);

  // And the read is still asked on its one schedule only: after 16, 32 and 60 seconds more.
  await server.pass(95);
  expect(asked).toBe(8);
});

test("an answer read for the first time while the shared read is refused says busy at 30 seconds, then fills in", async () => {
  setCurrentOrganization("org_acme");
  asked = 0;
  let busy = false;
  const server = refusedAsTooMany(() => busy);
  // The deployment was read once, for one answer, and is held: the shared read has something.
  await queryClient.fetchQuery(deploymentCapabilitiesQueryOptions());
  await server.pass(1);
  expect(asked).toBe(1);

  // Now refused, a screen asks for an answer it never had.
  busy = true;
  const limits = attachmentLimitsQueryOptions();
  render(
    <QueryClientProvider client={queryClient}>
      <FirstTime />
    </QueryClientProvider>,
  );
  await server.pass(29);
  expect(said(limits)).toBeUndefined();
  await server.pass(1);
  expect(said(limits)).toBe(BUSY);

  // Answered again: it fills in, with no press.
  busy = false;
  await server.pass(32);
  expect(queryClient.getQueryState(limits.queryKey)?.status).toBe("success");
});

function FirstTime() {
  useQueries({ queries: [attachmentLimitsQueryOptions()] as never });
  return null;
}

/**
 * While OpenBot can't be reached the connection line says so, and every read waits for it, paused
 * (lib/desktop/connection-lost.ts). An answer waits as the shared read does: paused too, never left on
 * its way. FOUND IN CI, 1 JAN 2027: a conversation opened while OpenBot was away showed its quiet line,
 * but three answers stayed on their way for as long as it was away.
 */
test("while OpenBot can't be reached, every answer waits paused with the shared read, and fills in when it answers", async () => {
  setCurrentOrganization("org_acme");
  asked = 0;
  let away = true;
  // However this test ends, OpenBot answers again, so no test after it starts with the line showing.
  putBack.push(() => void noteAnswer(new NativeResponse(null)));
  globalThis.fetch = Object.assign(
    (input: Parameters<typeof fetch>[0]) => {
      const path = new URL(String(input), "http://openbot.invalid").pathname;
      if (path !== DEPLOYMENT)
        return Promise.resolve(new NativeResponse(null, { status: 404 }));
      asked += 1;
      return Promise.resolve(
        away
          ? // The desktop app's relay, for an OpenBot that does not answer.
            new NativeResponse(RELAY_UNREACHABLE, {
              status: 502,
              headers: { "content-type": "text/plain; charset=utf-8" },
            })
          : NativeResponse.json(deploymentBody()),
      );
    },
    { preconnect: () => undefined },
  );
  showEveryAnswer();
  await waitFor(
    () => {
      for (const options of [deploymentReadQueryOptions(), ...ANSWERS()]) {
        const state = queryClient.getQueryState(options.queryKey);
        expect(state?.fetchStatus).toBe("paused");
        // Waiting, as while loading: no answer is told it failed.
        expect(state?.status).toBe("pending");
      }
    },
    { timeout: 10_000 },
  );
  // Asked once: the answers wait on the one read.
  expect(asked).toBe(1);

  away = false;
  await askWhetherOpenBotAnswers();
  await waitFor(
    () => {
      for (const options of ANSWERS())
        expect(queryClient.getQueryState(options.queryKey)?.status).toBe(
          "success",
        );
    },
    { timeout: 10_000 },
  );
});
