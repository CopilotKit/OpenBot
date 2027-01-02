import { afterAll, beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { redirectOf } from "./route-redirect";

/*
 * Every old address (an entry marked oldAddress in the route list) still leads somewhere when it is
 * opened, whatever the person's organization is offered. Its `beforeLoad` is run as the router runs
 * it (route-redirect.ts): awaited, with the router's context, and with every read from the server
 * failing, since an old address is opened from a link in an email or a bookmark, before anything is
 * known. It may redirect or let the old page open; it never throws anything else.
 *
 * Why: a Bot's old pages came to ask the server first whether the new design is offered, and the
 * tests that called those `beforeLoad`s by hand, without a context and without awaiting, went red
 * (retired-addresses, agents-addresses, personal-no-memory, routines-merged). Each test checked its
 * own few addresses its own way; this walks all of them, so a new old address, or a `beforeLoad`
 * that starts reading something, is held to the same rule.
 */

const app = join(import.meta.dir, "..");
const routesDir = join(app, "src/routes");
const listed = (
  JSON.parse(readFileSync(join(routesDir, "-screen-guide.json"), "utf8")) as {
    routes: Record<string, { oldAddress?: boolean }>;
  }
).routes;
const oldAddresses = Object.entries(listed)
  .filter(([, entry]) => entry.oldAddress === true)
  .map(([route]) => route)
  .sort();

/** The route's path parameters (`$agentId`, and `$` for the rest of the address), each given a value. */
function paramsOf(route: string): Record<string, string> {
  const params: Record<string, string> = {};
  for (const [, name] of route.matchAll(/\$(\w*)/g))
    params[name === "" ? "_splat" : name] = "x";
  return params;
}

// Any read from the server fails at once, as it does with no network.
const realFetch = globalThis.fetch;
beforeAll(() => {
  globalThis.fetch = (async () => {
    throw new TypeError("Failed to fetch");
  }) as unknown as typeof fetch;
});
afterAll(() => {
  globalThis.fetch = realFetch;
});

test("the route list names old addresses to walk", () => {
  expect(oldAddresses.length).toBeGreaterThan(10);
});

test.each(oldAddresses)(
  "%s leads somewhere, with every read failing",
  async (route) => {
    const module = (await import(join(routesDir, route))) as {
      Route: { options: { beforeLoad?: unknown } };
    };
    // Throws, and fails the test, on anything but a redirect.
    await redirectOf(module.Route, { params: paramsOf(route) });
  },
  15_000,
);
