import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  expect,
  type Mock,
  spyOn,
  test,
} from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClientProvider, useQuery } from "@tanstack/react-query";
import { cleanup, render, waitFor } from "@testing-library/react";
import { botAttentionQueryOptions } from "@/lib/bot-lifecycle/queries";
import { cancelledRead, forgetLeaving } from "@/lib/cancelled-reads";
import { noteAnswer, openbotUnreachable } from "@/lib/desktop/reachability";
import {
  installAppErrorReporting,
  reportAppError,
  resetAppErrorReports,
} from "@/lib/error-reporting";
import { tasksListQueryOptions } from "@/lib/tasks-list/queries";
import { queryClient } from "@/query-client";
import { settleReactWork } from "./settle-react-work";

/**
 * A READ GIVEN UP IS NEVER AN ERROR; A READ THAT FAILED STILL IS.
 *
 * Found on staging, 1 January 2027, in WebKit: leaving /settings/teams while its reads loaded raised
 * errors for the Chief of Staff's, the Bots' attention and the Tasks list's reads ("... due to access
 * control checks"). Two of them took no signal, so closing their screen gave nothing up; and a
 * request the page's leaving stopped failed as "Load failed", which the app read as OpenBot not
 * answering: the connection line, a retry, and a report.
 *
 * Through the app's own query client, factories, `client` and error reporting, against a server
 * that answers the reads late, as a loaded one does. Only the server is made up.
 */

const originalFetch = globalThis.fetch;
/** Every request the reads sent, with the signal each carried. */
let asked: { path: string; signal: AbortSignal | null | undefined }[] = [];
/** What the error reporting sent. */
let reports: Record<string, unknown>[] = [];
/** How a read the server holds ends when the page leaves: as WebKit ends it, or never. */
let leavingFails = false;
/**
 * Whether nothing at all is answered, OpenBot's own check included: one read with no answer while
 * others are answered is a failed read, not OpenBot away (lib/desktop/reachability.ts).
 */
let networkDown = false;
let consoleError: Mock<typeof console.error>;
const unhandled: unknown[] = [];
const onUnhandled = (reason: unknown) => unhandled.push(reason);

const READS = /\/people\/me\/(task-list|bot-attention)/;

beforeAll(() => {
  GlobalRegistrator.register({ url: "http://openbot.invalid/" });
  process.on("unhandledRejection", onUnhandled);
});
beforeEach(() => {
  asked = [];
  reports = [];
  unhandled.length = 0;
  leavingFails = false;
  networkDown = false;
  forgetLeaving();
  resetAppErrorReports();
  installAppErrorReporting();
  consoleError = spyOn(console, "error");
  globalThis.fetch = Object.assign(
    (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
      const path = new URL(String(input), "http://openbot.invalid/").pathname;
      if (path.endsWith("/app-errors")) {
        reports.push(JSON.parse(String(init?.body ?? "{}")));
        return Promise.resolve(new Response(null, { status: 204 }));
      }
      // The network down: OpenBot's own check (the deployment) gets no answer either.
      if (networkDown && !READS.test(path))
        return Promise.reject(new TypeError("Load failed"));
      if (!READS.test(path))
        return Promise.resolve(new Response(null, { status: 404 }));
      const signal = init?.signal;
      asked.push({ path, signal });
      // Answered late: as the platform does, a request whose signal aborts rejects with its reason.
      return new Promise<Response>((_resolve, reject) => {
        if (leavingFails) {
          // WebKit stops a request as the page leaves, with the words it gives any unanswered one.
          reject(new TypeError("Load failed"));
          return;
        }
        signal?.addEventListener("abort", () => reject(signal.reason), {
          once: true,
        });
      });
    },
    { preconnect: originalFetch.preconnect },
  );
});
afterEach(async () => {
  cleanup();
  await settleReactWork();
  consoleError.mockRestore();
  globalThis.fetch = originalFetch;
  forgetLeaving();
  // What a failed request told the connection line is undone, as the next answer undoes it.
  await noteAnswer(new Response(null, { status: 204 }));
});
afterAll(async () => {
  process.off("unhandledRejection", onUnhandled);
  await settleReactWork();
  await GlobalRegistrator.unregister();
});

