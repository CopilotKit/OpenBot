import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  expect,
  test,
} from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import {
  environmentManager,
  focusManager,
  QueryClientProvider,
  useQuery,
} from "@tanstack/react-query";
import { cleanup, render, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import { MemoryList, RememberFact } from "@/components/memory/memories";
import { client } from "@/lib/client";
import { failureSaid } from "@/lib/load-failure";
import { queryClient } from "@/query-client";
import {
  MEMORY,
  memoryBody,
  memoryContract,
  page,
  problem,
  requestOf,
} from "./learning-api";
import { settleReactWork } from "./settle-react-work";

/**
 * The server limits how much one person asks of it at once, and over the limit answers 429 in
 * problem details with a sentence and Retry-After. Found on OpenBot Cloud: one person's home page
 * polled hundreds of times a minute, every read refused 429 still drew "Couldn't load" in red, and
 * each poll went out again on its own interval however often it was refused.
 *
 * Through the app's own query client and client, against answers shaped exactly as the server sends
 * them (status, content type, Retry-After, the problem's members):
 *
 * - a polling read refused 429 keeps what it showed, says nothing, and is asked again after the
 *   Retry-After, never before;
 * - refused again and again, each wait is longer, and once answered it polls as before;
 * - a first load refused 429 keeps loading, then fills in with no failure drawn (Memory);
 * - a press refused 429 says the server's own sentence, calmly (Memory's Add fact).
 */

const NativeResponse = globalThis.Response;
const SAID = "Too many call attempts. Try again in a moment.";

/** A refusal as the server answers one over its limit: 429, problem details, Retry-After in seconds. */
function tooMany(retryAfterSeconds: number): Response {
  const refused = problem(429, SAID, "RATE_LIMITED");
  return new NativeResponse(refused.body, {
    status: 429,
    headers: {
      "content-type": "application/problem+json",
      "retry-after": String(retryAfterSeconds),
    },
  });
}

/** When each request reached the server, by path, in milliseconds since the epoch. */
let asked: Record<string, number[]>;
/** What each path answers next, in order; the last one stays. */
let answers: Record<string, (() => Response)[]>;

function serve(path: string, ...next: (() => Response)[]) {
  answers[path] = next;
}

const originalFetch = globalThis.fetch;
let wasServer = false;
beforeAll(() => GlobalRegistrator.register());
beforeEach(() => {
  asked = {};
  answers = {};
  queryClient.clear();
  // A page in a browser, in front of the person: Query polls, and retries, only then.
  wasServer = environmentManager.isServer();
  environmentManager.setIsServer(() => false);
  focusManager.setFocused(true);
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = requestOf(input, init);
    const key = `${request.method} ${request.path}`;
    asked[key] = [...(asked[key] ?? []), Date.now()];
    const queue = answers[key];
    if (!queue || queue.length === 0)
      return problem(404, "Not found.", "NOT_FOUND");
    const answer = queue.length > 1 ? queue.shift() : queue[0];
    return answer!();
  }) as typeof fetch;
});
afterEach(async () => {
  cleanup();
  await settleReactWork();
  queryClient.clear();
  focusManager.setFocused(undefined);
  environmentManager.setIsServer(() => wasServer);
  globalThis.fetch = originalFetch;
});
afterAll(async () => {
  await settleReactWork();
  await GlobalRegistrator.unregister();
});

function draw(node: ReactNode) {
  return render(
    <QueryClientProvider client={queryClient}>{node}</QueryClientProvider>,
  );
}

const POLLED = "/api/v2/organizations/default/polled";
const POLL_MS = 300;

/** A screen's polling read, drawn as screens draw one: its answer, or its failure in a line of its own. */
function Polled() {
  const read = useQuery({
    queryKey: ["polled"],
    queryFn: (): Promise<string> =>
      client<string>(POLLED, "value", { fallback: "Couldn't load it." }),
    refetchInterval: POLL_MS,
  });
  return (
    <div>
      {read.data === undefined ? null : <p data-testid="value">{read.data}</p>}
      {read.error ? <p role="alert">{failureSaid(read.error)}</p> : null}
    </div>
  );
}

const value = (said: string) => () => NativeResponse.json({ value: said });

