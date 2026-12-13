import { afterEach, expect, test } from "bun:test";
import { MutationObserver, QueryClient } from "@tanstack/react-query";
import { readsFor } from "../src/lib/live/apply-hints";
import { HINT_FALLBACK_MS, noteKindsSent } from "../src/lib/live/hinted";
import {
  responsibilitiesQueryOptions,
  responsibilityActionMutationOptions,
  responsibilityKeys,
  updateResponsibilityMutationOptions,
} from "../src/lib/responsibilities";
import { routineKeys, routinesQueryOptions } from "../src/lib/routines/queries";

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

/** A real client whose every invalidation is written down, against a server that says yes. */
function invalidationRecorder() {
  const invalidated: unknown[] = [];
  const queryClient = new QueryClient({
    defaultOptions: { mutations: { retry: false } },
  });
  queryClient.invalidateQueries = (async (filter: unknown) => {
    invalidated.push(filter);
  }) as typeof queryClient.invalidateQueries;
  globalThis.fetch = (async () =>
    Response.json({}, { status: 200 })) as unknown as typeof fetch;
  return { queryClient, invalidated };
}

/**
 * One write through a real `MutationObserver`, from the press to the last of its callbacks, so React
 * Query decides which of them run and when: what it refreshes, wherever the factory asks for it.
 */
async function settle(
  options: unknown,
  queryClient: QueryClient,
  variables: unknown,
) {
  await new MutationObserver(queryClient, options as never).mutate(
    variables as never,
  );
}

const keys = (invalidated: unknown[]) =>
  invalidated.map((filter) => (filter as { queryKey: unknown }).queryKey);

test("completing a goal refreshes its routines as well as the goals", async () => {
  const { queryClient, invalidated } = invalidationRecorder();
  const options = responsibilityActionMutationOptions(queryClient);
  await settle(options, queryClient, { id: "g1", action: "complete" });
  expect(keys(invalidated)).toContainEqual(responsibilityKeys.all);
  expect(keys(invalidated)).toContainEqual(routineKeys.all);
});

test.each(["pause", "resume", "run"] as const)(
  "%s does not refresh routines at once: pause and resume leave them, and a run finishes after the response",
  async (action) => {
    const { queryClient, invalidated } = invalidationRecorder();
    const options = responsibilityActionMutationOptions(queryClient);
    await settle(options, queryClient, { id: "g1", action });
    expect(keys(invalidated)).toEqual([responsibilityKeys.all]);
  },
);

test("editing a goal does not refresh routines", async () => {
  const { queryClient, invalidated } = invalidationRecorder();
  const options = updateResponsibilityMutationOptions(queryClient);
  await settle(options, queryClient, { id: "g1", patch: {} });
  expect(keys(invalidated)).toEqual([responsibilityKeys.all]);
});

/*
 * A run that completes its goal finishes after the response, and the server then switches the goal's
 * schedules off. Nothing here invalidates routines at that moment: the server says so (its `routines`
 * and `activity` hints), and both reads are read again on the same hints, or, from a server that sends
 * none, at the same slow interval. A goal's row and its dialog are built from both reads, and a
 * completed goal showed its schedule still on until the page was opened again.
 * `routines-list-follows-changes.test.tsx` drives it through the list.
 */
test("routines and goals are read again on the same hints", () => {
  for (const kind of ["routines", "activity"] as const) {
    const routines = readsFor(kind).map((reads) => reads.queryKey);
    expect(routines).toContainEqual(responsibilityKeys.all);
  }
  expect(readsFor("routines").map((reads) => reads.queryKey)).toContainEqual(
    routineKeys.all,
  );
  const interval = (options: { refetchInterval?: unknown }) =>
    (options.refetchInterval as () => number | false)();
  noteKindsSent([]);
  expect(interval(routinesQueryOptions())).toBe(HINT_FALLBACK_MS);
  expect(interval(responsibilitiesQueryOptions())).toBe(HINT_FALLBACK_MS);
  noteKindsSent(["routines", "activity"]);
  expect(interval(routinesQueryOptions())).toBe(false);
  expect(interval(responsibilitiesQueryOptions())).toBe(false);
  noteKindsSent([]);
});