/** The sidebar's two reads, as a screen that shows them watches them. */
function Sidebar() {
  useQuery(tasksListQueryOptions());
  useQuery(botAttentionQueryOptions());
  return null;
}

/** Lets every promise and timer the reads started run out. */
const settled = () => new Promise((resolve) => setTimeout(resolve, 50));

test("a screen closed while its reads load gives them up, and nothing is an error", async () => {
  const view = render(
    <QueryClientProvider client={queryClient}>
      <Sidebar />
    </QueryClientProvider>,
  );
  await waitFor(() =>
    expect(asked.map((one) => one.path).sort()).toEqual([
      "/api/v2/organizations/default/people/me/bot-attention",
      "/api/v2/organizations/default/people/me/task-list",
    ]),
  );
  view.unmount();
  await settled();

  // Each request was handed its read's signal, and given up with it.
  expect(asked.map((one) => one.signal?.aborted)).toEqual([true, true]);
  // Nothing was reported, logged as an error, left unhandled, or asked again.
  expect(reports).toEqual([]);
  expect(consoleError).not.toHaveBeenCalled();
  expect(unhandled).toEqual([]);
  expect(asked).toHaveLength(2);
  expect(openbotUnreachable()).toBe(false);
  for (const query of queryClient.getQueryCache().getAll())
    expect(query.state.status).not.toBe("error");
});

test("a read the page's leaving stops is given up, not failed, and nothing is sent once it has gone", async () => {
  leavingFails = true;
  window.dispatchEvent(new Event("beforeunload"));
  const failure = await queryClient.fetchQuery(tasksListQueryOptions()).then(
    () => undefined,
    (error: unknown) => error,
  );

  // A read given up: not OpenBot failing to answer, and not asked again.
  expect(cancelledRead(failure)).toBe(true);
  expect((failure as { name?: unknown }).name).toBe("AbortError");
  expect(openbotUnreachable()).toBe(false);
  expect(asked).toHaveLength(1);
  // Left unhandled, it is neither reported nor logged by the browser as an unhandled rejection.
  const rejection = new Event("unhandledrejection", {
    cancelable: true,
  }) as Event & { reason: unknown };
  rejection.reason = failure;
  window.dispatchEvent(rejection);
  expect(rejection.defaultPrevented).toBe(true);
  reportAppError("unhandled_rejection", failure);

  // Hidden for going, the page sends nothing more: a request WebKit would refuse and log.
  window.dispatchEvent(new Event("pagehide"));
  const after = await queryClient.fetchQuery(botAttentionQueryOptions()).then(
    () => undefined,
    (error: unknown) => error,
  );
  expect(cancelledRead(after)).toBe(true);
  expect(asked).toHaveLength(1);

  await settled();
  expect(reports).toEqual([]);
  expect(consoleError).not.toHaveBeenCalled();
  expect(unhandled).toEqual([]);
});

test("a read that gets no answer while the page stays, with OpenBot's own check unanswered too, is still OpenBot not answering, and reported", async () => {
  leavingFails = true;
  networkDown = true;
  const options = tasksListQueryOptions();
  // It waits for OpenBot to answer again (lib/desktop/connection-lost.ts), so it is not awaited.
  void queryClient.fetchQuery(options).catch(() => undefined);
  await waitFor(() => expect(openbotUnreachable()).toBe(true));
  const failure = queryClient.getQueryState(
    options.queryKey,
  )?.fetchFailureReason;

  expect(cancelledRead(failure)).toBe(false);
  expect((failure as { name?: unknown } | null)?.name).toBe("NoAnswerError");
  reportAppError("unhandled_rejection", failure);
  await waitFor(() =>
    expect(reports.map((report) => report.type)).toEqual(["NoAnswerError"]),
  );
  await queryClient.cancelQueries({ queryKey: options.queryKey });
});