/** Whatever the page shows as failed, at any moment of `ms` from now. */
async function alertsOver(ms: number): Promise<string[]> {
  const seen = new Set<string>();
  const until = Date.now() + ms;
  // Clock-bound on purpose: a hold that samples the page all through the window (a Retry-After being
  // waited out) to prove no failure is ever said; it never waits for anything to happen.
  while (Date.now() < until) {
    for (const alert of document.querySelectorAll('[role="alert"]'))
      seen.add(alert.textContent ?? "");
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  return [...seen];
}

test("a polling read refused 429 keeps what it showed, says nothing, and asks again after Retry-After, not before", async () => {
  serve(`GET ${POLLED}`, value("first"), () => tooMany(2), value("second"));
  const view = draw(<Polled />);
  expect((await view.findByTestId("value")).textContent).toBe("first");

  await waitFor(() => expect(asked[`GET ${POLLED}`]?.length).toBe(2), {
    timeout: 2_000,
  });
  // While it waits out the Retry-After: the answer it had, and nothing said about the refusal.
  expect(await alertsOver(1_500)).toEqual([]);
  expect(view.getByTestId("value").textContent).toBe("first");
  expect(asked[`GET ${POLLED}`]?.length).toBe(2);

  await waitFor(
    () => expect(view.getByTestId("value").textContent).toBe("second"),
    { timeout: 3_000 },
  );
  const [, refused = 0, again = 0] = asked[`GET ${POLLED}`] ?? [];
  expect(again - refused).toBeGreaterThanOrEqual(2_000);
  expect(view.queryByRole("alert")).toBeNull();
}, 10_000);

test("refused 429 again and again, a polling read waits longer each time, then polls as before once answered", async () => {
  serve(
    `GET ${POLLED}`,
    value("first"),
    () => tooMany(1),
    () => tooMany(1),
    () => tooMany(1),
    value("second"),
  );
  const view = draw(<Polled />);
  expect((await view.findByTestId("value")).textContent).toBe("first");
  await waitFor(
    () => expect(view.getByTestId("value").textContent).toBe("second"),
    { timeout: 12_000 },
  );
  expect(view.queryByRole("alert")).toBeNull();
  // Answered: back to its own interval.
  await waitFor(() => expect(asked[`GET ${POLLED}`]?.length).toBe(7), {
    timeout: 2_000,
  });

  const times = asked[`GET ${POLLED}`] ?? [];
  const gaps = times.slice(1).map((at, i) => at - (times[i] ?? at));
  // The poll that was refused, then three waits after it: one Retry-After, doubled, doubled again.
  expect(gaps[1]).toBeGreaterThanOrEqual(1_000);
  expect(gaps[2]).toBeGreaterThanOrEqual(2_000);
  expect(gaps[3]).toBeGreaterThanOrEqual(4_000);
  // Then the read's own interval, not the last wait.
  expect(gaps[5]).toBeLessThan(1_000);
}, 20_000);

test("Memory's first load refused 429 keeps loading, then fills in with nothing said about it", async () => {
  serve(
    `GET ${MEMORY.memories}`,
    () => tooMany(1),
    () => tooMany(1),
    () =>
      page(memoryContract.ListMemoriesResponse, "memories", [
        memoryBody({
          id: "m1",
          content: "I prefer mornings.",
          provenance: "You told a Bot",
          updatedAt: "2026-10-09T10:00:00Z",
        }),
      ]),
  );
  const seen = alertsOver(4_000);
  const view = draw(<MemoryList />);
  expect(
    await view.findByText("I prefer mornings.", {}, { timeout: 5_000 }),
  ).toBeTruthy();
  expect(await seen).toEqual([]);
  expect(view.queryByRole("alert")).toBeNull();
  expect(asked[`GET ${MEMORY.memories}`]?.length).toBe(3);
}, 10_000);

test("Add fact refused 429 says the server's sentence, calmly, and isn't sent again by itself", async () => {
  serve(`GET ${MEMORY.memories}`, () =>
    page(memoryContract.ListMemoriesResponse, "memories", []),
  );
  serve(`POST ${MEMORY.memories}`, () => tooMany(3));
  const view = draw(<RememberFact />);
  const person = userEvent.setup({ document });
  await person.click(view.getByRole("button", { name: "Add fact" }));
  await person.type(
    await view.findByRole("textbox", {
      name: "Something you want your Bots to know",
    }),
    "I work from Lisbon.",
  );
  await person.click(view.getByRole("button", { name: "Remember" }));

  const alert = await view.findByRole("alert");
  expect(alert.textContent).toBe(SAID);
  // Drawn as OpenBot asking to wait, not in the red kept for what failed.
  expect(alert.querySelector("[data-held]")?.textContent).toBe(SAID);
  await new Promise((resolve) => setTimeout(resolve, 1_000));
  expect(asked[`POST ${MEMORY.memories}`]?.length).toBe(1);
}, 10_000);
